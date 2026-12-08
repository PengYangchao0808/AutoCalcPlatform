"""Read-only RPH-P snapshot routes (ACP-NEXT contract C).

Contract: ``docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md``
§3.  Two endpoints are mounted under ``/api/v2``:

===============================================  ==================================
``GET  /rph-p/snapshots?root=<dir>``             list ``snapshot.json`` files
``POST /rph-p/project {path}``                   project one contract-B snapshot
===============================================  ==================================

Safety rules (hard):

* **read-only external data** — a snapshot is opened for reading only.  This
  router never writes an ACP project, a cache, an artifact or a task, and it
  never touches the jobs DB;
* **path checks** — ``path`` must be absolute, must not contain ``..``/NUL, and
  must resolve to a regular file named ``snapshot.json`` (the frozen contract-B
  filename).  A listing root must be an existing directory and every listed file
  must stay inside its resolved tree;
* **bounded** — snapshot files are capped at
  :data:`MAX_SNAPSHOT_BYTES` and a listing at :data:`MAX_SNAPSHOTS` entries;
* **structured errors** — every failure answers a machine-readable
  ``{code, message, retryable, params}`` body (400/404/413/422), never a 500 with
  an unclassified exception.  Schema/JSON failures are projection errors, not
  silent empty snapshots.

The projector itself (:mod:`acp.api.rph_p_projection`) is pure; this module owns
I/O and hashing only.  The response is deliberately not written back anywhere:
RPH-P stays the scientific authority.
"""

from __future__ import annotations

import hashlib
import json
import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from acp.api.rph_p_projection import (
    SNAPSHOT_SCHEMA,
    RphProjectionError,
    project_snapshot,
)

__all__ = [
    "MAX_SNAPSHOTS",
    "MAX_SNAPSHOT_BYTES",
    "RphPError",
    "RphProjectRequest",
    "list_snapshots",
    "project_snapshot_path",
    "router",
]

logger = logging.getLogger(__name__)

router = APIRouter()

#: Upper bound on one snapshot file read (31-record batches are far smaller).
MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024

#: Upper bound on snapshot files returned by one listing.
MAX_SNAPSHOTS = 200

#: Frozen contract-B snapshot filename; also the last path component allowed.
SNAPSHOT_FILENAME = "snapshot.json"


