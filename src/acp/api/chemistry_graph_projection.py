"""Pure, read-only projection for the ACP3 chemistry graph (A-PR6).

Wire contract: ``GET /api/v2/projects/{project_id}/chemistry/graph`` — schema
``acp3.chemistry.graph.v1``.  It extends the B0/B1 network
(:mod:`acp.api.chemistry_projection`) with explicit layers and stored-claim
edges, without re-deriving any identity:

* ``species``          — one node per persisted ``molecule_identity_key`` group
  (the B1 grouping, reused verbatim through :func:`build_network`);
* ``structure``        — one node per persisted ``content_checksum`` structure
  source;
* ``transition_state`` — a ``structure`` node whose structure-source ``role``
  says TS.  The role is a *discovery label* (``structure_source_index.role``),
  not a scientific proof: the node stays keyed by its checksum so nothing is
  merged, and the role is exposed in ``metadata`` (§11: never fabricate TS
  identity).  A source without a TS role stays a ``structure`` node;
* ``task_attempt``     — the endpoints of persisted ``lineage`` edges.

Edges are only ever the persisted ones: ``lineage`` from the existing lineage
resolution and ``verified_relation`` / ``hypothesis`` from **stored claims**.
A claim edge is emitted only when the claim's own first two refs are both nodes
of this response — an endpoint outside the page is dropped with the edge, never
substituted.  No speculative edge is ever added (§7.5 / §11.4).

``claim_status`` comes **only** from stored claims; no claims means ``null`` on
every node.  ``revision`` is the highest stored claim revision that touches the
node (``0`` when no claim does) — it is the claim projection's revision, not a
structure revision.

This module projects **in-memory rows only**: it never opens a database, reads
a file, computes a checksum or an identity key, and never mutates its inputs.
The route owns every SELECT (json-api ``AGENTS.md`` pure-projection rule).

The species ``metadata`` additionally carries contract A of the ACP-NEXT
molecule-workspace contract (2026-12-03 §1): ``conformer_status``,
``key_conformers`` (≤3, deterministic order, ``selection_reason``), ``dft``
(closed status enum) and ``initial_guess_geometries``.  The caller supplies
already-built structure-viewer catalogs per task; the projection only reshapes
them (``acp.results.structure_viewer.build_species_conformer_metadata``).  No
catalog means the explicit empty state, never a fabricated conformer.
"""

from __future__ import annotations

from typing import Any

from acp.api.chemistry_projection import (
    MOLECULE_IDENTITY_KIND,
    NODE_IDENTITY_KIND,
    build_network,
)
from acp.results.structure_viewer import build_species_conformer_metadata

__all__ = [
    "CLOSED_CLAIM_RELATIONS",
    "CLOSED_CLAIM_STATUSES",
    "EDGE_BUDGET_FACTOR",
    "GRAPH_SCHEMA",
    "LAYER_CONFORMER",
    "LAYER_SPECIES",
    "LAYER_STRUCTURE",
    "LAYER_TASK_ATTEMPT",
    "LAYER_TRANSITION_STATE",
    "TRANSITION_STATE_ROLE",
    "build_chemistry_graph",
]

#: Frozen response schema id (the frontend lane codes against it).
GRAPH_SCHEMA = "acp3.chemistry.graph.v1"

LAYER_SPECIES = "species"
LAYER_STRUCTURE = "structure"
LAYER_CONFORMER = "conformer"
LAYER_TRANSITION_STATE = "transition_state"
LAYER_TASK_ATTEMPT = "task_attempt"

#: Deterministic node order (also the layer vocabulary of the wire contract).
LAYER_ORDER: dict[str, int] = {
    LAYER_SPECIES: 0,
    LAYER_STRUCTURE: 1,
    LAYER_CONFORMER: 2,
    LAYER_TRANSITION_STATE: 3,
    LAYER_TASK_ATTEMPT: 4,
}

#: ``structure_source_index.role`` value that marks a transition-state source.
TRANSITION_STATE_ROLE = "TS"

#: Claim relations that may become edges (§3 closed enum extension).
CLOSED_CLAIM_RELATIONS: tuple[str, ...] = ("verified_relation", "hypothesis")

#: Conclusion vocabulary; also the per-node ``claim_status`` values.
CLOSED_CLAIM_STATUSES: tuple[str, ...] = (
    "supported",
    "refuted",
    "inconclusive",
    "not_evaluated",
)

#: Per-node claim-status precedence when several claims touch one node.  A
#: supported claim is never masked by an inconclusive one.
_STATUS_PRECEDENCE: dict[str, int] = {
    "supported": 0,
    "refuted": 1,
    "inconclusive": 2,
    "not_evaluated": 3,
}

#: Upper bound on edges relative to the node budget (§5).
EDGE_BUDGET_FACTOR = 4

