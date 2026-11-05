"""ACP3 A-PR3 — packaged ResearchPlan contract corpus drift guard.

The authoritative contract is authored under
``src/cccp/compiler/chemical/contracts/`` and copied byte-identically to
``docs/reference/next-change/acp3-contracts/research-plan/`` — the same pattern
as the Chemical IR corpus guard (``tests/test_acp3_chemistry_contract_corpus.py``)
and the ACP2 science corpus guard.

This module also pins the *agreement* between the shipped schema and the Python
contract, so a version bump, a renamed field or a widened enum cannot land in
only one of them.  It deliberately does not touch the frozen
``acp2-contracts/`` corpus or the frozen 14-file research contract set.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest

from cccp.analysis.research.question import (
    COMPATIBILITY_REQUIREMENTS,
    EVIDENCE_TYPES,
    QUESTION_TYPES,
)
from cccp.chemistry.ir.unknown import UNKNOWN_REASONS
from cccp.compiler.chemical.diagnostics import (
    DIAGNOSTIC_CODES,
    DIAGNOSTIC_KEYS,
    DIAGNOSTIC_SEVERITIES,
)
from cccp.compiler.chemical.plan import (
    CAPABILITY_REQUIREMENT_KEYS,
    IR_REF_KEYS,
    IR_REF_KINDS,
    PLAN_STEP_KEYS,
    RESEARCH_PLAN_KEYS,
    RESEARCH_PLAN_SCHEMA_VERSION,
    RULEPACK_REF_KEYS,
    SCIENTIFIC_CONSTRAINTS_KEYS,
    STEP_ID_PATTERN,
    STOPPING_RULE_KEYS,
)

REPO = Path(__file__).resolve().parents[1]
PACKAGE_CONTRACTS = REPO / "src" / "cccp" / "compiler" / "chemical" / "contracts"
DOCS_CONTRACTS = REPO / "docs" / "reference" / "next-change" / "acp3-contracts" / "research-plan"

EXPECTED_FILES = ("research-plan.schema.json",)


def _names(root: Path) -> list[str]:
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file())


def _schema() -> dict[str, Any]:
    payload = json.loads((PACKAGE_CONTRACTS / "research-plan.schema.json").read_text("utf-8"))
    assert isinstance(payload, dict), "research-plan.schema.json root must be an object"
    return payload


def test_corpus_file_sets_match() -> None:
    assert _names(PACKAGE_CONTRACTS) == list(EXPECTED_FILES)
    assert _names(DOCS_CONTRACTS) == _names(PACKAGE_CONTRACTS)


def test_in_package_corpus_is_byte_identical_to_docs() -> None:
    for name in EXPECTED_FILES:
        packaged = (PACKAGE_CONTRACTS / name).read_bytes()
        docs = (DOCS_CONTRACTS / name).read_bytes()
        assert packaged == docs, f"{name} is not byte-identical to the docs copy"
        assert hashlib.sha256(packaged).hexdigest() == hashlib.sha256(docs).hexdigest()
    print(f"research-plan corpus drift: {len(EXPECTED_FILES)} file(s) byte-identical")


def test_schema_parses_and_is_a_closed_object() -> None:
    payload = _schema()
    assert payload["type"] == "object"
    assert payload["additionalProperties"] is False
    assert set(payload["properties"]) == set(RESEARCH_PLAN_KEYS)
    assert set(payload["required"]) <= set(RESEARCH_PLAN_KEYS)
    assert payload["propertyNames"]["not"]["enum"] == [
        "role",
        "model_role",
        "cost",
        "price",
        "job_status",
        "queue",
        "account",
    ]


def test_schema_version_marker_matches_dataclass() -> None:
    payload = _schema()
    assert payload["schema_version"] == RESEARCH_PLAN_SCHEMA_VERSION
    assert payload["properties"]["schema_version"]["const"] == RESEARCH_PLAN_SCHEMA_VERSION


@pytest.mark.parametrize(
    ("def_name", "expected_keys"),
    (
        ("ir_ref", IR_REF_KEYS),
        ("rulepack_ref", RULEPACK_REF_KEYS),
        ("capability_requirement", CAPABILITY_REQUIREMENT_KEYS),
        ("scientific_constraints", SCIENTIFIC_CONSTRAINTS_KEYS),
        ("stopping_rule", STOPPING_RULE_KEYS),
        ("diagnostic", DIAGNOSTIC_KEYS),
    ),
)
def test_nested_definitions_match_the_dataclasses(
    def_name: str, expected_keys: frozenset[str]
) -> None:
    definition = _schema()["$defs"][def_name]
    assert definition["type"] == "object"
    assert definition["additionalProperties"] is False
    assert set(definition["properties"]) == set(expected_keys)
    assert set(definition["required"]) <= set(expected_keys)


def test_plan_step_definition_matches_the_dataclass() -> None:
    definition = _schema()["$defs"]["plan_step"]
    assert definition["additionalProperties"] is False
    assert set(definition["properties"]) == set(PLAN_STEP_KEYS)
    assert set(definition["required"]) <= set(PLAN_STEP_KEYS)
    assert definition["properties"]["step_id"]["pattern"] == STEP_ID_PATTERN.pattern
    assert definition["properties"]["depends_on"]["items"]["pattern"] == STEP_ID_PATTERN.pattern


def test_schema_enums_match_the_frozen_vocabularies() -> None:
    defs = _schema()["$defs"]
    assert set(defs["evidence_type"]["enum"]) == set(EVIDENCE_TYPES)
    assert defs["unknown_reason"]["enum"] == list(UNKNOWN_REASONS)
    assert defs["ir_ref"]["properties"]["kind"]["enum"] == list(IR_REF_KINDS)
    assert defs["stopping_rule"]["properties"]["action"]["enum"] == [
        "stop_collection",
        "mark_inconclusive",
        "escalate",
    ]
    assert defs["diagnostic"]["properties"]["code"]["enum"] == list(DIAGNOSTIC_CODES)
    assert defs["diagnostic"]["properties"]["severity"]["enum"] == list(DIAGNOSTIC_SEVERITIES)
    assert defs["comparison_conditions"]["properties"]["energy_unit"]["enum"] == [
        "hartree",
        "kcal_per_mol",
        "kj_per_mol",
    ]


def test_schema_question_vocabulary_is_not_redeclared_here() -> None:
    """The plan reuses the ACP2 question constants; it never forks them."""
    defs = _schema()["$defs"]
    # question_type is not a plan field: the plan carries evidence + constraints.
    assert "question_type" not in json.dumps(_schema()["properties"])
    # the reused comparability vocabulary is spelled exactly as the ACP2 one.
    declared = defs["comparison_conditions"]["properties"]["compatibility_requirements"]
    assert set(declared["items"]["enum"]) == set(COMPATIBILITY_REQUIREMENTS)
    assert set(defs["evidence_type"]["enum"]) == set(EVIDENCE_TYPES)
    assert QUESTION_TYPES == frozenset({"path_connectivity", "activation_energy"})


def test_package_data_declares_the_research_plan_contract() -> None:
    expected = '"cccp.compiler.chemical" = ["contracts/*.json"]'
    for manifest in (
        REPO / "pyproject.toml",
        REPO / "packaging" / "roles" / "cccp" / "pyproject.toml",
    ):
        text = manifest.read_text(encoding="utf-8")
        assert expected in text, manifest
