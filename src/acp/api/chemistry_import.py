"""Server-side import → Chemical IR construction (ACP3 C1 loop closure).

A client can *describe* an import ("this SMILES", "this MDL block", "this XYZ
text", "this saved structure asset"), but three facts an honest Chemical IR needs
are **server-side facts** and cannot be claimed by a client:

* ``source.digest`` — the content digest of the exact bytes that were parsed;
* ``source.relative_path`` — the workspace-relative location the IR records;
* ``bonds`` — the graph, which only structural perception can produce.

``POST /api/v2/chemistry/import`` answers with the IR the server actually built;
this module is that construction and nothing else.

Purity contract
---------------
This module is **pure with respect to the store**: no store write, no
job/attempt/queue row, no draft, no prepare enqueue, no remote transfer, no
software probe, no indexer start.  Reading one saved structure asset is the only
store access and it is a read (the scheduler service is imported lazily inside
:func:`read_document`, so importing this module needs no scheduler and no
database).  ``manager.store.counts()`` is identical before and after every call
(pinned by ``tests/test_acp_api_chemistry_import.py``).

What is *not* invented here
---------------------------
* **Bonds** come from the Foundation provider's ``normalize_structure`` graph
  (source-order endpoints + the neutral bond order).  This module never
  hand-rolls valence, aromaticity or a bond order.  When the provider is absent
  or refuses, ``bonds`` stays empty, ``foundation.available`` is ``False`` with a
  closed-set ``reason``, and a ``perception_unavailable:<reason>`` warning is
  emitted — so "no bonds because nothing was perceived" is distinguishable from
  "a species that has no bonds" (the latter is ``available: true`` with no
  perception warning).
* **Charge / multiplicity**: caller-supplied wins, then what the import source
  itself reported, and otherwise the explicit
  ``{"unknown_reason": "not_specified"}`` object.  ``0``/``1`` are never filled
  in as defaults.  A concrete multiplicity next to an unknown charge is dropped
  (with a warning) because it cannot be derived.
* **Diagnostics** are exactly what
  :func:`cccp.chemistry.semantic.validate_molecular` produces for the IR built
  here; this module duplicates no check.
* **``atom_uid``** values are ``a1..aN``, generated once per import, with the
  source order preserved in ``source.index_map``.  They are never a software
  atom index (the IR rejects digits-only uids).

The XYZ limitation (first-class, not an edge case)
--------------------------------------------------
XYZ is the most common structure format on this platform, and an XYZ document
carries **no graph at all**.  It is therefore never offered to the foundation:
:data:`cccp.chemistry.foundation.types.FOUNDATION_FORMATS` is the closed set
``ir | mol | smiles``, so a provider refused an XYZ text would be answering a
question outside its contract.  An XYZ import consequently answers atoms in
source order with ``bonds: []``, ``foundation.available: false`` and the
``bond_perception_skipped:source_format_not_perceived`` warning: that empty list
**must not be read as "this species has no bonds"**, only as "no bond was
perceived".  Closing the gap is a *perception* problem (an XYZ-capable path —
known charge/multiplicity plus ``DetermineBonds``-class bond perception), owned
by a later A slice; it is deliberately **not** solved here by inferring bonds
from distances or valence, which would turn a guess into an IR fact.

Author: ACP3 A line (C1).
"""

from __future__ import annotations

import hashlib
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType
from typing import Any, Final

from cccp.analysis.identity import identity_fingerprint
from cccp.chemistry.foundation.errors import (
    FoundationError,
    FoundationUnavailable,
    FoundationUnsupported,
)
from cccp.chemistry.ir.codec import molecular_ir_to_dict
from cccp.chemistry.ir.molecular import (
    AtomIR,
    BondIR,
    IndexMapEntry,
    MolecularIR,
    MolecularIRError,
    SourceRef,
    StereoDoubleBondIR,
    StereoSpec,
)
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.semantic.checks import validate_molecular