#: ``identity_kind`` of a node that carries no persisted identity at all.
UNIDENTIFIED = "unidentified"


def _text(value: Any) -> str:
    """Return a stripped string for *value* (``""`` for ``None``)."""
    if value is None:
        return ""
    return str(value).strip()


def _as_int(value: Any, default: int) -> int:
    """Return *value* as ``int`` when usable, else *default*."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def _unique(ids: list[str]) -> list[str]:
    """Order preserving dedupe."""
    seen: set[str] = set()
    out: list[str] = []
    for item in ids:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def _species_nodes(
    base: dict[str, Any],
    conformer_payloads: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Project the B1 molecule groups as ``species`` nodes (no re-derivation).

    ``metadata`` carries the frozen chemistry fields plus the contract-A
    conformer block (§1 of the ACP-NEXT implementation contract).  The block is
    a pure reshape of the species' own tasks' structure-viewer catalogs; with no
    catalog the explicit empty state is ``not_registered`` / no key conformers /
    DFT ``not_connected`` / no initial-guess pointers.  Adding metadata never
    adds a node — the layer, node count and pagination are unchanged.
    """
    payloads = conformer_payloads or {}
    nodes: list[dict[str, Any]] = []
    for node in base.get("nodes") or []:
        if node.get("identity_kind") != MOLECULE_IDENTITY_KIND:
            continue
        node_id = _text(node.get("node_id"))
        if not node_id:
            continue
        names = [str(name) for name in node.get("molecule_names") or [] if _text(name)]
        label = names[0] if names else (_text(node.get("canonical_smiles")) or node_id)
        task_ids = [str(task_id) for task_id in node.get("task_ids") or [] if _text(task_id)]
        species_payloads = {
            task_id: payloads[task_id] for task_id in task_ids if task_id in payloads
        }
        metadata: dict[str, Any] = {
            "canonical_smiles": _text(node.get("canonical_smiles")),
            "formula": _text(node.get("formula")),
            "charge": node.get("charge"),
            "multiplicity": node.get("multiplicity"),
            "task_ids": task_ids,
            "identity_scheme": _text(node.get("scheme")),
        }
        metadata.update(build_species_conformer_metadata(species_payloads))
        nodes.append(
            {
                "node_id": node_id,
                "layer": LAYER_SPECIES,
                "label": label,
                "identity_kind": MOLECULE_IDENTITY_KIND,
                "molecule_identity_key": node_id,
                "structure_checksum": None,
                "revision": 0,
                "claim_status": None,
                "task_ref": None,
                "metadata": metadata,
            }
        )
    return nodes


def _structure_nodes(sources: list[dict]) -> list[dict[str, Any]]:
    """Project one node per distinct ``content_checksum`` structure source.

    A checksum seen through a TS-role source is a ``transition_state`` node; the
    layer is a classification of the *source role*, never a new identity, so a
    checksum with mixed roles deterministically resolves to ``transition_state``
    (TS is never merged away silently) and the role is reported in ``metadata``.
    """
    grouped: dict[str, dict[str, Any]] = {}
    for source in sources:
        checksum = _text(source.get("content_checksum"))
        if not checksum:
            # §2/§7.3: never invent an identity from a path, name or timestamp.
            continue
        entry = grouped.get(checksum)
        if entry is None:
            entry = {"roles": set(), "label": "", "task_ids": set(), "identity_keys": set()}
            grouped[checksum] = entry
        job_id = _text(source.get("job_id"))
        if job_id:
            entry["task_ids"].add(job_id)
        # The indexer's persisted B1 grouping key is carried through verbatim so a
        # structure node can be nested under its species without the projection
        # (or the client) re-deriving identity from a name, SMILES or path.
        identity_key = _text(source.get("molecule_identity_key"))
        if identity_key:
            entry["identity_keys"].add(identity_key)
        role = _text(source.get("role")).upper()
        if role:
            entry["roles"].add(role)
        if not entry["label"]:
            entry["label"] = (
                _text(source.get("formula"))
                or _text(source.get("label"))
                or _text(source.get("molecule_name"))
                or checksum
            )

    nodes: list[dict[str, Any]] = []
    for checksum in sorted(grouped):
        entry = grouped[checksum]
        roles = sorted(entry["roles"])
        identity_keys = sorted(entry["identity_keys"])
        is_transition_state = TRANSITION_STATE_ROLE in entry["roles"]
        metadata: dict[str, Any] = {"supports_transition_state": is_transition_state}
        if roles:
            metadata["roles"] = roles
        if len(identity_keys) > 1:
            # Never silently pick one: report every observed key so the client can
            # surface the ambiguity instead of nesting under an arbitrary species.
            metadata["molecule_identity_keys"] = identity_keys
        nodes.append(
            {
                "node_id": checksum,
                "layer": LAYER_TRANSITION_STATE if is_transition_state else LAYER_STRUCTURE,
                "label": entry["label"] or checksum,
                "identity_kind": NODE_IDENTITY_KIND,
                "molecule_identity_key": identity_keys[0] if identity_keys else None,
                "structure_checksum": checksum,
                "revision": 0,
                "claim_status": None,
                "task_ref": None,
                "metadata": metadata,
            }
        )
    return nodes


