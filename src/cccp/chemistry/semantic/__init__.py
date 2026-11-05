"""CCCP ACP3 A-PR2 — the Chemical IR semantic check layer (pure, dependency-free).

The package has exactly one job: read the frozen Chemical IR
(:mod:`cccp.chemistry.ir`) and return a deterministic
:class:`~cccp.chemistry.semantic.diagnostics.DiagnosticReport`.  It performs no
I/O, owns no state, submits nothing and imports neither ``acp`` nor
``acp_services``; a caller can run it in a pure-analysis context.

This module is a pure re-export surface (no implementation, per the repository
``__init__`` rule); the checks live in :mod:`cccp.chemistry.semantic.checks`, the
ledgers in :mod:`cccp.chemistry.semantic.conservation`, the closed vocabulary in
:mod:`cccp.chemistry.semantic.diagnostics` and the check index in
:mod:`cccp.chemistry.semantic.registry`.

Author: QCcalc Team
"""

from __future__ import annotations

from cccp.chemistry.semantic.checks import (
    SemanticCheckError,
    validate_all,
    validate_molecular,
    validate_reaction,
    validate_research,
)
from cccp.chemistry.semantic.conservation import (
    ChargeLedger,
    LedgerIncompleteError,
    charge_ledger,
    element_deltas,
    missing_species_refs,
    reaction_ledger,
)
from cccp.chemistry.semantic.diagnostics import (
    DIAGNOSTIC_CODES,
    DIAGNOSTICS_SCHEMA_ID,
    DIAGNOSTICS_SCHEMA_VERSION,
    OBJECT_KINDS,
    SEVERITIES,
    Diagnostic,
    DiagnosticError,
    DiagnosticReport,
    DiagnosticSeverity,
    combine_reports,
)
from cccp.chemistry.semantic.elements import (
    ATOMIC_NUMBERS,
    UnknownElementError,
    atomic_number,
    electron_count,
    is_known_element,
    is_valid_isotope,
    parity_is_consistent,
    unpaired_electrons,
)
from cccp.chemistry.semantic.registry import (
    SEMANTIC_CHECKS,
    CheckSpec,
    checks_for,
    registered_codes,
    unregistered_checks,
    unregistered_codes,
)

__all__ = [
    "ATOMIC_NUMBERS",
    "DIAGNOSTIC_CODES",
    "DIAGNOSTICS_SCHEMA_ID",
    "DIAGNOSTICS_SCHEMA_VERSION",
    "OBJECT_KINDS",
    "SEMANTIC_CHECKS",
    "SEVERITIES",
    "ChargeLedger",
    "CheckSpec",
    "Diagnostic",
    "DiagnosticError",
    "DiagnosticReport",
    "DiagnosticSeverity",
    "LedgerIncompleteError",
    "SemanticCheckError",
    "UnknownElementError",
    "atomic_number",
    "charge_ledger",
    "checks_for",
    "combine_reports",
    "electron_count",
    "element_deltas",
    "is_known_element",
    "is_valid_isotope",
    "missing_species_refs",
    "parity_is_consistent",
    "reaction_ledger",
    "registered_codes",
    "unpaired_electrons",
    "unregistered_checks",
    "unregistered_codes",
    "validate_all",
    "validate_molecular",
    "validate_reaction",
    "validate_research",
]
