"""Publish a prepared read-only network index into one project root.

The browse/depiction indexes are *derived* read-only data: the API serves them
only when the file sits in the project root. Preparing them (reconcile /
depictions) and publishing them are deliberately separate steps, and publishing
is dry-run by default because it writes into a real run root.

Usage::

    python scripts/acceptance/acp3_publish_network_index.py \
        --database <run_root>/acp_jobs.db --project <project-id> \
        --index <prepared-index.json> [--write | --verify] [--replace] [--receipt <path>]

Exit codes: 0 published/verified/unchanged, 2 refused (never a silent write).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path
from typing import Any

from acp.api.chemistry_browse import BROWSE_FILE, BROWSE_SCHEMA, BrowseIndex
from acp.api.chemistry_depictions import DEPICTION_FILE, DEPICTION_SCHEMA, DepictionIndex

__all__ = ["PublishRefused", "publish", "resolve_project_root"]

KINDS: dict[str, tuple[str, str, type[Any]]] = {
    BROWSE_SCHEMA: ("browse", BROWSE_FILE, BrowseIndex),
    DEPICTION_SCHEMA: ("depiction", DEPICTION_FILE, DepictionIndex),
}


class PublishRefused(RuntimeError):
    """A refusal that leaves the run root untouched."""


def _sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def resolve_project_root(database: Path, project: str) -> Path:
    """The project's current run root, read from the live database."""
    uri = Path(database).resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as connection:
        row = connection.execute(
            "SELECT run_root FROM projects WHERE project_id = ?", (project,)
        ).fetchone()
    if row is None or not row[0]:
        raise PublishRefused(f"unknown project: {project}")
    root = Path(str(row[0]))
    if not root.is_dir():
        raise PublishRefused(f"project run root does not exist: {root}")
    return root


def _atomic_write(target: Path, payload: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".network-index-", dir=target.parent)
    placed = False
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, target)
        placed = True
    finally:
        if not placed:
            Path(temporary).unlink(missing_ok=True)


def publish(
    *,
    database: Path,
    project: str,
    index: Path,
    write: bool = False,
    verify: bool = False,
    replace: bool = False,
) -> dict[str, Any]:
    """Validate *index* against *project* and optionally publish it."""
    payload = Path(index).read_bytes()
    try:
        document = json.loads(payload)
    except ValueError as exc:
        raise PublishRefused(f"index is not JSON: {exc}") from exc
    schema = document.get("schema") if isinstance(document, dict) else None
    if schema not in KINDS:
        raise PublishRefused(f"unsupported index schema: {schema!r}")
    kind, filename, model_type = KINDS[schema]
    try:
        model = model_type.model_validate(document)
    except ValueError as exc:  # pydantic ValidationError is a ValueError
        raise PublishRefused(f"index fails its own contract: {exc}") from exc
    if model.project_id != project:
        raise PublishRefused(
            f"index belongs to {model.project_id}, not the requested project {project}"
        )
    root = resolve_project_root(database, project)
    target = root / filename
    digest = "sha256:" + _sha256(payload)
    existing = target.read_bytes() if target.is_file() else None
    existing_digest = "sha256:" + _sha256(existing) if existing is not None else None
    counts = {
        "tasks" if kind == "browse" else "depictions": len(
            getattr(model, "tasks", None) or getattr(model, "depictions", None) or []
        )
    }
    receipt: dict[str, Any] = {
        "schema": "acp3.chemistry.network-index-publish.v1",
        "project_id": project,
        "kind": kind,
        "index_schema": schema,
        "file": filename,
        "target": str(target),
        "digest": digest,
        "size_bytes": len(payload),
        "existing_digest": existing_digest,
        "counts": counts,
    }
    if verify:
        if existing is None:
            raise PublishRefused(f"no published {kind} index at {target}")
        if existing_digest != digest:
            raise PublishRefused(
                f"published {kind} index differs from the prepared file "
                f"({existing_digest} != {digest})"
            )
        return {**receipt, "action": "verified"}
    if existing_digest == digest:
        return {**receipt, "action": "unchanged"}
    if existing is not None and not replace:
        raise PublishRefused(
            f"{target} already holds a different index; pass --replace to supersede it"
        )
    if existing is not None:
        backup = target.with_name(f"{filename}.bak-{existing_digest[7:15]}")
        _atomic_write(backup, existing)
        receipt["backup"] = str(backup)
    if not write:
        return {**receipt, "action": "would_write"}
    _atomic_write(target, payload)
    if "sha256:" + _sha256(target.read_bytes()) != digest:
        raise PublishRefused("written index does not match the prepared bytes")
    return {**receipt, "action": "written"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("--write", action="store_true", help="actually publish (default: dry run)")
    parser.add_argument("--verify", action="store_true", help="check the published copy instead")
    parser.add_argument("--replace", action="store_true", help="supersede a different published index")
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args(argv)
    try:
        receipt = publish(
            database=args.database,
            project=args.project,
            index=args.index,
            write=args.write,
            verify=args.verify,
            replace=args.replace,
        )
    except PublishRefused as exc:
        print(json.dumps({"refused": str(exc)}, ensure_ascii=False), flush=True)
        return 2
    text = json.dumps(receipt, ensure_ascii=False, indent=2, sort_keys=True)
    print(text, flush=True)
    if args.receipt is not None:
        args.receipt.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
