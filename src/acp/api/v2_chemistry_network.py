"""ACP3 chemistry graph + claim API (A-PR6).

Contract: ``docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md``
§11 (versioned network extension; new writes go through Services CAS, GET stays
cache-only, missing evidence is ``unassessed`` and never an edge).

Endpoints (mounted under ``/api/v2``):

===============================================  ===========================
``GET   /projects/{project_id}/chemistry/graph``  ``acp3.chemistry.graph.v1``
``POST  /chemistry/claims``                       create revision 1 (201)
``PATCH /chemistry/claims/{claim_id}``            CAS update (200)
===============================================  ===========================

Design rules:

* **Gate order identical to the existing network route** — ``_manager`` →
  ``_scoped_project_or_404`` → project existence 404.  An unknown project and a
  project outside the credential's scope answer the *same* ``detail`` string.
* **The graph GET is cache-only** — it reuses the B0/B1 read helpers
  (``_fetch_network_sources`` / ``_resolve_network_identities`` /
  ``_resolve_network_edges``) and projects them with the pure
  :mod:`acp.api.chemistry_graph_projection`; it never calls
  ``_job_read_root``, ``fetch_catalog``, ``indexer.ensure_started()``, a prepare
  enqueue or any write.  The single allowed exception is the existing lazy
  ``StructureSourceStore`` idempotent DDL, exactly like the network route.
  Contract-A conformer metadata additionally reads **already-produced local**
  Confsearch structure-viewer catalogs through the same thin policy the
  ``structure-viewer`` endpoint uses — read-only, bounded
  (:data:`CONFORMER_TASK_BUDGET`) and degrading to the explicit empty state.
  No remote catalog is fetched.
* **Writes are case-guarded** — create is idempotent per
  ``(project_id, idempotency_key)``; patch requires ``expected_revision`` and a
  stale value answers the frozen ``revision_conflict`` envelope.  The claim
  store lives in ``acp_services.store.chemistry_claims`` (Services CAS owner);
  this module only adapts HTTP.
* **A claim is not an execution fact** — creating/updating a claim never
  touches a job, never advances a status and never marks a computation as
  supported.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from acp.api.chemistry_graph_projection import build_chemistry_graph
from acp.api.v1_routes import _artifact_error, _command_error, _require_entry_access
from acp.api.v2_routes import (
    _chemistry_source_store,
    _fetch_network_sources,
    _manager,
    _resolve_network_edges,
    _resolve_network_identities,
    _scoped_project_or_404,
)
from acp.api.v2_schemas import (
    V2ChemistryClaimCreateRequest,
    V2ChemistryClaimPatchRequest,
    V2ChemistryClaimRecord,
    V2ChemistryGraphResponse,
)
from acp_services.contracts.access import AccessAction
from acp_services.data.artifacts import ArtifactError, ArtifactStore
from acp_services.data.transfer import sha256_bytes
from acp_services.store.chemistry_claims import (
    ChemistryClaimIdempotencyConflict,
    ChemistryClaimNotFoundError,
    ChemistryClaimRevisionConflict,
    ChemistryClaimStore,
)
from acp_services.workspace.entry_authz import EntryClass

__all__ = ["router"]

logger = logging.getLogger(__name__)

router = APIRouter()
_SPACE_RESOURCE = "molecular-space"
_SPACE_REPORT_SCHEMA = "acp3.chemistry.space-analysis.v1"
_SPACE_INPUT_LIMIT = 500


class SpaceAnalysisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    distance_threshold: float = Field(default=0.4, ge=0, le=1, allow_inf_nan=False)


def _space_bytes(payload: Any) -> bytes:
    return json.dumps(
        payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


def _space_input(manager: Any, project: str) -> list[dict[str, Any]]:
    from cccp.analysis.structure.identity import SCHEME

    identities = _resolve_network_identities(manager, project, limit=_SPACE_INPUT_LIMIT)
    if identities is None:
        raise HTTPException(503, "identity_registry_unavailable")
    if len(identities) >= _SPACE_INPUT_LIMIT:
        remaining = _resolve_network_identities(
            manager, project, limit=1, offset=_SPACE_INPUT_LIMIT
        )
        if remaining is None:
            raise HTTPException(503, "identity_registry_unavailable")
        if remaining or len(identities) > _SPACE_INPUT_LIMIT:
            raise HTTPException(413, "chemical_space_input_budget_exceeded")
    try:
        sources = _chemistry_source_store(manager)
        ts_keys = set()
        cursor = None
        seen = set()
        for _ in range(5):
            page = sources.query_sources(project_id=project, role="TS", limit=100, cursor=cursor)
            ts_keys.update(row.get("molecule_identity_key") for row in page["items"])
            cursor = page.get("next_cursor")
            if cursor is None:
                break
            if cursor in seen:
                raise ValueError("repeated TS source cursor")
            seen.add(cursor)
        else:
            raise HTTPException(413, "chemical_space_ts_source_budget_exceeded")
    except (sqlite3.Error, OSError, ValueError) as exc:
        raise HTTPException(503, "chemical_space_ts_source_unavailable") from exc
    return [
        {
            "id": row["identity_key"],
            "smiles": row.get("canonical_smiles"),
            "charge": row.get("charge"),
            "multiplicity": row.get("multiplicity"),
            "scheme": row.get("scheme"),
            "exclusion": "transition_state_requires_geometry"
            if row["identity_key"] in ts_keys
            else "unsupported_identity_scheme"
            if row.get("scheme") != SCHEME
            else None,
        }
        for row in sorted(identities, key=lambda row: row["identity_key"])
    ]


@router.post("/projects/{project_id}/chemistry/space-analyses", status_code=201)
def create_space_analysis(
    project_id: str, body: SpaceAnalysisRequest, request: Request
) -> dict[str, Any]:
    """Analyze a complete bounded project cohort and publish it as a Data artifact."""
    project = _project_or_404(request, project_id)
    for action in (AccessAction.READ, AccessAction.WRITE):
        _require_entry_access(
            request,
            EntryClass.CACHE_READ,
            project_id=project,
            action=action,
            resource_id=_SPACE_RESOURCE,
        )
    manager = _manager(request)
    records = _space_input(manager, project)
    try:
        import numpy as np

        from cccp.analysis.structure.network_space import molecular_space

        result = molecular_space(
            [row for row in records if row["exclusion"] is None],
            distance_threshold=body.distance_threshold,
            min_objects_for_clustering=3,
        )
    except ImportError as exc:
        raise HTTPException(503, "chemical_space_dependency_unavailable") from exc
    result["excluded"].extend(
        {"id": row["id"], "reason": row["exclusion"]} for row in records if row["exclusion"]
    )
    ids = result["object_ids"]
    stress = None
    if len(ids) > 1:
        distances = np.asarray(result["distance_matrix"])
        norm = float(np.linalg.norm(distances))
        if norm > 0:
            coords = np.asarray([result["reference_positions"][key] for key in ids])
            display_distances = np.linalg.norm(coords[:, None, :] - coords[None, :, :], axis=2)
            stress = float(np.linalg.norm(display_distances - distances) / norm)
    report = {
        "schema": _SPACE_REPORT_SCHEMA,
        "project_id": project,
        "algorithm_version": 1,
        "numpy_version": np.__version__,
        "input_digest": "sha256:" + sha256_bytes(_space_bytes(records)),
        "inputs": records,
        "analysis": result,
        "quality": {"normalized_distance_stress": stress, "eligible_objects": len(ids)},
    }
    try:
        ref = ArtifactStore(manager.run_root / "artifact-store").publish_project(
            project_id=project, resource_id=_SPACE_RESOURCE, body=_space_bytes(report)
        )
    except ArtifactError as exc:
        raise _artifact_error(exc) from exc
    return {"artifact_ref": ref.to_dict(), "report": report}


@router.get("/projects/{project_id}/chemistry/space-analyses")
def read_space_analysis(
    project_id: str,
    request: Request,
    response: Response,
    digest: str = Query(pattern=r"^(?:sha256:)?[0-9a-f]{64}$"),
) -> dict[str, Any]:
    """Restore the requested report and compare its immutable inputs to the registry."""
    project = _project_or_404(request, project_id)
    _require_entry_access(
        request,
        EntryClass.CACHE_READ,
        project_id=project,
        action=AccessAction.READ,
        resource_id=_SPACE_RESOURCE,
    )
    manager = _manager(request)
    try:
        ref, data = ArtifactStore(manager.run_root / "artifact-store").read_project(
            project_id=project, resource_id=_SPACE_RESOURCE, digest=digest
        )
    except ArtifactError as exc:
        raise _artifact_error(exc) from exc
    try:
        report = json.loads(data)
        if (
            report["schema"] != _SPACE_REPORT_SCHEMA
            or report["project_id"] != project
            or report["input_digest"] != "sha256:" + sha256_bytes(_space_bytes(report["inputs"]))
        ):
            raise ValueError("unexpected report identity")
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, "chemical_space_report_invalid") from exc
    try:
        current_digest = "sha256:" + sha256_bytes(_space_bytes(_space_input(manager, project)))
    except HTTPException as exc:
        state = "unverified"
        reasons = [exc.detail]
    else:
        state = "current" if current_digest == report["input_digest"] else "stale"
        reasons = [] if state == "current" else ["input_snapshot_changed"]
    response.headers["Cache-Control"] = "no-store"
    return {"artifact_ref": ref.to_dict(), "report": report, "state": state, "reasons": reasons}


@router.post("/projects/{project_id}/chemistry/space-preview")
def project_space_preview(project_id: str, request: Request) -> dict[str, Any]:
    """Explicit bounded analysis of registered topologies; no store writes/QC."""
    from cccp.analysis.structure.network_space import molecular_space

    manager = _manager(request)
    project_id = _project_or_404(request, project_id)
    identities = _resolve_network_identities(manager, project_id, limit=500)
    if identities is None:
        raise HTTPException(status_code=503, detail="identity_registry_unavailable")
    truncated = len(identities) > 500
    identities = identities[:500]
    records = [
        {
            "id": row["identity_key"],
            "smiles": row.get("canonical_smiles"),
            "charge": row.get("charge"),
            "multiplicity": row.get("multiplicity"),
        }
        for row in identities
    ]
    try:
        result = molecular_space(records)
    except ImportError as exc:
        raise HTTPException(
            status_code=503, detail="chemical_space_dependency_unavailable"
        ) from exc
    result["project_id"] = project_id
    result["preview_only"] = True
    result["possibly_truncated"] = truncated or len(records) == 500
    return result


#: Sources scanned per graph request.  The graph must answer from a bounded
#: cache-only SELECT budget (same 100-row page and page budget as the network
#: route), so the node view is bounded and partial scans are reported as
#: ``truncated`` instead of silently shrinking the graph.
GRAPH_SOURCE_BUDGET = 500

#: Claim-page bound of the graph read (a single project never returns more
#: claims than this into one projection).
GRAPH_CLAIM_LIMIT = 500

_claim_stores: dict[str, ChemistryClaimStore] = {}
_claim_stores_lock = threading.Lock()

#: Upper bound of local Confsearch structure-viewer catalogs read for one graph
#: response.  Contract A conformer metadata is a bounded read-only enrichment:
#: the graph stays one bounded projection and every task beyond the budget keeps
#: the explicit "not registered" empty state instead of blocking the request.
CONFORMER_TASK_BUDGET = 25

#: Workflow whose catalog carries ranked conformers (the only conformer source
#: wired in this round; other workflows keep the empty state).
_CONFORMER_WORKFLOW = "Confsearch"


def _fetch_conformer_payloads(tasks: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Collect local Confsearch structure-viewer catalogs for contract A.

    The graph GET stays cache-only toward the platform store: this helper only
    *reads already-produced local task artifacts* through the same
    ``build_structure_viewer_payload`` thin policy the structure-viewer endpoint
    uses.  Remote (SFTP) tasks, non-Confsearch workflows, missing directories and
    unreadable manifests all degrade to "no catalog" (empty state) — the graph
    must never fail because conformer enrichment failed.  Bounded by
    :data:`CONFORMER_TASK_BUDGET`, no job is created, prepared or written.
    """
    from acp.results.structure_viewer import StructureViewerError, build_structure_viewer_payload

    payloads: dict[str, dict[str, Any]] = {}
    for row in tasks:
        if len(payloads) >= CONFORMER_TASK_BUDGET:
            break
        workflow = str(row.get("workflow") or "").strip()
        if workflow != _CONFORMER_WORKFLOW:
            continue
        if str(row.get("storage_mode") or "") != "local":
            continue
        task_id = str(row.get("task_id") or row.get("job_id") or "").strip()
        task_dir = str(row.get("node_path") or "").strip()
        if not task_id or not task_dir:
            continue
        try:
            payload = build_structure_viewer_payload(
                Path(task_dir),
                job_id=task_id,
                workflow=workflow,
                job_status=str(row.get("status") or ""),
            )
        except StructureViewerError as exc:
            logger.debug("conformer metadata: catalog refused for %s: %s", task_id, exc)
            continue
        except (OSError, ValueError) as exc:
            logger.debug("conformer metadata: catalog unavailable for %s: %s", task_id, exc)
            continue
        payloads[task_id] = payload.to_dict()
    return payloads



