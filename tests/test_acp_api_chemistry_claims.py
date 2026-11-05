"""ACP3 chemistry graph + claim API tests (A-PR6).

Contract: ``docs/reference/next-change/ACP_Chemistry_Network_Contract_20261103.md``
§11 (versioned graph extension, Services-CAS writes, cache-only GET, missing
evidence is never an edge).

All cases are in-process over ``create_app`` (``TestClient``).  They are skipped
on a host without ``fcntl`` because importing ``acp.api.server`` pulls
``acp_services.runtime.attempt_freeze``; a skip is recorded as SKIP /
NOT_VERIFIED, never as a pass.
"""

from __future__ import annotations

import sys
from collections.abc import Generator
from pathlib import Path
from typing import Any

import pytest

_GRAPH = "/api/v2/projects/{project_id}/chemistry/graph"
_CLAIMS = "/api/v2/chemistry/claims"

_CHECKSUM_A = "sha256:" + "a" * 64
_CHECKSUM_B = "sha256:" + "b" * 64
_SHA = "sha256:" + "c" * 64


def _load_create_app() -> Any:
    try:
        from acp.api.server import create_app
    except ImportError as exc:  # pragma: no cover - platform limitation
        if sys.platform == "win32" and "fcntl" in str(exc):
            pytest.skip(f"acp.api.server needs fcntl (POSIX only): {exc}")
        raise
    return create_app


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[Any, None, None]:
    import unittest.mock as mock

    from fastapi.testclient import TestClient

    create_app = _load_create_app()
    monkeypatch.setenv("ACP_RUN_ROOT", str(tmp_path))
    monkeypatch.setenv("ACP_DEPLOYMENT_TIER", "local-single")
    monkeypatch.setenv("ACP_PUBLIC_ORIGIN", "")
    monkeypatch.setenv("ACP_MAX_RUNNING", "1")
    with mock.patch("acp.scheduler.capabilities.local_satisfies", return_value=True):
        with TestClient(create_app(run_root=tmp_path, max_running=1)) as test_client:
            yield test_client


def _default_project_id(client: Any) -> str:
    response = client.get("/api/v2/projects")
    assert response.status_code == 200, response.text
    for project in response.json():
        if project["name"] == "Uncategorized":
            return str(project["project_id"])
    raise AssertionError("default project missing")


def _get(client: Any, url: str) -> Any:
    """GET with the frozen zero-side-effect guard (``store.counts()``)."""
    manager = client.app.state.job_manager
    before = manager.store.counts()
    response = client.get(url)
    after = manager.store.counts()
    assert after == before, f"GET {url} changed store counts: {before} -> {after}"
    return response


def _entry(
    job_id: str,
    project_id: str,
    *,
    checksum: str,
    path: str,
    name: str = "ethanol",
    formula: str = "",
    role: str = "",
) -> dict[str, Any]:
    """One structure-source discovery entry (the shape the indexer writes)."""
    return {
        "job_id": job_id,
        "path": path,
        "project_id": project_id,
        "molecule_name": name,
        "workflow": "Confsearch",
        "formula": formula,
        "atom_count": 9 if formula else None,
        "charge": 0 if formula else None,
        "content_checksum": checksum,
        "role": role,
        "molecule_identity": None,
    }


def _seed_sources(client: Any, entries: list[dict[str, Any]]) -> None:
    from acp.scheduler.structure_source_store import StructureSourceStore

    manager = client.app.state.job_manager
    store = StructureSourceStore(manager.store.db_path)
    assert store.upsert_index_entries(entries) == len(entries)


def _claim_payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "statement": "A and B are related",
        "relation_kind": "verified_relation",
        "species_refs": [],
        "structure_refs": [],
        "task_refs": [],
        "conclusion": "supported",
        "evidence_refs": [
            {
                "evidence_id": "ev_1",
                "kind": "energy_comparison",
                "sha256": _SHA,
                "relative_path": "RESULT/evidence.json",
            }
        ],
        "source": "manual",
    }
    payload.update(overrides)
    return payload


