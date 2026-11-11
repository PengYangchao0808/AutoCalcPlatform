"""Prepared research-material references for the chemistry graph."""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from cccp.analysis.identity import identity_fingerprint

BROWSE_FILE = "network-browse-index.v1.json"
BROWSE_SCHEMA = "acp3.chemistry.browse-index.v1"


class _BrowseModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class MaterialReference(_BrowseModel):
    role: Literal[
        "product",
        "collection_member",
        "scan_frame",
        "candidate",
        "checkpoint",
        "scan_manifest",
        "legacy_profile",
        "candidate_manifest",
        "review",
    ]
    path: str = Field(max_length=4096)
    availability: Literal["present", "missing", "unreadable", "invalid"]
    sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    label: str = Field(max_length=256)
    frame_index: int | None = Field(default=None, ge=0)
    line_start: int | None = Field(default=None, ge=1)

    @field_validator("path")
    @classmethod
    def relative_path(cls, value: str) -> str:
        if (
            not value
            or any(char in value for char in "\\:\x00")
            or any(part in {"", ".", ".."} for part in value.split("/"))
            or any(ord(char) < 32 for char in value)
        ):
            raise ValueError("expected a safe project-relative path")
        return value


class BrowseRecord(_BrowseModel):
    task_id: str = Field(min_length=1, max_length=256)
    task_binding: str = Field(min_length=1, max_length=100)
    disposition: Literal[
        "local_material",
        "missing_directory",
        "shared_directory_without_job_binding",
        "job_scope_or_directory_conflict",
    ]
    status_conflicts: list[
        Literal[
            "job_database_vs_job_file",
            "orphan_running_task_vs_failed_checkpoint_item",
        ]
    ] = Field(default_factory=list, max_length=2)
    job_status: str | None = Field(default=None, max_length=32)
    checkpoint_failed_items: int = Field(default=0, ge=0)
    requested_points: int | None = Field(default=None, ge=0)
    materials: list[MaterialReference] = Field(max_length=500)


class BrowseIndex(_BrowseModel):
    schema_id: Literal["acp3.chemistry.browse-index.v1"] = Field(alias="schema")
    project_id: str = Field(min_length=1, max_length=256)
    tasks: list[BrowseRecord] = Field(max_length=500)


def task_binding(task: dict[str, Any]) -> str:
    """Bind an inventory observation to the TaskIndex record that supplied it."""
    return identity_fingerprint(
        {
            key: task.get(key)
            for key in (
                "task_id",
                "project_id",
                "job_id",
                "workflow",
                "status",
                "node_path",
                "updated_at",
            )
        }
    )


def browse_index_from_inventory(snapshot: dict[str, Any], project_id: str) -> BrowseIndex:
    """Export only one project's observations from the local reconciliation report."""
    records = []
    for task in snapshot["tasks"]:
        if task["project_id"] != project_id:
            continue
        folder = PurePosixPath(task["directory"])
        data = task.get("materials", {})
        refs: list[dict[str, Any]] = []

        def add(role: str, source: dict[str, Any], label: str, **locator: Any) -> None:
            path = PurePosixPath(source["path"])
            path.relative_to(folder)
            refs.append(
                {
                    "role": role,
                    "path": path.relative_to(project_id).as_posix(),
                    "availability": source["availability"],
                    "sha256": source.get("sha256"),
                    "label": label,
                    **locator,
                }
            )

        for item in data.get("products", []):
            add("product", item["source"], item["id"])
            for member in item.get("members", []):
                if member["browse_eligible"]:
                    add(
                        "collection_member",
                        member["source"],
                        item["id"],
                        frame_index=member["frame_index"],
                        line_start=member["line_start"],
                    )
        for frame in data.get("frames", []):
            add("scan_frame", frame["source"], "scan frame", frame_index=frame["index"])
        for candidate in data.get("candidates", []):
            add(
                "candidate",
                candidate["geometry_source"],
                candidate["candidate_id"],
                frame_index=candidate.get("frame_index"),
            )
        for role in (
            "scan_manifest",
            "legacy_profile",
            "candidate_manifest",
            "review",
            "checkpoint",
        ):
            ref = data.get(role)
            if ref:
                ref = ref.get("source", ref)
                if ref["availability"] != "missing":
                    add(role, ref, role)
        records.append(
            {
                "task_id": task["task_id"],
                "task_binding": task_binding(task),
                "disposition": task["disposition"],
                "job_status": task.get("job_status"),
                "status_conflicts": task.get("status_conflicts", []),
                "requested_points": data.get("requested_points"),
                "checkpoint_failed_items": sum(
                    item["status"] == "failed"
                    for item in data.get("checkpoint", {}).get("items", [])
                ),
                "materials": refs,
            }
        )
    return BrowseIndex.model_validate(
        {"schema": BROWSE_SCHEMA, "project_id": project_id, "tasks": records}
    )


def browse_metadata(
    index: BrowseIndex, project_id: str, tasks: list[dict[str, Any]]
) -> tuple[dict[str, dict[str, Any]], int]:
    """Filter a prepared index against the currently authorized TaskIndex rows."""
    if index.project_id != project_id:
        raise ValueError("browse index project mismatch")
    current = {
        row["task_id"]: task_binding(row) for row in tasks if row.get("project_id") == project_id
    }
    result = {}
    stale = 0
    seen: set[str] = set()
    for record in index.tasks:
        if record.task_id in seen:
            raise ValueError("duplicate browse task")
        seen.add(record.task_id)
        if current.get(record.task_id) != record.task_binding:
            stale += 1
            continue
        result[record.task_id] = {
            **record.model_dump(exclude={"task_binding", "task_id"}),
            "schema": BROWSE_SCHEMA,
            "observation": "prepared_local_inventory",
            "calculation_reuse": "requires_existing_admission",
        }
    return result, stale
