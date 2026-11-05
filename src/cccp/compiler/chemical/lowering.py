"""The single ``ResearchPlan -> WorkflowRecipe`` lowering adapter (A-PR4).

This module is the **only** place an ACP3 research plan becomes an ACP2
scientific recipe (architecture §10.3/§10.4).  It is an *adapter*, not a second
recipe compiler:

* it consumes B's frozen recipe contract
  (:mod:`cccp.calculation.recipes.contracts`) without redefining a type;
* every recipe it produces is passed through
  :func:`cccp.calculation.recipes.validation.validate_recipe` **before** it is
  returned, and a validation failure is a typed refusal — never a silently
  "best effort" recipe;
* it never invents a capability id or a task kind: a step may only carry a
  ``capability_ref`` naming a capability the injected
  :class:`~cccp.compiler.chemical.capability_port.CapabilityCatalogPort`
  reports as available.  A requirement nothing in the catalog satisfies is an
  explicit refusal.

Mapping rules (plan step -> recipe step):

``intent``
    Carried over verbatim.
``required`` / ``diagnostic_only``
    ``required = not plan_step.diagnostic_only``; a diagnostic-only plan step is
    carried as a diagnostic-only recipe step so the frozen validator can keep
    proving that diagnostic evidence never supports a claim.
``capability_ref``
    Resolved only through the port from
    ``capability_requirement.preferred_capability_ids``, in declared order, and
    only when the reported view is selectable in all four independent states.
    The adapter emits ``capability_ref`` (never a bare ``task_kind``): the plan
    speaks capability classes, and the task kind behind a capability is the
    science compiler's business, not the chemical layer's.
``consumes`` / ``produces``
    Derived from ``input_roles`` / ``output_roles``.  A plan role is a *declared
    scientific role*, not an index, slice, conformer, mode or frame, so the
    least inventive defensible selector is ``whole_product`` — the upstream
    step's product is consumed as a whole.  ``consumes`` links an input role to
    the earliest earlier step that produces that same role; a role no earlier
    step produces is an external input of the recipe and is not a reference.
``depends_on``
    One ``Edge`` per declared dependency, in declared plan order (the edge is a
    pure ordering dependency; the typed product reference lives in ``consumes``).
``quality_gates``
    Mapped to a :class:`~cccp.calculation.recipes.contracts.ValidatorRef` **only**
    when the gate is declared in :data:`GATE_VALIDATOR_IDS` with a real
    ``check.``-prefixed validator id from
    :mod:`cccp.analysis.research.validators`.  Any other gate is dropped and
    recorded as a lowering diagnostic — a validator id is never fabricated.
``limits``
    :class:`~cccp.calculation.recipes.contracts.Limits` sized from the plan
    (exactly the produced step/edge counts, zero alternatives).  A recipe is
    never emitted with an unbounded limit.

Traceability (§10.4): the lowered result records ``plan_id`` and
``catalog_snapshot_digest``, and the recipe's ``science_identity`` is the shared
identity fingerprint of the recipe body together with those two values — so the
same plan lowered against the same catalog snapshot is byte-identical, and a
different catalog snapshot is visibly a different recipe identity.

Refusals (closed set :data:`LOWERING_REFUSAL_CODES`) are first-class outcomes:

``no_capability_for_step``
    The step's requirement is satisfied by nothing in the catalog (no declared
    hint, no declared capability, or only states that make a capability
    unselectable in a way that is not covered by a more specific code).
``capability_not_enabled``
    The only declared candidates are installed but not enabled.
``capability_runtime_unavailable``
    The only declared candidates are enabled but not runtime-available.
``recipe_validation_failed``
    The produced recipe does not survive ``validate_recipe``.
``catalog_digest_mismatch``
    The catalog snapshot does not verify (its declared digest is not the digest
    of its own body), surfaced through the port as
    :class:`~cccp.compiler.chemical.capability_port.CatalogDigestMismatchError`.

A capability refusal returns the **gap list**: one :class:`CapabilityGap` per
unsatisfiable plan step (in plan order), not a single message string.  The
refusal code is the code of the first gap, so a caller can act on one code and
still see every remaining hole.

Author: QCcalc Team
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from types import MappingProxyType
from typing import Any, Final

from cccp.analysis.identity import identity_fingerprint
from cccp.analysis.research.validators import (
    ACTIVATION_ENERGY_COMPARABILITY_VALIDATOR_ID,
    ENERGY_COMPARABILITY_VALIDATOR_ID,
    OPTIMIZATION_CONVERGENCE_VALIDATOR_ID,
    STATIONARY_POINT_VALIDATOR_ID,
    TS_MODE_MAPPING_VALIDATOR_ID,
    VALIDATOR_VERSION,
)
from cccp.calculation.recipes.contracts import (
    Applicability,
    Edge,
    Limits,
    OutputRef,
    Recipe,
    RecipeContractError,
    Selector,
    Step,
    ValidatorRef,
)
from cccp.calculation.recipes.validation import RecipeValidationReport, validate_recipe
from cccp.compiler.chemical.capability_port import (
    CapabilityCatalogPort,
    CapabilitySnapshotError,
    CapabilityView,
)
from cccp.compiler.chemical.diagnostics import DIAGNOSTIC_SEVERITIES
from cccp.compiler.chemical.plan import PlanStep, ResearchPlan

logger = logging.getLogger(__name__)

__all__ = [
    "GATE_VALIDATOR_IDS",
    "LOWERED_STEP_SELECTOR_KIND",
    "LOWERING_DIAGNOSTIC_CODES",
    "LOWERING_REFUSAL_CODES",
    "CapabilityGap",
    "LoweredRecipe",
    "LoweringRefused",
    "lower_plan",
]

#: The one selector kind the adapter uses (a declared role is taken as a whole).
LOWERED_STEP_SELECTOR_KIND: Final = "whole_product"

#: Closed set of refusal codes the lowering adapter may raise.
LOWERING_REFUSAL_CODES: Final[tuple[str, ...]] = (
    "no_capability_for_step",
    "capability_not_enabled",
    "capability_runtime_unavailable",
    "recipe_validation_failed",
    "catalog_digest_mismatch",
)

#: Plan quality gate -> an existing, ``check.``-prefixed validator id.
#:
#: Only gates whose science the cited validator actually evaluates are listed;
#: every other gate is dropped with a diagnostic rather than mapped to a
#: plausible-sounding id.  Adding an entry requires a real validator id from
#: :mod:`cccp.analysis.research.validators`.
GATE_VALIDATOR_IDS: Final[Mapping[str, str]] = MappingProxyType(
    {
        # an optimisation gate is exactly what the convergence validator checks
        "endpoint_optimization_converged": OPTIMIZATION_CONVERGENCE_VALIDATOR_ID,
        "stationary_point_optimization_converged": OPTIMIZATION_CONVERGENCE_VALIDATOR_ID,
        # a residual-gradient tolerance at a declared point
        "stationary_point_gradient_within_tolerance": STATIONARY_POINT_VALIDATOR_ID,
        # the imaginary mode of a candidate saddle against the mapped coordinate
        "imaginary_mode_matches_reaction_coordinate": TS_MODE_MAPPING_VALIDATOR_ID,
        # fixed-geometry energies comparable under the declared envelope
        "comparison_conditions_respected": ENERGY_COMPARABILITY_VALIDATOR_ID,
        "energy_units_consistent": ENERGY_COMPARABILITY_VALIDATOR_ID,
        # barrier comparisons use the activation-energy comparability validator
        "activation_energy_comparability_respected": (
            ACTIVATION_ENERGY_COMPARABILITY_VALIDATOR_ID
        ),
    }
)

#: Closed set of lowering diagnostic codes.
#:
#: Lowering findings are about the *adaptation*, not about the study, so they
#: keep their own closed vocabulary (the compiler's
#: :data:`~cccp.compiler.chemical.diagnostics.DIAGNOSTIC_CODES` is a contract
#: vocabulary owned by A-PR3 and is not extended here).  The record shape is the
#: shared ACP3 diagnostic shape.
#: Lowering findings reuse the shared ACP3 diagnostic record shape
#: (``action``/``code``/``message``/``severity``/``where``).
LOWERING_DIAGNOSTIC_CODES: Final[tuple[str, ...]] = ("quality_gate_dropped",)


# ---------------------------------------------------------------------------
# Refusal
# ---------------------------------------------------------------------------


class LoweringRefused(ValueError):
    """A research plan cannot be lowered into an honest recipe.

    Attributes:
        code: One of :data:`LOWERING_REFUSAL_CODES`; for a capability refusal it
            is the code of the first gap in :attr:`gaps`.
        message: Plain-language reason (never a model narration).
        where: Dotted plan location the refusal is about.
        context: Frozen ``(key, value)`` pairs with the offending values, sorted
            by key so :meth:`to_dict` is deterministic.
        gaps: Every unsatisfiable capability requirement, one entry per plan
            step, in plan order (empty for non-capability refusals).
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        where: str,
        context: Mapping[str, Any] | None = None,
        gaps: Sequence[CapabilityGap] = (),
    ) -> None:
        if code not in LOWERING_REFUSAL_CODES:
            raise ValueError(
                f"lowering refusal code {code!r} is not one of {list(LOWERING_REFUSAL_CODES)}"
            )
        if not isinstance(message, str) or not message:
            raise ValueError("lowering refusal message must be a non-empty string")
        if not isinstance(where, str) or not where:
            raise ValueError("lowering refusal where must be a non-empty dotted location")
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
        self.gaps: tuple[CapabilityGap, ...] = tuple(gaps)

    def to_dict(self) -> dict[str, Any]:
        """Return the canonical refusal record (closed shape, sorted keys)."""
        return {
            "code": self.code,
            "context": dict(self.context),
            "gaps": [gap.to_dict() for gap in self.gaps],
            "message": self.message,
            "where": self.where,
        }

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> LoweringRefused:
        """Rebuild a refusal from its canonical record."""
        allowed = frozenset({"code", "context", "gaps", "message", "where"})
        unknown = sorted(set(payload) - allowed)
        if unknown:
            raise ValueError(f"lowering refusal: unknown field(s) {unknown}")
        context = payload.get("context") or {}
        if not isinstance(context, Mapping):
            raise ValueError("lowering refusal.context must be a JSON object")
        raw_gaps = payload.get("gaps") or ()
        if not isinstance(raw_gaps, Sequence) or isinstance(raw_gaps, (str, bytes, bytearray)):
            raise ValueError("lowering refusal.gaps must be a JSON array")
        return cls(
            code=str(payload.get("code", "")),
            message=str(payload.get("message", "")),
            where=str(payload.get("where", "")),
            context=context,
            gaps=tuple(CapabilityGap.from_dict(item) for item in raw_gaps),
        )


