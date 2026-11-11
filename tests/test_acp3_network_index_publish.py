"""The network index publisher: dry-run first, project-scoped, never silent."""

from __future__ import annotations

import importlib.util
import json
import sqlite3
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _publisher():
    path = ROOT / "scripts" / "acceptance" / "acp3_publish_network_index.py"
    spec = importlib.util.spec_from_file_location("acp3_publish_network_index", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_root(tmp_path: Path, project: str = "p-1") -> tuple[Path, Path]:
    root = tmp_path / "run"
    project_root = root / project
    project_root.mkdir(parents=True)
    database = root / "acp_jobs.db"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE projects (project_id TEXT PRIMARY KEY, run_root TEXT)")
        connection.execute("INSERT INTO projects VALUES (?, ?)", (project, str(project_root)))
    return database, project_root


def _browse(project: str = "p-1", task: str = "t1") -> dict:
    return {
        "schema": "acp3.chemistry.browse-index.v1",
        "project_id": project,
        "tasks": [
            {
                "task_id": task,
                "task_binding": "binding-" + task,
                "disposition": "local_material",
                "materials": [],
            }
        ],
    }


def _write(tmp_path: Path, name: str, document: dict) -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


def test_publish_is_dry_run_then_idempotent_then_verifiable(tmp_path: Path) -> None:
    publisher = _publisher()
    database, project_root = _run_root(tmp_path)
    index = _write(tmp_path, "browse.json", _browse())
    target = project_root / "network-browse-index.v1.json"

    preview = publisher.publish(database=database, project="p-1", index=index)
    assert preview["action"] == "would_write"
    assert preview["digest"].startswith("sha256:")
    assert preview["counts"] == {"tasks": 1}
    assert not target.exists(), "a dry run never writes into the run root"

    written = publisher.publish(database=database, project="p-1", index=index, write=True)
    assert written["action"] == "written"
    assert target.read_bytes() == index.read_bytes()

    assert publisher.publish(database=database, project="p-1", index=index, write=True)["action"] == "unchanged"
    assert publisher.publish(database=database, project="p-1", index=index, verify=True)["action"] == "verified"


def test_publish_refuses_foreign_invalid_and_unbound_indexes(tmp_path: Path) -> None:
    publisher = _publisher()
    database, project_root = _run_root(tmp_path)

    with pytest.raises(publisher.PublishRefused):
        publisher.publish(database=database, project="p-1",
                          index=_write(tmp_path, "foreign.json", _browse("p-2")), write=True)
    with pytest.raises(publisher.PublishRefused):
        publisher.publish(database=database, project="p-1",
                          index=_write(tmp_path, "schema.json", {"schema": "nope", "project_id": "p-1"}),
                          write=True)
    # The index must satisfy its own contract, not just be JSON.
    broken = _browse()
    del broken["tasks"][0]["materials"]
    with pytest.raises(publisher.PublishRefused):
        publisher.publish(database=database, project="p-1",
                          index=_write(tmp_path, "broken.json", broken), write=True)
    with pytest.raises(publisher.PublishRefused):
        publisher.publish(database=database, project="absent",
                          index=_write(tmp_path, "browse.json", _browse()), write=True)
    assert not (project_root / "network-browse-index.v1.json").exists(), "a refusal writes nothing"


def test_publish_supersedes_with_a_backup_only_when_asked(tmp_path: Path) -> None:
    publisher = _publisher()
    database, project_root = _run_root(tmp_path)
    target = project_root / "network-browse-index.v1.json"
    first = _write(tmp_path, "first.json", _browse(task="t1"))
    second = _write(tmp_path, "second.json", _browse(task="t2"))
    publisher.publish(database=database, project="p-1", index=first, write=True)

    with pytest.raises(publisher.PublishRefused):
        publisher.publish(database=database, project="p-1", index=second, write=True)
    assert target.read_bytes() == first.read_bytes(), "a refusal leaves the published index alone"

    replaced = publisher.publish(
        database=database, project="p-1", index=second, write=True, replace=True
    )
    assert replaced["action"] == "written"
    assert target.read_bytes() == second.read_bytes()
    backup = Path(replaced["backup"])
    assert backup.is_file() and backup.read_bytes() == first.read_bytes()

    # Depiction indexes take the same path with their own filename.
    depiction = _write(tmp_path, "depictions.json", {
        "schema": "acp3.chemistry.depictions.v1", "project_id": "p-1", "depictions": [],
    })
    result = publisher.publish(database=database, project="p-1", index=depiction, write=True)
    assert result["kind"] == "depiction"
    assert (project_root / "network-depictions.v1.json").is_file()
