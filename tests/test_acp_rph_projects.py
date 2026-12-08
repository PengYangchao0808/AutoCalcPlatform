"""Native RPH project registration, discovery, and cache-only chemistry serving."""

from __future__ import annotations

from collections.abc import Generator
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient


def _set_env(monkeypatch: pytest.MonkeyPatch, run_root: Path) -> None:
    monkeypatch.setenv("ACP_PUBLIC_ORIGIN", "")
    monkeypatch.setenv("ACP_RUN_ROOT", str(run_root))
    monkeypatch.setenv("ACP_DEPLOYMENT_TIER", "local-single")
    monkeypatch.setenv("ACP_MAX_RUNNING", "1")


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[TestClient, None, None]:
    _set_env(monkeypatch, tmp_path)
    from acp.api.server import create_app

    app = create_app(run_root=tmp_path, max_running=1)
    with TestClient(app) as test_client:
        yield test_client


def _seed_snapshot_dir(root: Path, name: str = "snap_batch") -> Path:
    batch = root / name
    geom_dir = batch / "geometries"
    geom_dir.mkdir(parents=True, exist_ok=True)
    xyz = geom_dir / "sys_a__sp_r1.xyz"
    xyz.write_text("2\n\nC 0.0 0.0 0.0\nO 1.2 0.0 0.0\n", encoding="utf-8")

    snapshot = {
        "schema": "rphp.acp-snapshot.v1",
        "generated_at": "2026-12-03T16:30:18Z",
        "generator": {"name": "rph-p", "version": "5.0.0", "revision": "test"},
        "source": {"batch_dir": str(batch), "predict_batch_dir": None, "mode": "explain", "digests": {}},
        "batch": {"records": 2, "systems": 2, "families": {"nitrone": 2}},
        "systems": [
            {
                "system_id": "sys_a",
                "records": ["sys_a"],
                "family": "nitrone",
                "status": "READY",
                "reference_state": {"hash": "h1", "label": "nitrone_3_2"},
                "species": [
                    {
                        "id": "sp_r1",
                        "role": "reactant",
                        "name": "Reactant A",
                        "smiles": "C=CC",
                        "canonical_isomeric_smiles": "C=CC",
                        "formula": "C3H6",
                        "charge": 0,
                        "multiplicity": 1,
                        "identity_kind": "molecule_identity",
                        "metadata": {
                            "conformer_status": "not_registered",
                            "key_conformers": [],
                            "dft": {"status": "not_connected", "label": "DFT 结果尚未接入"},
                            "initial_guess_geometries": [
                                {
                                    "geometry_ref": "geometries/sys_a__sp_r1.xyz",
                                    "label": "初猜几何",
                                    "source": "RPH-P initial_guess",
                                    "status": "available",
                                }
                            ],
                        },
                    },
                    {
                        "id": "sp_p1",
                        "role": "product",
                        "name": "Product A",
                        "smiles": "C1CC1",
                        "canonical_isomeric_smiles": "C1CC1",
                        "formula": "C3H6",
                        "charge": 0,
                        "multiplicity": 1,
                        "identity_kind": "molecule_identity",
                        "metadata": {"conformer_status": "not_registered", "key_conformers": []},
                    },
                ],
                "steps": [
                    {"id": "step_1", "label": "[3+2]", "species_refs": ["sp_r1", "sp_p1"], "claim_status": "not_evaluated"}
                ],
                "paths": [{"id": "path_1", "label": "re", "status": "READY", "notes": []}],
                "observations": [],
                "geometries": [
                    {
                        "owner": "sp_r1",
                        "kind": "initial_guess",
                        "asset_id": "asset_1",
                        "conformer_id": None,
                        "xyz_file": "geometries/sys_a__sp_r1.xyz",
                        "geometry_sha256": "a" * 64,
                        "method": None,
                        "status": "available",
                        "evidence_kind": "real",
                    }
                ],
                "diagnostics": [],
                "denominators": [],
            },
            {
                "system_id": "sys_b",
                "records": ["sys_b"],
                "family": "nitrone",
                "status": "READY",
                "reference_state": {"hash": "h2", "label": "nitrone_3_2"},
                "species": [
                    {
                        "id": "sp_b_r1",
                        "role": "reactant",
                        "name": "Reactant B",
                        "smiles": "CCO",
                        "canonical_isomeric_smiles": "CCO",
                        "formula": "C2H6O",
                        "charge": 0,
                        "multiplicity": 1,
                        "identity_kind": "molecule_identity",
                        "metadata": {"conformer_status": "not_registered", "key_conformers": []},
                    }
                ],
                "steps": [],
                "paths": [],
                "observations": [],
                "geometries": [],
                "diagnostics": [],
                "denominators": [],
            },
        ],
    }
    snap_path = batch / "snapshot.json"
    snap_path.write_text(json.dumps(snapshot), encoding="utf-8")
    return snap_path


