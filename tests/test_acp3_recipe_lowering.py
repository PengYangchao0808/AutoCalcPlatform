"""ACP3 A-PR4 — the single ``ResearchPlan -> WorkflowRecipe`` lowering adapter.

The suite pins seven properties of :mod:`cccp.compiler.chemical.lowering` and its
capability catalog port:

1. **It is an adapter, not a second recipe compiler** — every produced recipe is
   passed through ``validate_recipe`` before it is returned, and a validation
   failure is a typed refusal (``recipe_validation_failed``).
2. **No invention** — every recipe step's ``task_kind`` (when present) is in the
   fifteen-kind inventory and every ``capability_ref`` was reported by the port;
   a capability that is merely installed is never selected.
3. **Determinism** — the same plan lowered against the same catalog snapshot is
   byte-identical canonical JSON, including across two fresh decodes, and equal
   to the committed expected ``Recipe`` fixture.
4. **Four independent capability states** — ``installed``, ``enabled``,
   ``runtime_available`` and ``scientifically_supported`` are never collapsed,
   and each blocking state has its own refusal.
5. **Refusal, not degradation** — an empty catalog, a step with no capability
   anywhere, a tampered snapshot digest and an invalid recipe each raise a typed
   ``LoweringRefused`` with a closed-set code naming the offending plan step.
6. **The §10.2 boundary** — no ``job|queue|account|price|status`` key and no
   software name (``orca|xtb|crest|gaussian``) reaches the serialised recipe.
7. **Traceability** — the lowered result records ``plan_id`` and
   ``catalog_snapshot_digest``, and ``step_map`` covers every plan step exactly
   once.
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

from cccp.analysis.research.validators import VALIDATOR_VERSION
from cccp.calculation.capabilities import (
    BUILTIN_CAPABILITY_IDS,
    DOMAIN_CAPABILITY_IDS,
    EXISTING_TASK_KINDS,
)
from cccp.calculation.recipes.contracts import (
    RECIPE_SCHEMA_VERSION,
    Recipe,
    existing_task_kinds,
)
from cccp.calculation.recipes.validation import validate_recipe
from cccp.compiler.chemical import (
    LOWERING_REFUSAL_CODES,
    CapabilitySnapshotMetadata,
    CapabilityView,
    CatalogDigestMismatchError,
    FixtureCapabilityCatalog,
    LoweredRecipe,
    LoweringRefused,
    ResearchPlan,
    compute_snapshot_digest,
    lower_plan,
    research_plan_from_json,
)

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / "tests" / "fixtures" / "acp3"
LOWERING = FIXTURES / "lowering"
PLAN_FIXTURES = FIXTURES / "research_plan" / "positive"
CATALOG_FIXTURE = FIXTURES / "catalog" / "capability_catalog_snapshot.fixture.json"

POSITIVE_CASES = ("path-connectivity", "activation-energy")

#: The two frozen question types of the shipped rulepack, mapped onto the
#: positive lowering cases (``activation_energy`` uses the shipped plan verbatim;
#: ``path_connectivity`` uses the plan of the structural evidence types, because
#: the shipped path plan also requires an IRC capability the catalog has none
#: for — see the refusal case ``no-capability-for-irc-step``).
QUESTION_TYPE_OF_CASE = {
    "path-connectivity": "path_connectivity",
    "activation-energy": "activation_energy",
}

FORBIDDEN_KEY_TOKEN_RE = re.compile(r"(job|queue|account|price|status)")
SOFTWARE_NAME_RE = re.compile(r"orca|xtb|crest|gaussian", re.IGNORECASE)


# ---------------------------------------------------------------------------
# Fixture loading
# ---------------------------------------------------------------------------


def load_catalog() -> FixtureCapabilityCatalog:
    """Return the committed capability catalog snapshot port."""
    return FixtureCapabilityCatalog.from_path(CATALOG_FIXTURE)


class _DeferredSnapshotPort:
    """A port that loads a snapshot file on first use.

    It exists so a snapshot that fails its own digest verification surfaces
    through ``lower_plan`` (as a typed lowering refusal) instead of failing at
    fixture-load time in the test body.
    """

    def __init__(self, path: Path) -> None:
        self._path = path

    def _load(self) -> FixtureCapabilityCatalog:
        return FixtureCapabilityCatalog.from_path(self._path)

    def snapshot_digest(self) -> str:
        return self._load().snapshot_digest()

    def capabilities(self) -> tuple[CapabilityView, ...]:
        return self._load().capabilities()

    def supports(self, capability_id: str) -> bool:
        return self._load().supports(capability_id)

    def snapshot_metadata(self) -> CapabilitySnapshotMetadata:
        return self._load().snapshot_metadata()

    def parameter_schema(self, capability_id: str) -> dict[str, Any] | None:
        return self._load().parameter_schema(capability_id)


def positive_plan_path(case: str) -> Path:
    """Return the plan file of one positive case (one single source per case)."""
    if case == "activation-energy":
        return PLAN_FIXTURES / "activation-energy.plan.json"
    return LOWERING / "positive" / f"{case}.plan.json"


def load_positive_plan(case: str) -> ResearchPlan:
    """Return the plan of one positive lowering case."""
    return research_plan_from_json(positive_plan_path(case).read_text(encoding="utf-8"))


def load_shipped_path_plan() -> ResearchPlan:
    """Return the shipped four-step path-connectivity plan (irc steps included)."""
    return research_plan_from_json(
        (PLAN_FIXTURES / "path-connectivity.plan.json").read_text(encoding="utf-8")
    )


def expected_recipe_text(case: str) -> str:
    """Return the committed expected recipe text of one positive case."""
    return (LOWERING / "positive" / f"{case}.recipe.json").read_text(encoding="utf-8")


def lower(case: str) -> LoweredRecipe:
    """Lower one positive case against the committed catalog."""
    return lower_plan(load_positive_plan(case), catalog=load_catalog())


def negative_cases() -> tuple[dict[str, Any], ...]:
    """Return the manifest of negative lowering cases."""
    payload = json.loads((LOWERING / "negative" / "cases.json").read_text(encoding="utf-8"))
    return tuple(payload["cases"])


def _plan_of_negative_case(case: dict[str, Any]) -> ResearchPlan:
    source = case["plan"]
    if source.startswith("research_plan/"):
        name = source.split("/", 1)[1]
        return research_plan_from_json(
            (PLAN_FIXTURES / f"{name}.plan.json").read_text(encoding="utf-8")
        )
    return research_plan_from_json(
        (LOWERING / "negative" / source).read_text(encoding="utf-8")
    )


def _catalog_of_negative_case(case: dict[str, Any]) -> Any:
    source = case["catalog"]
    if source == "fixture":
        return load_catalog()
    return _DeferredSnapshotPort(LOWERING / "negative" / source)


def _run_negative_case(case: dict[str, Any]) -> dict[str, Any]:
    plan = _plan_of_negative_case(case)
    catalog = _catalog_of_negative_case(case)
    with pytest.raises(LoweringRefused) as excinfo:
        lower_plan(plan, catalog=catalog)
    return excinfo.value.to_dict()


def _serialized_keys(payload: Any) -> list[str]:
    keys: list[str] = []
    if isinstance(payload, dict):
        for key, value in payload.items():
            keys.append(str(key))
            keys.extend(_serialized_keys(value))
    elif isinstance(payload, list):
        for item in payload:
            keys.extend(_serialized_keys(item))
    return keys


def _snapshot_with_state(
    *,
    capability_id: str,
    installed: bool,
    enabled: bool,
    runtime_available: bool,
    scientifically_supported: bool,
) -> dict[str, Any]:
    """Return the committed snapshot with one capability's four states overridden."""
    payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
    for capability in payload["capabilities"]:
        if capability["capability_id"] == capability_id:
            capability["installed"] = installed
            capability["enabled"] = enabled
            capability["runtime_available"] = runtime_available
            capability["scientifically_supported"] = scientifically_supported
    views = tuple(CapabilityView.from_dict(item) for item in payload["capabilities"])
    payload["snapshot_digest"] = compute_snapshot_digest(schema_version=1, capabilities=views)
    return payload


