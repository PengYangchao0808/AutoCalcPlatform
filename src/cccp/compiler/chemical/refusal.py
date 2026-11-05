"""Typed compilation refusals for the ACP3 Chemical Compiler (A-PR3).

A refusal is a **first-class outcome** of the compiler, not a degraded plan.
When the Chemical IR cannot be compiled into an honest :class:`ResearchPlan` the
compiler raises :class:`CompilationRefused` carrying one closed-set code; it
never fills the gap with a guessed step, a softened requirement or a silently
dropped evidence type.

Closed vocabulary (:data:`REFUSAL_CODES`):

``unsupported_question_type``
    The rulepack does not declare the question type of the study.
``missing_required_evidence``
    The study declares no required evidence type, the study asks for less than
    its own question requires, or a rule needs a prerequisite evidence type the
    study does not require.
``competition_unresolved``
    The question references a hypothesis the study does not declare, so the
    competing hypotheses cannot be carried into the plan.
``unknown_electronic_state``
    A step requires a declared electronic state and the study leaves it
    explicitly unknown; no state is ever invented to unblock it.
``no_rule_for_evidence``
    The rulepack has no rule (neither question-specific nor generic) for a
    required evidence type.

Adding a code is a contract change: update :data:`REFUSAL_CODES`,
``contracts/research-plan.schema.json`` and the docs copy in the same commit.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from typing import Any, Final

logger = logging.getLogger(__name__)

__all__ = [
    "REFUSAL_CODES",
    "CompilationRefused",
]

#: Closed set of refusal codes the Chemical Compiler may raise.
REFUSAL_CODES: Final[tuple[str, ...]] = (
    "unsupported_question_type",
    "missing_required_evidence",
    "competition_unresolved",
    "unknown_electronic_state",
    "no_rule_for_evidence",
)


class CompilationRefused(ValueError):  # noqa: N818 — name pinned by the A-PR3 contract
    """A Chemical IR input cannot be compiled into an honest ResearchPlan.

    Attributes:
        code: One of :data:`REFUSAL_CODES`.
        message: Plain-language reason (never a model narration).
        where: Dotted IR/rulepack location the refusal is about.
        context: Frozen ``(key, value)`` pairs with the offending values; sorted
            by key so ``to_dict()`` is deterministic.
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        where: str,
        context: Mapping[str, Any] | None = None,
    ) -> None:
        if code not in REFUSAL_CODES:
            raise ValueError(f"refusal code {code!r} is not one of {list(REFUSAL_CODES)}")
        if not isinstance(message, str) or not message:
            raise ValueError("refusal message must be a non-empty string")
        if not isinstance(where, str) or not where:
            raise ValueError("refusal where must be a non-empty dotted location")
        pairs = tuple(
            sorted(
                (str(key), "" if value is None else str(value))
                for key, value in (context or {}).items()
            )
        )
        super().__init__(f"{code}: {message} [{where}]")
        self.code = code
        self.message = message
        self.where = where
        self.context: tuple[tuple[str, str], ...] = pairs

    def to_dict(self) -> dict[str, Any]:
        """Return the canonical refusal record (closed shape, sorted keys)."""
        return {
            "code": self.code,
            "context": dict(self.context),
            "message": self.message,
            "where": self.where,
        }

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> CompilationRefused:
        """Rebuild a refusal from its canonical record."""
        allowed = frozenset({"code", "context", "message", "where"})
        unknown = sorted(set(payload) - allowed)
        if unknown:
            raise ValueError(f"refusal: unknown field(s) {unknown}")
        context = payload.get("context") or {}
        if not isinstance(context, Mapping):
            raise ValueError("refusal.context must be a JSON object")
        return cls(
            code=str(payload.get("code", "")),
            message=str(payload.get("message", "")),
            where=str(payload.get("where", "")),
            context=context,
        )


def refused_codes(records: Iterable[CompilationRefused]) -> tuple[str, ...]:
    """Return the refusal codes of *records* in order (diagnostic helper)."""
    return tuple(record.code for record in records)
