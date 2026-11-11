"""Candidate scientific network contracts; no platform or display identities.

This profile preserves declarations and references. It does not establish
species equivalence, validate cited evidence, or compile an execution DAG.
The existing ReactionIR and ComparisonConditions remain their sole authorities.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from cccp.analysis.research._common import (
    SchemaViolationError,
    reject_unknown_keys,
    require_int,
    require_keys,
    require_mapping,
    require_sequence,
    require_string,
)
from cccp.analysis.research.question import CLAIM_STATUSES, ComparisonConditions
from cccp.chemistry.ir.codec import reaction_ir_from_dict, reaction_ir_to_dict
from cccp.chemistry.ir.reaction import ReactionIR
from cccp.chemistry.ir.unknown import Unknown

__all__ = [
    "NETWORK_SCIENCE_SCHEMA",
    "NETWORK_DIRECTIONS",
    "IDENTITY_SCOPES",
    "ClaimReference",
    "StructureMembership",
    "NetworkStep",
    "NetworkScience",
    "parse_network_conditions",
]

NETWORK_SCIENCE_SCHEMA = "acp3.chemistry.network-science.v1"
NETWORK_DIRECTIONS = ("unspecified", "forward", "reverse", "reversible")
IDENTITY_SCOPES = ("unassigned", "connectivity_only", "stereo_ignored", "strict_species")


def parse_network_conditions(value: Any) -> ComparisonConditions | Unknown:
    """Decode a network step's scientific conditions or explicit unknown."""
    raw = require_mapping(value, "conditions")
    if "unknown_reason" in raw:
        return Unknown.from_dict(raw)
    return ComparisonConditions.from_dict(raw)


def _object(value: Any, keys: tuple[str, ...], where: str) -> dict[str, Any]:
    data = require_mapping(value, where)
    reject_unknown_keys(data, keys, where)
    require_keys(data, keys, where)
    return data


def _refs(value: Any, where: str) -> tuple[str, ...]:
    values = tuple(require_string(item, where) for item in require_sequence(value, where))
    if len(values) != len(set(values)):
        raise SchemaViolationError(f"{where}: duplicate reference")
    return values


def _ref_or_unknown(value: Any, where: str) -> str | Unknown:
    if isinstance(value, Unknown):
        return value
    return (
        Unknown.from_dict(value, where) if isinstance(value, dict) else require_string(value, where)
    )


@dataclass(frozen=True)
class ClaimReference:
    """A cited claim revision, never a newly inferred scientific conclusion."""

    claim_ref: str
    revision: int
    conclusion: str
    validation_refs: tuple[str, ...]

    def __post_init__(self) -> None:
        require_string(self.claim_ref, "claim_ref")
        require_int(self.revision, "claim revision", minimum=1)
        if self.conclusion not in CLAIM_STATUSES:
            raise SchemaViolationError("claim conclusion must use the existing research vocabulary")
        refs = _refs(self.validation_refs, "validation_refs")
        if self.conclusion in ("supported", "refuted") and not refs:
            raise SchemaViolationError("decisive claim reference needs a validation reference")
        object.__setattr__(self, "validation_refs", refs)

    @classmethod
    def from_dict(cls, value: Any) -> ClaimReference:
        data = _object(
            value, ("claim_ref", "revision", "conclusion", "validation_refs"), "claim_ref"
        )
        return cls(
            data["claim_ref"],
            data["revision"],
            data["conclusion"],
            data["validation_refs"],
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "claim_ref": self.claim_ref,
            "revision": self.revision,
            "conclusion": self.conclusion,
            "validation_refs": list(self.validation_refs),
        }


@dataclass(frozen=True)
class StructureMembership:
    """An explicit assignment with its identity scope; task count is irrelevant."""

    membership_ref: str
    species_ref: str | Unknown
    structure_ref: str
    conformer_ref: str | Unknown
    identity_scope: str
    evidence_refs: tuple[str, ...]

    def __post_init__(self) -> None:
        require_string(self.membership_ref, "membership_ref")
        require_string(self.structure_ref, "structure_ref")
        if self.identity_scope not in IDENTITY_SCOPES:
            raise SchemaViolationError("unknown identity scope")
        species = _ref_or_unknown(self.species_ref, "species_ref")
        conformer = _ref_or_unknown(self.conformer_ref, "conformer_ref")
        evidence = _refs(self.evidence_refs, "evidence_refs")
        if self.identity_scope == "strict_species" and (
            not evidence or isinstance(species, Unknown)
        ):
            raise SchemaViolationError(
                "strict species assignment needs known species and evidence refs"
            )
        object.__setattr__(self, "species_ref", species)
        object.__setattr__(self, "conformer_ref", conformer)
        object.__setattr__(self, "evidence_refs", evidence)

    @classmethod
    def from_dict(cls, value: Any) -> StructureMembership:
        data = _object(
            value,
            (
                "membership_ref",
                "species_ref",
                "structure_ref",
                "conformer_ref",
                "identity_scope",
                "evidence_refs",
            ),
            "membership",
        )
        return cls(
            data["membership_ref"],
            data["species_ref"],
            data["structure_ref"],
            data["conformer_ref"],
            data["identity_scope"],
            data["evidence_refs"],
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "membership_ref": self.membership_ref,
            "structure_ref": self.structure_ref,
            "species_ref": self.species_ref.to_dict()
            if isinstance(self.species_ref, Unknown)
            else self.species_ref,
            "conformer_ref": self.conformer_ref.to_dict()
            if isinstance(self.conformer_ref, Unknown)
            else self.conformer_ref,
            "identity_scope": self.identity_scope,
            "evidence_refs": list(self.evidence_refs),
        }


