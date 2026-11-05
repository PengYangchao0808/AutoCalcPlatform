"""Explicit UNKNOWN states for the CCCP Chemical IR family.

The Chemical IR is a *research object* layer: a value that an importer could
not derive must stay unknown instead of being filled with a plausible integer
(``0`` charge, singlet multiplicity, ``0`` radical electrons).  This module
owns the single sentinel used for that purpose and the closed set of reasons a
value may be unknown.

Serialised form (the one convention used everywhere, see
``contracts/unknown-states.md``) is an explicit object::

    {"unknown_reason": "not_derived_from_bond_perception"}

The sentinel is never ``null``: an absent value and an explicitly-unknown value
must stay distinguishable, and a reason is mandatory so downstream science can
explain why the hole exists.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final, TypeVar

from cccp.analysis.research._common import (
    SchemaViolationError,
    reject_unknown_keys,
    require_keys,
    require_mapping,
    require_string,
)

logger = logging.getLogger(__name__)

__all__ = [
    "UNKNOWN_REASONS",
    "UNKNOWN_REASON_FIELD",
    "Unknown",
    "UnknownStateError",
    "UnresolvedEntry",
    "is_unknown",
    "read_value",
    "unknown_from_dict",
    "unknown_to_dict",
]

#: Closed vocabulary explaining *why* an IR value is unknown.  Adding a reason
#: is a contract change: update ``unknown-states.md`` and the JSON schemas in
#: the same commit (``tests/test_acp3_chemistry_contract_corpus.py`` guards the
#: version marker, this tuple is the Python-side single definition).
UNKNOWN_REASONS: tuple[str, ...] = (
    "not_specified",
    "not_derived_from_bond_perception",
    "charge_required",
    "unresolved_import",
    "not_applicable",
)

#: Key carrying the reason inside an encoded unknown value.
UNKNOWN_REASON_FIELD: Final = "unknown_reason"

_UNKNOWN_ALLOWED_KEYS: Final = frozenset({UNKNOWN_REASON_FIELD})
_UNRESOLVED_ALLOWED_KEYS: Final = frozenset({"where", "reason"})

_T = TypeVar("_T")


class UnknownStateError(SchemaViolationError):
    """An explicitly-unknown value was consumed where a concrete one is needed."""


@dataclass(frozen=True, slots=True)
class Unknown:
    """An explicitly-unknown Chemical IR value with a closed-set reason.

    Attributes:
        reason: One of :data:`UNKNOWN_REASONS`; defaults to ``not_specified``.
    """

    reason: str = "not_specified"

    def __post_init__(self) -> None:
        require_string(self.reason, "unknown.unknown_reason")
        if self.reason not in UNKNOWN_REASONS:
            raise UnknownStateError(
                "unknown.unknown_reason must be one of "
                f"{list(UNKNOWN_REASONS)}, got {self.reason!r}"
            )

    def to_dict(self) -> dict[str, str]:
        """Return the schema-shaped ``{"unknown_reason": <code>}`` object."""
        return {UNKNOWN_REASON_FIELD: self.reason}

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any], where: str = "unknown") -> Unknown:
        """Build the sentinel from its canonical mapping (closed shape)."""
        data = require_mapping(payload, where)
        reject_unknown_keys(data, _UNKNOWN_ALLOWED_KEYS, where)
        require_keys(data, _UNKNOWN_ALLOWED_KEYS, where)
        return cls(reason=require_string(data[UNKNOWN_REASON_FIELD], f"{where}.unknown_reason"))


@dataclass(frozen=True, slots=True)
class UnresolvedEntry:
    """A dotted IR path whose value is explicitly unknown, with its reason.

    ``where`` names a field path in the owning research object (for example
    ``electronic_state`` or ``atom_mapping.product_uid``).  The entry is a
    finding about the import; it never stands in for a filled value.
    """

    where: str
    reason: str

    def __post_init__(self) -> None:
        where = require_string(self.where, "unresolved.where")
        if ".." in where or where.startswith(("/", "\\")) or " " in where:
            raise UnknownStateError(
                f"unresolved.where: {where!r} must be a dotted relative field path"
            )
        require_string(self.reason, "unresolved.reason")
        if self.reason not in UNKNOWN_REASONS:
            raise UnknownStateError(
                f"unresolved.reason must be one of {list(UNKNOWN_REASONS)}, got {self.reason!r}"
            )

    def to_dict(self) -> dict[str, str]:
        """Return the schema-shaped ``{"reason", "where"}`` object."""
        return {"where": self.where, "reason": self.reason}

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any], where: str = "unresolved") -> UnresolvedEntry:
        """Build one unresolved entry from its canonical closed-shape mapping."""
        data = require_mapping(payload, where)
        reject_unknown_keys(data, _UNRESOLVED_ALLOWED_KEYS, where)
        require_keys(data, _UNRESOLVED_ALLOWED_KEYS, where)
        return cls(
            where=require_string(data["where"], f"{where}.where"),
            reason=require_string(data["reason"], f"{where}.reason"),
        )


def is_unknown(value: object) -> bool:
    """Whether *value* is the :class:`Unknown` sentinel (not ``None``)."""
    return isinstance(value, Unknown)


def unknown_to_dict(value: Unknown) -> dict[str, str]:
    """Encode *value* using the single documented unknown convention."""
    return value.to_dict()


def unknown_from_dict(payload: Mapping[str, Any], where: str = "unknown") -> Unknown:
    """Decode a ``{"unknown_reason": ...}`` object; reject any other shape."""
    return Unknown.from_dict(payload, where)


def read_value(value: _T | Unknown, where: str) -> _T:
    """Return the concrete *value*, refusing to coerce an :class:`Unknown`.

    Callers that need a number must call this helper instead of treating the
    sentinel as ``0``/``1``.  A hole in the IR is a finding, not a default.

    Raises:
        UnknownStateError: when *value* is the :class:`Unknown` sentinel.
    """
    if isinstance(value, Unknown):
        raise UnknownStateError(
            f"{where}: value is explicitly unknown ({value.reason}); "
            "an unknown state is never coerced to 0 or a singlet"
        )
    return value
