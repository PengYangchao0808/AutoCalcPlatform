"""
API v2 Schemas
==============

Pydantic models for the project-task ``/api/v2`` surface
(docs/reference/current/ACP_Project_Task_Storage_Design_v2.md §12).  v2 "tasks" are the
existing scheduler jobs — the jobs table is the task index.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from acp.api.v1_schemas import normalize_node_tags

__all__ = [
    "V2BatchOpItemResult",
    "V2BatchOpsRequest",
    "V2BatchOpsResult",
    "V2FileEntry",
    "V2MoleculeAliasUpsert",
    "V2MoleculeGroupInfo",
    "V2MoleculeGroupSuggestion",
    "V2MoleculeGroupUpsert",
    "V2MoleculeMergeRequest",
    "V2ProjectFileEntry",
    "V2ProjectFileResponse",
    "V2ProjectSummary",
    "V2ProjectTreeResponse",
    "V2TaskBatchItem",
    "V2TaskBatchRequest",
    "V2TaskBatchResponse",
    "V2TaskDetail",
    "V2TaskPatchRequest",
    "V2TaskRowModel",
    "V2TaskSummary",
    "V2TaskViewFacetsModel",
    "V2TaskViewGroupModel",
    "V2TaskViewResponse",
    "V2TagDeleteRequest",
    "V2TagInfo",
    "V2TagMergeRequest",
    "V2TagOpResult",
    "V2TagRenameRequest",
    "V2TreeResponse",
    "V2LineageNode",
    "V2LineageResponse",
    "V2ChemistryNetworkNode",
    "V2ChemistryNetworkEdge",
    "V2ChemistryNetworkResponse",
    "V2ChemistryGraphCounts",
    "V2ChemistryGraphEdge",
    "V2ChemistryGraphNode",
    "V2ChemistryGraphResponse",
    "V2ChemistryGraphTaskRef",
    "V2ChemistryClaimCreateRequest",
    "V2ChemistryClaimPatchRequest",
    "V2ChemistryClaimPayload",
    "V2ChemistryClaimRecord",
    "V2ChemistryClaimTaskRef",
    "V2ChemistryEvidenceRef",
    "V2ChemistryCapabilityViewEntry",
    "V2ChemistryCatalogBlock",
    "V2ChemistryCatalogResponse",
    "V2ChemistryCompilePreviewRequest",
    "V2ChemistryCompilePreviewResponse",
    "V2ChemistryDiagnosticCounts",
    "V2ChemistryDiagnosticRecord",
    "V2ChemistryDiagnosticsRequest",
    "V2ChemistryDiagnosticsResponse",
    "V2ChemistryIrEnvelope",
    "V2ChemistryIrRef",
    "V2ChemistryImportFoundation",
    "V2ChemistryImportIrRef",
    "V2ChemistryImportRequest",
    "V2ChemistryImportResponse",
    "V2ChemistryImportSource",
    "V2ChemistryImportSourceFacts",
    "V2ChemistryLoweringRefusal",
    "V2ChemistryLoweringSuccess",
    "V2ChemistryRecipeValidation",
    "V2ChemistryRulepackRef",
]


class V2ProjectSummary(BaseModel):
    """One project row with its task count (tasks = scheduler jobs)."""

    project_id: str
    name: str
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    n_tasks: int = 0
    created_at: str = ""
    updated_at: str = ""


class V2ProjectFileEntry(BaseModel):
    """One visible ordinary entry of a project-level one-level listing."""

    path: str
    name: str
    type: Literal["file", "directory"]
    size: int = 0
    mtime: float = 0.0


class V2ProjectTreeResponse(BaseModel):
    """Bounded one-level project directory listing (no absolute root)."""

    schema_version: Literal["acp.project-files.v1"] = "acp.project-files.v1"
    project_id: str
    path: str = ""
    entries: list[V2ProjectFileEntry] = Field(default_factory=list)
    limit: int = 200
    truncated: bool = False
    truncation_reason: str = ""


class V2ProjectFileResponse(BaseModel):
    """Bounded read-only UTF-8 project file body and integrity facts."""

    schema_version: Literal["acp.project-files.v1"] = "acp.project-files.v1"
    project_id: str
    path: str
    content: str
    encoding: str
    size: int
    mtime: float
    returned_bytes: int
    returned_lines: int
    truncated: bool = False
    truncation_reason: str = ""
    sha256: str
    sha256_scope: Literal["returned_bytes"] = "returned_bytes"


class V2TaskSummary(BaseModel):
    """Task (= job) projection for list views."""

    task_id: str
    display_name: str
    molecule_name: str = ""
    task_name: str = ""
    remark: str = ""
    workflow: str
    task_dir_name: str
    status: str
    project_id: str | None = None
    created_at: str = ""
    updated_at: str = ""
    custom_name: str | None = None
    resolved_name: str = ""
    default_name: str = ""
    name_revision: int = 0
    name_updated_at: str | None = None
    attempt: int = 1
    revision: int = 0


class V2TaskDetail(V2TaskSummary):
    """Task detail = summary plus execution placement and progress."""

    node_id: str | None = None
    work_dir: str = ""
    input_hash: str | None = None
    current_stage: str | None = None
    error: str | None = None


class V2FileEntry(BaseModel):
    """One entry of a one-level area listing (path relative to the area base)."""

    path: str
    size: int = 0
    modified: float = 0.0
    is_dir: bool = False


class V2TreeResponse(BaseModel):
    """One-level listing of a task's ``RESULT/`` or ``WORK/`` area."""

    task_id: str
    area: str
    base: str
    entries: list[V2FileEntry] = Field(default_factory=list)


