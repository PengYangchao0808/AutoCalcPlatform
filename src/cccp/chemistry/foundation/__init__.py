"""CCCP ACP3 A-PR2 — the chemistry foundation seam (re-exports only).

This package initializer contains **no implementation and no side effects**: it
re-exports the neutral DTOs (:mod:`cccp.chemistry.foundation.types`), the typed
refusals (:mod:`cccp.chemistry.foundation.errors`), the single port Protocol
(:mod:`cccp.chemistry.foundation.port`) and the default provider
(:mod:`cccp.chemistry.foundation.rdkit_provider`).

Importing this package must not require a chemistry toolkit: the provider module
imports it lazily inside its methods, so ``import cccp.chemistry.foundation``
works in an environment where no toolkit is importable.  Nothing here may carry
coordinates, canvas/camera/layout data or any third-party object (ANTI-CORE-01).

Author: QCcalc Team
"""

from __future__ import annotations

from .errors import (
    UNAVAILABLE_REASONS,
    UNSUPPORTED_REASONS,
    FoundationError,
    FoundationUnavailable,
    FoundationUnsupported,
)
from .port import ChemistryFoundationPort, StructureInput
from .rdkit_provider import RDKitFoundation
from .types import (
    FOUNDATION_FORMATS,
    FOUNDATION_ISSUE_CODES,
    FOUNDATION_SCHEMA_ID,
    FOUNDATION_SCHEMA_VERSION,
    FOUNDATION_WARNINGS,
    ISSUE_SEVERITIES,
    STEREO_TAGS,
    AtomMapping,
    FoundationBond,
    FoundationIssue,
    FoundationTypeError,
    NormalizedStructure,
    ParsedStructure,
    StructureComparison,
    StructureValidation,
)

__all__ = [
    "FOUNDATION_FORMATS",
    "FOUNDATION_ISSUE_CODES",
    "FOUNDATION_SCHEMA_ID",
    "FOUNDATION_SCHEMA_VERSION",
    "FOUNDATION_WARNINGS",
    "ISSUE_SEVERITIES",
    "STEREO_TAGS",
    "UNAVAILABLE_REASONS",
    "UNSUPPORTED_REASONS",
    "AtomMapping",
    "ChemistryFoundationPort",
    "FoundationBond",
    "FoundationError",
    "FoundationIssue",
    "FoundationTypeError",
    "FoundationUnavailable",
    "FoundationUnsupported",
    "NormalizedStructure",
    "ParsedStructure",
    "RDKitFoundation",
    "StructureComparison",
    "StructureInput",
    "StructureValidation",
]
