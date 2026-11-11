"""Authenticated, expiring continuation for a read-only graph projection."""

from __future__ import annotations

import base64
import hmac
import json
import logging
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from acp.api.chemistry_network_contracts import NetworkSnapshotPage
from acp_services.data.transfer import sha256_bytes
from cccp.chemistry.network import NetworkScience

__all__ = ["read_cursor", "snapshot_page"]

logger = logging.getLogger(__name__)

#: The signing key is NOT per-process: a cursor issued by one Controller process
#: must still verify after a restart or in a sibling worker of the same run root.
_CURSOR_KEY_ENV = "ACP_CURSOR_SECRET"
_CURSOR_KEY_FILENAME = "acp_cursor.key"
_CURSOR_TTL_SECONDS = 300
_REVISION = 1
_MIN_KEY_BYTES = 32
_key_cache: dict[str, bytes] = {}
_key_lock = threading.Lock()


def _read_key_file(path: Path) -> bytes | None:
    """Return the stored key, or ``None`` when absent/unreadable/malformed."""
    try:
        text = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    try:
        key = bytes.fromhex(text)
    except ValueError:
        return None
    return key if len(key) >= _MIN_KEY_BYTES else None


def _key_from_file(root: Path) -> bytes:
    """Load or create the run-root key so every process of that root agrees."""
    path = Path(root) / _CURSOR_KEY_FILENAME
    existing = _read_key_file(path)
    if existing is not None:
        return existing
    key = secrets.token_bytes(_MIN_KEY_BYTES)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        # Another worker created it first: adopt that key instead of rotating it.
        for _ in range(3):
            existing = _read_key_file(path)
            if existing is not None:
                return existing
            time.sleep(0.01)
        raise RuntimeError("cursor key file exists but holds no usable key")
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(key.hex().encode("ascii"))
    return key


def _resolve_key(root: str | Path | None) -> bytes:
    configured = os.environ.get(_CURSOR_KEY_ENV, "").strip()
    if configured:
        try:
            key = bytes.fromhex(configured)
        except ValueError as exc:  # a malformed secret fails closed, never silently rotates
            raise RuntimeError(f"{_CURSOR_KEY_ENV} must be hex-encoded") from exc
        if len(key) < _MIN_KEY_BYTES:
            raise RuntimeError(f"{_CURSOR_KEY_ENV} must be at least {_MIN_KEY_BYTES} bytes")
        return key
    if root is None:
        # No run root in scope (pure projection tests): a process-scoped key.
        return secrets.token_bytes(_MIN_KEY_BYTES)
    try:
        return _key_from_file(Path(root))
    except (OSError, RuntimeError, ValueError) as exc:
        # A read-only run root still serves cursors; they simply do not survive a
        # restart. Say so once instead of failing every snapshot page.
        logger.warning("snapshot cursor key falling back to process scope: %s", exc)
        return secrets.token_bytes(_MIN_KEY_BYTES)


def _cursor_key(root: str | Path | None = None) -> bytes:
    """The signing key for *root*; cached per run root, shared across processes."""
    cache_key = "env" if os.environ.get(_CURSOR_KEY_ENV, "").strip() else (
        str(Path(root)) if root is not None else "process"
    )
    cached = _key_cache.get(cache_key)
    if cached is not None:
        return cached
    with _key_lock:
        cached = _key_cache.get(cache_key)
        if cached is None:
            cached = _resolve_key(root)
            _key_cache[cache_key] = cached
        return cached


def _encode_cursor(fields: dict[str, Any], key_root: str | Path | None = None) -> str:
    payload = json.dumps(fields, sort_keys=True, separators=(",", ":")).encode("utf-8")
    signature = hmac.digest(_cursor_key(key_root), payload, "sha256")
    return base64.urlsafe_b64encode(signature + payload).decode("ascii")


def read_cursor(cursor: str, key_root: str | Path | None = None) -> dict[str, Any]:
    """Verify the cursor and expiration before consulting project data."""
    try:
        raw = base64.b64decode(cursor, altchars=b"-_", validate=True)
        signature, payload = raw[:32], raw[32:]
        if not hmac.compare_digest(signature, hmac.digest(_cursor_key(key_root), payload, "sha256")):
            raise ValueError("bad cursor signature")
        fields = json.loads(payload)
        if fields["revision"] != _REVISION or fields["expires"] <= int(time.time()):
            raise HTTPException(409, "snapshot_expired")
        return fields
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(409, "snapshot_cursor_reset_required") from exc


