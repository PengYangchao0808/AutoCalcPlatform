"""Declarative, versioned rulepack for the ACP3 Chemical Compiler (A-PR3).

A rulepack answers one question: *for this study, which ordered list of
capability requirements does one required evidence type imply?*  It is pure
declarative data — no software names, no native keywords, no scheduler fields,
no execution script.  Three boundaries are deliberate:

* **Advisory capability hints only.** ``preferred_capability_ids`` names
  capability *classes* of the science capability catalog; an empty tuple means
  "today's catalog declares no capability for this requirement".  Resolution
  against a concrete provider happens later, through the capability catalog
  port (A→B handoff), never here — the compiler must not bind a Python task
  class or invent a capability id.
* **Question-specific before generic.** ``Rule.question_type is None`` is the
  generic fallback that applies to any question type the rulepack supports; an
  exact ``(question_type, evidence_type)`` rule wins over it.
* **No silent drop.** A required evidence type without any rule is a refusal
  (``no_rule_for_evidence``), never a skipped step.

Ordering of the emitted steps is deterministic: evidence types are compiled in
a stable topological order induced by ``StepTemplate.requires_evidence`` (ties
keep the study's declared order), so a dependent rule always lands after the
rule it needs.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Final

from cccp.analysis.research._common import require_string
from cccp.analysis.research.question import EVIDENCE_TYPES, QUESTION_TYPES

logger = logging.getLogger(__name__)

__all__ = [
    "CAPABILITY_ID_PATTERN",
    "Rule",
    "Rulepack",
    "RulepackError",
    "StepTemplate",
]

#: Syntax of a capability-catalog identifier (``family.operation``).  This is a
#: *grammar*, not a capability definition: the ids actually used live in the
#: rulepack data and are cross-checked against the catalog by the test suite.
CAPABILITY_ID_PATTERN: Final = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$")


class RulepackError(ValueError):
    """A rulepack is internally inconsistent (a programmer error, not a refusal)."""


@dataclass(frozen=True, slots=True)
class StepTemplate:
    """One plan-step template inside a rule.

    Attributes:
        intent: What the step must achieve, in scientific language.
        capability_description: Description of the required capability class.
        preferred_capability_ids: Advisory capability-catalog hints; empty means
            no catalog capability is declared for this requirement today.
        input_roles: Scientific input roles the step consumes.
        output_roles: Scientific output roles the step produces.
        quality_gates: Named scientific quality gates that must hold before the
            output may support a claim.
        requires_evidence: Evidence types that must already be compiled; a
            missing prerequisite is a ``missing_required_evidence`` refusal.
        requires_electronic_state: Whether the step is only meaningful for a
            declared electronic state.
    """

    intent: str
    capability_description: str
    preferred_capability_ids: tuple[str, ...] = ()
    input_roles: tuple[str, ...] = ()
    output_roles: tuple[str, ...] = ()
    quality_gates: tuple[str, ...] = ()
    requires_evidence: tuple[str, ...] = ()
    requires_electronic_state: bool = False

    def __post_init__(self) -> None:
        require_string(self.intent, "step_template.intent")
        require_string(self.capability_description, "step_template.capability_description")
        for capability_id in self.preferred_capability_ids:
            text = require_string(capability_id, "step_template.preferred_capability_ids")
            if not CAPABILITY_ID_PATTERN.fullmatch(text):
                raise RulepackError(
                    "step_template.preferred_capability_ids: "
                    f"{text!r} is not a capability-catalog identifier (family.operation)"
                )
        for field_name, values in (
            ("input_roles", self.input_roles),
            ("output_roles", self.output_roles),
            ("quality_gates", self.quality_gates),
        ):
            seen: set[str] = set()
            for value in values:
                text = require_string(value, f"step_template.{field_name}")
                if text in seen:
                    raise RulepackError(f"step_template.{field_name}: duplicate {text!r}")
                seen.add(text)
        seen_evidence: set[str] = set()
        for evidence_type in self.requires_evidence:
            text = require_string(evidence_type, "step_template.requires_evidence")
            if text not in EVIDENCE_TYPES:
                raise RulepackError(
                    f"step_template.requires_evidence: {text!r} is not in {sorted(EVIDENCE_TYPES)}"
                )
            if text in seen_evidence:
                raise RulepackError(f"step_template.requires_evidence: duplicate {text!r}")
            seen_evidence.add(text)
        if not isinstance(self.requires_electronic_state, bool):
            raise RulepackError("step_template.requires_electronic_state must be a bool")


@dataclass(frozen=True, slots=True)
class Rule:
    """One rule: an evidence type maps to an ordered list of step templates.

    Attributes:
        evidence_type: One of the frozen question evidence types.
        templates: Ordered templates; each step depends on the previous one.
        question_type: The exact question type this rule is specific to, or
            ``None`` for the generic fallback.
    """

    evidence_type: str
    templates: tuple[StepTemplate, ...]
    question_type: str | None = None

    def __post_init__(self) -> None:
        evidence_type = require_string(self.evidence_type, "rule.evidence_type")
        if evidence_type not in EVIDENCE_TYPES:
            raise RulepackError(
                f"rule.evidence_type: {evidence_type!r} is not in {sorted(EVIDENCE_TYPES)}"
            )
        if not self.templates:
            raise RulepackError(f"rule[{evidence_type}]: must declare at least one step template")
        for template in self.templates:
            if not isinstance(template, StepTemplate):
                raise RulepackError("rule.templates entries must be StepTemplate instances")
        if self.question_type is not None:
            question_type = require_string(self.question_type, "rule.question_type")
            if question_type not in QUESTION_TYPES:
                raise RulepackError(
                    f"rule.question_type: {question_type!r} is not in {sorted(QUESTION_TYPES)}"
                )

    @property
    def is_generic(self) -> bool:
        """Whether this rule is the question-type-agnostic fallback."""
        return self.question_type is None

    @property
    def requires_evidence(self) -> tuple[str, ...]:
        """Union of the prerequisites declared by this rule's templates, in order."""
        ordered: list[str] = []
        for template in self.templates:
            for evidence_type in template.requires_evidence:
                if evidence_type not in ordered:
                    ordered.append(evidence_type)
        return tuple(ordered)


