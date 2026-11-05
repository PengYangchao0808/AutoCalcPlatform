"""Typed refusals of the chemistry foundation port (ACP3 A-PR2 / A3, 2026-11).

A chemistry foundation (RDKit today) is an *optional* dependency of CCCP.  The
port therefore never crashes at import time, never silently skips a check and
never fabricates a structure: every hole is a **typed refusal** carrying a
closed-set reason code.

Two refusal kinds exist, and the distinction is scientific, not cosmetic:

* :class:`FoundationUnavailable` -- there is nothing to ask.  No provider was
  injected (``provider_not_configured``) or the backend module cannot be
  imported in this environment (``backend_not_importable``).  A caller may
  continue with reduced capability, but must record that it did.
* :class:`FoundationUnsupported` -- the provider exists but cannot answer
  *honestly*: the text is not a parseable structure, the format is outside the
  supported set, the graph cannot be sanitised, an atom mapping would have to be
  invented, or an identity cannot be derived without a new scheme.  Answering
  anyway would be a fabrication, so it is a refusal.

Both are exceptions **and** plain values: :meth:`~ChemistryFoundationPort.map_atoms`
returns :class:`FoundationUnsupported` instead of raising it, because "this port
cannot map atoms" is a legitimate result of an optional capability rather than an
error in the caller.  Nothing in either refusal names a third-party library, so
they stay serialisable into neutral evidence (the backend module name lives only
in ``__cause__``).

Author: QCcalc Team
"""

from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

__all__ = [
    "UNAVAILABLE_REASONS",
    "UNSUPPORTED_REASONS",
    "FoundationError",
    "FoundationUnavailable",
    "FoundationUnsupported",
]

#: Closed set of "there is nothing to ask" reasons.
UNAVAILABLE_REASONS: tuple[str, ...] = (
    "provider_not_configured",
    "backend_not_importable",
)

#: Closed set of "the provider cannot answer honestly" reasons.
UNSUPPORTED_REASONS: tuple[str, ...] = (
    "format_not_supported",
    "parse_failed",
    "sanitization_failed",
    "bond_order_not_supported",
    "structure_not_perceivable",
    "identity_unresolved",
    "comparison_not_supported",
    "atom_mapping_not_supported",
    "structure_empty",
    "charge_undetermined",
)


class FoundationError(Exception):
    """Base typed refusal of the chemistry foundation port.

    Attributes:
        reason: A closed-set reason code; the subclass decides the closed set.
        detail: Optional extra neutral evidence (string keys/values only); never
            carries a third-party object or a software atom index.
    """

    #: Closed set of reason codes accepted by this error kind.
    reasons: tuple[str, ...] = ()

    def __init__(self, reason: str, message: str = "", *, detail: dict[str, str] | None = None):
        if reason not in self.reasons:
            raise ValueError(
                f"{type(self).__name__} reason {reason!r} is not in the closed set "
                f"{list(self.reasons)}"
            )
        self.reason = reason
        self.message = message
        self.detail: dict[str, str] = dict(detail or {})
        super().__init__(f"{reason}: {message}" if message else reason)

    def to_dict(self) -> dict[str, object]:
        """Return the neutral wire mapping of this refusal (plain strings only)."""
        return {"detail": dict(self.detail), "kind": type(self).__name__, "reason": self.reason}


class FoundationUnavailable(FoundationError):  # noqa: N818 - name pinned by the A3 contract
    """No chemistry foundation can be asked (no provider, or backend unimportable)."""

    reasons = UNAVAILABLE_REASONS


class FoundationUnsupported(FoundationError):  # noqa: N818 - name pinned by the A3 contract
    """The foundation exists but cannot answer this question honestly."""

    reasons = UNSUPPORTED_REASONS