def snapshot_page(
    graph: dict[str, Any],
    *,
    limit: int,
    options: tuple[bool, bool],
    cursor: str | None,
    continuation: dict[str, Any] | None,
    key_root: str | Path | None = None,
) -> dict[str, Any]:
    """Paginate a deterministic projection and retain cross-page edge endpoints."""
    project = graph["project_id"]
    snapshot_bytes = json.dumps(
        {"graph": graph, "options": options},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")
    snapshot_id = "sha256:" + sha256_bytes(snapshot_bytes)
    fields = {
        "project": project,
        "snapshot": snapshot_id,
        "revision": _REVISION,
        "limit": limit,
    }
    page_index = 0
    expires = int(time.time()) + _CURSOR_TTL_SECONDS
    if continuation is not None:
        if any(continuation[key] != value for key, value in fields.items()):
            raise HTTPException(409, "snapshot_changed")
        page_index = continuation["page"]
        expires = continuation["expires"]
        if expires <= int(time.time()):
            raise HTTPException(409, "snapshot_expired")

    offset = page_index * limit
    end = offset + limit
    nodes = graph["nodes"]
    edges = graph["edges"]
    claims = graph["claim_records"]
    page_nodes = nodes[offset:end]
    page_edges = edges[offset:end]
    has_more = end < max(len(nodes), len(edges), len(claims))
    next_cursor = (
        _encode_cursor({**fields, "page": page_index + 1, "expires": expires}, key_root)
        if has_more
        else None
    )
    incomplete = sorted(
        {
            diagnostic["code"]
            for diagnostic in graph["diagnostics"]
            if diagnostic["code"].startswith("snapshot_")
            or diagnostic["code"].endswith(("_unavailable", "_truncated"))
        }
    )
    if graph["truncated"] and not incomplete:
        incomplete.append("graph_projection_truncated")
    node_lookup = {node["node_id"]: node for node in nodes}
    if len(node_lookup) != len(nodes) or len({edge["edge_id"] for edge in edges}) != len(edges):
        raise HTTPException(409, "snapshot_changed")
    loaded_ids = {node["node_id"] for node in page_nodes}
    boundary_ids = {edge[key] for edge in page_edges for key in ("from", "to")} - loaded_ids
    references = []
    for ref_id in sorted(boundary_ids):
        target = node_lookup.get(ref_id)
        references.append(
            {
                "ref_id": ref_id,
                "project_id": project,
                "kind": target["layer"] if target is not None else "reference",
                "revision": max(1, target.get("revision", 0)) if target is not None else 1,
                "reason": "outside_page" if target is not None else "unresolved_endpoint",
            }
        )
    if any(edge[key] not in node_lookup for edge in edges for key in ("from", "to")):
        incomplete.append("unresolved_edge_endpoint")
    complete = not has_more and not incomplete
    page = NetworkSnapshotPage.model_validate(
        {
            "schema": "acp3.chemistry.snapshot-page.v1",
            "project_id": project,
            "snapshot_id": snapshot_id,
            "snapshot_revision": _REVISION,
            "page_index": page_index,
            "cursor": cursor,
            "next_cursor": next_cursor,
            "expires_at_unix_s": expires,
            "complete": complete,
            "incomplete_reasons": incomplete,
            "project_node_count": None if incomplete else len(nodes),
            "project_edge_count": None if incomplete else len(edges),
            "loaded_node_count": min(end, len(nodes)),
            "loaded_edge_count": min(end, len(edges)),
            "excluded_node_count": 0,
            "exclusions": {},
            "graph": {
                **graph,
                "snapshot_id": snapshot_id,
                "nodes": page_nodes,
                "edges": page_edges,
                "claim_records": claims[offset:end],
                "counts": {
                    key: sum(node["layer"] == layer for node in page_nodes)
                    for key, layer in (
                        ("species", "species"),
                        ("structures", "structure"),
                        ("conformers", "conformer"),
                        ("transition_states", "transition_state"),
                        ("task_attempts", "task_attempt"),
                        ("historical_records", "task_record"),
                        ("reaction_steps", "reaction_step"),
                        ("unresolved_references", "reference"),
                    )
                }
                | {"edges": len(page_edges)},
                "truncated": not complete,
                "next_cursor": next_cursor,
            },
            "science": NetworkScience((), ()).to_dict(),
            "references": references,
            "tasks": [],
            "analyses": [],
            "display_proxies": [],
        }
    )
    return page.model_dump(by_alias=True, mode="json")