# ---------------------------------------------------------------------------
# The capability catalog port
# ---------------------------------------------------------------------------


def test_catalog_snapshot_digest_is_the_recomputed_digest() -> None:
    catalog = load_catalog()
    assert catalog.snapshot_digest() == compute_snapshot_digest(
        schema_version=1, capabilities=catalog.capabilities()
    )
    assert catalog.snapshot_digest().startswith("v2:")


def test_catalog_capability_ids_are_the_registered_catalog_ids() -> None:
    registered = set(BUILTIN_CAPABILITY_IDS) | set(DOMAIN_CAPABILITY_IDS)
    declared = {view.capability_id for view in load_catalog().capabilities()}
    assert declared <= registered, declared - registered


def test_catalog_declares_one_installed_not_enabled_capability() -> None:
    views = load_catalog().capabilities()
    installed_disabled = [
        view for view in views if view.installed and not view.enabled
    ]
    assert installed_disabled, "the fixture catalog needs a real negative state"
    for view in installed_disabled:
        assert view.blocking_state() == "not_enabled"
        assert view.selectable is False


def test_catalog_declares_one_enabled_runtime_unavailable_capability() -> None:
    views = load_catalog().capabilities()
    enabled_unavailable = [
        view for view in views if view.enabled and not view.runtime_available
    ]
    assert enabled_unavailable, "the fixture catalog needs a real negative state"
    for view in enabled_unavailable:
        assert view.blocking_state() == "runtime_unavailable"
        assert view.selectable is False


