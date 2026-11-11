"""The default RDKit-backed chemistry foundation (ACP3 A-PR2 / A3, 2026-11).

This is the **only** module in ``cccp.chemistry`` that names a third-party
chemistry toolkit, and it never imports it at module level: every method imports
it lazily, so ``import cccp.chemistry``, ``import cccp.chemistry.ir``,
``import cccp.chemistry.semantic`` and even ``import
cccp.chemistry.foundation.rdkit_provider`` work in an environment where the
toolkit is unimportable.  A missing toolkit surfaces as a typed
:class:`~cccp.chemistry.foundation.errors.FoundationUnavailable` only when a
method is actually called.

Reused ACP code (no second wrapper is written here):

* :func:`cccp.analysis.structure.identity.compute_molecule_identity` -- the B1
  ``mol_identity_v1`` identity.  :meth:`RDKitFoundation.identify_molecule` calls
  it and returns its result unchanged; this module defines no scheme, no key
  format and no hashing rule of its own.
* :func:`cccp.analysis.structure.parsers.detect_format` -- the existing
  content-based format detection (extension map + candidate ordering).
* :func:`cccp.analysis.structure.parsers.normalize_molblock` -- the existing
  V2000/V3000 counts-line restoration needed before a title-less mol block is
  handed to a parser.

New in this module (nothing re-usable existed): the neutral projection of a
parsed document into :mod:`cccp.chemistry.foundation.types` DTOs, the
neutral-graph rebuild used for validation/comparison, and the refusal mapping
that keeps every toolkit exception inside this file.

Neutrality (ANTI-CORE-01): no method returns coordinates, a canvas, a camera or a
layout hint.  A molfile's 2D/3D coordinates are consumed only inside the toolkit
call and never leave this module.

Author: QCcalc Team
"""

from __future__ import annotations

import hashlib
import logging
from types import ModuleType
from typing import TYPE_CHECKING, Any, Final

from cccp.chemistry.foundation.depiction import MolecularDepiction, passive_svg
from cccp.chemistry.foundation.errors import FoundationUnavailable, FoundationUnsupported
from cccp.chemistry.foundation.types import (
    FOUNDATION_FORMATS,
    AtomMapping,
    FoundationBond,
    FoundationIssue,
    NormalizedStructure,
    ParsedStructure,
    StructureComparison,
    StructureValidation,
)

if TYPE_CHECKING:  # pragma: no cover - annotations only, no runtime import
    from cccp.chemistry.foundation.port import StructureInput

logger = logging.getLogger(__name__)

__all__ = ["RDKitFoundation"]

#: Format hints a caller may pass; the values are members of
#: :data:`~cccp.chemistry.foundation.types.FOUNDATION_FORMATS`.
_FORMAT_HINTS: Final[dict[str, str]] = {
    "mdl": "mol",
    "mol": "mol",
    "molfile": "mol",
    "sdf": "mol",
    "smi": "smiles",
    "smiles": "smiles",
}

#: Bond-order spelling (from the toolkit) -> neutral bond order of the IR.
_BOND_ORDER_NAMES: Final[dict[str, int | str]] = {
    "SINGLE": 1,
    "DOUBLE": 2,
    "TRIPLE": 3,
    "AROMATIC": "aromatic",
}

#: Neutral bond order -> toolkit bond-type attribute name (resolved lazily).
_BOND_TYPE_NAMES: Final[dict[str, str]] = {
    1: "SINGLE",
    2: "DOUBLE",
    3: "TRIPLE",
    "aromatic": "AROMATIC",
}


def _backend() -> ModuleType:
    """Return the toolkit module, or refuse with ``backend_not_importable``.

    The import lives inside a function on purpose: importing this module must not
    require the toolkit, and the refusal must be typed rather than an
    ``ImportError`` reaching a caller that only wanted to inspect the port.
    """
    try:
        from rdkit import Chem  # noqa: PLC0415 - lazy on purpose (import isolation)
    except (ImportError, OSError) as exc:
        logger.debug("chemistry foundation backend unavailable: %s", exc)
        raise FoundationUnavailable(
            "backend_not_importable",
            "the chemistry foundation backend is not importable in this environment; "
            "structural perception cannot run",
        ) from exc
    return Chem


