"""Element and electron arithmetic for the Chemical IR semantic layer (A-PR2).

The periodic table itself has exactly one definition in this codebase --
:data:`cccp.utils.constants.ATOMIC_NUMBER`, derived from the frozen
``ELEMENT_MASS`` table.  This module does not restate it: it only wraps the
lookup and the electron/multiplicity arithmetic the semantic checks need, so a
check never reaches into ``utils.constants`` and never invents an atomic number.

Everything here is a pure function.  An unknown *value* is never accepted: a
caller that holds an :class:`~cccp.chemistry.ir.unknown.Unknown` must decide what
to report, because an unknown element cannot be silently counted as zero
electrons.  Use :func:`atomic_number` (which returns ``None`` for an unknown
symbol) or :func:`electron_count` (which raises
:class:`UnknownElementError`) as appropriate.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from types import MappingProxyType
from typing import Final

from cccp.analysis.research._common import SchemaViolationError
from cccp.chemistry.ir.molecular import AtomIR
from cccp.utils.constants import ATOMIC_NUMBER

logger = logging.getLogger(__name__)

__all__ = [
    "ATOMIC_NUMBERS",
    "UnknownElementError",
    "atomic_number",
    "electron_count",
    "element_totals",
    "is_known_element",
    "is_valid_isotope",
    "parity_is_consistent",
    "unpaired_electrons",
]

#: Read-only view of the shared periodic table (``symbol -> Z``).
ATOMIC_NUMBERS: Final[Mapping[str, int]] = MappingProxyType(dict(ATOMIC_NUMBER))


class UnknownElementError(SchemaViolationError):
    """An element symbol has no accepted atomic number, so it cannot be counted."""


def atomic_number(symbol: str) -> int | None:
    """Return the atomic number of *symbol*, or ``None`` when it is not tabulated."""
    return ATOMIC_NUMBERS.get(symbol)


def is_known_element(symbol: str) -> bool:
    """Whether *symbol* has an accepted atomic number."""
    return symbol in ATOMIC_NUMBERS


def element_totals(atoms: Iterable[AtomIR]) -> dict[str, int]:
    """Return ``{element: atom count}`` in sorted element order.

    Raises:
        UnknownElementError: when an atom names an untabulated element; counting
            it as zero would silently balance a ledger that does not balance.
    """
    totals: dict[str, int] = {}
    for atom in atoms:
        if atomic_number(atom.element) is None:
            raise UnknownElementError(
                f"atom[{atom.atom_uid}].element: {atom.element!r} has no accepted atomic "
                "number; it is never counted as zero"
            )
        totals[atom.element] = totals.get(atom.element, 0) + 1
    return {symbol: totals[symbol] for symbol in sorted(totals)}


def electron_count(atoms: Iterable[AtomIR], charge: int) -> int:
    """Return ``sum(Z) - charge`` for *atoms* (the total electron count).

    Args:
        atoms: Imported atoms with concrete element symbols.
        charge: Concrete total charge -- never an
            :class:`~cccp.chemistry.ir.unknown.Unknown`, which the caller must
            report instead of passing as ``0``.

    Raises:
        UnknownElementError: when an atom names an untabulated element.
    """
    total = 0
    for atom in atoms:
        number = atomic_number(atom.element)
        if number is None:
            raise UnknownElementError(
                f"atom[{atom.atom_uid}].element: {atom.element!r} has no accepted atomic "
                f"number; the electron count for charge {charge:+d} cannot be derived"
            )
        total += number
    return total - charge


def unpaired_electrons(multiplicity: int) -> int:
    """Return the unpaired electron count implied by *multiplicity* (``mult - 1``)."""
    return multiplicity - 1


def parity_is_consistent(electrons: int, multiplicity: int) -> bool:
    """Whether *multiplicity* has a parity compatible with *electrons*.

    A state with ``u = multiplicity - 1`` unpaired electrons leaves
    ``N - u`` paired electrons, which must be even.  Both arguments are concrete
    integers: an unknown charge or multiplicity produces no parity claim at all.
    """
    return (electrons - unpaired_electrons(multiplicity)) % 2 == 0


def is_valid_isotope(value: object) -> bool:
    """Whether *value* is a usable isotope: a positive integer, never a boolean."""
    return not isinstance(value, bool) and isinstance(value, int) and value >= 1
