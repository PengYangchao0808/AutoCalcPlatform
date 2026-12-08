"""Neutral, JSON-encodable DTOs for the chemistry foundation port (A-PR2 / A3).

Every type here is a **transport record**: frozen, plain-data and encodable with
``json.dumps(dto.to_dict())``.  The contract of this module is a *negative* one
and it is the reason the module exists at all:

* no third-party chemistry object (a molecule, atom, bond, conformer or a
  third-party exception) ever appears in a DTO, in a public signature, in an IR
  payload or in a diagnostic;
* no coordinate, canvas, camera or layout field exists here;
* no software atom index becomes an identifier: :class:`ParsedStructure`
  ``atom_symbols`` are in **source order** and carry **no uid** at all.  The
  Chemical IR assigns ``atom_uid`` values; this layer only reports what the
  source document said, positionally.  Any index in this module is explicitly a
  *source-order position* (``atoms[i]``) and is documented as such.

``stereo`` mapping convention: the key is the **decimal source-order index** of
an atom (``"3"``) and the value is a member of :data:`STEREO_TAGS`.  A key that
is absent means "nothing was assigned", which is *not* the same statement as
"assigned to nothing" -- an unassigned centre stays absent, never filled.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Final

from cccp.chemistry.ir.molecular import BOND_ORDERS

logger = logging.getLogger(__name__)

__all__ = [
    "FOUNDATION_FORMATS",
    "FOUNDATION_ISSUE_CODES",
    "FOUNDATION_SCHEMA_ID",
    "FOUNDATION_SCHEMA_VERSION",
    "FOUNDATION_WARNINGS",
    "ISSUE_SEVERITIES",
    "STEREO_TAGS",
    "AtomMapping",
    "FoundationBond",
    "FoundationIssue",
    "FoundationTypeError",
    "NormalizedStructure",
    "ParsedStructure",
    "StructureComparison",
    "StructureValidation",
]

#: Schema id of the neutral foundation wire shape (``foundation.schema.json``).
FOUNDATION_SCHEMA_ID: Final = "acp3.chemistry.foundation.v1"

#: Contract major version of that wire shape; mirrored by every DTO.
FOUNDATION_SCHEMA_VERSION: Final = 1

#: Formats the foundation contract knows how to name.  A provider may refuse a
#: member of this tuple (typed ``format_not_supported``); it may never return a
#: format outside it, because an unnameable format is not a neutral answer.
#: ``"ir"`` is an **internal origin marker only** -- "the graph was rebuilt from
#: the Chemical IR, never a user-supplied document format" -- and must not be
#: exposed by a later API enum as an import format a user may request.  It is the
#: only way a graph can reach a provider without a source document (see
#: :meth:`~cccp.chemistry.semantic.checks.validate_molecular`).
FOUNDATION_FORMATS: Final[tuple[str, ...]] = ("ir", "mol", "smiles")

#: Stereo tags a ``stereo`` mapping value may carry.  ``R``/``S`` are tetrahedral
#: (atom-keyed), ``E``/``Z`` are double-bond (either end may key them).
STEREO_TAGS: Final[tuple[str, ...]] = ("E", "R", "S", "Z")

#: Closed severities of a :class:`FoundationIssue`.
ISSUE_SEVERITIES: Final[tuple[str, ...]] = ("warning", "error")

#: Closed codes of a :class:`FoundationIssue`.
FOUNDATION_ISSUE_CODES: Final[tuple[str, ...]] = (
    "foundation.structure_empty",
    "foundation.element_unknown",
    "foundation.valence_violation",
    "foundation.aromaticity_violation",
    "foundation.charge_inconsistent",
    "foundation.stereo_inconsistent",
    "foundation.sanitization_failed",
)

#: Closed warning codes a :class:`ParsedStructure` may record.  A warning says
#: "the answer is usable but qualified"; it never hides a refusal.
FOUNDATION_WARNINGS: Final[tuple[str, ...]] = (
    "charge_from_formal_charges",
    "explicit_hydrogens_present",
    "format_inferred_from_content",
    "radicals_from_atom_radicals",
    "stereo_not_assigned",
)

# A private element-symbol pattern (the IR rejects a bad symbol as well; the two
# layers are deliberately independent, because a DTO can reach this module from a
# provider and never pass through a dataclass constructor of the IR).
_ELEMENT_RE: Final = re.compile(r"^[A-Z][a-z]?$")
_DIGEST_RE: Final = re.compile(r"^[0-9a-f]{64}$")
_INDEX_RE: Final = re.compile(r"^(?:0|[1-9][0-9]*)$")

_EMPTY_STEREO: Final[Mapping[str, str]] = MappingProxyType({})


class FoundationTypeError(ValueError, TypeError):
    """A foundation DTO was constructed with an out-of-contract value."""


def _require_text(value: object, where: str) -> str:
    """Return *value* as a non-empty stripped string."""
    if not isinstance(value, str) or not value.strip():
        raise FoundationTypeError(f"{where}: expected a non-empty string, got {value!r}")
    return value


def _require_format(value: object, where: str) -> str:
    """Return a format name from :data:`FOUNDATION_FORMATS`."""
    name = _require_text(value, where)
    if name not in FOUNDATION_FORMATS:
        raise FoundationTypeError(f"{where}: {name!r} is not one of {list(FOUNDATION_FORMATS)}")
    return name


def _require_symbols(value: object, where: str) -> tuple[str, ...]:
    """Return a non-empty tuple of element symbols."""
    if not isinstance(value, (tuple, list)):
        raise FoundationTypeError(f"{where}: expected a sequence of symbols, got {value!r}")
    symbols: list[str] = []
    for index, item in enumerate(value):
        symbol = _require_text(item, f"{where}[{index}]")
        if not _ELEMENT_RE.fullmatch(symbol):
            raise FoundationTypeError(f"{where}[{index}]: {symbol!r} is not an element symbol")
        symbols.append(symbol)
    if not symbols:
        raise FoundationTypeError(f"{where}: a structure must declare at least one atom")
    return tuple(symbols)


def _require_int_tuple(value: object, where: str) -> tuple[int, ...]:
    """Return a tuple of plain integers (bools rejected)."""
    if not isinstance(value, (tuple, list)):
        raise FoundationTypeError(f"{where}: expected a sequence of ints, got {value!r}")
    numbers: list[int] = []
    for index, item in enumerate(value):
        if isinstance(item, bool) or not isinstance(item, int):
            raise FoundationTypeError(f"{where}[{index}]: expected an int, got {item!r}")
        numbers.append(item)
    return tuple(numbers)


def _require_digest(value: object, where: str) -> str:
    """Return a lowercase sha256 digest, or ``""`` when no digest was computed."""
    if not isinstance(value, str):
        raise FoundationTypeError(f"{where}: expected a string digest, got {value!r}")
    if value == "":
        return value
    if not _DIGEST_RE.fullmatch(value):
        raise FoundationTypeError(
            f"{where}: expected a lowercase sha256 hex digest or an empty string, got {value!r}"
        )
    return value


def _require_closed(values: object, allowed: tuple[str, ...], where: str) -> tuple[str, ...]:
    """Return a tuple whose members all belong to the closed set *allowed*."""
    if not isinstance(values, (tuple, list)):
        raise FoundationTypeError(f"{where}: expected a sequence, got {values!r}")
    out: list[str] = []
    for index, item in enumerate(values):
        text = _require_text(item, f"{where}[{index}]")
        if text not in allowed:
            raise FoundationTypeError(f"{where}[{index}]: {text!r} is not one of {list(allowed)}")
        out.append(text)
    return tuple(out)


def _freeze_stereo(stereo: object, atom_count: int, where: str) -> Mapping[str, str]:
    """Validate and freeze a ``source-index -> stereo tag`` mapping."""
    if not isinstance(stereo, Mapping):
        raise FoundationTypeError(f"{where}: expected a mapping, got {stereo!r}")
    frozen: dict[str, str] = {}
    for key in sorted(stereo):
        text_key = _require_text(key, f"{where}.key")
        if not _INDEX_RE.fullmatch(text_key):
            raise FoundationTypeError(
                f"{where}[{text_key!r}]: the key must be a decimal source-order atom index"
            )
        index = int(text_key)
        if index >= atom_count:
            raise FoundationTypeError(
                f"{where}[{text_key!r}]: source index {index} is outside the structure "
                f"({atom_count} atom(s))"
            )
        tag = _require_text(stereo[key], f"{where}[{text_key!r}]")
        if tag not in STEREO_TAGS:
            raise FoundationTypeError(
                f"{where}[{text_key!r}]: {tag!r} is not one of {list(STEREO_TAGS)}"
            )
        frozen[text_key] = tag
    return MappingProxyType(frozen)


def _require_bond_order(order: object, where: str) -> int | str:
    """Return a bond order from the single bond-order definition in the IR."""
    if isinstance(order, bool) or not isinstance(order, (int, str)):
        raise FoundationTypeError(f"{where}: expected 1/2/3/'aromatic', got {order!r}")
    if order not in BOND_ORDERS:
        raise FoundationTypeError(
            f"{where}: bond order must be one of {list(BOND_ORDERS)}, got {order!r}"
        )
    return order


@dataclass(frozen=True, slots=True)
class FoundationBond:
    """One bond of a neutral graph; endpoints are **source-order atom positions**.

    A ``NormalizedStructure`` needs a graph so a provider can judge valence and
    aromaticity.  The endpoints are positions in ``atom_symbols`` (never IR
    ``atom_uid`` values, never software handles), so the DTO stays portable and a
    caller can always tell which atom of the source document is meant.
    """

    a_index: int
    b_index: int
    order: int | str = 1

    def __post_init__(self) -> None:
        for name, value in (("a_index", self.a_index), ("b_index", self.b_index)):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise FoundationTypeError(
                    f"bond.{name}: expected a non-negative source index, got {value!r}"
                )
        if self.a_index == self.b_index:
            raise FoundationTypeError(
                f"bond: self-bond on source index {self.a_index} (a bond connects two atoms)"
            )
        _require_bond_order(self.order, "bond.order")

    def to_dict(self) -> dict[str, int | str]:
        """Return the JSON-encodable wire mapping."""
        return {"a_index": self.a_index, "b_index": self.b_index, "order": self.order}


@dataclass(frozen=True, slots=True)
class ParsedStructure:
    """What a source document declares, in **source atom order**, without uids.

    Attributes:
        format: Member of :data:`FOUNDATION_FORMATS`.
        atom_symbols: Element symbols in source order; there is deliberately no
            ``atom_uid`` here -- the Chemical IR assigns uids on import.
        charge: Total charge the source declares (or that formal charges imply).
        multiplicity: Spin multiplicity the source declares; ``1`` is only used
            when the source is closed-shell by construction (a SMILES/molfile is).
        stereo: ``decimal source index -> STEREO_TAGS``; an absent key means
            nothing was assigned.
        source_digest: Lowercase sha256 of the source bytes, or ``""`` when the
            caller supplied no digest (never invented here).
        warnings: Codes from :data:`FOUNDATION_WARNINGS`.
        errors: Neutral prose for a partially failed parse; a hard failure is a
            typed refusal, never a silent entry here.
        source_text: **Transport-only** field: the exact document text this record
            was parsed from, kept so the graph can be re-derived
            (``normalize_structure`` / ``validate_structure``) without a hidden
            provider cache.  It is a plain string, never a toolkit handle, it is
            deliberately **not** part of :meth:`to_dict` (the wire shape identifies
            the document by ``source_digest``), and it must never be persisted into
            an IR / plan / recipe payload -- it exists for one call chain and dies
            with it.
    """

    format: str
    atom_symbols: tuple[str, ...]
    charge: int = 0
    multiplicity: int = 1
    stereo: Mapping[str, str] = field(default_factory=lambda: _EMPTY_STEREO)
    source_digest: str = ""
    warnings: tuple[str, ...] = ()
    errors: tuple[str, ...] = ()
    source_text: str = ""

    def __post_init__(self) -> None:
        _require_format(self.format, "parsed.format")
        symbols = _require_symbols(self.atom_symbols, "parsed.atom_symbols")
        object.__setattr__(self, "atom_symbols", symbols)
        for name, value in (("charge", self.charge), ("multiplicity", self.multiplicity)):
            if isinstance(value, bool) or not isinstance(value, int):
                raise FoundationTypeError(f"parsed.{name}: expected an int, got {value!r}")
        if self.multiplicity < 1:
            raise FoundationTypeError(
                f"parsed.multiplicity: expected a positive int, got {self.multiplicity}"
            )
        object.__setattr__(
            self, "stereo", _freeze_stereo(self.stereo, len(symbols), "parsed.stereo")
        )
        _require_digest(self.source_digest, "parsed.source_digest")
        object.__setattr__(
            self, "warnings", _require_closed(self.warnings, FOUNDATION_WARNINGS, "parsed.warnings")
        )
        object.__setattr__(
            self,
            "errors",
            tuple(_require_text(item, "parsed.errors") for item in self.errors),
        )
        if not isinstance(self.source_text, str):
            raise FoundationTypeError("parsed.source_text: expected a string")

    @property
    def atom_count(self) -> int:
        """Number of atoms in source order."""
        return len(self.atom_symbols)

    def to_dict(self) -> dict[str, object]:
        """Return the JSON-encodable wire mapping (sorted keys, no third-party value)."""
        return {
            "atom_symbols": list(self.atom_symbols),
            "charge": self.charge,
            "errors": list(self.errors),
            "format": self.format,
            "multiplicity": self.multiplicity,
            "source_digest": self.source_digest,
            "stereo": dict(self.stereo),
            "warnings": list(self.warnings),
        }


@dataclass(frozen=True, slots=True)
class NormalizedStructure:
    """A neutral graph a provider can actually judge (valence/aromaticity/identity).

    ``ParsedStructure`` is what the source *said*; this is the same molecule with
    its graph, per-atom formal charges and a canonical connectivity spelling
    attached.  It is still a pure record: no third-party object, no coordinates.

    Attributes:
        format: Member of :data:`FOUNDATION_FORMATS` (the source format).
        atom_symbols: Element symbols in source order (unchanged by normalisation).
        formal_charges: Per-atom formal charge, same order as ``atom_symbols``.
        bonds: Perceived bonds between source-order positions.
        charge: Total charge of the normalised graph.
        multiplicity: Spin multiplicity of the normalised graph.
        stereo: ``decimal source index -> STEREO_TAGS`` after normalisation.
        canonical_smiles: Canonical, hydrogen-suppressed and isomeric SMILES of
            the graph; ``""`` when the provider could not produce one (then
            identity must be refused rather than re-derived from a guess).
        source_digest: Digest of the source the structure came from (``""`` ok).
        warnings: Codes from :data:`FOUNDATION_WARNINGS`.
    """

    format: str
    atom_symbols: tuple[str, ...]
    formal_charges: tuple[int, ...] = ()
    bonds: tuple[FoundationBond, ...] = ()
    charge: int = 0
    multiplicity: int = 1
    stereo: Mapping[str, str] = field(default_factory=lambda: _EMPTY_STEREO)
    canonical_smiles: str = ""
    source_digest: str = ""
    warnings: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _require_format(self.format, "normalized.format")
        symbols = _require_symbols(self.atom_symbols, "normalized.atom_symbols")
        object.__setattr__(self, "atom_symbols", symbols)
        charges = _require_int_tuple(self.formal_charges, "normalized.formal_charges")
        if charges and len(charges) != len(symbols):
            raise FoundationTypeError(
                "normalized.formal_charges: expected one charge per atom "
                f"({len(symbols)}), got {len(charges)}"
            )
        object.__setattr__(self, "formal_charges", charges)
        for bond in self.bonds:
            if not isinstance(bond, FoundationBond):
                raise FoundationTypeError(
                    f"normalized.bonds: expected FoundationBond, got {type(bond).__name__}"
                )
            for endpoint in (bond.a_index, bond.b_index):
                if endpoint >= len(symbols):
                    raise FoundationTypeError(
                        f"normalized.bonds: endpoint {endpoint} is outside the structure "
                        f"({len(symbols)} atom(s))"
                    )
        for name, value in (("charge", self.charge), ("multiplicity", self.multiplicity)):
            if isinstance(value, bool) or not isinstance(value, int):
                raise FoundationTypeError(f"normalized.{name}: expected an int, got {value!r}")
        if self.multiplicity < 1:
            raise FoundationTypeError(
                f"normalized.multiplicity: expected a positive int, got {self.multiplicity}"
            )
        object.__setattr__(
            self, "stereo", _freeze_stereo(self.stereo, len(symbols), "normalized.stereo")
        )
        if not isinstance(self.canonical_smiles, str):
            raise FoundationTypeError("normalized.canonical_smiles: expected a string")
        _require_digest(self.source_digest, "normalized.source_digest")
        object.__setattr__(
            self,
            "warnings",
            _require_closed(self.warnings, FOUNDATION_WARNINGS, "normalized.warnings"),
        )

    @property
    def atom_count(self) -> int:
        """Number of atoms in source order."""
        return len(self.atom_symbols)

    def to_dict(self) -> dict[str, object]:
        """Return the JSON-encodable wire mapping."""
        return {
            "atom_symbols": list(self.atom_symbols),
            "bonds": [bond.to_dict() for bond in self.bonds],
            "canonical_smiles": self.canonical_smiles,
            "charge": self.charge,
            "formal_charges": list(self.formal_charges),
            "format": self.format,
            "multiplicity": self.multiplicity,
            "source_digest": self.source_digest,
            "stereo": dict(self.stereo),
            "warnings": list(self.warnings),
        }


@dataclass(frozen=True, slots=True)
class FoundationIssue:
    """One neutral finding of a structure validation.

    Attributes:
        code: Member of :data:`FOUNDATION_ISSUE_CODES`.
        severity: Member of :data:`ISSUE_SEVERITIES`.
        message: Deterministic prose about what could not be validated.
        field_path: Positional path into the DTO (``atoms[3]``, ``bonds[1].order``).
    """

    code: str
    severity: str
    message: str
    field_path: str = ""

    def __post_init__(self) -> None:
        if self.code not in FOUNDATION_ISSUE_CODES:
            raise FoundationTypeError(
                f"issue.code: {self.code!r} is not one of {list(FOUNDATION_ISSUE_CODES)}"
            )
        if self.severity not in ISSUE_SEVERITIES:
            raise FoundationTypeError(
                f"issue.severity: must be one of {list(ISSUE_SEVERITIES)}, got {self.severity!r}"
            )
        _require_text(self.message, "issue.message")
        if not isinstance(self.field_path, str):
            raise FoundationTypeError(
                f"issue.field_path: expected a string, got {self.field_path!r}"
            )

    def to_dict(self) -> dict[str, str]:
        """Return the JSON-encodable wire mapping."""
        return {
            "code": self.code,
            "field_path": self.field_path,
            "message": self.message,
            "severity": self.severity,
        }


@dataclass(frozen=True, slots=True)
class StructureValidation:
    """The result of validating one structure.

    ``ok`` is not free-standing: it must agree with ``issues`` (an ``error``
    issue means ``ok is False``), so a caller cannot read "ok" while an error
    issue sits next to it.
    """

    ok: bool
    issues: tuple[FoundationIssue, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.ok, bool):
            raise FoundationTypeError(f"validation.ok: expected a bool, got {self.ok!r}")
        for issue in self.issues:
            if not isinstance(issue, FoundationIssue):
                raise FoundationTypeError(
                    f"validation.issues: expected FoundationIssue, got {type(issue).__name__}"
                )
        has_error = any(issue.severity == "error" for issue in self.issues)
        if self.ok and has_error:
            raise FoundationTypeError(
                "validation.ok: cannot be True while an error-severity issue is present"
            )
        if not self.ok and not has_error:
            raise FoundationTypeError(
                "validation.ok: cannot be False without an error-severity issue; an "
                "undecidable structure is a typed refusal, not a failed validation"
            )

    def codes(self) -> tuple[str, ...]:
        """Sorted distinct issue codes."""
        return tuple(sorted({issue.code for issue in self.issues}))

    def to_dict(self) -> dict[str, object]:
        """Return the JSON-encodable wire mapping."""
        return {"issues": [issue.to_dict() for issue in self.issues], "ok": self.ok}


@dataclass(frozen=True, slots=True)
class StructureComparison:
    """A neutral comparison of two normalised structures.

    ``same_stereo`` is only meaningful together with ``same_connectivity``: two
    graphs with different connectivity are never "the same stereo".

    Attributes:
        same_connectivity: Whether the two graphs are the same molecule ignoring
            stereo (same atoms in the same arrangement).
        same_stereo: Whether the two graphs are also the same stereo isomer.
        charge_delta: ``a.charge - b.charge`` (a signed integer, never a float).
        atom_count_delta: ``a.atom_count - b.atom_count``.
        warnings: Closed-set qualifiers; empty when the comparison is exact.
    """

    same_connectivity: bool
    same_stereo: bool
    charge_delta: int = 0
    atom_count_delta: int = 0
    warnings: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        for name, value in (
            ("same_connectivity", self.same_connectivity),
            ("same_stereo", self.same_stereo),
        ):
            if not isinstance(value, bool):
                raise FoundationTypeError(f"comparison.{name}: expected a bool, got {value!r}")
        if self.same_stereo and not self.same_connectivity:
            raise FoundationTypeError(
                "comparison.same_stereo: cannot be True while same_connectivity is False"
            )
        for name, value in (
            ("charge_delta", self.charge_delta),
            ("atom_count_delta", self.atom_count_delta),
        ):
            if isinstance(value, bool) or not isinstance(value, int):
                raise FoundationTypeError(f"comparison.{name}: expected an int, got {value!r}")
        if not isinstance(self.warnings, tuple):
            raise FoundationTypeError("comparison.warnings: expected a tuple")
        for index, item in enumerate(self.warnings):
            _require_text(item, f"comparison.warnings[{index}]")

    def to_dict(self) -> dict[str, object]:
        """Return the JSON-encodable wire mapping."""
        return {
            "atom_count_delta": self.atom_count_delta,
            "charge_delta": self.charge_delta,
            "same_connectivity": self.same_connectivity,
            "same_stereo": self.same_stereo,
            "warnings": list(self.warnings),
        }


@dataclass(frozen=True, slots=True)
class AtomMapping:
    """A **chemistry-graph** atom correspondence between two structures.

    This is explicitly not an electron-flow (mechanism) mapping: a graph mapping
    can say "this atom is that atom" but it cannot say which bond electrons moved.
    A result of this type must never be presented as a validated electron-flow
    mapping, which is why the port refuses :meth:`~ChemistryFoundationPort.map_atoms`
    by default (see the port docstring).

    Attributes:
        pairs: ``(a_index, b_index)`` source-order pairs; a bijection when the
            mapping is complete.
        basis: What the mapping is based on, e.g. ``"chemistry_graph_mapping"``.
        complete: Whether every atom of both graphs appears exactly once.
    """

    pairs: tuple[tuple[int, int], ...] = ()
    basis: str = "chemistry_graph_mapping"
    complete: bool = False

    def __post_init__(self) -> None:
        seen_a: set[int] = set()
        seen_b: set[int] = set()
        for index, pair in enumerate(self.pairs):
            if not isinstance(pair, tuple) or len(pair) != 2:
                raise FoundationTypeError(
                    f"mapping.pairs[{index}]: expected an (a_index, b_index) pair, got {pair!r}"
                )
            for side, value in zip(("a_index", "b_index"), pair):
                if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                    raise FoundationTypeError(
                        f"mapping.pairs[{index}].{side}: expected a non-negative int, got {value!r}"
                    )
            if pair[0] in seen_a or pair[1] in seen_b:
                raise FoundationTypeError(
                    f"mapping.pairs[{index}]: {pair!r} reuses an atom; a mapping is one-to-one"
                )
            seen_a.add(pair[0])
            seen_b.add(pair[1])
        _require_text(self.basis, "mapping.basis")
        if not isinstance(self.complete, bool):
            raise FoundationTypeError(f"mapping.complete: expected a bool, got {self.complete!r}")

    def to_dict(self) -> dict[str, object]:
        """Return the JSON-encodable wire mapping."""
        return {
            "basis": self.basis,
            "complete": self.complete,
            "pairs": [[a_index, b_index] for a_index, b_index in self.pairs],
        }