def _backend_errors(toolkit: ModuleType) -> tuple[type[BaseException], ...]:
    """Return the toolkit exception types a call may raise, as a closed tuple.

    Naming the types (rather than a bare ``except``) keeps the repository rule
    that no new code catches every exception, and documents exactly which failures
    become a typed refusal.
    """
    return (RuntimeError, ValueError, OSError, toolkit.rdchem.MolSanitizeException)


def _source_digest(source: str) -> str:
    """Return the lowercase sha256 of the *source text* (never of a derived graph)."""
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


def _require_source(source: object) -> str:
    """Return the document text, or refuse an empty document."""
    if not isinstance(source, str):
        raise FoundationUnsupported(
            "parse_failed", "the structure source must be text, not a binary or handle"
        )
    if not source.strip():
        raise FoundationUnsupported("structure_empty", "the structure source is empty")
    return source


def _minimal_format(source: str) -> str:
    """Return the format name without importing ACP's parsers.

    ``cccp.analysis.structure`` imports the chemistry toolkit in its package
    initializer (through the B1 identity module), so in an environment where the
    toolkit is unimportable the existing content detector cannot even be imported.
    This minimal rule keeps *format detection* independent of the toolkit: an MDL
    block is recognised by its ``M  END`` marker, anything else is SMILES.
    """
    return "mol" if "M  END" in source else "smiles"


def _resolve_format(source: str, format_hint: str | None) -> str:
    """Return the format name to use, reusing the existing content detector."""
    if format_hint is not None:
        name = _FORMAT_HINTS.get(format_hint.strip().lower())
        if name is None:
            raise FoundationUnsupported(
                "format_not_supported",
                f"format hint {format_hint!r} is not one of {sorted(_FORMAT_HINTS)}",
            )
        return name

    try:
        from cccp.analysis.structure.parsers import detect_format  # noqa: PLC0415 - lazy
    except ImportError:  # pragma: no cover - only when the toolkit is unimportable
        logger.debug("existing content detector unavailable; using the minimal format rule")
        return _minimal_format(source)

    detected = detect_format("", source)
    if detected not in FOUNDATION_FORMATS:
        raise FoundationUnsupported(
            "format_not_supported",
            f"the content was detected as {detected!r}, which this foundation does not "
            f"speak; pass one of {list(FOUNDATION_FORMATS)} explicitly",
            detail={"detected": detected},
        )
    logger.debug("chemistry foundation: format detected as %s", detected)
    return detected


def _stereo_of(toolkit: ModuleType, mol: Any, warnings: list[str]) -> dict[str, str]:
    """Return ``source index -> R/S/E/Z`` from the perceived graph.

    Assignment is deterministic (a full stereochemistry perception pass, then a
    fixed iteration order).  An *unassigned* centre is left absent and recorded as
    ``stereo_not_assigned`` -- it is never filled with a plausible label.
    """
    stereo: dict[str, str] = {}
    try:
        centers = toolkit.FindMolChiralCenters(
            mol, includeUnassigned=True, useLegacyImplementation=False
        )
    except _backend_errors(toolkit) as exc:  # pragma: no cover - defensive toolkit edge
        logger.debug("stereo perception failed: %s", exc)
        warnings.append("stereo_not_assigned")
        return stereo
    for index, tag in centers:
        if tag in ("R", "S"):
            stereo[str(index)] = tag
        else:
            warnings.append("stereo_not_assigned")
    for bond in mol.GetBonds():
        bond_stereo = str(bond.GetStereo())
        if bond_stereo not in ("STEREOE", "STEREOZ"):
            continue
        stereo[str(bond.GetBeginAtomIdx())] = "E" if bond_stereo == "STEREOE" else "Z"
    return stereo


def _charge_and_multiplicity(toolkit: ModuleType, mol: Any) -> tuple[int, int, int]:
    """Return ``(total_charge, multiplicity, radical_electrons)`` of a graph."""
    total_charge = 0
    radicals = 0
    for atom in mol.GetAtoms():
        total_charge += atom.GetFormalCharge()
        radicals += atom.GetNumRadicalElectrons()
    return (total_charge, max(1, radicals + 1), radicals)


