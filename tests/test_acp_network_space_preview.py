"""Explicit analysis route is scoped, bounded and does not write a job."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from acp.api import v2_chemistry_network as api
from acp.api.v2_routes import _chemistry_source_store
from cccp.analysis.structure.identity import SCHEME


def test_preview_uses_registry_and_checks_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    gates = []
    manager = object()
    monkeypatch.setattr(api, "_manager", lambda request: manager)
    monkeypatch.setattr(
        api, "_project_or_404", lambda request, project: gates.append(project) or project
    )
    monkeypatch.setattr(
        api,
        "_resolve_network_identities",
        lambda *args, **kwargs: [
            {"identity_key": "mol_a", "canonical_smiles": "CCO", "charge": 0, "multiplicity": 1}
        ],
    )
    app = FastAPI()
    app.include_router(api.router)
    with TestClient(app) as client:
        response = client.post("/projects/p/chemistry/space-preview")
    assert response.status_code == 200
    body = response.json()
    assert body["preview_only"] is True
    assert body["object_ids"] == ["mol_a"]
    assert gates == ["p"]


def test_missing_registry_is_not_an_empty_success(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api, "_manager", lambda request: object())
    monkeypatch.setattr(api, "_project_or_404", lambda request, project: project)
    monkeypatch.setattr(api, "_resolve_network_identities", lambda *args, **kwargs: None)
    with pytest.raises(HTTPException) as error:
        api.project_space_preview("p", SimpleNamespace())
    assert error.value.status_code == 503


def test_gate_failure_prevents_analysis_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(api, "_manager", lambda request: object())

    def deny(request: object, project: str) -> str:
        raise HTTPException(404, "Project not found")

    monkeypatch.setattr(api, "_project_or_404", deny)
    with pytest.raises(HTTPException) as error:
        api.project_space_preview("other", SimpleNamespace())
    assert error.value.status_code == 404


def test_saved_space_is_versioned_scoped_and_stale_without_reanalysis(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    manager = SimpleNamespace(run_root=tmp_path)
    monkeypatch.setattr(api, "_manager", lambda request: manager)
    monkeypatch.setattr(api, "_project_or_404", lambda request, project: project)
    gates = []
    monkeypatch.setattr(api, "_require_entry_access", lambda *args, **kwargs: gates.append(kwargs))
    rows = [
        {
            "identity_key": key,
            "canonical_smiles": smiles,
            "charge": 0,
            "multiplicity": 1,
            "scheme": scheme,
        }
        for key, smiles, scheme in (
            ("a", "CCO", SCHEME),
            ("b", "CCN", SCHEME),
            ("ts", "CC", SCHEME),
            ("weak", "C", "legacy"),
        )
    ]
    available = [True]
    monkeypatch.setattr(
        api, "_resolve_network_identities", lambda *a, **kw: rows[:] if available[0] else None
    )
    monkeypatch.setattr(
        api,
        "_chemistry_source_store",
        lambda manager: SimpleNamespace(
            query_sources=lambda **kw: {
                "items": [{"molecule_identity_key": "ts"}],
                "next_cursor": None,
            }
        ),
    )
    app = FastAPI()
    app.include_router(api.router)
    url = "/projects/p/chemistry/space-analyses"
    with TestClient(app) as client:
        response = client.post(url, json={"distance_threshold": 0.2})
        assert response.status_code == 201, response.text
        saved = response.json()
        ref = saved["artifact_ref"]
        analysis = saved["report"]["analysis"]
        assert analysis["object_ids"] == ["a", "b"]
        assert analysis["clusters"] == [] and analysis["embedding"] == "classical_mds"
        assert analysis["distance_matrix"][0][1] > 0
        assert {row["id"]: row["reason"] for row in analysis["excluded"]} == {
            "ts": "transition_state_requires_geometry",
            "weak": "unsupported_identity_scheme",
        }
        assert saved["report"]["quality"]["normalized_distance_stress"] < 1e-12
        assert client.post(url, json={"distance_threshold": 0.2}).json()["artifact_ref"] == ref
        new = client.post(url, json={"distance_threshold": 0.3}).json()["artifact_ref"]
        assert new["digest"] != ref["digest"]
        params = {"digest": ref["digest"]}
        read = client.get(url, params=params)
        assert read.headers["Cache-Control"] == "no-store"
        assert read.json() == {**saved, "state": "current", "reasons": []}
        assert client.get(url.replace("/p/", "/other/"), params=params).status_code == 409
        available[0] = False
        assert client.get(url, params=params).json()["state"] == "unverified"
        available[0] = True
        rows[0]["canonical_smiles"] = "CCC"
        stale = client.get(url, params=params).json()
        assert stale == {**saved, "state": "stale", "reasons": ["input_snapshot_changed"]}
        body_file = next(tmp_path.rglob(ref["digest"].removeprefix("sha256:") + ".body"))
        body_file.write_bytes(b"corrupt")
        assert client.get(url, params=params).status_code == 409
    assert {entry["action"] for entry in gates} == {"read", "write"}


def test_network_source_reader_never_initializes_missing_database(tmp_path: Path) -> None:
    db_path = tmp_path / "missing.db"
    manager = SimpleNamespace(store=SimpleNamespace(db_path=db_path))
    reader = _chemistry_source_store(manager)
    with pytest.raises(sqlite3.Error):
        reader.query_sources(project_id="p", role="TS")
    assert not db_path.exists()
