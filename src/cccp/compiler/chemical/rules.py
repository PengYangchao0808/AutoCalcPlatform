"""The shipped ACP3 research-plan rulepack (``CORE_RULEPACK``).

This module is **declarative data plus the sentence explaining it** — no
compiler logic.  It answers, for the two frozen question types
(``path_connectivity``, ``activation_energy``), which ordered capability
requirements one required evidence type implies.

Design rules held here:

* One template per distinct scientific act; a rule's templates form a chain
  (each step depends on the previous one), and a template that needs another
  evidence type declares it through ``requires_evidence``.
* Generic rules (``question_type=None``) cover the evidence types whose science
  does not depend on the question type; the two energetic evidence types carry
  a question-specific rule so the barrier question and the path question ask
  for different comparisons.
* ``preferred_capability_ids`` are **advisory hints into the science capability
  catalog**, never a provider binding.  An empty tuple is deliberate: today's
  catalog (``cccp.calculation.capabilities``) declares no capability for an IRC
  integration, an analytic gradient or single-molecule thermochemistry, so the
  plan states the requirement and leaves the provider unresolved.  The test
  suite cross-checks every non-empty hint against the real catalog, so a hint
  can never drift into an invented id.
* No software name, native keyword, scheduler field, account, path or execution
  script appears anywhere in this data (§10.2 boundary).

Author: QCcalc Team
"""

from __future__ import annotations

import logging

from cccp.compiler.chemical.rulepack import Rule, Rulepack, StepTemplate

logger = logging.getLogger(__name__)

__all__ = [
    "CORE_RULE_ID",
    "CORE_RULEPACK",
    "CORE_RULEPACK_VERSION",
]

#: Stable identifier of the shipped rulepack (one authority per rule dataset).
CORE_RULE_ID = "rulepack.cccp.research_plan.core"

#: Monotonic version of the shipped rule *content*.  Bump on any template change.
CORE_RULEPACK_VERSION = "1"


# ── structural / geometric evidence (question-type agnostic) ─────────────────

_TRANSITION_STATE_GEOMETRY = StepTemplate(
    intent="locate the transition-state geometry on the mapped reaction coordinate",
    capability_description=(
        "a stationary-point search that returns one first-order saddle geometry on the "
        "mapped reaction coordinate"
    ),
    preferred_capability_ids=("geometry.optimize",),
    input_roles=("structure.reactant", "structure.product"),
    output_roles=("structure.transition_state",),
    quality_gates=("stationary_point_optimization_converged",),
)

_IMAGINARY_FREQUENCY = StepTemplate(
    intent="evaluate the vibrational spectrum at the candidate stationary point",
    capability_description=(
        "a Hessian-based frequency evaluation at a fixed geometry that reports the full "
        "mode list and the imaginary modes separately"
    ),
    preferred_capability_ids=("vibration.compute",),
    input_roles=("structure.transition_state",),
    output_roles=("product.vibrational_frequencies",),
    quality_gates=("single_imaginary_mode",),
    requires_evidence=("transition_state_geometry",),
)


def _irc_template(direction: str) -> StepTemplate:
    """Build the IRC template for *direction* (``forward`` / ``reverse``)."""
    return StepTemplate(
        intent=(
            f"trace the intrinsic reaction coordinate from the transition state towards "
            f"the {direction} endpoint"
        ),
        capability_description=(
            "an intrinsic-reaction-coordinate integration started along the sign-selected "
            "imaginary mode and followed to a declared endpoint"
        ),
        input_roles=("structure.transition_state", "product.vibrational_frequencies"),
        output_roles=(f"structure.endpoint_{direction}",),
        quality_gates=(
            "imaginary_mode_matches_reaction_coordinate",
            f"{direction}_endpoint_reached",
        ),
        requires_evidence=("transition_state_geometry", "imaginary_frequency"),
    )


_STATIONARY_POINT_GRADIENT = StepTemplate(
    intent="evaluate the energy gradient at each declared stationary point",
    capability_description=(
        "an energy-gradient evaluation at a fixed geometry that reports the residual "
        "gradient norm against the declared tolerance"
    ),
    input_roles=("structure.transition_state", "structure.endpoint_forward"),
    output_roles=("product.energy_gradients",),
    quality_gates=("stationary_point_gradient_within_tolerance",),
    requires_evidence=("transition_state_geometry",),
)

_PATH_ENDPOINTS = StepTemplate(
    intent="relax both declared path endpoints and record which species they are",
    capability_description=(
        "a geometry relaxation per declared endpoint returning a minimum together with the "
        "species it corresponds to"
    ),
    preferred_capability_ids=("geometry.optimize",),
    input_roles=("structure.reactant", "structure.product"),
    output_roles=("structure.endpoint_forward", "structure.endpoint_reverse"),
    quality_gates=("endpoint_optimization_converged",),
)