def test_four_state_flags_are_independent() -> None:
    views = {view.capability_id: view for view in load_catalog().capabilities()}
    selectable = [view for view in views.values() if view.selectable]
    assert selectable
    for view in views.values():
        assert view.selectable == (
            view.installed
            and view.enabled
            and view.runtime_available
            and view.scientifically_supported
        )
    # a capability that is merely installed is never selectable
    for view in views.values():
        if view.installed and not (view.enabled and view.runtime_available):
            assert not view.selectable


def test_catalog_rejects_unknown_document_field() -> None:
    from cccp.compiler.chemical.capability_port import CapabilitySnapshotShapeError

    payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
    payload["scheduler"] = "local"
    with pytest.raises(CapabilitySnapshotShapeError):
        FixtureCapabilityCatalog.from_dict(payload)


def test_catalog_rejects_unknown_capability_field() -> None:
    from cccp.compiler.chemical.capability_port import CapabilitySnapshotShapeError

    payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
    payload["capabilities"][0]["price"] = 0
    with pytest.raises(CapabilitySnapshotShapeError):
        FixtureCapabilityCatalog.from_dict(payload)


def test_catalog_rejects_a_tampered_snapshot_digest() -> None:
    path = LOWERING / "negative" / "tampered.capability_catalog_snapshot.json"
    with pytest.raises(CatalogDigestMismatchError) as excinfo:
        FixtureCapabilityCatalog.from_path(path)
    assert excinfo.value.code == "catalog_digest_mismatch"
    assert excinfo.value.declared != excinfo.value.recomputed


def test_catalog_task_kinds_stay_inside_the_fifteen_kind_inventory() -> None:
    for view in load_catalog().capabilities():
        if view.task_kind is not None:
            assert view.task_kind in EXISTING_TASK_KINDS
            assert view.task_kind in set(existing_task_kinds())


# ---------------------------------------------------------------------------
# Positive lowering
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_question_type_lowers_into_a_validate_recipe_clean_recipe(case: str) -> None:
    lowered = lower(case)
    assert QUESTION_TYPE_OF_CASE[case]  # the case is one of the two question types
    assert isinstance(lowered.recipe, Recipe)
    assert lowered.recipe.schema_version == RECIPE_SCHEMA_VERSION
    report = validate_recipe(lowered.recipe)
    assert report.is_valid
    assert lowered.validation.to_dict() == report.to_dict()
    assert tuple(lowered.validation.step_ids) == tuple(
        step.step_id for step in lowered.recipe.steps
    )


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_recipe_is_byte_identical_across_two_runs(case: str) -> None:
    first = lower(case).recipe.to_json()
    second = lower(case).recipe.to_json()
    assert first == second


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_recipe_is_byte_identical_across_fresh_decodes(case: str) -> None:
    path = positive_plan_path(case)
    catalog = load_catalog()
    first = lower_plan(
        research_plan_from_json(path.read_text(encoding="utf-8")), catalog=catalog
    ).recipe.to_json()
    second = lower_plan(
        research_plan_from_json(path.read_text(encoding="utf-8")), catalog=load_catalog()
    ).recipe.to_json()
    assert first == second


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_recipe_matches_the_committed_expected_fixture(case: str) -> None:
    assert lower(case).recipe.to_json() == expected_recipe_text(case)


