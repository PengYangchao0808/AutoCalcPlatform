"""Closed-vocabulary semantic diagnostics for the Chemical IR family (A-PR2).

The semantic layer answers a different question than the IR dataclasses do: a
dataclass raises on the *first* illegal value, while a research object must
report *every* hole it can see, deterministically, so a compiler or an agent can
act on the whole list.  A :class:`Diagnostic` is therefore a data record, not an
exception.

Severity vocabulary
-------------------
:data:`DiagnosticSeverity` is ``info | warning | error`` and is deliberately
**not** :class:`cccp.calculation.capabilities.contracts.LimitationSeverity`
(``info | warning | hard_limit``).  The two describe different things:

* ``LimitationSeverity`` is a *capability's declared limitation* -- a property of
  a backend ("this task kind does not support X"), decided before any input
  exists and capped by ``hard_limit`` because it can block dispatch.
* :data:`DiagnosticSeverity` is an *input finding* -- a property of one imported
  research object ("this charge is unknown"), decided per object and never a
  statement about what the platform can do.

Reusing one vocabulary for both would make "hard_limit" (a dispatch gate) and
"error" (a science finding) indistinguishable in downstream evidence, and would
force the input layer to import the capability layer.  The constant-single-point
rule is satisfied by giving the new vocabulary exactly one definition, here,
with this rationale; it is not satisfied by re-using a vocabulary whose closed
set means something else.

Determinism
-----------
A report is ordered (severity desc, then ``code``, then ``object_uid``, then
``field_path``) and de-duplicated on ``(code, object_uid, field_path)``, so the
same findings always serialize byte-identically -- independent of the order in
which the checks discovered them.  Serialised reports carry no timestamps, no
machine paths and no floats.

Retryability
------------
Every finding produced by this layer is a finding about *pure input*: there is
nothing to retry, because no execution happened.  ``retryable`` therefore
defaults to :data:`False` and a ``True`` value is rejected instead of invented.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any, Final, Literal

from cccp.analysis.research._common import (
    SchemaViolationError,
    canonical_json,
    require_string,
)

logger = logging.getLogger(__name__)

__all__ = [
    "DIAGNOSTIC_CODES",
    "DIAGNOSTICS_SCHEMA_ID",
    "DIAGNOSTICS_SCHEMA_VERSION",
    "OBJECT_KINDS",
    "SEVERITIES",
    "Diagnostic",
    "DiagnosticError",
    "DiagnosticReport",
    "DiagnosticSeverity",
    "combine_reports",
]

#: Schema id of the wire shape produced by :meth:`DiagnosticReport.to_dict`.
DIAGNOSTICS_SCHEMA_ID: Final = "acp3.chemistry.diagnostics.v1"

#: Contract major version of the diagnostics wire shape (``diagnostics.schema.json``).
DIAGNOSTICS_SCHEMA_VERSION: Final = 1

DiagnosticSeverity = Literal["info", "warning", "error"]

#: Closed severity vocabulary, ascending in importance.
SEVERITIES: tuple[DiagnosticSeverity, ...] = ("info", "warning", "error")

#: Report ordering: most important severity first.
_SEVERITY_RANK: Final[Mapping[str, int]] = MappingProxyType({"error": 0, "warning": 1, "info": 2})

#: Closed set of kinds a diagnostic can be *about*.
OBJECT_KINDS: tuple[str, ...] = (
    "molecular_ir",
    "reaction_ir",
    "research_ir",
    "atom",
    "bond",
    "participant",
    "mapping",
    "external_participant",
)

#: Closed set of diagnostic codes.  Adding a code is a contract change: extend
#: this tuple, register the emitting check in ``semantic/registry.py`` and bump
#: ``diagnostics.schema.json`` in the same commit.  The registry is the single
#: place that proves every code here is emitted by exactly one implemented check.
DIAGNOSTIC_CODES: tuple[str, ...] = (
    # molecular IR
    "chem.ir.unknown_state",
    "chem.ir.element_unknown",
    "chem.ir.isotope_invalid",
    "chem.ir.charge_multiplicity_parity",
    "chem.ir.duplicate_atom_uid",
    "chem.ir.unknown_bond_endpoint",
    "chem.ir.self_bond",
    "chem.ir.duplicate_bond",
    "chem.ir.stereo_center_unknown",
    "chem.ir.stereo_double_bond_not_double",
    # reaction IR
    "chem.reaction.species_ir_missing",
    "chem.reaction.mapping_unknown_uid",
    "chem.reaction.mapping_missing",
    "chem.reaction.unresolved_unknown_uid",
    "chem.reaction.charge_imbalance",
    "chem.reaction.element_imbalance",
    # research IR
    "chem.research.empty_hypotheses",
    "chem.research.required_evidence_missing",
    "chem.research.evidence_not_in_question",
    "chem.research.hypothesis_without_disconfirming_evidence",
    "chem.research.unresolved_unknown_field",
    # foundation seam (A-PR2/A3): a perception-dependent check could not run
    # because no chemistry foundation provider answered (no provider injected, or
    # the provider refused).  This is about the *checker*, never about the input
    # value -- an explicitly unknown input value stays ``chem.ir.unknown_state``.
    "chem.ir.perception_unavailable",
    # the provider answered and rejected the declared graph (valence/aromaticity),
    # so the declaration cannot be a chemically consistent structure.
    "chem.ir.perception_conflict",
)

_EMPTY_DETAIL: Final[Mapping[str, int | str]] = MappingProxyType({})


class DiagnosticError(SchemaViolationError):
    """A diagnostic record is not a member of the closed diagnostic vocabulary."""


def _freeze_detail(detail: Mapping[str, int | str], where: str) -> Mapping[str, int | str]:
    """Validate and freeze a ``detail`` mapping (integers and strings only).

    Floats are rejected on purpose: a per-element delta is an integer count, and
    a rounded average would hide which side actually carries the extra atom.
    """
    frozen: dict[str, int | str] = {}
    for key in sorted(detail):
        require_string(key, f"{where}.detail key")
        value = detail[key]
        if isinstance(value, bool) or not isinstance(value, (int, str)):
            raise DiagnosticError(
                f"{where}.detail[{key!r}]: expected an int or a str (no floats, no "
                f"booleans, no averages), got {value!r}"
            )
        frozen[key] = value
    return MappingProxyType(frozen)


@dataclass(frozen=True, slots=True)
class Diagnostic:
    """One finding about one imported research object.

    Attributes:
        code: Member of :data:`DIAGNOSTIC_CODES`.
        severity: Member of :data:`SEVERITIES`.
        object_kind: Member of :data:`OBJECT_KINDS` -- what the finding is about.
        object_uid: Stable uid of that object (an ``atom_uid``, a species ref, a
            reaction/ research object uid) -- never a machine path or a job id.
        field_path: Dotted IR field path the finding points at.
        cause: Why the finding exists, in plain deterministic prose.
        action: Machine-readable remediation hint for a compiler or an agent.
        retryable: Always :data:`False`; a pure-input finding has nothing to retry.
        detail: Integer/string evidence (for example a per-element delta).
    """

    code: str
    severity: DiagnosticSeverity
    object_kind: str
    object_uid: str
    field_path: str
    cause: str
    action: str
    retryable: bool = False
    detail: Mapping[str, int | str] = field(default_factory=lambda: _EMPTY_DETAIL)

    def __post_init__(self) -> None:
        if self.code not in DIAGNOSTIC_CODES:
            raise DiagnosticError(
                f"diagnostic.code: {self.code!r} is not in the closed vocabulary "
                f"{list(DIAGNOSTIC_CODES)}"
            )
        if self.severity not in SEVERITIES:
            raise DiagnosticError(
                f"diagnostic.severity must be one of {list(SEVERITIES)}, got {self.severity!r}"
            )
        if self.object_kind not in OBJECT_KINDS:
            raise DiagnosticError(
                f"diagnostic.object_kind must be one of {list(OBJECT_KINDS)}, "
                f"got {self.object_kind!r}"
            )
        require_string(self.object_uid, "diagnostic.object_uid")
        require_string(self.field_path, "diagnostic.field_path")
        require_string(self.cause, "diagnostic.cause")
        require_string(self.action, "diagnostic.action")
        if self.retryable:
            raise DiagnosticError(
                "diagnostic.retryable must stay False: a semantic finding is about the "
                "imported research object, not about an execution that could be retried"
            )
        object.__setattr__(self, "detail", _freeze_detail(self.detail, "diagnostic"))

    @property
    def dedupe_key(self) -> tuple[str, str, str]:
        """Identity of the finding: ``(code, object_uid, field_path)``."""
        return (self.code, self.object_uid, self.field_path)

    @property
    def sort_key(self) -> tuple[int, str, str, str]:
        """Deterministic report order: severity desc, code, uid, field path."""
        return (
            _SEVERITY_RANK[self.severity],
            self.code,
            self.object_uid,
            self.field_path,
        )

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped mapping (sorted detail, no floats)."""
        return {
            "action": self.action,
            "cause": self.cause,
            "code": self.code,
            "detail": dict(self.detail),
            "field_path": self.field_path,
            "object_kind": self.object_kind,
            "object_uid": self.object_uid,
            "retryable": self.retryable,
            "severity": self.severity,
        }