__all__ = [
    "FORMAT_HINT_ALIASES",
    "IMPORT_INPUT_RULES",
    "IMPORT_SCHEMA_ID",
    "PERCEPTION_WARNING_PREFIX",
    "SOURCE_FORMATS",
    "SOURCE_KINDS",
    "UNKNOWN_CHARGE_REASON",
    "UNKNOWN_MULTIPLICITY_REASON",
    "ChemistryImportError",
    "DocumentText",
    "ImportSource",
    "default_foundation",
    "document_digest",
    "import_preview",
    "read_document",
]

logger = logging.getLogger(__name__)

#: Schema id of the import wire shape (``acp3.chemistry.import.v1``).
IMPORT_SCHEMA_ID: Final = "acp3.chemistry.import.v1"

#: Closed ``source.kind`` vocabulary this surface accepts.
SOURCE_KINDS: Final[tuple[str, ...]] = ("smiles", "molfile", "xyz", "asset_id")

#: Closed ``source.kind`` -> the neutral document format it denotes.  A saved
#: asset is an XYZ structure document (that is what the scheduler exposes).
SOURCE_FORMATS: Final[Mapping[str, str]] = MappingProxyType(
    {"smiles": "smiles", "molfile": "mol", "xyz": "xyz", "asset_id": "xyz"}
)

#: ``format_hint`` aliases; a hint may only confirm the kind, never override it.
FORMAT_HINT_ALIASES: Final[Mapping[str, str]] = MappingProxyType(
    {
        "mdl": "mol",
        "mol": "mol",
        "molfile": "mol",
        "sdf": "mol",
        "smi": "smiles",
        "smiles": "smiles",
        "xyz": "xyz",
    }
)

#: File suffix recorded for a synthesized ``source.relative_path``.
_FORMAT_SUFFIXES: Final[Mapping[str, str]] = MappingProxyType(
    {"smiles": "smi", "mol": "mol", "xyz": "xyz"}
)

#: Closed set of ``params.rule`` values a rejected import can carry.
IMPORT_INPUT_RULES: Final[tuple[str, ...]] = (
    "source_kind_unknown",
    "source_value_missing",
    "source_undecodable",
    "format_hint_unsupported",
    "format_hint_conflict",
    "relative_path_invalid",
    "foundation_required",
    "charge_invalid",
    "multiplicity_invalid",
    "asset_id_invalid",
    "asset_not_found",
    "asset_unreadable",
    "asset_remote_unsupported",
)

#: Warning prefix recording *why* bond perception did not run.
PERCEPTION_WARNING_PREFIX: Final = "perception_unavailable:"

#: Warning prefix re-exporting a closed-set provider warning code.
FOUNDATION_WARNING_PREFIX: Final = "foundation_warning:"

#: Warning emitted for a source document that carries no graph at all.
_NO_GRAPH_WARNING: Final = "bond_perception_skipped:source_format_not_perceived"

#: Explicit-unknown reasons used when neither the caller nor the source said.
UNKNOWN_CHARGE_REASON: Final = "not_specified"
UNKNOWN_MULTIPLICITY_REASON: Final = "not_specified"

#: Warning emitted when a concrete multiplicity had to be dropped (unknown charge).
_MULTIPLICITY_DROPPED: Final = "multiplicity_dropped:charge_is_unknown"

#: Warning emitted when the provider's multiplicity cannot be reconciled.
_MULTIPLICITY_INCONSISTENT: Final = "multiplicity_dropped:parity_not_reconcilable"

#: Warning emitted when an E/Z tag cannot be tied to exactly one perceived bond.
_STEREO_BOND_UNRESOLVED: Final = "stereo_double_bond_unresolved"

#: Warning emitted when normalisation returned a graph of a different size.
_GRAPH_SIZE_MISMATCH: Final = "bond_perception_dropped:graph_atom_count_differs"

_ELEMENT_TOKEN: Final = re.compile(r"^[A-Z][a-z]?$")
_COUNTS_LINE: Final = re.compile(r"^\s*\d+\s+\d+")

#: Bond orders that can carry an E/Z tag (derived from the IR's closed set).
_STEREO_ORDERS: Final[tuple[int | str, ...]] = (2, "aromatic")

_EMPTY_STEREO: Final[Mapping[str, str]] = MappingProxyType({})


# ---------------------------------------------------------------------------
# Typed request errors (mapped onto the frozen ``input_invalid`` envelope)
# ---------------------------------------------------------------------------


