"""Serve the installed read-only network against an isolated real BCB replay."""

from __future__ import annotations

import argparse
import hashlib
import sqlite3
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

from fastapi import Request
from fastapi.responses import JSONResponse

from acp.api.chemistry_browse import BROWSE_FILE, BrowseIndex, task_binding
from acp.api.chemistry_depictions import DEPICTION_FILE, DepictionIndex
from acp.api.server import create_app
from acp.scheduler.structure_source_store import StructureSourceStore
from acp.scheduler.tasks import TaskIndex
from acp_services.data.project_files import DEFAULT_MAX_BYTES
from acp_services.store.store import JobStore
from acp_services.workspace.projects import ProjectManager


def prepare_replay(database: Path, root: Path) -> set[str]:
    """Copy with SQLite's online backup API and rebase project file roots."""
    root.mkdir(parents=True, exist_ok=False)
    target = root / "acp_jobs.db"
    uri = database.resolve(strict=True).as_uri() + "?mode=ro"
    with (
        closing(sqlite3.connect(uri, uri=True)) as original,
        closing(sqlite3.connect(target)) as replay,
    ):
        original.backup(replay)
        projects = {row[0] for row in replay.execute("SELECT project_id FROM projects")}
        for project in projects:
            directory = root / project
            if directory.resolve().parent != root:
                raise ValueError(f"invalid replay project directory: {project}")
            directory.mkdir()
            replay.execute(
                "UPDATE projects SET run_root = ? WHERE project_id = ?",
                (str(directory), project),
            )
        replay.commit()
    return projects


def create_replay(root: Path):
    store = JobStore(root / "acp_jobs.db")
    with closing(sqlite3.connect(store.db_path)) as connection:
        has_source_index = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'structure_source_index'"
        ).fetchone()
    if has_source_index is None:
        # Recreate the startup schema on the copy without running an indexer.
        StructureSourceStore(store.db_path)
    app = create_app(run_root=root, host="127.0.0.1")
    app.state.run_root = str(root)
    app.state.job_manager = SimpleNamespace(
        store=store,
        get=store.get,
        counts=store.counts,
        run_root=root,
        projects=ProjectManager(store, root),
        tasks=TaskIndex(store.db_path),
    )

    @app.middleware("http")
    async def replay_reads_only(request: Request, call_next):
        if request.method not in {"GET", "HEAD"}:
            return JSONResponse({"detail": "replay_read_only"}, status_code=405)
        return await call_next(request)

    return app


def copy_indexed_geometries(index: BrowseIndex, source_root: Path, replay_root: Path) -> None:
    """Copy only indexed geometries with matching content."""
    project_root = (source_root / index.project_id).resolve(strict=True)
    if project_root.parent != source_root:
        raise ValueError("material project escapes the historical root")
    for task in index.tasks:
        for item in task.materials:
            if (
                item.role not in {"scan_frame", "candidate", "collection_member"}
                or item.availability != "present"
            ):
                continue
            source = (project_root / item.path).resolve(strict=True)
            if not source.is_relative_to(project_root) or not source.is_file():
                raise ValueError(f"scan material escapes its project: {item.path}")
            with source.open("rb") as handle:
                data = handle.read(DEFAULT_MAX_BYTES + 1)
            if len(data) > DEFAULT_MAX_BYTES or hashlib.sha256(data).hexdigest() != item.sha256:
                raise ValueError(f"scan material differs from the prepared index: {item.path}")
            target = replay_root / index.project_id / item.path
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                with target.open("xb") as handle:
                    handle.write(data)
            elif target.read_bytes() != data:
                raise ValueError(f"conflicting material in replay: {item.path}")


def indexed_tasks(database: Path, indexes: list[BrowseIndex]) -> dict[str, dict]:
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        return {
            record.task_id: dict(row)
            for index in indexes
            for record in index.tasks
            for row in db.execute(
                "SELECT * FROM tasks WHERE project_id = ? AND task_id = ?",
                (index.project_id, record.task_id),
            )
        }


def rebind_migrated_index(
    index: BrowseIndex, original_tasks: dict[str, dict], migrated_tasks: dict[str, dict]
) -> BrowseIndex:
    """Re-issue a replay index only for rows changed by the migration timestamp."""
    rebound = []
    for record in index.tasks:
        original = original_tasks[record.task_id]
        migrated = migrated_tasks[record.task_id]
        if (
            task_binding(original) != record.task_binding
            or task_binding({**migrated, "updated_at": original["updated_at"]})
            != record.task_binding
        ):
            raise ValueError(f"task binding changed during replay migration: {record.task_id}")
        rebound.append(record.model_copy(update={"task_binding": task_binding(migrated)}))
    return index.model_copy(update={"tasks": rebound})


