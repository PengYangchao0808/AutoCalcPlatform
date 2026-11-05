"""Pure semantic checks over the Chemical IR family (A-PR2, the semantic layer).

The layer sits between the frozen IR (``cccp.chemistry.ir``) and the Chemical
Compiler: it reads a research object and returns a
:class:`~cccp.chemistry.semantic.diagnostics.DiagnosticReport` instead of raising
on the first problem, so a caller sees every hole at once.

Three rules govern every check:

1. **An unknown is never a value.**  A check that needs a concrete number goes
   through the ``_known`` gate (a read-through-``Unknown`` read) and, when the
   value is an :class:`~cccp.chemistry.ir.unknown.Unknown`, reports
   ``chem.ir.unknown_state`` as a **warning** and makes **no claim**.  An unknown
   charge never becomes ``0``, so it can never produce a parity error.
2. **Incompleteness is reported, never guessed.**  When a check cannot decide
   (missing species IR, unknown bond order) it says so and stops; it does not
   fall back to a default that happens to pass.
3. **Errors vs warnings.**  ``error`` means the object is internally impossible
   or cannot be executed as written (a broken ledger, a duplicate uid, a mapped
   atom that does not exist).  ``warning`` means the object is *possible but
   uninspectable* (explicitly unknown value, missing evidence, an incomplete
   declaration) -- a warning never blocks, and an unknown state is never
   escalated to an error just because it is inconvenient.
4. **Perception is injected, never assumed (A-PR2/A3).**  A handful of claims
   (the validity of a declared ``"aromatic"`` bond order, hence valence) need
   real structural perception, which this dependency-free layer must not
   implement.  Those checks take an optional
   :class:`~cccp.chemistry.foundation.port.ChemistryFoundationPort`; the IR is
   projected into neutral source-order DTOs (no toolkit object, no coordinates,
   no canvas) and the port answers.  Without a provider -- or when the provider
   refuses -- the check emits exactly **one** ``chem.ir.perception_unavailable``
   warning, states that no claim was made, and skips; it never reports a pass it
   did not compute.  When a provider answers, a rejected graph becomes
   ``chem.ir.perception_conflict``.  ``chem.ir.unknown_state`` keeps its
   own meaning (the *input value* is unknown); the foundation code is about the
   *checker*.

Defense-in-depth note: the IR dataclasses already reject several of these shapes
in ``__post_init__`` (first error wins, by design).  The checks here are the
authoritative *reporting* path for IR that reaches the compiler from anywhere
else -- a later revision, a migration, an un-pickled object, a future codec --
and they are what enumerates a partially-broken object instead of stopping at
its first injury.  They are therefore never removed just because one constructor
already guards the same field.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from dataclasses import fields, is_dataclass
from typing import TYPE_CHECKING, Any, Final

from cccp.analysis.research._common import SchemaViolationError
from cccp.chemistry.foundation.errors import (
    FoundationError,
    FoundationUnavailable,
    FoundationUnsupported,
)
from cccp.chemistry.foundation.types import FoundationBond, NormalizedStructure
from cccp.chemistry.ir.molecular import BOND_ORDERS, MolecularIR
from cccp.chemistry.ir.reaction import ExternalParticipant, Participant, ReactionIR
from cccp.chemistry.ir.research import ResearchIR
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.semantic.conservation import (
    ChargeLedger,
    charge_ledger,
    missing_species_refs,
    reaction_ledger,
)
from cccp.chemistry.semantic.diagnostics import (
    Diagnostic,
    DiagnosticReport,
    combine_reports,
)
from cccp.chemistry.semantic.elements import (
    UnknownElementError,
    electron_count,
    is_known_element,
    is_valid_isotope,
    parity_is_consistent,
)

if TYPE_CHECKING:  # pragma: no cover - annotation only, keeps the runtime surface lean
    from cccp.chemistry.foundation.port import ChemistryFoundationPort

logger = logging.getLogger(__name__)

__all__ = [
    "SemanticCheckError",
    "validate_all",
    "validate_molecular",
    "validate_reaction",
    "validate_research",
]

#: Bond orders that carry cis/trans (E/Z) information, derived from the single
#: bond-order definition in ``ir.molecular`` (never re-typed here).
_STEREO_BOND_ORDERS: Final = tuple(order for order in BOND_ORDERS if order != 1)

_ATOM_MAPPING_PREFIX: Final = "atom_mapping."


class SemanticCheckError(SchemaViolationError):
    """A semantic entry point received an object of the wrong kind."""


# ── shared helpers ─────────────────────────────────────────────────────────────


def _known(value: Any) -> tuple[bool, Any]:
    """Return ``(True, value)`` for a concrete value, ``(False, None)`` for Unknown.

    This is the gate that keeps an explicit hole from being read as ``0``/``1``.
    Callers that receive ``False`` must report ``chem.ir.unknown_state`` and skip
    the numeric claim instead of defaulting.
    """
    if isinstance(value, Unknown):
        return (False, None)
    return (True, value)


def _unknown_reason(value: Unknown) -> str:
    """Return the closed-set reason of the sentinel (for the ``cause`` text)."""
    return value.reason


def _bond_uid(a_uid: str, b_uid: str) -> str:
    """Return the stable uid of an unordered atom pair."""
    first, second = sorted((a_uid, b_uid))
    return f"{first}^{second}"


def _warning(
    *,
    code: str,
    object_kind: str,
    object_uid: str,
    field_path: str,
    cause: str,
    action: str,
    detail: Mapping[str, int | str] | None = None,
) -> Diagnostic:
    """Build a ``warning`` finding."""
    return Diagnostic(
        code=code,
        severity="warning",
        object_kind=object_kind,
        object_uid=object_uid,
        field_path=field_path,
        cause=cause,
        action=action,
        detail=detail or {},
    )


def _error(
    *,
    code: str,
    object_kind: str,
    object_uid: str,
    field_path: str,
    cause: str,
    action: str,
    detail: Mapping[str, int | str] | None = None,
) -> Diagnostic:
    """Build an ``error`` finding."""
    return Diagnostic(
        code=code,
        severity="error",
        object_kind=object_kind,
        object_uid=object_uid,
        field_path=field_path,
        cause=cause,
        action=action,
        detail=detail or {},
    )


def _report(findings: Iterable[Diagnostic]) -> DiagnosticReport:
    """Wrap findings in a canonically ordered report."""
    return DiagnosticReport(diagnostics=tuple(findings))


# ── molecular IR checks ────────────────────────────────────────────────────────


def _molecular_uid(ir: MolecularIR) -> str:
    """Return the stable object uid of a molecular IR (its artifact id)."""
    return ir.source.artifact_id


def _check_charge_multiplicity_parity(ir: MolecularIR) -> list[Diagnostic]:
    """Charge/multiplicity parity, with an explicit unknown reported as a warning."""
    uid = _molecular_uid(ir)
    findings: list[Diagnostic] = []
    charge_known, charge = _known(ir.charge)
    multiplicity_known, multiplicity = _known(ir.multiplicity)
    if not charge_known:
        findings.append(
            _warning(
                code="chem.ir.unknown_state",
                object_kind="molecular_ir",
                object_uid=uid,
                field_path="charge",
                cause=(
                    "the total charge is explicitly unknown "
                    f"({_unknown_reason(ir.charge)}); the electron count and the "
                    "charge/multiplicity parity cannot be claimed"
                ),
                action="record_the_total_charge_from_the_source_document",
            )
        )
    if not multiplicity_known:
        findings.append(
            _warning(
                code="chem.ir.unknown_state",
                object_kind="molecular_ir",
                object_uid=uid,
                field_path="multiplicity",
                cause=(
                    "the spin multiplicity is explicitly unknown "
                    f"({_unknown_reason(ir.multiplicity)}); it is never filled with a "
                    "singlet and no parity claim is made"
                ),
                action="record_the_multiplicity_only_when_it_was_actually_derived",
            )
        )
    if findings:
        return findings

    untabulated = [atom for atom in ir.atoms if not is_known_element(atom.element)]
    if untabulated:
        # No electron count is possible; element_unknown already reports why, and
        # a parity claim built on a skipped atom would be a fabrication.
        logger.debug("skipping parity for %s: untabulated element(s)", uid)
        return findings

    electrons = electron_count(ir.atoms, int(charge))
    if not parity_is_consistent(electrons, int(multiplicity)):
        findings.append(
            _error(
                code="chem.ir.charge_multiplicity_parity",
                object_kind="molecular_ir",
                object_uid=uid,
                field_path="multiplicity",
                cause=(
                    f"multiplicity {int(multiplicity)} implies "
                    f"{int(multiplicity) - 1} unpaired electron(s), which cannot be "
                    f"reconciled with {electrons} electron(s) at charge {int(charge):+d}: "
                    f"{electrons - (int(multiplicity) - 1)} electrons would have to be "
                    "paired, and that count must be even"
                ),
                action="re-derive_the_charge_or_the_multiplicity_from_the_electronic_state",
                detail={
                    "electrons": electrons,
                    "multiplicity": int(multiplicity),
                    "total_charge": int(charge),
                    "unpaired_electrons": int(multiplicity) - 1,
                },
            )
        )
    return findings


def _check_isotope_and_element(ir: MolecularIR) -> list[Diagnostic]:
    """Isotope validity and element tabulation; an absent isotope is legitimate."""
    findings: list[Diagnostic] = []
    for index, atom in enumerate(ir.atoms):
        known, isotope = _known(atom.isotope)
        element_known = is_known_element(atom.element)
        if not element_known:
            findings.append(
                _error(
                    code="chem.ir.element_unknown",
                    object_kind="atom",
                    object_uid=atom.atom_uid,
                    field_path=f"atoms[{index}].element",
                    cause=(
                        f"element {atom.element!r} has no accepted atomic number, so this "
                        "atom cannot be counted in an electron or element ledger"
                    ),
                    action="fix_the_imported_element_symbol",
                )
            )
        if not known:
            continue
        if not is_valid_isotope(isotope):
            findings.append(
                _error(
                    code="chem.ir.isotope_invalid",
                    object_kind="atom",
                    object_uid=atom.atom_uid,
                    field_path=f"atoms[{index}].isotope",
                    cause=(
                        f"isotope {isotope!r} is present but is not a positive integer; a "
                        "mass number is a counting number, never a float or a zero"
                    ),
                    action="fix_the_mass_number_or_encode_it_as_Unknown",
                )
            )
        elif not element_known:
            findings.append(
                _error(
                    code="chem.ir.isotope_invalid",
                    object_kind="atom",
                    object_uid=atom.atom_uid,
                    field_path=f"atoms[{index}].isotope",
                    cause=(
                        f"isotope {isotope} is attached to element {atom.element!r}, which "
                        "has no accepted atomic number, so the mass number cannot be "
                        "validated against any isotope table"
                    ),
                    action="fix_the_imported_element_symbol_before_keeping_the_isotope",
                )
            )
    return findings


def _check_atom_uid_integrity(ir: MolecularIR) -> list[Diagnostic]:
    """Duplicate atom uid, dangling bond endpoints, self-bonds, duplicate bonds."""
    findings: list[Diagnostic] = []
    first_index: dict[str, int] = {}
    for index, atom in enumerate(ir.atoms):
        if atom.atom_uid in first_index:
            first = first_index[atom.atom_uid]
            findings.append(
                _error(
                    code="chem.ir.duplicate_atom_uid",
                    object_kind="atom",
                    object_uid=atom.atom_uid,
                    field_path="atoms",
                    cause=(
                        f"atom_uid {atom.atom_uid!r} is declared at atoms[{first}] and "
                        f"again at atoms[{index}]; an atom_uid must identify exactly one atom"
                    ),
                    action="assign_a_distinct_opaque_atom_uid_per_atom",
                    detail={"first_index": first, "second_index": index},
                )
            )
            continue
        first_index[atom.atom_uid] = index

    known_uids = set(first_index)
    seen_pairs: dict[str, int] = {}
    for index, bond in enumerate(ir.bonds):
        bond_uid = _bond_uid(bond.a_uid, bond.b_uid)
        if bond.a_uid == bond.b_uid:
            findings.append(
                _error(
                    code="chem.ir.self_bond",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path=f"bonds[{index}]",
                    cause=f"bond connects atom_uid {bond.a_uid!r} to itself",
                    action="remove_the_self_bond_or_fix_the_endpoint_uid",
                )
            )
            continue
        dangling = [endpoint for endpoint in (bond.a_uid, bond.b_uid) if endpoint not in known_uids]
        if dangling:
            findings.append(
                _error(
                    code="chem.ir.unknown_bond_endpoint",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path=f"bonds[{index}]",
                    cause=(
                        f"bond endpoint(s) {sorted(dangling)} name atom_uid values that no "
                        "atom declares"
                    ),
                    action="declare_the_atom_or_drop_the_bond",
                )
            )
            continue
        if bond_uid in seen_pairs:
            first = seen_pairs[bond_uid]
            findings.append(
                _error(
                    code="chem.ir.duplicate_bond",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path=f"bonds[{index}]",
                    cause=(
                        f"the pair {bond_uid!r} already has a bond at bonds[{first}]; a "
                        "second order is an order change, not a second bond"
                    ),
                    action="merge_the_pair_into_one_bond_or_encode_a_bond_change",
                    detail={"first_index": first, "second_index": index},
                )
            )
            continue
        seen_pairs[bond_uid] = index
    return findings


def _check_stereo_consistency(ir: MolecularIR) -> list[Diagnostic]:
    """Stereo references must exist, and a stereo double bond must be a double bond."""
    findings: list[Diagnostic] = []
    known_uids = {atom.atom_uid for atom in ir.atoms}
    orders = {_bond_uid(bond.a_uid, bond.b_uid): bond.order for bond in ir.bonds}

    for center in ir.stereo.centers:
        if center not in known_uids:
            findings.append(
                _error(
                    code="chem.ir.stereo_center_unknown",
                    object_kind="atom",
                    object_uid=center,
                    field_path="stereo.centers",
                    cause=(
                        f"stereo center {center!r} is not an atom_uid declared in this molecular IR"
                    ),
                    action="fix_the_stereo_center_uid_or_drop_the_assignment",
                )
            )

    for double_bond in ir.stereo.double_bonds:
        bond_uid = _bond_uid(double_bond.a_uid, double_bond.b_uid)
        dangling = [
            endpoint
            for endpoint in (double_bond.a_uid, double_bond.b_uid)
            if endpoint not in known_uids
        ]
        if dangling:
            findings.append(
                _error(
                    code="chem.ir.unknown_bond_endpoint",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path="stereo.double_bonds",
                    cause=(
                        f"stereo double bond endpoint(s) {sorted(dangling)} name atom_uid "
                        "values that no atom declares"
                    ),
                    action="fix_the_stereo_double_bond_endpoints",
                )
            )
            continue
        if bond_uid not in orders:
            findings.append(
                _error(
                    code="chem.ir.stereo_double_bond_not_double",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path="stereo.double_bonds",
                    cause=(
                        f"stereo double bond {bond_uid!r} has no bond in this molecular IR; "
                        "an E/Z assignment without the bond is unsupported"
                    ),
                    action="declare_the_bond_or_drop_the_stereo_assignment",
                )
            )
            continue
        order_known, order = _known(orders[bond_uid])
        if not order_known:
            findings.append(
                _warning(
                    code="chem.ir.unknown_state",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path="stereo.double_bonds",
                    cause=(
                        "the bond order is explicitly unknown, so the stereo double-bond "
                        "assignment cannot be verified; no error is claimed"
                    ),
                    action="derive_the_bond_order_before_trusting_the_stereo_assignment",
                )
            )
            continue
        if order not in _STEREO_BOND_ORDERS:
            findings.append(
                _error(
                    code="chem.ir.stereo_double_bond_not_double",
                    object_kind="bond",
                    object_uid=bond_uid,
                    field_path="stereo.double_bonds",
                    cause=(
                        f"bond {bond_uid!r} has order {order!r} but carries an E/Z stereo "
                        f"assignment (a stereo double bond needs order 2 or 'aromatic')"
                    ),
                    action="drop_the_stereo_assignment_or_fix_the_bond_order",
                    detail={"order": order if isinstance(order, int) else str(order)},
                )
            )
    return findings


# ── foundation seam: perception-dependent checks ──────────────────────────────

#: Field path of the perception-dependent claim.  A single path means the report
#: carries **one** ``chem.ir.perception_unavailable`` finding per research object, no
#: matter how many aromatic bonds declared the same hole.
_PERCEPTION_FIELD_PATH: Final = "bonds[].order"

#: Bring-your-own provider action for a caller that wants the check to run.
_SUPPLY_FOUNDATION_ACTION: Final = "inject_a_chemistry_foundation_provider_and_revalidate"

#: The bond order whose *validity* is a perception claim, not a declaration.
_PERCEPTION_ONLY_ORDER: Final = "aromatic"


def _perception_dependent_bonds(ir: MolecularIR) -> tuple[int, ...]:
    """Return the positions of bonds whose declared order only perception can judge.

    ``1``/``2``/``3`` are declarations a reader can verify against the source
    document.  ``"aromatic"`` is not: aromaticity is a *ring* property that must be
    perceived.  Claiming it was verified without a perception provider would be a
    fabricated pass, so only these bonds make the foundation check applicable.
    """
    return tuple(
        index for index, bond in enumerate(ir.bonds) if bond.order == _PERCEPTION_ONLY_ORDER
    )


def _atom_positions(ir: MolecularIR) -> dict[str, int] | None:
    """Return ``atom_uid -> source position``, or ``None`` when the IR is not ordered.

    A positional DTO (see :mod:`cccp.chemistry.foundation.types`) can only be built
    from atoms in source order -- the IR documents exactly that, and this function
    verifies it against ``SourceRef.index_map`` instead of assuming it.
    """
    source_index = {entry.atom_uid: entry.source_index for entry in ir.source.index_map}
    positions: dict[str, int] = {}
    for position, atom in enumerate(ir.atoms):
        if source_index.get(atom.atom_uid) != position:
            logger.debug(
                "no positional graph for %s: atom %r is at position %d but its source index is %r",
                _molecular_uid(ir),
                atom.atom_uid,
                position,
                source_index.get(atom.atom_uid),
            )
            return None
        positions[atom.atom_uid] = position
    return positions


def _neutral_graph(ir: MolecularIR) -> NormalizedStructure | None:
    """Build the neutral graph of *ir*, or ``None`` when an explicit hole blocks it.

    Every unknown that would have to be *filled* to build a graph (a per-atom
    formal charge, the total charge, the multiplicity, an unperceived bond order)
    returns ``None`` here: the caller then reports the hole instead of validating a
    graph that no source document declared.
    """
    positions = _atom_positions(ir)
    if positions is None:
        return None
    charges: list[int] = []
    for atom in ir.atoms:
        known, charge = _known(atom.formal_charge)
        if not known:
            return None
        charges.append(int(charge))
    charge_known, total_charge = _known(ir.charge)
    multiplicity_known, multiplicity = _known(ir.multiplicity)
    if not (charge_known and multiplicity_known):
        return None
    bonds: list[FoundationBond] = []
    for bond in ir.bonds:
        order_known, order = _known(bond.order)
        if not order_known:
            return None
        bonds.append(
            FoundationBond(
                a_index=positions[bond.a_uid],
                b_index=positions[bond.b_uid],
                order=order,
            )
        )
    return NormalizedStructure(
        format="ir",
        atom_symbols=tuple(atom.element for atom in ir.atoms),
        formal_charges=tuple(charges),
        bonds=tuple(bonds),
        charge=int(total_charge),
        multiplicity=int(multiplicity),
    )


def _foundation_unavailable(uid: str, refusal: FoundationError | None) -> Diagnostic:
    """Build the single ``chem.ir.perception_unavailable`` finding for one object.

    This is not a pass and not an error: it records that the perception-dependent
    claim was **not made**, why no provider answered, and what to do about it.  The
    reason is the refusals' closed-set code (or ``provider_not_configured`` when no
    provider was injected at all), never a free-text guess.
    """
    reason = refusal.reason if refusal is not None else "provider_not_configured"
    return _warning(
        code="chem.ir.perception_unavailable",
        object_kind="molecular_ir",
        object_uid=uid,
        field_path=_PERCEPTION_FIELD_PATH,
        cause=(
            "the declared bond orders include 'aromatic', whose valence/aromaticity "
            f"only structural perception can judge, and no foundation provider "
            f"answered ({reason}); the valence and aromaticity claim was NOT made"
        ),
        action=_SUPPLY_FOUNDATION_ACTION,
        detail={"foundation_reason": reason},
    )


def _check_structure_perception(
    ir: MolecularIR, foundation: ChemistryFoundationPort | None
) -> list[Diagnostic]:
    """Ask the foundation port to judge the perception-dependent bond orders.

    Degradation is explicit in both directions:

    * no provider, or a provider that refuses -> exactly **one** warning
      (``chem.ir.perception_unavailable``) and no claim;
    * a provider that answers -> the graph is validated for real and each rejected
      declaration becomes a ``chem.ir.perception_conflict`` finding.

    The check never pretends it passed, and it never turns a missing capability
    into an error about the input.
    """
    if not _perception_dependent_bonds(ir):
        return []
    uid = _molecular_uid(ir)
    graph = _neutral_graph(ir)
    if graph is None:
        return [
            _warning(
                code="chem.ir.unknown_state",
                object_kind="molecular_ir",
                object_uid=uid,
                field_path=_PERCEPTION_FIELD_PATH,
                cause=(
                    "the declared bond orders include 'aromatic', but the graph cannot be "
                    "rebuilt positionally (a per-atom formal charge, the total charge, the "
                    "multiplicity or an individual bond order is explicitly unknown, or the "
                    "atoms are not in source order); the aromaticity claim was NOT made"
                ),
                action=("record_the_per_atom_and_total_charge_before_claiming_aromaticity"),
            )
        ]
    if foundation is None:
        return [_foundation_unavailable(uid, None)]
    try:
        validation = foundation.validate_structure(graph)
    except FoundationUnavailable as exc:
        logger.debug("%s: foundation unavailable: %s", uid, exc)
        return [_foundation_unavailable(uid, exc)]
    except FoundationUnsupported as exc:
        logger.debug("%s: foundation refused the structure: %s", uid, exc)
        return [_foundation_unavailable(uid, exc)]

    findings: list[Diagnostic] = []
    for issue in validation.issues:
        field_path = issue.field_path or _PERCEPTION_FIELD_PATH
        detail: dict[str, int | str] = {
            "foundation_issue": issue.code,
            "issue_field_path": issue.field_path,
        }
        builder = _error if issue.severity == "error" else _warning
        findings.append(
            builder(
                code="chem.ir.perception_conflict",
                object_kind="molecular_ir",
                object_uid=uid,
                field_path=field_path,
                cause=issue.message,
                action=(
                    "fix_the_declared_bond_orders_or_the_graph_so_the_structure_is_"
                    "chemically_consistent"
                ),
                detail=detail,
            )
        )
    logger.debug(
        "%s: perception validation ok=%s, %d finding(s)", uid, validation.ok, len(findings)
    )
    return findings


# ── reaction IR checks ─────────────────────────────────────────────────────────


def _reaction_uid(ir: ReactionIR) -> str:
    """Return a deterministic uid for a reaction IR.

    A :class:`ReactionIR` carries no artifact id, so the uid is derived from the
    sorted species it connects -- a stable, relocatable identity with no
    timestamp and no machine path.
    """
    refs = {participant.species_ref for participant in ir.participants}
    refs.update(external.species_ref for external in ir.external_participants)
    return "reaction_ir[" + "|".join(sorted(refs)) + "]"


def _side_atoms(
    ir: ReactionIR,
    role: str,
    molecular_by_uid: Mapping[str, MolecularIR],
) -> tuple[set[str], bool]:
    """Return ``(uids, complete)`` for one balanced side of the reaction."""
    uids: set[str] = set()
    complete = True
    members = [participant for participant in ir.participants if participant.role == role]
    for participant in members:
        species = molecular_by_uid.get(participant.species_ref)
        if species is None:
            complete = False
            continue
        uids.update(atom.atom_uid for atom in species.atoms)
    return (uids, complete)


def _unresolved_suppresses(ir: ReactionIR, uid: str, side_field: str) -> bool:
    """Whether an ``unresolved`` declaration covers *uid* on *side_field*.

    Two declaration shapes suppress a missing-mapping finding:

    * ``atom_mapping.<atom_uid>`` -- this exact atom could not be mapped;
    * ``atom_mapping.<reactant_uid|product_uid>`` -- the whole side could not be
      resolved (the shape the positive corpus fixture uses).

    Suppression always requires the *declaration* to exist; an undeclared gap
    stays an error.
    """
    declared = {entry.where for entry in ir.unresolved}
    return f"{_ATOM_MAPPING_PREFIX}{uid}" in declared or (
        f"{_ATOM_MAPPING_PREFIX}{side_field}" in declared
    )


def _unresolved_uid_holes(ir: ReactionIR, universe: set[str]) -> list[Diagnostic]:
    """Warn when an ``unresolved`` declaration names an atom_uid nobody knows."""
    findings: list[Diagnostic] = []
    if not universe:
        return findings
    for entry in ir.unresolved:
        if not entry.where.startswith(_ATOM_MAPPING_PREFIX):
            continue
        tail = entry.where[len(_ATOM_MAPPING_PREFIX) :]
        if not tail.startswith("atom."):
            continue
        if tail in universe:
            continue
        findings.append(
            _warning(
                code="chem.reaction.unresolved_unknown_uid",
                object_kind="mapping",
                object_uid=tail,
                field_path="unresolved",
                cause=(
                    f"the unresolved declaration {entry.where!r} names atom_uid {tail!r}, "
                    "which appears in no atom mapping and in no supplied molecular IR"
                ),
                action="fix_the_declared_uid_so_the_hole_points_at_a_real_atom",
            )
        )
    return findings


def _check_reaction_mapping(
    ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR] | None
) -> list[Diagnostic]:
    """Mapping coverage, dangling mapping uids and unresolved declarations."""
    supplied = dict(molecular_by_uid or {})
    reaction_uid = _reaction_uid(ir)
    findings: list[Diagnostic] = []

    for ref in missing_species_refs(ir, supplied):
        findings.append(
            _warning(
                code="chem.reaction.species_ir_missing",
                object_kind="participant",
                object_uid=ref,
                field_path="participants",
                cause=(
                    f"no molecular IR was supplied for species {ref!r}, so its atoms cannot "
                    "be checked against the atom mapping or the element ledger"
                ),
                action="pass_molecular_by_uid_with_a_molecular_ir_for_every_species",
            )
        )

    reactant_uids, reactants_complete = _side_atoms(ir, "reactant", supplied)
    product_uids, products_complete = _side_atoms(ir, "product", supplied)
    mapped_reactants = {entry.reactant_uid for entry in ir.atom_mapping}
    mapped_products = {
        entry.product_uid for entry in ir.atom_mapping if not isinstance(entry.product_uid, Unknown)
    }

    for entry in ir.atom_mapping:
        if reactants_complete and entry.reactant_uid not in reactant_uids:
            findings.append(
                _error(
                    code="chem.reaction.mapping_unknown_uid",
                    object_kind="mapping",
                    object_uid=entry.reactant_uid,
                    field_path="atom_mapping.reactant_uid",
                    cause=(
                        f"atom_mapping names reactant atom_uid {entry.reactant_uid!r}, which "
                        "exists in no reactant molecular IR"
                    ),
                    action="fix_the_mapping_uid_or_supply_the_reactant_molecular_ir",
                )
            )
        concrete, product_uid = _known(entry.product_uid)
        if concrete and products_complete and product_uid not in product_uids:
            findings.append(
                _error(
                    code="chem.reaction.mapping_unknown_uid",
                    object_kind="mapping",
                    object_uid=str(product_uid),
                    field_path="atom_mapping.product_uid",
                    cause=(
                        f"atom_mapping names product atom_uid {product_uid!r}, which exists "
                        "in no product molecular IR"
                    ),
                    action="fix_the_mapping_uid_or_supply_the_product_molecular_ir",
                )
            )

    if reactants_complete:
        for atom_uid in sorted(reactant_uids - mapped_reactants):
            if _unresolved_suppresses(ir, atom_uid, "reactant_uid"):
                continue
            findings.append(
                _error(
                    code="chem.reaction.mapping_missing",
                    object_kind="mapping",
                    object_uid=atom_uid,
                    field_path="atom_mapping.reactant_uid",
                    cause=(
                        f"reactant atom_uid {atom_uid!r} has no atom_mapping entry and no "
                        "matching unresolved declaration; an unmapped atom is not a closed "
                        "mapping"
                    ),
                    action="add_the_mapping_entry_or_declare_the_hole_as_unresolved",
                )
            )
    if products_complete:
        for atom_uid in sorted(product_uids - mapped_products):
            if _unresolved_suppresses(ir, atom_uid, "product_uid"):
                continue
            findings.append(
                _error(
                    code="chem.reaction.mapping_missing",
                    object_kind="mapping",
                    object_uid=atom_uid,
                    field_path="atom_mapping.product_uid",
                    cause=(
                        f"product atom_uid {atom_uid!r} is not the target of any mapping "
                        "entry and no unresolved declaration covers it"
                    ),
                    action="add_the_mapping_entry_or_declare_the_hole_as_unresolved",
                )
            )

    universe = set(mapped_reactants) | mapped_products | reactant_uids | product_uids
    findings.extend(_unresolved_uid_holes(ir, universe))
    logger.debug("reaction %s: %d mapping finding(s)", reaction_uid, len(findings))
    return findings


def _charge_unknown_findings(ir: ReactionIR, ledger: ChargeLedger) -> list[Diagnostic]:
    """Report every species whose charge is explicitly unknown (never as ``0``)."""
    findings: list[Diagnostic] = []
    by_ref: dict[str, Participant | ExternalParticipant] = {
        participant.species_ref: participant for participant in ir.participants
    }
    by_ref.update({external.species_ref: external for external in ir.external_participants})
    for ref in ledger.unknown_refs:
        holder = by_ref.get(ref)
        charge = holder.charge if holder is not None else Unknown()
        kind = "external_participant" if isinstance(holder, ExternalParticipant) else "participant"
        findings.append(
            _warning(
                code="chem.ir.unknown_state",
                object_kind=kind,
                object_uid=ref,
                field_path="charge",
                cause=(
                    f"the charge of species {ref!r} is explicitly unknown "
                    f"({_unknown_reason(charge)}); the charge ledger is incomplete and no "
                    "balance claim is made"
                ),
                action="record_the_species_charge_or_keep_the_unknown_and_do_not_balance",
            )
        )
    return findings


def _check_reaction_conservation(
    ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR] | None
) -> list[Diagnostic]:
    """Charge and element conservation across both sides, externals included."""
    reaction_uid = _reaction_uid(ir)
    findings: list[Diagnostic] = []
    ledger = charge_ledger(ir)
    findings.extend(_charge_unknown_findings(ir, ledger))
    if ledger.complete and not ledger.balanced:
        findings.append(
            _error(
                code="chem.reaction.charge_imbalance",
                object_kind="reaction_ir",
                object_uid=reaction_uid,
                field_path="ledger.charge",
                cause=(
                    f"the charge ledger does not balance: reactant side "
                    f"{int(ledger.reactants):+d}, product side "
                    f"{int(ledger.products):+d}; declare the external partners (H+, e-, "
                    "counter-ion) that carry the difference"
                ),
                action="declare_the_missing_external_participant_on_its_side",
                detail={
                    "reactants": int(ledger.reactants),
                    "products": int(ledger.products),
                    "delta": int(ledger.products) - int(ledger.reactants),
                },
            )
        )

    supplied = dict(molecular_by_uid or {})
    missing = missing_species_refs(ir, supplied)
    if missing:
        logger.debug("skipping element ledger for %s: missing %s", reaction_uid, missing)
        return findings

    untabulated = _untabulated_elements(ir, supplied)
    if untabulated:
        findings.append(
            _warning(
                code="chem.ir.unknown_state",
                object_kind="reaction_ir",
                object_uid=reaction_uid,
                field_path="ledger.element",
                cause=(
                    "the element ledger cannot be folded because these atoms name "
                    f"untabulated elements: {sorted(untabulated)}"
                ),
                action="fix_the_imported_element_symbols_before_balancing_elements",
            )
        )
        return findings

    try:
        element_ledger = reaction_ledger(ir, supplied)
    except UnknownElementError as exc:  # pragma: no cover - guarded above
        logger.debug("element ledger unavailable for %s: %s", reaction_uid, exc)
        return findings

    for symbol, row in element_ledger.items():
        if row["reactants"] == row["products"]:
            continue
        findings.append(
            _error(
                code="chem.reaction.element_imbalance",
                object_kind="reaction_ir",
                object_uid=reaction_uid,
                field_path=f"ledger.{symbol}",
                cause=(
                    f"element {symbol} does not conserve: reactant side "
                    f"{row['reactants']}, product side {row['products']}; an open system "
                    "must declare the external partner on the side it belongs to"
                ),
                action="declare_the_missing_species_or_correct_the_stoichiometry",
                detail={
                    "element": symbol,
                    "reactants": row["reactants"],
                    "products": row["products"],
                    "delta": row["products"] - row["reactants"],
                },
            )
        )
    return findings


def _untabulated_elements(ir: ReactionIR, molecular_by_uid: Mapping[str, MolecularIR]) -> set[str]:
    """Return the untabulated element symbols used by the folded species."""
    refs = {participant.species_ref for participant in ir.participants}
    refs.update(external.species_ref for external in ir.external_participants)
    symbols: set[str] = set()
    for ref in sorted(refs):
        species = molecular_by_uid.get(ref)
        if species is None:
            continue
        symbols.update(atom.element for atom in species.atoms if not is_known_element(atom.element))
    return symbols


# ── research IR checks ─────────────────────────────────────────────────────────


def _research_uid(ir: ResearchIR) -> str:
    """Return the stable object uid of a research IR (its question id)."""
    return ir.question.question_id


def _path_resolves(ir: ResearchIR, dotted: str) -> bool:
    """Whether *dotted* names a reachable field path on *ir*."""
    current: Any = ir
    for segment in dotted.split("."):
        if isinstance(current, tuple):
            if not segment.isdigit():
                return False
            index = int(segment)
            if index >= len(current):
                return False
            current = current[index]
            continue
        if is_dataclass(current):
            if segment not in {field.name for field in fields(current)}:
                return False
            current = getattr(current, segment)
            continue
        return False
    return True


def _check_research_declarations(ir: ResearchIR) -> list[Diagnostic]:
    """Competing hypotheses and required-evidence declarations."""
    uid = _research_uid(ir)
    findings: list[Diagnostic] = []
    if not ir.competing_hypotheses:
        findings.append(
            _warning(
                code="chem.research.empty_hypotheses",
                object_kind="research_ir",
                object_uid=uid,
                field_path="competing_hypotheses",
                cause=(
                    "the study declares no competing hypothesis; without a rival "
                    "explanation the question cannot be refuted, only confirmed"
                ),
                action="declare_at_least_one_competing_hypothesis",
            )
        )
    if not ir.required_evidence_types:
        findings.append(
            _warning(
                code="chem.research.required_evidence_missing",
                object_kind="research_ir",
                object_uid=uid,
                field_path="required_evidence_types",
                cause=(
                    "the study declares no required evidence type; an empty evidence list "
                    "cannot separate supported from not_evaluated"
                ),
                action="declare_the_evidence_types_the_question_needs",
            )
        )
    else:
        question_types = set(ir.question.required_evidence_types)
        for evidence_type in ir.required_evidence_types:
            if evidence_type in question_types:
                continue
            findings.append(
                _warning(
                    code="chem.research.evidence_not_in_question",
                    object_kind="research_ir",
                    object_uid=uid,
                    field_path="required_evidence_types",
                    cause=(
                        f"required evidence type {evidence_type!r} is not required by the "
                        f"reused question {uid!r}; the study would collect evidence the "
                        "question does not ask for"
                    ),
                    action="align_the_study_evidence_types_with_the_question_contract",
                )
            )
    for hypothesis in ir.competing_hypotheses:
        if hypothesis.disconfirming_evidence_types:
            continue
        findings.append(
            _warning(
                code="chem.research.hypothesis_without_disconfirming_evidence",
                object_kind="research_ir",
                object_uid=hypothesis.hypothesis_id,
                field_path=f"competing_hypotheses[{hypothesis.hypothesis_id}]",
                cause=(
                    "the hypothesis declares no disconfirming evidence type, so no "
                    "observation could ever refute it"
                ),
                action="declare_the_evidence_that_would_refute_this_hypothesis",
            )
        )
    for entry in ir.unresolved:
        if _path_resolves(ir, entry.where):
            continue
        findings.append(
            _warning(
                code="chem.research.unresolved_unknown_field",
                object_kind="research_ir",
                object_uid=uid,
                field_path="unresolved",
                cause=(
                    f"the unresolved declaration {entry.where!r} does not resolve to any "
                    "field of this research IR, so the hole points nowhere"
                ),
                action="point_the_unresolved_declaration_at_a_real_field_path",
            )
        )
    return findings


def _reaction_species_perception(
    ir: ReactionIR,
    molecular_by_uid: Mapping[str, MolecularIR] | None,
    foundation: ChemistryFoundationPort | None,
) -> list[Diagnostic]:
    """Run the perception-dependent check over every supplied participant IR.

    The species are visited in sorted ``species_ref`` order, so the combined report
    is deterministic; a species that was not supplied is already reported by
    ``chem.reaction.species_ir_missing`` and is not guessed here.
    """
    supplied = dict(molecular_by_uid or {})
    refs = {participant.species_ref for participant in ir.participants}
    refs.update(external.species_ref for external in ir.external_participants)
    findings: list[Diagnostic] = []
    for ref in sorted(refs):
        species = supplied.get(ref)
        if species is None:
            continue
        findings.extend(_check_structure_perception(species, foundation))
    return findings


# ── public entry points ────────────────────────────────────────────────────────


def validate_molecular(
    ir: MolecularIR, *, foundation: ChemistryFoundationPort | None = None
) -> DiagnosticReport:
    """Return every finding about one molecular IR.

    Args:
        ir: The molecular research object to inspect.
        foundation: Optional chemistry foundation port.  Checks that genuinely need
            structural perception (the validity of a declared ``"aromatic"`` bond
            order) go through it; without a provider they report exactly one
            ``chem.ir.perception_unavailable`` warning and make no claim, so an
            unperceived structure is *reported* instead of passing silently.  The
            IR itself stays neutral: the port receives source-order positions and
            neutral DTOs only.

    Returns:
        A canonically ordered :class:`DiagnosticReport`; unknown charge or
        multiplicity yields warnings and never a parity error.

    Raises:
        SemanticCheckError: when *ir* is not a :class:`MolecularIR`.
    """
    if not isinstance(ir, MolecularIR):
        raise SemanticCheckError(
            f"validate_molecular expects a MolecularIR, got {type(ir).__name__}"
        )
    findings: list[Diagnostic] = []
    findings.extend(_check_charge_multiplicity_parity(ir))
    findings.extend(_check_isotope_and_element(ir))
    findings.extend(_check_atom_uid_integrity(ir))
    findings.extend(_check_stereo_consistency(ir))
    findings.extend(_check_structure_perception(ir, foundation))
    report = _report(findings)
    logger.debug("validate_molecular %s: %s", _molecular_uid(ir), report.counts)
    return report


def validate_reaction(
    ir: ReactionIR,
    *,
    molecular_by_uid: Mapping[str, MolecularIR] | None = None,
    foundation: ChemistryFoundationPort | None = None,
) -> DiagnosticReport:
    """Return every finding about one reaction IR.

    Args:
        ir: The reaction research object to inspect.
        molecular_by_uid: ``species_ref -> MolecularIR`` for every participant and
            external participant.  Element conservation and mapping coverage are
            only decidable with it; without it those checks report
            ``chem.reaction.species_ir_missing`` instead of guessing.
        foundation: Optional chemistry foundation port, threaded to the supplied
            participant IRs so a perception-dependent species is reported (once per
            species) instead of silently accepted.

    Returns:
        A canonically ordered :class:`DiagnosticReport`.

    Raises:
        SemanticCheckError: when *ir* is not a :class:`ReactionIR`.
    """
    if not isinstance(ir, ReactionIR):
        raise SemanticCheckError(f"validate_reaction expects a ReactionIR, got {type(ir).__name__}")
    findings: list[Diagnostic] = []
    findings.extend(_check_reaction_mapping(ir, molecular_by_uid))
    findings.extend(_check_reaction_conservation(ir, molecular_by_uid))
    findings.extend(_reaction_species_perception(ir, molecular_by_uid, foundation))
    report = _report(findings)
    logger.debug("validate_reaction %s: %s", _reaction_uid(ir), report.counts)
    return report


def validate_research(ir: ResearchIR) -> DiagnosticReport:
    """Return every finding about one research IR.

    Only rules the frozen type can actually express are applied: empty
    declaration tuples and unresolved paths that point nowhere are warnings, not
    errors, because a research object may legitimately be an early draft.

    Raises:
        SemanticCheckError: when *ir* is not a :class:`ResearchIR`.
    """
    if not isinstance(ir, ResearchIR):
        raise SemanticCheckError(f"validate_research expects a ResearchIR, got {type(ir).__name__}")
    report = _report(_check_research_declarations(ir))
    logger.debug("validate_research %s: %s", _research_uid(ir), report.counts)
    return report


def validate_all(
    *,
    molecular: MolecularIR | None = None,
    reaction: ReactionIR | None = None,
    research: ResearchIR | None = None,
    molecular_by_uid: Mapping[str, MolecularIR] | None = None,
    foundation: ChemistryFoundationPort | None = None,
) -> DiagnosticReport:
    """Validate every supplied research object and return one combined report.

    The combined report is the concatenation of the individual reports, re-sorted
    and de-duplicated, so validating ``molecular`` twice (alone and as part of
    ``molecular_by_uid``) collapses to one finding per
    ``(code, object_uid, field_path)``.

    Args:
        molecular: A molecular IR to validate.
        reaction: A reaction IR to validate.
        research: A research IR to validate.
        molecular_by_uid: ``species_ref -> MolecularIR`` for the reaction check.
        foundation: Optional chemistry foundation port, threaded to every object
            that carries a perception-dependent claim.

    Raises:
        SemanticCheckError: when no object was supplied at all.
    """
    if molecular is None and reaction is None and research is None:
        raise SemanticCheckError("validate_all needs at least one of molecular/reaction/research")
    reports: list[DiagnosticReport] = []
    if molecular is not None:
        reports.append(validate_molecular(molecular, foundation=foundation))
    if reaction is not None:
        reports.append(
            validate_reaction(reaction, molecular_by_uid=molecular_by_uid, foundation=foundation)
        )
    if research is not None:
        reports.append(validate_research(research))
    return combine_reports(*reports)
