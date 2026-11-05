"""Canonical JSON codec for the ACP3 ``ResearchPlan`` contract (A-PR3).

The codec is the only place a plan becomes text, and the only place text
becomes a plan.  It reuses the shared closed-shape helpers of
:mod:`cccp.analysis.research._common`:

* canonical text is :func:`~cccp.analysis.research._common.canonical_json`
  (sorted keys, two-space indent, one trailing newline), so
  ``encode -> decode -> encode`` is byte-identical;
* unknown keys are rejected by
  :func:`~cccp.analysis.research._common.reject_unknown_keys`;
* platform/model fields (``role``, ``cost``, ``price``, ``queue``, ``account``,
  ``job_status``, ``model_role``) are rejected anywhere in the document by
  :func:`~cccp.analysis.research._common.reject_forbidden_keys`;
* ``schema_version`` is read with
  :func:`~cccp.analysis.research._common.read_schema_version`, and an unknown
  major is refused rather than coerced.

Decoding also re-checks the plan identity: a document whose ``plan_id`` is not
the fingerprint of its own body is rejected, so a hand-edited fixture cannot
silently become a "valid" plan.

Author: QCcalc Team
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any, Literal, cast

from cccp.analysis.research._common import (
    SchemaViolationError,
    canonical_json,
    read_schema_version,
    reject_forbidden_keys,
    reject_unknown_keys,
    require_int,
    require_keys,
    require_mapping,
    require_sequence,
    require_string,
)
from cccp.analysis.research.question import ComparisonConditions, ElectronicStateRef
from cccp.chemistry.ir.research import StoppingRule
from cccp.compiler.chemical.plan import (
    CAPABILITY_REQUIREMENT_KEYS,
    IR_REF_KEYS,
    PLAN_STEP_KEYS,
    RESEARCH_PLAN_KEYS,
    RESEARCH_PLAN_SCHEMA_VERSION,
    RULEPACK_REF_KEYS,
    SCIENTIFIC_CONSTRAINTS_KEYS,
    STOPPING_RULE_KEYS,
    CapabilityRequirement,
    IRRef,
    PlanStep,
    ResearchPlan,
    ResearchPlanError,
    RulepackRef,
    ScientificConstraints,
)

logger = logging.getLogger(__name__)

__all__ = [
    "research_plan_from_dict",
    "research_plan_from_json",
    "research_plan_to_dict",
    "research_plan_to_json",
]

#: Stopping-rule action vocabulary (the frozen Chemical IR literal set).
_StoppingAction = Literal["stop_collection", "mark_inconclusive", "escalate"]


def research_plan_to_dict(plan: ResearchPlan) -> dict[str, Any]:
    """Return the canonical schema-shaped mapping for *plan*."""
    if not isinstance(plan, ResearchPlan):
        raise ResearchPlanError("research_plan_to_dict expects a ResearchPlan")
    return plan.to_dict()


def research_plan_to_json(plan: ResearchPlan) -> str:
    """Return the canonical JSON text for *plan* (sorted keys, stable bytes)."""
    return canonical_json(research_plan_to_dict(plan))


def _decode_ir_ref(payload: Any, where: str) -> IRRef:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, IR_REF_KEYS, where)
    require_keys(data, IR_REF_KEYS, where)
    return IRRef(
        ir_digest=require_string(data["ir_digest"], f"{where}.ir_digest"),
        revision=require_int(data["revision"], f"{where}.revision", minimum=1),
        kind=require_string(data["kind"], f"{where}.kind"),
    )


def _decode_rulepack_ref(payload: Any, where: str) -> RulepackRef:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, RULEPACK_REF_KEYS, where)
    require_keys(data, RULEPACK_REF_KEYS, where)
    return RulepackRef(
        rule_id=require_string(data["rule_id"], f"{where}.rule_id"),
        version=require_string(data["version"], f"{where}.version"),
    )


def _decode_capability_requirement(payload: Any, where: str) -> CapabilityRequirement:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, CAPABILITY_REQUIREMENT_KEYS, where)
    require_keys(data, {"description"}, where)
    return CapabilityRequirement(
        description=require_string(data["description"], f"{where}.description"),
        preferred_capability_ids=tuple(
            require_string(item, f"{where}.preferred_capability_ids[{index}]")
            for index, item in enumerate(
                require_sequence(
                    data.get("preferred_capability_ids", []),
                    f"{where}.preferred_capability_ids",
                )
            )
        ),
    )


def _optional_mapping(payload: Any, where: str) -> Mapping[str, Any] | None:
    if payload is None:
        return None
    return require_mapping(payload, where)


def _decode_scientific_constraints(payload: Any, where: str) -> ScientificConstraints:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, SCIENTIFIC_CONSTRAINTS_KEYS, where)
    require_keys(data, {"electronic_state"}, where)
    state_payload = _optional_mapping(data["electronic_state"], f"{where}.electronic_state")
    conditions_payload = _optional_mapping(
        data.get("comparison_conditions"), f"{where}.comparison_conditions"
    )
    method = data.get("method")
    reason = data.get("unknown_state_reason")
    return ScientificConstraints(
        method=None if method is None else require_string(method, f"{where}.method"),
        electronic_state=(
            None
            if state_payload is None
            else ElectronicStateRef.from_dict(state_payload, f"{where}.electronic_state")
        ),
        comparison_conditions=(
            None
            if conditions_payload is None
            else ComparisonConditions.from_dict(
                conditions_payload, f"{where}.comparison_conditions"
            )
        ),
        unknown_state_reason=(
            None if reason is None else require_string(reason, f"{where}.unknown_state_reason")
        ),
    )


def _decode_step(payload: Any, where: str) -> PlanStep:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, PLAN_STEP_KEYS, where)
    require_keys(
        data,
        {
            "step_id",
            "intent",
            "capability_requirement",
            "scientific_constraints",
            "input_roles",
            "output_roles",
        },
        where,
    )
    diagnostic_only = data.get("diagnostic_only", False)
    if not isinstance(diagnostic_only, bool):
        raise SchemaViolationError(f"{where}.diagnostic_only must be a boolean")
    return PlanStep(
        step_id=require_string(data["step_id"], f"{where}.step_id"),
        intent=require_string(data["intent"], f"{where}.intent"),
        capability_requirement=_decode_capability_requirement(
            data["capability_requirement"], f"{where}.capability_requirement"
        ),
        scientific_constraints=_decode_scientific_constraints(
            data["scientific_constraints"], f"{where}.scientific_constraints"
        ),
        input_roles=tuple(
            require_string(item, f"{where}.input_roles[{index}]")
            for index, item in enumerate(
                require_sequence(data["input_roles"], f"{where}.input_roles")
            )
        ),
        output_roles=tuple(
            require_string(item, f"{where}.output_roles[{index}]")
            for index, item in enumerate(
                require_sequence(data["output_roles"], f"{where}.output_roles")
            )
        ),
        depends_on=tuple(
            require_string(item, f"{where}.depends_on[{index}]")
            for index, item in enumerate(
                require_sequence(data.get("depends_on", []), f"{where}.depends_on")
            )
        ),
        quality_gates=tuple(
            require_string(item, f"{where}.quality_gates[{index}]")
            for index, item in enumerate(
                require_sequence(data.get("quality_gates", []), f"{where}.quality_gates")
            )
        ),
        diagnostic_only=diagnostic_only,
    )


def _decode_stopping_rule(payload: Any, where: str) -> StoppingRule:
    data = require_mapping(payload, where)
    reject_unknown_keys(data, STOPPING_RULE_KEYS, where)
    require_keys(data, STOPPING_RULE_KEYS, where)
    return StoppingRule(
        rule_id=require_string(data["rule_id"], f"{where}.rule_id"),
        condition=require_string(data["condition"], f"{where}.condition"),
        action=cast(_StoppingAction, require_string(data["action"], f"{where}.action")),
    )


def research_plan_from_dict(payload: Mapping[str, Any]) -> ResearchPlan:
    """Build a research plan from canonical v1 JSON (closed shape).

    Raises:
        SchemaViolationError: The document carries an unknown field or an
            invalid shape.
        ResearchPlanError: The version is not 1, a step id is not contiguous or
            ``plan_id`` is not the fingerprint of the body.
        ForbiddenPlatformFieldError: A platform/model field is present.
    """
    data = require_mapping(payload, "research_plan")
    reject_forbidden_keys(data, "research_plan")
    version = read_schema_version(data, "research_plan")
    if version != RESEARCH_PLAN_SCHEMA_VERSION:
        raise ResearchPlanError(
            f"unsupported research plan schema_version {version!r}; only "
            f"{RESEARCH_PLAN_SCHEMA_VERSION} is readable (unknown majors are never coerced)"
        )
    reject_unknown_keys(data, RESEARCH_PLAN_KEYS, "research_plan")
    require_keys(data, RESEARCH_PLAN_KEYS, "research_plan")
    return ResearchPlan(
        plan_id=require_string(data["plan_id"], "research_plan.plan_id"),
        ir_ref=_decode_ir_ref(data["ir_ref"], "research_plan.ir_ref"),
        compiler_version=require_string(data["compiler_version"], "research_plan.compiler_version"),
        rulepack=_decode_rulepack_ref(data["rulepack"], "research_plan.rulepack"),
        steps=tuple(
            _decode_step(item, f"research_plan.steps[{index}]")
            for index, item in enumerate(require_sequence(data["steps"], "research_plan.steps"))
        ),
        required_evidence_types=tuple(
            require_string(item, f"research_plan.required_evidence_types[{index}]")
            for index, item in enumerate(
                require_sequence(
                    data["required_evidence_types"], "research_plan.required_evidence_types"
                )
            )
        ),
        stopping_rules=tuple(
            _decode_stopping_rule(item, f"research_plan.stopping_rules[{index}]")
            for index, item in enumerate(
                require_sequence(data["stopping_rules"], "research_plan.stopping_rules")
            )
        ),
        diagnostics=tuple(
            require_mapping(item, f"research_plan.diagnostics[{index}]")
            for index, item in enumerate(
                require_sequence(data.get("diagnostics", []), "research_plan.diagnostics")
            )
        ),
        schema_version=version,
    )


def research_plan_from_json(text: str) -> ResearchPlan:
    """Parse canonical JSON text into a research plan (closed shape)."""
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SchemaViolationError(f"research_plan: payload is not valid JSON: {exc}") from exc
    return research_plan_from_dict(require_mapping(payload, "research_plan"))