class V2TaskBatchItem(BaseModel):
    """One independent task in a §12 batch submission.

    The optional ``execution_mode`` / ``target_node`` / ``node_tags`` fields
    pass a node-selection preference through to the created job's spec
    (pure additive — omitted, they leave dispatch fully automatic).
    """

    molecule_name: str
    task_name: str
    remark: str = ""
    workflow: str
    input: dict[str, Any] = Field(default_factory=dict)
    method: dict[str, Any] = Field(default_factory=dict)
    resources: dict[str, Any] = Field(default_factory=dict)
    project_id: str | None = None
    name: str = ""
    execution_mode: Literal["local", "remote"] | None = None
    target_node: str | None = None
    node_tags: list[str] = Field(default_factory=list)

    @field_validator("node_tags")
    @classmethod
    def _normalize_node_tags(cls, value: list[str]) -> list[str]:
        return normalize_node_tags(value)


class V2TaskBatchRequest(BaseModel):
    """Batch submission payload — every array element creates one task."""

    project_id: str | None = None
    tasks: list[V2TaskBatchItem] = Field(min_length=1)


class V2TaskBatchResponse(BaseModel):
    """Per-item batch outcome: successes and failures are both reported."""

    created: list[V2TaskSummary] = Field(default_factory=list)
    failed: list[dict[str, Any]] = Field(default_factory=list)


# ── Task-view models (T3) ────────────────────────────────────────────────


class V2TaskRowModel(BaseModel):
    """Flat task row for the grouped task view, aligned with
    ``task_views._row_to_task`` output plus optional active-row enrichment."""

    id: str
    status: str
    group_id: str | None = None
    project_id: str = ""
    project_name: str = ""
    created_at: str = ""
    updated_at: str = ""
    started_at: str | None = None
    completed_at: str | None = None
    last_activity_at: str | None = None
    current_stage: str | None = None
    progress: float | None = None
    molecule_name: str = ""
    task_name: str = ""
    remark: str = ""
    display_name: str = ""
    task_dir_name: str = ""
    workflow: str = ""
    tags: list[str] = Field(default_factory=list)
    archived: bool = False
    batch_id: str | None = None
    spec: dict[str, Any] = Field(default_factory=dict)
    custom_name: str | None = None
    resolved_name: str = ""
    default_name: str = ""
    name_revision: int = 0
    name_updated_at: str | None = None
    attempt: int = 1
    revision: int = 0
    # Active-row enrichment fields (populated only for active-status rows)
    stage_index: int | None = None
    stage_total: int | None = None
    stage_detail: str | None = None
    progress_state: str | None = None
    live_status: dict[str, Any] | None = None
    display_method: str | None = None
    # Projection state (B03-2).  Additive: old fields above are unchanged.
    # ``availability`` = resource prepared (ready/preparing/unavailable);
    # ``freshness`` = projection caught up (fresh/stale/unknown);
    # ``basis_revision`` = per-owner-dimension revision the projection was built
    # against; ``observed_at`` = diagnostic timestamp only.
    availability: str | None = None
    freshness: str | None = None
    basis_revision: dict[str, int] | None = None
    observed_at: str | None = None
    stale_dimensions: list[str] | None = None