class ChemistryImportError(ValueError):
    """An import request cannot be built into an honest Chemical IR.

    This is a *request* problem (an unknown kind, an undecodable document, an
    unreachable asset, a hint that contradicts the kind), not a science
    outcome: the router turns it into the frozen ``input_invalid`` envelope
    carrying ``params.rule``/``params.where``.  It never becomes a 500 and never
    a partially-filled IR.

    Attributes:
        rule: One of :data:`IMPORT_INPUT_RULES`.
        where: Dotted request location the rejection is about.
        message: Plain-language reason (deterministic, never a narration).
        status: HTTP status the router answers with (``422`` for a malformed
            request; ``409`` for "the asset exists but this zero-side-effect
            surface must not fetch it").
    """

    def __init__(self, message: str, *, rule: str, where: str, status: int = 422) -> None:
        if rule not in IMPORT_INPUT_RULES:
            raise ValueError(f"import rule {rule!r} is not one of {list(IMPORT_INPUT_RULES)}")
        self.rule = rule
        self.where = where
        self.message = message
        self.status = int(status)
        super().__init__(message)


# ---------------------------------------------------------------------------
# Value objects
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ImportSource:
    """One import source exactly as the request carried it.

    ``charge``/``multiplicity`` are the **caller-supplied** values (``None`` =
    the caller did not say), so "not supplied" stays distinguishable from an
    explicit ``0``/``1``.
    """

    kind: str
    value: str
    relative_path: str | None = None
    charge: int | None = None
    multiplicity: int | None = None


@dataclass(frozen=True, slots=True)
class DocumentText:
    """The exact document text that will be parsed, plus the facts about it.

    Attributes:
        text: The document text handed to perception (the exact bytes digested).
        digest: Bare lowercase sha256 hex of those bytes (no prefix, no second
            scheme — see :func:`document_digest`).
        format: The neutral document format (``smiles`` | ``mol`` | ``xyz``).
        relative_path: Workspace-relative location this document records, or
            ``None`` when the caller supplied none and the kind has none.
        reported_charge: Total charge the *source itself* reported, if any.
        reported_multiplicity: Spin multiplicity the source itself reported.
        warnings: Document-level warnings (never a filled value).
    """

    text: str
    digest: str
    format: str
    relative_path: str | None = None
    reported_charge: int | None = None
    reported_multiplicity: int | None = None
    warnings: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class _Perception:
    """What structural perception actually produced for one document."""

    atom_symbols: tuple[str, ...]
    bonds: tuple[tuple[int, int, int | str], ...] = ()
    formal_charges: tuple[int, ...] | None = None
    stereo: Mapping[str, str] = field(default_factory=lambda: _EMPTY_STEREO)
    charge: int | None = None
    multiplicity: int | None = None
    available: bool = False
    reason: str | None = None
    warnings: tuple[str, ...] = ()


# ---------------------------------------------------------------------------
# Digests and document acquisition
# ---------------------------------------------------------------------------


def document_digest(data: bytes) -> str:
    """Return the bare lowercase sha256 of the exact imported bytes.

    This is :func:`cccp.analysis.identity.content_sha256`'s documented contract
    (bare lowercase hex, no ``sha256:`` prefix, no second scheme) applied to the
    bytes already in hand: that function is path-bound and persisting an
    in-memory document just to hash it would be a side effect this surface must
    not perform.  One helper, one algorithm, one convention.
    """
    return hashlib.sha256(data).hexdigest()


def _require_text(source: ImportSource) -> str:
    """Return the source value, or reject a request that carries none."""
    if not isinstance(source.value, str) or not source.value.strip():
        raise ChemistryImportError(
            "source.value must be the document text (or the asset id) and must not be empty",
            rule="source_value_missing",
            where="source.value",
        )
    return source.value


