"""The single registry of implemented semantic checks (A-PR2).

``semantic/checks.py`` implements the checks; this module is the declarative
index of them.  It exists so the closed code list in
:data:`~cccp.chemistry.semantic.diagnostics.DIAGNOSTIC_CODES` cannot drift away
from the checks that are actually implemented:

* every code in the closed tuple must be registered exactly once;
* every registered check must declare a code from the closed tuple;
* the registry fixes each code's severity, so the same code can never be an
  ``error`` in one module and a ``warning`` in another.

A test in ``tests/test_cccp_chemistry_semantic.py`` asserts both directions, so
adding a code without a check (or a check with an unregistered code) fails.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal

from cccp.chemistry.semantic.diagnostics import (
    DIAGNOSTIC_CODES,
    DiagnosticError,
    DiagnosticSeverity,
)

logger = logging.getLogger(__name__)

__all__ = [
    "SEMANTIC_CHECKS",
    "CheckSpec",
    "checks_for",
    "registered_codes",
    "unregistered_checks",
    "unregistered_codes",
]

#: IR kinds a check can target.
CheckTarget = Literal["molecular_ir", "reaction_ir", "research_ir"]


@dataclass(frozen=True, slots=True)
class CheckSpec:
    """One implemented check: which IR kind it reads and which code it emits.

    Attributes:
        check_id: Stable id of the check function.
        ir_kind: The research object the check reads.
        code: The diagnostic code the check emits (one code per check).
        severity: Fixed severity of that code.
        description: What the check decides, in one line.
    """

    check_id: str
    ir_kind: CheckTarget
    code: str
    severity: DiagnosticSeverity
    description: str


#: Every implemented check, in report order per IR kind.
SEMANTIC_CHECKS: Final[tuple[CheckSpec, ...]] = (
    CheckSpec(
        check_id="molecular.unknown_state",
        ir_kind="molecular_ir",
        code="chem.ir.unknown_state",
        severity="warning",
        description=(
            "an explicitly unknown charge/multiplicity/bond order blocks a claim and is "
            "reported as a warning instead of becoming a parity error"
        ),
    ),
    CheckSpec(
        check_id="molecular.element_tabulated",
        ir_kind="molecular_ir",
        code="chem.ir.element_unknown",
        severity="error",
        description="every atom element must have an accepted atomic number",
    ),
    CheckSpec(
        check_id="molecular.isotope_valid",
        ir_kind="molecular_ir",
        code="chem.ir.isotope_invalid",
        severity="error",
        description="a present isotope must be a positive integer on a tabulated element",
    ),
    CheckSpec(
        check_id="molecular.charge_multiplicity_parity",
        ir_kind="molecular_ir",
        code="chem.ir.charge_multiplicity_parity",
        severity="error",
        description="(electrons - (multiplicity - 1)) must be even for two concrete values",
    ),
    CheckSpec(
        check_id="molecular.atom_uid_unique",
        ir_kind="molecular_ir",
        code="chem.ir.duplicate_atom_uid",
        severity="error",
        description="an atom_uid identifies exactly one atom",
    ),
    CheckSpec(
        check_id="molecular.bond_endpoints",
        ir_kind="molecular_ir",
        code="chem.ir.unknown_bond_endpoint",
        severity="error",
        description="a bond endpoint (or stereo double-bond endpoint) must be a declared atom",
    ),
    CheckSpec(
        check_id="molecular.bond_not_self",
        ir_kind="molecular_ir",
        code="chem.ir.self_bond",
        severity="error",
        description="a bond connects two distinct atoms",
    ),
    CheckSpec(
        check_id="molecular.bond_unique",
        ir_kind="molecular_ir",
        code="chem.ir.duplicate_bond",
        severity="error",
        description="one bond per atom pair; a second order is an order change",
    ),
    CheckSpec(
        check_id="molecular.stereo_center_known",
        ir_kind="molecular_ir",
        code="chem.ir.stereo_center_unknown",
        severity="error",
        description="a stereo center must be a declared atom",
    ),
    CheckSpec(
        check_id="molecular.stereo_double_bond_order",
        ir_kind="molecular_ir",
        code="chem.ir.stereo_double_bond_not_double",
        severity="error",
        description="an E/Z assignment needs a bond of order 2 or aromatic",
    ),
    CheckSpec(
        check_id="reaction.species_ir_supplied",
        ir_kind="reaction_ir",
        code="chem.reaction.species_ir_missing",
        severity="warning",
        description="coverage and element conservation need a molecular IR per species",
    ),
    CheckSpec(
        check_id="reaction.mapping_uid_known",
        ir_kind="reaction_ir",
        code="chem.reaction.mapping_unknown_uid",
        severity="error",
        description="a mapping entry must name atoms of the declared reactants/products",
    ),
    CheckSpec(
        check_id="reaction.mapping_coverage",
        ir_kind="reaction_ir",
        code="chem.reaction.mapping_missing",
        severity="error",
        description="every participant atom is mapped or explicitly declared unresolved",
    ),
    CheckSpec(
        check_id="reaction.unresolved_uid_known",
        ir_kind="reaction_ir",
        code="chem.reaction.unresolved_unknown_uid",
        severity="warning",
        description="an unresolved declaration names an atom but no atom mapping knows it",
    ),
    CheckSpec(
        check_id="reaction.charge_conserved",
        ir_kind="reaction_ir",
        code="chem.reaction.charge_imbalance",
        severity="error",
        description="the charge ledger balances across both sides and the externals",
    ),
    CheckSpec(
        check_id="reaction.elements_conserved",
        ir_kind="reaction_ir",
        code="chem.reaction.element_imbalance",
        severity="error",
        description="every element conserves across both sides and the externals",
    ),
    CheckSpec(
        check_id="research.hypotheses_declared",
        ir_kind="research_ir",
        code="chem.research.empty_hypotheses",
        severity="warning",
        description="a study without a competing hypothesis cannot be refuted",
    ),
    CheckSpec(
        check_id="research.evidence_declared",
        ir_kind="research_ir",
        code="chem.research.required_evidence_missing",
        severity="warning",
        description="an empty required-evidence list cannot separate supported from not_evaluated",
    ),
    CheckSpec(
        check_id="research.evidence_aligns_with_question",
        ir_kind="research_ir",
        code="chem.research.evidence_not_in_question",
        severity="warning",
        description="study evidence types stay inside the reused question contract",
    ),
    CheckSpec(
        check_id="research.hypothesis_falsifiable",
        ir_kind="research_ir",
        code="chem.research.hypothesis_without_disconfirming_evidence",
        severity="warning",
        description="a hypothesis declares what observation would refute it",
    ),
    CheckSpec(
        check_id="research.unresolved_path_resolves",
        ir_kind="research_ir",
        code="chem.research.unresolved_unknown_field",
        severity="warning",
        description="an unresolved declaration points at a real field of the research IR",
    ),
    CheckSpec(
        check_id="molecular.foundation_answers",
        ir_kind="molecular_ir",
        code="chem.ir.perception_unavailable",
        severity="warning",
        description=(
            "a perception-dependent check (valence/aromaticity of a declared aromatic "
            "bond order) could not run because no foundation provider answered"
        ),
    ),
    CheckSpec(
        check_id="molecular.perception_consistent",
        ir_kind="molecular_ir",
        code="chem.ir.perception_conflict",
        severity="error",
        description=(
            "the foundation provider answered and rejected the declared graph "
            "(valence/aromaticity), so no consistent structure claim can be made"
        ),
    ),
)


def registered_codes() -> tuple[str, ...]:
    """Return the codes declared by the registry, sorted."""
    return tuple(sorted(spec.code for spec in SEMANTIC_CHECKS))


def checks_for(ir_kind: CheckTarget) -> tuple[CheckSpec, ...]:
    """Return the checks that read *ir_kind*, in report order."""
    return tuple(spec for spec in SEMANTIC_CHECKS if spec.ir_kind == ir_kind)


def unregistered_codes() -> tuple[str, ...]:
    """Codes in the closed vocabulary that no implemented check declares."""
    registered = set(registered_codes())
    return tuple(sorted(code for code in DIAGNOSTIC_CODES if code not in registered))


def unregistered_checks() -> tuple[str, ...]:
    """Check ids that declare a code outside the closed vocabulary."""
    known = set(DIAGNOSTIC_CODES)
    return tuple(sorted(spec.check_id for spec in SEMANTIC_CHECKS if spec.code not in known))


def _assert_registry_closed() -> Mapping[str, int]:
    """Refuse to import a registry that disagrees with the closed vocabulary.

    Returns:
        The per-code registration counts (``1`` for every code).

    Raises:
        DiagnosticError: when a code is missing, unknown or registered twice.
    """
    missing = unregistered_codes()
    if missing:
        raise DiagnosticError(
            f"DIAGNOSTIC_CODES has no implementing check for {list(missing)}; register the "
            "check in semantic/registry.py or remove the code"
        )
    unknown = unregistered_checks()
    if unknown:
        raise DiagnosticError(f"these checks emit a code outside DIAGNOSTIC_CODES: {list(unknown)}")
    counts: dict[str, int] = {}
    for spec in SEMANTIC_CHECKS:
        counts[spec.code] = counts.get(spec.code, 0) + 1
    duplicated = sorted(code for code, count in counts.items() if count != 1)
    if duplicated:
        raise DiagnosticError(
            f"these codes are registered more than once: {duplicated}; one code is one check"
        )
    return counts


_CODE_REGISTRATION: Final = _assert_registry_closed()