def _task_attempt_nodes(
    edges_raw: list[dict], tasks: list[dict]
) -> list[dict[str, Any]]:
    """Project the endpoints of persisted lineage edges as ``task_attempt`` nodes.

    Only endpoints that a persisted ``lineage`` edge actually connects are
    emitted; a task with no lineage edge has no node here (the species/structure
    layers carry the structure evidence).  ``attempt`` comes from the fetched
    task row and falls back to the first attempt when the upstream task lives
    outside the project page — a lineage edge names tasks, not attempts.
    """
    attempts: dict[str, int] = {}
    for row in tasks:
        task_id = _text(row.get("task_id")) or _text(row.get("job_id"))
        if task_id:
            attempts[task_id] = _as_int(row.get("attempt"), 1)

    endpoint_ids: list[str] = []
    for raw in edges_raw:
        if _text(raw.get("relation")) != "lineage":
            continue
        endpoint_ids.append(_text(raw.get("from_task")))
        endpoint_ids.append(_text(raw.get("to_task")))

    nodes: list[dict[str, Any]] = []
    for task_id in sorted(_unique(endpoint_ids)):
        attempt = max(1, attempts.get(task_id, 1))
        nodes.append(
            {
                "node_id": task_id,
                "layer": LAYER_TASK_ATTEMPT,
                "label": task_id,
                "identity_kind": UNIDENTIFIED,
                "molecule_identity_key": None,
                "structure_checksum": None,
                "revision": 0,
                "claim_status": None,
                "task_ref": {"job_id": task_id, "attempt": attempt, "task_id": task_id},
                "metadata": {},
            }
        )
    return nodes


def _claim_refs(claim: dict) -> list[str]:
    """Return the claim's endpoint node ids in wire order (species → structure → task)."""
    refs: list[str] = []
    for field in ("species_refs", "structure_refs"):
        for ref in claim.get(field) or []:
            refs.append(_text(ref))
    for ref in claim.get("task_refs") or []:
        if isinstance(ref, dict):
            refs.append(_text(ref.get("job_id")))
    return _unique(refs)


def _claims_by_node(claims: list[dict]) -> dict[str, dict[str, Any]]:
    """Index ``node_id → {"status", "revision"}`` from stored claims only."""
    index: dict[str, dict[str, Any]] = {}
    for claim in claims:
        conclusion = _text(claim.get("conclusion"))
        if conclusion not in _STATUS_PRECEDENCE:
            # Unknown conclusion never becomes a node status (§7.5).
            continue
        revision = _as_int(claim.get("revision"), 0)
        for node_id in _claim_refs(claim):
            current = index.get(node_id)
            if current is None:
                index[node_id] = {"status": conclusion, "revision": revision}
                continue
            if _STATUS_PRECEDENCE[conclusion] < _STATUS_PRECEDENCE[current["status"]]:
                current["status"] = conclusion
            current["revision"] = max(int(current["revision"]), revision)
    return index


def _lineage_edges(edges_raw: list[dict], known: set[str]) -> list[dict[str, Any]]:
    """Project persisted lineage edges whose endpoints are both emitted."""
    edges: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for raw in edges_raw:
        if _text(raw.get("relation")) != "lineage":
            continue
        from_task = _text(raw.get("from_task"))
        to_task = _text(raw.get("to_task"))
        if not from_task or not to_task or from_task == to_task:
            continue
        if from_task not in known or to_task not in known:
            continue
        key = (from_task, to_task)
        if key in seen:
            continue
        seen.add(key)
        edges.append(
            {
                "edge_id": f"lineage:{from_task}->{to_task}",
                "relation": "lineage",
                "from": from_task,
                "to": to_task,
                "label": None,
                "evidence_ref": None,
            }
        )
    return edges


def _claim_edges(claims: list[dict], known: set[str]) -> list[dict[str, Any]]:
    """Project stored claim relations whose first two refs are both emitted."""
    edges: list[dict[str, Any]] = []
    for claim in sorted(claims, key=lambda item: _text(item.get("claim_id"))):
        relation = _text(claim.get("relation_kind"))
        if relation not in CLOSED_CLAIM_RELATIONS:
            continue
        claim_id = _text(claim.get("claim_id"))
        refs = _claim_refs(claim)
        if not claim_id or len(refs) < 2:
            continue
        from_node, to_node = refs[0], refs[1]
        if from_node == to_node:
            continue
        if from_node not in known or to_node not in known:
            # Never point an edge at a node this response does not contain.
            continue
        evidence = claim.get("evidence_refs") or []
        evidence_ref = evidence[0] if evidence and isinstance(evidence[0], dict) else None
        statement = _text(claim.get("statement"))
        edges.append(
            {
                "edge_id": f"claim:{claim_id}",
                "relation": relation,
                "from": from_node,
                "to": to_node,
                "label": statement or None,
                "evidence_ref": evidence_ref,
            }
        )
    return edges