def _document_format(kind: str, format_hint: str | None) -> str:
    """Resolve the neutral format of *kind*, letting a hint only confirm it."""
    expected = SOURCE_FORMATS[kind]
    if format_hint is None:
        return expected
    resolved = FORMAT_HINT_ALIASES.get(str(format_hint).strip().lower())
    if resolved is None:
        raise ChemistryImportError(
            f"format_hint {format_hint!r} is not one of {sorted(FORMAT_HINT_ALIASES)}",
            rule="format_hint_unsupported",
            where="format_hint",
        )
    if resolved != expected:
        raise ChemistryImportError(
            f"format_hint {format_hint!r} declares a {resolved} document but source.kind "
            f"{kind!r} is a {expected} document",
            rule="format_hint_conflict",
            where="format_hint",
        )
    return expected


def _is_remote_record(record: Any) -> bool:
    """Whether a job record ran remotely (its files are not readable locally)."""
    result = getattr(record, "result", None) or {}
    return bool(
        getattr(record, "remote_job_id", None)
        or (isinstance(result, Mapping) and result.get("lsf_job_id"))
        or (isinstance(result, Mapping) and result.get("execution_kind") == "remote")
    )


def _read_asset(manager: Any, asset_id: str) -> DocumentText:
    """Read one saved structure asset through the existing store/read path.

    The scheduler's :class:`~acp.scheduler.structure_sources.StructureSourceService`
    is the single reader of a structure source, so it is reused here (imported
    lazily: this module stays importable without the scheduler).  The service is
    built **without a fetcher**, so a remote job can never trigger a transfer
    from this endpoint — it answers a typed ``409`` instead.

    Args:
        manager: The application's job manager (its ``store`` + ``run_root``).
        asset_id: ``job_<job_id>:<rel_path>`` structure-source id.

    Raises:
        ChemistryImportError: The id is malformed, the asset does not exist, the
            job is remote, or the document cannot be read.
    """
    from acp.scheduler.structure_sources import StructureSourceService  # noqa: PLC0415 - lazy

    store = getattr(manager, "store", None)
    run_root = getattr(manager, "run_root", None)
    if store is None or run_root is None:
        raise ChemistryImportError(
            "the saved-structure store is not reachable from this surface, so the asset "
            "content digest cannot be established",
            rule="asset_unreadable",
            where="source.value",
            status=409,
        )
    try:
        job_id, rel_path = StructureSourceService.parse_source_id(asset_id)
    except ValueError as exc:
        raise ChemistryImportError(
            f"source.value {asset_id!r} is not a structure-source id "
            "(expected 'job_<job_id>:<relative path>')",
            rule="asset_id_invalid",
            where="source.value",
        ) from exc
    record = store.get(job_id)
    if record is None:
        raise ChemistryImportError(
            f"no saved structure asset {asset_id!r} exists",
            rule="asset_not_found",
            where="source.value",
        )
    if _is_remote_record(record):
        raise ChemistryImportError(
            f"saved structure asset {asset_id!r} belongs to a remote task; reading it "
            "would require a remote transfer, which this zero-side-effect import never "
            "performs",
            rule="asset_remote_unsupported",
            where="source.value",
            status=409,
        )
    service = StructureSourceService(store, Path(run_root))
    try:
        asset, _checksum = service.get(asset_id)
    except ValueError as exc:
        raise ChemistryImportError(
            f"saved structure asset {asset_id!r} could not be read: {exc}",
            rule="asset_unreadable",
            where="source.value",
        ) from exc
    text = str(asset.get("xyz") or "")
    if not text.strip():
        raise ChemistryImportError(
            f"saved structure asset {asset_id!r} carries no structure document",
            rule="asset_unreadable",
            where="source.value",
        )
    charge = asset.get("charge")
    multiplicity = asset.get("multiplicity")
    return DocumentText(
        text=text,
        digest=document_digest(text.encode("utf-8")),
        format="xyz",
        relative_path=rel_path,
        reported_charge=charge if isinstance(charge, int) else None,
        reported_multiplicity=multiplicity if isinstance(multiplicity, int) else None,
    )


