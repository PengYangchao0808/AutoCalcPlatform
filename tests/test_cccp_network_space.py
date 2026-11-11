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
