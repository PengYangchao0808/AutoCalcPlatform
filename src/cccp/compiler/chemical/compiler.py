"""Chemical Compiler entry point: ``ResearchIR`` -> ``ResearchPlan`` (A-PR3).

The compiler turns a frozen research Chemical IR into the *capability
requirements + scientific constraints* a study implies.  It is a pure function:
no I/O, no timestamps, no provider selection, no execution.  The same IR with
the same rulepack always produces the same plan (byte-identical canonical JSON),
because every decision is derived from declared data.

What this module deliberately does **not** do:

* it never emits a software name/class, a native keyword, scheduler/queue/
  account/path field, a ``TaskKind`` or an execution script (architecture
  §10.2 boundary) — a plan states *what* capability and *which* constraints, the
  science compiler decides *who* provides it;
* it never lowers a plan to a ``Recipe`` (that is A-PR4, the single
  ``ResearchPlan -> WorkflowRecipe`` adapter) and never re-implements the recipe
  compiler;
* it never invents a value for an unknown: a refused compilation is a
  first-class outcome (:class:`~cccp.compiler.chemical.refusal.CompilationRefused`).

``compile_from_reaction`` is intentionally **not** provided: a
:class:`cccp.chemistry.ir.reaction.ReactionIR` carries endpoints, mapping and
open-system participants but no question, no competing hypotheses and no
evidence requirement, so there is nothing to compile it *into* without inventing
the research question.  A caller must first obtain a ``ResearchIR`` (the
import layer produces it), which is exactly the boundary the architecture puts
between the two IRs.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Final

from cccp.analysis.identity import identity_fingerprint
from cccp.chemistry.ir.codec import research_ir_to_dict
from cccp.chemistry.ir.research import ResearchIR
from cccp.chemistry.ir.unknown import Unknown
from cccp.compiler.chemical.diagnostics import (
    DIAGNOSTIC_ONLY_STEP,
    NO_STOPPING_RULES_DECLARED,
    UNKNOWN_ELECTRONIC_STATE_CARRIED,
    UNRESOLVED_INPUT_VALUE,
    diagnostic,
)
from cccp.compiler.chemical.plan import (
    COMPILER_VERSION,
    CapabilityRequirement,
    IRRef,
    PlanStep,
    ResearchPlan,
    RulepackRef,
    ScientificConstraints,
    compose_body,
    plan_fingerprint,
)
from cccp.compiler.chemical.refusal import CompilationRefused
from cccp.compiler.chemical.rulepack import Rule, Rulepack, RulepackError
from cccp.compiler.chemical.rules import CORE_RULEPACK

logger = logging.getLogger(__name__)

__all__ = [
    "compile_research_plan",
    "ir_digest",
]

#: IR kind recorded in every plan reference (only research IRs are compilable).
_IR_KIND: Final = "research_ir"


def ir_digest(ir: ResearchIR) -> str:
    """Return the identity fingerprint of the canonical *ir* payload.

    Uses the single existing implementation
    (:func:`cccp.analysis.identity.identity_fingerprint`) over the canonical IR
    encoding, so no second hash is introduced.
    """
    return identity_fingerprint(research_ir_to_dict(ir))


def _study_state(ir: ResearchIR) -> tuple[object | None, str | None]:
    """Return ``(concrete_state_or_None, unknown_reason_or_None)`` for *ir*."""
    state = ir.electronic_state
    if isinstance(state, Unknown):
        return None, state.reason
    return state, None


def _resolve_rules(ir: ResearchIR, rulepack: Rulepack) -> dict[str, Rule]:
    """Resolve one rule per required evidence type, refusing gaps."""
    question_type = ir.question.question_type
    if not rulepack.supports(question_type):
        raise CompilationRefused(
            "unsupported_question_type",
            "the rulepack declares no rule set for this question type",
            where="question.question_type",
            context={
                "question_type": question_type,
                "supported_question_types": ",".join(rulepack.question_types),
            },
        )
    declared = list(ir.required_evidence_types)
    if not declared:
        raise CompilationRefused(
            "missing_required_evidence",
            "the study declares no required evidence type, so there is nothing to plan",
            where="required_evidence_types",
            context={"question_id": ir.question.question_id},
        )
    unanswered = [
        evidence_type
        for evidence_type in ir.question.required_evidence_types
        if evidence_type not in declared
    ]
    if unanswered:
        raise CompilationRefused(
            "missing_required_evidence",
            "the study requires less evidence than its own question demands",
            where="required_evidence_types",
            context={"question_requires": ",".join(unanswered)},
        )
    resolved: dict[str, Rule] = {}
    for evidence_type in declared:
        rule = rulepack.resolve(question_type, evidence_type)
        if rule is None:
            raise CompilationRefused(
                "no_rule_for_evidence",
                "the rulepack declares no rule for this required evidence type",
                where=f"required_evidence_types[{evidence_type}]",
                context={
                    "evidence_type": evidence_type,
                    "rule_id": rulepack.rule_id,
                    "rulepack_version": rulepack.version,
                },
            )
        resolved[evidence_type] = rule
    return resolved


def _check_prerequisites(ir: ResearchIR, rules: dict[str, Rule]) -> None:
    """Refuse when a rule needs a prerequisite the study does not require."""
    declared = set(ir.required_evidence_types)
    for evidence_type in ir.required_evidence_types:
        rule = rules[evidence_type]
        for prerequisite in rule.requires_evidence:
            if prerequisite not in declared:
                raise CompilationRefused(
                    "missing_required_evidence",
                    "a required evidence type needs a prerequisite evidence type the "
                    "study does not require",
                    where=f"rules[{evidence_type}].requires_evidence",
                    context={
                        "evidence_type": evidence_type,
                        "missing_prerequisite": prerequisite,
                    },
                )


def _check_state(ir: ResearchIR, rules: dict[str, Rule], reason: str | None) -> None:
    """Refuse when a state-dependent rule meets an explicitly unknown state."""
    if reason is None:
        return
    for evidence_type in ir.required_evidence_types:
        rule = rules[evidence_type]
        if any(template.requires_electronic_state for template in rule.templates):
            raise CompilationRefused(
                "unknown_electronic_state",
                "a required step is only meaningful for a declared electronic state, and the "
                "study leaves the state explicitly unknown; the compiler never invents one",
                where="electronic_state",
                context={
                    "evidence_type": evidence_type,
                    "unknown_reason": reason,
                },
            )


def _check_competition(ir: ResearchIR) -> None:
    """Refuse when the question references an undeclared competing hypothesis."""
    declared = {hypothesis.hypothesis_id for hypothesis in ir.competing_hypotheses}
    unresolved = [
        reference for reference in ir.question.hypothesis_refs if reference not in declared
    ]
    if unresolved:
        raise CompilationRefused(
            "competition_unresolved",
            "the question references hypotheses the study does not declare, so the "
            "competition cannot be carried into the plan",
            where="competing_hypotheses",
            context={"undeclared_hypotheses": ",".join(unresolved)},
        )


def _build_steps(
    ir: ResearchIR,
    rulepack: Rulepack,
    rules: dict[str, Rule],
    constraints: ScientificConstraints,
) -> tuple[PlanStep, ...]:
    """Emit the dependency-ordered steps for *ir*."""
    question_type = ir.question.question_type
    ordered = rulepack.ordered_evidence_types(question_type, ir.required_evidence_types)
    last_step_of: dict[str, str] = {}
    steps: list[PlanStep] = []
    for evidence_type in ordered:
        rule = rules[evidence_type]
        previous: str | None = None
        for template in rule.templates:
            depends_on: list[str] = []
            if previous is not None:
                depends_on.append(previous)
            for prerequisite in template.requires_evidence:
                emitted = last_step_of.get(prerequisite)
                if emitted is None or emitted in depends_on:
                    continue
                depends_on.append(emitted)
            step_id = f"sp_{len(steps) + 1}"
            steps.append(
                PlanStep(
                    step_id=step_id,
                    intent=template.intent,
                    capability_requirement=CapabilityRequirement(
                        description=template.capability_description,
                        preferred_capability_ids=template.preferred_capability_ids,
                    ),
                    scientific_constraints=constraints,
                    input_roles=template.input_roles,
                    output_roles=template.output_roles,
                    depends_on=tuple(depends_on),
                    quality_gates=template.quality_gates,
                    diagnostic_only=constraints.electronic_state is None,
                )
            )
            previous = step_id
        last_step_of[evidence_type] = previous  # type: ignore[assignment]
    return tuple(steps)


def _build_diagnostics(
    ir: ResearchIR,
    unknown_reason: str | None,
    steps: Sequence[PlanStep],
) -> tuple[dict[str, object], ...]:
    """Collect the deterministic diagnostics of one compilation."""
    records: list[dict[str, object]] = []
    if unknown_reason is not None:
        records.append(
            diagnostic(
                UNKNOWN_ELECTRONIC_STATE_CARRIED,
                severity="warning",
                where="electronic_state",
                message=(
                    f"the study leaves the electronic state explicitly unknown "
                    f"({unknown_reason}); the plan carries the hole instead of a guess"
                ),
                action=(
                    "declare the electronic state before any energetic comparison is "
                    "claimed; the affected steps are diagnostic-only"
                ),
            )
        )
    for entry in ir.unresolved:
        records.append(
            diagnostic(
                UNRESOLVED_INPUT_VALUE,
                severity="warning",
                where=entry.where,
                message=f"the input declares this value explicitly unknown ({entry.reason})",
                action="supply the missing value at import time or accept an incomplete study",
            )
        )
    if not ir.stopping_rules:
        records.append(
            diagnostic(
                NO_STOPPING_RULES_DECLARED,
                severity="warning",
                where="stopping_rules",
                message="the study declares no stopping rule; collection has no declared end",
                action="declare at least one stop/escalate rule before collection starts",
            )
        )
    diagnostic_only = [step.step_id for step in steps if step.diagnostic_only]
    if diagnostic_only:
        records.append(
            diagnostic(
                DIAGNOSTIC_ONLY_STEP,
                severity="warning",
                where="steps",
                message=(
                    "these steps can only inform diagnostics, never a claim: "
                    + ", ".join(diagnostic_only)
                ),
                action="declare the missing scientific constraint and recompile",
            )
        )
    return tuple(records)


def compile_research_plan(
    ir: ResearchIR,
    *,
    rulepack: Rulepack = CORE_RULEPACK,
    compiler_version: str = COMPILER_VERSION,
) -> ResearchPlan:
    """Compile a research Chemical IR into a deterministic :class:`ResearchPlan`.

    Args:
        ir: The frozen research Chemical IR to compile.
        rulepack: The declarative rulepack to compile with (default: the shipped
            :data:`~cccp.compiler.chemical.rules.CORE_RULEPACK`).
        compiler_version: Version string recorded in the plan body.

    Returns:
        The compiled plan, whose ``plan_id`` is the fingerprint of its own body.

    Raises:
        CompilationRefused: The IR cannot be compiled honestly; the refusal
            carries one code from
            :data:`~cccp.compiler.chemical.refusal.REFUSAL_CODES`.
        TypeError: ``ir`` is not a :class:`ResearchIR` or ``rulepack`` is not a
            :class:`Rulepack`.
        RulepackError: The rulepack is internally inconsistent (a programmer
            error, not a study refusal).
    """
    if not isinstance(ir, ResearchIR):
        raise TypeError(
            "compile_research_plan expects a cccp.chemistry.ir.research.ResearchIR "
            f"(got {type(ir).__name__}); a reaction IR carries no research question"
        )
    if not isinstance(rulepack, Rulepack):
        raise TypeError("compile_research_plan expects a Rulepack")
    if not isinstance(compiler_version, str) or not compiler_version:
        raise TypeError("compiler_version must be a non-empty string")

    rules = _resolve_rules(ir, rulepack)
    _check_competition(ir)
    _check_prerequisites(ir, rules)
    state, unknown_reason = _study_state(ir)
    _check_state(ir, rules, unknown_reason)

    constraints = ScientificConstraints(
        method=ir.comparison_conditions.method,
        electronic_state=None if state is None else state,  # type: ignore[arg-type]
        comparison_conditions=ir.comparison_conditions,
        unknown_state_reason=unknown_reason,
    )
    steps = _build_steps(ir, rulepack, rules, constraints)
    if not steps:
        raise RulepackError(
            f"rulepack {rulepack.rule_id!r} resolved every rule to zero step templates"
        )
    diagnostics = _build_diagnostics(ir, unknown_reason, steps)

    ir_ref = IRRef(ir_digest=ir_digest(ir), revision=ir.revision, kind=_IR_KIND)
    rulepack_ref = RulepackRef(rule_id=rulepack.rule_id, version=rulepack.version)
    body = compose_body(
        ir_ref=ir_ref,
        compiler_version=compiler_version,
        rulepack=rulepack_ref,
        steps=steps,
        required_evidence_types=ir.required_evidence_types,
        stopping_rules=ir.stopping_rules,
        diagnostics=diagnostics,
    )
    plan = ResearchPlan(
        plan_id=plan_fingerprint(body),
        ir_ref=ir_ref,
        compiler_version=compiler_version,
        rulepack=rulepack_ref,
        steps=steps,
        required_evidence_types=tuple(ir.required_evidence_types),
        stopping_rules=tuple(ir.stopping_rules),
        diagnostics=diagnostics,
    )
    logger.debug(
        "compiled research plan %s from IR revision %s with rulepack %s/%s (%d steps)",
        plan.plan_id,
        ir.revision,
        rulepack.rule_id,
        rulepack.version,
        len(plan.steps),
    )
    return plan
