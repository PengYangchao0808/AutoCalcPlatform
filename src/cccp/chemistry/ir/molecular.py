"""Frozen molecular Chemical IR (the per-species research object).

A :class:`MolecularIR` is an import-time scientific artefact: atoms, bonds,
stereo assignment, charge/multiplicity and the provenance of the import.  It is
**not** a software molecule handle and it carries no execution/platform state
(no job, queue, account, price, role or timestamps).

The ``atom_uid`` contract is the important part:

* an ``atom_uid`` is a **stable opaque import-time identifier**;
* an ``atom_uid`` is **NEVER** a software atom index (not a 0-based RDKit/ASE
  index, not a coordinate-array position, not a job-local index);
* the mapping from ``atom_uid`` back to the *source document* index lives in
  :class:`SourceRef.index_map` and is preserved, never dropped or recomputed.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Final, Literal

from cccp.analysis.research._common import (
    SchemaViolationError,
    require_int,
    require_string,
)
from cccp.chemistry.ir.unknown import Unknown

logger = logging.getLogger(__name__)

__all__ = [
    "BOND_ORDERS",
    "MOLECULAR_IR_SCHEMA_VERSION",
    "STEREO_STATUSES",
    "AtomIR",
    "BondIR",
    "IndexMapEntry",
    "MolecularIR",
    "MolecularIRError",
    "SourceRef",
    "StereoDoubleBondIR",
    "StereoSpec",
]

MOLECULAR_IR_SCHEMA_VERSION: Final = 1

#: Legal *perceived* bond orders.  A value outside this set is either an
#: :class:`~cccp.chemistry.ir.unknown.Unknown` or a contract violation.
BOND_ORDERS: tuple[int | str, ...] = (1, 2, 3, "aromatic")

STEREO_STATUSES: tuple[str, ...] = ("not_assigned", "assigned", "unknown")

_ELEMENT_PATTERN: Final = re.compile(r"^[A-Z][a-z]?$")
_SHA256_PATTERN: Final = re.compile(r"^[0-9a-f]{64}$")


class MolecularIRError(SchemaViolationError):
    """A molecular IR value is internally inconsistent or illegal."""


def _require_uid(value: object, where: str) -> str:
    uid = require_string(value, where)
    if uid.isdigit():
        raise MolecularIRError(
            f"{where}: {uid!r} looks like a software atom index; atom_uid is an opaque "
            "import-time identifier, never an index"
        )
    return uid


def _require_bond_order(value: object, where: str) -> int | str | Unknown:
    if isinstance(value, Unknown):
        return value
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise MolecularIRError(f"{where}: expected 1/2/3/'aromatic' or Unknown, got {value!r}")
    if value not in BOND_ORDERS:
        raise MolecularIRError(
            f"{where}: bond order must be one of {list(BOND_ORDERS)} or Unknown, got {value!r}"
        )
    return value


def _electrons(items: tuple[AtomIR, ...], charge: int) -> int:
    """Return the electron count, importing the shared periodic table lazily."""
    from cccp.utils.constants import ATOMIC_NUMBER

    total = 0
    for atom in items:
        atomic_number = ATOMIC_NUMBER.get(atom.element)
        if atomic_number is None:
            raise MolecularIRError(
                f"atoms[{atom.atom_uid}].element: {atom.element!r} has no accepted atomic number"
            )
        total += atomic_number
    return total - charge


@dataclass(frozen=True, slots=True)
class IndexMapEntry:
    """One ``atom_uid`` <-> source-document atom index pair."""

    atom_uid: str
    source_index: int

    def __post_init__(self) -> None:
        _require_uid(self.atom_uid, "index_map.atom_uid")
        require_int(self.source_index, "index_map.source_index", minimum=0)


@dataclass(frozen=True, slots=True)
class SourceRef:
    """Where a molecular IR came from, including the index map.

    Attributes:
        artifact_id: Stable identifier of the imported artefact.
        digest: Lowercase sha256 hex digest of the imported bytes (produced by
            :func:`cccp.analysis.identity.content_sha256`, never re-invented).
        relative_path: Workspace-relative posix path; absolute paths are
            rejected because serialised IRs must be relocatable.
        index_map: Mapping of every ``atom_uid`` to its source atom index.
    """

    artifact_id: str
    digest: str
    relative_path: str
    index_map: tuple[IndexMapEntry, ...] = ()

    def __post_init__(self) -> None:
        require_string(self.artifact_id, "source.artifact_id")
        digest = require_string(self.digest, "source.digest")
        if not _SHA256_PATTERN.fullmatch(digest):
            raise MolecularIRError(
                f"source.digest: expected a lowercase sha256 hex digest, got {digest!r}"
            )
        path = require_string(self.relative_path, "source.relative_path")
        if (
            path.startswith(("/", "\\"))
            or ":" in path
            or ".." in path.replace("\\", "/").split("/")
        ):
            raise MolecularIRError(
                f"source.relative_path: {path!r} must be workspace-relative (no absolute "
                "paths, no parent traversal)"
            )
        seen: set[int] = set()
        for entry in self.index_map:
            if entry.source_index in seen:
                raise MolecularIRError(
                    f"source.index_map: duplicate source_index {entry.source_index}"
                )
            seen.add(entry.source_index)


@dataclass(frozen=True, slots=True)
class AtomIR:
    """One imported atom; ``atom_uid`` is opaque and stable (never an index)."""

    atom_uid: str
    element: str
    isotope: int | Unknown = Unknown()
    formal_charge: int | Unknown = Unknown()
    radical_electrons: int | Unknown = Unknown()

    def __post_init__(self) -> None:
        _require_uid(self.atom_uid, "atom.atom_uid")
        element = require_string(self.element, f"atom[{self.atom_uid}].element")
        if not _ELEMENT_PATTERN.fullmatch(element):
            raise MolecularIRError(f"atom[{self.atom_uid}].element: {element!r} is not a symbol")
        if not isinstance(self.isotope, Unknown):
            require_int(self.isotope, f"atom[{self.atom_uid}].isotope", minimum=1)
        if not isinstance(self.formal_charge, Unknown):
            require_int(self.formal_charge, f"atom[{self.atom_uid}].formal_charge")
        if not isinstance(self.radical_electrons, Unknown):
            require_int(
                self.radical_electrons, f"atom[{self.atom_uid}].radical_electrons", minimum=0
            )


@dataclass(frozen=True, slots=True)
class BondIR:
    """One perceived bond between two ``atom_uid`` values."""

    a_uid: str
    b_uid: str
    order: int | str | Unknown = Unknown("not_derived_from_bond_perception")

    def __post_init__(self) -> None:
        _require_uid(self.a_uid, "bond.a_uid")
        _require_uid(self.b_uid, "bond.b_uid")
        if self.a_uid == self.b_uid:
            raise MolecularIRError(f"bond: self-bond on atom_uid {self.a_uid!r}")
        _require_bond_order(self.order, f"bond[{self.a_uid}^{self.b_uid}].order")


@dataclass(frozen=True, slots=True)
class StereoDoubleBondIR:
    """One stereo-assigned double bond (atom_uid pair)."""

    a_uid: str
    b_uid: str

    def __post_init__(self) -> None:
        _require_uid(self.a_uid, "stereo.double_bond.a_uid")
        _require_uid(self.b_uid, "stereo.double_bond.b_uid")
        if self.a_uid == self.b_uid:
            raise MolecularIRError(f"stereo double bond: self-bond on {self.a_uid!r}")


@dataclass(frozen=True, slots=True)
class StereoSpec:
    """Stereo assignment carried by the import (never invented later)."""

    status: Literal["not_assigned", "assigned", "unknown"] = "not_assigned"
    centers: tuple[str, ...] = ()
    double_bonds: tuple[StereoDoubleBondIR, ...] = ()

    def __post_init__(self) -> None:
        if self.status not in STEREO_STATUSES:
            raise MolecularIRError(
                f"stereo.status must be one of {list(STEREO_STATUSES)}, got {self.status!r}"
            )
        if self.status == "assigned" and not (self.centers or self.double_bonds):
            raise MolecularIRError(
                "stereo.status is 'assigned' but no stereo center or double bond is declared"
            )
        seen: set[str] = set()
        for uid in self.centers:
            _require_uid(uid, "stereo.centers")
            if uid in seen:
                raise MolecularIRError(f"stereo.centers: duplicate atom_uid {uid!r}")
            seen.add(uid)


@dataclass(frozen=True, slots=True)
class MolecularIR:
    """Frozen molecular research object (``molecular-ir.schema.json`` v1).

    Attributes:
        source: Import provenance plus the ``atom_uid`` -> source index map.
        revision: Monotonic revision of this IR object; a value below 1 is
            rejected as a stale/unset revision rather than read as ``rev 0``.
        atoms: Imported atoms in source order.
        bonds: Perceived bonds (``order`` may be :class:`Unknown` when bond
            perception was not run).
        stereo: Stereo assignment carried by the import.
        charge: Total molecular charge, or :class:`Unknown`.
        multiplicity: Total spin multiplicity, or :class:`Unknown`.  A concrete
            multiplicity next to an unknown charge is rejected: it cannot be
            derived and would be a filled guess.
        schema_version: Contract major version; only ``1`` is readable.
    """

    source: SourceRef
    revision: int
    atoms: tuple[AtomIR, ...]
    bonds: tuple[BondIR, ...] = ()
    stereo: StereoSpec = StereoSpec()
    charge: int | Unknown = Unknown()
    multiplicity: int | Unknown = Unknown()
    schema_version: int = MOLECULAR_IR_SCHEMA_VERSION

    def __post_init__(self) -> None:
        if isinstance(self.schema_version, bool) or self.schema_version != (
            MOLECULAR_IR_SCHEMA_VERSION
        ):
            raise MolecularIRError(
                f"schema_version {self.schema_version!r} is not readable; only "
                f"{MOLECULAR_IR_SCHEMA_VERSION} is a canonical molecular IR"
            )
        require_int(self.revision, "revision", minimum=1)
        if not self.atoms:
            raise MolecularIRError("atoms: a molecular IR must declare at least one atom")

        uids: set[str] = set()
        for atom in self.atoms:
            if atom.atom_uid in uids:
                raise MolecularIRError(f"atoms: duplicate atom_uid {atom.atom_uid!r}")
            uids.add(atom.atom_uid)

        mapped = {entry.atom_uid for entry in self.source.index_map}
        if mapped != uids:
            missing = sorted(uids - mapped)
            extra = sorted(mapped - uids)
            raise MolecularIRError(
                "source.index_map must map every atom_uid to its source index; "
                f"missing {missing}, unknown {extra}"
            )

        pairs: set[frozenset[str]] = set()
        for bond in self.bonds:
            for uid in (bond.a_uid, bond.b_uid):
                if uid not in uids:
                    raise MolecularIRError(f"bonds: unknown atom_uid {uid!r}")
            pair = frozenset((bond.a_uid, bond.b_uid))
            if pair in pairs:
                raise MolecularIRError(
                    f"bonds: duplicate bond {bond.a_uid!r}-{bond.b_uid!r} (order is not a "
                    "second bond)"
                )
            pairs.add(pair)

        for uid in self.stereo.centers:
            if uid not in uids:
                raise MolecularIRError(f"stereo.centers: unknown atom_uid {uid!r}")
        for double_bond in self.stereo.double_bonds:
            for uid in (double_bond.a_uid, double_bond.b_uid):
                if uid not in uids:
                    raise MolecularIRError(f"stereo.double_bonds: unknown atom_uid {uid!r}")

        if not isinstance(self.charge, Unknown):
            require_int(self.charge, "charge")
        if not isinstance(self.multiplicity, Unknown):
            require_int(self.multiplicity, "multiplicity", minimum=1)
            if isinstance(self.charge, Unknown):
                raise MolecularIRError(
                    "multiplicity is concrete while charge is explicitly unknown; an "
                    "unperceived multiplicity must stay Unknown, never a filled singlet"
                )
            electrons = _electrons(self.atoms, int(self.charge))
            expected_parity = "even" if electrons % 2 else "odd"
            if int(self.multiplicity) % 2 == (1 if electrons % 2 else 0):
                raise MolecularIRError(
                    f"multiplicity {self.multiplicity} is chemically impossible for "
                    f"{electrons} electrons (a closed-shell/half-filled count needs an "
                    f"{expected_parity} multiplicity); an unperceived multiplicity is never "
                    "filled with a guess"
                )
