"""Inventory local BCB research from explicit read-only database and file roots."""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path
from typing import Any

from acp.results.structure_policy import collection_product, single_geometry
from cccp.io.xyz_validation import read_single_frame_xyz

PROJECT = "f8022072-48bf-43c8-83e6-d4daac8106b0"
ASSOCIATIONS = (
    "20260824_194151_001_PESsearch",
    "20260824_194807_002_INT_P_energy_mt5g72i5_2_global_min_xyz_P",
    "20260824_201546_001_INT_P_energy_mt5g72i5_2_global_min_xyz_P",
    "20260825_130522_001_INT_P_energy_mt5g72i5_2_global_min_xyz_P",
)


def local_path(root: Path, value: str, historical_root: str = "") -> Path:
    """Resolve only paths contained in the explicitly supplied local root."""
    prefix = historical_root.rstrip("/") + "/"
    if historical_root and value.startswith(prefix):
        value = value[len(prefix) :]
    path = (root / value).resolve()
    path.relative_to(root)
    return path


def source(root: Path, path: Path) -> dict[str, Any]:
    path = path.resolve()
    relative = path.relative_to(root).as_posix()
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return {"path": relative, "availability": "missing"}
    except OSError as exc:
        return {"path": relative, "availability": "unreadable", "reason": type(exc).__name__}
    return {
        "path": relative,
        "availability": "present",
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def document(root: Path, path: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    ref = source(root, path)
    if ref["availability"] != "present":
        return {}, ref
    try:
        data = json.loads(path.read_bytes())
        if not isinstance(data, dict):
            raise ValueError("expected an object")
    except (ValueError, OSError):
        return {}, {**ref, "availability": "invalid"}
    return data, ref


def members(root: Path, path: Path) -> list[dict[str, Any]]:
    lines = path.read_text(encoding="utf-8").splitlines()
    ref = source(root, path)
    result = []
    offset = 0
    while offset < len(lines):
        if not lines[offset].strip():
            offset += 1
            continue
        try:
            end = offset + int(lines[offset]) + 2
        except ValueError:
            end = offset
        geometry = single_geometry("\n".join(lines[offset:end])) if end > offset else None
        result.append(
            {
                "source": ref,
                "frame_index": len(result),
                "line_start": offset + 1,
                "geometry": geometry,
                "browse_eligible": geometry is not None,
                "calculation_reuse": "requires_existing_admission",
            }
        )
        if geometry is None:
            break
        offset = end
    return result


def materials(root: Path, folder: Path) -> dict[str, Any]:
    result = folder / "RESULT"
    manifest, manifest_ref = document(root, result / "result_manifest.json")
    products = []
    for product in manifest.get("products", []):
        path = local_path(result.resolve(), product["path"])
        ref = source(root, path)
        item = {"id": product["id"], "kind": product["kind"], "source": ref}
        if (
            collection_product(product)
            and path.suffix == ".xyz"
            and ref["availability"] == "present"
        ):
            item["members"] = members(root, path)
        products.append(item)
    path_manifest, path_ref = document(root, result / "mechanism/s2_path_manifest.json")
    scan = path_manifest.get("scan", {})
    scan_dir = local_path(folder, scan["scan_dir"]) if scan.get("scan_dir") else None
    frames = [
        {
            "index": frame["index"],
            "source": source(root, local_path(scan_dir, frame["geometry_path"])),
            "optimization_converged": frame.get("optimization_converged"),
            "single_point_status": frame.get("single_point_status"),
        }
        for frame in scan.get("frames", [])
        if scan_dir is not None
    ]
    profile, profile_ref = document(root, result / "pes_search/pes_profile.json")
    if not frames and profile:
        # Historical profile has no manifest frame paths. Record observed files
        # separately from the requested point count and execution status.
        for frame in sorted(folder.glob("WORK/02_SEARCH/*/scan_frames/frame_*.xyz")):
            frames.append(
                {
                    "source": source(root, frame),
                    "index": int(frame.stem.removeprefix("frame_")),
                    "provenance": "observed_legacy_scan_file",
                }
            )
    candidates, candidate_ref = document(root, result / "mechanism/s2_candidate_manifest.json")
    indexed_candidates = [
        {
            **entry,
            "geometry_source": source(root, local_path(result.resolve(), entry["geometry"])),
        }
        for entry in candidates.get("candidates", [])
    ]
    for key in ("ts_candidates", "int_candidates"):
        for entry in profile.get(key, []):
            path = local_path((result / "structures").resolve(), entry["candidate_id"] + ".xyz")
            indexed_candidates.append(
                {
                    **entry,
                    "geometry_source": source(root, path),
                    "provenance": "legacy_profile_candidate",
                }
            )
    frame_refs = {frame["index"]: frame["source"] for frame in frames}
    for entry in indexed_candidates:
        entry["scan_frame_source"] = frame_refs.get(entry.get("frame_index"))
        entry["calculation_reuse"] = "requires_existing_admission"
    review, review_ref = document(root, result / "mechanism/s2_review.json")
    checkpoint, checkpoint_ref = document(root, folder / "WORK/00_RUNTIME/checkpoint.json")
    job_file, job_file_ref = document(root, folder / "job.json")
    return {
        "manifest": manifest_ref,
        "products": products,
        "scan_manifest": path_ref,
        "legacy_profile": profile_ref,
        "frames": frames,
        "requested_points": path_manifest.get("protocol", {}).get("coordinate", {}).get("n_points")
        if scan
        else profile.get("coordinate", {}).get("n_points"),
        "scan_input": source(root, scan_dir / "input.xyz") if scan_dir else None,
        "candidate_manifest": candidate_ref,
        "candidates": indexed_candidates,
        "review": {
            "source": review_ref,
            "status": review.get("status"),
            "selected_ts": review.get("selected_ts"),
            "selected_intermediates": review.get("selected_intermediates"),
        },
        "checkpoint": {
            "source": checkpoint_ref,
            "items": [
                {key: item.get(key) for key in ("item_id", "candidate_id", "status", "error")}
                for item in checkpoint.get("items_state", {}).values()
                if item.get("item_id")
            ],
        },
        "job_file": {"source": job_file_ref, "status": job_file.get("status")},
        "calculation_reuse": "requires_existing_admission",
    }


def reconcile(root: Path, historical_root: str = "") -> dict[str, Any]:
    root = root.resolve()
    database = (root / "acp_jobs.db").resolve()
    database.relative_to(root)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        tasks = [
            dict(row)
            for row in db.execute(
                "SELECT task_id, job_id, project_id, workflow, status, node_path, updated_at "
                "FROM tasks ORDER BY task_id"
            )
        ]
        columns = {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}
        attempt_column = "attempt" if "attempt" in columns else "NULL AS attempt"
        jobs = {
            row["id"]: dict(row)
            for row in db.execute(
                f"SELECT id, project_id, status, work_dir, {attempt_column} FROM jobs"
            )
        }
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        index_counts = {
            table: db.execute(
                f"SELECT count(*) FROM {table} WHERE project_id=?", (PROJECT,)
            ).fetchone()[0]
            if table in tables
            else None
            for table in ("structure_source_index", "structure_identities", "chemistry_claims")
        }
    selected = [
        task
        for task in tasks
        if task["project_id"] == PROJECT
        or (task["project_id"] == "uncategorized" and task["task_id"] in ASSOCIATIONS)
    ]
    folders = {
        task["task_id"]: local_path(root, task["node_path"], historical_root) for task in selected
    }
    path_counts = Counter(folders.values())
    entries = []
    for task in selected:
        folder = folders[task["task_id"]]
        job = jobs.get(task["job_id"])
        owned = (
            job
            and job["project_id"] == task["project_id"]
            and local_path(root, job["work_dir"], historical_root) == folder
        )
        if job and not owned:
            disposition = "job_scope_or_directory_conflict"
        elif not folder.is_dir():
            disposition = "missing_directory"
        elif path_counts[folder] > 1 and not owned:
            disposition = "shared_directory_without_job_binding"
        else:
            disposition = "local_material"
        entry = {
            **task,
            "directory": folder.relative_to(root).as_posix(),
            "disposition": disposition,
            "job_status": job["status"] if owned else None,
            "attempt": job["attempt"] if owned else None,
        }
        if disposition == "local_material":
            material = materials(root, folder)
            entry["materials"] = material
            entry["status_conflicts"] = []
            if owned and material["job_file"]["status"] not in (None, job["status"]):
                entry["status_conflicts"].append("job_database_vs_job_file")
            if (
                not owned
                and task["status"] == "running"
                and any(item["status"] == "failed" for item in material["checkpoint"]["items"])
            ):
                entry["status_conflicts"].append("orphan_running_task_vs_failed_checkpoint_item")
        entries.append(entry)
    return {
        "root": str(root),
        "database_task_count": len(tasks),
        "database_job_count": len(jobs),
        "excluded_task_count": len(tasks) - len(selected),
        "project_index_counts": index_counts,
        "tasks": entries,
    }


def association_preview(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    root = Path(snapshot["root"])
    minima = [
        p["source"]
        for task in snapshot["tasks"]
        if task["project_id"] == PROJECT
        for p in task.get("materials", {}).get("products", [])
        if p["id"] == "global_min" and p["source"]["availability"] == "present"
    ]
    preview = []
    for task in snapshot["tasks"]:
        if task["project_id"] != "uncategorized":
            continue
        scan_input = task.get("materials", {}).get("scan_input")
        matches = []
        if scan_input and scan_input["availability"] == "present":
            geometry = read_single_frame_xyz(root / scan_input["path"])
            matches = [
                ref for ref in minima if read_single_frame_xyz(root / ref["path"]) == geometry
            ]
        preview.append(
            {
                "task_id": task["task_id"],
                "from_project": task["project_id"],
                "proposed_project": PROJECT,
                "status": "review_required",
                "disposition": task["disposition"],
                "scan_input": scan_input,
                "exact_ordered_coordinate_matches": matches,
                "impact": ["task project", "linked job and indexed references if present"],
                "rollback": "restore captured project bindings from a pre-change snapshot",
            }
        )
    return preview


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--historical-root", default="")
    parser.add_argument("--browse-project", choices=(PROJECT, "uncategorized"))
    args = parser.parse_args()
    snapshot = reconcile(args.root, args.historical_root)
    if args.browse_project:
        from acp.api.chemistry_browse import browse_index_from_inventory

        print(
            browse_index_from_inventory(snapshot, args.browse_project).model_dump_json(
                by_alias=True
            )
        )
        return 0
    snapshot["association_preview"] = association_preview(snapshot)
    print(json.dumps(snapshot, indent=2, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
