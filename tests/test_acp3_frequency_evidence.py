"""CN-08 frequency evidence: prepared facts only, bounded, never a verdict."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from acp.api import chemistry_reaction_routes as api
from acp.api.chemistry_frequency_evidence import frequency_evidence


def _task(tmp_path: Path, products: list[dict], payloads: dict[str, object]) -> Path:
    task = tmp_path / "task"
    result = task / "RESULT"
    result.mkdir(parents=True)
    (result / "result_manifest.json").write_text(
        json.dumps({"products": products}), encoding="utf-8"
    )
    for name, payload in payloads.items():
        (result / name).write_text(json.dumps(payload), encoding="utf-8")
    return task


def _product(path: str = "modes.json", kind: str = "frequency_modes") -> dict:
    return {"id": "modes", "label": "freq", "path": path, "kind": kind}


def _modes_payload(*, imaginary: bool = True) -> dict:
    rows = [{"mode_index": 6, "frequency_cm1": 42.1, "imaginary": False}]
    if imaginary:
        rows.insert(0, {"mode_index": 5, "frequency_cm1": -512.25, "imaginary": True})
    return {"schema_version": "normal_modes_v1", "modes": rows, "normal_modes_available": True}


def test_missing_manifest_is_absent_not_zero(tmp_path: Path) -> None:
    task = tmp_path / "empty"
    task.mkdir()
    evidence = frequency_evidence(task)
    assert evidence["state"] == "absent"
    assert evidence["sources"] == []
    assert evidence["reasons"] == ["result_manifest_missing"]


def test_reads_imaginary_modes_and_lowest_mode(tmp_path: Path) -> None:
    task = _task(tmp_path, [_product()], {"modes.json": _modes_payload()})
    evidence = frequency_evidence(task)
    assert evidence["state"] == "read"
    assert evidence["truncated"] is False
    [source] = evidence["sources"]
    assert source["mode_count"] == 2
    assert source["imaginary_count"] == 1
    assert source["imaginary"] == [-512.25]
    assert source["lowest_mode_cm1"] == -512.25
    assert source["has_imaginary"] is True
    assert source["normal_modes_available"] is True
    assert source["path"] == "modes.json"


def test_a_minimum_reports_no_imaginary_value(tmp_path: Path) -> None:
    task = _task(tmp_path, [_product()], {"modes.json": _modes_payload(imaginary=False)})
    [source] = frequency_evidence(task)["sources"]
    assert source["imaginary_count"] == 0
    assert source["imaginary"] == []
    assert source["has_imaginary"] is False


def test_product_path_cannot_escape_the_result_directory(tmp_path: Path) -> None:
    outside = tmp_path / "secret.json"
    outside.write_text(json.dumps({"modes": [{"frequency_cm1": -1.0}]}), encoding="utf-8")
    task = _task(tmp_path, [_product("../secret.json")], {})
    evidence = frequency_evidence(task)
    assert evidence["state"] == "unavailable"
    assert evidence["sources"] == []
    assert "frequency_product_missing" in evidence["reasons"]


def test_malformed_product_and_manifest_degrade_explicitly(tmp_path: Path) -> None:
    task = _task(tmp_path, [_product()], {})
    (task / "RESULT" / "modes.json").write_text("{not json", encoding="utf-8")
    evidence = frequency_evidence(task)
    assert evidence["state"] == "unavailable"
    assert "frequency_product_unreadable" in evidence["reasons"]

    (task / "RESULT" / "result_manifest.json").write_text("[]", encoding="utf-8")
    evidence = frequency_evidence(task)
    assert evidence["state"] == "unavailable"
    assert evidence["reasons"] == ["result_manifest_malformed"]


def test_no_frequency_product_is_absent(tmp_path: Path) -> None:
    task = _task(tmp_path, [{"id": "s", "label": "x", "path": "s.xyz", "kind": "structure"}], {})
    evidence = frequency_evidence(task)
    assert evidence["state"] == "absent"
    assert evidence["reasons"] == ["no_frequency_product"]


def _client(monkeypatch: pytest.MonkeyPatch, record) -> TestClient:
    manager = SimpleNamespace(
        projects=SimpleNamespace(get_project=lambda project: {"project_id": project}),
        store=SimpleNamespace(get=lambda job_id: record if job_id == "job-1" else None),
    )
    monkeypatch.setattr(api, "_manager", lambda request: manager)
    from acp.api import v2_chemistry_network

    monkeypatch.setattr(v2_chemistry_network, "_manager", lambda request: manager)
    app = FastAPI()
    app.include_router(api.router)
    return TestClient(app)


def test_route_reads_one_attempt_and_refuses_another(tmp_path: Path, monkeypatch) -> None:
    task = _task(tmp_path, [_product()], {"modes.json": _modes_payload()})
    record = SimpleNamespace(
        project_id="p", spec=SimpleNamespace(project_id="p"), attempt=2, work_dir=str(task)
    )
    client = _client(monkeypatch, record)
    response = client.get("/projects/p/chemistry/frequency-evidence/job-1/2")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["schema"] == "acp3.chemistry.frequency-evidence.v1"
    assert payload["job_id"] == "job-1" and payload["attempt"] == 2
    assert payload["state"] == "read"
    assert payload["sources"][0]["imaginary_count"] == 1
    assert payload["sources"][0]["imaginary"] == [-512.25]

    assert client.get("/projects/p/chemistry/frequency-evidence/job-1/1").status_code == 404
    assert client.get("/projects/q/chemistry/frequency-evidence/job-1/2").status_code == 404
    assert client.get("/projects/p/chemistry/frequency-evidence/absent/2").status_code == 404


def test_route_reports_a_missing_task_directory_without_fetching(tmp_path: Path, monkeypatch) -> None:
    record = SimpleNamespace(
        project_id="p",
        spec=SimpleNamespace(project_id="p"),
        attempt=1,
        work_dir=str(tmp_path / "not-there"),
    )
    client = _client(monkeypatch, record)
    response = client.get("/projects/p/chemistry/frequency-evidence/job-1/1")
    assert response.status_code == 200, response.text
    assert response.json()["state"] == "unavailable"
    assert response.json()["reasons"] == ["task_directory_missing"]


def test_capability_discovery_lists_the_route(monkeypatch) -> None:
    from acp.api import chemistry_discovery

    app = FastAPI()
    app.include_router(api.router)
    app.include_router(chemistry_discovery.router)
    body = TestClient(app).get("/chemistry/network-capabilities").json()
    capability = body["capabilities"]["frequency_evidence_read"]
    assert capability["method"] == "GET"
    assert capability["available"] is True
    assert capability["path"] == (
        "/projects/{project_id}/chemistry/frequency-evidence/{job_id}/{attempt}"
    )
