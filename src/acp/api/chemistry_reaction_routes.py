"""Versioned reaction declarations using the existing Services CAS writer."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from acp.api.chemistry_browse import (
    BROWSE_FILE,
    BrowseIndex,
    MaterialReference,
    browse_metadata,
    task_binding,
)
from acp.api.chemistry_depictions import DEPICTION_FILE, DepictionIndex, attach_depictions
from acp.api.chemistry_graph_projection import TRANSITION_STATE_ROLE, build_chemistry_graph
from acp.api.chemistry_network_v2 import unified_network
from acp.api.v1_routes import _artifact_error, _require_entry_access, _require_job_scope_access
from acp.api.v2_chemistry_network import (
    _claim_store,
    _project_or_404,
)
from acp.api.v2_routes import (
    _authorized_project_file_root,
    _chemistry_source_store,
    _fetch_network_sources,
    _manager,
    _project_file_error,
    _resolve_network_edges,
    _resolve_network_identities,
)
from acp.api.v2_schemas import V2ChemistryGraphEdge, V2ChemistryGraphNode, V2ChemistryGraphResponse
from acp.api.v2_science import _require_project_artifact_read
from acp.results.structure_policy import collection_frame_xyz
from acp_services.contracts.access import AccessAction
from acp_services.data import project_files
from acp_services.data.artifacts import (
    BODY_POLICY_REFUSE,
    ArtifactError,
    ArtifactStore,
    resolve_artifact_read,
)
from acp_services.store.chemistry_claims import (
    ChemistryClaimIdempotencyConflict,
    ChemistryClaimNotFoundError,
    ChemistryClaimRevisionConflict,
)
from acp_services.workspace.entry_authz import EntryClass
from cccp.analysis.identity import identity_fingerprint
from cccp.chemistry.ir.codec import reaction_ir_from_dict
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.network import NetworkStep, parse_network_conditions
from cccp.chemistry.semantic.network import reaction_step
from cccp.io.xyz_validation import parse_single_frame_xyz

__all__ = ["router"]
router = APIRouter()
KIND = "acp3.chemistry.reaction-declaration.v1"
IRC_OBSERVATION_KIND = "acp3.chemistry.irc-observation.v1"
_SNAPSHOT_SCAN_LIMIT = 2000
#: A project larger than the default budget can still be read in full by asking
#: for a bigger one. The ceiling is what bounds server work, not the default.
_SNAPSHOT_SCAN_BUDGET_MIN = 100
_SNAPSHOT_SCAN_BUDGET_MAX = 20000
_STORE_PAGE_SIZE = 500


class UnifiedNode(V2ChemistryGraphNode):
    """Explicit v2 node vocabulary; the legacy model stays closed."""

    layer: Literal[
        "species",
        "structure",
        "conformer",
        "transition_state",
        "task_attempt",
        "reaction_step",
        "task_record",
        "reference",
    ]


class UnifiedEdge(V2ChemistryGraphEdge):
    """Reaction participant connections preserve roles and integer coefficients."""

    relation: Literal[
        "lineage", "shared_structure", "verified_relation", "hypothesis", "reaction_participant"
    ]
    metadata: dict[str, Any] = Field(default_factory=dict)


class UnifiedGraph(V2ChemistryGraphResponse):
    """Bounded v2 snapshot. Truncated source reads never claim completeness."""

    schema_id: Literal["acp3.chemistry.graph.v2"] = Field(
        default="acp3.chemistry.graph.v2", alias="schema"
    )
    nodes: list[UnifiedNode] = Field(default_factory=list)
    edges: list[UnifiedEdge] = Field(default_factory=list)
    counts: dict[str, int] = Field(default_factory=dict)
    diagnostics: list[dict[str, Any]] = Field(default_factory=list)
    claim_records: list[dict[str, Any]] = Field(default_factory=list)
    snapshot_id: str


class Declaration(BaseModel):
    """Scientific declaration, not a supported reaction or execution request."""

    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1] = 1
    project_id: str
    label: str = Field(min_length=1, max_length=200)
    reaction_ir: dict[str, Any]
    source: Literal["manual", "agent", "imported"]
    idempotency_key: str = Field(min_length=1, max_length=200)
    expected_revision: int | None = Field(default=None, ge=1)
    direction: Literal["unspecified", "forward", "reverse", "reversible"] = "unspecified"
    conditions: dict[str, Any] | None = None
    transition_state_refs: list[str] = Field(default_factory=list, max_length=32)
    competing_step_refs: list[str] = Field(default_factory=list, max_length=32)


class CollectionFrame(BaseModel):
    """A single historical geometry with its current collection reference."""

    schema_id: Literal["acp3.chemistry.collection-frame.v1"] = Field(
        default="acp3.chemistry.collection-frame.v1", alias="schema"
    )
    project_id: str
    task_id: str
    material: MaterialReference
    xyz: str


class FrequencyEvidence(BaseModel):
    """Prepared frequency facts for one task attempt; never a scientific verdict."""

    schema_id: Literal["acp3.chemistry.frequency-evidence.v1"] = Field(
        default="acp3.chemistry.frequency-evidence.v1", alias="schema"
    )
    project_id: str
    job_id: str
    attempt: int = Field(ge=1)
    state: Literal["read", "absent", "unavailable"]
    sources: list[dict[str, Any]] = Field(default_factory=list, max_length=8)
    truncated: bool = False
    reasons: list[str] = Field(default_factory=list)


class EndpointArtifact(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    generation: int = Field(ge=1)
    digest: str = Field(pattern=r"^(?:sha256:)?[0-9a-f]{64}$")


class IrcObservation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    project_id: str = Field(min_length=1, max_length=256)
    reaction_revision: int = Field(ge=1)
    transition_state_ref: str = Field(min_length=1, max_length=256)
    job_id: str = Field(min_length=1, max_length=128)
    attempt: int = Field(ge=1)
    forward: EndpointArtifact | None = None
    reverse: EndpointArtifact | None = None


def _body(
    body: Declaration, manager: Any, project: str, *, reaction_id: str | None = None
) -> dict[str, Any]:
    participants = body.reaction_ir.get("participants")
    if not isinstance(participants, list):
        raise HTTPException(422, "reaction_participants_must_be_an_array")
    if len(participants) > 32:
        raise HTTPException(422, "reaction_participant_budget_exceeded")
    external = body.reaction_ir.get("external_participants", [])
    if isinstance(external, list) and len(external) > 32:
        raise HTTPException(422, "external_participant_budget_exceeded")
    try:
        ir = reaction_ir_from_dict(body.reaction_ir)
        step = reaction_step(ir)
        semantics = NetworkStep(
            step_ref=step["step_ref"],
            revision=1,
            reaction_ir=ir,
            direction=body.direction,
            conditions=(
                parse_network_conditions(body.conditions)
                if body.conditions is not None
                else Unknown()
            ),
            transition_state_refs=tuple(body.transition_state_refs),
            actual_endpoint_refs=(),
            claims=(),
        )
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            422, detail={"code": "invalid_reaction_ir", "message": str(exc)}
        ) from exc
    if not step["semantic_ok"]:
        raise HTTPException(422, detail=step["diagnostics"])
    identities = _resolve_network_identities(manager, project, limit=500)
    if identities is None:
        raise HTTPException(503, "identity_registry_unavailable")
    allowed = {row["identity_key"]: row for row in identities}
    if any(p["species_ref"] not in allowed for p in step["participants"]):
        raise HTTPException(404, "Reaction participant not found in project")
    for participant in step["reaction"]["participants"]:
        charge = participant.get("charge")
        registered = allowed[participant["species_ref"]].get("charge")
        if isinstance(charge, int) and registered is not None and charge != registered:
            raise HTTPException(422, "participant_charge_conflicts_with_registered_structure")
    if semantics.transition_state_refs:
        sources, _ = _fetch_network_sources(
            _chemistry_source_store(manager), project, offset=0, target=500
        )
        ts_refs = {
            source.get("content_checksum")
            for source in sources
            if str(source.get("role") or "").upper() == TRANSITION_STATE_ROLE
        }
        if any(ref not in ts_refs for ref in semantics.transition_state_refs):
            raise HTTPException(404, "Transition state structure not found in project")
    if len(set(body.competing_step_refs)) != len(body.competing_step_refs) or (
        reaction_id is not None and reaction_id in body.competing_step_refs
    ):
        raise HTTPException(422, "invalid_competing_step_refs")
    if body.competing_step_refs:
        store = _claim_store(manager)
        for ref in body.competing_step_refs:
            row = store.get(project_id=project, claim_id=ref)
            if row is None or row["claim"].get("kind") != KIND:
                raise HTTPException(404, "Competing reaction not found in project")
        step["competing_step_refs"] = body.competing_step_refs
    step["direction"] = semantics.direction
    step["transition_state_refs"] = list(semantics.transition_state_refs)
    if body.conditions is not None:
        step["conditions"] = semantics.conditions.to_dict()
    return {"kind": KIND, "step": step, "label": body.label, "source": body.source}


def _record(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema": KIND,
        "project_id": row["project_id"],
        "reaction_id": row["claim_id"],
        "revision": row["revision"],
        "declaration": row["claim"],
    }


@router.post("/chemistry/reactions", status_code=201)
def create(body: Declaration, request: Request) -> dict[str, Any]:
    manager = _manager(request)
    project = _project_or_404(request, body.project_id)
    if body.expected_revision is not None:
        raise HTTPException(422, "create must omit expected_revision")
    payload = _body(body, manager, project)
    try:
        row = _claim_store(manager).create(
            project_id=project,
            claim_id="reaction_" + uuid4().hex,
            claim=payload,
            status="not_evaluated",
            relation_kind="hypothesis",
            source=body.source,
            idempotency_key="reaction:" + body.idempotency_key,
        )
    except ChemistryClaimIdempotencyConflict as exc:
        raise HTTPException(409, "idempotency_key_reuse") from exc
    return _record(row)


@router.patch("/chemistry/reactions/{reaction_id}")
def update(reaction_id: str, body: Declaration, request: Request) -> dict[str, Any]:
    manager = _manager(request)
    project = _project_or_404(request, body.project_id)
    store = _claim_store(manager)
    old = store.get(project_id=project, claim_id=reaction_id)
    if old is None or old["claim"].get("kind") != KIND:
        raise HTTPException(404, "Reaction not found")
    if body.source != old["claim"].get("source"):
        raise HTTPException(422, "reaction_provenance_is_immutable")
    if body.expected_revision is None:
        raise HTTPException(422, "expected_revision required")
    old_step = old["claim"]["step"]
    body = body.model_copy(
        update={
            field: old_step[field]
            for field in ("direction", "conditions", "transition_state_refs", "competing_step_refs")
            if field in old_step and field not in body.model_fields_set
        }
    )
    try:
        row = store.update_cas(
            project_id=project,
            claim_id=reaction_id,
            expected_revision=body.expected_revision,
            claim=_body(body, manager, project, reaction_id=reaction_id),
            status="not_evaluated",
            relation_kind="hypothesis",
            source=body.source,
        )
    except ChemistryClaimRevisionConflict as exc:
        raise HTTPException(409, "revision_conflict") from exc
    except ChemistryClaimNotFoundError as exc:
        raise HTTPException(404, "Reaction not found") from exc
    return _record(row)


@router.post("/chemistry/reactions/{reaction_id}/irc-observations", status_code=201)
def attach_irc_observation(
    reaction_id: str, body: IrcObservation, request: Request
) -> dict[str, Any]:
    """Attach validated endpoint artifacts without asserting endpoint equivalence."""
    manager = _manager(request)
    project = _project_or_404(request, body.project_id)
    _require_entry_access(
        request,
        EntryClass.CACHE_READ,
        project_id=project,
        action=AccessAction.WRITE,
        resource_id=reaction_id,
    )
    claims = _claim_store(manager)
    reaction = claims.get(project_id=project, claim_id=reaction_id)
    if reaction is None or reaction["claim"].get("kind") != KIND:
        raise HTTPException(404, "Reaction not found")
    if reaction["revision"] != body.reaction_revision:
        raise HTTPException(409, "reaction_revision_conflict")
    if body.transition_state_ref not in reaction["claim"]["step"].get("transition_state_refs", []):
        raise HTTPException(422, "transition_state_not_declared_for_reaction")
    if body.forward is None and body.reverse is None:
        raise HTTPException(422, "at_least_one_irc_endpoint_required")

    job = _require_job_scope_access(request, body.job_id, action=AccessAction.READ)
    if job is None or (job.project_id or job.spec.project_id) != project:
        raise HTTPException(404, "IRC job not found")
    if job.spec.workflow != "irc":
        raise HTTPException(422, "irc_job_required")
    if job.attempt != body.attempt:
        raise HTTPException(409, "irc_attempt_conflict")
    operations = getattr(manager, "_prepare_operations", None)
    if operations is None:
        raise HTTPException(503, "prepare_service_unavailable")
    store = ArtifactStore(manager.run_root / "artifact-store")
    endpoints = {}
    for direction, selection in (("forward", body.forward), ("reverse", body.reverse)):
        if selection is None:
            endpoints[direction] = {"state": "unknown", "species_ref": Unknown().to_dict()}
            continue
        artifact_id = f"irc_{direction}_endpoint"
        authorization = _require_project_artifact_read(request, project, body.job_id, artifact_id)
        try:
            read = resolve_artifact_read(
                operations,
                store,
                job_id=body.job_id,
                attempt=body.attempt,
                resource_id=artifact_id,
                generation=selection.generation,
                digest=selection.digest,
                permission_scope=authorization.scope,
                max_bytes=project_files.MAX_MAX_BYTES,
                body_policy=BODY_POLICY_REFUSE,
            )
        except ArtifactError as exc:
            raise _artifact_error(exc) from exc
        operation = operations.get(read.ref.operation_id)
        if operation is None or operation.project_id != project:
            raise HTTPException(403, "irc_endpoint_project_mismatch")
        if read.ref.relative_path != f"RESULT/irc/irc_{direction}.xyz":
            raise HTTPException(422, "irc_endpoint_product_path_mismatch")
        if read.truncated or read.masked or len(read.body) != read.size_bytes:
            raise HTTPException(413, "irc_endpoint_read_budget_exceeded")
        try:
            _, symbols = parse_single_frame_xyz(read.body.decode("utf-8"))
        except ValueError as exc:
            raise HTTPException(422, "invalid_irc_endpoint_xyz") from exc
        endpoints[direction] = {
            "state": "observed",
            "artifact_id": artifact_id,
            "generation": read.generation,
            "digest": read.digest,
            "relative_path": read.ref.relative_path,
            "atom_count": len(symbols),
            "species_ref": Unknown().to_dict(),
        }
    current = manager.get(body.job_id)
    if (
        current is None
        or (current.project_id or current.spec.project_id) != project
        or current.attempt != body.attempt
    ):
        raise HTTPException(409, "irc_attempt_conflict")
    observation = {
        "kind": IRC_OBSERVATION_KIND,
        "reaction_id": reaction_id,
        "reaction_revision": body.reaction_revision,
        "transition_state_ref": body.transition_state_ref,
        "job_id": body.job_id,
        "attempt": body.attempt,
        "endpoints": endpoints,
    }
    fingerprint = identity_fingerprint(observation).removeprefix("v2:")
    saved = claims.create(
        project_id=project,
        claim_id="irc_obs_" + fingerprint,
        claim=observation,
        status="not_evaluated",
        relation_kind="hypothesis",
        source=reaction["source"],
        idempotency_key="irc-observation:" + fingerprint,
    )
    return {"observation_id": saved["claim_id"], **saved["claim"]}


def _read_browse_file(request: Request, project: str, path: str) -> project_files.ProjectFileRead:
    root = _authorized_project_file_root(request, project, resource_path=path)
    return project_files.read_project_file(
        project,
        root,
        _manager(request).run_root,
        path=path,
        max_bytes=project_files.MAX_MAX_BYTES,
        max_lines=project_files.MAX_MAX_LINES,
    )


class EnergyEvidence(BaseModel):
    """Prepared per-step energies; the reader never compares them."""

    schema_id: Literal["acp3.chemistry.energy-evidence.v1"] = Field(
        default="acp3.chemistry.energy-evidence.v1", alias="schema"
    )
    project_id: str
    job_id: str
    attempt: int = Field(ge=1)
    state: Literal["read", "absent", "unavailable"]
    sources: list[dict[str, Any]] = Field(default_factory=list, max_length=16)
    truncated: bool = False
    reasons: list[str] = Field(default_factory=list)


@router.get(
    "/projects/{project_id}/chemistry/energy-evidence/{job_id}/{attempt}",
    response_model=EnergyEvidence,
)
def energy_evidence_read(
    project_id: str,
    request: Request,
    job_id: str,
    attempt: int,
) -> dict[str, Any]:
    """Read the task's already-published per-step energies (local, bounded)."""
    from acp.api.chemistry_energy_evidence import energy_evidence

    project = _project_or_404(request, project_id)
    manager = _manager(request)
    record = manager.store.get(job_id)
    if record is None or (record.project_id or record.spec.project_id) != project:
        raise HTTPException(404, "energy_task_not_found")
    if type(record.attempt) is not int or record.attempt != attempt:
        raise HTTPException(404, "energy_attempt_not_found")
    work_dir = getattr(record, "work_dir", None)
    if not work_dir or not Path(str(work_dir)).is_dir():
        return {
            "schema": "acp3.chemistry.energy-evidence.v1",
            "project_id": project,
            "job_id": job_id,
            "attempt": attempt,
            "state": "unavailable",
            "sources": [],
            "truncated": False,
            "reasons": ["task_directory_missing"],
        }
    evidence = energy_evidence(Path(str(work_dir)))
    return {
        "schema": "acp3.chemistry.energy-evidence.v1",
        "project_id": project,
        "job_id": job_id,
        "attempt": attempt,
        **evidence,
    }


