"""ACP3 zero-side-effect chemistry preview API (A-PR5 / C1).

One route builds the Chemical IR an import actually produced (the server-side
``source.digest``/``source.relative_path``/``bonds`` facts a client cannot
claim); two previews answer "what would the settled science layer say about this
Chemical IR?" — a semantic diagnostics report and a compiled ``ResearchPlan``
(with an optional single lowering).  All of them are **pure projections**: the
settled layers do all the science, this module adapts HTTP, and nothing here
executes, plans a job or writes state (ANTI-PREVIEW-01).

Endpoints (own gate chain, mounted with its own prefix):

* ``POST /api/v2/chemistry/import`` — ``acp3.chemistry.import.v1`` (import → IR)
* ``POST /api/v2/chemistry/diagnostics`` — ``acp3.chemistry.diagnostics.v1``
* ``POST /api/v2/chemistry/compile-preview`` — ``acp3.chemistry.plan-preview.v1``
* ``GET  /api/v2/chemistry/catalog`` — catalog block + capability view

Design rules:

* **Gate order identical to the existing chemistry network route** — ``_manager``
  → ``_scoped_project_or_404`` → project existence ``404``.  An unknown project
  and a project outside the credential's scope answer the *same* ``detail``
  string, so project existence never leaks.
* **Zero side effects** — no store write, no job/attempt row, no draft, no
  prepare enqueue, no ``_job_read_root``, no ``fetch_catalog``, no executable
  probe, no indexer start, no network.  ``manager.store.counts()`` is identical
  before and after every endpoint (pinned by
  ``tests/test_acp_api_chemistry_preview.py``).
* **No execution facts in the response** — no ``job_id``/``attempt``/``queue``/
  ``account``/``price``/``cost``/``host``/``path``/``argv``/``executable``/
  ``estimated_*``.  Resource, budget and cost are the platform execution
  preflight's business (shown later, A-PR9), not a scientific compilation's.
* **Two-stage honesty** — a compile refusal is a normal ``200`` with
  ``plan: null`` + ``refusal``; a lowering refusal keeps the plan and answers
  ``lowering: {"ok": false, "gaps": [...]}``.  No plan is invented to keep the
  response shape.
* **Request errors are 422 ``input_invalid``** — an unknown ``ir.kind``, an IR
  the codec rejects, a kind that cannot carry a plan and an unknown rulepack all
  answer the frozen envelope with ``params.rule``/``params.where``.  An
  undeclared body field is answered by the application's ``extra="forbid"``
  handler in :mod:`acp.api.server`.
* **Catalog injection** — ``app.state.chemistry_catalog`` (a
  ``FixtureCapabilityCatalog`` or another catalog port) overrides the immutable
  built-in default snapshot; a foundation provider, if one is ever configured,
  lives on ``app.state.chemistry_foundation``.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from acp.api import chemistry_import, chemistry_preview
from acp.api.chemistry_import import ChemistryImportError
from acp.api.chemistry_preview import ChemistryPreviewError
from acp.api.v1_routes import _command_error
from acp.api.v2_routes import _manager, _scoped_project_or_404
from acp.api.v2_schemas import (
    V2ChemistryCatalogResponse,
    V2ChemistryCompilePreviewRequest,
    V2ChemistryCompilePreviewResponse,
    V2ChemistryDiagnosticsRequest,
    V2ChemistryDiagnosticsResponse,
    V2ChemistryImportRequest,
    V2ChemistryImportResponse,
)

__all__ = ["router"]

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v2/chemistry", tags=["chemistry-preview"])


def _project_or_404(request: Request, project_id: str) -> str:
    """Resolve the project with the chemistry network route's exact gate order."""
    manager = _manager(request)
    scoped = _scoped_project_or_404(request, project_id)
    if manager.projects.get_project(scoped) is None:
        raise HTTPException(status_code=404, detail=f"Project not found: {scoped}")
    return scoped


def _snapshot(request: Request) -> chemistry_preview.ChemistryCatalogSnapshot:
    """Return the catalog snapshot of this application (injected or built-in).

    Reading ``app.state`` is not a probe: an injected snapshot was verified by
    whoever put it there, and the default is the immutable built-in projection.
    Neither path imports software, touches a DB or performs network I/O.
    """
    injected = getattr(request.app.state, "chemistry_catalog", None)
    if injected is None:
        return chemistry_preview.default_catalog_snapshot()
    return chemistry_preview.catalog_from_port(injected)


def _foundation(request: Request) -> Any:
    """Return the configured perception provider, or ``None`` (never a probe)."""
    return getattr(request.app.state, "chemistry_foundation", None)


def _input_error(exc: ChemistryPreviewError) -> HTTPException:
    """Map a typed request rejection onto the frozen ``422 input_invalid``."""
    return _command_error(
        422,
        "input_invalid",
        exc.message,
        params={"rule": exc.rule, "where": exc.where},
        retryable=False,
    )