def read_document(source: ImportSource, *, format_hint: str | None, manager: Any) -> DocumentText:
    """Resolve *source* into the exact document text, its format and its digest.

    Raises:
        ChemistryImportError: Unknown kind, empty value, unreachable asset.
    """
    if source.kind not in SOURCE_KINDS:
        raise ChemistryImportError(
            f"source.kind must be one of {list(SOURCE_KINDS)}, got {source.kind!r}",
            rule="source_kind_unknown",
            where="source.kind",
        )
    _require_text(source)
    document_format = _document_format(source.kind, format_hint)
    if source.kind == "asset_id":
        document = _read_asset(manager, source.value)
    else:
        document = DocumentText(
            text=source.value,
            digest=document_digest(source.value.encode("utf-8")),
            format=document_format,
        )
    if source.relative_path is not None:
        document = DocumentText(
            text=document.text,
            digest=document.digest,
            format=document.format,
            relative_path=_require_relative_path(source.relative_path),
            reported_charge=document.reported_charge,
            reported_multiplicity=document.reported_multiplicity,
        )
    return document


def _require_relative_path(value: str) -> str:
    """Return a valid workspace-relative path, or reject the request."""
    text = str(value)
    normalized = text.replace("\\", "/")
    if (
        not text.strip()
        or normalized.startswith("/")
        or ":" in normalized
        or ".." in normalized.split("/")
    ):
        raise ChemistryImportError(
            f"source.relative_path {value!r} must be a workspace-relative path "
            "(no absolute path, no drive letter, no parent traversal)",
            rule="relative_path_invalid",
            where="source.relative_path",
        )
    return normalized


# ---------------------------------------------------------------------------
# Source-order document readers (elements only, never a graph)
# ---------------------------------------------------------------------------


def _xyz_atom_symbols(text: str) -> tuple[str, ...]:
    """Return the element symbols of an XYZ document in **source order**."""
    lines = text.splitlines()
    while lines and not lines[0].strip():
        lines = lines[1:]
    try:
        atom_count = int(lines[0].strip())
    except (IndexError, ValueError) as exc:
        raise ChemistryImportError(
            "an XYZ document must start with its atom count",
            rule="source_undecodable",
            where="source.value",
        ) from exc
    if atom_count < 1:
        raise ChemistryImportError(
            f"the XYZ atom count {atom_count} declares no atom",
            rule="source_undecodable",
            where="source.value",
        )
    block = lines[2 : 2 + atom_count]
    if len(block) < atom_count:
        raise ChemistryImportError(
            f"the XYZ document declares {atom_count} atom(s) but carries {len(block)} row(s)",
            rule="source_undecodable",
            where="source.value",
        )
    symbols: list[str] = []
    for position, row in enumerate(block):
        fields = row.split()
        if not fields or not _ELEMENT_TOKEN.fullmatch(fields[0]):
            raise ChemistryImportError(
                f"XYZ atom row {position} does not start with an element symbol",
                rule="source_undecodable",
                where="source.value",
            )
        symbols.append(fields[0])
    return tuple(symbols)


def _molfile_atom_symbols(text: str) -> tuple[str, ...]:
    """Return the MDL atom-block element symbols in source order (no graph read).

    Only used when no perception provider can supply the atoms; the bond block is
    deliberately **not** read, because a declared bond order is not a perceived
    one and this surface never presents one as the other.
    """
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if not _COUNTS_LINE.match(line):
            continue
        fields = line.split()
        try:
            atom_count = int(fields[0])
        except (IndexError, ValueError):
            continue
        if atom_count < 1:
            continue
        block = lines[index + 1 : index + 1 + atom_count]
        if len(block) < atom_count:
            continue
        symbols: list[str] = []
        for row in block:
            columns = row.split()
            if len(columns) < 4 or not _ELEMENT_TOKEN.fullmatch(columns[3]):
                symbols = []
                break
            symbols.append(columns[3])
        if symbols:
            return tuple(symbols)
    raise ChemistryImportError(
        "the MDL block carries no readable atom block",
        rule="source_undecodable",
        where="source.value",
    )


# ---------------------------------------------------------------------------
# Structural perception (injected provider; never a hand-rolled graph)
# ---------------------------------------------------------------------------


def _no_provider(source_format: str) -> tuple[bool, str | None]:
    """Return ``(available, reason)`` for a document no provider can perceive."""
    if source_format == "xyz":
        return (False, "format_not_supported")
    return (False, "provider_not_configured")