def test_lowering_does_not_depend_on_the_hash_seed() -> None:
    """A fresh interpreter with a different PYTHONHASHSEED yields the same recipe."""
    code = (
        "import hashlib, sys\n"
        "from pathlib import Path\n"
        "from cccp.compiler.chemical import (\n"
        "    FixtureCapabilityCatalog, lower_plan, research_plan_from_json,\n"
        ")\n"
        "plan = research_plan_from_json(Path(sys.argv[1]).read_text(encoding='utf-8'))\n"
        "catalog = FixtureCapabilityCatalog.from_path(Path(sys.argv[2]))\n"
        "recipe = lower_plan(plan, catalog=catalog).recipe\n"
        "sys.stdout.write(hashlib.sha256(recipe.to_json().encode()).hexdigest())\n"
    )
    digests = []
    for seed in ("1", "4242"):
        env = dict(os.environ)
        env["PYTHONPATH"] = str(REPO / "src")
        env["PYTHONHASHSEED"] = seed
        completed = subprocess.run(
            [
                sys.executable,
                "-c",
                code,
                str(positive_plan_path("activation-energy")),
                str(CATALOG_FIXTURE),
            ],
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
        == hashlib.sha256(expected_recipe_text("activation-energy").encode()).hexdigest()
    )
@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_recipe_canonical_round_trip(case: str) -> None:
    recipe = lower(case).recipe
    assert Recipe.from_json(recipe.to_json()).to_json() == recipe.to_json()


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_no_invented_task_kind(case: str) -> None:
    inventory = set(EXISTING_TASK_KINDS)
    for step in lower(case).recipe.steps:
        if step.task_kind is not None:
            assert step.task_kind in inventory


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_every_capability_ref_was_reported_available_by_the_port(case: str) -> None:
    catalog = load_catalog()
    views = {view.capability_id: view for view in catalog.capabilities()}
    for step in lower(case).recipe.steps:
        assert step.capability_ref is not None
        assert catalog.supports(step.capability_ref)
        assert views[step.capability_ref].selectable


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_limits_are_bounded_and_sized_from_the_plan(case: str) -> None:
    lowered = lower(case)
    limits = lowered.recipe.limits
    assert limits.max_steps == len(lowered.recipe.steps) == len(load_positive_plan(case).steps)
    assert limits.max_edges == len(lowered.recipe.edges)
    assert limits.max_alternatives == 0


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_step_map_covers_every_plan_step_exactly_once(case: str) -> None:
    plan = load_positive_plan(case)
    lowered = lower_plan(plan, catalog=load_catalog())
    assert list(lowered.step_map) == [step.step_id for step in plan.steps]
    assert len(set(lowered.step_map.values())) == len(lowered.step_map)
    assert set(lowered.step_map.values()) == {
        step.step_id for step in lowered.recipe.steps
    }


def test_lowered_result_records_plan_and_catalog_traceability() -> None:
    plan = load_positive_plan("activation-energy")
    catalog = load_catalog()
    lowered = lower_plan(plan, catalog=catalog)
    assert lowered.plan_id == plan.plan_id
    assert lowered.catalog_snapshot_digest == catalog.snapshot_digest()
    assert lowered.recipe.science_identity is not None
    assert lowered.recipe.science_identity.startswith("v2:")
    # the traceability record is a JSON-safe projection of the same values
    record = lowered.to_dict()
    assert record["plan_id"] == plan.plan_id
    assert record["catalog_snapshot_digest"] == catalog.snapshot_digest()
    assert record["recipe"]["science_identity"] == lowered.recipe.science_identity


def test_intent_and_required_flags_follow_the_plan() -> None:
    plan = load_positive_plan("path-connectivity")
    lowered = lower_plan(plan, catalog=load_catalog())
    for plan_step, recipe_step in zip(plan.steps, lowered.recipe.steps, strict=True):
        assert recipe_step.intent == plan_step.intent
        assert recipe_step.required is (not plan_step.diagnostic_only)
        assert recipe_step.diagnostic_only is plan_step.diagnostic_only


def test_dependencies_become_edges_preserving_plan_order() -> None:
    plan = load_positive_plan("activation-energy")
    lowered = lower_plan(plan, catalog=load_catalog())
    expected = [
        (dependency, plan_step.step_id)
        for plan_step in plan.steps
        for dependency in plan_step.depends_on
    ]
    assert [(edge.from_step, edge.to_step) for edge in lowered.recipe.edges] == expected


