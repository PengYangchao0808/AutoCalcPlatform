"""Frozen ``ResearchPlan`` contract of the ACP3 Chemical Compiler (A-PR3).

``ResearchPlan`` is the *middle* artifact of the two-level compilation
(architecture §10.3): the Chemical IR says what research object is studied, the
ResearchPlan says which capability requirements and scientific constraints the
study implies, and the WorkflowRecipe adaptation (A-PR4, not here) is the only
place a plan is lowered onto a bounded, executable recipe DAG.

Two boundaries are deliberate and enforced by the guards in this module:

* **A plan is not an execution description.**  There is no field for a software
  name/class, a native keyword, a scheduler/queue/account/path, a ``TaskKind``
  or an execution script.  A plan expresses capability requirements and
  scientific constraints; provider selection belongs to the science compiler.
* **A plan is deterministic.**  ``plan_id`` is the existing identity
  fingerprint (``v2:`` + sha256 of the canonical body) over the canonical plan
  body *excluding* ``plan_id`` itself, computed with
  :func:`cccp.analysis.identity.identity_fingerprint`.  Two compiles of the same
  IR with the same rulepack produce the same body and therefore the same id; no
  timestamp, machine path or dictionary order enters it.

The explicit-unknown convention of the Chemical IR is preserved: a study whose
electronic state is unknown yields ``electronic_state = None`` *together with*
``unknown_state_reason`` — never a substituted charge/multiplicity and never a
``0``/``1`` stand-in.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final

from cccp.analysis.identity import identity_fingerprint
from cccp.analysis.research._common import (
    SchemaViolationError,
    require_int,
    require_string,
)
from cccp.analysis.research.question import (
    EVIDENCE_TYPES,
    ComparisonConditions,
    ElectronicStateRef,
)
from cccp.chemistry.ir.research import StoppingRule
from cccp.chemistry.ir.unknown import UNKNOWN_REASONS
from cccp.compiler.chemical.diagnostics import (
    DIAGNOSTIC_CODES,
    DIAGNOSTIC_KEYS,
    DIAGNOSTIC_SEVERITIES,
)

logger = logging.getLogger(__name__)

__all__ = [
    "CAPABILITY_REQUIREMENT_KEYS",
    "COMPILER_VERSION",
    "IR_REF_KEYS",
    "IR_REF_KINDS",
    "PLAN_STEP_KEYS",
    "RESEARCH_PLAN_KEYS",
    "RESEARCH_PLAN_SCHEMA_VERSION",
    "RULEPACK_REF_KEYS",
    "SCIENTIFIC_CONSTRAINTS_KEYS",
    "STEP_ID_PATTERN",
    "STOPPING_RULE_KEYS",
    "CapabilityRequirement",
    "IRRef",
    "PlanStep",
    "ResearchPlan",
    "ResearchPlanError",
    "RulepackRef",
    "ScientificConstraints",
    "compose_body",
    "plan_body",
    "plan_fingerprint",
    "stopping_rule_to_dict",
]

#: Plan contract major version; only ``1`` is readable.
RESEARCH_PLAN_SCHEMA_VERSION: Final = 1

#: Version of the compiler *implementation* recorded in every plan.  A change
#: here is a recompilation event, not a silent edit.
COMPILER_VERSION: Final = "cccp.compiler.chemical.v1"

#: Closed shape of the plan document.
RESEARCH_PLAN_KEYS: Final[frozenset[str]] = frozenset(
    {
        "schema_version",
        "plan_id",
        "ir_ref",
        "compiler_version",
        "rulepack",
        "steps",
        "required_evidence_types",
        "stopping_rules",
        "diagnostics",
    }
)

#: Closed shape of ``ir_ref``.
IR_REF_KEYS: Final[frozenset[str]] = frozenset({"kind", "ir_digest", "revision"})

#: IR kinds an ``ir_ref`` may point at (extended only with a new IR contract).
IR_REF_KINDS: Final[tuple[str, ...]] = ("research_ir",)

#: Closed shape of ``rulepack``.
RULEPACK_REF_KEYS: Final[frozenset[str]] = frozenset({"rule_id", "version"})

#: Closed shape of one plan step.
PLAN_STEP_KEYS: Final[frozenset[str]] = frozenset(
    {
        "step_id",
        "intent",
        "capability_requirement",
        "scientific_constraints",
        "input_roles",
        "output_roles",
        "depends_on",
        "quality_gates",
        "diagnostic_only",
    }
)

#: Closed shape of ``capability_requirement``.
CAPABILITY_REQUIREMENT_KEYS: Final[frozenset[str]] = frozenset(
    {"description", "preferred_capability_ids"}
)

#: Closed shape of ``scientific_constraints``.
SCIENTIFIC_CONSTRAINTS_KEYS: Final[frozenset[str]] = frozenset(
    {"comparison_conditions", "electronic_state", "method", "unknown_state_reason"}
)

#: Closed shape of one stopping rule.
STOPPING_RULE_KEYS: Final[frozenset[str]] = frozenset({"action", "condition", "rule_id"})

#: Plan-local step ids: ``sp_1``, ``sp_2``, ... (contiguous, no gaps).
STEP_ID_PATTERN: Final = re.compile(r"^sp_[1-9][0-9]*$")


class ResearchPlanError(SchemaViolationError):
    """A research plan is internally inconsistent or carries a forbidden field."""


def _require_unique_strings(values: Sequence[str], where: str) -> tuple[str, ...]:
    """Return *values* as a tuple of unique non-empty strings."""
    if isinstance(values, (str, bytes, bytearray)):
        raise ResearchPlanError(f"{where}: expected a sequence of strings, got a string")
    seen: set[str] = set()
    out: list[str] = []
    for value in values:
        text = require_string(value, where)
        if text in seen:
            raise ResearchPlanError(f"{where}: duplicate {text!r}")
        seen.add(text)
        out.append(text)
    return tuple(out)


def _require_step_id(value: str, where: str) -> str:
    """Return a plan-local step id, rejecting anything but ``sp_<n>``."""
    text = require_string(value, where)
    if not STEP_ID_PATTERN.fullmatch(text):
        raise ResearchPlanError(
            f"{where}: {text!r} is not a plan-local step id (expected sp_<n>, n >= 1)"
        )
    return text


@dataclass(frozen=True, slots=True)
class IRRef:
    """Reference to the Chemical IR revision a plan was compiled from.

    Attributes:
        ir_digest: Fingerprint of the canonical IR payload
            (``v2:`` + sha256[:32]); the existing identity implementation.
        revision: The IR revision that was compiled.
        kind: The IR contract kind; only ``research_ir`` is compilable today.
    """

    ir_digest: str
    revision: int
    kind: str

    def __post_init__(self) -> None:
        digest = require_string(self.ir_digest, "ir_ref.ir_digest")
        if not digest.startswith("v2:"):
            raise ResearchPlanError("ir_ref.ir_digest must be a v2: identity fingerprint")
        object.__setattr__(
            self, "revision", require_int(self.revision, "ir_ref.revision", minimum=1)
        )
        kind = require_string(self.kind, "ir_ref.kind")
        if kind not in IR_REF_KINDS:
            raise ResearchPlanError(
                f"ir_ref.kind must be one of {list(IR_REF_KINDS)}, got {kind!r}"
            )

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping."""
        return {"kind": self.kind, "ir_digest": self.ir_digest, "revision": self.revision}


