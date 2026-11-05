"""Authoritative element/charge ledgers for a Chemical IR reaction (A-PR2).

Why this module exists
----------------------
The same conservation rules currently exist **only in test code**:
``tests/test_acp2_science_reaction_contract.py`` carries ``validate_reaction``,
``ElementConservationError``, ``ChargeConservationError`` and ``_side_totals``.
Test code is not a place a compiler or an agent can import, so the authoritative
implementation lives here and is consumed by
:func:`cccp.chemistry.semantic.checks.validate_reaction`.  That test file is
**not** modified by this change (it belongs to the science-contract lane and
needs the teammate's review); folding the two implementations into one is a C0
review follow-up, and until that review lands the test file stays the guard for
the ACP2 reaction contract while this module is the guard for the Chemistry IR.

Ledger conventions
------------------
* Integer counts only.  A per-element delta is ``products - reactants`` for one
  element; it is never an average and never a float (a rounded delta would hide
  which side carries the extra atom).
* Closed-system participants contribute to the side named by their ``role``:
  ``reactant``/``product`` form the balanced equation, while
  ``catalyst``/``solvent``/``spectator`` are declared-present spectators and are
  excluded (see ``reaction._BALANCED_ROLES``).
* ``external_participants`` are how an OPEN system is written.  This dataclass
  **does** carry a ``side`` field (``reactant | product | neither``), so an
  external partner is folded into the side it declares instead of being dropped
  or promoted into a reactant.  ``side="neither"`` (solvent/spectator) goes to a
  separate spectator bucket that never takes part in the balance -- exactly the
  behaviour the typed field expresses, so no fallback bucket is needed.
* A charge that is explicitly ``Unknown`` is never read as ``0``: the affected
  side becomes ``None``, the uid is recorded in ``unknown_refs`` and the ledger
  reports itself incomplete instead of "balanced".
* Element counts need a molecular IR per species.  A species whose IR was not
  supplied is reported by :func:`missing_species_refs`; the element ledger
  refuses to answer rather than returning a partial (silently unbalanced) map.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final

from cccp.analysis.research._common import SchemaViolationError
from cccp.chemistry.ir.molecular import MolecularIR
from cccp.chemistry.ir.reaction import ReactionIR
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.semantic.elements import element_totals

logger = logging.getLogger(__name__)

__all__ = [
    "LEDGER_SIDES",
    "ChargeLedger",
    "LedgerIncompleteError",
    "charge_ledger",
    "element_deltas",
    "missing_species_refs",
    "reaction_ledger",
]

#: Side names emitted by :func:`reaction_ledger` (spectators are excluded there).
LEDGER_SIDES: Final = ("reactants", "products")

#: Roles that form the balanced equation; mirrors ``reaction._BALANCED_ROLES``.
_BALANCED_ROLES: Final = frozenset({"reactant", "product"})

#: ``Participant.role`` -> ledger bucket.
_BUCKET_BY_ROLE: Final[Mapping[str, str]] = {
    "reactant": "reactants",
    "product": "products",
}

#: ``ExternalParticipant.side`` -> ledger bucket (``neither`` = spectator).
_EXTERNAL_BUCKET: Final[Mapping[str, str]] = {
    "reactant": "reactants",
    "product": "products",
    "neither": "spectators",
}


class LedgerIncompleteError(SchemaViolationError):
    """A ledger was requested while a needed species IR or charge is unknown."""


@dataclass(frozen=True, slots=True)
class ChargeLedger:
    """Net charge per declared side; ``None`` marks an unclaimable side.

    Attributes:
        reactants: Net charge of the reactant side, or ``None`` when any
            contributing charge is explicitly unknown.
        products: Net charge of the product side, or ``None`` (same rule).
        spectators: Net charge of the excluded spectator bucket
            (``side="neither"`` externals plus catalyst/solvent/spectator
            participants), or ``None`` when one of those charges is unknown.
        unknown_refs: Sorted ``species_ref`` values whose charge is unknown.
    """

    reactants: int | None
    products: int | None
    spectators: int | None
    unknown_refs: tuple[str, ...] = ()

    @property
    def complete(self) -> bool:
        """Whether both balanced sides carry a concrete charge."""
        return self.reactants is not None and self.products is not None

    @property
    def balanced(self) -> bool:
        """Whether both sides are known *and* equal (``[]`` is never assumed)."""
        return self.complete and self.reactants == self.products

    def delta(self) -> int | None:
        """``products - reactants`` as an integer, or ``None`` when incomplete."""
        if self.reactants is None or self.products is None:
            return None
        return self.products - self.reactants

    def to_dict(self) -> dict[str, int | None]:
        """Return ``{"reactants", "products", "spectators"}`` with ``None`` holes."""
        return {
            "reactants": self.reactants,
            "products": self.products,
            "spectators": self.spectators,
        }


def charge_ledger(ir: ReactionIR) -> ChargeLedger:
    """Fold every declared charge into its side; unknowns stay unknown.

    ``external_participants`` participate by their ``side`` field, which is what
    lets an open system (H+, e-, counter-ion) balance a reaction that is
    otherwise imbalanced.  A spectator entry (``side="neither"``) is counted in
    ``spectators`` and never affects the balance.

    A side that holds any explicitly-unknown charge is returned as ``None`` and
    the species ref is listed in ``unknown_refs``; it is never summed as ``0``,
    because a fabricated zero would report a balance that nobody derived.
    """
    totals: dict[str, int] = {"reactants": 0, "products": 0, "spectators": 0}
    unclaimable: dict[str, bool] = {"reactants": False, "products": False, "spectators": False}
    holes: set[str] = set()
    for participant in ir.participants:
        bucket = _BUCKET_BY_ROLE.get(participant.role, "spectators")
        if isinstance(participant.charge, Unknown):
            unclaimable[bucket] = True
            holes.add(participant.species_ref)
            continue
        totals[bucket] += int(participant.charge) * participant.stoichiometry
    for external in ir.external_participants:
        bucket = _EXTERNAL_BUCKET[external.side]
        if isinstance(external.charge, Unknown):
            unclaimable[bucket] = True
            holes.add(external.species_ref)
            continue
        totals[bucket] += int(external.charge) * external.stoichiometry

    return ChargeLedger(
        reactants=None if unclaimable["reactants"] else totals["reactants"],
        products=None if unclaimable["products"] else totals["products"],
        spectators=None if unclaimable["spectators"] else totals["spectators"],
        unknown_refs=tuple(sorted(holes)),
    )


def missing_species_refs(
    ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR] | None
) -> tuple[str, ...]:
    """Return sorted species refs whose molecular IR was not supplied.

    Participants of a balanced role and any external participant are required:
    the element ledger cannot fold their atoms without their molecular IR.
    """
    supplied = molecular_by_uid or {}
    needed: set[str] = set()
    for participant in ir.participants:
        if participant.role in _BALANCED_ROLES:
            needed.add(participant.species_ref)
    for external in ir.external_participants:
        needed.add(external.species_ref)
    return tuple(sorted(ref for ref in needed if ref not in supplied))


def reaction_ledger(
    ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR] | None = None
) -> dict[str, dict[str, int]]:
    """Return ``{element: {"reactants": n, "products": n}}`` (integers, sorted).

    Stoichiometry multiplies the per-species element counts.  Spectator species
    (catalyst/solvent/spectator participants and ``side="neither"`` externals)
    are excluded, because a spectator is present on neither side of the equation.

    Raises:
        LedgerIncompleteError: when a species molecular IR was not supplied --
            returning a partial ledger would silently report a false balance.
    """
    missing = missing_species_refs(ir, molecular_by_uid)
    if missing:
        raise LedgerIncompleteError(
            "element ledger needs a molecular IR for every balanced participant and "
            f"external participant; missing {list(missing)}"
        )
    supplied = molecular_by_uid or {}
    counts: dict[str, dict[str, int]] = {}

    def _add(bucket: str, species_ref: str, stoichiometry: int) -> None:
        totals = element_totals(supplied[species_ref].atoms)
        for symbol, count in totals.items():
            row = counts.setdefault(symbol, {"reactants": 0, "products": 0})
            row[bucket] += count * stoichiometry

    for participant in ir.participants:
        bucket = _BUCKET_BY_ROLE.get(participant.role)
        if bucket is None:
            continue
        _add(bucket, participant.species_ref, participant.stoichiometry)
    for external in ir.external_participants:
        bucket = _EXTERNAL_BUCKET[external.side]
        if bucket == "spectators":
            continue
        _add(bucket, external.species_ref, external.stoichiometry)

    return {symbol: counts[symbol] for symbol in sorted(counts)}


def element_deltas(
    ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR] | None = None
) -> dict[str, int]:
    """Return ``{element: products - reactants}`` for every element in the ledger."""
    ledger = reaction_ledger(ir, molecular_by_uid)
    return {symbol: row["products"] - row["reactants"] for symbol, row in ledger.items()}
