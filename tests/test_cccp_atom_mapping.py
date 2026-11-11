"""Trusted frame↔species atom mapping: resolve only what the evidence forces."""

from __future__ import annotations

from hashlib import sha256

import pytest

from cccp.chemistry.network import StructureMembership
from cccp.chemistry.semantic.atom_mapping import (
    REFUSAL_REASONS,
    RULE_REGISTERED_ORDER,
    resolve_atom_mapping,
)
from cccp.chemistry.semantic.conformer_cohort import ResolvedGeometry, analyze_conformer_cohort

ATOMS = (("atom-c", "C"), ("atom-n", "N"), ("atom-o", "O"))


def test_identical_element_order_resolves_to_the_registered_mapping() -> None:
    resolution = resolve_atom_mapping(frame_symbols=("C", "N", "O"), species_atoms=ATOMS)
    assert resolution.resolved is True
    assert resolution.rule == RULE_REGISTERED_ORDER
    assert resolution.reason is None
    assert resolution.mapping == ATOMS
    assert resolution.ordered_match is True and resolution.multiset_match is True
    assert resolution.to_dict()["atom_count"] == 3


def test_a_permuted_frame_is_refused_instead_of_guessed() -> None:
    # Same composition, different order: a permutation exists but is not evidence.
    resolution = resolve_atom_mapping(frame_symbols=("O", "N", "C"), species_atoms=ATOMS)
    assert resolution.resolved is False
    assert resolution.reason == "element_order_differs"
    assert resolution.mapping == ()
    assert resolution.multiset_match is True and resolution.ordered_match is False


def test_count_and_composition_mismatches_are_distinct_refusals() -> None:
    assert resolve_atom_mapping(
        frame_symbols=("C", "N"), species_atoms=ATOMS
    ).reason == "atom_count_mismatch"
    assert resolve_atom_mapping(
        frame_symbols=("C", "N", "S"), species_atoms=ATOMS
    ).reason == "element_composition_mismatch"


def test_an_unverified_species_mapping_is_refused() -> None:
    assert resolve_atom_mapping(frame_symbols=("C",), species_atoms=()).reason == (
        "unverified_species_mapping"
    )
    assert resolve_atom_mapping(
        frame_symbols=("C",), species_atoms=(("", "C"),)
    ).reason == "unverified_species_mapping"
    assert resolve_atom_mapping(
        frame_symbols=("C",), species_atoms=(("atom-c", ""),)
    ).reason == "unverified_species_mapping"
    for reason in (
        "unverified_species_mapping",
        "atom_count_mismatch",
        "element_composition_mismatch",
        "element_order_differs",
    ):
        assert reason in REFUSAL_REASONS


def _member(key: str, mapping: tuple[tuple[str, str], ...], offset: float) -> ResolvedGeometry:
    points = [f"C 0 0 0", f"N {1 + offset} 0 0", f"O 0 {2 + offset} 0"]
    xyz = "3\nframe\n" + "\n".join(points) + "\n"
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
        atom_mapping=mapping,
    )


def test_a_resolved_mapping_is_accepted_by_the_cohort() -> None:
    resolution = resolve_atom_mapping(frame_symbols=("C", "N", "O"), species_atoms=ATOMS)
    report = analyze_conformer_cohort(
        [_member("a", resolution.mapping, 0.0), _member("b", resolution.mapping, 0.1)],
        species_ref="species",
        charge=0,
        multiplicity=1,
        species_atom_symbols=dict(ATOMS),
    )
    assert report["state"] == "computed"
    assert report["excluded"] == []
    assert report["analysis"]["object_ids"] == ["a", "b"]


def test_a_refused_mapping_leaves_the_frame_excluded() -> None:
    refused = resolve_atom_mapping(frame_symbols=("O", "N", "C"), species_atoms=ATOMS)
    report = analyze_conformer_cohort(
        [_member("a", (), 0.0), _member("b", refused.mapping, 0.1)],
        species_ref="species",
        charge=0,
        multiplicity=1,
        species_atom_symbols=dict(ATOMS),
    )
    reasons = {row["id"]: row["reason"] for row in report["excluded"]}
    assert reasons == {"a": "explicit_atom_mapping_required", "b": "explicit_atom_mapping_required"}
