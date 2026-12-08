"""Pure, read-only RPH-P snapshot projector (ACP-NEXT contract C).

Contract: ``docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md``
§2 (input ``rphp.acp-snapshot.v1``) and §3 (output ``acp3.rph-p.projection.v1``).

The RPH-P batch remains the scientific authority; this module only *projects*
its already-exported snapshot into the ACP-NEXT wire shape:

* **identity** — one species node per ``canonical isomeric SMILES + charge +
  multiplicity`` group.  Different stereochemistry/protonation/charge never
  merge, and an ``observed_product`` lives in its own identity namespace so a
  connectivity match never collapses it into a generated product (comparison is
  carried in the system observation, never by merging balls);
* **graph** — a graph.v2-shaped object (species + reaction_step nodes,
  ``reaction_participant`` edges only for steps the snapshot actually declares).
  A system without steps/pathways (``oxyallyl_001``) projects species and
  diagnostics only; no reaction edge is fabricated;
* **depictions** — one RDKit 2D SVG per species generated here from the
  canonical isomeric SMILES, because RPH-P never exports SVG/PNG.  A failed
  depiction is a diagnostic, never a silent omission;
* **evidence** — RPH diagnostics (``PRODUCT_MISMATCH``, element delta),
  denominator conflicts and DFT status are copied verbatim; unknown/unconnected
  DFT stays ``not_connected`` instead of a fabricated zero;
* **contract A** — species ``metadata`` carries the same
  ``conformer_status`` / ``key_conformers`` / ``dft`` /
  ``initial_guess_geometries`` block as native ACP.  ``initial_guess`` geometry
  is never promoted to a conformer; with no conformer evidence the status is
  ``not_registered``.

This module performs **no I/O** (no file, DB or network access).  The route
(``acp.api.rph_p_routes``) owns reading/hashing the snapshot and every path
check; here only in-memory reshaping and RDKit depiction happen.  The input
mapping is never mutated.
"""

from __future__ import annotations

import copy
import hashlib
import json
import logging
from collections.abc import Iterable, Mapping
from typing import Any

from acp.api.chemistry_projection import (
    IDENTITY_KIND_MIXED,
    MOLECULE_IDENTITY_KIND,
    NODE_IDENTITY_KIND,
)
from acp.results.structure_viewer import (
    DFT_NOT_CONNECTED,
    normalize_conformer_metadata,
    normalize_dft,
    normalize_initial_guess_geometries,
    normalize_key_conformers,
)

__all__ = [
    "GRAPH_SCHEMA",
    "PROJECTION_SCHEMA",
    "SNAPSHOT_SCHEMA",
    "RphProjectionError",
    "canonical_identity_key",
    "project_snapshot",
    "render_depiction_svg",
]

logger = logging.getLogger(__name__)

#: Frozen response schema id of contract C.
PROJECTION_SCHEMA = "acp3.rph-p.projection.v1"

#: Frozen input schema id of contract B.
SNAPSHOT_SCHEMA = "rphp.acp-snapshot.v1"

#: Graph wire schema (graph.v2 shape: species/reaction_step layers, participant edges).
GRAPH_SCHEMA = "acp3.chemistry.graph.v2"

#: Observable ``observed_product`` role: a separate identity namespace.
OBSERVED_PRODUCT_ROLE = "observed_product"

#: Identity scheme string carried in species metadata (display/provenance only).
IDENTITY_SCHEME = "rph-p.canonical-isomeric-smiles+charge+multiplicity.v1"

#: Deterministic node order: species first, then the reaction steps.
_LAYER_SPECIES = "species"
_LAYER_REACTION_STEP = "reaction_step"
LAYER_ORDER: dict[str, int] = {_LAYER_SPECIES: 0, _LAYER_REACTION_STEP: 5}

#: RDKit depiction canvas (same profile as the native chemistry foundation).
_DEPICTION_WIDTH = 216
_DEPICTION_HEIGHT = 136
_DEPICTION_ATOM_BUDGET = 128