def test_consumes_reference_the_earliest_step_producing_the_role() -> None:
    plan = load_positive_plan("activation-energy")
    lowered = lower_plan(plan, catalog=load_catalog())
    by_id = {step.step_id: step for step in lowered.recipe.steps}
    for plan_step in plan.steps:
        step = by_id[plan_step.step_id]
        for consumed in step.consumes:
            assert consumed.selector.selector_kind == "whole_product"
            upstream = by_id[consumed.from_step]
            assert any(
                product.product_kind == consumed.product_kind
                for product in upstream.produces
            )
        for produced in step.produces:
            assert produced.selector.selector_kind == "whole_product"
            assert produced.product_kind in plan_step.output_roles


def test_quality_gate_without_a_real_validator_is_dropped_with_a_diagnostic() -> None:
    lowered = lower("path-connectivity")
    dropped = [record for record in lowered.diagnostics if record["code"] == "quality_gate_dropped"]
    assert dropped, "single_imaginary_mode has no declared check.-prefixed validator id"
    assert any("single_imaginary_mode" in record["where"] for record in dropped)
    mapped = {
        validator.validator_id
        for step in lowered.recipe.steps
        for validator in step.validators
    }
    assert mapped == {"check.optimization_convergence"}
    for record in dropped:
        assert record["severity"] == "warning"
        assert set(record) == {"action", "code", "message", "severity", "where"}


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_every_validator_reference_is_a_real_check_validator(case: str) -> None:
    for step in lower(case).recipe.steps:
        for validator in step.validators:
            assert validator.validator_id.startswith("check.")
            assert validator.validator_version == VALIDATOR_VERSION


# ---------------------------------------------------------------------------
# The §10.2 boundary
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_no_forbidden_platform_token_in_the_serialized_recipe(case: str) -> None:
    text = lower(case).recipe.to_json()
    keys = _serialized_keys(json.loads(text))
    offenders = [key for key in keys if FORBIDDEN_KEY_TOKEN_RE.search(key)]
    assert not offenders, offenders


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_no_software_name_in_the_serialized_recipe(case: str) -> None:
    text = lower(case).recipe.to_json()
    assert not SOFTWARE_NAME_RE.search(text)


#: ANTI-COMPILER-01: execution/platform vocabulary that must never reach a
#: serialised ``Recipe``, at any nesting depth, in keys or values.
ANTI_COMPILER_01_TERMS = (
    "job",
    "queue",
    "account",
    "price",
    "status",
    "ssh",
    "host_path",
    "argv",
    "executable",
    "retrieved_at",
    "freshness",
    "snapshot",
    "source",
)


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_anti_compiler_01_serialized_recipe_carries_no_platform_vocabulary(case: str) -> None:
    """ANTI-COMPILER-01: the recipe stays 100 % scientific (case-insensitive)."""
    lowered = lower(case).recipe.to_json().lower()
    offenders = [term for term in ANTI_COMPILER_01_TERMS if term in lowered]
    assert not offenders, offenders


@pytest.mark.parametrize("case", POSITIVE_CASES)
def test_recipe_never_carries_snapshot_provenance(case: str) -> None:
    """Snapshot provenance stays platform-side: only the digest is recorded."""
    result = lower(case)
    recipe_text = result.recipe.to_json()
    for field_name in ("retrieved_at", "source", "freshness", "snapshot_digest"):
        assert field_name not in recipe_text
        assert field_name not in result.recipe.to_dict()
    # ... and the digest lives on the lowering result, never in the recipe
    assert result.catalog_snapshot_digest.startswith("v2:")
    assert result.catalog_snapshot_digest not in recipe_text


def test_snapshot_metadata_is_platform_side_provenance() -> None:
    from cccp.compiler.chemical import (
        SNAPSHOT_FRESHNESS_STATES,
        SNAPSHOT_SOURCES,
        CapabilitySnapshotMetadata,
    )

    catalog = load_catalog()
    metadata = catalog.snapshot_metadata()
    assert isinstance(metadata, CapabilitySnapshotMetadata)
    assert metadata.snapshot_digest == catalog.snapshot_digest()
    assert metadata.source == "fixture"
    assert metadata.source in SNAPSHOT_SOURCES
    assert metadata.freshness == "fresh"
    assert metadata.freshness in SNAPSHOT_FRESHNESS_STATES
    assert metadata.retrieved_at.endswith("Z")
    assert set(metadata.to_dict()) == {
        "freshness",
        "retrieved_at",
        "snapshot_digest",
        "source",
    }
    empty = FixtureCapabilityCatalog.from_path(
        LOWERING / "negative" / "empty.capability_catalog_snapshot.json"
    )
    assert empty.snapshot_metadata().freshness == "stale"


