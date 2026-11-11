"""Cross-platform recovery preserves historical job identities and source data."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from scripts import migrate_run_root as migration


def test_wsl_relocation_includes_wal_and_nested_specs(tmp_path: Path) -> None:
    old, new = tmp_path / "old", tmp_path / "new"
    old.mkdir()
    (old / "BCB").mkdir()
    prefix = "/mnt/e/research/ACP_runs"
    spec = {"input": {"path": prefix + "/BCB/input.xyz"}, "remote": "/cluster/BCB/input.xyz"}
    (old / "BCB" / "job.json").write_text(json.dumps(spec), encoding="utf-8")
    source = sqlite3.connect(old / migration.DB_NAME)
    source.execute("PRAGMA journal_mode=WAL")
    source.execute("CREATE TABLE jobs(id TEXT PRIMARY KEY, work_dir TEXT, spec_json TEXT)")
    source.execute(
        "INSERT INTO jobs VALUES (?, ?, ?)", ("job-original", prefix + "/BCB", json.dumps(spec))
    )
    source.commit()
    try:
        assert migration.main([str(old), str(new), "--source-prefix", prefix]) == 0
        with sqlite3.connect(new / migration.DB_NAME) as target:
            row = target.execute("SELECT * FROM jobs").fetchone()
            assert target.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert row[0] == "job-original"
        assert row[1] == str(new / "BCB")
        converted = json.loads(row[2])
        assert converted["input"]["path"] == str(new / "BCB" / "input.xyz")
        assert converted["remote"] == spec["remote"]
        assert json.loads((new / "BCB" / "job.json").read_text(encoding="utf-8")) == converted
        assert json.loads((old / "BCB" / "job.json").read_text(encoding="utf-8")) == spec
        assert source.execute("SELECT work_dir FROM jobs").fetchone()[0] == prefix + "/BCB"
        assert list(new.glob("acp_jobs.db.bak-*"))
        assert migration.main([str(old), str(new), "--source-prefix", prefix]) == 1
    finally:
        source.close()


def test_relocation_respects_path_boundaries(tmp_path: Path) -> None:
    assert (
        migration._rewrite_value("/old/runs-other/data", "/old/runs", str(tmp_path))
        == "/old/runs-other/data"
    )
    assert migration._rewrite_value("not JSON", "/old", str(tmp_path)) == "not JSON"
    assert migration._rewrite_value("/old/runs/BCB/input.xyz", "/old/runs", str(tmp_path)) == str(
        tmp_path / "BCB" / "input.xyz"
    )
