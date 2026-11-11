"""Versioned reaction declarations persist through the existing CAS writer."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from acp.api import chemistry_reaction_routes as api
from acp.api.chemistry_browse import BROWSE_FILE, browse_index_from_inventory
from acp.api.chemistry_depictions import DEPICTION_FILE, prepare_depiction
from acp_services.data.artifacts import (
    ArtifactAuthorization,
    ArtifactPrepareExecutor,
    ArtifactSourceRead,
    ArtifactStore,
)
from acp_services.data.contracts import ResourceKind
from acp_services.data.operations import PrepareCompletion, PrepareOperationService, PrepareRequest
from acp_services.store.chemistry_claims import ChemistryClaimStore


@pytest.fixture()
def setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple:
    store = ChemistryClaimStore(tmp_path / "claims.db")
    monkeypatch.setattr(api, "_manager", lambda request: object())

    def scope(request: object, project: str) -> str:
        if project != "p":
            raise HTTPException(404, "Project not found")
        return project

    monkeypatch.setattr(api, "_project_or_404", scope)
    monkeypatch.setattr(api, "_claim_store", lambda manager: store)
    monkeypatch.setattr(
        api,
        "_resolve_network_identities",
        lambda *args, **kwargs: [{"identity_key": x} for x in ["a", "b", "c", "d"]],
    )
    monkeypatch.setattr(api, "_chemistry_source_store", lambda manager: object())
    monkeypatch.setattr(api, "_fetch_network_sources", lambda *args, **kwargs: ([], False))
    monkeypatch.setattr(api, "_resolve_network_edges", lambda *args: ([], False))
    manager = type(
        "Manager",
        (),
        {
            "store": SimpleNamespace(get_many=lambda ids: {}),
            "tasks": type(
                "Tasks",
                (),
                {
                    "list_by_project": lambda *args, **kwargs: [
                        {"task_id": "orphan", "status": "running"}
                    ]
                },
            )(),
        },
    )()
    monkeypatch.setattr(api, "_manager", lambda request: manager)
    app = FastAPI()
    app.include_router(api.router)
    body = {
        "project_id": "p",
        "label": "A+B to C+D",
        "source": "agent",
        "idempotency_key": "one",
        "reaction_ir": {
            "schema_version": 1,
            "participants": [
                {"species_ref": x, "role": role, "stoichiometry": amount}
                for x, role, amount in [
                    ("a", "reactant", 2),
                    ("b", "reactant", 1),
                    ("c", "product", 1),
                    ("d", "product", 2),
                ]
            ],
        },
    }
    return TestClient(app), store, body


def test_create_replay_cas_and_restart(setup: tuple) -> None:
    client, store, body = setup
    first = client.post("/chemistry/reactions", json=body)
    assert first.status_code == 201, first.text
    row = first.json()
    assert client.post("/chemistry/reactions", json=body).json() == row
    assert len(store.list_for_project(project_id="p")) == 1
    changed = {**body, "label": "new"}
    assert client.post("/chemistry/reactions", json=changed).status_code == 409
    path = "/chemistry/reactions/" + row["reaction_id"]
    assert client.patch(path, json={**changed, "expected_revision": 1}).json()["revision"] == 2
    assert client.patch(path, json={**changed, "expected_revision": 1}).status_code == 409
    reopened = ChemistryClaimStore(store.db_path)
    assert reopened.get(project_id="p", claim_id=row["reaction_id"])["revision"] == 2


def test_graph_preserves_four_participants_without_fabricating_species_or_attempt(
    setup: tuple,
) -> None:
    client, store, body = setup
    assert client.post("/chemistry/reactions", json=body).status_code == 201
    graph = client.get("/projects/p/chemistry/graph-v2").json()
    assert graph["schema"] == "acp3.chemistry.graph.v2"
    steps = [n for n in graph["nodes"] if n["layer"] == "reaction_step"]
    assert len(steps) == 1
    assert len(graph["edges"]) == 4
    assert [e["metadata"]["stoichiometry"] for e in graph["edges"]] == [2, 1, 1, 2]
    assert all(n["layer"] != "species" for n in graph["nodes"])
    task = next(n for n in graph["nodes"] if n["layer"] == "task_record")
    assert task["task_ref"] is None
    assert steps[0]["claim_status"] == "not_evaluated"
    assert steps[0]["metadata"]["source"] == "agent"


def test_cross_project_and_foreign_participant_are_rejected(setup: tuple) -> None:
    client, store, body = setup
    assert (
        client.post("/chemistry/reactions", json={**body, "project_id": "other"}).status_code == 404
    )
    body["reaction_ir"]["participants"][0]["species_ref"] = "foreign"
    assert client.post("/chemistry/reactions", json=body).status_code == 404
    assert store.list_for_project(project_id="p") == []


def test_structure_task_bindings_keep_one_geometry_and_exact_input_provenance(
    setup: tuple, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _, _ = setup
    manager = api._manager(None)
    checksum = "sha256:" + "a" * 64
    output_path = "RESULT/structures/final.xyz"
    tasks = [
        {"task_id": "opt", "job_id": "opt", "workflow": "optimize", "status": "completed"},
        {"task_id": "freq", "job_id": "freq", "workflow": "frequency", "status": "completed"},
        {"task_id": "sp", "job_id": "sp", "workflow": "singlepoint", "status": "completed"},
    ]
    monkeypatch.setattr(manager.tasks, "list_by_project", lambda *a, **kw: tasks)
    sources = [
        {
            "content_checksum": checksum,
            "job_id": "opt",
            "source_uid": "optimized",
            "relative_path": output_path,
            "source_kind": "final",
            "availability": "available",
        },
        {
            "content_checksum": checksum,
            "job_id": "opt",
            "source_uid": "optimized-alias",
            "relative_path": "RESULT/structures/alias.xyz",
            "source_kind": "final",
        },
        {
            "content_checksum": checksum,
            "job_id": "freq",
            "source_uid": "frequency-observation",
            "relative_path": "RESULT/structures/candidate.xyz",
            "source_kind": "saved_candidate",
        },
    ]
    monkeypatch.setattr(api, "_fetch_network_sources", lambda *a, **kw: (sources, False))
    valid = {"job_id": "opt", "path": output_path, "checksum": checksum}
    stale = {**valid, "checksum": "sha256:" + "b" * 64}
    jobs = {
        key: SimpleNamespace(project_id="p", attempt=attempt, spec=SimpleNamespace(input=spec))
        for key, attempt, spec in (
            ("freq", 3, {"source_ref": valid}),
            ("sp", 5, {"source_ref": stale}),
        )
    }
    manager.store.get_many = lambda ids: jobs
    response = client.get("/projects/p/chemistry/graph-v2")
    assert response.status_code == 200, response.text
    graph = response.json()
    (geometry,) = [node for node in graph["nodes"] if node["layer"] == "structure"]
    assert geometry["node_id"] == checksum
    bindings = {
        (row["task_id"], row["structure_role"]): row
        for row in geometry["metadata"]["task_bindings"]
    }
    assert set(bindings) == {("opt", "output"), ("freq", "input"), ("freq", "observed")}
    assert len(bindings[("opt", "output")]["sources"]) == 2
    assert bindings[("opt", "output")]["current_task_ref"] is None
    assert bindings[("freq", "input")]["binding_attempt"] == 3
    assert bindings[("freq", "input")]["sources"][0]["source_uid"] == "optimized"
    assert bindings[("freq", "observed")]["binding_attempt"] is None
    assert bindings[("freq", "observed")]["current_task_ref"]["attempt"] == 3


def test_graph_preserves_opposing_claims_and_excludes_stale_attempts(
    setup: tuple, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, store, _ = setup
    manager = api._manager(None)
    left, right = ("sha256:" + char * 64 for char in ("1", "2"))
    sources = [{"content_checksum": left, "role": "TS"}, {"content_checksum": right, "role": "INT"}]
    monkeypatch.setattr(api, "_fetch_network_sources", lambda *a, **kw: (sources, False))
    monkeypatch.setattr(
        manager.tasks,
        "list_by_project",
        lambda *a, **kw: [
            {"task_id": "job", "job_id": "job", "status": "completed", "attempt": 99},
            {"task_id": "orphan", "job_id": "missing", "status": "completed"},
        ],
    )
    manager.store.get_many = lambda ids: {"job": SimpleNamespace(project_id="p", attempt=2)}
    for claim_id, conclusion, job, attempt in (
        ("affirm", "supported", "job", 2),
        ("deny", "refuted", "job", 2),
        ("old", "supported", "job", 1),
        ("unknown", "inconclusive", "missing", 1),
    ):
        task_id = "job" if job == "job" else "orphan"
        store.create(
            project_id="p",
            claim_id=claim_id,
            claim={
                "statement": "Endpoint connectivity",
                "relation_kind": "verified_relation",
                "structure_refs": [left, right],
                "task_refs": [{"job_id": job, "attempt": attempt, "task_id": task_id}],
                "evidence_refs": [
                    {
                        "evidence_id": f"{claim_id}-irc",
                        "kind": "irc",
                        "sha256": "a" * 64,
                        "relative_path": "irc.json",
                    },
                    {
                        "evidence_id": f"{claim_id}-freq",
                        "kind": "frequency",
                        "sha256": "b" * 64,
                        "relative_path": "freq.json",
                    },
                ],
                "source": "imported",
                "conclusion": conclusion,
            },
            status=conclusion,
            relation_kind="verified_relation",
            source="imported",
        )
    response = client.get("/projects/p/chemistry/graph-v2")
    assert response.status_code == 200, response.text
    graph = response.json()
    nodes = {n["node_id"]: n for n in graph["nodes"]}
    assert nodes[left]["claim_status"] is None
    assert nodes[left]["metadata"]["claim_summary"] == {
        "state": "mixed",
        "conclusions": ["refuted", "supported"],
        "current_refs": ["affirm", "deny"],
        "historical_refs": ["old"],
        "unverified_refs": ["unknown"],
    }
    assert nodes["job"]["task_ref"] == {"job_id": "job", "task_id": "job", "attempt": 2}
    assert nodes["orphan"]["layer"] == "task_record" and nodes["orphan"]["claim_status"] is None
    assert {
        e["metadata"].get("claim_ref") for e in graph["edges"] if e["edge_id"].startswith("claim:")
    } == {"affirm", "deny"}
    claims = {claim["claim_id"]: claim for claim in graph["claim_records"]}
    assert claims["old"]["applicability"] == "historical"
    assert claims["unknown"]["applicability"] == "unverified"
    assert [e["kind"] for e in claims["deny"]["evidence_refs"]] == ["irc", "frequency"]


def test_reaction_declaration_projects_open_system_direction_and_multiple_ts(
    setup: tuple, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, store, body = setup
    first = client.post("/chemistry/reactions", json=body).json()
    ir = json.loads(
        (
            Path(__file__).parent
            / "fixtures/acp3/chemistry/positive/open-system-charge-balanced.reaction-ir.json"
        ).read_text()
    )
    monkeypatch.setattr(
        api,
        "_resolve_network_identities",
        lambda *a, **kw: [
            {"identity_key": row["species_ref"], "charge": row["charge"]}
            for row in ir["participants"]
        ],
    )
    sources = [
        {"content_checksum": "sha256:" + digit * 64, "role": role}
        for digit, role in (("1", "TS"), ("2", "TS"), ("3", "INT"))
    ]
    monkeypatch.setattr(api, "_fetch_network_sources", lambda *a, **kw: (sources, False))
    ts_refs = [row["content_checksum"] for row in sources[:2]]
    req = {
        **body,
        "idempotency_key": "competing",
        "reaction_ir": ir,
        "direction": "reverse",
        "conditions": {"unknown_reason": "not_specified"},
        "transition_state_refs": ts_refs,
        "competing_step_refs": [first["reaction_id"]],
    }
    response = client.post("/chemistry/reactions", json=req)
    assert response.status_code == 201, response.text
    record = response.json()
    step_id = record["reaction_id"]
    assert client.post("/chemistry/reactions", json=req).json() == record
    graph = client.get("/projects/p/chemistry/graph-v2").json()
    step = next(node for node in graph["nodes"] if node["node_id"] == step_id)
    assert step["claim_status"] == "not_evaluated"
    meta = step["metadata"]
    assert meta["external_participants"] == ir["external_participants"]
    assert meta["transition_state_refs"] == ts_refs
    assert meta["competing_step_refs"] == [first["reaction_id"]]
    assert meta["conditions"] == req["conditions"]
    assert {n["node_id"] for n in graph["nodes"] if n["layer"] == "transition_state"} == set(
        ts_refs
    )
    edges = {e["metadata"]["role"]: e for e in graph["edges"] if e["edge_id"].startswith(step_id)}
    assert edges["reactant"]["from"] == step_id and edges["product"]["to"] == step_id
    assert edges["product"]["metadata"]["direction"] == "reverse"
    assert (
        client.post("/chemistry/reactions", json={**req, "direction": "reversible"}).status_code
        == 409
    )
    assert client.post("/chemistry/reactions", json={**req, "conditions": {}}).status_code == 422
    assert (
        client.post(
            "/chemistry/reactions",
            json={**req, "transition_state_refs": [sources[-1]["content_checksum"]]},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/chemistry/reactions", json={**req, "competing_step_refs": ["foreign-step"]}
        ).status_code
        == 404
    )
    old_patch = {**body, "reaction_ir": ir, "label": "Legacy edit", "expected_revision": 1}
    edited = client.patch(f"/chemistry/reactions/{step_id}", json=old_patch)
    assert edited.status_code == 200, edited.text
    assert edited.json()["declaration"]["step"]["direction"] == "reverse"
    assert edited.json()["declaration"]["step"]["transition_state_refs"] == ts_refs
    assert (
        client.patch(
            f"/chemistry/reactions/{step_id}",
            json={**old_patch, "expected_revision": 2, "competing_step_refs": [step_id]},
        ).status_code
        == 422
    )
    assert len(store.list_for_project(project_id="p")) == 2
    conditions = json.loads(
        (Path(__file__).parent / "fixtures/acp3/chemistry/positive/research-ir.json").read_text()
    )["comparison_conditions"]
    updated = client.patch(
        f"/chemistry/reactions/{step_id}",
        json={
            **old_patch,
            "expected_revision": 2,
            "direction": "reversible",
            "conditions": conditions,
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["declaration"]["step"]["conditions"] == conditions
    graph = client.get("/projects/p/chemistry/graph-v2").json()
    edges = [e for e in graph["edges"] if e["edge_id"].startswith(step_id)]
    assert {e["metadata"]["direction"] for e in edges} == {"reversible"}


def test_snapshot_pages_continue_beyond_500_and_reject_changed_or_expired_cursors(
    setup: tuple, monkeypatch: pytest.MonkeyPatch
) -> None:
    from acp.api import chemistry_snapshot_pages as pages

    client, _, _ = setup
    manager = api._manager(None)
    tasks = [{"task_id": f"job-{i:03d}", "job_id": f"job-{i:03d}"} for i in range(501)]
    sources = [
        {"content_checksum": f"sha256:{i:064x}", "job_id": task["job_id"], "role": "INT"}
        for i, task in enumerate(tasks)
    ]

    def query_sources(*, project_id, limit, cursor):
        assert project_id == "p"
        offset = int(cursor or 0)
        end = offset + limit
        return {
            "items": sources[offset:end],
            "next_cursor": str(end) if end < len(sources) else None,
        }

    monkeypatch.setattr(
        api, "_chemistry_source_store", lambda manager: SimpleNamespace(query_sources=query_sources)
    )
    monkeypatch.setattr(manager.tasks, "list_by_project", lambda project, limit: tasks[:limit])
    monkeypatch.setattr(api, "_resolve_network_identities", lambda *a, **kw: [])
    monkeypatch.setattr(
        api,
        "_resolve_network_edges",
        lambda manager, batch: (
            [{"from_task": "job-000", "to_task": "job-500", "relation": "lineage"}]
            if any(row["job_id"] == "job-000" for row in batch)
            else [],
            False,
        ),
    )
    clock = [1000]
    monkeypatch.setattr(pages, "time", SimpleNamespace(time=lambda: clock[0]))
    url = "/projects/p/chemistry/graph-pages"
    response = client.get(url, params={"limit": 300})
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    first = response.json()
    assert first["project_node_count"] == 1002
    assert first["project_edge_count"] == 1
    assert {ref["kind"] for ref in first["references"]} == {"task_record"}
    ids = []
    edge_ids = []
    page = first
    while True:
        assert page["snapshot_id"] == first["snapshot_id"]
        ids.extend(node["node_id"] for node in page["graph"]["nodes"])
        edge_ids.extend(edge["edge_id"] for edge in page["graph"]["edges"])
        if not page["next_cursor"]:
            break
        response = client.get(url, params={"limit": 300, "cursor": page["next_cursor"]})
        assert response.status_code == 200, response.text
        page = response.json()
    assert len(ids) == len(set(ids)) == 1002
    assert len(edge_ids) == len(set(edge_ids)) == 1
    assert page["complete"] is True and page["loaded_node_count"] == 1002

    original = {"limit": 300, "cursor": first["next_cursor"]}
    assert client.get(url, params={**original, "limit": 301}).json()["detail"] == "snapshot_changed"
    assert (
        client.get(url, params={**original, "cursor": "invalid"}).json()["detail"]
        == "snapshot_cursor_reset_required"
    )
    tasks[-1]["status"] = "completed"
    assert client.get(url, params=original).json()["detail"] == "snapshot_changed"
    clock[0] = first["expires_at_unix_s"]
    assert client.get(url, params=original).json()["detail"] == "snapshot_expired"
    monkeypatch.setattr(api, "_SNAPSHOT_SCAN_LIMIT", 500)
    incomplete = client.get(url, params={"limit": 500}).json()
    assert incomplete["project_node_count"] is None
    assert set(incomplete["incomplete_reasons"]) == {
        "snapshot_source_budget_exceeded",
        "snapshot_task_budget_exceeded",
    }
    budgets = {
        diagnostic["scan_budget"]
        for diagnostic in incomplete["graph"]["diagnostics"]
        if diagnostic["code"] == "snapshot_source_budget_exceeded"
    }
    assert budgets == {500}, "a partial projection names the budget that caused it"


def test_snapshot_scan_budget_can_be_raised_to_finish_a_larger_project(
    setup: tuple, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _, _ = setup
    manager = api._manager(None)
    tasks = [{"task_id": f"job-{i:04d}", "job_id": f"job-{i:04d}"} for i in range(2501)]
    sources = [
        {"content_checksum": f"sha256:{i:064x}", "job_id": task["job_id"], "role": "INT"}
        for i, task in enumerate(tasks)
    ]

    def query_sources(*, project_id, limit, cursor):
        assert project_id == "p"
        offset = int(cursor or 0)
        end = offset + limit
        return {
            "items": sources[offset:end],
            "next_cursor": str(end) if end < len(sources) else None,
        }

    monkeypatch.setattr(
        api, "_chemistry_source_store", lambda manager: SimpleNamespace(query_sources=query_sources)
    )
    monkeypatch.setattr(manager.tasks, "list_by_project", lambda project, limit: tasks[:limit])
    monkeypatch.setattr(api, "_resolve_network_identities", lambda *a, **kw: [])
    monkeypatch.setattr(api, "_resolve_network_edges", lambda manager, batch: ([], False))
    url = "/projects/p/chemistry/graph-pages"

    default_page = client.get(url, params={"limit": 500}).json()
    assert default_page["complete"] is False
    assert default_page["project_node_count"] is None
    assert "snapshot_source_budget_exceeded" in default_page["incomplete_reasons"]

    page = client.get(url, params={"limit": 500, "scan_budget": 3000}).json()
    assert page["complete"] is False, "three pages still follow"
    assert "snapshot_source_budget_exceeded" not in page["incomplete_reasons"], (
        "a budget above the project size must not report truncation"
    )
    ids, seen = [], set()
    while True:
        ids.extend(node["node_id"] for node in page["graph"]["nodes"])
        seen.add(page["snapshot_id"])
        if not page["next_cursor"]:
            break
        page = client.get(
            url, params={"limit": 500, "scan_budget": 3000, "cursor": page["next_cursor"]}
        ).json()
    assert len(ids) == len(set(ids)) == 5002
    assert seen == {page["snapshot_id"]}, "one snapshot across the whole read"
    assert page["complete"] is True and page["loaded_node_count"] == 5002

    out_of_range = client.get(url, params={"scan_budget": 20001})
    assert out_of_range.status_code == 422, out_of_range.text


def test_snapshot_cursor_key_is_shared_by_every_process_of_a_run_root(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from acp.api import chemistry_snapshot_pages as pages

    monkeypatch.delenv("ACP_CURSOR_SECRET", raising=False)
    monkeypatch.setattr(pages, "_key_cache", {})
    fields = {
        "project": "p",
        "snapshot": "sha256:" + "a" * 64,
        "revision": pages._REVISION,
        "limit": 200,
        "page": 1,
        "expires": int(pages.time.time()) + 60,
    }
    cursor = pages._encode_cursor(fields, tmp_path)
    key_file = tmp_path / "acp_cursor.key"
    assert key_file.is_file(), "the key is persisted under the run root"
    first_key = pages._cursor_key(tmp_path)

    # A restarted (or sibling) Controller has no in-memory cache: same file, same key.
    monkeypatch.setattr(pages, "_key_cache", {})
    assert pages._cursor_key(tmp_path) == first_key
    assert pages.read_cursor(cursor, tmp_path)["page"] == 1

    # A different run root cannot verify the cursor.
    other = tmp_path / "other"
    other.mkdir()
    monkeypatch.setattr(pages, "_key_cache", {})
    with pytest.raises(pages.HTTPException):
        pages.read_cursor(cursor, other)

    # An explicit deployment secret wins over the file, and malformed values fail closed.
    monkeypatch.setenv("ACP_CURSOR_SECRET", "cd" * 32)
    monkeypatch.setattr(pages, "_key_cache", {})
    configured = pages._encode_cursor(fields, tmp_path)
    monkeypatch.setattr(pages, "_key_cache", {})
    assert pages.read_cursor(configured, tmp_path)["page"] == 1
    monkeypatch.setenv("ACP_CURSOR_SECRET", "not-hex")
    monkeypatch.setattr(pages, "_key_cache", {})
    with pytest.raises(RuntimeError):
        pages._cursor_key(tmp_path)


def test_irc_observation_retains_endpoint_without_inventing_species(
    setup: tuple, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _, body = setup
    manager = api._manager(None)
    manager.run_root = tmp_path / "runs"
    job = SimpleNamespace(project_id="p", attempt=2, spec=SimpleNamespace(workflow="irc"))
    manager.get = lambda key: job if key == "irc-job" else None
    manager.store.get_many = lambda ids: {"irc-job": job} if "irc-job" in ids else {}
    monkeypatch.setattr(
        api, "_require_job_scope_access", lambda request, key, **kw: manager.get(key)
    )
    monkeypatch.setattr(api, "_require_entry_access", lambda *a, **kw: None)
    monkeypatch.setattr(
        api,
        "_require_project_artifact_read",
        lambda *a, **kw: ArtifactAuthorization(project_id="p"),
    )
    ts_ref = "sha256:" + "c" * 64
    monkeypatch.setattr(
        api,
        "_fetch_network_sources",
        lambda *a, **kw: ([{"content_checksum": ts_ref, "role": "TS"}], False),
    )
    body["transition_state_refs"] = [ts_ref]
    reaction = client.post("/chemistry/reactions", json=body)
    assert reaction.status_code == 201, reaction.text
    step_id = reaction.json()["reaction_id"]
    url = f"/chemistry/reactions/{step_id}/irc-observations"
    xyz = b"1\nUnexpected final structure\nHe 0 0 0\n"
    with PrepareOperationService(tmp_path / "irc.db") as operations:
        manager._prepare_operations = operations
        operations.enqueue(
            PrepareRequest(
                "irc-job",
                2,
                "irc_forward_endpoint",
                ResourceKind.CACHE,
                project_id="p",
                resource_generation=1,
                payload={"purpose": "artifact", "relative_path": "RESULT/irc/irc_forward.xyz"},
            )
        )
        lease = operations.lease_next()
        assert lease is not None
        prepared = ArtifactPrepareExecutor(
            source=SimpleNamespace(read=lambda **kw: ArtifactSourceRead(True, xyz)),
            store=ArtifactStore(manager.run_root / "artifact-store"),
        ).execute(lease)
        assert prepared.prepared, prepared.detail
        operations.complete(
            lease, PrepareCompletion(size_bytes=prepared.size_bytes, sha256=prepared.sha256)
        )
        payload = {
            "project_id": "p",
            "reaction_revision": 1,
            "transition_state_ref": ts_ref,
            "job_id": "irc-job",
            "attempt": 2,
            "forward": {"generation": 1, "digest": hashlib.sha256(xyz).hexdigest()},
        }
        assert client.post(url, json={**payload, "attempt": 1}).status_code == 409
        assert (
            client.post(
                url, json={**payload, "forward": {"generation": 1, "digest": "a" * 64}}
            ).status_code
            == 409
        )
        assert client.post(url, json={**payload, "reaction_revision": 2}).status_code == 409
        assert (
            client.post(url, json={**payload, "transition_state_ref": "wrong-ts"}).status_code
            == 422
        )
        response = client.post(url, json=payload)
        assert response.status_code == 201, response.text
        saved = response.json()
        assert client.post(url, json=payload).json() == saved
        assert saved["endpoints"]["forward"]["state"] == "observed"
        assert saved["endpoints"]["forward"]["species_ref"] == {"unknown_reason": "not_specified"}
        assert saved["endpoints"]["reverse"]["state"] == "unknown"
        graph = client.get("/projects/p/chemistry/graph-v2").json()
        step = next(n for n in graph["nodes"] if n["node_id"] == step_id)
        assert step["claim_status"] == "not_evaluated"
        assert step["metadata"]["irc_observations"] == [{**saved, "applicability": "current"}]
        job.attempt = 3
        graph = client.get("/projects/p/chemistry/graph-v2").json()
        step = next(n for n in graph["nodes"] if n["node_id"] == step_id)
        assert step["metadata"]["irc_observations"] == [{**saved, "applicability": "historical"}]
        job.attempt = 2
        edited = client.patch(
            f"/chemistry/reactions/{step_id}",
            json={**body, "expected_revision": 1, "label": "edit"},
        )
        assert edited.status_code == 200, edited.text
        graph = client.get("/projects/p/chemistry/graph-v2").json()
        step = next(n for n in graph["nodes"] if n["node_id"] == step_id)
        assert step["metadata"]["irc_observations"] == [{**saved, "applicability": "historical"}]


def test_graph_reads_prepared_browse_with_live_task_binding(
    setup: tuple,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = setup
    manager = api._manager(None)
    manager.run_root = tmp_path
    root = tmp_path / "p"
    root.mkdir()
    task = {"task_id": "orphan", "project_id": "p", "status": "running", "updated_at": "r1"}
    monkeypatch.setattr(manager.tasks, "list_by_project", lambda *a, **kw: [task])

    def authorized(request: object, project: str, *, resource_path: str) -> str:
        assert project == "p" and resource_path == BROWSE_FILE
        return str(root)

    monkeypatch.setattr(api, "_authorized_project_file_root", authorized)
    index = browse_index_from_inventory(
        {
            "tasks": [
                {
                    **task,
                    "directory": "p/history",
                    "disposition": "local_material",
                    "status_conflicts": ["orphan_running_task_vs_failed_checkpoint_item"],
                    "materials": {
                        "checkpoint": {
                            "source": {
                                "path": "p/history/checkpoint.json",
                                "availability": "present",
                                "sha256": "a" * 64,
                            },
                            "items": [{"status": "failed"}],
                        }
                    },
                },
                {"task_id": "foreign", "project_id": "other"},
            ],
        },
        "p",
    )
    file = root / BROWSE_FILE
    file.write_text(index.model_dump_json(by_alias=True), encoding="utf-8")
    before = file.read_bytes()
    url = "/projects/p/chemistry/graph-v2"
    plain = client.get(url).json()
    assert "research_materials" not in plain["nodes"][0]["metadata"]
    enriched = client.get(url, params={"include_browse": "true"})
    assert enriched.status_code == 200
    wire = enriched.json()
    node = wire["nodes"][0]
    assert node["layer"] == "task_record" and node["task_ref"] is None
    material = node["metadata"]["research_materials"]
    assert material["checkpoint_failed_items"] == 1
    assert material["materials"][0]["path"] == "history/checkpoint.json"
    assert material["calculation_reuse"] == "requires_existing_admission"
    assert wire["snapshot_id"] != plain["snapshot_id"]
    assert file.read_bytes() == before
    task["updated_at"] = "r2"
    stale = client.get(url, params={"include_browse": "true"}).json()
    assert stale["diagnostics"] == [{"code": "research_materials_binding_mismatch", "count": 1}]
    assert "research_materials" not in stale["nodes"][0]["metadata"]
    foreign = index.model_dump(by_alias=True)
    foreign["project_id"] = "other"
    file.write_text(json.dumps(foreign), encoding="utf-8")
    wrong_project = client.get(url, params={"include_browse": "true"}).json()
    assert wrong_project["diagnostics"] == [{"code": "research_materials_index_unavailable"}]


def test_collection_frame_rechecks_current_reference_and_file(
    setup: tuple, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _, _ = setup
    manager = api._manager(None)
    manager.run_root = tmp_path
    task = {"task_id": "history", "project_id": "p", "updated_at": "r1"}
    manager.tasks = SimpleNamespace(get=lambda key: task if key == "history" else None)
    root = tmp_path / "p"
    root.mkdir()
    source = root / "collection.xyz"
    expected = "1\r\nsecond\r\nC 0 1 0\r\n"
    content = ("1\r\nfirst\r\nC 0 0 0\r\n\r\n" + expected).encode()
    source.write_bytes(content)
    digest = hashlib.sha256(content).hexdigest()
    index = {
        "schema": "acp3.chemistry.browse-index.v1",
        "project_id": "p",
        "tasks": [
            {
                "task_id": "history",
                "task_binding": api.task_binding(task),
                "disposition": "local_material",
                "materials": [
                    {
                        "role": "collection_member",
                        "path": source.name,
                        "availability": "present",
                        "sha256": digest,
                        "frame_index": 1,
                        "line_start": 5,
                        "label": "all_conformers",
                    }
                ],
            }
        ],
    }
    index_path = root / BROWSE_FILE
    index_path.write_text(json.dumps(index), encoding="utf-8")
    authorized_paths = {BROWSE_FILE, source.name}

    def authorize(request: object, project: str, *, resource_path: str) -> str:
        assert project == "p"
        if resource_path not in authorized_paths:
            raise HTTPException(403, "file read denied")
        return str(root)

    monkeypatch.setattr(api, "_authorized_project_file_root", authorize)
    url = "/projects/p/chemistry/collection-frame"
    params = {"task_id": "history", "path": source.name, "sha256": digest, "frame_index": 1}
    response = client.get(url, params=params)
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "schema": "acp3.chemistry.collection-frame.v1",
        "project_id": "p",
        "task_id": "history",
        "material": index["tasks"][0]["materials"][0],
        "xyz": expected,
    }
    assert source.read_bytes() == content
    assert json.loads(index_path.read_bytes()) == index
    assert client.get(url, params={**params, "path": "../foreign.xyz"}).status_code == 404
    assert client.get(url.replace("/p/", "/other/"), params=params).status_code == 404
    authorized_paths.remove(source.name)
    assert client.get(url, params=params).status_code == 403
    authorized_paths.add(source.name)
    source.write_bytes(content + b" " * api.project_files.MAX_MAX_BYTES)
    assert client.get(url, params=params).status_code == 413
    source.write_bytes(content.replace(b"C 0 1 0", b"C 0 2 0"))
    assert client.get(url, params=params).json()["detail"] == "collection_source_changed"
    source.write_bytes(content)
    material = index["tasks"][0]["materials"][0]
    material["line_start"] = 1
    index_path.write_text(json.dumps(index), encoding="utf-8")
    assert client.get(url, params=params).json()["detail"] == "collection_frame_locator_invalid"
    task["updated_at"] = "r2"
    assert client.get(url, params=params).json()["detail"] == "collection_task_binding_changed"


def test_shared_frontend_fixture_matches_chemical_ir() -> None:
    from cccp.chemistry.ir.codec import reaction_ir_from_dict
    from cccp.chemistry.semantic.network import reaction_step

    fixture = json.loads(
        (Path(__file__).parent / "fixtures/acp3/network/unified-network.json").read_text()
    )
    step = reaction_step(reaction_ir_from_dict(fixture["reaction_ir"]))
    junction = next(n for n in fixture["graph"]["nodes"] if n["layer"] == "reaction_step")
    assert junction["metadata"]["participants"] == step["participants"]
    assert len(fixture["graph"]["edges"]) == len(step["participants"])


def test_graph_uses_prepared_depiction_and_rejects_stale_structure(
    setup: tuple,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = setup
    manager = api._manager(None)
    manager.run_root = tmp_path
    root = tmp_path / "p"
    root.mkdir()
    monkeypatch.setattr(api, "_authorized_project_file_root", lambda *a, **kw: str(root))
    digest = "sha256:" + "a" * 64
    source = {
        "project_id": "p",
        "source_uid": "ss_a",
        "molecule_identity_key": "mol_a",
        "job_id": "job-a",
        "content_checksum": digest,
        "availability": "available",
    }
    identity = {
        "identity_key": "mol_a",
        "project_id": "p",
        "scheme": "mol_identity_v1",
        "canonical_smiles": "CCO",
        "charge": 0,
        "multiplicity": 1,
    }
    monkeypatch.setattr(api, "_fetch_network_sources", lambda *a, **kw: ([source], False))
    monkeypatch.setattr(api, "_resolve_network_identities", lambda *a, **kw: [identity])
    prepared = prepare_depiction(identity, source, verified_checksum=digest)
    assert prepared.state == "ready"
    (root / DEPICTION_FILE).write_text(
        json.dumps(
            {
                "schema": "acp3.chemistry.depictions.v1",
                "project_id": "p",
                "depictions": [prepared.model_dump()],
            }
        ),
        encoding="utf-8",
    )

    def unexpected_render(*args: object, **kwargs: object) -> None:
        raise AssertionError("GET attempted to draw")

    monkeypatch.setattr(
        "cccp.chemistry.foundation.rdkit_provider.RDKitFoundation.depict_smiles",
        unexpected_render,
    )
    url = "/projects/p/chemistry/graph-v2?include_depictions=true"
    response = client.get(url)
    assert response.status_code == 200
    species = next(node for node in response.json()["nodes"] if node["layer"] == "species")
    assert species["metadata"]["depiction"]["svg"] == prepared.svg
    assert species["metadata"]["depiction"]["source_uid"] == "ss_a"
    source["content_checksum"] = "sha256:" + "b" * 64
    stale = client.get(url).json()
    assert stale["diagnostics"] == [{"code": "depiction_binding_mismatch", "count": 1}]
    assert all("depiction" not in node["metadata"] for node in stale["nodes"])

    def denied(*args: object, **kwargs: object) -> str:
        raise HTTPException(403, "project file read is not allowed")

    monkeypatch.setattr(api, "_authorized_project_file_root", denied)
    restricted = client.get(url)
    assert restricted.status_code == 200
    assert restricted.json()["diagnostics"] == [{"code": "depiction_index_unavailable"}]
    assert all("depiction" not in node["metadata"] for node in restricted.json()["nodes"])


def test_invalid_participant_shape_is_422_and_does_not_write(setup: tuple) -> None:
    client, store, body = setup
    body["reaction_ir"]["participants"] = None
    assert client.post("/chemistry/reactions", json=body).status_code == 422
    assert store.list_for_project(project_id="p") == []


def test_unreadable_claim_is_not_an_empty_success(setup: tuple) -> None:
    client, store, body = setup
    store.create(
        project_id="p",
        claim_id="bad",
        claim={},
        status="not_evaluated",
        relation_kind="hypothesis",
        source="manual",
    )
    response = client.get("/projects/p/chemistry/graph-v2")
    assert response.status_code == 503


def test_versioned_schema_documents_match_models() -> None:
    root = Path(__file__).parent.parent / "docs/reference/next-change/acp3-contracts/network"
    for name, model in [
        ("reaction-declaration.schema.json", api.Declaration),
        ("unified-graph.schema.json", api.UnifiedGraph),
    ]:
        assert json.loads((root / name).read_text(encoding="utf-8")) == model.model_json_schema()