@dataclass(frozen=True, slots=True)
class RulepackRef:
    """Reference to the rulepack (id + content version) used by a plan."""

    rule_id: str
    version: str

    def __post_init__(self) -> None:
        require_string(self.rule_id, "rulepack.rule_id")
        require_string(self.version, "rulepack.version")

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping."""
        return {"rule_id": self.rule_id, "version": self.version}


@dataclass(frozen=True, slots=True)
class CapabilityRequirement:
    """What a step needs, expressed as a capability class — never a provider.

    Attributes:
        description: Scientific description of the required capability.
        preferred_capability_ids: Advisory hints into the science capability
            catalog, taken verbatim from the rulepack.  An empty tuple means the
            current catalog declares no capability for this requirement; the
            provider is resolved later through the capability catalog port.
    """

    description: str
    preferred_capability_ids: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        require_string(self.description, "capability_requirement.description")
        object.__setattr__(
            self,
            "preferred_capability_ids",
            _require_unique_strings(
                self.preferred_capability_ids,
                "capability_requirement.preferred_capability_ids",
            ),
        )

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping."""
        return {
            "description": self.description,
            "preferred_capability_ids": list(self.preferred_capability_ids),
        }


@dataclass(frozen=True, slots=True)
class ScientificConstraints:
    """The scientific envelope a step must respect.

    Attributes:
        method: The declared method string of the study's comparison envelope, or
            ``None`` when the study declares none (never a guessed default).
        electronic_state: The study's concrete electronic-state reference, or
            ``None`` when the study leaves it explicitly unknown.
        comparison_conditions: The frozen ACP2 comparability envelope reused from
            the research IR (one definition, never re-declared).
        unknown_state_reason: The closed-set reason the electronic state is
            unknown; mandatory exactly when ``electronic_state`` is ``None``.
    """

    method: str | None
    electronic_state: ElectronicStateRef | None
    comparison_conditions: ComparisonConditions | None
    unknown_state_reason: str | None = None

    def __post_init__(self) -> None:
        if self.method is not None:
            require_string(self.method, "scientific_constraints.method")
        if self.electronic_state is not None and not isinstance(
            self.electronic_state, ElectronicStateRef
        ):
            raise ResearchPlanError(
                "scientific_constraints.electronic_state must be an ACP2 ElectronicStateRef "
                "or None (an unknown state is never coerced)"
            )
        if self.comparison_conditions is not None and not isinstance(
            self.comparison_conditions, ComparisonConditions
        ):
            raise ResearchPlanError(
                "scientific_constraints.comparison_conditions must be an ACP2 "
                "ComparisonConditions or None"
            )
        if self.unknown_state_reason is not None:
            reason = require_string(
                self.unknown_state_reason, "scientific_constraints.unknown_state_reason"
            )
            if reason not in UNKNOWN_REASONS:
                raise ResearchPlanError(
                    "scientific_constraints.unknown_state_reason must be one of "
                    f"{list(UNKNOWN_REASONS)}, got {reason!r}"
                )
        if self.electronic_state is None and self.unknown_state_reason is None:
            raise ResearchPlanError(
                "scientific_constraints: an absent electronic_state must state its "
                "unknown_state_reason (an unknown is never left implicit)"
            )
        if self.electronic_state is not None and self.unknown_state_reason is not None:
            raise ResearchPlanError(
                "scientific_constraints: unknown_state_reason must be None when a concrete "
                "electronic_state is declared"
            )

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping (unknowns stay explicit)."""
        return {
            "comparison_conditions": (
                None if self.comparison_conditions is None else self.comparison_conditions.to_dict()
            ),
            "electronic_state": (
                None if self.electronic_state is None else self.electronic_state.to_dict()
            ),
            "method": self.method,
            "unknown_state_reason": self.unknown_state_reason,
        }


@dataclass(frozen=True, slots=True)
class PlanStep:
    """One required research step, expressed as capability + constraints.

    Attributes:
        step_id: Plan-local, stable, contiguous id (``sp_1``, ``sp_2``, ...).
        intent: What the step must achieve, in scientific language.
        capability_requirement: The capability class the step needs.
        scientific_constraints: The envelope the step must respect.
        input_roles: Scientific input roles consumed by the step.
        output_roles: Scientific output roles produced by the step.
        depends_on: Ids of earlier steps (never a forward or cyclic reference).
        quality_gates: Named scientific gates required before a claim is allowed.
        diagnostic_only: Whether the step may only inform diagnostics (for
            example geometry evidence collected while the electronic state is
            still unknown).
    """

    step_id: str
    intent: str
    capability_requirement: CapabilityRequirement
    scientific_constraints: ScientificConstraints
    input_roles: tuple[str, ...]
    output_roles: tuple[str, ...]
    depends_on: tuple[str, ...] = ()
    quality_gates: tuple[str, ...] = ()
    diagnostic_only: bool = False

    def __post_init__(self) -> None:
        object.__setattr__(self, "step_id", _require_step_id(self.step_id, "step.step_id"))
        require_string(self.intent, "step.intent")
        if not isinstance(self.capability_requirement, CapabilityRequirement):
            raise ResearchPlanError("step.capability_requirement must be a CapabilityRequirement")
        if not isinstance(self.scientific_constraints, ScientificConstraints):
            raise ResearchPlanError("step.scientific_constraints must be a ScientificConstraints")
        for field_name, values in (
            ("input_roles", self.input_roles),
            ("output_roles", self.output_roles),
            ("quality_gates", self.quality_gates),
        ):
            object.__setattr__(
                self, field_name, _require_unique_strings(values, f"step.{field_name}")
            )
        depends_on = self.depends_on
        if isinstance(depends_on, (str, bytes, bytearray)):
            raise ResearchPlanError("step.depends_on: expected a sequence of step ids")
        resolved = tuple(_require_step_id(entry, "step.depends_on") for entry in depends_on)
        if len(set(resolved)) != len(resolved):
            raise ResearchPlanError("step.depends_on: duplicate step id")
        if self.step_id in resolved:
            raise ResearchPlanError(f"step[{self.step_id}].depends_on must not reference itself")
        object.__setattr__(self, "depends_on", resolved)
        if not isinstance(self.diagnostic_only, bool):
            raise ResearchPlanError("step.diagnostic_only must be a bool")

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping."""
        return {
            "capability_requirement": self.capability_requirement.to_dict(),
            "depends_on": list(self.depends_on),
            "diagnostic_only": self.diagnostic_only,
            "input_roles": list(self.input_roles),
            "intent": self.intent,
            "output_roles": list(self.output_roles),
            "quality_gates": list(self.quality_gates),
            "scientific_constraints": self.scientific_constraints.to_dict(),
            "step_id": self.step_id,
        }