def _create_body(
    project_id: str,
    *,
    idempotency_key: str | None = None,
    **claim_overrides: Any,
) -> dict[str, Any]:
    return {
        "project_id": project_id,
        "claim": _claim_payload(**claim_overrides),
        "expected_revision": None,
        "idempotency_key": idempotency_key,
    }


# ── 1. the graph GET is side-effect free ────────────────────────────────


def test_graph_get_is_side_effect_free(client: Any) -> None:
    project_id = _default_project_id(client)
    _seed_sources(
        client,
        [
            _entry("job_a", project_id, checksum=_CHECKSUM_A, path="RESULT/a.xyz", formula="C2H6O"),
            _entry("job_b", project_id, checksum=_CHECKSUM_B, path="RESULT/b.xyz"),
        ],
    )

    response = _get(client, _GRAPH.format(project_id=project_id))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.graph.v1"
    assert body["project_id"] == project_id
    assert body["counts"]["structures"] == 2
    assert body["truncated"] is False
    assert all(node["claim_status"] is None for node in body["nodes"])


# ── 2. 404 parity (unknown vs. foreign project) ─────────────────────────


def test_graph_unknown_and_foreign_project_share_the_404(
    client: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from acp.api import v2_routes
    from acp_services.workspace.server_identity import ServerIdentity

    project_id = _default_project_id(client)
    client.app.state.server_identity = ServerIdentity.build(verified_project="other")
    monkeypatch.setattr(v2_routes, "_verified_project", lambda request: "other")

    foreign = _get(client, _GRAPH.format(project_id=project_id))
    unknown = _get(client, _GRAPH.format(project_id="ghost-project"))

    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json()["detail"] == f"Project not found: {project_id}"
    assert unknown.json()["detail"] == "Project not found: ghost-project"


# ── 3. create: revision 1 + idempotent replay + key reuse conflict ──────


def test_claim_create_and_idempotent_replay(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _create_body(project_id, idempotency_key="k-1")

    first = client.post(_CLAIMS, json=body)
    assert first.status_code == 201, first.text
    created = first.json()
    assert created["revision"] == 1
    assert created["project_id"] == project_id
    assert created["conclusion"] == "supported"

    replay = client.post(_CLAIMS, json=body)
    assert replay.status_code == 201, replay.text
    replayed = replay.json()
    assert replayed["claim_id"] == created["claim_id"]
    assert replayed["revision"] == 1

    conflicting = client.post(
        _CLAIMS,
        json=_create_body(project_id, idempotency_key="k-1", statement="a different statement"),
    )
    assert conflicting.status_code == 409, conflicting.text
    detail = conflicting.json()["detail"]
    assert detail["code"] == "idempotency_key_reuse"
    assert detail["retryable"] is False


# ── 4. patch CAS: 200 → revision 2, stale → exact 409 envelope ─────────


def test_claim_patch_cas_and_stale_revision(client: Any) -> None:
    project_id = _default_project_id(client)
    created = client.post(_CLAIMS, json=_create_body(project_id)).json()

    patched = client.patch(
        f"{_CLAIMS}/{created['claim_id']}",
        json={
            "project_id": project_id,
            "claim": _claim_payload(conclusion="refuted"),
            "expected_revision": 1,
        },
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["revision"] == 2
    assert patched.json()["conclusion"] == "refuted"

    stale = client.patch(
        f"{_CLAIMS}/{created['claim_id']}",
        json={
            "project_id": project_id,
            "claim": _claim_payload(conclusion="inconclusive"),
            "expected_revision": 1,
        },
    )
    assert stale.status_code == 409, stale.text
    detail = stale.json()["detail"]
    assert detail["code"] == "revision_conflict"
    assert detail["params"] == {"expected_revision": 1, "current_revision": 2}
    assert detail["retryable"] is False
    assert set(detail) == {"code", "message", "params", "retryable"}


# ── 5. cross-project patch is the same 404 ──────────────────────────────


def test_claim_patch_cross_project_is_404(client: Any) -> None:
    project_id = _default_project_id(client)
    created = client.post(_CLAIMS, json=_create_body(project_id)).json()

    other = client.post("/api/v1/projects", json={"name": "other-project"})
    assert other.status_code == 201, other.text
    other_id = other.json()["project_id"]
    assert other_id != project_id

    response = client.patch(
        f"{_CLAIMS}/{created['claim_id']}",
        json={
            "project_id": other_id,
            "claim": _claim_payload(),
            "expected_revision": 1,
        },
    )

    assert response.status_code == 404, response.text
    assert response.json()["detail"] == f"Claim not found: {created['claim_id']}"


# ── 6. a stored claim becomes its declared edge on the graph ────────────


def test_graph_shows_stored_claim_as_edge(client: Any) -> None:
    project_id = _default_project_id(client)
    _seed_sources(
        client,
        [
            _entry("job_a", project_id, checksum=_CHECKSUM_A, path="RESULT/a.xyz", formula="C2H6O"),
            _entry("job_b", project_id, checksum=_CHECKSUM_B, path="RESULT/b.xyz"),
        ],
    )

    created = client.post(
        _CLAIMS,
        json=_create_body(
            project_id,
            relation_kind="hypothesis",
            structure_refs=[_CHECKSUM_A, _CHECKSUM_B],
            conclusion="inconclusive",
        ),
    )
    assert created.status_code == 201, created.text

    response = _get(client, _GRAPH.format(project_id=project_id))
    assert response.status_code == 200, response.text
    body = response.json()

    node_ids = {node["node_id"] for node in body["nodes"]}
    assert {_CHECKSUM_A, _CHECKSUM_B} <= node_ids
    assert body["counts"]["edges"] == 1
    edge = body["edges"][0]
    assert edge["relation"] == "hypothesis"
    assert edge["from"] == _CHECKSUM_A
    assert edge["to"] == _CHECKSUM_B
    assert edge["edge_id"] == f"claim:{created.json()['claim_id']}"
    assert edge["evidence_ref"]["evidence_id"] == "ev_1"

    by_id = {node["node_id"]: node for node in body["nodes"]}
    assert by_id[_CHECKSUM_A]["claim_status"] == "inconclusive"
    assert by_id[_CHECKSUM_A]["revision"] == 1


# ── 7. over-limit answers truncated + an opaque cursor ──────────────────


def test_graph_over_limit_is_truncated_with_cursor(client: Any) -> None:
    project_id = _default_project_id(client)
    _seed_sources(
        client,
        [
            _entry("job_a", project_id, checksum=_CHECKSUM_A, path="RESULT/a.xyz"),
            _entry("job_b", project_id, checksum=_CHECKSUM_B, path="RESULT/b.xyz"),
        ],
    )

    response = _get(client, _GRAPH.format(project_id=project_id) + "?limit=1")

    assert response.status_code == 200, response.text
    body = response.json()
    assert len(body["nodes"]) == 1
    assert body["truncated"] is True
    assert isinstance(body["next_cursor"], str) and body["next_cursor"]

    second = _get(
        client,
        _GRAPH.format(project_id=project_id) + f"?limit=1&cursor={body['next_cursor']}",
    )
    assert second.status_code == 200, second.text
    second_body = second.json()
    assert len(second_body["nodes"]) == 1
    assert second_body["nodes"][0]["node_id"] != body["nodes"][0]["node_id"]


# ── 8. an undeclared field is the frozen input_invalid 422 ──────────────


def test_claim_unknown_field_is_422_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _create_body(project_id)
    body["bogus_field"] = "not-declared"

    response = client.post(_CLAIMS, json=body)

    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "unknown_field"
    assert detail["params"]["field"] == "bogus_field"