class V2TaskViewGroupModel(BaseModel):
    """One group in the grouped task view response."""

    key: str
    display_name: str = ""
    unassigned: bool = False
    retired: bool = False
    count: int = 0
    truncated: bool = False
    min_created_at: str | None = None
    jobs: list[V2TaskRowModel] = Field(default_factory=list)


class V2TaskViewFacetsModel(BaseModel):
    """Faceted counts for each filter dimension."""

    statuses: dict[str, int] = Field(default_factory=dict)
    workflows: list[dict[str, Any]] = Field(default_factory=list)
    molecules: list[dict[str, Any]] = Field(default_factory=list)
    tags: list[dict[str, Any]] = Field(default_factory=list)
    batches: list[dict[str, Any]] = Field(default_factory=list)


class V2TaskViewResponse(BaseModel):
    """Full task-view response with groups, facets, counts, and query echo."""

    groups: list[V2TaskViewGroupModel] = Field(default_factory=list)
    facets: V2TaskViewFacetsModel = Field(default_factory=V2TaskViewFacetsModel)
    total: int = 0
    truncated: bool = False
    counts: dict[str, int] = Field(default_factory=dict)
    query: dict[str, Any] = Field(default_factory=dict)
    offset: int = 0
    limit: int = 5000
    next_offset: int | None = None


class V2TaskPatchRequest(BaseModel):
    """Request body for PATCH /tasks/{task_id} — user-editable display fields only.

    ``custom_name``: explicit ``null`` restores the default name; omitted
    leaves it unchanged.  ``expected_name_revision`` is required when
    ``custom_name`` is present (optimistic-concurrency guard).
    """

    molecule_name: str | None = None
    task_name: str | None = None
    remark: str | None = None
    tags: list[str] | None = None
    custom_name: str | None = None
    expected_name_revision: int | None = None


# ── Tag registry models (T7) ──────────────────────────────────────────


class V2TagInfo(BaseModel):
    """One tag entry with its usage count across the project."""

    tag: str
    count: int


