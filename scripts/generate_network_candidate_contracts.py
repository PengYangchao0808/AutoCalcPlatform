"""Generate CN-02 candidate schemas; never mount or freeze a wire contract."""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
from typing import Any

from acp.api.chemistry_network_contracts import NetworkSnapshotPage
from cccp.analysis.research.question import CLAIM_STATUSES
from cccp.chemistry.network import IDENTITY_SCOPES, NETWORK_DIRECTIONS, NETWORK_SCIENCE_SCHEMA

ROOT = Path(__file__).resolve().parents[1]


def _object(properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": properties,
        "required": list(properties),
    }


def science_schema() -> dict[str, Any]:
    """Reference the existing IR/condition definitions instead of forking them."""
    reaction = json.loads(
        (ROOT / "src/cccp/chemistry/contracts/reaction-ir.schema.json").read_text(encoding="utf-8")
    )
    question = json.loads(
        (ROOT / "src/cccp/analysis/research/contracts/question.schema.json").read_text(
            encoding="utf-8"
        )
    )
    string = {"type": "string", "minLength": 1}
    unknown = reaction["$defs"]["unknown"]
    ref_or_unknown = {"anyOf": [string, unknown]}
    refs = {"type": "array", "items": string, "uniqueItems": True}
    claim = _object(
        {
            "claim_ref": string,
            "revision": {"type": "integer", "minimum": 1},
            "conclusion": {"enum": list(CLAIM_STATUSES)},
            "validation_refs": refs,
        }
    )
    claim["allOf"] = [
        {
            "if": {"properties": {"conclusion": {"enum": ["supported", "refuted"]}}},
            "then": {"properties": {"validation_refs": {"minItems": 1}}},
        }
    ]
    membership = _object(
        {
            "membership_ref": string,
            "species_ref": ref_or_unknown,
            "structure_ref": string,
            "conformer_ref": ref_or_unknown,
            "identity_scope": {"enum": list(IDENTITY_SCOPES)},
            "evidence_refs": refs,
        }
    )
    membership["allOf"] = [
        {
            "if": {"properties": {"identity_scope": {"const": "strict_species"}}},
            "then": {"properties": {"species_ref": string, "evidence_refs": {"minItems": 1}}},
        }
    ]
    step = _object(
        {
            "step_ref": string,
            "revision": {"type": "integer", "minimum": 1},
            "reaction_ir": {"$ref": reaction["$id"]},
            "direction": {"enum": list(NETWORK_DIRECTIONS)},
            "conditions": {
                "anyOf": [unknown, {"$ref": question["$id"] + "#/$defs/comparison_conditions"}]
            },
            "transition_state_refs": refs,
            "actual_endpoint_refs": {"type": "array", "items": ref_or_unknown},
            "claims": {"type": "array", "items": claim},
        }
    )
    result = _object(
        {
            "schema": {"const": NETWORK_SCIENCE_SCHEMA},
            "memberships": {"type": "array", "items": membership},
            "steps": {"type": "array", "items": step},
        }
    )
    result.update(
        {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://acp.local/acp3/chemistry/network-science.candidate.schema.json",
            "title": "CN-02 scientific network candidate",
            "x-contract-status": "DRAFT",
            "$defs": {
                "reaction_ir": reaction,
                "question": question,
                "unknown_reason": reaction["$defs"]["unknown_reason"],
            },
        }
    )
    return result


def outputs() -> dict[Path, bytes]:
    science = science_schema()
    snapshot = NetworkSnapshotPage.model_json_schema()
    snapshot.update({"$schema": science["$schema"], "x-contract-status": "DRAFT"})
    snapshot["properties"]["science"] = {"$ref": science["$id"]}
    snapshot["$defs"]["network_science"] = science
    docs = ROOT / "docs/reference/next-change/acp3-contracts"
    values = {
        ROOT / "src/cccp/chemistry/contracts/network-science.candidate.schema.json": science,
        docs / "chemistry/network-science.candidate.schema.json": science,
        docs / "network/snapshot-page.candidate.schema.json": snapshot,
    }
    return {
        path: (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        for path, value in values.items()
    }


def validate_fixtures() -> None:
    """Explicit review check, using a Draft 2020-12 validator on the review host."""
    from jsonschema import Draft202012Validator

    corpus = json.loads(
        (ROOT / "tests/fixtures/acp3/network/candidate-corpus.json").read_text(encoding="utf-8")
    )
    science = science_schema()
    Draft202012Validator.check_schema(science)
    validator = Draft202012Validator(science)
    for case in corpus["cases"]:
        page = copy.deepcopy(corpus["base_page"])
        for change in case["changes"]:
            parent = page
            for key in change["path"][:-1]:
                parent = parent[int(key) if isinstance(parent, list) else key]
            key = change["path"][-1]
            parent[int(key) if isinstance(parent, list) else key] = change["value"]
        if validator.is_valid(page["science"]) != case["expected"]["science"]:
            raise ValueError(f"Generated science schema differs on fixture {case['name']}")
    snapshot = json.loads(
        next(
            content for path, content in outputs().items() if path.name.startswith("snapshot-page")
        )
    )
    Draft202012Validator.check_schema(snapshot)
    Draft202012Validator(snapshot).validate(corpus["base_page"])
    print(f"PASS: Draft 2020-12 shape checks, {len(corpus['cases'])} science cases and base page")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument(
        "--validate-fixtures", action="store_true", help="requires jsonschema on the review host"
    )
    args = parser.parse_args()
    for path, content in outputs().items():
        if args.check:
            if not path.is_file() or path.read_bytes() != content:
                print(f"DRIFT: {path.relative_to(ROOT)}")
                return 1
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
    print("PASS: 3 CN-02 candidate schema files " + ("match" if args.check else "generated"))
    if args.validate_fixtures:
        validate_fixtures()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