@router.get(
    "/projects/{project_id}/chemistry/frequency-evidence/{job_id}/{attempt}",
    response_model=FrequencyEvidence,
)
def frequency_evidence_read(
    project_id: str,
    request: Request,
    job_id: str,
    attempt: int,
) -> dict[str, Any]:
    """Read the task's already-published frequency products (local, bounded).

    A missing product is ``state: "absent"`` — the honest "no evidence", never a
    fabricated zero and never an implicit log parse or remote fetch.
    """
    from acp.api.chemistry_frequency_evidence import frequency_evidence

    project = _project_or_404(request, project_id)
    manager = _manager(request)
    record = manager.store.get(job_id)
    if record is None or (record.project_id or record.spec.project_id) != project:
        raise HTTPException(404, "frequency_task_not_found")
    if type(record.attempt) is not int or record.attempt != attempt:
        raise HTTPException(404, "frequency_attempt_not_found")
    work_dir = getattr(record, "work_dir", None)
    if not work_dir or not Path(str(work_dir)).is_dir():
        return {
            "schema": "acp3.chemistry.frequency-evidence.v1",
            "project_id": project,
            "job_id": job_id,
            "attempt": attempt,
            "state": "unavailable",
            "sources": [],
            "truncated": False,
            "reasons": ["task_directory_missing"],
        }
    evidence = frequency_evidence(Path(str(work_dir)))
    return {
        "schema": "acp3.chemistry.frequency-evidence.v1",
        "project_id": project,
        "job_id": job_id,
        "attempt": attempt,
        **evidence,
    }


