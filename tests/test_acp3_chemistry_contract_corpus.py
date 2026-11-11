"""ACP3 A-PR1 — packaged Chemical IR contract corpus drift guard.

The authoritative corpus is authored under
``src/cccp/chemistry/contracts/`` and copied byte-identically to
``docs/reference/next-change/acp3-contracts/chemistry/`` (same pattern as the
ACP2 science corpus guard in ``tests/test_acp2_science_installed_package.py``).
This module also checks that every schema declares the same version marker as
its dataclass, so a version bump cannot land in only one place.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest

from cccp.chemistry.ir.codec import (
    MOLECULAR_IR_KEYS,
    REACTION_IR_KEYS,
    RESEARCH_IR_KEYS,
)
from cccp.chemistry.ir.molecular import MOLECULAR_IR_SCHEMA_VERSION
from cccp.chemistry.ir.reaction import REACTION_IR_SCHEMA_VERSION
from cccp.chemistry.ir.research import RESEARCH_IR_SCHEMA_VERSION
from cccp.chemistry.ir.unknown import UNKNOWN_REASONS

REPO = Path(__file__).resolve().parents[1]
PACKAGE_CONTRACTS = REPO / "src" / "cccp" / "chemistry" / "contracts"
DOCS_CONTRACTS = REPO / "docs" / "reference" / "next-change" / "acp3-contracts" / "chemistry"

EXPECTED_FILES = (
    "diagnostics.schema.json",
    "foundation.schema.json",
    "molecular-ir.schema.json",
    "network-science.candidate.schema.json",
    "reaction-ir.schema.json",
    "research-ir.schema.json",
    "unknown-states.md",
)

_SCHEMAS: dict[str, tuple[int, frozenset[str]]] = {
    "molecular-ir.schema.json": (MOLECULAR_IR_SCHEMA_VERSION, MOLECULAR_IR_KEYS),
    "reaction-ir.schema.json": (REACTION_IR_SCHEMA_VERSION, REACTION_IR_KEYS),
    "research-ir.schema.json": (RESEARCH_IR_SCHEMA_VERSION, RESEARCH_IR_KEYS),
}


def _package_names() -> list[str]:
    return sorted(
        path.relative_to(PACKAGE_CONTRACTS).as_posix()
        for path in PACKAGE_CONTRACTS.rglob("*")
        if path.is_file()
    )


def _docs_names() -> list[str]:
    return sorted(
        path.relative_to(DOCS_CONTRACTS).as_posix()
        for path in DOCS_CONTRACTS.rglob("*")
        if path.is_file()
    )


def _schema(name: str) -> dict[str, Any]:
    payload = json.loads((PACKAGE_CONTRACTS / name).read_text(encoding="utf-8"))
    assert isinstance(payload, dict), f"{name} root must be an object"
    return payload


def test_corpus_file_sets_match() -> None:
    assert _package_names() == list(EXPECTED_FILES)
    assert _docs_names() == _package_names()


def test_in_package_corpus_is_byte_identical_to_docs() -> None:
    for name in EXPECTED_FILES:
        packaged = (PACKAGE_CONTRACTS / name).read_bytes()
        docs = (DOCS_CONTRACTS / name).read_bytes()
        assert packaged == docs, f"{name} is not byte-identical to the docs copy"
        assert hashlib.sha256(packaged).hexdigest() == hashlib.sha256(docs).hexdigest()
    print(f"chemistry corpus drift: {len(EXPECTED_FILES)} files byte-identical")


@pytest.mark.parametrize(("name", "expected"), list(_SCHEMAS.items()))
def test_schema_version_marker_matches_dataclass(
    name: str, expected: tuple[int, frozenset[str]]
) -> None:
    version, keys = expected
    payload = _schema(name)
    assert payload["schema_version"] == version
    assert payload["properties"]["schema_version"]["const"] == version
    assert set(payload["properties"]) == set(keys)
    assert payload["type"] == "object"
    assert payload["additionalProperties"] is False
    assert set(payload["required"]) <= set(keys)


def test_schemas_declare_the_same_unknown_reason_enum() -> None:
    expected = list(UNKNOWN_REASONS)
    for name in _SCHEMAS:
        payload = _schema(name)
        assert payload["$defs"]["unknown_reason"]["enum"] == expected, name
    # Every schema uses the object convention, never a bare null fill.
    for name in _SCHEMAS:
        payload = _schema(name)
        assert payload["$defs"]["unknown"]["additionalProperties"] is False, name
        assert payload["$defs"]["unknown"]["required"] == ["unknown_reason"], name


def test_unknown_states_doc_lists_every_reason() -> None:
    text = (PACKAGE_CONTRACTS / "unknown-states.md").read_text(encoding="utf-8")
    for reason in UNKNOWN_REASONS:
        assert f"`{reason}`" in text, f"unknown-states.md is missing reason {reason!r}"


def test_package_data_declares_the_chemistry_corpus() -> None:
    for manifest in (
        REPO / "pyproject.toml",
        REPO / "packaging" / "roles" / "cccp" / "pyproject.toml",
    ):
        text = manifest.read_text(encoding="utf-8")
        assert '"cccp.chemistry" = ["contracts/*.json", "contracts/*.md"]' in text, manifest