def _project_or_404(request: Request, project_id: str) -> str:
    """Resolve the project with the network route's exact gate order."""
    manager = _manager(request)
    scoped = _scoped_project_or_404(request, project_id)
    if manager.projects.get_project(scoped) is None:
        raise HTTPException(status_code=404, detail=f"Project not found: {scoped}")
    return scoped


def _claim_store(manager: Any) -> ChemistryClaimStore:
    """Return the process-wide claim store for the jobs DB (read-only until write)."""
    db_path = str(manager.store.db_path)
    with _claim_stores_lock:
        store = _claim_stores.get(db_path)
        if store is None:
            store = ChemistryClaimStore(db_path)
            _claim_stores[db_path] = store
        return store


def _cursor_offset(cursor: str | None) -> int:
    """Decode the opaque decimal node offset; anything else is a 400."""
    if cursor is None or not str(cursor).strip():
        return 0
    text = str(cursor).strip()
    if not text.isdigit():
        raise HTTPException(status_code=400, detail="invalid_cursor")
    return int(text)


def _project_claims(manager: Any, project_id: str) -> list[dict[str, Any]]:
    """Read stored claims for the graph projection (a failed read means none).

    A missing/broken claim table must not break the graph: the projection then
    reports ``claim_status: null`` everywhere, which is exactly "unassessed".
    """
    try:
        rows = _claim_store(manager).list_for_project(
            project_id=project_id, limit=GRAPH_CLAIM_LIMIT
        )
    except (sqlite3.Error, OSError) as exc:
        logger.warning("chemistry graph: claim read failed for %s: %s", project_id, exc)
        return []
    claims: list[dict[str, Any]] = []
    for row in rows:
        body = dict(row.get("claim") or {})
        body["claim_id"] = row.get("claim_id")
        body["revision"] = int(row.get("revision") or 0)
        claims.append(body)
    return claims


