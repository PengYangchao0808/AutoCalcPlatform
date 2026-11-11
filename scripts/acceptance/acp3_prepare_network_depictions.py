"""Prepare a project depiction index from registered rows and local inventory."""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path, PurePosixPath
from typing import Any

from acp.api.chemistry_depictions import DEPICTION_SCHEMA, DepictionIndex, prepare_depiction


def verified_checksum(source: dict[str, Any], inventory: dict[str, Any], root: Path) -> str | None:
    """Require the inventoried source job, relative path and current bytes to agree."""
    for task in inventory["tasks"]:
        if task["job_id"] != source["job_id"] or task["project_id"] != source["project_id"]:
            continue
        relative = PurePosixPath(task["directory"]) / source["relative_path"]
        for item in task.get("materials", {}).get("products", []):
            ref = item["source"]
            if ref["path"] != relative.as_posix() or ref["availability"] != "present":
                continue
            path = (root / relative).resolve()
            path.relative_to(root)
            try:
                with path.open("rb") as handle:
                    payload = handle.read(1_000_001)
            except OSError:
                return None
            if len(payload) > 1_000_000:
                return None
            digest = hashlib.sha256(payload).hexdigest()
            if digest == ref["sha256"]:
                return "sha256:" + digest
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--inventory", type=Path, required=True)
    args = parser.parse_args()
    inventory = json.loads(args.inventory.read_text(encoding="utf-8-sig"))
    root = Path(inventory["root"]).resolve()
    with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        identities = [
            dict(row)
            for row in db.execute(
                "SELECT * FROM structure_identities WHERE project_id=? ORDER BY identity_key",
                (args.project,),
            )
        ]
        sources = [
            dict(row)
            for row in db.execute(
                "SELECT * FROM structure_source_index WHERE project_id=? "
                "AND availability='available' ORDER BY source_uid",
                (args.project,),
            )
        ]
    depictions = []
    for identity in identities:
        candidates = [
            prepare_depiction(
                identity, source, verified_checksum=verified_checksum(source, inventory, root)
            )
            for source in sources
            if source["molecule_identity_key"] == identity["identity_key"]
            and source["content_checksum"]
        ]
        if candidates:
            depictions.append(
                next((item for item in candidates if item.state == "ready"), candidates[0])
            )
    index = DepictionIndex.model_validate(
        {
            "schema": DEPICTION_SCHEMA,
            "project_id": args.project,
            "depictions": depictions,
        }
    )
    print(index.model_dump_json(by_alias=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