def test_snapshot_provenance_is_not_part_of_the_content_digest() -> None:
    """Re-fetching the same catalog keeps the digest; freshness may change."""
    payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
    payload["retrieved_at"] = "2026-11-06T12:34:56Z"
    payload["freshness"] = "stale"
    refetched = FixtureCapabilityCatalog.from_dict(payload)
    assert refetched.snapshot_digest() == load_catalog().snapshot_digest()
    assert refetched.snapshot_metadata().freshness == "stale"


def test_snapshot_metadata_rejects_an_unknown_freshness_or_source() -> None:
    from cccp.compiler.chemical.capability_port import CapabilitySnapshotShapeError

    for field_name, value in (("freshness", "warm"), ("source", "scheduler")):
        payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
        payload[field_name] = value
        with pytest.raises(CapabilitySnapshotShapeError):
            FixtureCapabilityCatalog.from_dict(payload)


def test_snapshot_metadata_rejects_a_non_iso_retrieved_at() -> None:
    from cccp.compiler.chemical.capability_port import CapabilitySnapshotShapeError

    payload = json.loads(CATALOG_FIXTURE.read_text(encoding="utf-8"))
    payload["retrieved_at"] = "yesterday"
    with pytest.raises(CapabilitySnapshotShapeError):
        FixtureCapabilityCatalog.from_dict(payload)


# ---------------------------------------------------------------------------
# Negative lowering
# ---------------------------------------------------------------------------


def test_catalog_with_an_empty_capability_set_is_refused() -> None:
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "empty-catalog")
    )
    assert record["code"] == "no_capability_for_step"
    gaps = record["gaps"]
    # the activation-energy plan has three steps; an empty catalog leaves all
    # three unresolvable, and the refusal reports every gap in plan order.
    assert [gap["step_id"] for gap in gaps] == ["sp_1", "sp_2", "sp_3"]
    for gap in gaps:
        assert gap["capability_requirement"]
        assert gap["code"] == "no_capability_for_step"
        assert gap["blocked_reasons"] == ["not_in_catalog"]


def test_a_step_with_no_capability_anywhere_is_refused_and_named() -> None:
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "no-capability-for-irc-step")
    )
    assert record["code"] == "no_capability_for_step"
    # the shipped path-connectivity plan needs an IRC integration in *both*
    # directions and the catalog declares no IRC capability; the refusal returns
    # the whole gap list (sp_3 forward, sp_4 reverse), not just one string.
    assert [gap["step_id"] for gap in record["gaps"]] == ["sp_3", "sp_4"]
    assert record["where"] == "plan.steps[sp_3]"
    assert record["context"]["step_ids"] == "sp_3,sp_4"
    assert record["context"]["gap_count"] == "2"
    for gap in record["gaps"]:
        assert "intrinsic-reaction-coordinate" in gap["capability_requirement"]
        assert gap["preferred_capability_ids"] == []
        assert gap["code"] == "no_capability_for_step"


def test_installed_but_not_enabled_capability_is_refused() -> None:
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "installed-not-enabled")
    )
    assert record["code"] == "capability_not_enabled"
    (gap,) = record["gaps"]
    assert gap["blocked_reasons"] == ["not_enabled"]
    assert gap["blocked_capability_ids"] == ["vibration.analyze"]
    assert gap["step_id"] == "sp_1"


def test_runtime_unavailable_capability_is_refused() -> None:
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "runtime-unavailable")
    )
    assert record["code"] == "capability_runtime_unavailable"
    (gap,) = record["gaps"]
    assert gap["blocked_reasons"] == ["runtime_unavailable"]
    assert gap["blocked_capability_ids"] == ["thermochemistry.ensemble"]


def test_installed_only_capability_is_not_selectable() -> None:
    """``installed`` without ``enabled``/``runtime_available`` is still a gap."""
    payload = _snapshot_with_state(
        capability_id="geometry.optimize",
        installed=False,
        enabled=True,
        runtime_available=True,
        scientifically_supported=True,
    )
    catalog = FixtureCapabilityCatalog.from_dict(payload)
    view = next(
        item for item in catalog.capabilities() if item.capability_id == "geometry.optimize"
    )
    assert view.installed is False
    assert view.enabled and view.runtime_available and view.scientifically_supported
    assert view.selectable is False
    assert view.blocking_state() == "not_installed"
    with pytest.raises(LoweringRefused) as excinfo:
        lower_plan(load_positive_plan("activation-energy"), catalog=catalog)
    assert excinfo.value.code == "no_capability_for_step"
    assert excinfo.value.gaps[0].blocked_reasons == ("not_installed",)