def _claim_record(row: dict[str, Any]) -> V2ChemistryClaimRecord:
    """Map one stored claim row onto the frozen response model."""
    body = dict(row.get("claim") or {})
    return V2ChemistryClaimRecord.model_validate(
        {
            "claim_id": row.get("claim_id"),
            "project_id": row.get("project_id"),
            "revision": int(row.get("revision") or 0),
            "statement": body.get("statement", ""),
            "relation_kind": body.get("relation_kind") or row.get("relation_kind"),
            "species_refs": body.get("species_refs") or [],
            "structure_refs": body.get("structure_refs") or [],
            "task_refs": body.get("task_refs") or [],
            "conclusion": body.get("conclusion") or row.get("status"),
            "evidence_refs": body.get("evidence_refs") or [],
            "source": body.get("source") or row.get("source") or "manual",
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }
    )


@router.get(
    "/projects/{project_id}/chemistry/graph",
    response_model=V2ChemistryGraphResponse,
)
def project_chemistry_graph(
    project_id: str,
    request: Request,
    limit: int = Query(default=200, ge=1, le=500),
    cursor: str | None = Query(default=None),
) -> V2ChemistryGraphResponse:
    """Return the ACP3 chemistry graph for a project (read-only, cache-only).

    Layers come from persisted rows: molecule groups → ``species``, structure
    versions → ``structure`` (``transition_state`` when the structure-source role
    says TS), lineage endpoints → ``task_attempt``.  Edges are the persisted
    ``lineage`` relations plus stored-claim ``verified_relation``/``hypothesis``
    relations whose endpoints are both in this response.  Over-limit answers
    ``truncated`` with an opaque ``next_cursor``; nothing is dropped silently.
    """
    manager = _manager(request)
    project_id = _project_or_404(request, project_id)
    offset = _cursor_offset(cursor)

    tasks = manager.tasks.list_by_project(project_id, limit=limit)
    try:
        sources, more_sources = _fetch_network_sources(
            _chemistry_source_store(manager),
            project_id,
            offset=0,
            target=GRAPH_SOURCE_BUDGET,
        )
    except ValueError as exc:
        logger.warning("chemistry graph: source query failed for %s: %s", project_id, exc)
        raise HTTPException(status_code=400, detail="invalid_cursor") from exc

    identities = _resolve_network_identities(manager, project_id, limit=limit)
    edges_raw, edges_truncated = _resolve_network_edges(manager, sources)

    payload = build_chemistry_graph(
        project_id,
        tasks=tasks,
        sources=sources,
        edges_raw=edges_raw,
        claims=_project_claims(manager, project_id),
        limit=limit,
        offset=offset,
        identities=identities,
        source_truncated=more_sources,
        edges_truncated=edges_truncated,
        conformer_payloads=_fetch_conformer_payloads(tasks),
    )
    return V2ChemistryGraphResponse.model_validate(payload)