def _graph_identity_kind(base: dict[str, Any]) -> str:
    """Whole-graph identity layer, reused from the B0/B1 network (§4)."""
    kind = _text(base.get("identity_kind"))
    return kind or NODE_IDENTITY_KIND


def _node_sort_key(node: dict[str, Any]) -> tuple[int, str]:
    return (LAYER_ORDER.get(str(node.get("layer")), 99), str(node.get("node_id")))


def build_chemistry_graph(
    project_id: str,
    *,
    tasks: list[dict],
    sources: list[dict],
    edges_raw: list[dict],
    claims: list[dict] | None = None,
    limit: int,
    offset: int = 0,
    identities: list[dict] | None = None,
    source_truncated: bool = False,
    edges_truncated: bool = False,
    conformer_payloads: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Project the ACP3 chemistry graph from already-fetched rows.

    Args:
        project_id: Project the response is scoped to.
        tasks: ``TaskIndex.list_by_project`` rows (attempt lookup for task nodes).
        sources: ``StructureSourceStore.query_sources`` items (already paged).
        edges_raw: resolved direct lineage edges (``{"from_task", "to_task",
            "relation": "lineage"}``) — the same rows the B0/B1 route uses.
        claims: stored claim dicts (``claim_id``/``revision`` + the claim body).
            ``None``/empty means "no claims": every ``claim_status`` is ``null``.
        limit: Node budget (1..500, already clamped by the route).
        offset: Zero-based node offset decoded from the opaque cursor.
        identities: ``structure_identities`` registry rows for the project.
        source_truncated: The source scan hit its per-request budget, so the
            node set is a partial view (reported as ``truncated``).
        edges_truncated: The lineage lookup hit its own budget.
        conformer_payloads: Optional ``task_id → structure_viewer_v1 payload``
            map for the species' own tasks.  The projection reshapes those
            already-produced catalogs into the contract-A ``metadata`` block
            (``conformer_status`` / ``key_conformers`` / ``dft`` /
            ``initial_guess_geometries``); absent tasks are the explicit empty
            state.  It never reads a file itself.

    Returns:
        A mapping with exactly the ``V2ChemistryGraphResponse`` field set.
    """
    node_limit = max(int(limit), 1)
    node_offset = max(int(offset), 0)

    # §4 reuse: species grouping is exactly the B1 projection, never re-derived.
    base = build_network(
        project_id,
        tasks=tasks,
        sources=sources,
        edges_raw=[],
        limit=max(len(sources), 1),
        identities=identities,
    )

    candidates = _species_nodes(base, conformer_payloads)
    candidates.extend(_structure_nodes(sources))
    candidates.extend(_task_attempt_nodes(edges_raw, tasks))
    candidates.sort(key=_node_sort_key)

    page = candidates[node_offset : node_offset + node_limit]
    has_more_nodes = node_offset + len(page) < len(candidates)
    known = {str(node["node_id"]) for node in page}

    claim_index = _claims_by_node(claims or [])
    for node in page:
        claim = claim_index.get(str(node["node_id"]))
        if claim is not None:
            node["claim_status"] = claim["status"]
            node["revision"] = int(claim["revision"])

    edges = _lineage_edges(edges_raw, known)
    edges.extend(_claim_edges(claims or [], known))
    edge_budget = node_limit * EDGE_BUDGET_FACTOR
    edges_over_budget = len(edges) > edge_budget
    if edges_over_budget:
        edges = edges[:edge_budget]

    counts = {
        "species": sum(1 for node in page if node["layer"] == LAYER_SPECIES),
        "structures": sum(1 for node in page if node["layer"] == LAYER_STRUCTURE),
        "transition_states": sum(
            1 for node in page if node["layer"] == LAYER_TRANSITION_STATE
        ),
        "task_attempts": sum(1 for node in page if node["layer"] == LAYER_TASK_ATTEMPT),
        "edges": len(edges),
    }

    truncated = bool(
        source_truncated or edges_truncated or has_more_nodes or edges_over_budget
    )
    next_cursor = str(node_offset + len(page)) if has_more_nodes else None

    return {
        "schema": GRAPH_SCHEMA,
        "project_id": str(project_id),
        "identity_kind": _graph_identity_kind(base),
        "nodes": page,
        "edges": edges,
        "counts": counts,
        "truncated": truncated,
        "next_cursor": next_cursor,
    }
