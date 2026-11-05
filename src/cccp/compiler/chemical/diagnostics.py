"""Deterministic compiler diagnostics (codes, severities, record builder).

Diagnostics are **findings about the input**, never a scientific conclusion and
never an execution order.  They follow the ACP3 diagnostic vocabulary fixed in
``docs/reference/next-change/ACP_3.0_Architecture_20261031.md`` §10.4:
``code``, ``severity``, the offending object/field location, the reason, and a
suggested action.

The vocabulary is closed: a new code is a contract change and must land with the
schema and the docs copy in the same commit.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from typing import Any, Final

logger = logging.getLogger(__name__)

__all__ = [
    "DIAGNOSTIC_CODES",
    "DIAGNOSTIC_KEYS",
    "DIAGNOSTIC_SEVERITIES",
    "UNKNOWN_ELECTRONIC_STATE_CARRIED",
    "UNRESOLVED_INPUT_VALUE",
    "NO_STOPPING_RULES_DECLARED",
    "DIAGNOSTIC_ONLY_STEP",
    "diagnostic",
]

#: Closed severity vocabulary (error / warning / info).
DIAGNOSTIC_SEVERITIES: Final[tuple[str, ...]] = ("error", "warning", "info")

#: The step only carries evidence that cannot support a claim yet.
UNKNOWN_ELECTRONIC_STATE_CARRIED: Final = "unknown_electronic_state_carried"
#: The IR declares a dotted path whose value is explicitly unknown.
UNRESOLVED_INPUT_VALUE: Final = "unresolved_input_value"
#: The study declares no stopping rule; collection has no pre-declared end.
NO_STOPPING_RULES_DECLARED: Final = "no_stopping_rules_declared"
#: The plan contains a step that may inform diagnostics but not a claim.
DIAGNOSTIC_ONLY_STEP: Final = "diagnostic_only_step"

#: Closed set of diagnostic codes the compiler may emit.
DIAGNOSTIC_CODES: Final[tuple[str, ...]] = (
    UNKNOWN_ELECTRONIC_STATE_CARRIED,
    UNRESOLVED_INPUT_VALUE,
    NO_STOPPING_RULES_DECLARED,
    DIAGNOSTIC_ONLY_STEP,
)

#: Closed shape of one diagnostic record.
DIAGNOSTIC_KEYS: Final[frozenset[str]] = frozenset(
    {"action", "code", "message", "severity", "where"}
)


def diagnostic(
    code: str,
    *,
    severity: str,
    where: str,
    message: str,
    action: str,
) -> dict[str, Any]:
    """Build one closed-shape diagnostic record.

    Args:
        code: One of :data:`DIAGNOSTIC_CODES`.
        severity: One of :data:`DIAGNOSTIC_SEVERITIES`.
        where: Dotted location of the offending object/field.
        message: Plain-language reason (no model narration).
        action: What a human or the next compiler pass can do about it.

    Returns:
        A JSON-safe mapping with exactly :data:`DIAGNOSTIC_KEYS`.

    Raises:
        ValueError: The code or severity is outside its closed vocabulary, or a
            text field is empty.
    """
    if code not in DIAGNOSTIC_CODES:
        raise ValueError(f"diagnostic code {code!r} is not one of {list(DIAGNOSTIC_CODES)}")
    if severity not in DIAGNOSTIC_SEVERITIES:
        raise ValueError(
            f"diagnostic severity {severity!r} is not one of {list(DIAGNOSTIC_SEVERITIES)}"
        )
    for name, value in (("where", where), ("message", message), ("action", action)):
        if not isinstance(value, str) or not value:
            raise ValueError(f"diagnostic {name} must be a non-empty string")
    return {
        "action": action,
        "code": code,
        "message": message,
        "severity": severity,
        "where": where,
    }