def _canonical_diagnostics(diagnostics: Iterable[Diagnostic]) -> tuple[Diagnostic, ...]:
    """Sort and de-duplicate *diagnostics* into the canonical report order."""
    ordered = sorted(diagnostics, key=lambda item: item.sort_key)
    seen: set[tuple[str, str, str]] = set()
    unique: list[Diagnostic] = []
    for diagnostic in ordered:
        if diagnostic.dedupe_key in seen:
            continue
        seen.add(diagnostic.dedupe_key)
        unique.append(diagnostic)
    return tuple(unique)


@dataclass(frozen=True, slots=True)
class DiagnosticReport:
    """Deterministic set of findings for one (or several) research objects.

    ``counts`` is derived from ``diagnostics`` rather than stored, so the two can
    never disagree.  Construction normalises the input: identical findings
    collapse and the order is canonical, which is what makes repeated calls on
    the same input byte-identical.
    """

    diagnostics: tuple[Diagnostic, ...] = ()

    def __post_init__(self) -> None:
        object.__setattr__(self, "diagnostics", _canonical_diagnostics(self.diagnostics))

    @property
    def counts(self) -> dict[str, int]:
        """``{"error": n, "warning": n, "info": n}`` in a fixed key order."""
        return {severity: self.count(severity) for severity in reversed(SEVERITIES)}

    def count(self, severity: DiagnosticSeverity) -> int:
        """Number of findings with *severity*."""
        return sum(1 for item in self.diagnostics if item.severity == severity)

    @property
    def ok(self) -> bool:
        """Whether the report carries no ``error`` finding."""
        return self.count("error") == 0

    def codes(self) -> tuple[str, ...]:
        """Sorted distinct codes present in the report."""
        return tuple(sorted({item.code for item in self.diagnostics}))

    def for_object(self, object_uid: str) -> tuple[Diagnostic, ...]:
        """Findings attached to *object_uid*, in report order."""
        return tuple(item for item in self.diagnostics if item.object_uid == object_uid)

    def merged_with(self, *others: DiagnosticReport) -> DiagnosticReport:
        """Return a re-sorted, de-duplicated concatenation of reports."""
        return combine_reports(self, *others)

    def to_dict(self) -> dict[str, Any]:
        """Return the schema-shaped wire mapping (``diagnostics.schema.json`` v1)."""
        return {
            "counts": self.counts,
            "diagnostics": [item.to_dict() for item in self.diagnostics],
            "schema_version": DIAGNOSTICS_SCHEMA_VERSION,
        }

    def to_json(self) -> str:
        """Return canonical JSON text (sorted keys, stable whitespace, trailing newline)."""
        return canonical_json(self.to_dict())


def combine_reports(*reports: DiagnosticReport) -> DiagnosticReport:
    """Concatenate reports and return one canonically ordered report."""
    collected: list[Diagnostic] = []
    for report in reports:
        if not isinstance(report, DiagnosticReport):
            raise DiagnosticError(
                f"combine_reports: expected DiagnosticReport, got {type(report).__name__}"
            )
        collected.extend(report.diagnostics)
    return DiagnosticReport(diagnostics=tuple(collected))