def stopping_rule_to_dict(rule: StoppingRule) -> dict[str, Any]:
    """Return the schema-shaped mapping of one stopping rule."""
    return {"action": rule.action, "condition": rule.condition, "rule_id": rule.rule_id}


def compose_body(
    *,
    ir_ref: IRRef,
    compiler_version: str,
    rulepack: RulepackRef,
    steps: Sequence[PlanStep],
    required_evidence_types: Sequence[str],
    stopping_rules: Sequence[StoppingRule],
    diagnostics: Sequence[Mapping[str, Any]],
    schema_version: int = RESEARCH_PLAN_SCHEMA_VERSION,
) -> dict[str, Any]:
    """Encode a plan body — the document the identity fingerprint is taken over.

    The single encoder shared by :func:`plan_body` and the compiler, so the
    fingerprint can never be computed over one shape and verified against
    another.
    """
    return {
        "compiler_version": compiler_version,
        "diagnostics": [dict(record) for record in diagnostics],
        "ir_ref": ir_ref.to_dict(),
        "required_evidence_types": list(required_evidence_types),
        "rulepack": rulepack.to_dict(),
        "schema_version": schema_version,
        "steps": [step.to_dict() for step in steps],
        "stopping_rules": [stopping_rule_to_dict(rule) for rule in stopping_rules],
    }