class RphPError(Exception):
    """A structured RPH-P request failure (mapped to an HTTP error, never a 500)."""

    def __init__(
        self,
        code: str,
        status_code: int,
        message: str,
        *,
        params: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = str(code)
        self.status_code = int(status_code)
        self.message = str(message)
        self.params: dict[str, Any] = dict(params or {})

    def detail(self) -> dict[str, Any]:
        """Return the frozen error envelope body."""
        return {
            "code": self.code,
            "message": self.message,
            "retryable": False,
            "params": self.params,
        }


class RphProjectRequest(BaseModel):
    """Body of ``POST /api/v2/rph-p/project`` (one absolute snapshot path)."""

    model_config = ConfigDict(extra="forbid")

    path: str = Field(min_length=1, max_length=4096)


def _fail(code: str, status_code: int, message: str, **params: Any) -> RphPError:
    return RphPError(code, status_code, message, params=params)


def _normalized_parts(raw: str) -> tuple[str, ...]:
    """Return the POSIX-style components of *raw*, rejecting traversal forms."""
    text = str(raw or "").strip()
    if not text or "\x00" in text:
        raise _fail("snapshot_path_invalid", 400, "snapshot path is empty")
    path = Path(text).expanduser()
    if not path.is_absolute():
        raise _fail("snapshot_path_invalid", 400, "snapshot path must be absolute")
    parts = path.parts
    if any(part == ".." for part in parts):
        raise _fail(
            "snapshot_path_invalid",
            400,
            "snapshot path must not contain '..' components",
        )
    if path.name != SNAPSHOT_FILENAME:
        raise _fail(
            "snapshot_path_invalid",
            400,
            f"snapshot file must be named {SNAPSHOT_FILENAME!r}",
            filename=path.name,
        )
    return parts


def resolve_snapshot_path(raw: str) -> Path:
    """Validate and resolve one snapshot path (no traversal, regular file)."""
    _normalized_parts(raw)
    path = Path(raw).expanduser()
    try:
        resolved = path.resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise _fail(
            "snapshot_not_found",
            404,
            "snapshot file does not exist",
            path=str(path),
        ) from exc
    if not resolved.is_file():
        raise _fail("snapshot_not_found", 404, "snapshot path is not a regular file")
    return resolved


def _read_snapshot_bytes(path: Path) -> tuple[bytes, str]:
    """Read bounded snapshot bytes and return ``(bytes, sha256)``."""
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise _fail("snapshot_unreadable", 422, "snapshot cannot be stat-ed") from exc
    if size > MAX_SNAPSHOT_BYTES:
        raise _fail(
            "snapshot_too_large",
            413,
            "snapshot exceeds the read budget",
            size=size,
            limit=MAX_SNAPSHOT_BYTES,
        )
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise _fail("snapshot_unreadable", 422, "snapshot cannot be read") from exc
    return data, hashlib.sha256(data).hexdigest()


def _parse_snapshot(data: bytes, *, path: Path) -> dict[str, Any]:
    """Parse contract-B JSON, refusing non-object or wrong-schema documents."""
    try:
        payload = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _fail(
            "snapshot_json_invalid",
            422,
            "snapshot is not valid UTF-8 JSON",
            path=str(path),
        ) from exc
    if not isinstance(payload, dict):
        raise _fail("snapshot_json_invalid", 422, "snapshot JSON must be an object")
    schema = str(payload.get("schema") or "").strip()
    if schema != SNAPSHOT_SCHEMA:
        raise _fail(
            "snapshot_schema_unsupported",
            422,
            f"expected snapshot schema {SNAPSHOT_SCHEMA!r}",
            expected=SNAPSHOT_SCHEMA,
            actual=schema,
        )
    return payload


def _snapshot_identity(path: Path, payload: dict[str, Any], digest: str) -> dict[str, Any]:
    """Project one listed snapshot descriptor (id/path/generated_at/batch)."""
    batch = payload.get("batch")
    return {
        "id": digest[:16],
        "path": str(path),
        "generated_at": payload.get("generated_at"),
        "batch": dict(batch) if isinstance(batch, dict) else {},
    }


def _snapshot_candidates(root: Path) -> list[Path]:
    """Return ``snapshot.json`` files directly under *root* or one level deep."""
    candidates: list[Path] = []
    root_file = root / SNAPSHOT_FILENAME
    if root_file.is_file():
        candidates.append(root_file)
    try:
        children = sorted(root.iterdir(), key=lambda child: child.name)
    except OSError as exc:
        raise _fail("snapshots_root_unreadable", 422, "snapshot root cannot be listed") from exc
    for child in children:
        candidate = child / SNAPSHOT_FILENAME
        if candidate.is_file():
            candidates.append(candidate)
    return candidates


def list_snapshots(root: str) -> dict[str, Any]:
    """List contract-B snapshots under *root* (read-only, bounded)."""
    raw_root = str(root or "").strip()
    if not raw_root or "\x00" in raw_root:
        raise _fail("snapshots_root_invalid", 400, "root is empty")
    root_path = Path(raw_root).expanduser()
    if not root_path.is_absolute():
        raise _fail("snapshots_root_invalid", 400, "root must be absolute")
    if any(part == ".." for part in root_path.parts):
        raise _fail(
            "snapshots_root_invalid", 400, "root must not contain '..' components"
        )
    try:
        resolved_root = root_path.resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise _fail(
            "snapshots_root_not_found", 404, "root does not exist", root=str(root_path)
        ) from exc
    if not resolved_root.is_dir():
        raise _fail("snapshots_root_invalid", 400, "root is not a directory")

    snapshots: list[dict[str, Any]] = []
    for candidate in _snapshot_candidates(resolved_root):
        if len(snapshots) >= MAX_SNAPSHOTS:
            raise _fail(
                "snapshots_root_too_large",
                413,
                "snapshot listing exceeds the entry budget",
                limit=MAX_SNAPSHOTS,
            )
        try:
            resolved = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        # Escaping the listing root is a path-safety failure, never listed.
        if not resolved.is_relative_to(resolved_root):
            logger.warning("rph-p snapshots: skipping escaped path %s", resolved)
            continue
        try:
            data, digest = _read_snapshot_bytes(resolved)
            payload = _parse_snapshot(data, path=resolved)
        except RphPError as exc:
            logger.debug("rph-p snapshots: skipping %s: %s", resolved, exc.message)
            continue
        snapshots.append(_snapshot_identity(resolved, payload, digest))
    snapshots.sort(key=lambda item: (str(item.get("generated_at") or ""), str(item["id"])))
    return {"snapshots": snapshots}


def project_snapshot_path(raw_path: str) -> dict[str, Any]:
    """Read one external snapshot and project it (read-only, no ACP state)."""
    path = resolve_snapshot_path(raw_path)
    data, digest = _read_snapshot_bytes(path)
    payload = _parse_snapshot(data, path=path)
    try:
        return project_snapshot(payload, snapshot_id=digest[:16], snapshot_path=str(path))
    except RphProjectionError as exc:
        raise _fail(
            "snapshot_projection_invalid",
            422,
            exc.message,
            code=exc.code,
            **exc.params,
        ) from exc


def _http(exc: RphPError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.detail())


@router.get("/rph-p/snapshots")
def get_snapshots(root: str) -> dict[str, Any]:
    """List external contract-B snapshots under *root* (read-only)."""
    try:
        return list_snapshots(root)
    except RphPError as exc:
        raise _http(exc) from exc


@router.post("/rph-p/project")
def post_project(body: RphProjectRequest, response: Response) -> dict[str, Any]:
    """Project one external contract-B snapshot into contract C (read-only)."""
    try:
        result = project_snapshot_path(body.path)
    except RphPError as exc:
        raise _http(exc) from exc
    response.headers["Cache-Control"] = "no-store"
    return result