def publish_report_fixture(app, root: Path) -> None:
    """Publish controlled versions in their own project on the disposable copy."""
    from acp.services_conformer_analysis import prepare_collection_frame, publish_conformer_analysis
    from acp_services.data.artifacts import ArtifactAuthorization, ArtifactRef, ArtifactStore
    from acp_services.store.records import JobRecord, JobSpec, JobStatus
    from cccp.chemistry.network import StructureMembership
    from cccp.chemistry.semantic.conformer_cohort import ResolvedGeometry

    manager = app.state.job_manager
    project = manager.projects.create_project("Conformer report acceptance fixture")
    project_id = project["project_id"]
    job_id = "cn14-conformer-report-fixture"
    record = JobRecord(
        id=job_id,
        spec=JobSpec(workflow="Confsearch", name=job_id, project_id=project_id, input={}),
        status=JobStatus.COMPLETED,
        project_id=project_id,
        work_dir=str(Path(project["run_root"]) / job_id),
        attempt=2,
    )
    manager.store.create(record)
    manager.tasks.sync_from_job(record)
    store = ArtifactStore(root / "artifact-store")
    read = ArtifactAuthorization(project_id=project_id)
    write = replace(read, action="write")
    atoms = {"carbon": "C", "nitrogen": "N"}
    geometries = [
        f"2\ncontrolled fixture {key}\nC 0 0 0\nN {length} 0 0\n"
        for key, length in (("a", 1), ("b", 2), ("unmapped", 3))
    ]
    collection = store.publish(
        ArtifactRef(job_id, 1, "fixture-collection", 1, authorization=read),
        "".join(geometries).encode("utf-8"),
    )
    members = []
    for index, key in enumerate(("a", "b", "unmapped")):
        xyz, frame = prepare_collection_frame(
            store,
            collection=collection,
            frame_index=index,
            line_start=1 + index * 4,
            authorization=write,
        )
        geometry = ResolvedGeometry(
            membership=StructureMembership(
                f"member-{key}",
                "fixture-species",
                key,
                f"conformer-{key}",
                "strict_species",
                ("fixture-evidence",),
            ),
            source_ref=f"fixture-frame-{key}",
            frame_sha256=hashlib.sha256(xyz.encode("utf-8")).hexdigest(),
            xyz=xyz,
            role="stable",
            charge=0,
            multiplicity=1,
            stereo_consistent=True,
            atom_mapping=tuple(atoms.items()) if key != "unmapped" else (),
        )
        members.append((geometry, frame))
    for threshold in (0.5, 0.1):
        publish_conformer_analysis(
            store,
            owner=members[0][1],
            members=members,
            authorization=write,
            species_ref="fixture-species",
            charge=0,
            multiplicity=1,
            species_atom_symbols=atoms,
            threshold=threshold,
        )


def main() -> int:
    import uvicorn

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--replay-root", type=Path, required=True)
    parser.add_argument("--browse", type=Path, action="append", default=[])
    parser.add_argument("--depictions", type=Path, action="append", default=[])
    parser.add_argument("--material-root", "--scan-material-root", type=Path)
    parser.add_argument("--conformer-report-fixture", action="store_true")
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    root = args.replay_root.resolve()
    projects = prepare_replay(args.database, root)
    browse = [BrowseIndex.model_validate_json(path.read_bytes()) for path in args.browse]
    database = root / "acp_jobs.db"
    originals = indexed_tasks(database, browse) if args.material_root is not None else {}
    app = create_replay(root)
    if args.material_root is not None:
        migrated = indexed_tasks(database, browse)
        browse = [rebind_migrated_index(index, originals, migrated) for index in browse]
    for prepared in (
        *browse,
        *(DepictionIndex.model_validate_json(path.read_bytes()) for path in args.depictions),
    ):
        if prepared.project_id not in projects:
            raise ValueError("prepared file belongs to a project absent from the replay")
        name = BROWSE_FILE if isinstance(prepared, BrowseIndex) else DEPICTION_FILE
        target = root / prepared.project_id / name
        with target.open("x", encoding="utf-8") as handle:
            handle.write(prepared.model_dump_json(by_alias=True))
        if isinstance(prepared, BrowseIndex) and args.material_root is not None:
            copy_indexed_geometries(prepared, args.material_root.resolve(strict=True), root)
    if args.conformer_report_fixture:
        publish_report_fixture(app, root)
    # The scheduler lifespan is deliberately disabled. The app only has store
    # and project readers, and all HTTP writes are rejected by the outer guard.
    uvicorn.run(app, host="127.0.0.1", port=args.port, lifespan="off")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
