"""ACP-NEXT contract C — RPH-P projector and read-only routes (2026-12-03).

Contract: ``docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md``
§2/§3.  The fixtures below are hand-written ``rphp.acp-snapshot.v1`` documents
that reproduce the semantics of the four real RPH-P use cases from the design
plan §7:

* ``001``           — one reactant, two generated products, an observed product,
  empty conformers plus a shared initial-guess geometry;
* ``031``           — four paths onto two generated products, an independent
  observed product, ``PRODUCT_MISMATCH`` with the −2H element delta;
* ``032/033``       — one system, two observations, the
  ``den_7ebe89af7bc0`` denominator membership conflict;
* ``oxyallyl_001``  — no steps/pathways; input + observation + diagnostic only.

Tests also pin identity (canonical isomeric SMILES + charge + multiplicity),
observed-product separation, DFT honesty, depiction generation, path-traversal
refusal, structured errors and read-only behaviour.  The real exported snapshot
(highest-fidelity check) is validated when it exists; before the RPH export
lands the case is an explicit ``NOT_VERIFIED`` skip, never a green pass.
"""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

import pytest

from acp.api.rph_p_projection import (
    GRAPH_SCHEMA,
    IDENTITY_SCHEME,
    PROJECTION_SCHEMA,
    SNAPSHOT_SCHEMA,
    RphProjectionError,
    canonical_identity_key,
    project_snapshot,
    render_depiction_svg,
)
from acp.api.rph_p_routes import (
    MAX_SNAPSHOTS,
    RphPError,
    list_snapshots,
    project_snapshot_path,
    resolve_snapshot_path,
)

ROOT = Path(__file__).resolve().parents[1]
REAL_SNAPSHOT = Path(
    r"E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\rph_p_snapshot\snapshot.json"
)

_DIGESTS = {
    "batch.json": "sha256:" + "a" * 64,
    "records.json": "sha256:" + "b" * 64,
}


def _metadata(
    *,
    conformer_status: str = "not_registered",
    key_conformers: list[dict[str, Any]] | None = None,
    dft: dict[str, Any] | None = None,
    initial_guess: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "conformer_status": conformer_status,
        "key_conformers": key_conformers or [],
        "dft": dft or {"status": "not_connected", "label": "DFT 结果尚未接入"},
        "initial_guess_geometries": initial_guess or [],
    }


def _species(
    species_id: str,
    role: str,
    smiles: str,
    formula: str,
    *,
    name: str | None = None,
    charge: int | None = 0,
    multiplicity: int | None = 1,
    canonical: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "id": species_id,
        "role": role,
        "name": name or species_id,
        "smiles": smiles,
        "canonical_isomeric_smiles": smiles if canonical is None else canonical,
        "formula": formula,
        "charge": charge,
        "multiplicity": multiplicity,
        "identity_kind": "molecule_identity",
        "metadata": metadata or _metadata(),
    }


def _system(
    system_id: str,
    *,
    species: list[dict[str, Any]],
    status: str = "READY",
    family: str = "nitrone",
    records: list[str] | None = None,
    steps: list[dict[str, Any]] | None = None,
    paths: list[dict[str, Any]] | None = None,
    observations: list[dict[str, Any]] | None = None,
    geometries: list[dict[str, Any]] | None = None,
    dft: dict[str, Any] | None = None,
    diagnostics: list[dict[str, Any]] | None = None,
    denominators: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "system_id": system_id,
        "records": records or [system_id],
        "family": family,
        "status": status,
        "reference_state": {"hash": "sha256:" + "c" * 64, "label": "参考态"},
        "species": species,
        "steps": steps or [],
        "paths": paths or [],
        "observations": observations or [],
        "geometries": geometries or [],
        "dft": dft or {"status": "not_connected", "label": "DFT 结果尚未接入"},
        "diagnostics": diagnostics or [],
        "denominators": denominators or [],
    }