@router.get("/projects/{project_id}/chemistry/recursive-space")
def project_recursive_chemical_space(
    project_id: str,
    request: Request,
    limit: int = Query(default=200, ge=1, le=500),
) -> dict[str, Any]:
    """Return 4-level Recursive Chemical Space snapshot for a native ACP project."""
    from acp.api.rph_projects import load_project_rph_projection
    from cccp.analysis.structure.network_space import recursive_chemical_space

    manager = _manager(request)
    project_id = _project_or_404(request, project_id)
    rph_proj = load_project_rph_projection(manager, project_id)
    if rph_proj is not None and isinstance(rph_proj.get("chemical_space"), dict):
        space = dict(rph_proj["chemical_space"])
        space["projectId"] = project_id
        return space
    tasks = manager.tasks.list_by_project(project_id, limit=limit)
    try:
        sources, more_sources = _fetch_network_sources(
            _chemistry_source_store(manager),
            project_id,
            offset=0,
            target=GRAPH_SOURCE_BUDGET,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="invalid_cursor") from exc
    identities = _resolve_network_identities(manager, project_id, limit=limit)
    edges_raw, edges_truncated = _resolve_network_edges(manager, sources)
    graph = build_chemistry_graph(
        project_id,
        tasks=tasks,
        sources=sources,
        edges_raw=edges_raw,
        claims=_project_claims(manager, project_id),
        limit=limit,
        offset=0,
        identities=identities,
        source_truncated=more_sources,
        edges_truncated=edges_truncated,
        conformer_payloads=_fetch_conformer_payloads(tasks),
    )

    cs_species: list[dict[str, Any]] = []
    cs_conformers: list[dict[str, Any]] = []
    cs_reactions: list[dict[str, Any]] = []
    for node in graph.get("nodes") or []:
        layer = node.get("layer")
        meta = node.get("metadata") or {}
        if layer == "species":
            nid = str(node.get("node_id") or "")
            cs_species.append(
                {
                    "id": nid,
                    "label": node.get("label") or nid,
                    "smiles": meta.get("canonical_smiles") or meta.get("smiles") or "",
                    "formula": meta.get("formula") or "",
                    "role": meta.get("role") or "",
                    "claim_status": node.get("claim_status"),
                    "has_dft": bool(meta.get("dft") and meta["dft"].get("status") not in (None, "", "not_connected")),
                }
            )
            for idx, conf in enumerate(meta.get("key_conformers") or []):
                if not isinstance(conf, dict):
                    continue
                cs_conformers.append(
                    {
                        "id": str(conf.get("conformer_id") or conf.get("id") or f"{nid}:conf:{idx}"),
                        "species_id": nid,
                        "label": str(conf.get("label") or conf.get("conformer_id") or f"Conf {idx + 1}"),
                        "energy": conf.get("energy_hartree") or conf.get("energy"),
                        "coordinates": conf.get("coordinates"),
                        "source": conf.get("source") or "Confsearch",
                    }
                )
        elif layer == "conformer":
            parent_ref = str(meta.get("species_ref") or meta.get("species_id") or node.get("molecule_identity_key") or "")
            if parent_ref:
                cs_conformers.append(
                    {
                        "id": str(node.get("node_id") or ""),
                        "species_id": parent_ref,
                        "label": str(node.get("label") or node.get("node_id") or ""),
                        "energy": meta.get("energy_hartree") or meta.get("energy"),
                        "coordinates": meta.get("coordinates"),
                        "source": "ACP",
                    }
                )
        elif layer == "reaction_step":
            cs_reactions.append(
                {
                    "id": str(node.get("node_id") or ""),
                    "system_id": "sys:default",
                    "label": node.get("label") or node.get("node_id") or "",
                    "participants": [],
                    "status": node.get("claim_status") or "observed",
                }
            )

    return recursive_chemical_space(
        project_id=project_id,
        species=cs_species,
        reactions=cs_reactions,
        conformers=cs_conformers,
        systems=[],
    )