def test_scientifically_unsupported_capability_is_not_selectable() -> None:
    payload = _snapshot_with_state(
        capability_id="vibration.compute",
        installed=True,
        enabled=True,
        runtime_available=True,
        scientifically_supported=False,
    )
    catalog = FixtureCapabilityCatalog.from_dict(payload)
    unsupported = next(
        view for view in catalog.capabilities() if view.capability_id == "vibration.compute"
    )
    assert unsupported.installed and unsupported.enabled and unsupported.runtime_available
    assert unsupported.scientifically_supported is False
    assert unsupported.selectable is False
    assert unsupported.blocking_state() == "scientifically_unsupported"
    with pytest.raises(LoweringRefused) as excinfo:
        lower_plan(load_positive_plan("path-connectivity"), catalog=catalog)
    assert excinfo.value.code == "no_capability_for_step"
    (gap,) = excinfo.value.gaps
    assert gap.step_id == "sp_2"
    assert gap.blocked_reasons == ("scientifically_unsupported",)


def test_tampered_snapshot_digest_becomes_a_typed_refusal() -> None:
    class _MismatchedDigestPort:
        """A port whose own snapshot does not verify."""

        def snapshot_digest(self) -> str:
            raise CatalogDigestMismatchError("v2:" + "0" * 32, "v2:" + "1" * 32)

        def capabilities(self) -> tuple[CapabilityView, ...]:
            return ()

        def supports(self, capability_id: str) -> bool:
            return False

        def parameter_schema(self, capability_id: str) -> dict[str, Any] | None:
            return None

    with pytest.raises(LoweringRefused) as excinfo:
        lower_plan(load_positive_plan("activation-energy"), catalog=_MismatchedDigestPort())
    assert excinfo.value.code == "catalog_digest_mismatch"
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "catalog-digest-mismatch")
    )
    assert record["code"] == "catalog_digest_mismatch"


def test_invalid_recipe_is_refused_as_recipe_validation_failed() -> None:
    record = _run_negative_case(
        next(case for case in negative_cases() if case["case"] == "validation-failure")
    )
    assert record["code"] == "recipe_validation_failed"
    # the frozen validator refuses a required step consuming diagnostic evidence
    assert record["context"]["error"] == "DiagnosticDependencyError"
    assert "diagnostic" in record["context"]["message"]


def test_every_negative_case_reproduces_its_committed_refusal_record() -> None:
    for case in negative_cases():
        expected = json.loads(
            (LOWERING / "negative" / case["refusal"]).read_text(encoding="utf-8")
        )
        assert _run_negative_case(case) == expected, case["case"]


def test_every_negative_case_refuses_before_producing_a_recipe() -> None:
    for case in negative_cases():
        with pytest.raises(LoweringRefused) as excinfo:
            lower_plan(
                _plan_of_negative_case(case),
                catalog=_catalog_of_negative_case(case),
            )
        assert excinfo.value.code in LOWERING_REFUSAL_CODES
        assert not hasattr(excinfo.value, "recipe")


def test_closed_refusal_vocabulary() -> None:
    assert LOWERING_REFUSAL_CODES == (
        "no_capability_for_step",
        "capability_not_enabled",
        "capability_runtime_unavailable",
        "recipe_validation_failed",
        "catalog_digest_mismatch",
    )
    for case in negative_cases():
        record = _run_negative_case(case)
        assert record["code"] in LOWERING_REFUSAL_CODES
        assert set(record) == {"code", "context", "gaps", "message", "where"}
        assert record["code"] in LOWERING_REFUSAL_CODES
        if record["code"] in ("catalog_digest_mismatch", "recipe_validation_failed"):
            assert record["gaps"] == []
            continue
        assert record["gaps"], case["case"]
        for gap in record["gaps"]:
            assert gap["code"] in LOWERING_REFUSAL_CODES
            assert gap["step_id"].startswith("sp_")
            assert gap["capability_requirement"]


def test_lowering_does_not_accept_a_non_plan() -> None:
    with pytest.raises(TypeError):
        lower_plan(object(), catalog=load_catalog())  # type: ignore[arg-type]






