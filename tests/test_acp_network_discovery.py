"""Network discovery reflects mounted operations without touching project data."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from acp.api.chemistry_discovery import router


def test_discovery_is_mounted_schema_projection() -> None:
    app = FastAPI()
    app.include_router(router, prefix="/api/v2")

    @app.post("/api/v2/chemistry/reactions")
    def write() -> None:
        raise AssertionError("Discovery must not invoke the advertised operation")

    @app.get("/api/v2/projects/{project_id}/chemistry/graph-v2")
    def graph(project_id: str) -> None:
        raise AssertionError("Discovery must not read project data")

    @app.get("/api/v2/projects/{project_id}/chemistry/collection-frame")
    def frame(project_id: str) -> None:
        raise AssertionError("Discovery must not read collection frames")

    with TestClient(app) as client:
        response = client.get("/api/v2/chemistry/network-capabilities")
    assert response.status_code == 200
    body = response.json()
    assert body["schema"] == "acp3.chemistry.network-capabilities.v1"
    assert body["health"]["read_only"] is True
    assert body["backend_version"]
    assert body["scope"] == "mounted_http_operations_only"
    assert body["capabilities"]["graph_v2"]["available"] is True
    assert body["capabilities"]["reaction_declaration"]["available"] is True
    assert body["capabilities"]["similarity_preview"]["available"] is False
    assert body["capabilities"]["legacy_graph"]["available"] is False
    assert body["capabilities"]["collection_frame"]["available"] is True
    assert body["capabilities"]["prepare_collection_frame"]["available"] is False
    assert body["capabilities"]["conformer_analysis_read"]["available"] is False


def test_discovery_does_not_infer_post_from_get() -> None:
    app = FastAPI()
    app.include_router(router)

    @app.get("/chemistry/reactions")
    def read() -> None:
        raise AssertionError("Not executed")

    with TestClient(app) as client:
        body = client.get("/chemistry/network-capabilities").json()
    assert body["capabilities"]["reaction_declaration"]["available"] is False