class RphProjectionError(ValueError):
    """A snapshot cannot be projected, with a machine-readable reason code."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        params: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.params: dict[str, Any] = dict(params or {})


def _text(value: Any) -> str:
    """Return a stripped string for *value* (``""`` for ``None``)."""
    if value is None:
        return ""
    return str(value).strip()


def _as_mapping(value: Any) -> Mapping[str, Any]:
    """Return *value* when it is a mapping, else an empty mapping."""
    return value if isinstance(value, Mapping) else {}


def _as_int_or_none(value: Any) -> int | None:
    """Return *value* as ``int`` when it carries a usable number, else ``None``."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


# ── Depictions (RPH-P never exports SVG/PNG; ACP generates it) ──────────────


def render_depiction_svg(smiles: str) -> tuple[str | None, str | None]:
    """Render one canonical isomeric SMILES as a passive SVG.

    Returns ``(svg, None)`` on success or ``(None, code)`` with a closed reason
    code.  RDKit is imported lazily so importing this module never requires the
    toolkit; an absent toolkit is an explicit ``RDKIT_UNAVAILABLE`` diagnostic,
    not an exception escaping the projector.
    """
    text = _text(smiles)
    if not text:
        return None, "DEPICTION_SMILES_MISSING"
    try:
        from rdkit import Chem
        from rdkit.Chem import rdDepictor
        from rdkit.Chem.Draw import rdMolDraw2D

        from cccp.chemistry.foundation.depiction import passive_svg
    except (ImportError, OSError):
        return None, "RDKIT_UNAVAILABLE"
    try:
        mol = Chem.MolFromSmiles(text)
        if mol is None:
            return None, "DEPICTION_FAILED"
        if mol.GetNumAtoms() > _DEPICTION_ATOM_BUDGET:
            return None, "DEPICTION_ATOM_BUDGET"
        rdDepictor.Compute2DCoords(mol, canonOrient=True, clearConfs=True)
        drawer = rdMolDraw2D.MolDraw2DSVG(_DEPICTION_WIDTH, _DEPICTION_HEIGHT)
        drawer.drawOptions().clearBackground = False
        drawer.DrawMolecule(mol)
        drawer.FinishDrawing()
        return passive_svg(drawer.GetDrawingText()), None
    except (RuntimeError, ValueError, OSError):
        logger.debug("RPH-P depiction failed for SMILES %r", text)
        return None, "DEPICTION_FAILED"


def _canonicalize_smiles(smiles: str) -> str | None:
    """Return the RDKit isomeric canonical SMILES, or ``None`` (no guessing)."""
    text = _text(smiles)
    if not text:
        return None
    try:
        from rdkit import Chem
    except (ImportError, OSError):
        return None
    try:
        mol = Chem.MolFromSmiles(text)
        if mol is None:
            return None
        return Chem.MolToSmiles(mol, isomericSmiles=True)
    except (RuntimeError, ValueError, OSError):
        return None