@router.post("/diagnostics", response_model=V2ChemistryDiagnosticsResponse)
def chemistry_diagnostics(
    body: V2ChemistryDiagnosticsRequest, request: Request
) -> Any:
    """Return the semantic diagnostics of one Chemical IR (zero side effects).

    The IR is decoded through its canonical codec (a hand parse is never used),
    validated by :mod:`cccp.chemistry.semantic`, and projected onto the frozen
    diagnostics wire shape.  ``include_foundation`` only decides whether the two
    perception codes are reported: with it true and no provider configured the
    request still succeeds and carries the single
    ``chem.ir.perception_unavailable`` warning — never a 500.
    """
    project_id = _project_or_404(request, body.project_id)
    try:
        decoded = chemistry_preview.decode_ir(body.ir.kind, body.ir.payload)
    except ChemistryPreviewError as exc:
        raise _input_error(exc) from exc
    payload = chemistry_preview.diagnostics_preview(
        project_id=project_id,
        decoded=decoded,
        include_foundation=body.include_foundation,
        foundation=_foundation(request),
    )
    return V2ChemistryDiagnosticsResponse.model_validate(payload)


@router.post("/compile-preview", response_model=V2ChemistryCompilePreviewResponse)
def chemistry_compile_preview(
    body: V2ChemistryCompilePreviewRequest, request: Request
) -> Any:
    """Return the compiled research plan (+ optional lowering) of one IR.

    Compilation and lowering are reported separately and honestly: a compile
    refusal answers ``200`` with ``plan: null`` and the compiler's refusal
    record, a lowering refusal keeps the plan and reports its capability gaps.
    ``preview_fingerprint`` is the plan digest itself, emitted once and reused.
    """
    project_id = _project_or_404(request, body.project_id)
    try:
        decoded = chemistry_preview.decode_ir(body.ir.kind, body.ir.payload)
        payload = chemistry_preview.compile_preview(
            project_id=project_id,
            decoded=decoded,
            snapshot=_snapshot(request),
            rulepack_id=body.rulepack_id,
            include_lowering=body.include_lowering,
        )
    except ChemistryPreviewError as exc:
        raise _input_error(exc) from exc
    return V2ChemistryCompilePreviewResponse.model_validate(payload)


@router.get("/catalog", response_model=V2ChemistryCatalogResponse)
def chemistry_catalog(
    request: Request,
    project_id: str | None = Query(default=None),
) -> Any:
    """Return the capability catalog block + capability view (no side effects).

    The catalog is platform-wide, so ``project_id`` is optional; when it is sent
    the ordinary gate chain runs, so a caller cannot use this read to probe
    whether a project exists outside its scope.
    """
    if project_id is not None:
        _project_or_404(request, project_id)
    snapshot = _snapshot(request)
    return V2ChemistryCatalogResponse.model_validate(
        {
            "schema": chemistry_preview.CATALOG_PREVIEW_SCHEMA_ID,
            "preview_only": True,
            "catalog": chemistry_preview.catalog_block(snapshot),
            "capability_view": chemistry_preview.capability_view(snapshot),
        }
    )


@router.post("/import", response_model=V2ChemistryImportResponse)
def chemistry_import_preview(body: V2ChemistryImportRequest, request: Request) -> Any:
    """Build a Chemical IR from one import source (``acp3.chemistry.import.v1``).

    Closes the C1 loop gap: a client can describe an import, but ``source.digest``,
    ``source.relative_path`` and the perceived ``bonds`` are server-side facts, so
    the IR must be built here.  This route is still a preview — zero side effects:
    no store/job/attempt/draft write, no prepare, no remote transfer, no executable
    probe.  A degraded perception is reported (``foundation.available=false`` plus
    a closed-set ``reason`` and warnings), never papered over with a fabricated
    bond graph; a request that cannot produce an honest IR answers the frozen
    ``input_invalid`` envelope (``422``) or a typed ``409`` for an asset this
    surface must not fetch.
    """
    project_id = _project_or_404(request, body.project_id)
    foundation = _foundation(request)
    if foundation is None:
        # No provider was injected: the shipped default answers, or refuses with a
        # typed reason.  Nothing is probed and no structure is ever invented.
        foundation = chemistry_import.default_foundation()
    try:
        payload = chemistry_import.import_preview(
            project_id=project_id,
            source=chemistry_import.ImportSource(
                kind=body.source.kind,
                value=body.source.value,
                relative_path=body.source.relative_path,
                charge=body.source.charge,
                multiplicity=body.source.multiplicity,
            ),
            foundation=foundation,
            format_hint=body.format_hint,
            manager=_manager(request),
        )
    except ChemistryImportError as exc:
        raise _command_error(
            exc.status,
            "input_invalid",
            exc.message,
            params={"rule": exc.rule, "where": exc.where},
            retryable=False,
        ) from exc
    return V2ChemistryImportResponse.model_validate(payload)
