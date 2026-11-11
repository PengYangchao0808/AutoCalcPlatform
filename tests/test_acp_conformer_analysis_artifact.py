"""Conformer reports recover from the same Data store after reopening it."""

from __future__ import annotations

from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from acp.api import v2_science
from acp.services_conformer_analysis import (
    prepare_collection_frame,
    publish_conformer_analysis,
    read_conformer_analysis,
)
from acp_services.data.artifacts import (
    ArtifactAuthorization,
    ArtifactAuthorizationError,
    ArtifactDigestMismatchError,
    ArtifactNotPreparedError,
    ArtifactPrepareExecutor,
    ArtifactRef,
    ArtifactSourceRead,
    ArtifactStore,
)
from acp_services.data.contracts import ResourceKind
from acp_services.data.operations import PrepareCompletion, PrepareOperationService, PrepareRequest
from cccp.chemistry.network import StructureMembership
from cccp.chemistry.semantic.conformer_cohort import ResolvedGeometry

READ = ArtifactAuthorization(project_id="p")
WRITE = replace(READ, action="write")
ATOMS = {"carbon": "C", "nitrogen": "N"}


def test_prepare_collection_frame_http_uses_ready_operation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = b"2\nfirst\nC 0 0 0\nH 1 0 0\n"
    second = b"2\nsecond\nC 0 0 0\nH 2 0 0\n"
    collection = first + second
    store = ArtifactStore(tmp_path / "a")
    app = FastAPI()
    app.include_router(v2_science.router, prefix="/api/v2")
    monkeypatch.setattr(v2_science, "_require_job_scope_access", lambda *a, **kw: object())
    monkeypatch.setattr(v2_science, "_artifact_authorization_projection", lambda *a, **kw: WRITE)
    monkeypatch.setattr(v2_science, "_artifact_store", lambda request: store)
    denied: set[str] = set()

    def scope(request, record, project):
        if project != "p":
            raise HTTPException(404)

    def require_entry(request, entry, *, action, **kwargs):
        if action in denied:
            raise HTTPException(403)

    monkeypatch.setattr(v2_science, "_resolve_read_project", scope)
    monkeypatch.setattr(v2_science, "_require_entry_access", require_entry)
    url = "/api/v2/projects/p/chemistry/prepare-collection-frame"
    payload = {
        "job_id": "job",
        "attempt": 2,
        "artifact_id": "all_conformers",
        "generation": 1,
        "digest": "sha256:" + sha256(collection).hexdigest(),
        "frame_index": 1,
        "line_start": 5,
    }
    with PrepareOperationService(tmp_path / "prepare.db") as ops, TestClient(app) as client:
        monkeypatch.setattr(v2_science, "_prepare_operations", lambda request: ops)
        assert client.post(url, json=payload).status_code == 409
        op = ops.enqueue(
            PrepareRequest(
                "job",
                2,
                "all_conformers",
                ResourceKind.CACHE,
                project_id="p",
                resource_generation=1,
                payload={"purpose": "artifact", "relative_path": "RESULT/all_conformers.xyz"},
            )
        )
        lease = ops.lease_next()
        assert lease is not None and lease.operation_id == op.operation_id
        executor = ArtifactPrepareExecutor(
            store=store,
            source=SimpleNamespace(read=lambda **kwargs: ArtifactSourceRead(True, collection)),
        )
        prepared = executor.execute(lease)
        assert prepared.prepared, prepared.detail
        ops.complete(
            lease, PrepareCompletion(size_bytes=prepared.size_bytes, sha256=prepared.sha256)
        )
        response = client.post(url, json=payload)
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["xyz"] == second.decode()
        assert result["artifact_ref"]["attempt"] == 2
        assert result["artifact_ref"]["source_refs"][0]["digest"] == payload["digest"]
        assert client.post(url, json=payload).json() == result
        assert client.post(url, json={**payload, "digest": "0" * 64}).status_code == 409
        assert client.post(url, json={**payload, "generation": 2}).status_code == 409
        assert client.post(url, json={**payload, "line_start": 1}).status_code == 422
        assert client.post(url.replace("/p/", "/outside/"), json=payload).status_code == 404
        for action in ("read", "write"):
            denied.add(action)
            assert client.post(url, json=payload).status_code == 403
            denied.clear()
        assert len(ops.list()) == 1
        monkeypatch.setattr(
            v2_science,
            "_artifact_authorization_projection",
            lambda *a, **kw: replace(WRITE, project_id="foreign"),
        )
        assert client.post(url, json=payload).status_code == 403


def source(
    store: ArtifactStore, key: str, length: float, *, authorization: ArtifactAuthorization = READ
) -> tuple[ResolvedGeometry, ArtifactRef]:
    xyz = f"2\nstructure {key}\nC 0 0 0\nN {length} 0 0\n"
    ref = store.publish(
        ArtifactRef(f"job-{key}", 2, "frame", 1, authorization=authorization), xyz.encode()
    )
    geometry = ResolvedGeometry(
        membership=StructureMembership(
            f"membership-{key}", "species", key, f"conformer-{key}", "strict_species", ("ev-1",)
        ),
        source_ref=f"frame-{key}",
        frame_sha256=sha256(xyz.encode()).hexdigest(),
        xyz=xyz,
        role="stable",
        charge=0,
        multiplicity=1,
        stereo_consistent=True,
        atom_mapping=tuple(ATOMS.items()),
    )
    return geometry, ref


