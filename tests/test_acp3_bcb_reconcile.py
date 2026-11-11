"""Protect historical BCB inventory from path and ownership misattribution."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from scripts.acceptance.acp3_bcb_reconcile import ASSOCIATIONS, local_path, members, reconcile


def test_inventory_keeps_shared_directory_on_matching_job(tmp_path: Path) -> None:
    directory = tmp_path / "scan"
    directory.mkdir()
    database = tmp_path / "acp_jobs.db"
    with sqlite3.connect(database) as db:
        db.executescript(
            "CREATE TABLE tasks(task_id,job_id,project_id,workflow,status,node_path,updated_at);"
            "CREATE TABLE jobs(id,project_id,status,work_dir);"
        )
        for task_id, status in ((ASSOCIATIONS[0], "failed"), (ASSOCIATIONS[3], "completed")):
            db.execute(
                "INSERT INTO tasks VALUES (?,?,?,?,?,?,?)",
                (task_id, task_id, "uncategorized", "PESsearch", status, "scan", "t1"),
            )
        db.execute(
            "INSERT INTO jobs VALUES (?,?,?,?)",
            (ASSOCIATIONS[3], "uncategorized", "completed", "scan"),
        )
    before = database.read_bytes()
    rows = reconcile(tmp_path)["tasks"]
    assert rows[0]["disposition"] == "shared_directory_without_job_binding"
    assert "materials" not in rows[0]
    assert rows[1]["disposition"] == "local_material"
    assert rows[1]["attempt"] is None
    assert database.read_bytes() == before


def test_collection_preserves_second_frame_and_truncated_tail(tmp_path: Path) -> None:
    path = tmp_path / "collection.xyz"
    path.write_text("1\nfirst\nH 0 0 0\n1\nsecond\nH 1 0 0\n2\npartial\nH 1 0 0\n")
    rows = members(tmp_path, path)
    assert [row["line_start"] for row in rows] == [1, 4, 7]
    assert [row["browse_eligible"] for row in rows] == [True, True, False]
    assert rows[0]["geometry"]["content_checksum"] != rows[1]["geometry"]["content_checksum"]


def test_path_mapping_rejects_escape(tmp_path: Path) -> None:
    assert local_path(tmp_path.resolve(), "/mnt/e/run/scan", "/mnt/e/run") == tmp_path / "scan"
    with pytest.raises(ValueError):
        local_path(tmp_path.resolve(), "/mnt/e/run/../outside", "/mnt/e/run")
