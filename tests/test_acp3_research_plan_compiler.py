"""ACP3 A-PR3 — Chemical Compiler: ``ResearchIR`` -> ``ResearchPlan``.

The suite pins six properties of the compiler:

1. **Determinism** — two compiles of the same IR with the same rulepack produce
   byte-identical canonical JSON, including across freshly decoded inputs and
   across processes with different ``PYTHONHASHSEED`` (no dict/frozenset-order
   dependence).
2. **Identity** — ``plan_id`` is the existing identity fingerprint of the plan
   body *excluding* itself, and it changes whenever a science field changes.
3. **Bounded DAG** — plan-local step ids are contiguous (``sp_1``..``sp_N``) and
   ``depends_on`` only references earlier declared steps.
4. **Refusal, not degradation** — every refusal path raises a typed
   ``CompilationRefused`` with a closed-set code; nothing is silently dropped.
5. **The §10.2 boundary** — no software name, no task kind, no scheduler/queue/
   account/path field and no execution script reaches the serialised plan.
6. **Honest unknowns** — an unknown electronic state stays an explicit
   unknown + diagnostic; it is never turned into a ``0``/``1`` value.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from cccp.analysis.identity import identity_fingerprint
from cccp.analysis.research._common import FORBIDDEN_PLATFORM_FIELDS
from cccp.analysis.research.question import (
    CLAIM_STATUSES,
    EVIDENCE_TYPES,
    ComparisonConditions,
    ElectronicStateRef,
    Question,
)
from cccp.chemistry.ir.codec import research_ir_from_json
from cccp.chemistry.ir.research import Hypothesis, ResearchIR, StoppingRule
from cccp.chemistry.ir.unknown import Unknown
from cccp.compiler.chemical import (
    COMPILER_VERSION,
    CORE_RULEPACK,
    REFUSAL_CODES,
    CapabilityRequirement,
    CompilationRefused,
    ResearchPlan,
    Rule,
    Rulepack,
    ScientificConstraints,
    StepTemplate,
    compile_research_plan,
    plan_body,
    research_plan_from_json,
    research_plan_to_json,
)
from cccp.compiler.chemical.diagnostics import (
    DIAGNOSTIC_ONLY_STEP,
    NO_STOPPING_RULES_DECLARED,
    UNKNOWN_ELECTRONIC_STATE_CARRIED,
)

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures" / "acp3" / "research_plan"

POSITIVE_CASES = ("path-connectivity", "activation-energy")
NEGATIVE_CASES = ("missing-required-evidence", "unknown-electronic-state")

#: Fields that would turn a plan into an executable/task description (§10.2 ban).
EXECUTION_FIELD_NAMES = frozenset(
    {
        "account",
        "argv",
        "command",
        "executable",
        "input_file",
        "job",
        "job_status",
        "maxcore",
        "mem",
        "native_keyword",
        "nproc",
        "output_dir",
        "queue",
        "route",
        "scheduler",
        "script",
        "software",
        "task_kind",
        "walltime",
        "work_dir",
    }
)

_SOFTWARE_NAME = re.compile(r"orca|xtb|crest|gaussian", re.IGNORECASE)


# ── helpers ─────────────────────────────────────────────────────────────────


def _conditions(method: str = "wB97X-D4/def2-TZVP") -> ComparisonConditions:
    return ComparisonConditions(
        method=method,
        electronic_state=ElectronicStateRef(
            charge=1, multiplicity=2, state_id="state.test.doublet.cation"
        ),
        temperature_k=298.15,
        pressure_pa=101325.0,
        standard_state="1_bar_ideal_gas",
        reference_state="reference.test.adduct",
        energy_unit="kcal_per_mol",
        compatibility_requirements=("same_method", "same_electronic_state"),
        unknown_fields=(),
    )


def _question(
    *,
    question_type: str = "path_connectivity",
    evidence: tuple[str, ...] = ("transition_state_geometry",),
    hypothesis_refs: tuple[str, ...] = ("hypothesis.test.one",),
    method: str = "wB97X-D4/def2-TZVP",
) -> Question:
    return Question(
        question_id="question.test.v1",
        question_type=question_type,
        hypothesis_refs=hypothesis_refs,
        required_evidence_types=evidence,
        comparison_conditions=_conditions(method),
        claim_status_vocabulary=CLAIM_STATUSES,
    )


def _ir(
    *,
    question: Question | None = None,
    evidence: tuple[str, ...] = ("transition_state_geometry",),
    hypotheses: tuple[Hypothesis, ...] | None = None,
    state: ElectronicStateRef | Unknown | None = None,
    stopping_rules: tuple[StoppingRule, ...] | None = None,
    revision: int = 1,
) -> ResearchIR:
    method = "wB97X-D4/def2-TZVP"
    resolved_question = question or _question(evidence=evidence, method=method)
    resolved_hypotheses = (
        (Hypothesis(hypothesis_id="hypothesis.test.one", statement="a test hypothesis"),)
        if hypotheses is None
        else hypotheses
    )
    return ResearchIR(
        question=resolved_question,
        competing_hypotheses=resolved_hypotheses,
        required_evidence_types=evidence,
        comparison_conditions=resolved_question.comparison_conditions,
        electronic_state=(
            ElectronicStateRef(charge=1, multiplicity=2, state_id="state.test.doublet.cation")
            if state is None
            else state
        ),
        stopping_rules=(
            (
                StoppingRule(
                    rule_id="rule.test.stop",
                    condition="the declared decision threshold is reached",
                    action="stop_collection",
                ),
            )
            if stopping_rules is None
            else stopping_rules
        ),
        revision=revision,
    )


def _fixture_text(name: str, filename: str) -> str:
    return (FIXTURES / name / filename).read_text(encoding="utf-8")


def _walk(value: Any, path: str = "") -> list[tuple[str, str]]:
    """Return ``(key, path)`` pairs for every mapping key in *value*."""
    found: list[tuple[str, str]] = []
    if isinstance(value, dict):
        for key, item in value.items():
            found.append((key, f"{path}.{key}" if path else key))
            found.extend(_walk(item, f"{path}.{key}" if path else key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            found.extend(_walk(item, f"{path}[{index}]"))
    return found


# ── rulepack ────────────────────────────────────────────────────────────────


def test_core_rulepack_covers_every_evidence_type() -> None:
    resolved = set(CORE_RULEPACK.covered_evidence_types("path_connectivity"))
    assert resolved == set(EVIDENCE_TYPES)
    resolved_barrier = set(CORE_RULEPACK.covered_evidence_types("activation_energy"))
    assert resolved_barrier == set(EVIDENCE_TYPES)


def test_core_rulepack_declares_both_frozen_question_types() -> None:
    assert CORE_RULEPACK.question_types == ("path_connectivity", "activation_energy")
    assert CORE_RULEPACK.rule_id == "rulepack.cccp.research_plan.core"


def test_core_rulepack_is_the_generic_fallback_plus_question_specific_rules() -> None:
    generic = [rule for rule in CORE_RULEPACK.rules if rule.is_generic]
    specific = [rule for rule in CORE_RULEPACK.rules if not rule.is_generic]
    assert {rule.evidence_type for rule in generic} == {
        "transition_state_geometry",
        "imaginary_frequency",
        "irc_forward",
        "irc_reverse",
        "stationary_point_gradient",
        "path_endpoints",
    }
    assert {(rule.question_type, rule.evidence_type) for rule in specific} == {
        ("path_connectivity", "energy_difference"),
        ("path_connectivity", "thermochemistry"),
        ("activation_energy", "energy_difference"),
        ("activation_energy", "thermochemistry"),
    }
    # an exact rule wins over the generic fallback
    barrier = CORE_RULEPACK.resolve("activation_energy", "energy_difference")
    assert barrier is not None and barrier.question_type == "activation_energy"
    generic_rule = CORE_RULEPACK.resolve("path_connectivity", "irc_forward")
    assert generic_rule is not None and generic_rule.is_generic


def test_rulepack_capability_hints_come_from_the_real_catalog() -> None:
    """No invented capability id: every hint exists in the CCCP catalog."""
    from cccp.calculation.capabilities import BUILTIN_CAPABILITY_IDS, DOMAIN_CAPABILITY_IDS

    catalog = set(BUILTIN_CAPABILITY_IDS) | set(DOMAIN_CAPABILITY_IDS)
    hints = {
        capability_id
        for rule in CORE_RULEPACK.rules
        for template in rule.templates
        for capability_id in template.preferred_capability_ids
    }
    assert hints, "the shipped rulepack must declare at least one advisory hint"
    assert hints <= catalog, f"invented capability ids: {sorted(hints - catalog)}"


def test_rulepack_rejects_duplicate_rules() -> None:
    template = StepTemplate(intent="do the thing", capability_description="a capability")
    with pytest.raises(ValueError, match="duplicate rule"):
        Rulepack(
            rule_id="rulepack.test.dupe",
            version="1",
            question_types=("path_connectivity",),
            rules=(
                Rule(evidence_type="path_endpoints", templates=(template,)),
                Rule(evidence_type="path_endpoints", templates=(template,)),
            ),
        )


def test_rulepack_rejects_prerequisite_cycles() -> None:
    first = StepTemplate(
        intent="first",
        capability_description="a capability",
        requires_evidence=("irc_reverse",),
    )
    second = StepTemplate(
        intent="second",
        capability_description="a capability",
        requires_evidence=("irc_forward",),
    )
    with pytest.raises(ValueError, match="cycle"):
        Rulepack(
            rule_id="rulepack.test.cycle",
            version="1",
            question_types=("path_connectivity",),
            rules=(
                Rule(evidence_type="irc_forward", templates=(first,)),
                Rule(evidence_type="irc_reverse", templates=(second,)),
            ),
        )


# ── determinism ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_positive_fixture_compiles_to_the_stored_plan_bytes(case: str) -> None:
    ir = research_ir_from_json(_fixture_text("positive", f"{case}.research-ir.json"))
    plan = compile_research_plan(ir)
    expected = _fixture_text("positive", f"{case}.plan.json")
    assert research_plan_to_json(plan) == expected, (
        f"{case}: the compiled plan is not byte-identical to the stored fixture"
    )


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_compile_is_deterministic_within_a_process(case: str) -> None:
    ir = research_ir_from_json(_fixture_text("positive", f"{case}.research-ir.json"))
    first = research_plan_to_json(compile_research_plan(ir))
    second = research_plan_to_json(compile_research_plan(ir))
    assert first == second
    assert hashlib.sha256(first.encode()).hexdigest() == hashlib.sha256(second.encode()).hexdigest()


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_compile_is_deterministic_across_fresh_decodes(case: str) -> None:
    """Two independent decodes of the fixture bytes compile to the same bytes."""
    text = _fixture_text("positive", f"{case}.research-ir.json")
    outputs = [
        research_plan_to_json(compile_research_plan(research_ir_from_json(text))) for _ in range(2)
    ]
    assert outputs[0] == outputs[1]


def test_compile_does_not_depend_on_the_hash_seed() -> None:
    """A fresh interpreter with a different PYTHONHASHSEED yields the same plan."""
    fixture = FIXTURES / "positive" / "activation-energy.research-ir.json"
    code = (
        "import hashlib, sys\n"
        "from pathlib import Path\n"
        "from cccp.chemistry.ir.codec import research_ir_from_json\n"
        "from cccp.compiler.chemical import compile_research_plan, research_plan_to_json\n"
        "text = Path(sys.argv[1]).read_text(encoding='utf-8')\n"
        "plan = compile_research_plan(research_ir_from_json(text))\n"
        "sys.stdout.write(hashlib.sha256(research_plan_to_json(plan).encode()).hexdigest())\n"
    )
    digests = []
    for seed in ("1", "4242"):
        env = dict(os.environ)
        env["PYTHONPATH"] = str(REPO / "src")
        env["PYTHONHASHSEED"] = seed
        completed = subprocess.run(
            [sys.executable, "-c", code, str(fixture)],
            capture_output=True,
            text=True,
            env=env,
            cwd=str(REPO),
            check=False,
        )
        assert completed.returncode == 0, completed.stderr
        digests.append(completed.stdout.strip())
    assert digests[0] == digests[1] != ""
    assert (
        digests[0]
        == hashlib.sha256(
            _fixture_text("positive", "activation-energy.plan.json").encode()
        ).hexdigest()
    )


# ── identity ────────────────────────────────────────────────────────────────


def test_plan_id_is_the_fingerprint_of_the_plan_body() -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", "path-connectivity.research-ir.json"))
    )
    body = plan_body(plan)
    assert "plan_id" not in body
    assert plan.plan_id == identity_fingerprint(body)


def test_plan_id_changes_when_a_science_field_changes() -> None:
    base = compile_research_plan(_ir())
    variants = {
        "method": compile_research_plan(_ir(question=_question(method="CAM-B3LYP-D4/def2-TZVP"))),
        "evidence": compile_research_plan(_ir(evidence=("path_endpoints",))),
        "revision": compile_research_plan(_ir(revision=9)),
        "state": compile_research_plan(_ir(state=Unknown("not_specified"))),
        "no_stopping_rule": compile_research_plan(_ir(stopping_rules=())),
    }
    ids = {base.plan_id} | {plan.plan_id for plan in variants.values()}
    assert len(ids) == len(variants) + 1, f"plan ids collided: {ids}"


def test_ir_ref_points_at_the_compiled_revision() -> None:
    ir = _ir(revision=7)
    plan = compile_research_plan(ir)
    assert plan.ir_ref.revision == 7
    assert plan.ir_ref.kind == "research_ir"
    assert plan.ir_ref.ir_digest.startswith("v2:")
    assert plan.compiler_version == COMPILER_VERSION
    assert plan.rulepack.rule_id == CORE_RULEPACK.rule_id
    assert plan.rulepack.version == CORE_RULEPACK.version


# ── bounded plan DAG ────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_step_ids_are_contiguous(case: str) -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", f"{case}.research-ir.json"))
    )
    assert [step.step_id for step in plan.steps] == [
        f"sp_{index}" for index in range(1, len(plan.steps) + 1)
    ]


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_depends_on_references_only_earlier_steps(case: str) -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", f"{case}.research-ir.json"))
    )
    seen: list[str] = []
    for step in plan.steps:
        assert set(step.depends_on) <= set(seen), f"{step.step_id}: forward dependency"
        assert step.step_id not in step.depends_on
        seen.append(step.step_id)
    assert any(step.depends_on for step in plan.steps), "expected at least one chained step"


def test_irc_step_depends_on_the_transition_state_and_frequency_steps() -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", "path-connectivity.research-ir.json"))
    )
    outputs = {step.step_id: step.output_roles for step in plan.steps}
    irc = next(step for step in plan.steps if "structure.endpoint_forward" in step.output_roles)
    dependency_outputs = {role for step_id in irc.depends_on for role in outputs[step_id]}
    assert "structure.transition_state" in dependency_outputs
    assert "product.vibrational_frequencies" in dependency_outputs


# ── §10.2 boundary ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_serialised_plan_carries_no_platform_or_execution_field(case: str) -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", f"{case}.research-ir.json"))
    )
    payload = json.loads(research_plan_to_json(plan))
    for key, path in _walk(payload):
        assert key not in FORBIDDEN_PLATFORM_FIELDS, f"platform field {key!r} at {path}"
        assert key not in EXECUTION_FIELD_NAMES, f"execution field {key!r} at {path}"


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_serialised_plan_names_no_software_binary(case: str) -> None:
    text = _fixture_text("positive", f"{case}.plan.json")
    match = _SOFTWARE_NAME.search(text)
    assert match is None, f"software name leaked into the plan: {match.group(0)!r}"


def test_capability_hints_are_capability_classes_not_binaries() -> None:
    plan = compile_research_plan(_ir(evidence=("transition_state_geometry", "path_endpoints")))
    for step in plan.steps:
        for capability_id in step.capability_requirement.preferred_capability_ids:
            assert re.fullmatch(r"[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+", capability_id)
    assert all(step.capability_requirement.description for step in plan.steps)


def test_compiler_never_emits_a_recipe() -> None:
    """A-PR4 owns the lowering; the compiler must not reach the recipe layer."""
    import cccp.compiler.chemical as chemical_module

    assert not hasattr(chemical_module, "compile_from_reaction")
    assert not hasattr(chemical_module, "compile_recipe")
    plan = compile_research_plan(_ir())
    assert not hasattr(plan, "recipe_id")
    assert not hasattr(plan, "edges")


# ── refusals ────────────────────────────────────────────────────────────────


def test_refusal_codes_are_closed() -> None:
    assert REFUSAL_CODES == (
        "unsupported_question_type",
        "missing_required_evidence",
        "competition_unresolved",
        "unknown_electronic_state",
        "no_rule_for_evidence",
    )
    with pytest.raises(ValueError, match="not one of"):
        CompilationRefused("not_a_code", "message", where="somewhere")


def test_missing_required_evidence_refusal_fixture() -> None:
    ir = research_ir_from_json(
        _fixture_text("negative", "missing-required-evidence.research-ir.json")
    )
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir)
    refusal = caught.value
    expected = json.loads(_fixture_text("negative", "missing-required-evidence.refusal.json"))
    assert refusal.code == "missing_required_evidence"
    assert refusal.to_dict() == expected
    assert refusal.code in REFUSAL_CODES


def test_unknown_electronic_state_refusal_fixture() -> None:
    ir = research_ir_from_json(
        _fixture_text("negative", "unknown-electronic-state.research-ir.json")
    )
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir)
    refusal = caught.value
    expected = json.loads(_fixture_text("negative", "unknown-electronic-state.refusal.json"))
    assert refusal.code == "unknown_electronic_state"
    assert refusal.to_dict() == expected


def test_study_may_not_require_less_evidence_than_its_question() -> None:
    question = _question(evidence=("transition_state_geometry", "path_endpoints"))
    ir = _ir(question=question, evidence=("transition_state_geometry",))
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir)
    assert caught.value.code == "missing_required_evidence"
    assert dict(caught.value.context)["question_requires"] == "path_endpoints"


def test_empty_required_evidence_is_refused() -> None:
    question = _question(evidence=("transition_state_geometry",))
    ir = ResearchIR(
        question=question,
        competing_hypotheses=(Hypothesis("hypothesis.test.one", "a test hypothesis"),),
        required_evidence_types=(),
        comparison_conditions=question.comparison_conditions,
        electronic_state=ElectronicStateRef(charge=0, multiplicity=1),
        revision=1,
    )
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir)
    assert caught.value.code == "missing_required_evidence"
    assert caught.value.where == "required_evidence_types"


def test_competition_unresolved_is_refused() -> None:
    question = _question(
        evidence=("transition_state_geometry",),
        hypothesis_refs=("hypothesis.test.missing",),
    )
    ir = _ir(question=question)
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir)
    assert caught.value.code == "competition_unresolved"
    assert "hypothesis.test.missing" in dict(caught.value.context)["undeclared_hypotheses"]


def test_no_rule_for_evidence_is_refused() -> None:
    template = StepTemplate(intent="collect geometry", capability_description="a capability")
    restricted = Rulepack(
        rule_id="rulepack.test.partial",
        version="1",
        question_types=("path_connectivity",),
        rules=(Rule(evidence_type="transition_state_geometry", templates=(template,)),),
    )
    ir = _ir(evidence=("transition_state_geometry", "imaginary_frequency"))
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(ir, rulepack=restricted)
    assert caught.value.code == "no_rule_for_evidence"
    assert dict(caught.value.context)["evidence_type"] == "imaginary_frequency"


def test_unsupported_question_type_is_refused() -> None:
    template = StepTemplate(intent="collect geometry", capability_description="a capability")
    barrier_only = Rulepack(
        rule_id="rulepack.test.barrier_only",
        version="1",
        question_types=("activation_energy",),
        rules=(Rule(evidence_type="transition_state_geometry", templates=(template,)),),
    )
    with pytest.raises(CompilationRefused) as caught:
        compile_research_plan(_ir(), rulepack=barrier_only)
    assert caught.value.code == "unsupported_question_type"
    assert dict(caught.value.context)["question_type"] == "path_connectivity"


def test_compile_rejects_a_non_research_ir() -> None:
    from cccp.chemistry.ir.reaction import Participant, ReactionIR

    reaction = ReactionIR(
        participants=(
            Participant(species_ref="species.test.reactant", role="reactant", stoichiometry=1),
            Participant(species_ref="species.test.product", role="product", stoichiometry=1),
        )
    )
    with pytest.raises(TypeError, match="ResearchIR"):
        compile_research_plan(object())  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="ResearchIR"):
        compile_research_plan(reaction)  # type: ignore[arg-type]


# ── honest unknowns and diagnostics ────────────────────────────────────────


def test_unknown_state_surfaces_as_a_diagnostic_not_as_a_number() -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", "path-connectivity.research-ir.json"))
    )
    payload = json.loads(research_plan_to_json(plan))
    for step in payload["steps"]:
        constraints = step["scientific_constraints"]
        assert constraints["electronic_state"] is None, (
            "an unknown electronic state must stay null, never a 0/1 substitution"
        )
        assert constraints["unknown_state_reason"] == "not_specified"
        assert step["diagnostic_only"] is True
    codes = [record["code"] for record in payload["diagnostics"]]
    assert UNKNOWN_ELECTRONIC_STATE_CARRIED in codes
    assert DIAGNOSTIC_ONLY_STEP in codes
    assert all(
        record["severity"] in {"error", "warning", "info"} for record in payload["diagnostics"]
    )


def test_concrete_state_is_carried_into_every_step() -> None:
    plan = compile_research_plan(
        research_ir_from_json(_fixture_text("positive", "activation-energy.research-ir.json"))
    )
    for step in plan.steps:
        constraints = step.scientific_constraints
        assert isinstance(constraints, ScientificConstraints)
        assert constraints.electronic_state is not None
        assert constraints.electronic_state.multiplicity == 1
        assert constraints.unknown_state_reason is None
        assert step.diagnostic_only is False


def test_no_stopping_rules_emits_a_warning() -> None:
    plan = compile_research_plan(_ir(stopping_rules=()))
    codes = [record["code"] for record in plan.diagnostics]
    assert NO_STOPPING_RULES_DECLARED in codes


def test_plan_carries_the_studys_stopping_rules_verbatim() -> None:
    rules = (
        StoppingRule(rule_id="rule.test.one", condition="two inconclusive runs", action="escalate"),
    )
    plan = compile_research_plan(_ir(stopping_rules=rules))
    assert plan.stopping_rules == rules
    payload = json.loads(research_plan_to_json(plan))
    assert payload["stopping_rules"] == [
        {
            "action": "escalate",
            "condition": "two inconclusive runs",
            "rule_id": "rule.test.one",
        }
    ]


# ── codec ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_plan_round_trips_through_the_codec(case: str) -> None:
    text = _fixture_text("positive", f"{case}.plan.json")
    plan = research_plan_from_json(text)
    assert isinstance(plan, ResearchPlan)
    assert research_plan_to_json(plan) == text


def test_codec_rejects_a_tampered_plan_id() -> None:
    payload = json.loads(_fixture_text("positive", "path-connectivity.plan.json"))
    payload["plan_id"] = "v2:" + "0" * 32
    with pytest.raises(ValueError, match="plan_id"):
        research_plan_from_json(json.dumps(payload))


def test_codec_rejects_an_unknown_field() -> None:
    payload = json.loads(_fixture_text("positive", "path-connectivity.plan.json"))
    payload["execution_script"] = "run.sh"
    with pytest.raises(ValueError, match="unknown field"):
        research_plan_from_json(json.dumps(payload))


def test_codec_rejects_a_platform_field_anywhere() -> None:
    payload = json.loads(_fixture_text("positive", "path-connectivity.plan.json"))
    payload["steps"][0]["scientific_constraints"]["queue"] = "normal"
    with pytest.raises(ValueError, match="forbidden platform"):
        research_plan_from_json(json.dumps(payload))


def test_codec_rejects_an_unknown_schema_major() -> None:
    payload = json.loads(_fixture_text("positive", "path-connectivity.plan.json"))
    payload["schema_version"] = 2
    with pytest.raises(ValueError, match="schema_version"):
        research_plan_from_json(json.dumps(payload))


def test_dataclass_rejects_a_non_contiguous_step_id() -> None:
    plan = research_plan_from_json(_fixture_text("positive", "activation-energy.plan.json"))
    steps = list(plan.steps)
    steps[0] = type(steps[0])(
        step_id="sp_9",
        intent=steps[0].intent,
        capability_requirement=steps[0].capability_requirement,
        scientific_constraints=steps[0].scientific_constraints,
        input_roles=steps[0].input_roles,
        output_roles=steps[0].output_roles,
    )
    with pytest.raises(ValueError, match="step_id"):
        ResearchPlan(
            plan_id=plan.plan_id,
            ir_ref=plan.ir_ref,
            compiler_version=plan.compiler_version,
            rulepack=plan.rulepack,
            steps=tuple(steps),
            required_evidence_types=plan.required_evidence_types,
            stopping_rules=plan.stopping_rules,
            diagnostics=plan.diagnostics,
        )


def test_capability_requirement_requires_a_description() -> None:
    with pytest.raises(ValueError):
        CapabilityRequirement(description="")