def canonical_identity_key(
    canonical_smiles: str,
    charge: int | None,
    multiplicity: int | None,
) -> str | None:
    """Return the species identity key for ``canonical SMILES + charge + mult``.

    ``charge``/``multiplicity`` are part of the key payload: an unknown value
    (``None``) is not the same as neutral (``0``).  No key is returned without a
    canonical SMILES — an unidentified species is never merged by name/formula.
    """
    text = _text(canonical_smiles)
    if not text:
        return None
    payload = json.dumps(
        {
            "scheme": IDENTITY_SCHEME,
            "canonical_isomeric_smiles": text,
            "charge": charge,
            "multiplicity": multiplicity,
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return "rph_species_" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


# ── Contract-A assembly for one RPH-P species ───────────────────────────────


def _geometry_conformer_rows(
    system: Mapping[str, Any], owner: str, *, system_id: str
) -> list[dict[str, Any]]:
    """Return conformer rows derived from declared ``kind=conformer`` geometries."""
    rows: list[dict[str, Any]] = []
    for raw in system.get("geometries") or []:
        geometry = _as_mapping(raw)
        if _text(geometry.get("owner")) != owner:
            continue
        if _text(geometry.get("kind")).lower() != "conformer":
            continue
        rows.append(
            {
                "conformer_id": _text(geometry.get("conformer_id"))
                or _text(geometry.get("asset_id")),
                "label": None,
                "rank": None,
                "relative_energy_kj": None,
                "boltzmann_weight": None,
                "geometry_ref": _text(geometry.get("xyz_file"))
                or _text(geometry.get("geometry_ref")),
                "source_task_id": system_id,
                "source_label": "RPH-P",
                "method_label": _text(geometry.get("method")) or None,
                "status": _text(geometry.get("status")) or "pending",
            }
        )
    return rows


def _geometry_initial_guess_rows(
    system: Mapping[str, Any], owner: str
) -> list[dict[str, Any]]:
    """Return initial-guess pointers from declared ``kind=initial_guess`` geometries."""
    rows: list[dict[str, Any]] = []
    for raw in system.get("geometries") or []:
        geometry = _as_mapping(raw)
        if _text(geometry.get("owner")) != owner:
            continue
        if _text(geometry.get("kind")).lower() != "initial_guess":
            continue
        xyz_file = _text(geometry.get("xyz_file")) or _text(geometry.get("geometry_ref"))
        if not xyz_file:
            continue
        status = _text(geometry.get("status")).lower()
        if status not in ("available", "pending", "unavailable"):
            status = "unavailable"
        rows.append(
            {
                "geometry_ref": xyz_file,
                "label": _text(geometry.get("asset_id")) or "初猜几何",
                "source": "RPH-P initial_guess",
                "status": status,
            }
        )
    return rows


def _species_conformer_evidence(
    species: Mapping[str, Any],
    system: Mapping[str, Any],
    *,
    system_id: str,
) -> dict[str, Any]:
    """Assemble one species' contract-A block from its metadata + geometries.

    Explicit ``species.metadata`` wins; declared geometries only fill evidence
    slots.  An ``initial_guess`` geometry is stored in
    ``initial_guess_geometries`` and never in ``key_conformers``.
    """
    species_id = _text(species.get("id"))
    metadata = _as_mapping(species.get("metadata"))
    declared_status = _text(metadata.get("conformer_status"))
    explicit_rows: list[dict[str, Any]] = []
    for raw in metadata.get("key_conformers") or []:
        row = dict(_as_mapping(raw))
        if not row:
            continue
        row.setdefault("source_task_id", system_id)
        row.setdefault("source_label", "RPH-P")
        explicit_rows.append(row)
    geometry_rows = _geometry_conformer_rows(system, species_id, system_id=system_id)
    seen: set[tuple[str, str]] = set()
    conformer_rows: list[dict[str, Any]] = []
    for row in explicit_rows + geometry_rows:
        key = (
            _text(row.get("conformer_id")) or _text(row.get("geometry_ref")),
            _text(row.get("geometry_ref")),
        )
        if key in seen:
            continue
        seen.add(key)
        conformer_rows.append(row)
    key_conformers = normalize_key_conformers(conformer_rows)
    if key_conformers:
        status = "available"
    elif declared_status:
        status = declared_status
    else:
        status = "not_registered"
    initial_guess_rows = list(
        normalize_initial_guess_geometries(metadata.get("initial_guess_geometries"))
    )
    initial_guess_rows.extend(
        normalize_initial_guess_geometries(
            _geometry_initial_guess_rows(system, species_id)
        )
    )
    # A species-level "not_connected" default must not shadow a system-level
    # declared status; only a non-default species declaration wins.
    species_dft = normalize_dft(metadata.get("dft"))
    system_dft = normalize_dft(system.get("dft"))
    dft = species_dft if species_dft["status"] != "not_connected" else system_dft
    return normalize_conformer_metadata(
        {
            "conformer_status": status,
            "key_conformers": key_conformers,
            "dft": dft,
            "initial_guess_geometries": initial_guess_rows,
        }
    )


def _merge_dft(states: Iterable[Mapping[str, str]]) -> tuple[dict[str, str], str | None]:
    """Merge every occurrence's DFT status; mixed evidence is reported, not hidden."""
    normalized = [normalize_dft(state) for state in states]
    if not normalized:
        return dict(DFT_NOT_CONNECTED), None
    unique = {(state["status"], state["label"]) for state in normalized}
    if len(unique) == 1:
        return normalized[0], None
    statuses = {state["status"] for state in normalized}
    if "available" in statuses:
        return {"status": "partial", "label": "DFT 部分结果可用"}, "DFT_STATUS_MIXED"
    return sorted(normalized, key=lambda state: (state["status"], state["label"]))[0], (
        "DFT_STATUS_MIXED"
    )


# ── Diagnostics ─────────────────────────────────────────────────────────────


def _diagnostic(
    code: str,
    severity: str,
    message: str,
    *,
    record: str | None = None,
    pointer: str | None = None,
    extra: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Build one projector diagnostic in the contract-B diagnostic shape."""
    diagnostic: dict[str, Any] = {
        "code": str(code),
        "severity": str(severity),
        "message": str(message),
        "record": record,
        "pointer": pointer,
    }
    for key, value in (extra or {}).items():
        diagnostic.setdefault(key, value)
    return diagnostic


def _copy_diagnostics(
    rows: Any, *, system_id: str, pointer_prefix: str
) -> list[dict[str, Any]]:
    """Copy the snapshot's own diagnostics verbatim (code/message/evidence kept)."""
    copied: list[dict[str, Any]] = []
    for index, raw in enumerate(rows or []):
        diagnostic = _as_mapping(raw)
        if not diagnostic:
            continue
        item = copy.deepcopy(dict(diagnostic))
        item.setdefault("code", "RPH_DIAGNOSTIC")
        item.setdefault("severity", "warning")
        item.setdefault("message", "")
        item.setdefault("record", system_id)
        item.setdefault("pointer", f"{pointer_prefix}/{index}")
        copied.append(item)
    return copied


# ── Projection ──────────────────────────────────────────────────────────────


def _snapshot_block(
    snapshot: Mapping[str, Any], *, snapshot_id: str, snapshot_path: str
) -> dict[str, Any]:
    """Project the immutable snapshot identity block (id/path/digests/batch)."""
    source = _as_mapping(snapshot.get("source"))
    digests = source.get("digests")
    batch = snapshot.get("batch")
    return {
        "id": snapshot_id,
        "path": snapshot_path or None,
        "digests": copy.deepcopy(dict(digests)) if isinstance(digests, Mapping) else {},
        "batch": copy.deepcopy(dict(batch)) if isinstance(batch, Mapping) else {},
    }


def _node_sort_key(node: Mapping[str, Any]) -> tuple[int, str]:
    return (LAYER_ORDER.get(str(node.get("layer")), 99), str(node.get("node_id")))


def project_snapshot(
    snapshot: Mapping[str, Any],
    *,
    snapshot_id: str = "",
    snapshot_path: str = "",
) -> dict[str, Any]:
    """Project one contract-B snapshot into the contract-C response.

    Args:
        snapshot: Parsed ``rphp.acp-snapshot.v1`` mapping (never mutated).
        snapshot_id: Stable external snapshot id (the route hashes the bytes).
        snapshot_path: Read-only snapshot path for display/provenance.

    Raises:
        RphProjectionError: The snapshot is not an object of the frozen schema.

    Returns:
        The ``acp3.rph-p.projection.v1`` mapping.
    """
    if not isinstance(snapshot, Mapping):
        raise RphProjectionError("snapshot_invalid", "the snapshot is not a JSON object")
    schema = _text(snapshot.get("schema"))
    if schema != SNAPSHOT_SCHEMA:
        raise RphProjectionError(
            "snapshot_schema_unsupported",
            f"expected snapshot schema {SNAPSHOT_SCHEMA!r}, got {schema!r}",
            params={"expected": SNAPSHOT_SCHEMA, "actual": schema},
        )

    diagnostics: list[dict[str, Any]] = []
    species_nodes: dict[str, dict[str, Any]] = {}
    species_state: dict[str, dict[str, Any]] = {}
    species_index: dict[tuple[str, str], str] = {}
    observations_by_observed: dict[str, list[dict[str, Any]]] = {}
    step_nodes: dict[str, dict[str, Any]] = {}
    edges: dict[str, dict[str, Any]] = {}
    systems_summary: list[dict[str, Any]] = []

    systems = sorted(
        (raw for raw in snapshot.get("systems") or [] if isinstance(raw, Mapping)),
        key=lambda system: _text(system.get("system_id")),
    )

    for system_position, system in enumerate(systems):
        system_id = _text(system.get("system_id")) or f"system_{system_position:03d}"
        system_dft = normalize_dft(system.get("dft"))
        system_diagnostics = _copy_diagnostics(
            system.get("diagnostics"),
            system_id=system_id,
            pointer_prefix=f"/systems/{system_position}/diagnostics",
        )
        diagnostics.extend(system_diagnostics)

        node_ids: list[str] = []
        species_role_by_id: dict[str, str] = {}
        for species_position, raw_species in enumerate(system.get("species") or []):
            if not isinstance(raw_species, Mapping):
                continue
            species_id = _text(raw_species.get("id")) or f"sp_{species_position:03d}"
            role = _text(raw_species.get("role")) or "participant"
            species_role_by_id[species_id] = role
            observed = role == OBSERVED_PRODUCT_ROLE

            canonical = _text(raw_species.get("canonical_isomeric_smiles"))
            if not canonical:
                canonical = _canonicalize_smiles(_text(raw_species.get("smiles"))) or ""
            charge = _as_int_or_none(raw_species.get("charge"))
            multiplicity = _as_int_or_none(raw_species.get("multiplicity"))
            identity_key = canonical_identity_key(canonical, charge, multiplicity)
            identity_kind = "molecule_identity" if identity_key else "unidentified"

            if identity_key:
                node_id = ("rph_observed_" if observed else "rph_species_") + identity_key[
                    len("rph_species_") :
                ]
            else:
                digest = hashlib.sha256(f"{system_id}:{species_id}".encode()).hexdigest()[:16]
                node_id = "rph_unidentified_" + digest

            evidence = _species_conformer_evidence(
                raw_species, system, system_id=system_id
            )
            state = species_state.get(node_id)
            if state is None:
                name = _text(raw_species.get("name"))
                formula = _text(raw_species.get("formula"))
                label = name or formula or (canonical or species_id)
                species_state[node_id] = {
                    "identity_key": identity_key,
                    "canonical_smiles": canonical,
                    "formula": formula,
                    "charge": charge,
                    "multiplicity": multiplicity,
                    "names": {name} if name else set(),
                    "species_ids": {species_id},
                    "system_ids": {system_id},
                    "roles": {role},
                    "observed": observed,
                    "conformer_rows": list(evidence["key_conformers"]),
                    "initial_guess_rows": list(evidence["initial_guess_geometries"]),
                    "conformer_statuses": [evidence["conformer_status"]],
                    "dft_states": [evidence["dft"]],
                    "label": label,
                    "identity_kind": identity_kind,
                }
                species_nodes[node_id] = {
                    "node_id": node_id,
                    "layer": _LAYER_SPECIES,
                    "label": label,
                    "identity_kind": MOLECULE_IDENTITY_KIND if identity_key else NODE_IDENTITY_KIND,
                    "molecule_identity_key": identity_key,
                    "structure_checksum": None,
                    "revision": 0,
                    "claim_status": None,
                    "task_ref": None,
                    "metadata": {},
                }
            else:
                state["species_ids"].add(species_id)
                state["system_ids"].add(system_id)
                state["roles"].add(role)
                state["observed"] = bool(state["observed"] or observed)
                state["conformer_rows"].extend(evidence["key_conformers"])
                state["initial_guess_rows"].extend(evidence["initial_guess_geometries"])
                state["conformer_statuses"].append(evidence["conformer_status"])
                state["dft_states"].append(evidence["dft"])
                if name := _text(raw_species.get("name")):
                    state["names"].add(name)
            species_index[(system_id, species_id)] = node_id
            node_ids.append(node_id)

        system_observations: list[dict[str, Any]] = []
        for observation in system.get("observations") or []:
            observation_map = _as_mapping(observation)
            if not observation_map:
                continue
            observation_id = _text(observation_map.get("id")) or "observation"
            product_refs = [
                _text(ref) for ref in observation_map.get("product_species_refs") or []
            ]
            observed_node_ids = [
                node_id
                for node_id in (
                    species_index.get((system_id, ref)) for ref in product_refs
                )
                if node_id
            ]
            copied_observation = copy.deepcopy(dict(observation_map))
            copied_observation["product_node_ids"] = sorted(set(observed_node_ids))
            system_observations.append(copied_observation)
            for node_id in observed_node_ids:
                observations_by_observed.setdefault(node_id, []).append(
                    {
                        "system_id": system_id,
                        "observation_id": observation_id,
                        "label": _text(observation_map.get("label")) or None,
                        "comparison": _text(observation_map.get("comparison")) or "unknown",
                    }
                )

        system_step_ids: list[str] = []
        for step_position, raw_step in enumerate(system.get("steps") or []):
            step = _as_mapping(raw_step)
            if not step:
                continue
            step_id = _text(step.get("id")) or f"step_{step_position:03d}"
            step_node_id = f"rph_step:{system_id}:{step_id}"
            system_step_ids.append(step_node_id)
            species_refs = [_text(ref) for ref in step.get("species_refs") or []]
            step_nodes[step_node_id] = {
                "node_id": step_node_id,
                "layer": _LAYER_REACTION_STEP,
                "label": _text(step.get("label")) or step_id,
                "identity_kind": NODE_IDENTITY_KIND,
                "molecule_identity_key": None,
                "structure_checksum": None,
                "revision": 0,
                "claim_status": _text(step.get("claim_status")) or None,
                "task_ref": None,
                "metadata": {
                    "system_id": system_id,
                    "step_id": step_id,
                    "species_refs": species_refs,
                },
            }
            for ref in species_refs:
                target = species_index.get((system_id, ref))
                if target is None:
                    diagnostics.append(
                        _diagnostic(
                            "STEP_SPECIES_REF_UNKNOWN",
                            "warning",
                            f"step {step_id} references a species absent from the snapshot",
                            record=system_id,
                            pointer=f"/systems/{system_position}/steps/{step_position}",
                            extra={"species_ref": ref},
                        )
                    )
                    continue
                role = species_role_by_id.get(ref) or "participant"
                edge_id = f"reaction_participant:{step_node_id}->{target}"
                edges.setdefault(
                    edge_id,
                    {
                        "edge_id": edge_id,
                        "relation": "reaction_participant",
                        "from": step_node_id,
                        "to": target,
                        "label": role,
                        "evidence_ref": None,
                        "role": role,
                        "stoichiometry": None,
                    },
                )

        systems_summary.append(
            {
                "system_id": system_id,
                "records": [str(record) for record in system.get("records") or []],
                "family": _text(system.get("family")) or None,
                "status": _text(system.get("status")) or None,
                "reference_state": copy.deepcopy(dict(_as_mapping(system.get("reference_state"))))
                if isinstance(system.get("reference_state"), Mapping)
                else {},
                "species_node_ids": sorted(set(node_ids)),
                "step_node_ids": sorted(system_step_ids),
                "paths": copy.deepcopy(list(system.get("paths") or [])),
                "observations": system_observations,
                "denominators": copy.deepcopy(list(system.get("denominators") or [])),
                "dft": system_dft,
                "diagnostics": system_diagnostics,
            }
        )

    # Finalize species metadata (contract A + provenance) in deterministic order.
    species_depictions: dict[str, str] = {}
    for node_id, state in species_state.items():
        node = species_nodes[node_id]
        dft, mixed_code = _merge_dft(state["dft_states"])
        if mixed_code:
            diagnostics.append(
                _diagnostic(
                    mixed_code,
                    "warning",
                    "the merged species has differing DFT evidence across occurrences",
                    record=",".join(sorted(state["system_ids"])) or None,
                    pointer=f"/graph/nodes/{node_id}",
                )
            )
        if state["conformer_rows"]:
            conformer_status = "available"
        elif "not_connected" in state["conformer_statuses"]:
            conformer_status = "not_connected"
        else:
            conformer_status = "not_registered"
        contract = normalize_conformer_metadata(
            {
                "conformer_status": conformer_status,
                "key_conformers": state["conformer_rows"],
                "dft": dft,
                "initial_guess_geometries": state["initial_guess_rows"],
            }
        )
        observations = observations_by_observed.get(node_id, [])
        metadata: dict[str, Any] = {
            "identity_kind": state["identity_kind"],
            "canonical_smiles": state["canonical_smiles"],
            "formula": state["formula"],
            "charge": state["charge"],
            "multiplicity": state["multiplicity"],
            "identity_scheme": IDENTITY_SCHEME,
            "role": sorted(state["roles"])[0] if state["roles"] else None,
            "roles": sorted(state["roles"]),
            "observed_product": bool(state["observed"]),
            "rph_species_ids": sorted(state["species_ids"]),
            "systems": sorted(state["system_ids"]),
            "source": "RPH-P external snapshot",
        }
        metadata.update(contract)
        if observations:
            metadata["comparisons"] = sorted(
                observations,
                key=lambda item: (item["system_id"], item["observation_id"]),
            )
        node["metadata"] = metadata
        if not state["names"] and not state["canonical_smiles"]:
            node["label"] = node_id
        svg, failure = render_depiction_svg(state["canonical_smiles"])
        if svg is not None:
            species_depictions[node_id] = svg
        else:
            diagnostics.append(
                _diagnostic(
                    failure or "DEPICTION_FAILED",
                    "warning",
                    "no 2D depiction could be generated from the species SMILES",
                    record=",".join(sorted(state["system_ids"])) or None,
                    pointer=f"/graph/nodes/{node_id}",
                )
            )

    nodes = sorted(
        [*species_nodes.values(), *step_nodes.values()], key=_node_sort_key
    )
    ordered_edges = sorted(edges.values(), key=lambda edge: str(edge["edge_id"]))
    identified = sum(
        1 for node in species_nodes.values() if node["molecule_identity_key"]
    )
    if identified and identified == len(species_nodes):
        graph_identity_kind = MOLECULE_IDENTITY_KIND
    elif identified:
        graph_identity_kind = IDENTITY_KIND_MIXED
    else:
        graph_identity_kind = NODE_IDENTITY_KIND

    counts = {
        "species": len(species_nodes),
        "structures": 0,
        "transition_states": 0,
        "task_attempts": 0,
        "reaction_steps": len(step_nodes),
        "edges": len(ordered_edges),
    }

    graph = {
        "schema": GRAPH_SCHEMA,
        "project_id": f"rph-p:{snapshot_id}" if snapshot_id else "rph-p",
        "identity_kind": graph_identity_kind,
        "nodes": nodes,
        "edges": ordered_edges,
        "counts": counts,
        "truncated": False,
        "next_cursor": None,
    }

    from cccp.analysis.structure.network_space import recursive_chemical_space

    participants_by_step: dict[str, list[dict[str, Any]]] = {}
    for edge in ordered_edges:
        if edge.get("relation") == "reaction_participant":
            step_id = str(edge.get("from") or "")
            sp_id = str(edge.get("to") or "")
            if step_id and sp_id:
                participants_by_step.setdefault(step_id, []).append(
                    {
                        "entityId": sp_id,
                        "role": str(edge.get("role") or "other"),
                        "stoichiometry": edge.get("stoichiometry"),
                    }
                )

    cs_species = [
        {
            "id": nid,
            "label": node.get("label") or nid,
            "smiles": (node.get("metadata") or {}).get("canonical_smiles")
            or (node.get("metadata") or {}).get("smiles")
            or "",
            "formula": (node.get("metadata") or {}).get("formula") or "",
            "role": (node.get("metadata") or {}).get("role") or "",
            "claim_status": node.get("claim_status"),
        }
        for nid, node in species_nodes.items()
    ]
    cs_reactions = []
    for sid, snode in step_nodes.items():
        smeta = snode.get("metadata") or {}
        sys_id = str(smeta.get("system_id") or "")
        parts = participants_by_step.get(sid) or [
            {"entityId": species_index[(sys_id, ref)], "role": "other"}
            for ref in (smeta.get("species_refs") or [])
            if (sys_id, ref) in species_index
        ]
        cs_reactions.append(
            {
                "id": sid,
                "system_id": sys_id,
                "label": snode.get("label") or sid,
                "participants": parts,
                "status": snode.get("claim_status") or "observed",
            }
        )
    cs_systems = []
    for sys_row in systems_summary:
        sys_id = str(sys_row.get("system_id") or "").strip()
        if not sys_id:
            continue
        ref_state = sys_row.get("reference_state") or {}
        ref_label = str(ref_state.get("label") or "")
        step_ids = list(sys_row.get("step_node_ids") or [])
        bond_edits = {
            str(step_nodes[sid].get("label") or "")
            for sid in step_ids
            if sid in step_nodes and step_nodes[sid].get("label")
        }
        if sys_row.get("family"):
            bond_edits.add(str(sys_row.get("family")))
        stage_types = set()
        if ref_label:
            stage_types.add(ref_label)
        for p in (sys_row.get("paths") or []):
            if isinstance(p, dict) and p.get("label"):
                stage_types.add(str(p.get("label")).split("/")[0].strip())
        cs_systems.append(
            {
                "id": sys_id,
                "label": str(sys_row.get("family") or sys_id) + f" · {sys_id}",
                "family": str(sys_row.get("family") or ""),
                "status": str(sys_row.get("status") or ""),
                "has_dft": (sys_row.get("dft") or {}).get("status") not in (None, "", "not_connected"),
                "species_ids": list(sys_row.get("species_node_ids") or []),
                "reaction_ids": step_ids,
                "bond_edits": sorted(bond_edits),
                "stage_types": sorted(stage_types),
                "branch_count": len(sys_row.get("paths") or []),
            }
        )
    chemical_space = recursive_chemical_space(
        project_id=graph["project_id"],
        species=cs_species,
        reactions=cs_reactions,
        systems=cs_systems,
    )

    return {
        "schema": PROJECTION_SCHEMA,
        "snapshot": _snapshot_block(
            snapshot, snapshot_id=snapshot_id, snapshot_path=snapshot_path
        ),
        "graph": graph,
        "depictions": species_depictions,
        "diagnostics": diagnostics,
        "systems": systems_summary,
        "chemical_space": chemical_space,
    }