@dataclass(frozen=True, slots=True)
class CapabilityGap:
    """One plan step whose capability requirement nothing in the catalog meets.

    Attributes:
        step_id: The plan step id (``sp_N``) whose requirement is unsatisfiable.
        capability_requirement: The requirement text the plan declared.
        preferred_capability_ids: The advisory hints the plan declared, in order.
        code: The lowering refusal code this gap implies.
        blocked_capability_ids: The candidates that were examined, in hint order.
        blocked_reasons: The blocking state of each examined candidate.
    """

    step_id: str
    capability_requirement: str
    preferred_capability_ids: tuple[str, ...]
    code: str
    blocked_capability_ids: tuple[str, ...] = ()
    blocked_reasons: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Return the JSON-safe gap record."""
        return {
            "blocked_capability_ids": list(self.blocked_capability_ids),
            "blocked_reasons": list(self.blocked_reasons),
            "capability_requirement": self.capability_requirement,
            "code": self.code,
            "preferred_capability_ids": list(self.preferred_capability_ids),
            "step_id": self.step_id,
        }

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> CapabilityGap:
        """Rebuild a gap from its JSON-safe record."""
        data = {str(key): value for key, value in payload.items()}
        allowed = frozenset(
            {
                "blocked_capability_ids",
                "blocked_reasons",
                "capability_requirement",
                "code",
                "preferred_capability_ids",
                "step_id",
            }
        )
        unknown = sorted(set(data) - allowed)
        if unknown:
            raise ValueError(f"capability gap: unknown field(s) {unknown}")
        return cls(
            step_id=str(data.get("step_id", "")),
            capability_requirement=str(data.get("capability_requirement", "")),
            preferred_capability_ids=tuple(
                str(item) for item in data.get("preferred_capability_ids", ())
            ),
            code=str(data.get("code", "")),
            blocked_capability_ids=tuple(
                str(item) for item in data.get("blocked_capability_ids", ())
            ),
            blocked_reasons=tuple(str(item) for item in data.get("blocked_reasons", ())),
        )


# ---------------------------------------------------------------------------
# Result
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class LoweredRecipe:
    """A validated recipe plus its lowering traceability record.

    Attributes:
        recipe: The recipe that already survived ``validate_recipe``.
        validation: The deterministic validation report of ``recipe``.
        catalog_snapshot_digest: Digest of the capability snapshot used.
        plan_id: ``plan_id`` of the lowered plan.
        step_map: ``plan_step_id -> recipe_step_id`` for every plan step.
        diagnostics: Lowering findings (closed-shape diagnostic records).
    """

    recipe: Recipe
    validation: RecipeValidationReport
    catalog_snapshot_digest: str
    plan_id: str
    step_map: Mapping[str, str]
    diagnostics: tuple[dict[str, Any], ...] = ()

    def to_dict(self) -> dict[str, Any]:
        """Return the JSON-safe traceability record of this lowering."""
        return {
            "catalog_snapshot_digest": self.catalog_snapshot_digest,
            "diagnostics": [dict(record) for record in self.diagnostics],
            "plan_id": self.plan_id,
            "recipe": self.recipe.to_dict(),
            "step_map": {key: self.step_map[key] for key in sorted(self.step_map)},
            "validation": self.validation.to_dict(),
        }


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _lowering_diagnostic(
    code: str,
    *,
    severity: str,
    where: str,
    message: str,
    action: str,
) -> dict[str, Any]:
    """Build one closed-shape lowering diagnostic record."""
    if code not in LOWERING_DIAGNOSTIC_CODES:
        raise ValueError(
            f"lowering diagnostic code {code!r} is not one of {list(LOWERING_DIAGNOSTIC_CODES)}"
        )
    if severity not in DIAGNOSTIC_SEVERITIES:
        raise ValueError(
            f"lowering diagnostic severity {severity!r} is not one of "
            f"{list(DIAGNOSTIC_SEVERITIES)}"
        )
    for name, value in (("where", where), ("message", message), ("action", action)):
        if not isinstance(value, str) or not value:
            raise ValueError(f"lowering diagnostic {name} must be a non-empty string")
    return {
        "action": action,
        "code": code,
        "message": message,
        "severity": severity,
        "where": where,
    }


def _refuse(
    gaps: Sequence[CapabilityGap],
    *,
    message: str,
) -> None:
    """Raise one refusal carrying every gap, in plan order."""
    first = gaps[0]
    context: dict[str, Any] = {
        "capability_requirement": first.capability_requirement,
        "gap_count": len(gaps),
        "preferred_capability_ids": ",".join(first.preferred_capability_ids),
        "step_ids": ",".join(gap.step_id for gap in gaps),
    }
    raise LoweringRefused(
        first.code,
        message,
        where=f"plan.steps[{first.step_id}]",
        context=context,
        gaps=gaps,
    )


def _catalog_views(
    catalog: CapabilityCatalogPort,
) -> tuple[CapabilityView, ...]:
    """Read the catalog views, mapping snapshot failures onto typed refusals."""
    try:
        return tuple(catalog.capabilities())
    except CapabilitySnapshotError as exc:
        raise LoweringRefused(
            exc.code if exc.code in LOWERING_REFUSAL_CODES else "catalog_digest_mismatch",
            f"the capability catalog could not be read: {exc.message}",
            where=exc.where,
            context={"catalog_error": type(exc).__name__},
        ) from exc


def _catalog_digest(catalog: CapabilityCatalogPort) -> str:
    """Read the catalog digest, mapping snapshot failures onto typed refusals."""
    try:
        return str(catalog.snapshot_digest())
    except CapabilitySnapshotError as exc:
        raise LoweringRefused(
            exc.code if exc.code in LOWERING_REFUSAL_CODES else "catalog_digest_mismatch",
            f"the capability catalog snapshot did not verify: {exc.message}",
            where=exc.where,
            context={"catalog_error": type(exc).__name__},
        ) from exc


def _blocking_code(state: str) -> str:
    """Map a blocking capability state onto a lowering refusal code."""
    if state == "not_enabled":
        return "capability_not_enabled"
    if state == "runtime_unavailable":
        return "capability_runtime_unavailable"
    # not_installed / scientifically_unsupported: nothing in the catalog
    # satisfies the requirement, and no more specific code exists.
    return "no_capability_for_step"


def _resolve_capability(
    plan_step: PlanStep,
    index: Mapping[str, CapabilityView],
) -> tuple[CapabilityView | None, CapabilityGap | None]:
    """Resolve one plan step onto a selectable capability, or report the gap."""
    hints = plan_step.capability_requirement.preferred_capability_ids
    if not hints:
        return None, CapabilityGap(
            step_id=plan_step.step_id,
            capability_requirement=plan_step.capability_requirement.description,
            preferred_capability_ids=(),
            code="no_capability_for_step",
        )

    blocked: list[tuple[str, str]] = []
    for capability_id in hints:
        view = index.get(capability_id)
        if view is None:
            blocked.append((capability_id, "not_in_catalog"))
            continue
        state = view.blocking_state()
        if state is None:
            return view, None
        blocked.append((capability_id, state))

    first_state = blocked[0][1]
    return None, CapabilityGap(
        step_id=plan_step.step_id,
        capability_requirement=plan_step.capability_requirement.description,
        preferred_capability_ids=hints,
        code=_blocking_code(first_state),
        blocked_capability_ids=tuple(entry[0] for entry in blocked),
        blocked_reasons=tuple(entry[1] for entry in blocked),
    )


def _validator_refs(
    plan_step: PlanStep,
    *,
    step_required: bool,
    recipe_step_id: str,
) -> tuple[tuple[ValidatorRef, ...], list[dict[str, Any]]]:
    """Map the plan quality gates onto real validator references."""
    validators: list[ValidatorRef] = []
    diagnostics: list[dict[str, Any]] = []
    seen: set[str] = set()
    for gate in plan_step.quality_gates:
        validator_id = GATE_VALIDATOR_IDS.get(gate)
        if validator_id is None:
            diagnostics.append(
                _lowering_diagnostic(
                    "quality_gate_dropped",
                    severity="warning",
                    where=f"plan.steps[{plan_step.step_id}].quality_gates[{gate}]",
                    message=(
                        f"quality gate {gate!r} has no declared check.-prefixed validator id, "
                        "so it was dropped instead of being mapped to an invented one"
                    ),
                    action=(
                        "declare the gate's validator id in "
                        "cccp.compiler.chemical.lowering.GATE_VALIDATOR_IDS before claiming "
                        "the gate is enforced"
                    ),
                )
            )
            continue
        if validator_id in seen:
            continue
        seen.add(validator_id)
        validators.append(
            ValidatorRef(
                validator_id=validator_id,
                validator_version=VALIDATOR_VERSION,
                required=step_required,
            )
        )
    logger.debug(
        "step %s kept %d validator(s), dropped %d quality gate(s)",
        recipe_step_id,
        len(validators),
        len(diagnostics),
    )
    return tuple(validators), diagnostics


def _ordered_steps(steps: Sequence[PlanStep]) -> tuple[PlanStep, ...]:
    """Return the plan steps in plan order (the plan already pins the order)."""
    return tuple(steps)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def lower_plan(
    plan: ResearchPlan,
    *,
    catalog: CapabilityCatalogPort,
) -> LoweredRecipe:
    """Lower *plan* onto a validated :class:`Recipe` with *catalog*.

    Args:
        plan: The frozen research plan to lower.
        catalog: The capability catalog port the step requirements are resolved
            through.  It is the only source of capability ids and task kinds.

    Returns:
        The validated recipe plus its traceability record.

    Raises:
        TypeError: ``plan`` is not a :class:`ResearchPlan`.
        LoweringRefused: The plan cannot be lowered honestly; the refusal
            carries one code from :data:`LOWERING_REFUSAL_CODES`, names the
            first offending plan step, and — for a capability refusal — carries
            the full :attr:`LoweringRefused.gaps` list (one entry per plan step
            whose requirement nothing in the catalog satisfies).
    """
    if not isinstance(plan, ResearchPlan):
        raise TypeError(
            "lower_plan expects a cccp.compiler.chemical.plan.ResearchPlan "
            f"(got {type(plan).__name__})"
        )

    digest = _catalog_digest(catalog)
    views = _catalog_views(catalog)
    index: dict[str, CapabilityView] = {view.capability_id: view for view in views}

    # Phase 1: resolve every plan step through the port and collect *all* gaps,
    # so a refusal reports which requirement is unsatisfiable per plan step
    # instead of only the first hole it happened to hit.
    resolved: list[tuple[PlanStep, CapabilityView]] = []
    gaps: list[CapabilityGap] = []
    for plan_step in _ordered_steps(plan.steps):
        view, gap = _resolve_capability(plan_step, index)
        if gap is not None:
            gaps.append(gap)
        elif view is not None:
            resolved.append((plan_step, view))
    if gaps:
        _refuse(
            gaps,
            message=(
                f"{len(gaps)} of {len(plan.steps)} plan step(s) declare a capability "
                "requirement nothing in the catalog satisfies; the adapter never invents "
                "a capability id and never drops a step"
            ),
        )

    # Phase 2: build the recipe from the resolved steps only.
    steps: list[Step] = []
    edges: list[Edge] = []
    diagnostics: list[dict[str, Any]] = []
    step_map: dict[str, str] = {}
    producer_of_role: dict[str, str] = {}

    for plan_step, view in resolved:
        recipe_step_id = plan_step.step_id
        step_required = not plan_step.diagnostic_only

        consumes: list[OutputRef] = []
        for role in plan_step.input_roles:
            producer = producer_of_role.get(role)
            if producer is None:
                # An input role no earlier step produces is an external input of
                # the recipe: it is not a reference to a declared step.
                continue
            consumes.append(
                OutputRef(
                    from_step=producer,
                    product_kind=role,
                    selector=Selector(selector_kind=LOWERED_STEP_SELECTOR_KIND),
                )
            )

        produces = tuple(
            OutputRef(
                from_step=recipe_step_id,
                product_kind=role,
                selector=Selector(selector_kind=LOWERED_STEP_SELECTOR_KIND),
            )
            for role in plan_step.output_roles
        )
        for role in plan_step.output_roles:
            producer_of_role.setdefault(role, recipe_step_id)

        validators, gate_diagnostics = _validator_refs(
            plan_step,
            step_required=step_required,
            recipe_step_id=recipe_step_id,
        )
        diagnostics.extend(gate_diagnostics)

        steps.append(
            Step(
                step_id=recipe_step_id,
                intent=plan_step.intent,
                required=step_required,
                diagnostic_only=plan_step.diagnostic_only,
                capability_ref=view.capability_id,
                task_kind=None,
                parameters=None,
                consumes=tuple(consumes),
                produces=produces,
                validators=validators,
            )
        )
        for dependency in plan_step.depends_on:
            edges.append(
                Edge(
                    edge_id=f"edge.{dependency}.{recipe_step_id}",
                    from_step=dependency,
                    to_step=recipe_step_id,
                )
            )
        step_map[plan_step.step_id] = recipe_step_id

    try:
        pending = Recipe(
            recipe_id=f"recipe.{plan.plan_id.removeprefix('v2:')}",
            applicability=Applicability(),
            steps=tuple(steps),
            edges=tuple(edges),
            limits=Limits(
                max_steps=len(steps),
                max_edges=len(edges),
                max_alternatives=0,
            ),
        )
        recipe = replace(
            pending,
            science_identity=identity_fingerprint(
                {
                    "catalog_snapshot_digest": digest,
                    "plan_id": plan.plan_id,
                    "recipe": pending.to_dict(),
                }
            ),
        )
        validation = validate_recipe(recipe)
    except RecipeContractError as exc:
        detail = dict(exc.detail) if hasattr(exc, "detail") else {}
        offending = detail.get("step_id") or detail.get("downstream_step") or ""
        raise LoweringRefused(
            "recipe_validation_failed",
            "the lowered recipe does not satisfy the frozen ACP2 recipe contract",
            where="plan.steps",
            context={
                "detail": str(detail),
                "error": type(exc).__name__,
                "error_code": getattr(exc, "code", ""),
                "message": str(exc),
                "plan_id": plan.plan_id,
                "step_id": str(offending),
            },
        ) from exc

    logger.debug(
        "lowered plan %s onto recipe %s (%d steps, %d edges) with catalog %s",
        plan.plan_id,
        recipe.recipe_id,
        len(steps),
        len(edges),
        digest,
    )
    return LoweredRecipe(
        recipe=recipe,
        validation=validation,
        catalog_snapshot_digest=digest,
        plan_id=plan.plan_id,
        step_map=MappingProxyType(dict(step_map)),
        diagnostics=tuple(diagnostics),
    )