def _seed_raw_batch_and_m0(root: Path) -> tuple[Path, Path]:
    raw_batch = root / "raw_rph_run"
    rec = raw_batch / "rec_001"
    rec.mkdir(parents=True, exist_ok=True)
    (raw_batch / "run_summary.json").write_text(
        json.dumps({"command": "run", "mode": "explain", "rows": [{"record_id": "rec_001", "status": "READY"}]}),
        encoding="utf-8",
    )
    (rec / "core_graph.json").write_text(
        json.dumps(
            {
                "schema_version": "core_reaction_graph.v1",
                "reaction_type": "nitrone_3_2",
                "status": "READY",
                "species": [
                    {"species_id": "sp_1", "role": "active_species", "smiles": "C=CC", "formula": "C3H6", "charge": 0, "multiplicity": 1},
                    {"species_id": "sp_2", "role": "product", "smiles": "C1CC1", "formula": "C3H6", "charge": 0, "multiplicity": 1},
                ],
                "steps": [{"step_id": "st_1", "reactants": ["sp_1"], "products": ["sp_2"], "template_rule": "nitrone_3_2_direct"}],
                "pathways": [{"path_id": "pw_1", "kind": "stereo"}],
            }
        ),
        encoding="utf-8",
    )

    m0_dir = root / "m0_run"
    (m0_dir / "p").mkdir(parents=True, exist_ok=True)
    (m0_dir / "p" / "reaction_graph.v1.json").write_text(
        json.dumps(
            {
                "schema_version": "reaction_graph.v1",
                "graph_id": "rg_test",
                "reaction_type": "[3+2]",
                "species": [
                    {"species_id": "sp_m1", "role": "active_species", "smiles": "C=[N+]([O-])C", "formula": "C2H5NO", "charge": 0, "multiplicity": 1},
                    {"species_id": "sp_m2", "role": "product", "smiles": "CN1CCCO1", "formula": "C4H9NO", "charge": 0, "multiplicity": 1},
                ],
                "steps": [{"step_id": "st_m1", "pathway_id": "pw_m1", "reactants": ["sp_m1"], "products": ["sp_m2"], "template_rule": "nitrone"}],
                "pathways": ["pw_m1"],
            }
        ),
        encoding="utf-8",
    )
    return raw_batch, m0_dir


def test_empty_project_has_no_missing_index_diagnostics(client: TestClient) -> None:
    gv2 = client.get("/api/v2/projects/uncategorized/chemistry/graph-v2?include_browse=true&include_depictions=true")
    assert gv2.status_code == 200
    assert gv2.json()["diagnostics"] == []

    gp = client.get("/api/v2/projects/uncategorized/chemistry/graph-pages?include_browse=true&include_depictions=true")
    assert gp.status_code == 200
    assert gp.json()["graph"]["diagnostics"] == []