@dataclass(frozen=True)
class NetworkStep:
    """A chemical step may be cyclic or competing and may cite multiple TSs."""

    step_ref: str
    revision: int
    reaction_ir: ReactionIR
    direction: str
    conditions: ComparisonConditions | Unknown
    transition_state_refs: tuple[str, ...]
    actual_endpoint_refs: tuple[str | Unknown, ...]
    claims: tuple[ClaimReference, ...]

    def __post_init__(self) -> None:
        require_string(self.step_ref, "step_ref")
        require_int(self.revision, "step revision", minimum=1)
        if self.direction not in NETWORK_DIRECTIONS:
            raise SchemaViolationError("unknown reaction direction")
        if not isinstance(self.reaction_ir, ReactionIR) or not isinstance(
            self.conditions, (ComparisonConditions, Unknown)
        ):
            raise SchemaViolationError(
                "reaction and conditions must use the existing scientific contracts"
            )
        claims = tuple(require_sequence(self.claims, "claims"))
        if any(not isinstance(claim, ClaimReference) for claim in claims):
            raise SchemaViolationError("claims must be typed claim references")
        if len({(claim.claim_ref, claim.revision) for claim in claims}) != len(claims):
            raise SchemaViolationError("duplicate claim revision")
        object.__setattr__(self, "claims", claims)
        object.__setattr__(
            self,
            "transition_state_refs",
            _refs(self.transition_state_refs, "transition_state_refs"),
        )
        object.__setattr__(
            self,
            "actual_endpoint_refs",
            tuple(
                _ref_or_unknown(item, "actual_endpoint_refs")
                for item in require_sequence(self.actual_endpoint_refs, "actual_endpoint_refs")
            ),
        )

    @classmethod
    def from_dict(cls, value: Any) -> NetworkStep:
        data = _object(
            value,
            (
                "step_ref",
                "revision",
                "reaction_ir",
                "direction",
                "conditions",
                "transition_state_refs",
                "actual_endpoint_refs",
                "claims",
            ),
            "step",
        )
        conditions = parse_network_conditions(data["conditions"])
        claims = tuple(
            ClaimReference.from_dict(item) for item in require_sequence(data["claims"], "claims")
        )
        return cls(
            require_string(data["step_ref"], "step_ref"),
            require_int(data["revision"], "step revision", minimum=1),
            reaction_ir_from_dict(data["reaction_ir"]),
            data["direction"],
            conditions,
            _refs(data["transition_state_refs"], "transition_state_refs"),
            tuple(
                _ref_or_unknown(item, "actual_endpoint_refs")
                for item in require_sequence(data["actual_endpoint_refs"], "actual_endpoint_refs")
            ),
            claims,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "step_ref": self.step_ref,
            "revision": self.revision,
            "reaction_ir": reaction_ir_to_dict(self.reaction_ir),
            "direction": self.direction,
            "conditions": self.conditions.to_dict(),
            "transition_state_refs": list(self.transition_state_refs),
            "actual_endpoint_refs": [
                ref.to_dict() if isinstance(ref, Unknown) else ref
                for ref in self.actual_endpoint_refs
            ],
            "claims": [claim.to_dict() for claim in self.claims],
        }


@dataclass(frozen=True)
class NetworkScience:
    """A presentation-neutral reference set, not an execution or evidence graph."""

    memberships: tuple[StructureMembership, ...]
    steps: tuple[NetworkStep, ...]

    def __post_init__(self) -> None:
        for key, expected in (("memberships", StructureMembership), ("steps", NetworkStep)):
            values = tuple(require_sequence(getattr(self, key), key))
            if any(not isinstance(value, expected) for value in values):
                raise SchemaViolationError(f"{key}: typed scientific objects required")
            object.__setattr__(self, key, values)
        for refs in (
            [item.membership_ref for item in self.memberships],
            [item.step_ref for item in self.steps],
        ):
            if len(refs) != len(set(refs)):
                raise SchemaViolationError("duplicate scientific object reference")

    @classmethod
    def from_dict(cls, value: Any) -> NetworkScience:
        data = _object(value, ("schema", "memberships", "steps"), "network_science")
        if data["schema"] != NETWORK_SCIENCE_SCHEMA:
            raise SchemaViolationError("unsupported network science schema")
        memberships = tuple(
            StructureMembership.from_dict(item)
            for item in require_sequence(data["memberships"], "memberships")
        )
        steps = tuple(
            NetworkStep.from_dict(item) for item in require_sequence(data["steps"], "steps")
        )
        return cls(memberships, steps)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema": NETWORK_SCIENCE_SCHEMA,
            "memberships": [item.to_dict() for item in self.memberships],
            "steps": [item.to_dict() for item in self.steps],
        }
