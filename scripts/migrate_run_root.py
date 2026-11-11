#!/usr/bin/env python
"""One-time migration: relocate the ACP data run root (two-tier layout).

Copies the entire run tree (SQLite index + per-project task directories) to
a new root on a native filesystem, then rewrites every absolute-path
reference from the old root to the new one:

- all TEXT columns in the copied SQLite database (prefix match only)
- ``job.json`` / ``task.json`` files inside the copied tree

The old tree is NEVER modified or deleted — it stays as a read-only archive.
A timestamped backup of the database is kept in the new root.

Usage:
    python scripts/migrate_run_root.py /old/ACP_runs /var/lib/acp/runs [--dry-run]

After migration, point ACP_RUN_ROOT (or ``acp run serve --run-root``) at the
new root before restarting the server.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

DB_NAME = "acp_jobs.db"
JSON_FILE_NAMES = {"job.json", "task.json"}


def _fail(message: str) -> int:
    print(f"ERROR: {message}", file=sys.stderr)
    return 1


def _validate(old: Path, new: Path) -> None:
    if not (old / DB_NAME).is_file():
        raise ValueError(f"{old} does not look like a run root (missing {DB_NAME})")
    if new == old or new in old.parents or old in new.parents:
        raise ValueError(f"old and new roots must be disjoint: {old} vs {new}")


def _filesystem_path(path: Path) -> Path:
    """Use Windows extended paths when archived calculations exceed MAX_PATH."""
    if os.name == "nt" and not str(path).startswith("\\\\?\\"):
        text = str(path.resolve())
        return Path("\\\\?\\UNC\\" + text[2:] if text.startswith("\\\\") else "\\\\?\\" + text)
    return path


def _count_jobs(db_path: Path) -> int:
    conn = sqlite3.connect(str(db_path))
    try:
        return int(conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0])
    except sqlite3.OperationalError:
        return 0
    finally:
        conn.close()


def _rewrite_value(value: object, old: str, new: str) -> object:
    """Relocate local paths, including paths nested in serialized specs."""
    if isinstance(value, str):
        if value == old or value.startswith(old + "/") or value.startswith(old + "\\"):
            suffix = value[len(old) :].lstrip("/\\")
            return str(Path(new).joinpath(*suffix.replace("\\", "/").split("/"))) if suffix else new
        if value.lstrip().startswith(("{", "[")):
            try:
                parsed = json.loads(value)
            except ValueError:
                return value
            rewritten = _rewrite_value(parsed, old, new)
            return json.dumps(rewritten, ensure_ascii=False) if rewritten != parsed else value
    elif isinstance(value, list):
        return [_rewrite_value(item, old, new) for item in value]
    elif isinstance(value, dict):
        return {key: _rewrite_value(item, old, new) for key, item in value.items()}
    return value


def _rewrite_db_prefixes(db_path: Path, old: Path | str, new: Path) -> tuple[int, int]:
    """Rewrite `old`-prefixed TEXT values row-by-row; return (rows, columns) touched."""
    conn = sqlite3.connect(str(db_path))
    rows_touched = 0
    columns_touched = 0
    try:
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        ]
        old_text = str(old)
        new_text = str(new)
        for table in tables:
            columns = [row[1] for row in conn.execute(f"PRAGMA table_info([{table}])")]
            for column in columns:
                try:
                    rows = conn.execute(
                        f"SELECT rowid, [{column}] FROM [{table}] WHERE typeof([{column}]) = 'text'"
                    ).fetchall()
                except sqlite3.OperationalError:
                    continue  # rowid-less or expression-indexed table; skip
                updates = [
                    (_rewrite_value(value, old_text, new_text), rowid)
                    for rowid, value in rows
                    if isinstance(value, str) and _rewrite_value(value, old_text, new_text) != value
                ]
                if not updates:
                    continue
                conn.executemany(
                    f"UPDATE [{table}] SET [{column}] = ? WHERE rowid = ?",
                    updates,
                )
                rows_touched += len(updates)
                columns_touched += 1
        conn.commit()
    finally:
        conn.close()
    return rows_touched, columns_touched


def _rewrite_json_files(tree: Path, old: Path | str, new: Path) -> int:
    old_text = str(old)
    new_text = str(new)
    rewritten = 0
    for name in JSON_FILE_NAMES:
        for json_file in _filesystem_path(tree).rglob(name):
            text = json_file.read_text(encoding="utf-8")
            updated = _rewrite_value(text, old_text, new_text)
            if updated != text:
                json_file.write_text(str(updated), encoding="utf-8")
                rewritten += 1
    return rewritten


def _verify(new: Path) -> list[str]:
    problems: list[str] = []
    conn = sqlite3.connect(str(new / DB_NAME))
    try:
        rows = conn.execute("SELECT id, work_dir FROM jobs").fetchall()
    except sqlite3.OperationalError:
        return []
    finally:
        conn.close()
    for job_id, work_dir in rows:
        if not Path(str(work_dir)).is_dir():
            problems.append(f"job {job_id}: work_dir missing: {work_dir}")
    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("old_root", type=Path, help="Current run root (stays untouched)")
    parser.add_argument("new_root", type=Path, help="New run root (must not exist inside old)")
    parser.add_argument(
        "--dry-run", action="store_true", help="Validate and report only; copy nothing"
    )
    parser.add_argument(
        "--source-prefix",
        help="Stored absolute root from another OS (e.g. /mnt/e/.../ACP_runs)",
    )
    args = parser.parse_args(argv)

    old = args.old_root.expanduser().resolve()
    new = args.new_root.expanduser().resolve()
    try:
        _validate(old, new)
    except ValueError as exc:
        return _fail(str(exc))

    print(f"Old run root : {old}  ({_count_jobs(old / DB_NAME)} jobs, never modified)")
    print(f"New run root : {new}")
    if args.dry_run:
        print("Dry run: no changes made.")
        return 0

    if new.exists() and any(new.iterdir()):
        return _fail(f"new root already exists and is not empty: {new}")

    prefix = args.source_prefix or str(old)
    if not prefix.startswith("/") and not Path(prefix).is_absolute():
        return _fail("source-prefix must be absolute")
    prefix = prefix.rstrip("/\\")
    print("Copying tree ...")
    shutil.copytree(
        _filesystem_path(old),
        _filesystem_path(new),
        dirs_exist_ok=True,
        symlinks=True,
        ignore=shutil.ignore_patterns(DB_NAME, DB_NAME + "-wal", DB_NAME + "-shm"),
    )
    db_path = new / DB_NAME
    # SQLite backup includes committed WAL records without copying live WAL
    # files or changing the original database.
    with sqlite3.connect((old / DB_NAME).as_uri() + "?mode=ro", uri=True) as source:
        with sqlite3.connect(str(db_path)) as target:
            source.backup(target)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    backup = new / f"{DB_NAME}.bak-{stamp}"
    shutil.copy2(db_path, backup)
    print(f"DB backup    : {backup}")

    rows, columns = _rewrite_db_prefixes(db_path, prefix, new)
    print(f"DB rewrite   : {rows} value(s) across {columns} column(s)")

    json_count = _rewrite_json_files(new, prefix, new)
    print(f"JSON rewrite : {json_count} job.json/task.json file(s)")

    problems = _verify(new)
    if problems:
        for problem in problems:
            print(f"VERIFY FAIL  : {problem}", file=sys.stderr)
        print(
            f"DB backup at {backup}; fix or restore before switching ACP_RUN_ROOT.",
            file=sys.stderr,
        )
        return 1

    print("Verify       : all job work_dirs present under the new root")
    print(
        "\nDone. Restart the server with the new root, e.g.:\n"
        f"  ACP_RUN_ROOT={new} python -m acp.cli run serve\n"
        "or via scripts/start_acp.sh with ACP_RUN_ROOT exported.\n"
        f"The old tree {old} is kept as a read-only archive."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
