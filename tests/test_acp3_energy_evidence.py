"""CN-07 energy evidence: prepared values + declared conditions, never a delta."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from acp.api import chemistry_reaction_routes as api
from acp.api.chemistry_energy_evidence import energy_evidence


def _product(path: str = "energy/opt.json") -> dict:
    return {"id": "e1", "label": "opt", "path": path, "kind": "energy_report"}


def _payload(**overrides) -> dict:
    document = {
        "schema_version": "acp_energy_product_v1",
        "step_id": "opt",
        "step_kind": "opt",
        "energy": -154.123456789,
        "energy_hartree": -154.123456789,
        "unit": "hartree",
        "method": "r2SCAN-3c",
        "source": "scientific_result.json",
    }
    document.update(overrides)
    return document


def _task(tmp_path: Path, products: list[dict], payloads: dict[str, object]) -> Path:
    task = tmp_path / "task"
    result = task / "RESULT"
    (result / "energy").mkdir(parents=True)
    (result / "result_manifest.json").write_text(json.dumps({"products": products}), encoding="utf-8")
    for name, payload in payloads.items():
        (result / name).write_text(json.dumps(payload), encoding="utf-8")
    return task


def test_missing_manifest_is_absent(tmp_path: Path) -> None:
    (tmp_path / "empty").mkdir()
    evidence = energy_evidence(tmp_path / "empty")
    assert evidence["state"] == "absent"
    assert evidence["reasons"] == ["result_manifest_missing"]


def test_reads_values_and_declared_conditions(tmp_path: Path) -> None:
    task = _task(tmp_path, [_product()], {"energy/opt.json": _payload()})
    evidence = energy_evidence(task)
    assert evidence["state"] == "read"
    [source] = evidence["sources"]
    assert source["energy_hartree"] == -154.12345679
    assert source["unit"] == "hartree"
    assert source["method"] == "r2SCAN-3c"
    assert source["step_kind"] == "opt"
    assert source["conditions"] == {"method": "r2SCAN-3c", "basis": None, "solvent": None,
                                    "charge": None, "multiplicity": None}
    assert source["condition_digest"].startswith("sha256:")
    assert len(source["condition_digest"]) == 71


def test_the_condition_digest_tracks_declared_conditions_only(tmp_path: Path) -> None:
    first = _task(tmp_path / "a", [_product()], {"energy/opt.json": _payload()})
    same = _task(tmp_path / "b", [_product()], {"energy/opt.json": _payload(energy_hartree=-1.0)})
    other = _task(tmp_path / "c", [_product()], {"energy/opt.json": _payload(method="wB97X-D4")})
    digest = lambda task: energy_evidence(task)["sources"][0]["condition_digest"]  # noqa: E731
    assert digest(first) == digest(same), "a different value alone does not change the level"
    assert digest(first) != digest(other), "a different method is a different level"


def test_invalid_products_are_explained_not_coerced(tmp_path: Path) -> None:
    task = _task(tmp_path, [_product("energy/nan.json"), _product("energy/old.json")], {})
    (task / "RESULT" / "energy" / "nan.json").write_text(
        json.dumps(_payload(energy_hartree=float("nan"))), encoding="utf-8"
    )
    (task / "RESULT" / "energy" / "old.json").write_text(
        json.dumps({"schema_version": "v0", "energy_hartree": -1.0, "unit": "hartree"}), encoding="utf-8"
    )
    evidence = energy_evidence(task)
    assert evidence["state"] == "unavailable"
    assert evidence["sources"] == []
    assert set(evidence["reasons"]) == {"energy_product_invalid_value", "energy_product_malformed"}


def test_a_product_path_cannot_escape_the_result_directory(tmp_path: Path) -> None:
    secret = tmp_path / "secret.json"
    secret.write_text(json.dumps(_payload()), encoding="utf-8")
    task = _task(tmp_path, [_product("../secret.json")], {})
    evidence = energy_evidence(task)
    assert evidence["state"] == "unavailable"
    assert "energy_product_missing" in evidence["reasons"]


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


def test_route_is_attempt_scoped_and_never_fetches(tmp_path: Path, monkeypatch) -> None:
    task = _task(tmp_path, [_product()], {"energy/opt.json": _payload()})
    record = SimpleNamespace(
        project_id="p", spec=SimpleNamespace(project_id="p"), attempt=2, work_dir=str(task)
    )
    client = _client(monkeypatch, record)
    response = client.get("/projects/p/chemistry/energy-evidence/job-1/2")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.energy-evidence.v1"
    assert body["state"] == "read"
    assert body["sources"][0]["energy_hartree"] == -154.12345679

    assert client.get("/projects/p/chemistry/energy-evidence/job-1/1").status_code == 404
    assert client.get("/projects/q/chemistry/energy-evidence/job-1/2").status_code == 404
    assert client.get("/projects/p/chemistry/energy-evidence/absent/2").status_code == 404

    missing = _client(monkeypatch, SimpleNamespace(
        project_id="p", spec=SimpleNamespace(project_id="p"), attempt=1,
        work_dir=str(tmp_path / "not-there"),
    ))
    body = missing.get("/projects/p/chemistry/energy-evidence/job-1/1").json()
    assert body["state"] == "unavailable"
    assert body["reasons"] == ["task_directory_missing"]


def test_capability_discovery_lists_the_route() -> None:
    from acp.api import chemistry_discovery

    app = FastAPI()
    app.include_router(api.router)
    app.include_router(chemistry_discovery.router)
    body = TestClient(app).get("/chemistry/network-capabilities").json()
    capability = body["capabilities"]["energy_evidence_read"]
    assert capability["available"] is True
    assert capability["path"] == "/projects/{project_id}/chemistry/energy-evidence/{job_id}/{attempt}"
