"""CCCP Chemistry — the Chemical IR "research object" layer (re-exports only).

This package initializer contains **no implementation and no side effects**.
It re-exports the frozen Chemical IR types from :mod:`cccp.chemistry.ir`:

* :class:`~cccp.chemistry.ir.molecular.MolecularIR` — per-species research
  object (atoms/bonds/stereo/charge/multiplicity + import provenance);
* :class:`~cccp.chemistry.ir.reaction.ReactionIR` — endpoints, atom mapping,
  bond changes and open-system external participants;
* :class:`~cccp.chemistry.ir.research.ResearchIR` — question, competing
  hypotheses, evidence requirements and stopping rules, reusing the ACP2
  science contracts;
* :class:`~cccp.chemistry.ir.unknown.Unknown` — the explicit-unknown sentinel.

Importing ``cccp.chemistry`` must never pull in ``acp`` or ``acp_services``
(guarded by ``tests/test_cccp_isolation.py``): these are pure scientific
contracts, not an execution path.

Author: QCcalc Team
"""

from __future__ import annotations

from . import ir as ir
from .ir import (
    BOND_CHANGE_KINDS,
    BOND_ORDERS,
    EXTERNAL_PARTICIPANT_SIDES,
    MOLECULAR_IR_KEYS,
    MOLECULAR_IR_SCHEMA_VERSION,
    PARTICIPANT_ROLES,
    REACTION_IR_KEYS,
    REACTION_IR_SCHEMA_VERSION,
    RESEARCH_IR_KEYS,
    RESEARCH_IR_SCHEMA_VERSION,
    STEREO_STATUSES,
    STOPPING_RULE_ACTIONS,
    UNKNOWN_REASON_FIELD,
    UNKNOWN_REASONS,
    AtomIR,
    AtomMappingEntry,
    BondChange,
    BondIR,
    ExternalParticipant,
    Hypothesis,
    IndexMapEntry,
    MolecularIR,
    MolecularIRError,
    Participant,
    ReactionChargeImbalanceError,
    ReactionIR,
    ReactionIRError,
    ReactionMappingError,
    ResearchIR,
    ResearchIRError,
    SourceRef,
    StereoDoubleBondIR,
    StereoSpec,
    StoppingRule,
    Unknown,
    UnknownStateError,
    UnresolvedEntry,
    is_unknown,
    molecular_ir_from_dict,
    molecular_ir_from_json,
    molecular_ir_to_dict,
    molecular_ir_to_json,
    reaction_ir_from_dict,
    reaction_ir_from_json,
    reaction_ir_to_dict,
    reaction_ir_to_json,
    read_value,
    research_ir_from_dict,
    research_ir_from_json,
    research_ir_to_dict,
    research_ir_to_json,
    unknown_from_dict,
    unknown_to_dict,
)

__all__ = [
    "BOND_CHANGE_KINDS",
    "BOND_ORDERS",
    "EXTERNAL_PARTICIPANT_SIDES",
    "MOLECULAR_IR_KEYS",
    "MOLECULAR_IR_SCHEMA_VERSION",
    "PARTICIPANT_ROLES",
    "REACTION_IR_KEYS",
    "REACTION_IR_SCHEMA_VERSION",
    "RESEARCH_IR_KEYS",
    "RESEARCH_IR_SCHEMA_VERSION",
    "STOPPING_RULE_ACTIONS",
    "STEREO_STATUSES",
    "UNKNOWN_REASONS",
    "UNKNOWN_REASON_FIELD",
    "AtomIR",
    "AtomMappingEntry",
    "BondChange",
    "BondIR",
    "ExternalParticipant",
    "Hypothesis",
    "IndexMapEntry",
    "MolecularIR",
    "MolecularIRError",
    "Participant",
    "ReactionChargeImbalanceError",
    "ReactionIR",
    "ReactionIRError",
    "ReactionMappingError",
    "ResearchIR",
    "ResearchIRError",
    "SourceRef",
    "StereoDoubleBondIR",
    "StereoSpec",
    "StoppingRule",
    "Unknown",
    "UnknownStateError",
    "UnresolvedEntry",
    "ir",
    "is_unknown",
    "molecular_ir_from_dict",
    "molecular_ir_from_json",
    "molecular_ir_to_dict",
    "molecular_ir_to_json",
    "reaction_ir_from_dict",
    "reaction_ir_from_json",
    "reaction_ir_to_dict",
    "reaction_ir_to_json",
    "read_value",
    "research_ir_from_dict",
    "research_ir_from_json",
    "research_ir_to_dict",
    "research_ir_to_json",
    "unknown_from_dict",
    "unknown_to_dict",
]