def test_discover_and_register_all_rph_formats_as_distinct_projects(client: TestClient, tmp_path: Path) -> None:
    source_root = tmp_path / "rph_sources"
    snap_path = _seed_snapshot_dir(source_root)
    raw_batch, m0_dir = _seed_raw_batch_and_m0(source_root)

    # Pytest temp dirs are skipped cleanly during discovery.
    pytest_noise = source_root / "pytest-noise" / "ignored_batch"
    pytest_noise.mkdir(parents=True, exist_ok=True)
    (pytest_noise / "run_summary.json").write_text("{}", encoding="utf-8")

    listed = client.get("/api/v2/rph-p/sources", params={"root": str(source_root)})
    assert listed.status_code == 200
    sources = listed.json()["sources"]
    assert {item["kind"] for item in sources} == {"rphp_snapshot", "rph_batch", "rph_m0_graph"}

    # Register all 3 distinct RPH results in batch mode -> 3 independent native projects.
    reg = client.post(
        "/api/v2/rph-p/register",
        json={"paths": [str(snap_path), str(raw_batch), str(m0_dir)], "mode": "batch"},
    )
    assert reg.status_code == 201, reg.text
    reg_body = reg.json()
    assert reg_body["schema"] == "acp3.rph.register.v1"
    assert reg_body["counts"] == {"created": 3, "updated": 0, "existing": 0}
    proj_ids = [row["project_id"] for row in reg_body["registered"]]
    assert len(set(proj_ids)) == 3

    # Projects exist natively in /api/v1/projects and /api/v2/rph-p/sources annotations.
    listed_projects = client.get("/api/v1/projects").json()["projects"]
    assert set(proj_ids).issubset({p["project_id"] for p in listed_projects})
    relisted = client.get("/api/v2/rph-p/sources", params={"root": str(source_root)}).json()["sources"]
    assert all(len(item["registered_projects"]) == 1 for item in relisted)

    # Idempotent reuse avoids duplicate projects when called again with mode="batch".
    reuse = client.post("/api/v2/rph-p/register", json={"paths": [str(snap_path)], "mode": "batch"})
    assert reuse.status_code == 201
    assert reuse.json()["counts"] == {"created": 0, "updated": 0, "existing": 1}
    assert reuse.json()["primary_project"]["project_id"] == proj_ids[0]

    # Native GET endpoints serve chemical space, depictions, and project-scoped XYZ geometry.
    snap_pid = proj_ids[0]
    rs = client.get(f"/api/v2/projects/{snap_pid}/chemistry/recursive-space")
    assert rs.status_code == 200
    assert rs.json()["projectId"] == snap_pid

    gv2 = client.get(f"/api/v2/projects/{snap_pid}/chemistry/graph-v2?include_depictions=true")
    assert gv2.status_code == 200
    nodes = gv2.json()["nodes"]
    species = [n for n in nodes if n["layer"] == "species"]
    assert len(species) == 3
    with_geom = [n for n in species if (n.get("metadata") or {}).get("initial_guess_geometries")]
    assert len(with_geom) == 1
    gref = with_geom[0]["metadata"]["initial_guess_geometries"][0]["geometry_ref"]
    assert gref == {
        "kind": "project-file",
        "projectId": snap_pid,
        "path": "rph/geometries/sys_a__sp_r1.xyz",
    }
    xyz_resp = client.get(f"/api/v2/projects/{snap_pid}/file", params={"path": gref["path"]})
    assert xyz_resp.status_code == 200
    assert "C 0.0 0.0 0.0" in xyz_resp.json()["content"]


def test_split_per_system_registers_distinct_independent_projects(client: TestClient, tmp_path: Path) -> None:
    snap_path = _seed_snapshot_dir(tmp_path / "rph_sources")
    reg = client.post(
        "/api/v2/rph-p/register",
        json={"path": str(snap_path), "mode": "per_system"},
    )
    assert reg.status_code == 201, reg.text
    rows = reg.json()["registered"]
    assert [row["name"] for row in rows] == ["sys_a", "sys_b"]
    assert len({row["project_id"] for row in rows}) == 2

    sys_a_gv2 = client.get(f"/api/v2/projects/{rows[0]['project_id']}/chemistry/graph-v2").json()
    sys_b_gv2 = client.get(f"/api/v2/projects/{rows[1]['project_id']}/chemistry/graph-v2").json()
    assert [n["label"] for n in sys_a_gv2["nodes"] if n["layer"] == "species"] == ["Reactant A", "Product A"]
    assert [n["label"] for n in sys_b_gv2["nodes"] if n["layer"] == "species"] == ["Reactant B"]