def _validate_steps(steps: Sequence[PlanStep]) -> tuple[PlanStep, ...]:
    """Validate plan-local ids and dependency ordering, returning the tuple."""
    if isinstance(steps, (str, bytes, bytearray)):
        raise ResearchPlanError("plan.steps: expected a sequence of PlanStep values")
    resolved = tuple(steps)
    if not resolved:
        raise ResearchPlanError("plan.steps must declare at least one step")
    declared: list[str] = []
    for index, step in enumerate(resolved, start=1):
        if not isinstance(step, PlanStep):
            raise ResearchPlanError("plan.steps entries must be PlanStep instances")
        expected = f"sp_{index}"
        if step.step_id != expected:
            raise ResearchPlanError(
                f"plan.steps[{index - 1}].step_id must be {expected!r} "
                f"(plan-local ids are contiguous), got {step.step_id!r}"
            )
        for dependency in step.depends_on:
            if dependency not in declared:
                raise ResearchPlanError(
                    f"step[{step.step_id}].depends_on references {dependency!r}, which is not "
                    "an earlier declared step"
                )
        declared.append(step.step_id)
    return resolved


def _validate_diagnostics(
    diagnostics: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], ...]:
    """Validate the closed shape of every diagnostic record."""
    if isinstance(diagnostics, (str, bytes, bytearray)):
        raise ResearchPlanError("plan.diagnostics: expected a sequence of objects")
    out: list[dict[str, Any]] = []
    for index, record in enumerate(diagnostics):
        if not isinstance(record, Mapping):
            raise ResearchPlanError(f"plan.diagnostics[{index}] must be a JSON object")
        row = {str(key): value for key, value in record.items()}
        unknown = sorted(set(row) - DIAGNOSTIC_KEYS)
        if unknown:
            raise ResearchPlanError(f"plan.diagnostics[{index}]: unknown field(s) {unknown}")
        if row.get("code") not in DIAGNOSTIC_CODES:
            raise ResearchPlanError(
                f"plan.diagnostics[{index}].code must be one of {list(DIAGNOSTIC_CODES)}"
            )
        if row.get("severity") not in DIAGNOSTIC_SEVERITIES:
            raise ResearchPlanError(
                f"plan.diagnostics[{index}].severity must be one of {list(DIAGNOSTIC_SEVERITIES)}"
            )
        for field_name in ("where", "message", "action"):
            require_string(row.get(field_name), f"plan.diagnostics[{index}].{field_name}")
        out.append({key: row[key] for key in sorted(row)})
    return tuple(out)


