"""Read-only network entry discovery from the application's mounted HTTP schema."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from acp import __version__
from acp.api.routes import get_health

__all__ = ["NETWORK_OPERATIONS", "router"]

router = APIRouter()

#: The one source of the network operation table: the discovery route projects
#: it against the mounted OpenAPI schema, and the CN-02 review packet lists it.
NETWORK_OPERATIONS: dict[str, tuple[str, str]] = {
    "graph_v2": ("GET", "/projects/{project_id}/chemistry/graph-v2"),
    "graph_pages": ("GET", "/projects/{project_id}/chemistry/graph-pages"),
    "graph_v1": ("GET", "/projects/{project_id}/chemistry/graph"),
    "legacy_graph": ("GET", "/projects/{project_id}/chemistry-network"),
    "reaction_declaration": ("POST", "/chemistry/reactions"),
    "irc_observation": ("POST", "/chemistry/reactions/{reaction_id}/irc-observations"),
    "similarity_preview": ("POST", "/projects/{project_id}/chemistry/space-preview"),
    "space_analysis_publish": ("POST", "/projects/{project_id}/chemistry/space-analyses"),
    "space_analysis_read": ("GET", "/projects/{project_id}/chemistry/space-analyses"),
    "collection_frame": ("GET", "/projects/{project_id}/chemistry/collection-frame"),
    "prepare_collection_frame": (
        "POST",
        "/projects/{project_id}/chemistry/prepare-collection-frame",
    ),
    "conformer_analysis_read": (
        "GET",
        "/projects/{project_id}/chemistry/conformer-analysis/{job_id}/{attempt}/{artifact_id}",
    ),
    "conformer_analysis_list": (
        "GET",
        "/projects/{project_id}/chemistry/conformer-analysis/{job_id}/{attempt}",
    ),
    "frequency_evidence_read": (
        "GET",
        "/projects/{project_id}/chemistry/frequency-evidence/{job_id}/{attempt}",
    ),
    "energy_evidence_read": (
        "GET",
        "/projects/{project_id}/chemistry/energy-evidence/{job_id}/{attempt}",
    ),
}


class NetworkOperation(BaseModel):
    """HTTP support only; authorization and science gates still apply."""

    available: bool
    method: Literal["GET", "POST"]
    path: str


class NetworkCapabilities(BaseModel):
    """Versioned discovery projection, independent of project data."""

    schema_id: Literal["acp3.chemistry.network-capabilities.v1"] = Field(
        default="acp3.chemistry.network-capabilities.v1", alias="schema"
    )
    backend_version: str
    health: dict[str, Any]
    scope: Literal["mounted_http_operations_only"]
    capabilities: dict[str, NetworkOperation]


@router.get("/chemistry/network-capabilities", response_model=NetworkCapabilities)
def network_capabilities(request: Request) -> dict[str, Any]:
    """Report route support, never authorization or scientific applicability."""
    prefix = request.url.path.removeprefix(request.scope.get("root_path", "")).removesuffix(
        "/chemistry/network-capabilities"
    )
    paths = request.app.openapi()["paths"]
    return {
        "schema": "acp3.chemistry.network-capabilities.v1",
        "backend_version": __version__,
        "health": get_health(),
        "scope": "mounted_http_operations_only",
        "capabilities": {
            key: {
                "available": method.lower() in paths.get(prefix + path, {}),
                "method": method,
                "path": path,
            }
            for key, (method, path) in NETWORK_OPERATIONS.items()
        },
    }
