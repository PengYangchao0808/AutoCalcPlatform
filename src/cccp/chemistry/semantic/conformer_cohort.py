"""Assemble an explainable geometry report from resolved network evidence."""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
from typing import Any, Literal

from cccp.analysis.identity import identity_fingerprint
from cccp.analysis.structure.network_space import (
    MAX_OBJECTS,
    geometry_record,
    geometry_space,
)
from cccp.chemistry.network import StructureMembership
from cccp.io.xyz_validation import SingleFrameXyzError, parse_single_frame_xyz

__all__ = ["COHORT_REPORT_SCHEMA", "ResolvedGeometry", "analyze_conformer_cohort"]

COHORT_REPORT_SCHEMA = "acp3.chemistry.conformer-analysis.v1"
MAX_COHORT_ATOM_SAMPLES = 100_000


@dataclass(frozen=True)
class ResolvedGeometry:
    """Input from a trusted resolver, with a mapping bound to the frame bytes.

    The resolver must establish the role, membership and stereochemical
    assessment from evidence. This is an internal value, not an HTTP payload.
    """

    membership: StructureMembership
    source_ref: str
    frame_sha256: str
    xyz: str
    role: Literal["stable", "scan_frame", "transition_state", "unknown"]
    charge: int | None
    multiplicity: int | None
    stereo_consistent: bool | None
    atom_mapping: tuple[tuple[str, str], ...] = ()


def analyze_conformer_cohort(
    members: list[ResolvedGeometry],
    *,
    species_ref: str,
    charge: int,
    multiplicity: int,
    species_atom_symbols: dict[str, str],
    threshold: float = 0.5,
) -> dict[str, Any]:
    """Compare one evidenced cohort and retain excluded structure references."""
    if (
        not species_ref
        or type(charge) is not int
        or type(multiplicity) is not int
        or multiplicity < 1
    ):
        raise ValueError("known cohort species and electronic state required")
    if len(members) > MAX_OBJECTS:
        raise ValueError(f"cohort exceeds the {MAX_OBJECTS}-object budget")
    if not species_atom_symbols or any(not uid.strip() for uid in species_atom_symbols):
        raise ValueError("verified species atom mapping required")
    if len(members) * len(species_atom_symbols) > MAX_COHORT_ATOM_SAMPLES:
        raise ValueError("cohort atom sample budget exceeded")
    ordered = sorted(members, key=lambda row: row.membership.structure_ref)
    if len({row.membership.structure_ref for row in ordered}) != len(ordered):
        raise ValueError("cohort requires unique structure references")

    records = []
    inputs = []
    excluded = []
    for member in ordered:
        membership = member.membership
        mapping = dict(member.atom_mapping)
        reason = None
        if member.role != "stable":
            reason = "stable_geometry_required"
        elif membership.identity_scope != "strict_species" or membership.species_ref != species_ref:
            reason = "strict_species_membership_required"
        elif (
            type(member.charge) is not int
            or type(member.multiplicity) is not int
            or (member.charge, member.multiplicity) != (charge, multiplicity)
        ):
            reason = "electronic_state_mismatch"
        elif member.stereo_consistent is not True:
            reason = "stereochemistry_unverified_or_incompatible"
        elif (
            not member.source_ref or sha256(member.xyz.encode()).hexdigest() != member.frame_sha256
        ):
            reason = "frame_digest_mismatch"
        elif (
            not mapping
            or len(mapping) != len(member.atom_mapping)
            or any(not uid.strip() for uid in mapping)
        ):
            reason = "explicit_atom_mapping_required"
        elif mapping != species_atom_symbols:
            reason = "incompatible_atom_mapping"
        else:
            try:
                coordinates, symbols = parse_single_frame_xyz(member.xyz)
            except SingleFrameXyzError:
                reason = "invalid_xyz"
            else:
                if tuple(symbols) != tuple(symbol for _, symbol in member.atom_mapping):
                    reason = "mapping_does_not_cover_xyz"
                else:
                    records.append(
                        geometry_record(
                            record_id=membership.structure_ref,
                            species_ref=species_ref,
                            charge=charge,
                            multiplicity=multiplicity,
                            atom_uids=list(mapping),
                            symbols=symbols,
                            positions=coordinates,
                        )
                    )
        inputs.append(
            {
                "membership": membership.to_dict(),
                "source_ref": member.source_ref,
                "frame_sha256": member.frame_sha256,
                "role": member.role,
                "charge": member.charge,
                "multiplicity": member.multiplicity,
                "stereo_consistent": member.stereo_consistent,
                "mapping_digest": identity_fingerprint(member.atom_mapping),
            }
        )
        if reason:
            excluded.append({"id": membership.structure_ref, "reason": reason})

    from numpy import __version__ as numpy_version
    from scipy import __version__ as scipy_version

    analysis = geometry_space(records, threshold=threshold)
    report = {
        "schema": COHORT_REPORT_SCHEMA,
        "cohort": {
            "species_ref": species_ref,
            "charge": charge,
            "multiplicity": multiplicity,
            "atom_mapping_digest": identity_fingerprint(species_atom_symbols),
        },
        "state": "computed" if records else "no_eligible_members",
        "inputs": inputs,
        "excluded": excluded,
        "atom_mapping_policy": "explicit_uid_no_symmetry_permutations",
        "dependencies": {"numpy": numpy_version, "scipy": scipy_version},
        "analysis": analysis,
    }
    return {**report, "report_id": identity_fingerprint(report)}
