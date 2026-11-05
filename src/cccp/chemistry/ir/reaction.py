"""Frozen reaction Chemical IR: endpoints, atom mapping, bond changes, open systems.

A :class:`ReactionIR` connects imported molecular IR objects.  It is a research
object, not an execution plan: it records what the import *knows* about the
transformation, keeps every hole explicit (unknown atom mapping targets,
unresolved entries) and separates **participants** from **external
participants**.

``external_participants`` is how an OPEN system is expressed (H+, e-, solvent,
counter-ions).  An external participant is deliberately *not* a reactant:
conflating the two would silently pretend an open system is a balanced closed
one.  External entries that name a stoichiometric side participate in the
charge ledger; solvent/spectator entries use ``side="neither"``.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Final, Literal

from cccp.analysis.research._common import SchemaViolationError, require_int, require_string
from cccp.chemistry.ir.molecular import BOND_ORDERS
from cccp.chemistry.ir.unknown import Unknown, UnresolvedEntry

logger = logging.getLogger(__name__)

__all__ = [
    "BOND_CHANGE_KINDS",
    "EXTERNAL_PARTICIPANT_SIDES",
    "PARTICIPANT_ROLES",
    "REACTION_IR_SCHEMA_VERSION",
    "AtomMappingEntry",
    "BondChange",
    "ExternalParticipant",
    "Participant",
    "ReactionChargeImbalanceError",
    "ReactionIR",
    "ReactionIRError",
    "ReactionMappingError",
]

REACTION_IR_SCHEMA_VERSION: Final = 1

PARTICIPANT_ROLES: tuple[str, ...] = (
    "reactant",
    "product",
    "catalyst",
    "solvent",
    "spectator",
)

#: Roles that form the balanced equation.  Catalyst/solvent/spectator are
#: declared present but excluded from the charge ledger.
_BALANCED_ROLES: Final = frozenset({"reactant", "product"})

EXTERNAL_PARTICIPANT_SIDES: tuple[str, ...] = ("reactant", "product", "neither")

BOND_CHANGE_KINDS: tuple[str, ...] = ("formed", "broken", "order_change")


class ReactionIRError(SchemaViolationError):
    """A reaction IR value is internally inconsistent or illegal."""


class ReactionMappingError(ReactionIRError):
    """An atom mapping is missing, duplicated or references an unknown atom_uid."""


class ReactionChargeImbalanceError(ReactionIRError):
    """The declared reactant/product charge ledger does not balance."""


def _require_uid(value: object, where: str) -> str:
    uid = require_string(value, where)
    if uid.isdigit():
        raise ReactionIRError(
            f"{where}: {uid!r} looks like a software atom index; atom_uid is an opaque "
            "import-time identifier, never an index"
        )
    return uid


def _require_order(value: object, where: str) -> int | str | Unknown:
    if isinstance(value, Unknown):
        return value
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise ReactionIRError(f"{where}: expected 1/2/3/'aromatic' or Unknown, got {value!r}")
    if value not in BOND_ORDERS:
        raise ReactionIRError(
            f"{where}: bond order must be one of {list(BOND_ORDERS)} or Unknown, got {value!r}"
        )
    return value


@dataclass(frozen=True, slots=True)
class Participant:
    """One closed-system participant referencing a molecular IR artefact.

    Attributes:
        species_ref: ``artifact_id`` of the participant's molecular IR.
        role: Scientific role in this transformation.
        stoichiometry: Positive integer coefficient.
        charge: Explicit charge-ledger projection of the species.  The molecular
            IR stays the authoritative charge record; this field only makes the
            reaction ledger expressible without re-reading every species.
            Defaults to :class:`Unknown` and is never derived by the codec.
    """

    species_ref: str
    role: Literal["reactant", "product", "catalyst", "solvent", "spectator"]
    stoichiometry: int
    charge: int | Unknown = Unknown()

    def __post_init__(self) -> None:
        require_string(self.species_ref, "participant.species_ref")
        if self.role not in PARTICIPANT_ROLES:
            raise ReactionIRError(
                f"participant.role must be one of {list(PARTICIPANT_ROLES)}, got {self.role!r}"
            )
        require_int(self.stoichiometry, "participant.stoichiometry", minimum=1)
        if not isinstance(self.charge, Unknown):
            require_int(self.charge, f"participant[{self.species_ref}].charge")


@dataclass(frozen=True, slots=True)
class ExternalParticipant:
    """An open-system participant (H+, e-, solvent, counter-ion).

    This type must never be folded into :class:`Participant`: an open system
    that is written as a balanced equation without its external partners is a
    science error.
    """

    species_ref: str
    charge: int | Unknown = Unknown()
    stoichiometry: int = 1
    side: Literal["reactant", "product", "neither"] = "neither"

    def __post_init__(self) -> None:
        require_string(self.species_ref, "external_participant.species_ref")
        if not isinstance(self.charge, Unknown):
            require_int(self.charge, f"external_participant[{self.species_ref}].charge")
        require_int(self.stoichiometry, "external_participant.stoichiometry", minimum=1)
        if self.side not in EXTERNAL_PARTICIPANT_SIDES:
            raise ReactionIRError(
                "external_participant.side must be one of "
                f"{list(EXTERNAL_PARTICIPANT_SIDES)}, got {self.side!r}"
            )


@dataclass(frozen=True, slots=True)
class AtomMappingEntry:
    """One reactant atom -> product atom mapping (target may be Unknown)."""

    reactant_uid: str
    product_uid: str | Unknown

    def __post_init__(self) -> None:
        _require_uid(self.reactant_uid, "atom_mapping.reactant_uid")
        if not isinstance(self.product_uid, Unknown):
            _require_uid(self.product_uid, "atom_mapping.product_uid")


@dataclass(frozen=True, slots=True)
class BondChange:
    """One bond formed, broken or order-changed along the mapped transformation."""

    a_uid: str
    b_uid: str
    change: Literal["formed", "broken", "order_change"]
    from_order: int | str | Unknown = Unknown("not_applicable")
    to_order: int | str | Unknown = Unknown("not_applicable")

    def __post_init__(self) -> None:
        _require_uid(self.a_uid, "bond_change.a_uid")
        _require_uid(self.b_uid, "bond_change.b_uid")
        if self.a_uid == self.b_uid:
            raise ReactionIRError(f"bond_change: self-bond on atom_uid {self.a_uid!r}")
        if self.change not in BOND_CHANGE_KINDS:
            raise ReactionIRError(
                f"bond_change.change must be one of {list(BOND_CHANGE_KINDS)}, got {self.change!r}"
            )
        from_order = _require_order(self.from_order, "bond_change.from_order")
        to_order = _require_order(self.to_order, "bond_change.to_order")
        if self.change == "formed":
            if not isinstance(from_order, Unknown):
                raise ReactionIRError(
                    "bond_change.change='formed' requires from_order to be Unknown"
                    "(reason='not_applicable'), not a guessed order"
                )
            if isinstance(to_order, Unknown):
                raise ReactionIRError("bond_change.change='formed' requires a concrete to_order")
        elif self.change == "broken":
            if isinstance(from_order, Unknown):
                raise ReactionIRError("bond_change.change='broken' requires a concrete from_order")
            if not isinstance(to_order, Unknown):
                raise ReactionIRError(
                    "bond_change.change='broken' requires to_order to be Unknown"
                    "(reason='not_applicable'), not a guessed order"
                )
        else:
            if isinstance(from_order, Unknown) or isinstance(to_order, Unknown):
                raise ReactionIRError(
                    "bond_change.change='order_change' requires concrete from_order and to_order"
                )
            if from_order == to_order:
                raise ReactionIRError(
                    f"bond_change: order_change {self.a_uid!r}-{self.b_uid!r} keeps order "
                    f"{from_order!r}; that is not a change"
                )


@dataclass(frozen=True, slots=True)
class ReactionIR:
    """Frozen reaction research object (``reaction-ir.schema.json`` v1).

    Attributes:
        participants: Closed-system participants (reactant/product/...).
        atom_mapping: Reactant -> product atom mapping; mapping targets may be
            :class:`Unknown` when the import could not resolve them.
        bond_changes: Bond-level changes over mapped atom_uid values.  Every
            referenced atom_uid must appear in ``atom_mapping``; otherwise the
            mapping is incomplete and this object is rejected.
        external_participants: Open-system partners (H+, e-, solvent).  Never
            a reactant substitute.
        unresolved: Dotted IR paths whose value is explicitly unknown, with a
            closed-set reason.
        revision: Monotonic revision; values below 1 are rejected as stale.
        schema_version: Contract major version; only ``1`` is readable.
    """

    participants: tuple[Participant, ...]
    atom_mapping: tuple[AtomMappingEntry, ...] = ()
    bond_changes: tuple[BondChange, ...] = ()
    external_participants: tuple[ExternalParticipant, ...] = ()
    unresolved: tuple[UnresolvedEntry, ...] = ()
    revision: int = 1
    schema_version: int = REACTION_IR_SCHEMA_VERSION

    def __post_init__(self) -> None:
        if isinstance(self.schema_version, bool) or self.schema_version != (
            REACTION_IR_SCHEMA_VERSION
        ):
            raise ReactionIRError(
                f"schema_version {self.schema_version!r} is not readable; only "
                f"{REACTION_IR_SCHEMA_VERSION} is a canonical reaction IR"
            )
        require_int(self.revision, "revision", minimum=1)
        require_int(len(self.participants), "participants length", minimum=1)
        _require_unique_refs(self)

        roles = {participant.role for participant in self.participants}
        missing_roles = sorted(_BALANCED_ROLES - roles)
        if missing_roles:
            raise ReactionIRError(
                f"participants must declare at least one of each balanced role; missing "
                f"{missing_roles}"
            )

        reactant_uids: set[str] = set()
        product_uids: set[str] = set()
        for entry in self.atom_mapping:
            if entry.reactant_uid in reactant_uids:
                raise ReactionMappingError(
                    f"atom_mapping: duplicate reactant_uid {entry.reactant_uid!r}; one "
                    "reactant atom maps to exactly one product atom"
                )
            reactant_uids.add(entry.reactant_uid)
            if not isinstance(entry.product_uid, Unknown):
                if entry.product_uid in product_uids:
                    raise ReactionMappingError(
                        f"atom_mapping: duplicate product_uid {entry.product_uid!r}"
                    )
                product_uids.add(entry.product_uid)

        seen_changes: set[tuple[frozenset[str], str]] = set()
        for change in self.bond_changes:
            for uid in (change.a_uid, change.b_uid):
                if uid not in reactant_uids:
                    raise ReactionMappingError(
                        f"bond_changes: atom_uid {uid!r} has no atom_mapping entry; the "
                        "mapping is incomplete (an unknown mapping target is encoded as "
                        "Unknown, never silently omitted)"
                    )
            key = (frozenset((change.a_uid, change.b_uid)), change.change)
            if key in seen_changes:
                raise ReactionIRError(
                    f"bond_changes: duplicate {change.change} for {change.a_uid!r}-{change.b_uid!r}"
                )
            seen_changes.add(key)

        _require_charge_balance(self)


def _require_unique_refs(reaction: ReactionIR) -> None:
    participant_refs: set[str] = set()
    for participant in reaction.participants:
        if participant.species_ref in participant_refs:
            raise ReactionIRError(
                f"participants: duplicate species_ref {participant.species_ref!r}"
            )
        participant_refs.add(participant.species_ref)
    external_refs: set[str] = set()
    for external in reaction.external_participants:
        if external.species_ref in participant_refs:
            raise ReactionIRError(
                f"external_participants: {external.species_ref!r} is also a participant; "
                "an open-system partner is never conflated with a reactant"
            )
        if external.species_ref in external_refs:
            raise ReactionIRError(
                f"external_participants: duplicate species_ref {external.species_ref!r}"
            )
        external_refs.add(external.species_ref)


def _require_charge_balance(reaction: ReactionIR) -> None:
    """Validate the charge ledger when every declared charge is known."""
    left = 0
    right = 0
    for participant in reaction.participants:
        if participant.role not in _BALANCED_ROLES:
            continue
        if isinstance(participant.charge, Unknown):
            return
        contribution = int(participant.charge) * participant.stoichiometry
        if participant.role == "reactant":
            left += contribution
        else:
            right += contribution
    for external in reaction.external_participants:
        if external.side == "neither":
            continue
        if isinstance(external.charge, Unknown):
            return
        contribution = int(external.charge) * external.stoichiometry
        if external.side == "reactant":
            left += contribution
        else:
            right += contribution
    if left != right:
        raise ReactionChargeImbalanceError(
            f"charge ledger does not balance: reactant side {left:+d}, product side {right:+d} "
            "(declare external participants such as H+/e- or encode the unknown charge as "
            "Unknown instead of filling 0)"
        )
