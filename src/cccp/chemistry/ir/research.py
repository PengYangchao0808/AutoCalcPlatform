"""Frozen research Chemical IR: question, competing hypotheses, stopping rules.

This module deliberately **reuses** the ACP2 science question contracts instead
of redeclaring them:

* :class:`cccp.analysis.research.question.Question` -- the frozen scientific
  question;
* :class:`cccp.analysis.research.question.ComparisonConditions` -- the
  comparability envelope;
* :class:`cccp.analysis.research.question.ElectronicStateRef` -- the electronic
  state reference.

The Chemical IR layer adds only the research-object bookkeeping that the
question contract does not carry: the competing hypotheses under evaluation,
the evidence types the study must collect, the stopping rules, and explicit
unknown declarations.  There is exactly one ``ComparisonConditions`` and one
``ElectronicStateRef`` definition in the codebase; this module must never grow
a second one.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Final, Literal

from cccp.analysis.research._common import SchemaViolationError, require_int, require_string
from cccp.analysis.research.question import (
    EVIDENCE_TYPES,
    ComparisonConditions,
    ElectronicStateRef,
    Question,
)
from cccp.chemistry.ir.unknown import Unknown, UnresolvedEntry

logger = logging.getLogger(__name__)

__all__ = [
    "RESEARCH_IR_SCHEMA_VERSION",
    "STOPPING_RULE_ACTIONS",
    "Hypothesis",
    "ResearchIR",
    "ResearchIRError",
    "StoppingRule",
]

RESEARCH_IR_SCHEMA_VERSION: Final = 1

STOPPING_RULE_ACTIONS: tuple[str, ...] = (
    "stop_collection",
    "mark_inconclusive",
    "escalate",
)


class ResearchIRError(SchemaViolationError):
    """A research IR value is internally inconsistent or illegal."""


@dataclass(frozen=True, slots=True)
class Hypothesis:
    """One hypothesis competing for the same question (never a model prompt).

    Attributes:
        hypothesis_id: Stable identifier referenced by the question / claims.
        statement: Plain scientific statement (no model narration).
        disconfirming_evidence_types: Evidence that would refute the hypothesis;
            entries come from the frozen question evidence vocabulary.
    """

    hypothesis_id: str
    statement: str
    disconfirming_evidence_types: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        require_string(self.hypothesis_id, "hypothesis.hypothesis_id")
        require_string(self.statement, "hypothesis.statement")
        seen: set[str] = set()
        for evidence_type in self.disconfirming_evidence_types:
            require_string(evidence_type, "hypothesis.disconfirming_evidence_types")
            if evidence_type not in EVIDENCE_TYPES:
                raise ResearchIRError(
                    f"hypothesis[{self.hypothesis_id}].disconfirming_evidence_types: "
                    f"{evidence_type!r} is not in {sorted(EVIDENCE_TYPES)}"
                )
            if evidence_type in seen:
                raise ResearchIRError(
                    f"hypothesis[{self.hypothesis_id}].disconfirming_evidence_types: "
                    f"duplicate {evidence_type!r}"
                )
            seen.add(evidence_type)


@dataclass(frozen=True, slots=True)
class StoppingRule:
    """A pre-declared rule that ends or escalates evidence collection."""

    rule_id: str
    condition: str
    action: Literal["stop_collection", "mark_inconclusive", "escalate"]

    def __post_init__(self) -> None:
        require_string(self.rule_id, "stopping_rule.rule_id")
        require_string(self.condition, "stopping_rule.condition")
        if self.action not in STOPPING_RULE_ACTIONS:
            raise ResearchIRError(
                f"stopping_rule[{self.rule_id}].action must be one of "
                f"{list(STOPPING_RULE_ACTIONS)}, got {self.action!r}"
            )


@dataclass(frozen=True, slots=True)
class ResearchIR:
    """Frozen research research-object (``research-ir.schema.json`` v1).

    Attributes:
        question: The reused ACP2 :class:`Question` contract.
        competing_hypotheses: Hypotheses under comparison.
        required_evidence_types: Evidence types the study must collect; a
            subset of the frozen question evidence vocabulary.
        comparison_conditions: The reused :class:`ComparisonConditions`
            envelope for the study (the question's own envelope is frozen
            inside ``question``; this field is the study-level reference).
        electronic_state: The electronic state actually claimed by the study.
            It may be :class:`Unknown` -- an explicit hole is always preferable
            to a guessed state.
        stopping_rules: Pre-declared stop/escalate rules.
        unresolved: Dotted IR paths whose value is explicitly unknown.
        revision: Monotonic revision; values below 1 are rejected as stale.
        schema_version: Contract major version; only ``1`` is readable.
    """

    question: Question
    competing_hypotheses: tuple[Hypothesis, ...]
    required_evidence_types: tuple[str, ...]
    comparison_conditions: ComparisonConditions
    electronic_state: ElectronicStateRef | Unknown
    stopping_rules: tuple[StoppingRule, ...] = ()
    unresolved: tuple[UnresolvedEntry, ...] = ()
    revision: int = 1
    schema_version: int = RESEARCH_IR_SCHEMA_VERSION

    def __post_init__(self) -> None:
        if isinstance(self.schema_version, bool) or self.schema_version != (
            RESEARCH_IR_SCHEMA_VERSION
        ):
            raise ResearchIRError(
                f"schema_version {self.schema_version!r} is not readable; only "
                f"{RESEARCH_IR_SCHEMA_VERSION} is a canonical research IR"
            )
        require_int(self.revision, "revision", minimum=1)
        if not isinstance(self.question, Question):
            raise ResearchIRError(
                "question must be a cccp.analysis.research.question.Question instance "
                "(the science contract is reused, never re-declared)"
            )
        if not isinstance(self.comparison_conditions, ComparisonConditions):
            raise ResearchIRError(
                "comparison_conditions must be a "
                "cccp.analysis.research.question.ComparisonConditions instance "
                "(the science contract is reused, never re-declared)"
            )
        if not isinstance(self.electronic_state, (ElectronicStateRef, Unknown)):
            raise ResearchIRError(
                "electronic_state must be an ElectronicStateRef or an explicit Unknown"
            )

        seen_hypotheses: set[str] = set()
        for hypothesis in self.competing_hypotheses:
            if not isinstance(hypothesis, Hypothesis):
                raise ResearchIRError("competing_hypotheses entries must be Hypothesis instances")
            if hypothesis.hypothesis_id in seen_hypotheses:
                raise ResearchIRError(
                    f"competing_hypotheses: duplicate hypothesis_id {hypothesis.hypothesis_id!r}"
                )
            seen_hypotheses.add(hypothesis.hypothesis_id)

        seen_evidence: set[str] = set()
        for evidence_type in self.required_evidence_types:
            require_string(evidence_type, "required_evidence_types")
            if evidence_type not in EVIDENCE_TYPES:
                raise ResearchIRError(
                    f"required_evidence_types: {evidence_type!r} is not in {sorted(EVIDENCE_TYPES)}"
                )
            if evidence_type in seen_evidence:
                raise ResearchIRError(f"required_evidence_types: duplicate {evidence_type!r}")
            seen_evidence.add(evidence_type)

        seen_rules: set[str] = set()
        for rule in self.stopping_rules:
            if not isinstance(rule, StoppingRule):
                raise ResearchIRError("stopping_rules entries must be StoppingRule instances")
            if rule.rule_id in seen_rules:
                raise ResearchIRError(f"stopping_rules: duplicate rule_id {rule.rule_id!r}")
            seen_rules.add(rule.rule_id)

        for entry in self.unresolved:
            if not isinstance(entry, UnresolvedEntry):
                raise ResearchIRError("unresolved entries must be UnresolvedEntry instances")
