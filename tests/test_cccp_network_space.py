"""Chemical space must not turn similarity into identity or mirror equivalence."""

from __future__ import annotations

import numpy as np
import pytest

from cccp.analysis.structure.network_space import geometry_space, molecular_space


def molecule(key: str, smiles: str, **kwargs: object) -> dict:
    return dict(id=key, smiles=smiles, charge=0, multiplicity=1, **kwargs)


def test_topological_groups_keep_distinct_ids_and_report_unknowns() -> None:
    rows = [molecule("a", "CCO"), molecule("b", "CCO"), {"id": "unknown", "smiles": "CCO"}]
    result = molecular_space(rows)
    assert result["object_ids"] == ["a", "b"]
    assert result["clusters"][0]["members"] == ["b", "a"]
    assert result["identity_equivalence"] is False
    assert result["excluded"] == [{"id": "unknown", "reason": "unknown_electronic_state"}]
    assert result["analysis_id"] == molecular_space(list(reversed(rows)))["analysis_id"]


def test_ts_and_charge_conflicts_do_not_enter_topology_space() -> None:
    result = molecular_space([molecule("ts", "CCO", role="TS"), molecule("bad", "[NH4+]")])
    assert result["object_ids"] == []
    assert {x["reason"] for x in result["excluded"]} == {
        "transition_state_requires_geometry",
        "charge_conflict",
    }


def geometry(key: str, xyz: list) -> dict:
    return {
        "id": key,
        "species_ref": "species:a",
        "atom_uids": ["a", "b", "c", "d"],
        "symbols": ["C", "N", "O", "F"],
        "charge": 0,
        "multiplicity": 1,
        "coordinates": xyz,
    }


def test_geometry_is_rotation_translation_invariant_but_not_mirror_invariant() -> None:
    points = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 2.0, 0.0], [0.0, 0.0, 3.0]])
    rotated = points @ np.array([[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]) + 8
    reordered = geometry("b", rotated[[2, 0, 3, 1]].tolist())
    reordered["atom_uids"] = ["c", "a", "d", "b"]
    reordered["symbols"] = ["O", "C", "F", "N"]
    mirror = points * [-1, 1, 1]
    result = geometry_space(
        [
            geometry("a", points.tolist()),
            reordered,
            geometry("c", mirror.tolist()),
        ],
        threshold=0.1,
    )
    assert result["distance_matrix"][0][1] < 1e-12
    assert result["distance_matrix"][0][2] > 0.1
    assert len(result["clusters"]) == 2


def test_geometry_rejects_unknown_cohort_and_unmapped_atoms() -> None:
    row = geometry("a", [[0, 0, 0]] * 4)
    other = {**row, "id": "b", "species_ref": "different"}
    with pytest.raises(ValueError, match="incompatible"):
        geometry_space([row, other])
    with pytest.raises(ValueError, match="mapping"):
        geometry_space([{**row, "atom_uids": ["a"] * 4}])
    with pytest.raises(ValueError, match="mapping"):
        geometry_space([{key: value for key, value in row.items() if key != "atom_uids"}])
    with pytest.raises(ValueError, match="mapping"):
        geometry_space([row, {**row, "id": "b", "atom_uids": ["a", "b", "c", "e"]}])
    with pytest.raises(ValueError, match="mapping"):
        geometry_space([row, {**row, "id": "b", "symbols": ["N", "C", "O", "F"]}])
    with pytest.raises(ValueError, match="cohort"):
        geometry_space([row, {**row, "id": "b", "multiplicity": 3}])


def test_invalid_budgets_and_thresholds_fail_without_truncating() -> None:
    with pytest.raises(ValueError, match="unique"):
        molecular_space([molecule("a", "CC"), molecule("a", "CO")])
    with pytest.raises(ValueError, match="threshold"):
        geometry_space([], threshold=float("nan"))
    with pytest.raises(ValueError, match="500"):
        molecular_space([molecule(str(i), "C") for i in range(501)])
    with pytest.raises(ValueError, match="500"):
        geometry_space([geometry(str(i), [[0, 0, 0]] * 4) for i in range(501)])


def test_recursive_chemical_space_four_levels_and_containment() -> None:
    import math
    from cccp.analysis.structure.network_space import recursive_chemical_space

    species = [
        {"id": "sp_a", "smiles": "CC=O", "label": "Acetaldehyde"},
        {"id": "sp_b", "smiles": "C=CC=O", "label": "Acrolein"},
        {"id": "sp_shared", "smiles": "O=C1CCC=C1", "label": "SharedCore"},
        {"id": "sp_c", "smiles": "c1ccccc1C=O", "label": "Benzaldehyde"},
    ]
    reactions = [
        {
            "id": "rxn_1",
            "system_id": "sys_1",
            "label": "Multicomponent Addition",
            "participants": [
                {"entityId": "sp_a", "role": "reactant"},
                {"entityId": "sp_b", "role": "reactant"},
                {"entityId": "sp_shared", "role": "product"},
            ],
            "status": "verified",
        }
    ]
    conformers = [
        {
            "id": "conf_1",
            "species_id": "sp_shared",
            "label": "Conf 1",
            "energy": -300.500,
            "coordinates": [[0.0, 0.0, 0.0], [1.5, 0.0, 0.0], [1.5, 1.4, 0.0]],
        },
        {
            "id": "conf_2",
            "species_id": "sp_shared",
            "label": "Conf 2",
            "energy": -300.495,
            "coordinates": [[0.0, 0.0, 0.0], [1.5, 0.2, 0.0], [1.4, 1.3, 0.5]],
        },
    ]
    systems = [
        {
            "id": "sys_1",
            "label": "System 1",
            "family": "enamine",
            "species_ids": ["sp_a", "sp_b", "sp_shared"],
            "reaction_ids": ["rxn_1"],
            "bond_edits": ["C-C_form"],
            "stage_types": ["addition"],
        },
        {
            "id": "sys_2",
            "label": "System 2",
            "family": "aryl",
            "species_ids": ["sp_shared", "sp_c"],
            "reaction_ids": [],
            "bond_edits": [],
            "stage_types": [],
        },
    ]
    snap = recursive_chemical_space(
        project_id="proj_test",
        species=species,
        reactions=reactions,
        conformers=conformers,
        systems=systems,
    )
    assert snap["schemaVersion"] == "acp.chemical-space.v1"
    by_id = {c["id"]: c for c in snap["clusters"]}
    levels = {c["level"] for c in snap["clusters"]}
    assert levels == {0, 1, 2, 3, 4}

    for c in snap["clusters"]:
        if c["parentId"] and c["level"] < 4:
            p = by_id[c["parentId"]]
            dist = math.hypot(
                c["position"]["x"] - p["position"]["x"],
                c["position"]["y"] - p["position"]["y"],
            )
            assert dist + c["radius"] <= p["radius"] + 1e-6

    shared_views = [c for c in snap["clusters"] if c["level"] == 1 and c["entityRef"] == "sp_shared"]
    assert len(shared_views) == 2
    assert any(conn["kind"] == "shared_species" for conn in snap["connections"])
    assert any(conn["kind"] == "reaction" and len(conn["participantViewIds"]) == 3 for conn in snap["connections"])