def default_foundation() -> Any:
    """Return the shipped default perception provider.

    Used only when the application did not inject one.  Constructing it imports
    no toolkit (every provider import is lazy inside a method), and a missing
    backend stays a typed :class:`~cccp.chemistry.foundation.errors.FoundationUnavailable`
    refusal at call time — never an import-time crash and never a fabricated
    structure.
    """
    from cccp.chemistry.foundation.rdkit_provider import RDKitFoundation  # noqa: PLC0415 - lazy

    return RDKitFoundation()


def _perceive(
    document: DocumentText, *, foundation: Any
) -> _Perception:
    """Ask the injected provider for the atoms, graph and reported charge.

    Degradation is explicit in both directions:

    * a document that carries no graph at all (XYZ) is never sent to a provider
      that does not speak it: the atoms are read in source order, ``bonds`` stays
      empty and the response says perception did not run;
    * a SMILES document is *made of* perception facts, so no provider means no
      IR at all: the request is rejected instead of fabricating atoms;
    * an MDL block carries its atoms textually, so an absent or refusing provider
      degrades to atoms-only with no bonds and an explicit reason.
    """
    if document.format == "xyz":
        available, reason = _no_provider("xyz")
        warnings = [_NO_GRAPH_WARNING]
        if foundation is None:
            warnings.append(f"{PERCEPTION_WARNING_PREFIX}provider_not_configured")
        return _Perception(
            atom_symbols=_xyz_atom_symbols(document.text),
            available=available,
            reason=reason,
            warnings=tuple(warnings),
        )
    if foundation is None:
        if document.format == "smiles":
            raise ChemistryImportError(
                "a SMILES document's atoms and bonds are structural perception facts and no "
                "chemistry foundation provider is configured, so no Chemical IR can be built",
                rule="foundation_required",
                where="source.value",
            )
        available, reason = _no_provider(document.format)
        return _Perception(
            atom_symbols=_molfile_atom_symbols(document.text),
            available=available,
            reason=reason,
            warnings=(f"{PERCEPTION_WARNING_PREFIX}{reason}",),
        )
    try:
        parsed = foundation.parse_structure(document.text, format_hint=document.format)
    except FoundationUnavailable as exc:
        if document.format == "smiles":
            raise ChemistryImportError(
                "a SMILES document's atoms and bonds are structural perception facts and the "
                f"chemistry foundation is unavailable ({exc.reason}), so no Chemical IR can "
                "be built",
                rule="foundation_required",
                where="source.value",
            ) from exc
        return _Perception(
            atom_symbols=_molfile_atom_symbols(document.text),
            available=False,
            reason=exc.reason,
            warnings=(f"{PERCEPTION_WARNING_PREFIX}{exc.reason}",),
        )
    except FoundationUnsupported as exc:
        if document.format == "smiles":
            raise ChemistryImportError(
                f"the SMILES document cannot be perceived ({exc.reason})",
                rule="source_undecodable",
                where="source.value",
            ) from exc
        return _Perception(
            atom_symbols=_molfile_atom_symbols(document.text),
            available=False,
            reason=exc.reason,
            warnings=(f"{PERCEPTION_WARNING_PREFIX}{exc.reason}",),
        )
    provider_warnings = [f"{FOUNDATION_WARNING_PREFIX}{code}" for code in parsed.warnings]
    try:
        normalized = foundation.normalize_structure(parsed)
    except FoundationError as exc:
        return _Perception(
            atom_symbols=parsed.atom_symbols,
            charge=parsed.charge,
            multiplicity=parsed.multiplicity,
            stereo=parsed.stereo,
            available=False,
            reason=exc.reason,
            warnings=(*provider_warnings, f"{PERCEPTION_WARNING_PREFIX}{exc.reason}"),
        )
    if len(normalized.atom_symbols) != len(parsed.atom_symbols):
        return _Perception(
            atom_symbols=parsed.atom_symbols,
            charge=parsed.charge,
            multiplicity=parsed.multiplicity,
            stereo=parsed.stereo,
            available=False,
            reason="structure_not_perceivable",
            warnings=(*provider_warnings, _GRAPH_SIZE_MISMATCH),
        )
    return _Perception(
        atom_symbols=normalized.atom_symbols,
        bonds=tuple((bond.a_index, bond.b_index, bond.order) for bond in normalized.bonds),
        formal_charges=tuple(normalized.formal_charges) or None,
        stereo=normalized.stereo,
        charge=normalized.charge,
        multiplicity=normalized.multiplicity,
        available=True,
        reason=None,
        warnings=tuple(provider_warnings),
    )