@router.get("/projects/{project_id}/chemistry/collection-frame", response_model=CollectionFrame)
def collection_frame(
    project_id: str,
    request: Request,
    response: Response,
    task_id: str = Query(min_length=1, max_length=256),
    path: str = Query(min_length=1, max_length=4096),
    sha256: str = Query(pattern=r"^[0-9a-f]{64}$"),
    frame_index: int = Query(ge=0, lt=project_files.MAX_MAX_LINES),
) -> dict[str, Any]:
    project = _project_or_404(request, project_id)
    tasks = _manager(request).tasks
    task = tasks.get(task_id)
    if task is None or task.get("project_id") != project:
        raise HTTPException(404, "collection_task_not_found")
    try:
        cached = _read_browse_file(request, project, BROWSE_FILE)
        if cached.truncated:
            raise HTTPException(413, "collection_index_read_budget_exceeded")
        index = BrowseIndex.model_validate_json(cached.content)
        records, stale = browse_metadata(index, project, [task])
    except project_files.ProjectFileNotFoundError as exc:
        raise HTTPException(404, "collection_index_not_found") from exc
    except (project_files.ProjectFileError, ValueError) as exc:
        raise HTTPException(503, "collection_index_unavailable") from exc

    record = records.get(task_id)
    if record is None:
        if stale and any(row.task_id == task_id for row in index.tasks):
            raise HTTPException(409, "collection_task_binding_changed")
        raise HTTPException(404, "collection_member_not_found")
    matches = [
        material
        for material in record["materials"]
        if material["role"] == "collection_member"
        and material["path"] == path
        and material["frame_index"] == frame_index
        and material["availability"] == "present"
    ]
    if not matches:
        raise HTTPException(404, "collection_member_not_found")
    if len(matches) != 1 or matches[0]["sha256"] != sha256 or matches[0]["line_start"] is None:
        raise HTTPException(409, "collection_member_reference_changed")
    material = matches[0]
    try:
        source = _read_browse_file(request, project, path)
    except project_files.ProjectFileError as exc:
        raise _project_file_error(exc) from exc
    if source.truncated:
        raise HTTPException(413, "collection_source_read_budget_exceeded")
    if source.sha256 != sha256 or source.returned_bytes != source.size:
        raise HTTPException(409, "collection_source_changed")
    try:
        xyz = collection_frame_xyz(source.content, frame_index, material["line_start"])
    except ValueError as exc:
        raise HTTPException(409, "collection_frame_locator_invalid") from exc
    current = tasks.get(task_id)
    if current is None or task_binding(current) != task_binding(task):
        raise HTTPException(409, "collection_task_binding_changed")
    response.headers["Cache-Control"] = "no-store"
    return {"project_id": project, "task_id": task_id, "material": material, "xyz": xyz}