def _snapshot(*systems: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema": SNAPSHOT_SCHEMA,
        "generated_at": "2026-12-03T10:00:00Z",
        "generator": {"name": "rph-p", "version": "4.0.0", "revision": "abc123"},
        "source": {
            "batch_dir": "batches/real_batch",
            "predict_batch_dir": None,
            "mode": "explain",
            "digests": dict(_DIGESTS),
        },
        "batch": {
            "records": 31,
            "systems": 30,
            "families": {"nitrone": 12, "oxyallyl_4_3": 12},
        },
        "systems": list(systems),
    }


def _use_case_snapshot() -> dict[str, Any]:
    """The four design-plan §7 use cases in one contract-B snapshot."""
    use_001 = _system(
        "real_nitrone_001",
        species=[
            _species("sp_r1", "reactant", "C=CC", "C3H6"),
            _species("sp_p1", "product", "C1CC1", "C3H6"),
            _species("sp_p2", "product", "C1CCO1", "C3H6O"),
            # Same canonical isomeric SMILES as sp_p2: must stay a separate ball.
            _species("sp_obs1", "observed_product", "C1CCO1", "C3H6O"),
        ],
        steps=[
            {
                "id": "step_1",
                "label": "[3+2]",
                "species_refs": ["sp_r1", "sp_p1", "sp_p2"],
                "claim_status": "not_evaluated",
            }
        ],
        paths=[
            {"id": "path_a", "label": "Site a", "status": "READY", "notes": []},
        ],
        observations=[
            {
                "id": "obs_1",
                "label": "实验观测",
                "product_species_refs": ["sp_obs1"],
                "comparison": "connectivity",
            }
        ],
        geometries=[
            {
                "owner": "sp_r1",
                "kind": "initial_guess",
                "asset_id": "asset_ig_001",
                "conformer_id": None,
                "xyz_file": "geometries/ig_001.xyz",
                "geometry_sha256": "a" * 64,
                "method": "GFN2-xTB",
                "status": "available",
                "evidence_kind": "real",
                "provenance": {"record": "real_nitrone_001", "pointer": "S2"},
            }
        ],
    )

    product_a = _species("sp_31_p1", "product", "CC1(O)CC1", "C4H8O")
    product_b = _species("sp_31_p2", "product", "CC1CC1O", "C4H8O")
    observed_31 = _species(
        "sp_31_obs", "observed_product", "CC1(O)CC1", "C4H8O"
    )
    use_031 = _system(
        "real_nitrone_031",
        status="REVIEW_REQUIRED",
        species=[
            _species("sp_31_r1", "reactant", "CC(=O)C", "C3H6O"),
            product_a,
            product_b,
            observed_31,
        ],
        steps=[
            {
                "id": f"step_{index}",
                "label": f"path {index}",
                "species_refs": ["sp_31_r1", product["id"]],
                "claim_status": "not_evaluated",
            }
            for index, product in enumerate((product_a, product_b, product_a, product_b), start=1)
        ],
        paths=[
            {"id": f"path_{index}", "label": f"Site {index}", "status": "REVIEW_REQUIRED"}
            for index in range(4)
        ],
        observations=[
            {
                "id": "obs_31",
                "label": "实验观测",
                "product_species_refs": ["sp_31_obs"],
                "comparison": "mismatch",
            }
        ],
        diagnostics=[
            {
                "code": "PRODUCT_MISMATCH",
                "severity": "error",
                "message": (
                    "the observed product does not close the reactant stoichiometry; "
                    "observed −2H element difference"
                ),
                "record": "real_nitrone_031",
                "pointer": "/systems/1/diagnostics/0",
                "evidence": {
                    "element_delta": {"H": -2},
                    "reactant_elements": {"C": 3, "H": 6, "O": 1},
                },
            }
        ],
    )

    observed_032 = _species(
        "sp_32_obs", "observed_product", "C[C@H](O)CC", "C4H10O"
    )
    observed_033 = _species(
        "sp_33_obs", "observed_product", "C[C@@H](O)CC", "C4H10O"
    )
    use_032_033 = _system(
        "real_nitrone_032_033",
        records=["real_nitrone_032", "real_nitrone_033"],
        species=[
            _species("sp_32_r1", "reactant", "CCC(C)=O", "C4H8O"),
            _species("sp_32_p1", "product", "CCC(C)O", "C4H10O"),
            observed_032,
            observed_033,
        ],
        steps=[
            {
                "id": "step_re",
                "label": "re face",
                "species_refs": ["sp_32_r1", "sp_32_p1"],
                "claim_status": "not_evaluated",
            },
            {
                "id": "step_si",
                "label": "si face",
                "species_refs": ["sp_32_r1", "sp_32_p1"],
                "claim_status": "not_evaluated",
            },
        ],
        paths=[
            {"id": "path_re", "label": "re", "status": "READY"},
            {"id": "path_si", "label": "si", "status": "READY"},
        ],
        observations=[
            {
                "id": "obs_032",
                "label": "record 032",
                "product_species_refs": ["sp_32_obs"],
                "comparison": "match",
            },
            {
                "id": "obs_033",
                "label": "record 033",
                "product_species_refs": ["sp_33_obs"],
                "comparison": "connectivity",
            },
        ],
        denominators=[
            {
                "id": "den_7ebe89af7bc0",
                "members": ["path_re", "path_si"],
                "conflict": True,
            }
        ],
    )

    use_oxyallyl = _system(
        "real_oxyallyl_001",
        family="oxyallyl_4_3",
        status="UNSUPPORTED",
        species=[
            _species("sp_ox_r1", "reactant", "C=C(C)[O-]", "C4H7O", charge=-1),
            _species("sp_ox_obs", "observed_product", "CC(=O)C", "C3H6O"),
        ],
        observations=[
            {
                "id": "obs_ox",
                "label": "实验观测",
                "product_species_refs": ["sp_ox_obs"],
                "comparison": "unknown",
            }
        ],
        diagnostics=[
            {
                "code": "MISSING_ROLE",
                "severity": "error",
                "message": "required species role 'dipolarophile' is absent",
                "record": "real_oxyallyl_001",
                "pointer": "/roles",
            }
        ],
    )

    return _snapshot(use_001, use_031, use_032_033, use_oxyallyl)


