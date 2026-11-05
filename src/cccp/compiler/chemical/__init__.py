"""Chemical Compiler (ACP3 A line, A-PR3) — pure re-export surface.

The implementation lives in the sibling modules:

* :mod:`~cccp.compiler.chemical.plan` — the frozen ``ResearchPlan`` /
  ``PlanStep`` / ``ScientificConstraints`` contract and the plan identity;
* :mod:`~cccp.compiler.chemical.rulepack` — the declarative rulepack types;
* :mod:`~cccp.compiler.chemical.rules` — the shipped rulepack data;
* :mod:`~cccp.compiler.chemical.compiler` — ``compile_research_plan``;
* :mod:`~cccp.compiler.chemical.codec` — canonical JSON ↔ dataclass;
* :mod:`~cccp.compiler.chemical.refusal` — refusal codes and error type;
* :mod:`~cccp.compiler.chemical.diagnostics` — diagnostic vocabulary;
* :mod:`~cccp.compiler.chemical.capability_port` — the capability catalog port
  the lowering resolves step requirements through;
* :mod:`~cccp.compiler.chemical.lowering` — the single
  ``ResearchPlan -> WorkflowRecipe`` lowering adapter.

This initializer contains no implementation and no side effects.

Author: QCcalc Team
"""

from __future__ import annotations

from . import capability_port as capability_port
from . import codec as codec
from . import compiler as compiler
from . import diagnostics as diagnostics
from . import lowering as lowering
from . import plan as plan
from . import refusal as refusal
from . import rulepack as rulepack
from . import rules as rules
from .capability_port import (
    CAPABILITY_KINDS,
    CAPABILITY_VIEW_KEYS,
    CATALOG_SNAPSHOT_KEYS,
    CATALOG_SNAPSHOT_SCHEMA_VERSION,
    SNAPSHOT_FRESHNESS_STATES,
    SNAPSHOT_SOURCES,
    CapabilityCatalogPort,
    CapabilitySnapshotError,
    CapabilitySnapshotMetadata,
    CapabilitySnapshotShapeError,
    CapabilityView,
    CatalogDigestMismatchError,
    FixtureCapabilityCatalog,
    compute_snapshot_digest,
)
from .codec import (
    research_plan_from_dict,
    research_plan_from_json,
    research_plan_to_dict,
    research_plan_to_json,
)
from .compiler import compile_research_plan, ir_digest
from .lowering import (
    GATE_VALIDATOR_IDS,
    LOWERED_STEP_SELECTOR_KIND,
    LOWERING_DIAGNOSTIC_CODES,
    LOWERING_REFUSAL_CODES,
    CapabilityGap,
    LoweredRecipe,
    LoweringRefused,
    lower_plan,
)
from .diagnostics import (
    DIAGNOSTIC_CODES,
    DIAGNOSTIC_KEYS,
    DIAGNOSTIC_ONLY_STEP,
    DIAGNOSTIC_SEVERITIES,
    NO_STOPPING_RULES_DECLARED,
    UNKNOWN_ELECTRONIC_STATE_CARRIED,
    UNRESOLVED_INPUT_VALUE,
    diagnostic,
)
from .lowering import (
    GATE_VALIDATOR_IDS,
    LOWERED_STEP_SELECTOR_KIND,
    LOWERING_DIAGNOSTIC_CODES,
    LOWERING_REFUSAL_CODES,
    CapabilityGap,
    LoweredRecipe,
    LoweringRefused,
    lower_plan,
)
from .plan import (
    CAPABILITY_REQUIREMENT_KEYS,
    COMPILER_VERSION,
    IR_REF_KEYS,
    IR_REF_KINDS,
    PLAN_STEP_KEYS,
    RESEARCH_PLAN_KEYS,
    RESEARCH_PLAN_SCHEMA_VERSION,
    RULEPACK_REF_KEYS,
    SCIENTIFIC_CONSTRAINTS_KEYS,
    STEP_ID_PATTERN,
    STOPPING_RULE_KEYS,
    CapabilityRequirement,
    IRRef,
    PlanStep,
    ResearchPlan,
    ResearchPlanError,
    RulepackRef,
    ScientificConstraints,
    compose_body,
    plan_body,
    plan_fingerprint,
    stopping_rule_to_dict,
)
from .refusal import REFUSAL_CODES, CompilationRefused
from .rulepack import Rule, Rulepack, RulepackError, StepTemplate
from .rules import CORE_RULE_ID, CORE_RULEPACK, CORE_RULEPACK_VERSION

__all__ = [
    "CAPABILITY_KINDS",
    "CAPABILITY_REQUIREMENT_KEYS",
    "CAPABILITY_VIEW_KEYS",
    "CATALOG_SNAPSHOT_KEYS",
    "CATALOG_SNAPSHOT_SCHEMA_VERSION",
    "COMPILER_VERSION",
    "CORE_RULEPACK",
    "CORE_RULEPACK_VERSION",
    "CORE_RULE_ID",
    "CapabilityCatalogPort",
    "CapabilityGap",
    "CapabilityRequirement",
    "CapabilitySnapshotError",
    "CapabilitySnapshotMetadata",
    "CapabilitySnapshotShapeError",
    "CapabilityView",
    "CatalogDigestMismatchError",
    "CompilationRefused",
    "DIAGNOSTIC_CODES",
    "DIAGNOSTIC_KEYS",
    "DIAGNOSTIC_ONLY_STEP",
    "DIAGNOSTIC_SEVERITIES",
    "FixtureCapabilityCatalog",
    "GATE_VALIDATOR_IDS",
    "IRRef",
    "IR_REF_KEYS",
    "IR_REF_KINDS",
    "LOWERED_STEP_SELECTOR_KIND",
    "LOWERING_DIAGNOSTIC_CODES",
    "LOWERING_REFUSAL_CODES",
    "LoweredRecipe",
    "LoweringRefused",
    "NO_STOPPING_RULES_DECLARED",
    "PLAN_STEP_KEYS",
    "PlanStep",
    "REFUSAL_CODES",
    "RESEARCH_PLAN_KEYS",
    "RESEARCH_PLAN_SCHEMA_VERSION",
    "RULEPACK_REF_KEYS",
    "ResearchPlan",
    "ResearchPlanError",
    "Rule",
    "Rulepack",
    "RulepackError",
    "RulepackRef",
    "SCIENTIFIC_CONSTRAINTS_KEYS",
    "SNAPSHOT_FRESHNESS_STATES",
    "SNAPSHOT_SOURCES",
    "STEP_ID_PATTERN",
    "STOPPING_RULE_KEYS",
    "ScientificConstraints",
    "StepTemplate",
    "UNKNOWN_ELECTRONIC_STATE_CARRIED",
    "UNRESOLVED_INPUT_VALUE",
    "capability_port",
    "codec",
    "compile_research_plan",
    "compiler",
    "compose_body",
    "compute_snapshot_digest",
    "diagnostic",
    "diagnostics",
    "ir_digest",
    "lower_plan",
    "lowering",
    "plan",
    "plan_body",
    "plan_fingerprint",
    "refusal",
    "research_plan_from_dict",
    "research_plan_from_json",
    "research_plan_to_dict",
    "research_plan_to_json",
    "rulepack",
    "rules",
    "stopping_rule_to_dict",
]