class V2TagRenameRequest(BaseModel):
    """Rename a tag across all tasks in a project."""

    source: str
    target: str

    @field_validator("target")
    @classmethod
    def _validate_target(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("target must be non-empty")
        if len(v) > 32:
            raise ValueError("target must be ≤ 32 characters")
        return v


class V2TagMergeRequest(BaseModel):
    """Merge multiple source tags into a single target tag."""

    sources: list[str] = Field(min_length=1)
    target: str

    @field_validator("target")
    @classmethod
    def _validate_target(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("target must be non-empty")
        if len(v) > 32:
            raise ValueError("target must be ≤ 32 characters")
        return v


class V2TagDeleteRequest(BaseModel):
    """Remove a tag from all tasks (never deletes tasks themselves)."""

    tag: str


class V2TagOpResult(BaseModel):
    """Result of a tag registry mutation (rename/merge/delete)."""

    updated: int


class V2BatchOpsRequest(BaseModel):
    """Batch operation on multiple tasks.

    Supported ops: add_tags, remove_tags, archive, unarchive, set_molecule_name.
    """

    task_ids: list[str] = Field(min_length=1, max_length=500)
    op: str
    payload: dict[str, Any] = Field(default_factory=dict)


class V2BatchOpItemResult(BaseModel):
    """Per-task outcome of a batch operation."""

    task_id: str
    ok: bool
    error: str | None = None


class V2BatchOpsResult(BaseModel):
    """Aggregate result of a batch-ops request."""

    results: list[V2BatchOpItemResult] = Field(default_factory=list)
    updated: int = 0


# ── Molecule group / alias models (T8) ──────────────────────────────────


class V2MoleculeGroupInfo(BaseModel):
    """One molecule group with its alias list and task count."""

    group_key: str
    display_name: str
    aliases: list[str] = Field(default_factory=list)
    task_count: int = 0


class V2MoleculeMergeRequest(BaseModel):
    """Merge one or more alias keys into a target key.

    All tasks whose ``molecule_key`` matches any ``alias_key`` will be
    rewritten to ``target_key``.
    """

    alias_keys: list[str] = Field(min_length=1)
    target_key: str


class V2MoleculeGroupSuggestion(BaseModel):
    """A read-only merge hint — never auto-applied."""

    a: str
    b: str
    reason: str


class V2MoleculeGroupUpsert(BaseModel):
    """Create or update a molecule group's display name."""

    group_key: str
    display_name: str


class V2MoleculeAliasUpsert(BaseModel):
    """Register an alias mapping to a group."""

    alias_key: str
    group_key: str


# ── Lineage models (T12) ───────────────────────────────────────────────


class V2LineageNode(BaseModel):
    """One node in the lineage chain (upstream or downstream)."""

    task_id: str
    workflow: str = ""
    status: str = ""
    molecule_name: str = ""
    task_name: str = ""
    remark: str = ""
    relation: str = ""
    depth: int = 0


class V2LineageResponse(BaseModel):
    """Upstream/downstream lineage for a task (read-only)."""

    task_id: str
    upstream: list[V2LineageNode] = Field(default_factory=list)
    downstream: list[V2LineageNode] = Field(default_factory=list)


# ── Chemistry network models (B1 molecule identity) ───────────────────
# Contract: docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md §4


class V2ChemistryNetworkNode(BaseModel):
    """One network node: a molecule identity, else a structure version."""

    node_id: str
    identity_kind: str
    scheme: str = ""
    task_ids: list[str] = Field(default_factory=list)
    molecule_names: list[str] = Field(default_factory=list)
    canonical_smiles: str = ""
    inchikey: str = ""
    formula: str = ""
    charge: int | None = None
    multiplicity: int | None = None
    atom_count: int | None = None


class V2ChemistryNetworkEdge(BaseModel):
    """One persisted relation between two task nodes (§3 closed enum)."""

    relation: str
    from_task: str
    to_task: str
    depth: int = 1


class V2ChemistryNetworkResponse(BaseModel):
    """Bounded, read-only project chemistry network (§4)."""

    project_id: str
    nodes: list[V2ChemistryNetworkNode] = Field(default_factory=list)
    edges: list[V2ChemistryNetworkEdge] = Field(default_factory=list)
    skipped: list[dict[str, str]] = Field(default_factory=list)
    truncated: bool = False
    next_cursor: str | None = None
    identity_kind: str = "structure_content_v1"
    identified_nodes: int = 0
    unidentified_nodes: int = 0


# ── ACP3 chemistry graph + claims (A-PR6) ─────────────────────────────
# Contract: docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md §11
# Wire schema: "acp3.chemistry.graph.v1" (the frontend lane codes against it).

#: Layer vocabulary of a graph node.  A layer is a *classification* of a
#: persisted row, never a second identity space.
ChemistryGraphLayer = Literal[
    "species", "structure", "conformer", "transition_state", "task_attempt"
]
#: Per-node identity layer (``unidentified`` for task-attempt nodes).
ChemistryNodeIdentityKind = Literal["molecule_v1", "structure_content_v1", "unidentified"]
#: Closed relation vocabulary: the two persisted relations plus the two claim kinds.
ChemistryEdgeRelation = Literal[
    "lineage", "shared_structure", "verified_relation", "hypothesis"
]
#: Closed claim-conclusion vocabulary (also the node ``claim_status`` domain).
ChemistryClaimConclusion = Literal["supported", "refuted", "inconclusive", "not_evaluated"]
#: Closed claim-relation vocabulary (only these may become edges).
ChemistryClaimRelationKind = Literal["verified_relation", "hypothesis"]
#: Provenance of a claim body.
ChemistryClaimSource = Literal["manual", "agent", "imported"]


class V2ChemistryGraphTaskRef(BaseModel):
    """The task attempt a node or claim refers to (one frozen triple)."""

    job_id: str
    attempt: int = 1
    task_id: str


class V2ChemistryGraphNode(BaseModel):
    """One graph node: a molecule group, a structure version or a task attempt."""

    node_id: str
    layer: ChemistryGraphLayer
    label: str = ""
    identity_kind: ChemistryNodeIdentityKind = "unidentified"
    molecule_identity_key: str | None = None
    structure_checksum: str | None = None
    revision: int = 0
    claim_status: ChemistryClaimConclusion | None = None
    task_ref: V2ChemistryGraphTaskRef | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class V2ChemistryGraphEdge(BaseModel):
    """One persisted relation between two emitted nodes (no speculative edges)."""

    model_config = ConfigDict(populate_by_name=True)

    edge_id: str
    relation: ChemistryEdgeRelation
    from_node: str = Field(alias="from")
    to_node: str = Field(alias="to")
    label: str | None = None
    evidence_ref: dict[str, Any] | None = None


class V2ChemistryGraphCounts(BaseModel):
    """Per-layer node counts plus the emitted edge count (this page only)."""

    species: int = 0
    structures: int = 0
    transition_states: int = 0
    task_attempts: int = 0
    edges: int = 0


class V2ChemistryGraphResponse(BaseModel):
    """Bounded, read-only ACP3 chemistry graph (``acp3.chemistry.graph.v1``)."""

    model_config = ConfigDict(populate_by_name=True)

    schema_id: Literal["acp3.chemistry.graph.v1"] = Field(
        default="acp3.chemistry.graph.v1", alias="schema"
    )
    project_id: str
    identity_kind: Literal["structure_content_v1", "molecule_v1", "mixed"] = (
        "structure_content_v1"
    )
    nodes: list[V2ChemistryGraphNode] = Field(default_factory=list)
    edges: list[V2ChemistryGraphEdge] = Field(default_factory=list)
    counts: V2ChemistryGraphCounts = Field(default_factory=V2ChemistryGraphCounts)
    truncated: bool = False
    next_cursor: str | None = None


class V2ChemistryClaimTaskRef(BaseModel):
    """One task attempt referenced by a claim."""

    model_config = ConfigDict(extra="forbid")

    job_id: str
    attempt: int = Field(ge=1)
    task_id: str


class V2ChemistryEvidenceRef(BaseModel):
    """One evidence document a claim is bound to (identity, never the body)."""

    model_config = ConfigDict(extra="forbid")

    evidence_id: str
    kind: str
    sha256: str
    relative_path: str


class V2ChemistryClaimPayload(BaseModel):
    """A claim body: statement + relation + endpoints + conclusion + evidence.

    ``extra="forbid"`` so an undeclared field is answered with the frozen
    ``input_invalid`` envelope (``unknown_field``) rather than silently ignored.
    """

    model_config = ConfigDict(extra="forbid")

    statement: str
    relation_kind: ChemistryClaimRelationKind
    species_refs: list[str] = Field(default_factory=list)
    structure_refs: list[str] = Field(default_factory=list)
    task_refs: list[V2ChemistryClaimTaskRef] = Field(default_factory=list)
    conclusion: ChemistryClaimConclusion
    evidence_refs: list[V2ChemistryEvidenceRef] = Field(default_factory=list)
    source: ChemistryClaimSource = "manual"


class V2ChemistryClaimCreateRequest(BaseModel):
    """Create revision 1 of a claim (``expected_revision`` must be omitted/null)."""

    model_config = ConfigDict(extra="forbid")

    project_id: str
    claim: V2ChemistryClaimPayload
    expected_revision: int | None = None
    idempotency_key: str | None = None


class V2ChemistryClaimPatchRequest(BaseModel):
    """CAS-update one claim; ``expected_revision`` is mandatory."""

    model_config = ConfigDict(extra="forbid")

    project_id: str
    claim: V2ChemistryClaimPayload
    expected_revision: int = Field(ge=1)
    idempotency_key: str | None = None


class V2ChemistryClaimRecord(BaseModel):
    """One stored claim revision as returned by create/patch."""

    claim_id: str
    project_id: str
    revision: int
    statement: str
    relation_kind: ChemistryClaimRelationKind
    species_refs: list[str] = Field(default_factory=list)
    structure_refs: list[str] = Field(default_factory=list)
    task_refs: list[V2ChemistryClaimTaskRef] = Field(default_factory=list)
    conclusion: ChemistryClaimConclusion
    evidence_refs: list[V2ChemistryEvidenceRef] = Field(default_factory=list)
    source: ChemistryClaimSource = "manual"
    created_at: str | None = None
    updated_at: str | None = None


# ── ACP3 chemistry preview models (A-PR5) ─────────────────────────────────
#
# Zero-side-effect chemistry preview wire shapes: the diagnostics report of one
# Chemical IR and the plan preview of a research IR (compiled plan plus the
# optional single lowering).  These models mirror the response contract the
# frontend lane codes against; they carry no execution fact (no job/attempt/
# queue/account/price/cost/host/path/argv/executable/estimated_*) because a
# scientific compilation is not a platform execution preflight.


class V2ChemistryIrEnvelope(BaseModel):
    """One Chemical IR as the request carries it: a declared kind + raw payload.

    ``extra="forbid"`` so an undeclared field answers the frozen
    ``input_invalid`` envelope.  ``kind`` stays a plain string on purpose: the
    closed kind set (``molecular`` | ``reaction`` | ``research``) is enforced by
    the IR decode step, so an unknown kind answers the same typed
    ``422 input_invalid`` envelope (``params.rule = "ir_kind_unknown"``) as a
    malformed payload instead of a generic validation list.  The payload itself
    is decoded by the IR codec, never by this model.
    """

    model_config = ConfigDict(extra="forbid")

    kind: str
    payload: dict[str, Any]


class V2ChemistryDiagnosticsRequest(BaseModel):
    """POST body of ``/api/v2/chemistry/diagnostics``."""

    model_config = ConfigDict(extra="forbid")

    project_id: str
    ir: V2ChemistryIrEnvelope
    include_foundation: bool = False


class V2ChemistryDiagnosticCounts(BaseModel):
    """Findings per severity; always sums to ``len(diagnostics)``."""

    error: int = 0
    warning: int = 0
    info: int = 0


class V2ChemistryDiagnosticRecord(BaseModel):
    """One semantic finding of the closed ACP3 diagnostic vocabulary."""

    code: str
    severity: Literal["info", "warning", "error"]
    object_kind: str
    object_uid: str
    field_path: str
    cause: str
    action: str
    retryable: bool = False
    detail: dict[str, int | str] = Field(default_factory=dict)


class V2ChemistryDiagnosticsResponse(BaseModel):
    """``acp3.chemistry.diagnostics.v1`` response."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    # ``schema`` is the frozen wire field name; the Python attribute avoids
    # shadowing ``BaseModel`` state, which pydantic warns about.
    schema_id: str = Field(alias="schema")
    preview_only: bool
    project_id: str
    ir_kind: str
    ir_digest: str
    revision: int
    counts: V2ChemistryDiagnosticCounts
    diagnostics: list[V2ChemistryDiagnosticRecord] = Field(default_factory=list)
    report_fingerprint: str


class V2ChemistryIrRef(BaseModel):
    """Reference to the compiled Chemical IR revision (kind + digest + revision)."""

    kind: str
    ir_digest: str
    revision: int


class V2ChemistryRulepackRef(BaseModel):
    """Rulepack id + content version used for a compilation."""

    rule_id: str
    version: str


class V2ChemistryCapabilityViewEntry(BaseModel):
    """One capability: the four independent states plus the derived facts.

    ``selectable`` is their conjunction and ``blocked_state`` the first blocking
    state, so the response can never present a capability as usable while one of
    its states is missing.  ``runtime_available`` is never claimed without a real
    probe.
    """

    capability_id: str
    selectable: bool
    blocked_state: str | None = None
    installed: bool
    enabled: bool
    runtime_available: bool
    scientifically_supported: bool


class V2ChemistryCatalogBlock(BaseModel):
    """Platform provenance of the capability snapshot a preview resolved against."""

    snapshot_digest: str
    source: str
    freshness: Literal["fresh", "stale", "unknown"]


class V2ChemistryRecipeValidation(BaseModel):
    """Outcome of the frozen ``validate_recipe`` run on a lowered recipe.

    ``issues`` stays empty whenever the recipe validated: the frozen validator
    refuses instead of returning a report for an invalid recipe, so there is no
    partial-issue list to carry.
    """

    ok: bool
    issues: list[dict[str, Any]] = Field(default_factory=list)


class V2ChemistryLoweringSuccess(BaseModel):
    """A lowered, validated recipe plus its traceability map."""

    model_config = ConfigDict(extra="forbid")

    ok: Literal[True]
    recipe: dict[str, Any]
    step_map: dict[str, str] = Field(default_factory=dict)
    recipe_validation: V2ChemistryRecipeValidation


class V2ChemistryLoweringRefusal(BaseModel):
    """The plan is honest but nothing in the catalog satisfies a step requirement."""

    model_config = ConfigDict(extra="forbid")

    ok: Literal[False]
    gaps: list[dict[str, Any]] = Field(default_factory=list)


class V2ChemistryCompilePreviewRequest(BaseModel):
    """POST body of ``/api/v2/chemistry/compile-preview``."""

    model_config = ConfigDict(extra="forbid")

    project_id: str
    ir: V2ChemistryIrEnvelope
    rulepack_id: str | None = None
    include_lowering: bool = True


class V2ChemistryCompilePreviewResponse(BaseModel):
    """``acp3.chemistry.plan-preview.v1`` response.

    Two-stage: ``plan``/``plan_id``/``preview_fingerprint`` are null when the
    compiler refused (``refusal`` is then filled), and ``lowering`` is null when
    no plan exists or lowering was not requested.  ``preview_fingerprint`` is the
    plan digest itself — never a second, independently computed digest.
    """

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    schema_id: str = Field(alias="schema")
    preview_only: bool
    project_id: str
    ir_ref: V2ChemistryIrRef | None = None
    compiler_version: str
    rulepack: V2ChemistryRulepackRef | None = None
    plan: dict[str, Any] | None = None
    plan_id: str | None = None
    diagnostics: list[dict[str, Any]] = Field(default_factory=list)
    capability_view: list[V2ChemistryCapabilityViewEntry] = Field(default_factory=list)
    catalog: V2ChemistryCatalogBlock
    lowering: V2ChemistryLoweringSuccess | V2ChemistryLoweringRefusal | None = None
    refusal: dict[str, Any] | None = None
    preview_fingerprint: str | None = None


class V2ChemistryCatalogResponse(BaseModel):
    """``acp3.chemistry.catalog.v1`` response: the catalog block + capability view."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    schema_id: str = Field(alias="schema")
    preview_only: bool
    catalog: V2ChemistryCatalogBlock
    capability_view: list[V2ChemistryCapabilityViewEntry] = Field(default_factory=list)


# ── ACP3 chemistry import models (C1 loop closure) ───────────────────────
#
# Server-side "import → Chemical IR": the client describes the import source, the
# server supplies the three facts only it can know (the content digest of the
# parsed bytes, the workspace-relative path and the perceived bond graph).  The
# models carry no execution fact — no job/attempt/queue/account/price/cost/host/
# argv/executable — because an import is a research object, not a task.  Request
# models are ``extra="forbid"`` so an undeclared field answers the frozen
# ``input_invalid`` envelope instead of being silently ignored.


class V2ChemistryImportSource(BaseModel):
    """One import source: its kind, the document (or asset id) and caller facts.

    ``charge``/``multiplicity`` stay ``None`` when the caller did not state them,
    so "not supplied" is never confused with an explicit ``0``/``1``: the server
    then uses what the source reported or emits the closed
    ``{"unknown_reason": ...}`` object.
    """

    model_config = ConfigDict(extra="forbid")

    kind: str
    value: str
    relative_path: str | None = None
    charge: int | None = None
    multiplicity: int | None = None


class V2ChemistryImportRequest(BaseModel):
    """POST body of ``/api/v2/chemistry/import``."""

    model_config = ConfigDict(extra="forbid")

    project_id: str
    source: V2ChemistryImportSource
    format_hint: str | None = None


class V2ChemistryImportIrRef(BaseModel):
    """The built Chemical IR: its kind plus the canonical ``MolecularIR`` payload."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["molecular"] = "molecular"
    payload: dict[str, Any]


class V2ChemistryImportSourceFacts(BaseModel):
    """The server-side provenance of the import the client could not claim."""

    digest: str
    relative_path: str | None = None
    kind: str


class V2ChemistryImportFoundation(BaseModel):
    """Whether structural perception actually ran, and why it did not.

    ``available: false`` with a closed-set ``reason`` is the honest
    "no bonds because nothing was perceived" state; a species that genuinely has
    no bonds answers ``available: true`` and carries no perception warning.
    """

    available: bool
    reason: str | None = None


class V2ChemistryImportResponse(BaseModel):
    """``acp3.chemistry.import.v1`` response."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    schema_id: str = Field(alias="schema")
    preview_only: bool
    project_id: str
    ir: V2ChemistryImportIrRef
    ir_digest: str
    revision: int
    source: V2ChemistryImportSourceFacts
    diagnostics: list[V2ChemistryDiagnosticRecord] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    foundation: V2ChemistryImportFoundation
