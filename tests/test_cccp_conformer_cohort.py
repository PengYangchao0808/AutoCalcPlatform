"""Geometry analysis preserves the verified cohort and explains exclusions."""

from __future__ import annotations

from dataclasses import replace
from hashlib import sha256

import pytest

from cccp.chemistry.network import StructureMembership
from cccp.chemistry.semantic.conformer_cohort import ResolvedGeometry, analyze_conformer_cohort

ATOMS = {"atom-c": "C", "atom-n": "N", "atom-o": "O", "atom-f": "F"}
POINTS = ("C 0 0 0", "N 1 0 0", "O 0 2 0", "F 0 0 3")


def member(key: str, order: tuple[int, ...] = (0, 1, 2, 3)) -> ResolvedGeometry:
    xyz = "4\nframe\n" + "\n".join(POINTS[i] for i in order) + "\n"
    mapping = list(ATOMS.items())
    return ResolvedGeometry(
        membership=StructureMembership(
            f"membership-{key}", "species", key, f"conformer-{key}", "strict_species", ("ev-1",)
        ),
        source_ref=f"frame-{key}",
        frame_sha256=sha256(xyz.encode()).hexdigest(),
        xyz=xyz,
        role="stable",
        charge=0,
        multiplicity=1,
        stereo_consistent=True,
        atom_mapping=tuple(mapping[i] for i in order),
    )


def analyze(rows: list[ResolvedGeometry]) -> dict:
    return analyze_conformer_cohort(
        rows, species_ref="species", charge=0, multiplicity=1, species_atom_symbols=ATOMS
    )


def test_report_binds_provenance_and_keeps_excluded_structures() -> None:
    invalid = member("invalid")
    bad_xyz = invalid.xyz.replace("C 0 0 0", "C nan 0 0")
    rows = [
        member("a"),
        member("b", (3, 2, 1, 0)),
        replace(member("scan"), role="scan_frame"),
        replace(member("stereo"), stereo_consistent=None),
        replace(member("triplet"), multiplicity=3),
        replace(member("digest"), frame_sha256="0" * 64),
        replace(member("missing-map"), atom_mapping=()),
        replace(member("bad-map"), atom_mapping=(("wrong", "C"), *tuple(ATOMS.items())[1:])),
        replace(invalid, xyz=bad_xyz, frame_sha256=sha256(bad_xyz.encode()).hexdigest()),
    ]
    report = analyze(rows)
    assert report["state"] == "computed"
    assert report["analysis"]["object_ids"] == ["a", "b"]
    assert report["analysis"]["distance_matrix"][0][1] < 1e-12
    assert report["analysis"]["identity_equivalence"] is False
    assert report["inputs"][0]["membership"]["evidence_refs"] == ["ev-1"]
    assert {row["id"]: row["reason"] for row in report["excluded"]} == {
        "bad-map": "incompatible_atom_mapping",
        "digest": "frame_digest_mismatch",
        "invalid": "invalid_xyz",
        "missing-map": "explicit_atom_mapping_required",
        "scan": "stable_geometry_required",
        "stereo": "stereochemistry_unverified_or_incompatible",
        "triplet": "electronic_state_mismatch",
    }
    assert analyze(list(reversed(rows)))["report_id"] == report["report_id"]
    assert (
        analyze([replace(rows[0], source_ref="replacement"), *rows[1:]])["report_id"]
        != report["report_id"]
    )


def test_empty_eligible_set_keeps_evidence_and_never_counts_duplicate_structures() -> None:
    row = member("a")
    weak = replace(row, membership=replace(row.membership, identity_scope="connectivity_only"))
    report = analyze([weak])
    assert report["state"] == "no_eligible_members"
    assert report["analysis"]["clusters"] == []
    assert report["excluded"] == [{"id": "a", "reason": "strict_species_membership_required"}]
    with pytest.raises(ValueError, match="unique structure"):
        analyze([row, replace(row, source_ref="second-task")])