@dataclass(frozen=True, slots=True)
class Rulepack:
    """A versioned, frozen set of rules.

    Attributes:
        rule_id: Stable identifier of this rulepack (singleton per dataset).
        version: Monotonic version string of the rule *content*.
        question_types: Question types this rulepack claims to support.
        rules: The declared rules; ``(question_type, evidence_type)`` pairs are
            unique.
    """

    rule_id: str
    version: str
    question_types: tuple[str, ...]
    rules: tuple[Rule, ...]

    def __post_init__(self) -> None:
        require_string(self.rule_id, "rulepack.rule_id")
        require_string(self.version, "rulepack.version")
        if not self.question_types:
            raise RulepackError("rulepack.question_types must declare at least one question type")
        seen_question_types: set[str] = set()
        for question_type in self.question_types:
            text = require_string(question_type, "rulepack.question_types")
            if text not in QUESTION_TYPES:
                raise RulepackError(
                    f"rulepack.question_types: {text!r} is not in {sorted(QUESTION_TYPES)}"
                )
            if text in seen_question_types:
                raise RulepackError(f"rulepack.question_types: duplicate {text!r}")
            seen_question_types.add(text)
        if not self.rules:
            raise RulepackError("rulepack.rules must declare at least one rule")
        seen_keys: set[tuple[str | None, str]] = set()
        for rule in self.rules:
            if not isinstance(rule, Rule):
                raise RulepackError("rulepack.rules entries must be Rule instances")
            key = (rule.question_type, rule.evidence_type)
            if key in seen_keys:
                raise RulepackError(
                    "rulepack.rules: duplicate rule for "
                    f"(question_type={rule.question_type!r}, evidence_type={rule.evidence_type!r})"
                )
            seen_keys.add(key)
        self._check_acyclic()

    # ── resolution ──────────────────────────────────────────────────────────

    def supports(self, question_type: str) -> bool:
        """Whether this rulepack declares *question_type*."""
        return question_type in self.question_types

    def resolve(self, question_type: str, evidence_type: str) -> Rule | None:
        """Return the exact rule, then the generic fallback, else ``None``."""
        generic: Rule | None = None
        for rule in self.rules:
            if rule.evidence_type != evidence_type:
                continue
            if rule.question_type == question_type:
                return rule
            if rule.question_type is None:
                generic = rule
        return generic

    def covered_evidence_types(self, question_type: str) -> tuple[str, ...]:
        """Evidence types resolvable for *question_type* (sorted, deterministic)."""
        resolved = {
            rule.evidence_type for rule in self.rules if rule.question_type in (None, question_type)
        }
        return tuple(sorted(resolved))

    def ordered_evidence_types(
        self, question_type: str, evidence_types: Iterable[str]
    ) -> tuple[str, ...]:
        """Return *evidence_types* in a stable dependency order.

        Prerequisites declared through :attr:`StepTemplate.requires_evidence`
        come first; independent evidence types keep the study's declared order.
        Prerequisites outside *evidence_types* are ignored here (the compiler
        refuses them explicitly before ordering).

        Raises:
            RulepackError: The declared prerequisite relations contain a cycle.
        """
        declared: list[str] = []
        for evidence_type in evidence_types:
            if evidence_type not in declared:
                declared.append(evidence_type)
        remaining = list(declared)
        emitted: list[str] = []
        while remaining:
            progressed = False
            for candidate in list(remaining):
                rule = self.resolve(question_type, candidate)
                prerequisites = set(rule.requires_evidence) if rule is not None else set()
                needed = {item for item in prerequisites if item in declared}
                if needed <= set(emitted):
                    emitted.append(candidate)
                    remaining.remove(candidate)
                    progressed = True
            if not progressed:
                raise RulepackError(
                    "rulepack prerequisites contain a cycle among "
                    f"{sorted(remaining)}; a bounded plan DAG cannot be compiled"
                )
        return tuple(emitted)

    # ── internals ───────────────────────────────────────────────────────────

    def _check_acyclic(self) -> None:
        graph: dict[str, set[str]] = {}
        for rule in self.rules:
            graph.setdefault(rule.evidence_type, set()).update(rule.requires_evidence)
        self._assert_acyclic(graph)

    @staticmethod
    def _assert_acyclic(graph: Mapping[str, set[str]]) -> None:
        state: dict[str, int] = {}

        def visit(node: str, trail: tuple[str, ...]) -> None:
            current = state.get(node, 0)
            if current == 1:
                raise RulepackError("rulepack prerequisite cycle: " + " -> ".join((*trail, node)))
            if current == 2:
                return
            state[node] = 1
            for dependency in sorted(graph.get(node, ())):
                visit(dependency, (*trail, node))
            state[node] = 2

        for node in sorted(graph):
            visit(node, ())
