"""CCCP Compiler — the Chemical Compiler of the ACP3 A line (re-exports only).

This package initializer contains **no implementation and no side effects**.  It
re-exports the public surface of :mod:`cccp.compiler.chemical`, the compiler that
turns a frozen research Chemical IR into a :class:`ResearchPlan`:

* :func:`compile_research_plan` — the single entry point
  (``ResearchIR -> ResearchPlan``);
* :class:`ResearchPlan` / :class:`PlanStep` — the capability-and-constraint
  contract a plan states, with plan-local step ids and no execution fields;
* :class:`Rulepack` / :class:`~cccp.compiler.chemical.rules.CORE_RULEPACK` — the
  declarative, versioned evidence-to-steps mapping;
* :class:`CompilationRefused` / :data:`REFUSAL_CODES` — refusal as a first-class
  outcome, never a degraded plan.

Importing ``cccp.compiler`` must never pull in ``acp`` or ``acp_services``
(guarded by ``tests/test_cccp_isolation.py``): the compiler is pure science-side
code with no execution, no platform state and no provider binding.

Author: QCcalc Team
"""

from __future__ import annotations

from . import chemical as chemical
from .chemical import (
    CAPABILITY_REQUIREMENT_KEYS,
    COMPILER_VERSION,
    CORE_RULE_ID,
    CORE_RULEPACK,
    CORE_RULEPACK_VERSION,
    DIAGNOSTIC_CODES,
    DIAGNOSTIC_KEYS,
    DIAGNOSTIC_SEVERITIES,
    IR_REF_KEYS,
    IR_REF_KINDS,
    PLAN_STEP_KEYS,
    REFUSAL_CODES,
    RESEARCH_PLAN_KEYS,
    RESEARCH_PLAN_SCHEMA_VERSION,
    RULEPACK_REF_KEYS,
    SCIENTIFIC_CONSTRAINTS_KEYS,
    STEP_ID_PATTERN,
    STOPPING_RULE_KEYS,
    CapabilityRequirement,
    CompilationRefused,
    IRRef,
    PlanStep,
    ResearchPlan,
    ResearchPlanError,
    Rule,
    Rulepack,
    RulepackError,
    RulepackRef,
    ScientificConstraints,
    StepTemplate,
    compile_research_plan,
    compose_body,
    diagnostic,
    ir_digest,
    plan_body,
    plan_fingerprint,
    research_plan_from_dict,
    research_plan_from_json,
    research_plan_to_dict,
    research_plan_to_json,
    stopping_rule_to_dict,
)

__all__ = [
    "CAPABILITY_REQUIREMENT_KEYS",
    "COMPILER_VERSION",
    "CORE_RULEPACK",
    "CORE_RULEPACK_VERSION",
    "CORE_RULE_ID",
    "DIAGNOSTIC_CODES",
    "DIAGNOSTIC_KEYS",
    "DIAGNOSTIC_SEVERITIES",
    "IR_REF_KEYS",
    "IR_REF_KINDS",
    "PLAN_STEP_KEYS",
    "REFUSAL_CODES",
    "RESEARCH_PLAN_KEYS",
    "RESEARCH_PLAN_SCHEMA_VERSION",
    "RULEPACK_REF_KEYS",
    "SCIENTIFIC_CONSTRAINTS_KEYS",
    "STOPPING_RULE_KEYS",
    "STEP_ID_PATTERN",
    "CapabilityRequirement",
    "CompilationRefused",
    "IRRef",
    "PlanStep",
    "ResearchPlan",
    "ResearchPlanError",
    "Rule",
    "Rulepack",
    "RulepackError",
    "RulepackRef",
    "ScientificConstraints",
    "StepTemplate",
    "chemical",
    "compile_research_plan",
    "compose_body",
    "diagnostic",
    "ir_digest",
    "plan_body",
    "plan_fingerprint",
    "research_plan_from_dict",
    "research_plan_from_json",
    "research_plan_to_dict",
    "research_plan_to_json",
    "stopping_rule_to_dict",
]
