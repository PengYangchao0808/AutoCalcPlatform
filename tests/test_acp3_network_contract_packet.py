"""CN-02 freeze packet: complete, deterministic and explicitly unsigned."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKET_PATH = (
    ROOT / "docs/reference/next-change/acp3-contracts/review/CN02_CONTRACT_FREEZE_CANDIDATE.json"
)


def _packet_module():
    path = ROOT / "scripts" / "acceptance" / "acp3_network_contract_packet.py"
    spec = importlib.util.spec_from_file_location("acp3_network_contract_packet", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_packet_is_deterministic_and_committed() -> None:
    module = _packet_module()
    first = module.render(module.build_packet())
    second = module.render(module.build_packet())
    assert first == second, "the packet must not contain volatile fields"
    assert PACKET_PATH.is_file(), "run the packet builder with --write"
    assert PACKET_PATH.read_text(encoding="utf-8") == first, (
        "the committed packet is stale; re-run scripts/acceptance/"
        "acp3_network_contract_packet.py --write"
    )


def test_packet_names_every_candidate_contract_with_a_digest() -> None:
    module = _packet_module()
    packet = module.build_packet()
    paths = {document["path"] for document in packet["documents"]}
    assert paths == set(module.CANDIDATE_SCHEMAS)
    for document in packet["documents"]:
        assert document["sha256"].startswith("sha256:")
        assert len(document["sha256"]) == 71
        assert document["size_bytes"] > 0
    by_key = {contract["key"]: contract for contract in packet["contracts"]}
    assert by_key["network-science"]["status"] == "CANDIDATE"
    assert by_key["network-science"]["mirrored_to_docs"] is True, (
        "the CCCP schema and its docs copy must be byte-identical"
    )
    assert by_key["graph_v1"]["status"] == "FROZEN"
    assert by_key["graph_v2"]["status"] == "IN_USE_ADDITIVE"
    assert by_key["claims"]["status"] == "IN_USE_CAS"


def test_packet_never_records_a_verdict() -> None:
    packet = _packet_module().build_packet()
    assert packet["contract_status"] == "CANDIDATE"
    assert packet["review_status"] == "NOT_VERIFIED"
    assert packet["review"]["signatures"] == {"A": None, "B": None}
    assert packet["review"]["checklist"], "a reviewer needs questions to answer"
    assert {item["status"] for item in packet["review"]["checklist"]} == {"open"}
    assert all(item["id"] for item in packet["review"]["checklist"])


def test_packet_corpus_counts_match_the_shared_fixture() -> None:
    corpus = json.loads(
        (ROOT / "tests/fixtures/acp3/network/candidate-corpus.json").read_text(encoding="utf-8")
    )
    packet = _packet_module().build_packet()
    summary = packet["corpus"]
    assert summary["total"] == len(corpus["cases"]) == 26
    for layer in ("science", "platform", "frontend"):
        accepted = sum(1 for case in corpus["cases"] if case["expected"][layer] is True)
        assert summary["accepted"][layer] == accepted
        assert summary["rejected"][layer] == len(corpus["cases"]) - accepted
        assert summary["accepted"][layer] + summary["rejected"][layer] == summary["total"]


def test_packet_operations_are_the_mounted_network_surface() -> None:
    from acp.api.chemistry_discovery import NETWORK_OPERATIONS

    packet = _packet_module().build_packet()
    rows = {row["key"]: row for row in packet["operations"]}
    assert set(rows) == set(NETWORK_OPERATIONS)
    for key, (method, path) in NETWORK_OPERATIONS.items():
        assert rows[key]["method"] == method
        assert rows[key]["path"] == path
        assert rows[key]["read_only"] is (method == "GET")
    for key in ("graph_v2", "graph_pages", "frequency_evidence_read", "conformer_analysis_read"):
        assert key in rows