def publish(
    store: ArtifactStore,
    owner: ArtifactRef,
    members: list[tuple[ResolvedGeometry, ArtifactRef]],
    threshold: float = 0.5,
) -> ArtifactRef:
    return publish_conformer_analysis(
        store,
        owner=owner,
        members=members,
        authorization=WRITE,
        species_ref="species",
        charge=0,
        multiplicity=1,
        species_atom_symbols=ATOMS,
        threshold=threshold,
    )


def test_publish_retry_and_recover_exact_report_version(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    a, b = source(store, "a", 1), source(store, "b", 2)
    original = publish(store, a[1], [a, b])
    assert publish(store, a[1], [b, a]) == original
    updated = publish(store, a[1], [a, b], threshold=0.1)
    assert updated.resource_id != original.resource_id
    assert (original.job_id, original.attempt) == (a[1].job_id, a[1].attempt)
    reopened = ArtifactStore(tmp_path)
    checked = []
    payload = read_conformer_analysis(
        reopened, original, authorization=READ, require_source_read=checked.append
    )
    assert checked == payload["sources"]
    assert payload["report"]["analysis"]["distance_matrix"] == [[0.0, 0.5], [0.5, 0.0]]
    assert payload["sources"][1]["digest"] == b[1].digest
    changed = read_conformer_analysis(
        reopened, updated, authorization=READ, require_source_read=checked.append
    )
    assert changed["report"]["analysis"]["config"]["threshold"] == 0.1

    def revoke(source: dict) -> None:
        if source["job_id"] == b[1].job_id:
            raise ArtifactAuthorizationError("source access revoked")

    with pytest.raises(ArtifactAuthorizationError, match="source access revoked"):
        read_conformer_analysis(reopened, original, authorization=READ, require_source_read=revoke)
    with pytest.raises(ArtifactAuthorizationError):
        read_conformer_analysis(
            reopened,
            original,
            authorization=replace(READ, project_id="other"),
            require_source_read=checked.append,
        )
    with pytest.raises(ArtifactNotPreparedError):
        read_conformer_analysis(
            reopened,
            replace(original, attempt=1),
            authorization=READ,
            require_source_read=checked.append,
        )


def test_rejects_foreign_inputs_and_detects_corruption(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    a = source(store, "a", 1)
    foreign = source(store, "b", 2, authorization=replace(READ, project_id="other"))
    with pytest.raises(ArtifactAuthorizationError):
        publish(store, a[1], [a, foreign])
    with pytest.raises(ArtifactDigestMismatchError):
        publish(store, a[1], [(replace(a[0], xyz=a[0].xyz.replace("1 0 0", "2 0 0")), a[1])])
    assert not list(tmp_path.glob("**/conf_analysis_*"))
    result = publish(store, a[1], [a])
    body = next(tmp_path.glob(f"**/{result.resource_id}/1/*.body"))
    body.write_bytes(b"corrupt")
    with pytest.raises(ArtifactDigestMismatchError):
        read_conformer_analysis(
            store, result, authorization=READ, require_source_read=lambda _: None
        )


def test_report_http_restores_exact_version_and_reauthorizes_lineage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = ArtifactStore(tmp_path / "a")
    row, _ = source(store, "a", 1)
    collection = store.publish(
        ArtifactRef("job-collection", 3, "collection", 2, authorization=READ), row.xyz.encode()
    )
    _, frame = prepare_collection_frame(
        store, collection=collection, frame_index=0, line_start=1, authorization=WRITE
    )
    other = source(store, "b", 2)
    report = publish(store, frame, [(row, frame), other])
    latest = publish(store, frame, [(row, frame), other], threshold=0.1)
    app = FastAPI()
    app.include_router(v2_science.router, prefix="/api/v2")
    monkeypatch.setattr(v2_science, "_artifact_store", lambda request: ArtifactStore(store.root))
    monkeypatch.setattr(v2_science, "_require_job_scope_access", lambda *a, **kw: object())
    monkeypatch.setattr(v2_science, "_artifact_authorization_projection", lambda *a, **kw: READ)

    def scope(request, record, project):
        if project != "p":
            raise HTTPException(404)

    checked = []
    denied = set()

    def require_entry(request, entry, *, resource_id, **kwargs):
        checked.append(resource_id)
        if resource_id in denied:
            raise HTTPException(403)

    monkeypatch.setattr(v2_science, "_resolve_read_project", scope)
    monkeypatch.setattr(v2_science, "_require_entry_access", require_entry)
    base = f"/api/v2/projects/p/chemistry/conformer-analysis/{report.job_id}/{report.attempt}"
    url = f"{base}/{report.resource_id}"
    params = {"generation": report.generation, "digest": report.digest}
    files_before = {path: path.read_bytes() for path in store.root.rglob("*") if path.is_file()}
    with TestClient(app) as client:
        response = client.get(url, params=params)
        assert response.status_code == 200, response.text
        assert response.headers["Cache-Control"] == "no-store"
        payload = response.json()
        assert payload["schema"] == "acp3.chemistry.conformer-analysis-read.v1"
        assert payload["artifact_ref"] == report.to_dict()
        assert payload["report"]["analysis"]["config"]["threshold"] == 0.5
        assert checked == [report.resource_id, frame.resource_id, collection.resource_id, "frame"]
        assert client.get(url, params={**params, "generation": 2}).status_code == 409
        assert client.get(url, params={**params, "digest": latest.digest}).status_code == 409
        assert client.get(url.replace("/p/", "/foreign/"), params=params).status_code == 404
        for resource in (report.resource_id, frame.resource_id, collection.resource_id, "frame"):
            denied.add(resource)
            assert client.get(url, params=params).status_code == 403
            denied.clear()
        catalog = client.get(base)
        assert catalog.status_code == 200, catalog.text
        assert catalog.headers["Cache-Control"] == "no-store"
        assert catalog.json()["schema"] == "acp3.chemistry.conformer-analysis-list.v1"
        assert {item["digest"] for item in catalog.json()["items"]} == {
            report.digest,
            latest.digest,
        }
        assert client.get(base.replace("/p/", "/foreign/")).status_code == 404
        denied.add(report.resource_id)
        assert [item["digest"] for item in client.get(base).json()["items"]] == [latest.digest]
        denied.clear()
        denied.add(collection.resource_id)
        assert client.get(base).json()["items"] == []
        denied.clear()
        metadata = next(store.root.glob(f"**/{report.resource_id}/1/*.meta.json"))
        wrong_metadata = next(store.root.glob(f"**/{latest.resource_id}/1/*.meta.json"))
        metadata.write_bytes(wrong_metadata.read_bytes())
        try:
            assert client.get(url, params=params).status_code == 409
        finally:
            metadata.write_bytes(files_before[metadata])
        body = next(metadata.parent.glob("*.body"))
        body.write_bytes(files_before[body] + b"x")
        try:
            assert client.get(url, params=params).status_code == 409
            assert [item["digest"] for item in client.get(base).json()["items"]] == [latest.digest]
        finally:
            body.write_bytes(files_before[body])
        attempt_dir = store.root / report.job_id / str(report.attempt)
        for index in range(256):
            (attempt_dir / f"unrelated-{index}").mkdir()
        assert client.get(base).status_code == 413
    assert files_before == {
        path: path.read_bytes() for path in store.root.rglob("*") if path.is_file()
    }


def test_collection_frame_preparation_feeds_analysis_with_original_attempt(tmp_path: Path) -> None:
    store = ArtifactStore(tmp_path)
    a, b = source(store, "a", 1), source(store, "b", 2)
    frames = [row.xyz.replace("\n", "\r\n") for row, _ in (a, b)]
    original = "\r\n".join(frames).encode()
    collection = store.publish(
        ArtifactRef("job-collection", 3, "collection", 2, authorization=READ), original
    )
    members = []
    for index, ((row, _), start, expected) in enumerate(zip((a, b), (1, 6), frames)):
        request = dict(
            collection=collection, frame_index=index, line_start=start, authorization=WRITE
        )
        xyz, ref = prepare_collection_frame(store, **request)
        assert xyz == expected
        assert prepare_collection_frame(store, **request) == (xyz, ref)
        assert ref.source_refs[0]["digest"] == collection.digest
        assert ref.source_refs[0]["generation"] == 2
        assert ref.source_refs[0]["frame_index"] == index
        assert (ref.job_id, ref.attempt) == (collection.job_id, collection.attempt)
        members.append(
            (replace(row, xyz=xyz, frame_sha256=ref.digest.removeprefix("sha256:")), ref)
        )
    result = publish(store, members[0][1], members)
    checked = []
    restored = read_conformer_analysis(
        store, result, authorization=READ, require_source_read=checked.append
    )
    assert restored["report"]["analysis"]["object_ids"] == ["a", "b"]
    assert [ref["digest"] for ref in checked] == [
        members[0][1].digest,
        collection.digest,
        members[1][1].digest,
        collection.digest,
    ]
    assert store.read(collection) == original

    with pytest.raises(ValueError, match="locator"):
        prepare_collection_frame(
            store, collection=collection, frame_index=1, line_start=1, authorization=WRITE
        )
    with pytest.raises(ArtifactNotPreparedError):
        prepare_collection_frame(
            store,
            collection=replace(collection, attempt=2),
            frame_index=0,
            line_start=1,
            authorization=WRITE,
        )
    with pytest.raises(ArtifactAuthorizationError):
        prepare_collection_frame(
            store,
            collection=collection,
            frame_index=0,
            line_start=1,
            authorization=replace(WRITE, project_id="other"),
        )
