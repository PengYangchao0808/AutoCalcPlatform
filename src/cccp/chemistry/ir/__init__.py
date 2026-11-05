"""Chemical IR subpackage exports (no implementation).

The implementation lives in the sibling modules; this initializer only
re-exports the public names so ``from cccp.chemistry.ir import MolecularIR``
works without importing private modules.

Author: QCcalc Team
"""

from __future__ import annotations

from . import codec as codec
from . import molecular as molecular
from . import reaction as reaction
from . import research as research
from . import unknown as unknown
from .codec import (
    MOLECULAR_IR_KEYS,
    REACTION_IR_KEYS,
    RESEARCH_IR_KEYS,
    molecular_ir_from_dict,
    molecular_ir_from_json,
    molecular_ir_to_dict,
    molecular_ir_to_json,
    reaction_ir_from_dict,
    reaction_ir_from_json,
    reaction_ir_to_dict,
    reaction_ir_to_json,
    research_ir_from_dict,
    research_ir_from_json,
    research_ir_to_dict,
    research_ir_to_json,
)
from .molecular import (
    BOND_ORDERS,
    MOLECULAR_IR_SCHEMA_VERSION,
    STEREO_STATUSES,
    AtomIR,
    BondIR,
    IndexMapEntry,
    MolecularIR,
    MolecularIRError,
    SourceRef,
    StereoDoubleBondIR,
    StereoSpec,
)
from .reaction import (
    BOND_CHANGE_KINDS,
    EXTERNAL_PARTICIPANT_SIDES,
    PARTICIPANT_ROLES,
    REACTION_IR_SCHEMA_VERSION,
    AtomMappingEntry,
    BondChange,
    ExternalParticipant,
    Participant,
    ReactionChargeImbalanceError,
    ReactionIR,
    ReactionIRError,
    ReactionMappingError,
)
from .research import (
    RESEARCH_IR_SCHEMA_VERSION,
    STOPPING_RULE_ACTIONS,
    Hypothesis,
    ResearchIR,
    ResearchIRError,
    StoppingRule,
)
from .unknown import (
    UNKNOWN_REASON_FIELD,
    UNKNOWN_REASONS,
    Unknown,
    UnknownStateError,
    UnresolvedEntry,
    is_unknown,
    read_value,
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
    "codec",
    "is_unknown",
    "molecular",
    "molecular_ir_from_dict",
    "molecular_ir_from_json",
    "molecular_ir_to_dict",
    "molecular_ir_to_json",
    "reaction",
    "reaction_ir_from_dict",
    "reaction_ir_from_json",
    "reaction_ir_to_dict",
    "reaction_ir_to_json",
    "read_value",
    "research",
    "research_ir_from_dict",
    "research_ir_from_json",
    "research_ir_to_dict",
    "research_ir_to_json",
    "unknown",
    "unknown_from_dict",
    "unknown_to_dict",
]
