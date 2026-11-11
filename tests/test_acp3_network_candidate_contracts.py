"""CN-02 shared candidate corpus: science, platform, context and generated schemas."""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
from typing import Any

import pytest

from acp.api.chemistry_network_contracts import read_snapshot_page
from cccp.chemistry.ir.unknown import Unknown
from cccp.chemistry.network import ClaimReference, NetworkScience, StructureMembership

ROOT = Path(__file__).resolve().parents[1]
CORPUS = json.loads(
    (ROOT / "tests/fixtures/acp3/network/candidate-corpus.json").read_text(encoding="utf-8")
)


def page_for(case: dict[str, Any]) -> dict[str, Any]:
    page = copy.deepcopy(CORPUS["base_page"])
    for change in case["changes"]:
        target = page
        for key in change["path"][:-1]:
            target = target[int(key)] if isinstance(target, list) else target[key]
        key = change["path"][-1]
        target[int(key) if isinstance(target, list) else key] = copy.deepcopy(change["value"])
    return page


@pytest.mark.parametrize("case", CORPUS["cases"], ids=lambda case: case["name"])
def test_shared_science_contract(case: dict[str, Any]) -> None:
    page = page_for(case)
    before = copy.deepcopy(page)
    if case["expected"]["science"]:
        science = NetworkScience.from_dict(page["science"])
        assert NetworkScience.from_dict(science.to_dict()) == science
        assert len(science.steps[0].reaction_ir.participants) == 4
        assert len(science.memberships) == 2
    else:
        with pytest.raises(ValueError):
            NetworkScience.from_dict(page["science"])
    assert page == before, "Validation must not rewrite the source fixture"


@pytest.mark.parametrize("case", CORPUS["cases"], ids=lambda case: case["name"])
def test_shared_platform_contract(case: dict[str, Any]) -> None:
    page = page_for(case)
    before = copy.deepcopy(page)
    if case["expected"]["platform"]:
        parsed = read_snapshot_page(page, **case["context"])
        assert len(parsed.tasks) == 3
        assert len(parsed.science["memberships"]) == 2, "Task count does not become conformer count"
        assert len(parsed.science["steps"][0]["claims"]) == 2, "Conflicts are retained"
        assert parsed.graph.edges[0].from_node == page["graph"]["edges"][0]["from"]
    else:
        with pytest.raises(ValueError):
            read_snapshot_page(page, **case["context"])
    assert page == before


def test_direct_construction_enforces_scientific_contract() -> None:
    with pytest.raises(ValueError, match="validation reference"):
        ClaimReference("claim", 1, "supported", ())
    with pytest.raises(ValueError, match="strict species"):
        StructureMembership("m", Unknown(), "s", Unknown(), "strict_species", ())
    with pytest.raises(ValueError):
        ClaimReference("claim", True, "not_evaluated", ())


def test_generated_schemas_and_shared_fields_match() -> None:
    spec = importlib.util.spec_from_file_location(
        "cn02_schema_generator", ROOT / "scripts/generate_network_candidate_contracts.py"
    )
    assert spec is not None and spec.loader is not None
    generator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(generator)
    for path, expected in generator.outputs().items():
        assert path.read_bytes() == expected, f"Generated schema drift: {path}"
    science_schema = generator.science_schema()
    science = NetworkScience.from_dict(CORPUS["base_page"]["science"]).to_dict()
    assert set(science) == set(science_schema["required"])
    properties = science_schema["properties"]
    assert set(science["memberships"][0]) == set(properties["memberships"]["items"]["required"])
    step_schema = properties["steps"]["items"]
    assert set(science["steps"][0]) == set(step_schema["required"])
    assert set(science["steps"][0]["claims"][0]) == set(
        step_schema["properties"]["claims"]["items"]["required"]
    )


def test_all_scientific_unknowns_and_conflicts_stay_explicit() -> None:
    science = NetworkScience.from_dict(CORPUS["base_page"]["science"])
    step = science.steps[0]
    assert step.direction == "unspecified"
    assert isinstance(step.conditions, Unknown)
    assert all(isinstance(ref, Unknown) for ref in step.actual_endpoint_refs)
    assert [claim.conclusion for claim in step.claims] == ["supported", "refuted"]
    assert step.transition_state_refs == ("ts-1", "ts-2")
    assert science.memberships[0].identity_scope == "connectivity_only"