def _neutral_order(toolkit: ModuleType, bond: Any) -> int | str:
    """Return the neutral bond order of a toolkit bond, or refuse an exotic one."""
    name = str(bond.GetBondType())
    order = _BOND_ORDER_NAMES.get(name)
    if order is None:
        raise FoundationUnsupported(
            "bond_order_not_supported",
            f"bond order {name!r} has no neutral spelling in this contract",
            detail={"bond_order": name},
        )
    return order


class RDKitFoundation:
    """Default :class:`~cccp.chemistry.foundation.port.ChemistryFoundationPort`.

    The provider is stateless and holds no toolkit object between calls: an
    instance is cheap, and every DTO it returns is plain data a caller may store,
    compare or serialise.

    ``map_atoms`` is deliberately **not** implemented: it returns a typed
    :class:`~cccp.chemistry.foundation.errors.FoundationUnsupported`
    (``atom_mapping_not_supported``), because a chemistry-graph correspondence is
    not a validated electron-flow mapping and must never be presented as one.
    """

    # ── parsing ────────────────────────────────────────────────────────────

    def depict_smiles(self, canonical_smiles: str, *, charge: int) -> MolecularDepiction:
        """Draw passive paths for a registered isomeric SMILES."""
        toolkit = _backend()
        try:
            from rdkit import rdBase
            from rdkit.Chem import rdDepictor
            from rdkit.Chem.Draw import rdMolDraw2D
        except (ImportError, OSError) as exc:
            raise FoundationUnavailable(
                "backend_not_importable", "2D drawing is unavailable"
            ) from exc
        text = _require_source(canonical_smiles)
        if len(text) > 4096 or any(char.isspace() for char in text):
            raise FoundationUnsupported("format_not_supported", "expected bounded canonical SMILES")
        mol = self._mol_from_smiles(toolkit, text)
        if toolkit.GetFormalCharge(mol) != charge:
            raise FoundationUnsupported(
                "charge_undetermined", "registered charge differs from SMILES"
            )
        if mol.GetNumAtoms() > 128:
            raise FoundationUnsupported("format_not_supported", "depiction atom budget exceeded")
        try:
            rdDepictor.Compute2DCoords(mol, canonOrient=True, clearConfs=True)
            drawer = rdMolDraw2D.MolDraw2DSVG(216, 136)
            drawer.drawOptions().clearBackground = False
            drawer.DrawMolecule(mol)
            drawer.FinishDrawing()
            svg = passive_svg(drawer.GetDrawingText())
        except _backend_errors(toolkit) as exc:
            raise FoundationUnsupported("structure_not_perceivable", "2D drawing failed") from exc
        return MolecularDepiction(svg, rdBase.rdkitVersion)

    def parse_structure(self, source: str, *, format_hint: str | None = None) -> ParsedStructure:
        """Parse SMILES or an MDL molfile into a neutral source-order record."""
        text = _require_source(source)
        fmt = _resolve_format(text, format_hint)
        toolkit = _backend()
        warnings: list[str] = []
        if fmt == "smiles":
            mol = self._mol_from_smiles(toolkit, text)
            warnings.append("charge_from_formal_charges")
        else:
            mol = self._mol_from_molfile(toolkit, text)
        if mol is None:  # pragma: no cover - both parsers raise on failure
            raise FoundationUnsupported("parse_failed", "the structure could not be parsed")

        symbols = tuple(atom.GetSymbol() for atom in mol.GetAtoms())
        charge, multiplicity, radicals = _charge_and_multiplicity(toolkit, mol)
        if radicals:
            warnings.append("radicals_from_atom_radicals")
        if any(symbol == "H" for symbol in symbols):
            warnings.append("explicit_hydrogens_present")
        stereo = _stereo_of(toolkit, mol, warnings)
        return ParsedStructure(
            format=fmt,
            atom_symbols=symbols,
            charge=charge,
            multiplicity=multiplicity,
            stereo=stereo,
            source_digest=_source_digest(text),
            warnings=tuple(dict.fromkeys(warnings)),
            source_text=text,
        )

    def _mol_from_smiles(self, toolkit: ModuleType, text: str) -> Any:
        """Return a molecule for *text*, or refuse an unparseable SMILES."""
        try:
            mol = toolkit.MolFromSmiles(text)
        except _backend_errors(toolkit) as exc:
            logger.debug("SMILES parse raised: %s", exc)
            raise FoundationUnsupported(
                "parse_failed", "the SMILES document could not be parsed"
            ) from exc
        if mol is None:
            raise FoundationUnsupported("parse_failed", "the SMILES document could not be parsed")
        return mol

    def _mol_from_molfile(self, toolkit: ModuleType, text: str) -> Any:
        """Return a molecule for an MDL block, or refuse it with a typed reason."""
        from cccp.analysis.structure.parsers import normalize_molblock  # noqa: PLC0415 - lazy

        block = normalize_molblock(text)
        try:
            mol = toolkit.MolFromMolBlock(block, sanitize=True, removeHs=False)
        except _backend_errors(toolkit) as exc:
            logger.debug("molfile parse raised: %s", exc)
            raise FoundationUnsupported(
                "sanitization_failed", "the MDL block could not be sanitised"
            ) from exc
        if mol is not None:
            return mol
        try:
            raw = toolkit.MolFromMolBlock(block, sanitize=False, removeHs=False)
        except _backend_errors(toolkit):
            raw = None
        if raw is not None:
            raise FoundationUnsupported(
                "sanitization_failed",
                "the MDL block is readable but violates chemical valence/aromaticity rules",
            )
        raise FoundationUnsupported("parse_failed", "the MDL block could not be parsed")

    # ── normalisation ──────────────────────────────────────────────────────

    def normalize_structure(self, structure: StructureInput) -> NormalizedStructure:
        """Return the neutral graph of *structure* (idempotent for a normalised one)."""
        if isinstance(structure, NormalizedStructure):
            return structure
        if not isinstance(structure, ParsedStructure):
            raise FoundationUnsupported(
                "structure_not_perceivable",
                f"expected a parsed or normalised structure, got {type(structure).__name__}",
            )
        toolkit = _backend()
        warnings: list[str] = list(structure.warnings)
        mol = self._mol_for(toolkit, structure)
        if mol is None:
            raise FoundationUnsupported(
                "structure_not_perceivable",
                "this parsed record carries no source text, so its graph cannot be "
                "re-derived without inventing one",
            )
        bonds: list[FoundationBond] = []
        for bond in mol.GetBonds():
            bonds.append(
                FoundationBond(
                    a_index=bond.GetBeginAtomIdx(),
                    b_index=bond.GetEndAtomIdx(),
                    order=_neutral_order(toolkit, bond),
                )
            )
        charges = tuple(atom.GetFormalCharge() for atom in mol.GetAtoms())
        canonical = self._canonical_smiles(toolkit, mol, warnings)
        return NormalizedStructure(
            format=structure.format,
            atom_symbols=tuple(atom.GetSymbol() for atom in mol.GetAtoms()),
            formal_charges=charges,
            bonds=tuple(bonds),
            charge=structure.charge,
            multiplicity=structure.multiplicity,
            stereo=structure.stereo,
            canonical_smiles=canonical,
            source_digest=structure.source_digest,
            warnings=tuple(dict.fromkeys(warnings)),
        )

    def _mol_for(self, toolkit: ModuleType, structure: ParsedStructure) -> Any | None:
        """Re-derive the graph of a parsed record from its own source text."""
        text = structure.source_text
        if not text:
            return None
        if structure.format == "smiles":
            return self._mol_from_smiles(toolkit, text)
        return self._mol_from_molfile(toolkit, text)

    def _canonical_smiles(self, toolkit: ModuleType, mol: Any, warnings: list[str]) -> str:
        """Return the hydrogen-suppressed isomeric canonical SMILES, or ``""``.

        ``""`` is an honest "no canonical spelling" -- :meth:`identify_molecule`
        then refuses instead of hashing a guess.
        """
        try:
            return toolkit.MolToSmiles(toolkit.RemoveHs(mol), isomericSmiles=True)
        except _backend_errors(toolkit) as exc:
            logger.debug("canonical SMILES unavailable: %s", exc)
            return ""

    # ── validation ─────────────────────────────────────────────────────────

    def validate_structure(self, structure: StructureInput) -> StructureValidation:
        """Report valence/aromaticity consistency of the declared graph."""
        toolkit = _backend()
        if isinstance(structure, ParsedStructure):
            mol = self._mol_for(toolkit, structure)
            if mol is None:
                return self._validate_symbols(toolkit, structure)
        elif isinstance(structure, NormalizedStructure):
            mol = self._mol_from_neutral(toolkit, structure)
        else:
            raise FoundationUnsupported(
                "structure_not_perceivable",
                f"expected a parsed or normalised structure, got {type(structure).__name__}",
            )
        return self._validate_mol(toolkit, mol, structure)

    def _validate_symbols(
        self, toolkit: ModuleType, structure: ParsedStructure
    ) -> StructureValidation:
        """Shallow validation of a record whose graph cannot be re-derived."""
        issues: list[FoundationIssue] = []
        table = toolkit.GetPeriodicTable()
        for index, symbol in enumerate(structure.atom_symbols):
            try:
                atomic_number = table.GetAtomicNumber(symbol)
            except _backend_errors(toolkit):
                issues.append(
                    FoundationIssue(
                        code="foundation.element_unknown",
                        severity="error",
                        message=f"element {symbol!r} has no accepted atomic number",
                        field_path=f"atoms[{index}].element",
                    )
                )
                continue
            if atomic_number <= 0:
                issues.append(
                    FoundationIssue(
                        code="foundation.element_unknown",
                        severity="error",
                        message=f"element {symbol!r} has no accepted atomic number",
                        field_path=f"atoms[{index}].element",
                    )
                )
        return StructureValidation(
            ok=not any(issue.severity == "error" for issue in issues), issues=tuple(issues)
        )

    def _validate_mol(
        self, toolkit: ModuleType, mol: Any, structure: StructureInput
    ) -> StructureValidation:
        """Validate a rebuilt graph; a sanitisation failure is an answer, not a crash."""
        try:
            toolkit.SanitizeMol(mol)
        except _backend_errors(toolkit) as exc:
            logger.debug("sanitisation rejected the declared graph: %s", exc)
            return StructureValidation(
                ok=False,
                issues=(
                    FoundationIssue(
                        code="foundation.sanitization_failed",
                        severity="error",
                        message=(
                            "the declared graph violates valence/aromaticity rules; the "
                            "declaration cannot be a chemically consistent structure"
                        ),
                        field_path="bonds",
                    ),
                ),
            )
        issues: list[FoundationIssue] = []
        ring_info = mol.GetRingInfo()
        for bond in mol.GetBonds():
            if str(bond.GetBondType()) != "AROMATIC":
                continue
            if ring_info.NumBondRings(bond.GetIdx()) == 0:
                issues.append(
                    FoundationIssue(
                        code="foundation.aromaticity_violation",
                        severity="error",
                        message=(
                            "an aromatic bond is declared outside any ring; aromaticity "
                            "is a ring property, so this declaration cannot hold"
                        ),
                        field_path=f"bonds[{bond.GetIdx()}].order",
                    )
                )
        charges = getattr(structure, "formal_charges", ())
        if charges and sum(charges) != structure.charge:
            issues.append(
                FoundationIssue(
                    code="foundation.charge_inconsistent",
                    severity="warning",
                    message=(
                        "the declared total charge disagrees with the sum of the per-atom "
                        "formal charges; no charge claim can be made"
                    ),
                    field_path="charge",
                )
            )
        return StructureValidation(
            ok=not any(issue.severity == "error" for issue in issues), issues=tuple(issues)
        )

    def _mol_from_neutral(self, toolkit: ModuleType, structure: NormalizedStructure) -> Any:
        """Rebuild a toolkit graph from a neutral DTO (no coordinates are added)."""
        if not structure.bonds:
            raise FoundationUnsupported(
                "structure_not_perceivable",
                "a normalised structure without bonds has no graph to validate",
            )
        rw = toolkit.RWMol()
        for index, symbol in enumerate(structure.atom_symbols):
            atom = toolkit.Atom(symbol)
            if structure.formal_charges:
                atom.SetFormalCharge(structure.formal_charges[index])
            rw.AddAtom(atom)
        aromatic_atoms: set[int] = set()
        for bond in structure.bonds:
            if bond.order == "aromatic":
                aromatic_atoms.update((bond.a_index, bond.b_index))
        for index in sorted(aromatic_atoms):
            rw.GetAtomWithIdx(index).SetIsAromatic(True)
        roles = {name: getattr(toolkit.BondType, name) for name in _BOND_TYPE_NAMES.values()}
        for bond in structure.bonds:
            name = _BOND_TYPE_NAMES[bond.order]
            rw.AddBond(bond.a_index, bond.b_index, roles[name])
            if name == "AROMATIC":
                created = rw.GetBondBetweenAtoms(bond.a_index, bond.b_index)
                created.SetIsAromatic(True)
        return rw.GetMol()

    # ── identity (borrowed, never re-implemented) ──────────────────────────

    def identify_molecule(self, normalized: NormalizedStructure) -> MoleculeIdentity:  # noqa: F821
        """Return the existing ``mol_identity_v1`` identity, or a typed refusal."""
        _backend()  # no usable backend is answered first: nothing to claim without it
        if not isinstance(normalized, NormalizedStructure):
            raise FoundationUnsupported(
                "identity_unresolved",
                f"expected a normalised structure, got {type(normalized).__name__}",
            )
        if not normalized.canonical_smiles:
            raise FoundationUnsupported(
                "identity_unresolved",
                "this normalised structure carries no canonical spelling, so no identity "
                "can be derived; a guess would invent a molecule",
            )
        try:
            from cccp.analysis.structure.identity import (  # noqa: PLC0415 - lazy
                compute_molecule_identity,
            )
        except (ImportError, OSError) as exc:
            raise FoundationUnavailable(
                "backend_not_importable",
                "the identity layer's chemistry backend is not importable",
            ) from exc
        identity = compute_molecule_identity(
            smiles=normalized.canonical_smiles,
            charge=normalized.charge,
            multiplicity=normalized.multiplicity,
        )
        if not identity.resolved:
            raise FoundationUnsupported(
                "identity_unresolved",
                "the identity layer reported an unresolved molecule identity "
                f"({', '.join(identity.warnings)}); it is never re-derived here",
            )
        return identity

    # ── comparison ─────────────────────────────────────────────────────────

    def compare_structures(
        self, a: NormalizedStructure, b: NormalizedStructure
    ) -> StructureComparison:
        """Compare two neutral graphs ignoring coordinates and layout."""
        toolkit = _backend()
        mol_a = self._mol_from_neutral(toolkit, a)
        mol_b = self._mol_from_neutral(toolkit, b)
        warnings: list[str] = []
        for label, mol in (("a", mol_a), ("b", mol_b)):
            try:
                toolkit.SanitizeMol(mol)
            except _backend_errors(toolkit) as exc:
                logger.debug("comparison input %s cannot be sanitised: %s", label, exc)
                raise FoundationUnsupported(
                    "sanitization_failed",
                    f"structure {label} cannot be sanitised, so the two graphs are not comparable",
                ) from exc
        same_atom_count = mol_a.GetNumAtoms() == mol_b.GetNumAtoms()
        same_connectivity = (
            same_atom_count and mol_a.HasSubstructMatch(mol_b) and mol_b.HasSubstructMatch(mol_a)
        )
        same_stereo = False
        if same_connectivity:
            if a.canonical_smiles and b.canonical_smiles:
                same_stereo = a.canonical_smiles == b.canonical_smiles
            else:
                warnings.append("stereo_undetermined")
        return StructureComparison(
            same_connectivity=same_connectivity,
            same_stereo=same_stereo,
            charge_delta=a.charge - b.charge,
            atom_count_delta=a.atom_count - b.atom_count,
            warnings=tuple(warnings),
        )

    # ── the optional capability ────────────────────────────────────────────

    def map_atoms(
        self, a: NormalizedStructure, b: NormalizedStructure
    ) -> AtomMapping | FoundationUnsupported:
        """Return a typed refusal: a graph mapping is not an electron-flow mapping.

        A chemistry-graph correspondence ("atom i of *a* is atom j of *b*") says
        nothing about which bond electrons moved, in which order, or through which
        intermediate, so returning one here would let a downstream report claim a
        validated electron-flow mapping that no one produced.  The refusal is a
        value, not an exception: an absent optional capability is a result.
        """
        del a, b  # the refusal does not depend on the inputs
        return FoundationUnsupported(
            "atom_mapping_not_supported",
            "a chemistry-graph atom mapping is not a validated electron-flow mapping; "
            "no mapping is produced by this foundation",
        )