@dataclass(frozen=True, slots=True)
class ResearchPlan:
    """Frozen ACP3 research plan (``research-plan.schema.json`` version 1).

    Attributes:
        plan_id: ``v2:`` fingerprint of :func:`plan_body` (the plan without its
            own id).  Recomputing it from the body must reproduce this value.
        ir_ref: Reference to the compiled Chemical IR revision.
        compiler_version: Version of the compiler implementation.
        rulepack: Rulepack id + content version used for this compilation.
        steps: The required steps, in plan order, ids ``sp_1``..``sp_N``.
        required_evidence_types: The study's required evidence types (declared
            order preserved; the step order is dependency-ordered).
        stopping_rules: The study's pre-declared stop/escalate rules.
        diagnostics: Findings about the input (closed-shape records).
        schema_version: Contract major version; only ``1`` is readable.
    """

    plan_id: str
    ir_ref: IRRef
    compiler_version: str
    rulepack: RulepackRef
    steps: tuple[PlanStep, ...]
    required_evidence_types: tuple[str, ...]
    stopping_rules: tuple[StoppingRule, ...]
    diagnostics: tuple[dict[str, Any], ...] = ()
    schema_version: int = RESEARCH_PLAN_SCHEMA_VERSION

    def __post_init__(self) -> None:
        if (
            isinstance(self.schema_version, bool)
            or not isinstance(self.schema_version, int)
            or self.schema_version != RESEARCH_PLAN_SCHEMA_VERSION
        ):
            raise ResearchPlanError(
                f"unsupported research plan schema_version {self.schema_version!r}; only "
                f"{RESEARCH_PLAN_SCHEMA_VERSION} is readable as a canonical plan"
            )
        if not isinstance(self.ir_ref, IRRef):
            raise ResearchPlanError("plan.ir_ref must be an IRRef")
        if not isinstance(self.rulepack, RulepackRef):
            raise ResearchPlanError("plan.rulepack must be a RulepackRef")
        require_string(self.compiler_version, "plan.compiler_version")
        require_string(self.plan_id, "plan.plan_id")
        object.__setattr__(self, "steps", _validate_steps(self.steps))

        evidence = _require_unique_strings(
            self.required_evidence_types, "plan.required_evidence_types"
        )
        if not evidence:
            raise ResearchPlanError("plan.required_evidence_types must not be empty")
        unsupported = sorted(set(evidence) - set(EVIDENCE_TYPES))
        if unsupported:
            raise ResearchPlanError(
                f"plan.required_evidence_types has unsupported entries {unsupported}"
            )
        object.__setattr__(self, "required_evidence_types", evidence)

        rules = tuple(self.stopping_rules)
        seen_rules: set[str] = set()
        for rule in rules:
            if not isinstance(rule, StoppingRule):
                raise ResearchPlanError("plan.stopping_rules entries must be StoppingRule values")
            if rule.rule_id in seen_rules:
                raise ResearchPlanError(f"plan.stopping_rules: duplicate {rule.rule_id!r}")
            seen_rules.add(rule.rule_id)
        object.__setattr__(self, "stopping_rules", rules)
        object.__setattr__(self, "diagnostics", _validate_diagnostics(self.diagnostics))

        expected = plan_fingerprint(plan_body(self))
        if self.plan_id != expected:
            raise ResearchPlanError(
                "plan.plan_id must be the fingerprint of the plan body: "
                f"expected {expected!r}, got {self.plan_id!r}"
            )

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping including ``plan_id``."""
        payload = plan_body(self)
        payload["plan_id"] = self.plan_id
        return payload


def plan_body(plan: ResearchPlan) -> dict[str, Any]:
    """Return the canonical plan body — everything except ``plan_id``.

    This is exactly what the identity fingerprint is computed over, so a plan id
    can never depend on itself.
    """
    return compose_body(
        ir_ref=plan.ir_ref,
        compiler_version=plan.compiler_version,
        rulepack=plan.rulepack,
        steps=plan.steps,
        required_evidence_types=plan.required_evidence_types,
        stopping_rules=plan.stopping_rules,
        diagnostics=plan.diagnostics,
        schema_version=plan.schema_version,
    )


def plan_fingerprint(body: Mapping[str, Any]) -> str:
    """Return the plan identity fingerprint of *body* (``v2:`` + sha256[:32])."""
    return identity_fingerprint(body)