# ---------------------------------------------------------------------------
# IR assembly
# ---------------------------------------------------------------------------


def _resolve_scalar(supplied: int | None, reported: int | None, reason: str) -> int | Unknown:
    """Return the caller's value, else the source's own, else an explicit unknown."""
    if supplied is not None:
        return int(supplied)
    if reported is not None:
        return int(reported)
    return Unknown(reason)


def _stereo_spec(
    perception: _Perception, uids: tuple[str, ...]
) -> tuple[StereoSpec, list[str]]:
    """Project the provider's ``source index -> tag`` map onto an IR stereo spec."""
    warnings: list[str] = []
    centers: list[str] = []
    double_bonds: list[StereoDoubleBondIR] = []
    for key in sorted(perception.stereo, key=int):
        tag = perception.stereo[key]
        index = int(key)
        if index < 0 or index >= len(uids):
            warnings.append(_STEREO_BOND_UNRESOLVED)
            continue
        if tag in ("R", "S"):
            centers.append(uids[index])
            continue
        candidates = [
            (a, b)
            for a, b, order in perception.bonds
            if index in (a, b) and order in _STEREO_ORDERS
        ]
        if len(candidates) != 1:
            warnings.append(_STEREO_BOND_UNRESOLVED)
            continue
        a_index, b_index = candidates[0]
        double_bonds.append(
            StereoDoubleBondIR(a_uid=uids[a_index], b_uid=uids[b_index])
        )
    status = "assigned" if (centers or double_bonds) else "not_assigned"
    return (
        StereoSpec(
            status=status,
            centers=tuple(centers),
            double_bonds=tuple(double_bonds),
        ),
        warnings,
    )


def _build_ir(
    *,
    document: DocumentText,
    perception: _Perception,
    artifact_id: str,
    relative_path: str,
    charge: int | Unknown,
    multiplicity: int | Unknown,
) -> tuple[MolecularIR, list[str]]:
    """Assemble the frozen molecular IR from already-perceived facts."""
    symbols = perception.atom_symbols
    uids = tuple(f"a{position}" for position in range(1, len(symbols) + 1))
    unknown_charge = Unknown("not_derived_from_bond_perception")
    charges = perception.formal_charges
    atoms = tuple(
        AtomIR(
            atom_uid=uid,
            element=symbol,
            formal_charge=(unknown_charge if charges is None else int(charges[position])),
        )
        for position, (uid, symbol) in enumerate(zip(uids, symbols))
    )
    bonds = tuple(
        BondIR(a_uid=uids[a_index], b_uid=uids[b_index], order=order)
        for a_index, b_index, order in perception.bonds
    )
    stereo, stereo_warnings = _stereo_spec(perception, uids)
    ir = MolecularIR(
        source=SourceRef(
            artifact_id=artifact_id,
            digest=document.digest,
            relative_path=relative_path,
            index_map=tuple(
                IndexMapEntry(atom_uid=uid, source_index=position)
                for position, uid in enumerate(uids)
            ),
        ),
        revision=1,
        atoms=atoms,
        bonds=bonds,
        stereo=stereo,
        charge=charge,
        multiplicity=multiplicity,
    )
    return (ir, stereo_warnings)