def _project(snapshot: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
    return project_snapshot(
        snapshot,
        snapshot_id=kwargs.pop("snapshot_id", "snap0001"),
        snapshot_path=kwargs.pop("snapshot_path", r"D:\rph\snapshot.json"),
        **kwargs,
    )


def _nodes(projection: dict[str, Any], layer: str) -> list[dict[str, Any]]:
    return [node for node in projection["graph"]["nodes"] if node["layer"] == layer]


def _system_view(projection: dict[str, Any], system_id: str) -> dict[str, Any]:
    for system in projection["systems"]:
        if system["system_id"] == system_id:
            return system
    raise AssertionError(f"system {system_id} missing")


def _species_node(projection: dict[str, Any], label: str) -> dict[str, Any]:
    for node in _nodes(projection, "species"):
        if node["label"] == label:
            return node
    raise AssertionError(f"species node {label!r} missing")


# ── schema + snapshot identity ──────────────────────────────────────────────


def test_projection_schema_and_snapshot_block() -> None:
    projection = _project(_use_case_snapshot())
    assert projection["schema"] == PROJECTION_SCHEMA
    assert projection["snapshot"] == {
        "id": "snap0001",
        "path": r"D:\rph\snapshot.json",
        "digests": _DIGESTS,
        "batch": {
            "records": 31,
            "systems": 30,
            "families": {"nitrone": 12, "oxyallyl_4_3": 12},
        },
    }
    assert projection["graph"]["schema"] == GRAPH_SCHEMA
    assert projection["graph"]["project_id"] == "rph-p:snap0001"
    assert projection["graph"]["truncated"] is False
    assert projection["graph"]["next_cursor"] is None


def test_graph_shape_is_renderable_v2() -> None:
    projection = _project(_use_case_snapshot())
    graph = projection["graph"]
    assert set(graph["counts"]) >= {
        "species",
        "structures",
        "transition_states",
        "task_attempts",
        "edges",
    }
    for node in graph["nodes"]:
        assert {
            "node_id",
            "layer",
            "label",
            "identity_kind",
            "molecule_identity_key",
            "structure_checksum",
            "revision",
            "claim_status",
            "task_ref",
            "metadata",
        } <= set(node)
    for edge in graph["edges"]:
        assert {"edge_id", "relation", "from", "to", "label", "evidence_ref"} <= set(edge)
        assert edge["relation"] == "reaction_participant"


def test_snapshot_schema_is_enforced() -> None:
    snapshot = _use_case_snapshot()
    snapshot["schema"] = "rphp.acp-snapshot.v0"
    with pytest.raises(RphProjectionError) as caught:
        _project(snapshot)
    assert caught.value.code == "snapshot_schema_unsupported"


# ── identity ────────────────────────────────────────────────────────────────


def _identity_snapshot(species: list[dict[str, Any]]) -> dict[str, Any]:
    return _snapshot(
        _system("sys_a", species=species),
        _system(
            "sys_b",
            species=[
                _species("sp_dup", "product", "C1CC1", "C3H6"),
            ],
        ),
    )


def test_identity_groups_by_canonical_smiles_charge_multiplicity() -> None:
    snapshot = _identity_snapshot(
        [
            _species("sp_r", "reactant", "C=CC", "C3H6"),
            _species("sp_p", "product", "C1CC1", "C3H6"),
        ]
    )
    projection = _project(snapshot)
    species = _nodes(projection, "species")
    # sys_b's product repeats sys_a's product identity → one ball.
    assert len(species) == 2
    shared = [node for node in species if node["label"] in ("sp_p", "sp_dup")]
    assert len(shared) == 1
    assert shared[0]["metadata"]["systems"] == ["sys_a", "sys_b"]
    assert shared[0]["metadata"]["rph_species_ids"] == ["sp_dup", "sp_p"]
    assert shared[0]["metadata"]["identity_kind"] == "molecule_identity"
    assert shared[0]["metadata"]["identity_scheme"] == IDENTITY_SCHEME


def test_stereochemistry_and_charge_never_merge() -> None:
    snapshot = _identity_snapshot(
        [
            _species("sp_r_1", "product", "C[C@H](O)CC", "C4H10O"),
            _species("sp_r_2", "product", "C[C@@H](O)CC", "C4H10O"),
            _species("sp_charged", "product", "C[NH3+]", "CH6N", charge=1),
            _species("sp_neutral", "product", "CN", "CH5N", charge=0),
        ]
    )
    projection = _project(snapshot)
    labels = {node["label"] for node in _nodes(projection, "species")}
    assert {"sp_r_1", "sp_r_2", "sp_charged", "sp_neutral"} <= labels


def test_observed_product_is_never_merged_with_a_generated_product() -> None:
    snapshot = _snapshot(
        _system(
            "sys_obs",
            species=[
                _species("sp_gen", "product", "C1CC1", "C3H6"),
                _species("sp_obs", "observed_product", "C1CC1", "C3H6"),
            ],
            steps=[
                {
                    "id": "step_1",
                    "label": "[3+2]",
                    "species_refs": ["sp_gen"],
                    "claim_status": "not_evaluated",
                }
            ],
        )
    )
    projection = _project(snapshot)
    species = _nodes(projection, "species")
    assert len(species) == 2
    generated = [node for node in species if not node["metadata"]["observed_product"]]
    observed = [node for node in species if node["metadata"]["observed_product"]]
    assert len(generated) == len(observed) == 1
    assert observed[0]["metadata"]["role"] == "observed_product"
    observed_node_id = observed[0]["node_id"]
    assert all(
        observed_node_id not in (edge["from"], edge["to"])
        for edge in projection["graph"]["edges"]
    )


def test_identity_key_payload_includes_charge_and_multiplicity() -> None:
    neutral = canonical_identity_key("CCO", 0, 1)
    charged = canonical_identity_key("CCO", 1, 1)
    unknown_multiplicity = canonical_identity_key("CCO", 0, None)
    assert neutral and charged and unknown_multiplicity
    assert len({neutral, charged, unknown_multiplicity}) == 3
    assert canonical_identity_key("", 0, 1) is None
    assert neutral.startswith("rph_species_")


def test_unidentified_species_are_kept_separate() -> None:
    snapshot = _snapshot(
        _system(
            "sys_x",
            species=[
                _species(
                    "sp_bad_1",
                    "reactant",
                    "not_a_smiles",
                    "C2H4",
                    canonical="",
                ),
                _species(
                    "sp_bad_2",
                    "reactant",
                    "not_a_smiles",
                    "C2H4",
                    canonical="",
                ),
            ],
        )
    )
    projection = _project(snapshot)
    species = _nodes(projection, "species")
    assert len(species) == 2
    assert all(node["metadata"]["identity_kind"] == "unidentified" for node in species)
    assert all(node["molecule_identity_key"] is None for node in species)


# ── the four real use cases ─────────────────────────────────────────────────


def test_001_two_generated_products_and_empty_conformers() -> None:
    projection = _project(_use_case_snapshot())
    system = _system_view(projection, "real_nitrone_001")
    species = {
        node["node_id"]: node for node in _nodes(projection, "species")
    }
    system_species = [species[node_id] for node_id in system["species_node_ids"]]
    generated = [
        node for node in system_species if node["label"] in ("sp_p1", "sp_p2")
    ]
    assert len(generated) == 2
    observed = [
        node for node in system_species if node["metadata"]["role"] == "observed_product"
    ]
    assert len(observed) == 1
    # Contract A: empty conformers, initial_guess only in its own field.
    for node in generated:
        assert node["metadata"]["conformer_status"] == "not_registered"
        assert node["metadata"]["key_conformers"] == []
    reactant = _species_node(projection, "sp_r1")
    assert reactant["metadata"]["conformer_status"] == "not_registered"
    assert reactant["metadata"]["key_conformers"] == []
    assert reactant["metadata"]["initial_guess_geometries"] == [
        {
            "geometry_ref": "geometries/ig_001.xyz",
            "label": "asset_ig_001",
            "source": "RPH-P initial_guess",
            "status": "available",
        }
    ]
    observation = system["observations"][0]
    assert observation["comparison"] == "connectivity"
    assert observation["product_node_ids"] == [observed[0]["node_id"]]


def test_031_paths_and_observed_product_are_independent() -> None:
    projection = _project(_use_case_snapshot())
    species = _nodes(projection, "species")
    generated_products = [
        node
        for node in species
        if node["label"] in ("sp_31_p1", "sp_31_p2")
    ]
    assert len(generated_products) == 2
    observed = [
        node for node in species if node["label"] == "sp_31_obs"
    ]
    assert len(observed) == 1
    # Same canonical as sp_31_p1 but a distinct ball (observed namespace).
    assert observed[0]["node_id"] != generated_products[0]["node_id"]
    # Four paths → four step nodes and their participant edges.
    steps = [
        node
        for node in _nodes(projection, "reaction_step")
        if node["metadata"]["system_id"] == "real_nitrone_031"
    ]
    assert len(steps) == 4
    assert len(_system_view(projection, "real_nitrone_031")["paths"]) == 4


def test_031_product_mismatch_and_element_delta_are_preserved() -> None:
    projection = _project(_use_case_snapshot())
    system = _system_view(projection, "real_nitrone_031")
    mismatch = [
        diagnostic
        for diagnostic in system["diagnostics"]
        if diagnostic["code"] == "PRODUCT_MISMATCH"
    ]
    assert len(mismatch) == 1
    assert mismatch[0]["evidence"]["element_delta"] == {"H": -2}
    assert "−2H" in mismatch[0]["message"]
    assert mismatch[0]["severity"] == "error"
    # Top-level diagnostics preserve the same evidence, not just the code.
    top_level = [
        diagnostic
        for diagnostic in projection["diagnostics"]
        if diagnostic["code"] == "PRODUCT_MISMATCH"
    ]
    assert top_level and top_level[0]["evidence"]["element_delta"] == {"H": -2}


def test_032_033_denominator_conflict_and_two_observations_are_preserved() -> None:
    projection = _project(_use_case_snapshot())
    system = _system_view(projection, "real_nitrone_032_033")
    assert system["records"] == ["real_nitrone_032", "real_nitrone_033"]
    assert len(system["observations"]) == 2
    denominator = system["denominators"][0]
    assert denominator["id"] == "den_7ebe89af7bc0"
    assert denominator["conflict"] is True
    assert denominator["members"] == ["path_re", "path_si"]
    # Two observed products with the same formula stay distinct balls.
    observed = [
        node
        for node in _nodes(projection, "species")
        if node["metadata"]["observed_product"]
    ]
    same_formula = [node for node in observed if node["metadata"]["formula"] == "C4H10O"]
    assert len(same_formula) >= 2


def test_oxyallyl_system_without_steps_does_not_fabricate_edges() -> None:
    projection = _project(_use_case_snapshot())
    system = _system_view(projection, "real_oxyallyl_001")
    assert system["step_node_ids"] == []
    assert system["paths"] == []
    species_ids = {
        node["node_id"] for node in _nodes(projection, "species")
    }
    assert set(system["species_node_ids"]) <= species_ids
    for edge in projection["graph"]["edges"]:
        assert not edge["from"].startswith("rph_step:real_oxyallyl_001")
        assert not edge["to"].startswith("rph_step:real_oxyallyl_001")
    assert any(
        diagnostic["code"] == "MISSING_ROLE" for diagnostic in system["diagnostics"]
    )


def test_dft_status_is_honest_and_closed() -> None:
    projection = _project(_use_case_snapshot())
    for node in _nodes(projection, "species"):
        assert node["metadata"]["dft"]["status"] in {
            "not_connected",
            "not_planned",
            "not_computed",
            "failed",
            "partial",
            "synthetic",
            "available",
        }
    # 001 declares no DFT: the explicit "not connected" label is shown.
    reactant = _species_node(projection, "sp_r1")
    assert reactant["metadata"]["dft"] == {
        "status": "not_connected",
        "label": "DFT 结果尚未接入",
    }


def test_system_dft_not_computed_is_projected_verbatim() -> None:
    snapshot = _snapshot(
        _system(
            "sys_dft",
            species=[_species("sp_a", "reactant", "CCO", "C2H6O")],
            dft={"status": "not_computed", "label": "S3 未计算"},
        )
    )
    node = _nodes(_project(snapshot), "species")[0]
    assert node["metadata"]["dft"] == {"status": "not_computed", "label": "S3 未计算"}


def test_system_with_declared_conformer_geometry_is_available() -> None:
    snapshot = _snapshot(
        _system(
            "sys_conf",
            species=[
                _species(
                    "sp_conf",
                    "product",
                    "C1CC1",
                    "C3H6",
                    metadata=_metadata(conformer_status="available"),
                )
            ],
            geometries=[
                {
                    "owner": "sp_conf",
                    "kind": "conformer",
                    "asset_id": "asset_conf_1",
                    "conformer_id": "conf_0001",
                    "xyz_file": "geometries/conf_0001.xyz",
                    "geometry_sha256": "d" * 64,
                    "method": "GFN2-xTB",
                    "status": "available",
                    "evidence_kind": "real",
                    "provenance": {},
                }
            ],
        )
    )
    node = _nodes(_project(snapshot), "species")[0]
    assert node["metadata"]["conformer_status"] == "available"
    assert len(node["metadata"]["key_conformers"]) == 1
    row = node["metadata"]["key_conformers"][0]
    assert row["geometry_ref"] == "geometries/conf_0001.xyz"
    assert row["rank"] is None
    assert row["selection_reason"] == "RPH-P source order"


# ── depictions ──────────────────────────────────────────────────────────────


def test_every_identified_species_gets_an_rdkit_svg_depiction() -> None:
    projection = _project(_use_case_snapshot())
    depictions = projection["depictions"]
    for node in _nodes(projection, "species"):
        if node["metadata"]["identity_kind"] != "molecule_identity":
            continue
        assert node["node_id"] in depictions
        svg = depictions[node["node_id"]]
        assert svg.startswith("<svg")
        assert "http://www.w3.org/2000/svg" in svg
        assert "<path" in svg


def test_depiction_is_deterministic() -> None:
    first, failure = render_depiction_svg("C1CC1")
    second, failure_2 = render_depiction_svg("C1CC1")
    assert failure is None and failure_2 is None
    assert first == second


def test_failed_depiction_is_a_diagnostic_not_a_silent_omission() -> None:
    snapshot = _snapshot(
        _system(
            "sys_bad",
            species=[
                _species(
                    "sp_bad",
                    "reactant",
                    "definitely not a smiles!!",
                    "C2H4",
                    canonical="",
                ),
                _species(
                    "sp_bad_canonical",
                    "reactant",
                    "CCO",
                    "C2H6O",
                    canonical="also not a smiles",
                ),
            ],
        )
    )
    projection = _project(snapshot)
    nodes = _nodes(projection, "species")
    assert len(nodes) == 2
    assert all(node["node_id"] not in projection["depictions"] for node in nodes)
    codes = {diagnostic["code"] for diagnostic in projection["diagnostics"]}
    assert "DEPICTION_SMILES_MISSING" in codes
    assert "DEPICTION_FAILED" in codes


# ── purity ──────────────────────────────────────────────────────────────────


def test_projection_does_not_mutate_the_snapshot() -> None:
    snapshot = _use_case_snapshot()
    before = copy.deepcopy(snapshot)
    _project(snapshot)
    assert snapshot == before


# ── routes: path safety, listing, structured errors ─────────────────────────


def _write_snapshot(directory: Path, snapshot: dict[str, Any]) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "snapshot.json"
    path.write_text(json.dumps(snapshot), encoding="utf-8")
    return path


def test_route_projects_a_real_file_read_only(tmp_path: Path) -> None:
    directory = tmp_path / "batch_001"
    path = _write_snapshot(directory, _use_case_snapshot())
    before = {
        item: item.stat().st_mtime_ns for item in tmp_path.rglob("*") if item.is_file()
    }
    projection = project_snapshot_path(str(path))
    after = {
        item: item.stat().st_mtime_ns for item in tmp_path.rglob("*") if item.is_file()
    }
    assert projection["schema"] == PROJECTION_SCHEMA
    assert projection["snapshot"]["id"] == hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    assert projection["snapshot"]["path"] == str(path.resolve())
    assert before == after, "projection must not write or rewrite files"


@pytest.mark.parametrize(
    "path",
    [
        "relative/snapshot.json",
        "snapshot.json",
        "C:/tmp/../snapshot.json",
        r"C:\tmp\..\snapshot.json",
        "C:/tmp/other.json",
        "",
    ],
)
def test_route_rejects_path_traversal_and_wrong_filenames(path: str) -> None:
    with pytest.raises(RphPError) as caught:
        resolve_snapshot_path(path)
    assert caught.value.code == "snapshot_path_invalid"
    assert caught.value.status_code == 400


def test_route_missing_snapshot_is_structured_404(tmp_path: Path) -> None:
    with pytest.raises(RphPError) as caught:
        resolve_snapshot_path(str(tmp_path / "missing" / "snapshot.json"))
    assert caught.value.code == "snapshot_not_found"
    assert caught.value.status_code == 404


def test_route_invalid_json_is_structured(tmp_path: Path) -> None:
    path = tmp_path / "snapshot.json"
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(RphPError) as caught:
        project_snapshot_path(str(path))
    assert caught.value.code == "snapshot_json_invalid"
    assert caught.value.status_code == 422


def test_route_wrong_schema_is_structured(tmp_path: Path) -> None:
    path = tmp_path / "snapshot.json"
    path.write_text(json.dumps({"schema": "other.v1"}), encoding="utf-8")
    with pytest.raises(RphPError) as caught:
        project_snapshot_path(str(path))
    assert caught.value.code == "snapshot_schema_unsupported"


def test_list_snapshots_is_bounded_and_relative_to_the_root(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, _use_case_snapshot())
    other = _use_case_snapshot()
    other["batch"]["records"] = 12
    _write_snapshot(tmp_path / "nested", other)
    (tmp_path / "ignored.json").write_text("{}", encoding="utf-8")
    listed = list_snapshots(str(tmp_path))
    assert len(listed["snapshots"]) == 2
    for item in listed["snapshots"]:
        assert set(item) == {"id", "path", "generated_at", "batch"}
        assert item["batch"]["records"] in (31, 12)
        assert item["id"] and len(item["id"]) == 16
        assert Path(item["path"]).name == "snapshot.json"
    assert len({item["id"] for item in listed["snapshots"]}) == 2
    assert {Path(item["path"]).parent.resolve() for item in listed["snapshots"]} == {
        tmp_path.resolve(),
        (tmp_path / "nested").resolve(),
    }
    assert MAX_SNAPSHOTS >= 2


def test_list_snapshots_rejects_relative_or_missing_roots(tmp_path: Path) -> None:
    with pytest.raises(RphPError) as relative:
        list_snapshots("relative/root")
    assert relative.value.code == "snapshots_root_invalid"
    with pytest.raises(RphPError) as missing:
        list_snapshots(str(tmp_path / "does-not-exist"))
    assert missing.value.code == "snapshots_root_not_found"
    file_root = tmp_path / "a_file"
    file_root.write_text("x", encoding="utf-8")
    with pytest.raises(RphPError) as not_directory:
        list_snapshots(str(file_root))
    assert not_directory.value.code == "snapshots_root_invalid"


def test_routes_are_registered_and_read_only_in_server() -> None:
    source = (ROOT / "src/acp/api/server.py").read_text(encoding="utf-8")
    assert "from acp.api.rph_p_routes import router as rph_p_router" in source
    assert 'app.include_router(rph_p_router, prefix="/api/v2")' in source


# ── real exported snapshot (highest fidelity, explicit NOT_VERIFIED) ────────


def test_real_rph_p_snapshot_if_exported() -> None:
    if not REAL_SNAPSHOT.is_file():
        pytest.skip(
            "NOT_VERIFIED: the real RPH-P export (rph-p export-acp, T4) has not "
            f"produced {REAL_SNAPSHOT} yet"
        )
    projection = project_snapshot_path(str(REAL_SNAPSHOT))
    assert projection["schema"] == PROJECTION_SCHEMA
    batch = projection["snapshot"]["batch"]
    assert batch["records"] == 31
    assert batch["systems"] == 30
    assert len(projection["systems"]) == 30
    codes = {diagnostic["code"] for diagnostic in projection["diagnostics"]}
    assert "PRODUCT_MISMATCH" in codes
    system_ids = {system["system_id"] for system in projection["systems"]}
    assert "real_nitrone_031" in system_ids
    assert "real_oxyallyl_001" in system_ids