@router.post(
    "/chemistry/claims",
    status_code=201,
    response_model=V2ChemistryClaimRecord,
)
def create_chemistry_claim(
    body: V2ChemistryClaimCreateRequest, request: Request
) -> V2ChemistryClaimRecord:
    """Create revision 1 of a claim; a replayed idempotency key returns it again."""
    manager = _manager(request)
    project_id = _project_or_404(request, body.project_id)
    if body.expected_revision is not None:
        raise _command_error(
            400,
            "input_invalid",
            "a claim create must not send expected_revision",
            params={"field": "expected_revision", "rule": "create_revision_forbidden"},
            retryable=False,
        )

    claim = body.claim.model_dump(mode="json")
    try:
        row = _claim_store(manager).create(
            project_id=project_id,
            claim_id="claim_" + uuid4().hex,
            claim=claim,
            status=str(claim["conclusion"]),
            relation_kind=str(claim["relation_kind"]),
            source=str(claim["source"]),
            idempotency_key=body.idempotency_key,
        )
    except ChemistryClaimIdempotencyConflict as exc:
        raise _command_error(
            409,
            "idempotency_key_reuse",
            str(exc),
            params={"rule": "idempotency_key_reuse"},
            retryable=False,
        ) from exc
    return _claim_record(row)


@router.patch(
    "/chemistry/claims/{claim_id}",
    response_model=V2ChemistryClaimRecord,
)
def update_chemistry_claim(
    claim_id: str, body: V2ChemistryClaimPatchRequest, request: Request
) -> V2ChemistryClaimRecord:
    """CAS-update one claim revision; a stale ``expected_revision`` is a 409.

    The claim is looked up **inside** the body's project scope, so a claim of
    another project is indistinguishable from an unknown one (404).
    """
    manager = _manager(request)
    project_id = _project_or_404(request, body.project_id)
    claim = body.claim.model_dump(mode="json")
    previous = _claim_store(manager).get(project_id=project_id, claim_id=claim_id)
    if previous is not None and previous["claim"].get("kind"):
        raise HTTPException(409, "versioned_record_requires_its_own_endpoint")
    try:
        row = _claim_store(manager).update_cas(
            project_id=project_id,
            claim_id=claim_id,
            expected_revision=body.expected_revision,
            claim=claim,
            status=str(claim["conclusion"]),
            relation_kind=str(claim["relation_kind"]),
            source=str(claim["source"]),
        )
    except ChemistryClaimNotFoundError as exc:
        raise HTTPException(status_code=404, detail=f"Claim not found: {claim_id}") from exc
    except ChemistryClaimRevisionConflict as exc:
        raise _command_error(
            409,
            "revision_conflict",
            str(exc),
            params={
                "expected_revision": exc.expected_revision,
                "current_revision": exc.current_revision,
            },
            retryable=False,
        ) from exc
    return _claim_record(row)