# ── energetic evidence (question-specific) ──────────────────────────────────

_ENERGY_DIFFERENCE_PATH = StepTemplate(
    intent=(
        "compare the endpoint and candidate transition-state energies so that the mapped "
        "path with the declared energy ordering can be distinguished"
    ),
    capability_description=(
        "an energy evaluation at fixed geometries whose results are comparable under the "
        "declared comparison envelope and reported in its energy unit"
    ),
    preferred_capability_ids=("electronic.energy",),
    input_roles=("structure.transition_state", "structure.endpoint_forward"),
    output_roles=("product.relative_energies",),
    quality_gates=("comparison_conditions_respected", "energy_units_consistent"),
    requires_evidence=("path_endpoints", "transition_state_geometry"),
    requires_electronic_state=True,
)

_ENERGY_DIFFERENCE_BARRIER = StepTemplate(
    intent=(
        "determine the activation energy as the comparable energy difference between the "
        "transition state and the declared reference endpoint"
    ),
    capability_description=(
        "an energy evaluation at fixed geometries whose results are comparable under the "
        "declared comparison envelope and reported in its energy unit"
    ),
    preferred_capability_ids=("electronic.energy",),
    input_roles=("structure.transition_state", "structure.endpoint_forward"),
    output_roles=("product.relative_energies",),
    quality_gates=("comparison_conditions_respected", "energy_units_consistent"),
    requires_evidence=("path_endpoints", "transition_state_geometry"),
    requires_electronic_state=True,
)

_THERMOCHEMISTRY_PATH = StepTemplate(
    intent=(
        "derive thermochemical corrections for the compared stationary points so the "
        "mapped path can be ranked under the declared conditions"
    ),
    capability_description=(
        "a thermochemical correction derived from existing frequency products under the "
        "declared temperature, pressure and standard state"
    ),
    input_roles=("product.vibrational_frequencies", "product.relative_energies"),
    output_roles=("product.thermochemistry",),
    quality_gates=("thermochemical_conditions_declared", "standard_state_consistent"),
    requires_evidence=("transition_state_geometry", "energy_difference"),
    requires_electronic_state=True,
)

_THERMOCHEMISTRY_BARRIER = StepTemplate(
    intent=(
        "derive thermochemical corrections for the transition state and the reference "
        "endpoint so the activation energy carries the declared conditions"
    ),
    capability_description=(
        "a thermochemical correction derived from existing frequency products under the "
        "declared temperature, pressure and standard state"
    ),
    input_roles=("product.vibrational_frequencies", "product.relative_energies"),
    output_roles=("product.thermochemistry",),
    quality_gates=("thermochemical_conditions_declared", "standard_state_consistent"),
    requires_evidence=("transition_state_geometry", "energy_difference"),
    requires_electronic_state=True,
)

#: The shipped rulepack: generic structural evidence + question-specific energetics.
CORE_RULEPACK = Rulepack(
    rule_id=CORE_RULE_ID,
    version=CORE_RULEPACK_VERSION,
    question_types=("path_connectivity", "activation_energy"),
    rules=(
        Rule(
            evidence_type="transition_state_geometry",
            templates=(_TRANSITION_STATE_GEOMETRY,),
        ),
        Rule(
            evidence_type="imaginary_frequency",
            templates=(_IMAGINARY_FREQUENCY,),
        ),
        Rule(evidence_type="irc_forward", templates=(_irc_template("forward"),)),
        Rule(evidence_type="irc_reverse", templates=(_irc_template("reverse"),)),
        Rule(
            evidence_type="stationary_point_gradient",
            templates=(_STATIONARY_POINT_GRADIENT,),
        ),
        Rule(evidence_type="path_endpoints", templates=(_PATH_ENDPOINTS,)),
        Rule(
            evidence_type="energy_difference",
            templates=(_ENERGY_DIFFERENCE_PATH,),
            question_type="path_connectivity",
        ),
        Rule(
            evidence_type="energy_difference",
            templates=(_ENERGY_DIFFERENCE_BARRIER,),
            question_type="activation_energy",
        ),
        Rule(
            evidence_type="thermochemistry",
            templates=(_THERMOCHEMISTRY_PATH,),
            question_type="path_connectivity",
        ),
        Rule(
            evidence_type="thermochemistry",
            templates=(_THERMOCHEMISTRY_BARRIER,),
            question_type="activation_energy",
        ),
    ),
)
