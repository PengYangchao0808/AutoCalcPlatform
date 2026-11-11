"""CN-02 candidate cross-layer envelope; intentionally not mounted as HTTP.

Science stays in CCCP, platform references stay project scoped, and display
proxies preserve the original graph. Existing graph.v1/v2 remain unchanged.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from acp.api.chemistry_reaction_routes import UnifiedGraph
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.network import NetworkScience

__all__ = [
    "AnalysisReference",
    "DisplayProxy",
    "NetworkSnapshotPage",
    "ScopedReference",
    "TaskBinding",
    "read_snapshot_page",
]


class _Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class ScopedReference(_Contract):
    """An existing platform/scientific identity, not a new object store."""

    ref_id: str = Field(min_length=1)
    project_id: str = Field(min_length=1)
    kind: Literal[
        "species",
        "structure",
        "conformer",
        "transition_state",
        "reaction_step",
        "task_attempt",
        "task_record",
        "reference",
        "claim",
        "validation",
        "artifact",
    ]
    revision: int = Field(ge=1)
    reason: str = Field(min_length=1)


class TaskBinding(_Contract):
    """A real task/attempt reference; historical unknowns never become attempt 1."""

    project_id: str = Field(min_length=1)
    structure_ref: str = Field(min_length=1)
    structure_role: Literal["input", "output", "observed"]
    task_id: str = Field(min_length=1)
    job_id: str | None
    attempt: int | None = Field(ge=1)
    unknown_reason: str | None
    recorded_status: str | None

    @model_validator(mode="after")
    def known_or_explained(self) -> TaskBinding:
        if self.attempt is None:
            if not self.unknown_reason:
                raise ValueError("unknown attempt needs a reason")
        elif not self.job_id or self.unknown_reason is not None:
            raise ValueError("known attempt needs job_id and no unknown reason")
        return self


class AnalysisReference(_Contract):
    """An analysis Artifact reference, retaining input identity and invalidation."""

    project_id: str = Field(min_length=1)
    artifact_ref: str = Field(min_length=1)
    input_snapshot_id: str = Field(min_length=1)
    input_digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    algorithm_id: str = Field(min_length=1)
    algorithm_version: str = Field(min_length=1)
    parameters: dict[str, Any]
    member_refs: list[str]
    excluded: dict[str, str]
    representative_refs: list[str]
    original_distances_artifact_ref: str | None
    state: Literal["current", "stale", "failed"]
    reasons: list[str]

    @model_validator(mode="after")
    def explain_state(self) -> AnalysisReference:
        if len(set(self.member_refs)) != len(self.member_refs):
            raise ValueError("duplicate analysis member")
        if not set(self.representative_refs) <= set(self.member_refs):
            raise ValueError("analysis representative must be an actual member")
        if set(self.member_refs) & self.excluded.keys() or any(
            not value for value in self.excluded.values()
        ):
            raise ValueError("analysis exclusions must be separate and explained")
        if self.state != "current" and not self.reasons:
            raise ValueError("stale or failed analysis needs a reason")
        return self


class DisplayProxy(_Contract):
    """Rendering only; original edges and their true endpoints remain in graph."""

    proxy_id: str = Field(min_length=1)
    member_refs: list[str] = Field(min_length=1)
    edge_refs: list[str]
    collapsed: bool


class NetworkSnapshotPage(_Contract):
    """Candidate coherent page with explicit boundary references and completeness."""

    schema_id: Literal["acp3.chemistry.snapshot-page.v1"] = Field(alias="schema")
    project_id: str = Field(min_length=1)
    snapshot_id: str = Field(min_length=1)
    snapshot_revision: int = Field(ge=1)
    page_index: int = Field(ge=0)
    cursor: str | None
    next_cursor: str | None
    expires_at_unix_s: int = Field(ge=1)
    complete: bool
    incomplete_reasons: list[str]
    project_node_count: int | None = Field(ge=0)
    project_edge_count: int | None = Field(ge=0)
    loaded_node_count: int = Field(ge=0)
    loaded_edge_count: int = Field(ge=0)
    excluded_node_count: int = Field(ge=0)
    exclusions: dict[str, str]
    graph: UnifiedGraph
    science: dict[str, Any]
    references: list[ScopedReference]
    tasks: list[TaskBinding]
    analyses: list[AnalysisReference]
    display_proxies: list[DisplayProxy]

    @model_validator(mode="before")
    @classmethod
    def explicit_wire_identity(cls, value: Any) -> Any:
        if not isinstance(value, dict):
            return value
        graph = value.get("graph")
        if not isinstance(graph, dict) or graph.get("schema") != "acp3.chemistry.graph.v2":
            raise ValueError("explicit graph schema required")
        if not isinstance(graph.get("nodes"), list) or not isinstance(graph.get("edges"), list):
            raise ValueError("graph nodes and edges must be arrays")
        for node in graph["nodes"]:
            if isinstance(node, dict) and node.get("layer") == "task_attempt":
                ref = node.get("task_ref")
                if (
                    not isinstance(ref, dict)
                    or type(ref.get("attempt")) is not int
                    or ref["attempt"] < 1
                    or not ref.get("job_id")
                    or not ref.get("task_id")
                ):
                    raise ValueError(
                        "task_attempt needs an explicit real attempt; use task_record for unknowns"
                    )
        return value

    @model_validator(mode="after")
    def coherent_references(self) -> NetworkSnapshotPage:
        if self.graph.project_id != self.project_id or self.graph.snapshot_id != self.snapshot_id:
            raise ValueError("graph belongs to a different project or snapshot")
        if self.page_index == 0 and self.cursor is not None:
            raise ValueError("first page must not carry an input cursor")
        if self.page_index > 0 and not self.cursor:
            raise ValueError("continuation page needs its input cursor")
        if self.complete and (
            self.next_cursor is not None or self.incomplete_reasons or self.graph.truncated
        ):
            raise ValueError(
                "complete page cannot advertise continuation, truncation or incomplete sources"
            )
        if not self.complete and not self.next_cursor and not self.incomplete_reasons:
            raise ValueError("incomplete page needs continuation or a diagnostic")
        nodes = {node.node_id: node.layer for node in self.graph.nodes}
        edges = {edge.edge_id for edge in self.graph.edges}
        references = {ref.ref_id: ref for ref in self.references}
        if len(nodes) != len(self.graph.nodes) or len(edges) != len(self.graph.edges):
            raise ValueError("duplicate graph identity")
        for ref in self.references:
            if ref.project_id != self.project_id:
                raise ValueError("cross-project reference")
            if ref.ref_id in nodes:
                raise ValueError("reference duplicates a loaded node")
            nodes[ref.ref_id] = ref.kind
        for edge in self.graph.edges:
            if edge.from_node not in nodes or edge.to_node not in nodes:
                raise ValueError(
                    "edge endpoint is neither loaded nor an explicit boundary reference"
                )
        science = NetworkScience.from_dict(self.science)
        for membership in science.memberships:
            for ref, kind in [
                (membership.structure_ref, "structure"),
                (membership.species_ref, "species"),
                (membership.conformer_ref, "conformer"),
            ]:
                if not isinstance(ref, Unknown) and nodes.get(ref) != kind:
                    raise ValueError("membership reference has missing or wrong object kind")
            if any(
                nodes.get(ref) not in ("validation", "claim", "artifact")
                for ref in membership.evidence_refs
            ):
                raise ValueError("membership evidence reference is missing")
        for step in science.steps:
            if nodes.get(step.step_ref) != "reaction_step":
                raise ValueError("missing reaction step reference")
            for ref in step.transition_state_refs:
                if nodes.get(ref) != "transition_state":
                    raise ValueError("TS reference must identify an independent TS object")
            for participant in step.reaction_ir.participants:
                if nodes.get(participant.species_ref) != "species":
                    raise ValueError("reaction participant species reference is missing")
            for ref in step.actual_endpoint_refs:
                if not isinstance(ref, Unknown) and nodes.get(ref) != "species":
                    raise ValueError("actual endpoint reference is missing or not a species")
            for claim in step.claims:
                if nodes.get(claim.claim_ref) != "claim":
                    raise ValueError("claim reference is missing")
                if references[claim.claim_ref].revision != claim.revision:
                    raise ValueError("claim_revision_conflict")
                for ref in claim.validation_refs:
                    if nodes.get(ref) != "validation":
                        raise ValueError("validation reference is missing")
        for task in self.tasks:
            if task.project_id != self.project_id or nodes.get(task.structure_ref) != "structure":
                raise ValueError("task binding crosses project or lacks its structure")
        for analysis in self.analyses:
            if analysis.project_id != self.project_id:
                raise ValueError("cross-project analysis")
            if analysis.state == "current" and analysis.input_snapshot_id != self.snapshot_id:
                raise ValueError("current analysis belongs to an older snapshot")
            if any(ref not in nodes for ref in analysis.member_refs):
                raise ValueError("analysis member is missing")
            if nodes.get(analysis.artifact_ref) != "artifact" or (
                analysis.original_distances_artifact_ref is not None
                and nodes.get(analysis.original_distances_artifact_ref) != "artifact"
            ):
                raise ValueError("analysis artifact reference is missing")
        proxy_ids: set[str] = set()
        for proxy in self.display_proxies:
            if proxy.proxy_id in nodes or proxy.proxy_id in proxy_ids:
                raise ValueError("display proxy collides with an object identity")
            proxy_ids.add(proxy.proxy_id)
            if (
                any(ref not in nodes for ref in proxy.member_refs)
                or not set(proxy.edge_refs) <= edges
            ):
                raise ValueError("display proxy lost original members or edge references")
        if self.loaded_node_count < len(self.graph.nodes) or self.loaded_edge_count < len(
            self.graph.edges
        ):
            raise ValueError("loaded counts cannot be smaller than this page")
        if self.excluded_node_count != len(self.exclusions) or any(
            not value for value in self.exclusions.values()
        ):
            raise ValueError("snapshot exclusions must have explicit reasons and counts")
        accounted_nodes = self.loaded_node_count + self.excluded_node_count
        if self.project_node_count is not None and accounted_nodes > self.project_node_count:
            raise ValueError("loaded nodes exceed project count")
        if self.project_edge_count is not None and self.loaded_edge_count > self.project_edge_count:
            raise ValueError("loaded edges exceed project count")
        if self.complete and (
            self.project_node_count != accounted_nodes
            or self.project_edge_count != self.loaded_edge_count
        ):
            raise ValueError("complete snapshot needs exact project totals")
        return self


def read_snapshot_page(
    payload: dict[str, Any],
    *,
    project_id: str,
    expected_snapshot_id: str | None = None,
    expected_revision: int | None = None,
    now_unix_s: int | None = None,
) -> NetworkSnapshotPage:
    """Validate continuation context without querying, writing or renewing a snapshot."""
    page = NetworkSnapshotPage.model_validate(payload)
    if page.project_id != project_id:
        raise ValueError("project_scope_mismatch")
    if expected_snapshot_id is not None and page.snapshot_id != expected_snapshot_id:
        raise ValueError("snapshot_changed")
    if expected_revision is not None and page.snapshot_revision != expected_revision:
        raise ValueError("snapshot_revision_conflict")
    if now_unix_s is not None and page.expires_at_unix_s <= now_unix_s:
        raise ValueError("snapshot_expired")
    return page
