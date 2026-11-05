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

import logging
import sqlite3
import threading
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request

from acp.api.chemistry_graph_projection import build_chemistry_graph
from acp.api.v1_routes import _command_error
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
from acp_services.store.chemistry_claims import (
    ChemistryClaimIdempotencyConflict,
    ChemistryClaimNotFoundError,
    ChemistryClaimRevisionConflict,
    ChemistryClaimStore,
)

__all__ = ["router"]

logger = logging.getLogger(__name__)

router = APIRouter()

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
        logger.warning(
            "chemistry graph: claim read failed for %s: %s", project_id, exc
        )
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
    )
    return V2ChemistryGraphResponse.model_validate(payload)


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
        raise HTTPException(
            status_code=404, detail=f"Claim not found: {claim_id}"
        ) from exc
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