def _prepared_browse(
    request: Request,
    project: str,
    tasks: list[dict[str, Any]],
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    try:
        cached = _read_browse_file(request, project, BROWSE_FILE)
        if cached.truncated:
            return {}, [{"code": "research_materials_index_truncated"}]
        records, stale = browse_metadata(
            BrowseIndex.model_validate_json(cached.content), project, tasks
        )
    except project_files.ProjectFileNotFoundError:
        return {}, [{"code": "research_materials_index_missing"}]
    except HTTPException as exc:
        if exc.status_code not in {403, 404}:
            raise
        return {}, [{"code": "research_materials_index_unavailable"}]
    except (project_files.ProjectFileError, ValueError):
        return {}, [{"code": "research_materials_index_unavailable"}]
    return records, [
        {"code": "research_materials_binding_mismatch", "count": stale}
    ] if stale else []


def _prepared_depictions(
    request: Request,
    project: str,
    graph: dict[str, Any],
    sources: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    try:
        root = _authorized_project_file_root(request, project, resource_path=DEPICTION_FILE)
        cached = project_files.read_project_file(
            project,
            root,
            _manager(request).run_root,
            path=DEPICTION_FILE,
            max_bytes=project_files.MAX_MAX_BYTES,
            max_lines=project_files.MAX_MAX_LINES,
        )
        if cached.truncated:
            return [{"code": "depiction_index_truncated"}]
        stale = attach_depictions(
            graph, DepictionIndex.model_validate_json(cached.content), project, sources
        )
    except project_files.ProjectFileNotFoundError:
        return [{"code": "depiction_index_missing"}]
    except HTTPException as exc:
        if exc.status_code not in {403, 404}:
            raise
        return [{"code": "depiction_index_unavailable"}]
    except (project_files.ProjectFileError, ValueError):
        return [{"code": "depiction_index_unavailable"}]
    return [{"code": "depiction_binding_mismatch", "count": stale}] if stale else []


@router.get("/projects/{project_id}/chemistry/graph-v2", response_model=UnifiedGraph)
def graph(
    project_id: str,
    request: Request,
    include_browse: bool = False,
    include_depictions: bool = False,
) -> dict[str, Any]:
    """Bounded complete view; partial upstream budgets are explicit, never paged falsely."""
    return _read_graph(project_id, request, include_browse, include_depictions)


@router.get("/projects/{project_id}/chemistry/graph-pages")
def graph_pages(
    project_id: str,
    request: Request,
    response: Response,
    limit: int = Query(default=200, ge=1, le=500),
    cursor: str | None = Query(default=None, max_length=4096),
    scan_budget: int | None = Query(
        default=None,
        ge=_SNAPSHOT_SCAN_BUDGET_MIN,
        le=_SNAPSHOT_SCAN_BUDGET_MAX,
        description=(
            "Rows scanned per source kind. Raise it to finish a project larger than the "
            "default budget; the projection is unchanged for the same value."
        ),
    ),
    include_browse: bool = False,
    include_depictions: bool = False,
) -> dict[str, Any]:
    """Read one coherent page and require reset if the projection has changed."""
    from acp.api.chemistry_snapshot_pages import read_cursor, snapshot_page

    budget = _SNAPSHOT_SCAN_LIMIT if scan_budget is None else scan_budget
    manager = _manager(request)
    key_root = getattr(manager, "run_root", None)
    continuation = read_cursor(cursor, key_root) if cursor is not None else None
    if continuation is not None and continuation["project"] != project_id:
        raise HTTPException(409, "snapshot_changed")
    graph = _read_graph(
        project_id,
        request,
        include_browse,
        include_depictions,
        paged=True,
        scan_budget=budget,
    )
    response.headers["Cache-Control"] = "no-store"
    return snapshot_page(
        graph,
        limit=limit,
        options=(include_browse, include_depictions),
        cursor=cursor,
        continuation=continuation,
        key_root=key_root,
    )


def _snapshot_sources(
    store: Any, project: str, budget: int = _SNAPSHOT_SCAN_LIMIT
) -> tuple[list[dict[str, Any]], bool]:
    rows = []
    cursor = None
    seen = set()
    source_ids = set()
    while len(rows) < budget:
        page = store.query_sources(project_id=project, limit=100, cursor=cursor)
        batch = page["items"]
        for row in batch:
            uid = row.get("source_uid")
            if uid and uid in source_ids:
                raise HTTPException(409, "snapshot_changed")
            if uid:
                source_ids.add(uid)
        rows.extend(batch)
        cursor = page.get("next_cursor")
        if not cursor:
            return rows, False
        if not batch or cursor in seen:
            raise ValueError("invalid source continuation")
        seen.add(cursor)
    return rows[:budget], True


def _read_graph(
    project_id: str,
    request: Request,
    include_browse: bool,
    include_depictions: bool,
    *,
    paged: bool = False,
    scan_budget: int = _SNAPSHOT_SCAN_LIMIT,
) -> dict[str, Any]:
    manager = _manager(request)
    project = _project_or_404(request, project_id)
    try:
        source_store = _chemistry_source_store(manager)
        sources, more = (
            _snapshot_sources(source_store, project, scan_budget)
            if paged
            else _fetch_network_sources(source_store, project, offset=0, target=500)
        )
    except (OSError, ValueError, sqlite3.Error) as exc:
        raise HTTPException(503, "structure_source_store_unavailable") from exc
    try:
        tasks = manager.tasks.list_by_project(
            project, limit=scan_budget + 1 if paged else 500
        )
    except sqlite3.Error as exc:
        raise HTTPException(503, "task_store_unavailable") from exc
    task_overflow = len(tasks) > scan_budget if paged else len(tasks) == 500
    tasks = tasks[:scan_budget]
    if paged:
        by_job = {str(source.get("job_id") or ""): source for source in sources}
        distinct = list(by_job.values())
        edges = []
        edges_more = False
        for offset in range(0, len(distinct), _STORE_PAGE_SIZE):
            chunk, truncated = _resolve_network_edges(
                manager, distinct[offset : offset + _STORE_PAGE_SIZE]
            )
            edges.extend(chunk)
            edges_more |= truncated
    else:
        edges, edges_more = _resolve_network_edges(manager, sources)
    identities = _resolve_network_identities(manager, project, limit=_STORE_PAGE_SIZE)
    identity_overflow = False
    if paged and identities is not None:
        offset = _STORE_PAGE_SIZE
        while len(identities) <= scan_budget:
            extra = _resolve_network_identities(
                manager, project, limit=_STORE_PAGE_SIZE, offset=offset
            )
            if extra is None:
                identities = None
                break
            if not extra:
                break
            identities.extend(extra)
            offset += _STORE_PAGE_SIZE
        if identities is not None:
            identity_overflow = len(identities) > scan_budget
            identities = identities[:scan_budget]
    try:
        store = _claim_store(manager)
        rows = store.list_for_project(
            project_id=project, limit=_STORE_PAGE_SIZE, strict=True
        )
        claim_overflow = len(rows) == _STORE_PAGE_SIZE
        if paged:
            offset = _STORE_PAGE_SIZE
            while len(rows) <= scan_budget:
                batch = store.list_for_project(
                    project_id=project, limit=_STORE_PAGE_SIZE, strict=True, offset=offset
                )
                if not batch:
                    break
                rows.extend(batch)
                offset += _STORE_PAGE_SIZE
            claim_overflow = len(rows) > scan_budget
            rows = rows[:scan_budget]
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "reaction_store_unavailable") from exc
    reactions = [row for row in rows if row["claim"].get("kind") == KIND]
    observations = [
        {"observation_id": row["claim_id"], **row["claim"]}
        for row in rows
        if row["claim"].get("kind") == IRC_OBSERVATION_KIND
    ]
    job_ids = {str(task["job_id"]) for task in tasks if task.get("job_id")}
    job_ids.update(row["job_id"] for row in observations)
    try:
        jobs = manager.store.get_many(sorted(job_ids))
    except sqlite3.Error as exc:
        raise HTTPException(503, "job_store_unavailable") from exc
    attempts = {
        job_id: record.attempt
        for job_id, record in jobs.items()
        if (record.project_id or record.spec.project_id) == project
        and type(record.attempt) is int
        and record.attempt > 0
    }
    tasks = [{**task, "attempt": attempts.get(task.get("job_id"))} for task in tasks]
    input_sources = {}
    for job_id in attempts:
        spec_input = getattr(getattr(jobs[job_id], "spec", None), "input", None)
        ref = spec_input.get("source_ref") if isinstance(spec_input, dict) else None
        if isinstance(ref, dict) and all(
            isinstance(ref.get(key), str) and ref[key] for key in ("job_id", "path", "checksum")
        ):
            input_sources[job_id] = ref
    claims = [
        {**row["claim"], "claim_id": row["claim_id"], "revision": row["revision"]}
        for row in rows
        if row["claim"].get("kind") not in {KIND, IRC_OBSERVATION_KIND}
    ]
    base = build_chemistry_graph(
        project,
        tasks=tasks,
        sources=sources,
        edges_raw=edges,
        claims=claims,
        identities=identities,
        limit=2 * scan_budget + len(edges) * 2 if paged else 2000,
        source_truncated=more,
        edges_truncated=edges_more,
    )
    base["truncated"] = base["truncated"] or task_overflow or claim_overflow or identity_overflow
    browse, diagnostics = _prepared_browse(request, project, tasks) if include_browse else ({}, [])
    if include_depictions:
        for node in base["nodes"]:
            if node["layer"] == "transition_state":
                node["metadata"]["depiction"] = {"state": "ts_not_applicable"}
            elif node["layer"] == "species" and not node["metadata"].get("canonical_smiles"):
                node["metadata"]["depiction"] = {"state": "unknown_topology"}
        diagnostics.extend(_prepared_depictions(request, project, base, sources))
    from acp.api.rph_projects import load_project_rph_projection, merge_rph_projection_into_unified_graph

    rph_proj = load_project_rph_projection(manager, project)
    if not tasks and not sources and not reactions and not claims and not base["nodes"]:
        diagnostics = [
            d
            for d in diagnostics
            if d.get("code") not in {"research_materials_index_missing", "depiction_index_missing"}
        ]
    if paged:
        for condition, code in (
            (more, "snapshot_source_budget_exceeded"),
            (task_overflow, "snapshot_task_budget_exceeded"),
            (claim_overflow, "snapshot_claim_budget_exceeded"),
            (identity_overflow, "snapshot_identity_budget_exceeded"),
            (identities is None, "snapshot_identity_store_unavailable"),
            (edges_more, "snapshot_lineage_budget_exceeded"),
        ):
            if not condition:
                continue
            diagnostic: dict[str, Any] = {"code": code}
            if code.endswith("_budget_exceeded"):
                # Tell the client which budget produced the partial projection so
                # it can retry the first page with a larger, still bounded, one.
                diagnostic["scan_budget"] = scan_budget
            diagnostics.append(diagnostic)
    result = unified_network(
        base,
        reactions=reactions,
        tasks=tasks,
        claims=claims,
        attempts=attempts,
        sources=sources,
        input_sources=input_sources,
        observations=observations,
        browse=browse,
        browse_diagnostics=diagnostics,
    )
    if rph_proj is not None:
        return merge_rph_projection_into_unified_graph(
            result,
            rph_proj,
            project_id=project,
            include_depictions=include_depictions,
        )
    return result