def _build_with_parity_fallback(
    *,
    document: DocumentText,
    perception: _Perception,
    artifact_id: str,
    relative_path: str,
    charge: int | Unknown,
    multiplicity: int | Unknown,
    warnings: list[str],
) -> tuple[MolecularIR, list[str]]:
    """Build the IR, dropping (never correcting) an unreconcilable multiplicity.

    The IR itself rejects a concrete multiplicity that cannot be reconciled with
    the electron count of the imported atoms.  Such a value is a *wrong* claim,
    so it is replaced by the explicit unknown plus a warning — this function
    never repairs it into a plausible singlet.
    """
    try:
        return _build_ir(
            document=document,
            perception=perception,
            artifact_id=artifact_id,
            relative_path=relative_path,
            charge=charge,
            multiplicity=multiplicity,
        )
    except MolecularIRError as exc:
        if isinstance(multiplicity, Unknown):
            raise ChemistryImportError(
                f"the imported document cannot form a consistent molecular IR: {exc}",
                rule="source_undecodable",
                where="source.value",
            ) from exc
        warnings.append(_MULTIPLICITY_INCONSISTENT)
        try:
            return _build_ir(
                document=document,
                perception=perception,
                artifact_id=artifact_id,
                relative_path=relative_path,
                charge=charge,
                multiplicity=Unknown(UNKNOWN_MULTIPLICITY_REASON),
            )
        except MolecularIRError as retry_exc:
            raise ChemistryImportError(
                f"the imported document cannot form a consistent molecular IR: {retry_exc}",
                rule="source_undecodable",
                where="source.value",
            ) from retry_exc


def _resolved_path(document: DocumentText, artifact_id: str) -> str:
    """Return the workspace-relative path this import records."""
    if document.relative_path is not None:
        return _require_relative_path(document.relative_path)
    suffix = _FORMAT_SUFFIXES.get(document.format, "txt")
    return f"chemistry/import/{artifact_id}.{suffix}"


def import_preview(
    *,
    project_id: str,
    source: ImportSource,
    foundation: Any = None,
    format_hint: str | None = None,
    manager: Any = None,
) -> dict[str, Any]:
    """Build the ``acp3.chemistry.import.v1`` wire payload for one import.

    Pure with respect to the store: nothing is written, no task is created, no
    remote transfer happens and no executable is probed.

    Args:
        project_id: Verified project scope of the request.
        source: The import source as the caller described it.
        foundation: The configured perception provider, or ``None`` (never a
            probe: an absent provider is a reported, closed-set state).
        format_hint: Optional caller hint; it may confirm ``source.kind``'s
            format but never replace it.
        manager: The job manager, used only to read a saved structure asset.

    Raises:
        ChemistryImportError: The request cannot be built into an honest IR.
    """
    document = read_document(source, format_hint=format_hint, manager=manager)
    perception = _perceive(document, foundation=foundation)
    artifact_id = f"artifact.cccp.chemistry.{document.digest[:16]}"
    relative_path = _resolved_path(document, artifact_id)

    warnings: list[str] = list(document.warnings) + list(perception.warnings)
    charge = _resolve_scalar(
        source.charge,
        document.reported_charge if document.reported_charge is not None else perception.charge,
        UNKNOWN_CHARGE_REASON,
    )
    multiplicity = _resolve_scalar(
        source.multiplicity,
        (
            document.reported_multiplicity
            if document.reported_multiplicity is not None
            else perception.multiplicity
        ),
        UNKNOWN_MULTIPLICITY_REASON,
    )
    if isinstance(charge, Unknown) and not isinstance(multiplicity, Unknown):
        # A concrete multiplicity next to an unknown charge cannot be derived.
        multiplicity = Unknown(UNKNOWN_MULTIPLICITY_REASON)
        warnings.append(_MULTIPLICITY_DROPPED)

    ir, stereo_warnings = _build_with_parity_fallback(
        document=document,
        perception=perception,
        artifact_id=artifact_id,
        relative_path=relative_path,
        charge=charge,
        multiplicity=multiplicity,
        warnings=warnings,
    )
    warnings.extend(stereo_warnings)
    report = validate_molecular(ir, foundation=foundation)
    payload = molecular_ir_to_dict(ir)
    return {
        "schema": IMPORT_SCHEMA_ID,
        "preview_only": True,
        "project_id": project_id,
        "ir": {"kind": "molecular", "payload": payload},
        "ir_digest": identity_fingerprint(payload),
        "revision": ir.revision,
        "source": {
            "digest": f"sha256:{ir.source.digest}",
            "relative_path": ir.source.relative_path,
            "kind": source.kind,
        },
        "diagnostics": [item.to_dict() for item in report.diagnostics],
        "warnings": list(dict.fromkeys(warnings)),
        "foundation": {"available": perception.available, "reason": perception.reason},
    }
