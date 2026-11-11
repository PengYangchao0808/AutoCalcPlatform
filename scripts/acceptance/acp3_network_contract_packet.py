"""Build the CN-02 contract-freeze review packet (no review is performed here).

The packet is the artifact a second party signs: it names every contract file
with its digest, the shared positive/negative corpus, the mounted network
operations, the compatibility matrix and an explicit review checklist. It never
records a verdict — ``review_status`` stays ``NOT_VERIFIED`` and both signature
slots stay empty until the reviewers fill them in.

Usage::

    python scripts/acceptance/acp3_network_contract_packet.py            # print
    python scripts/acceptance/acp3_network_contract_packet.py --write    # write the committed file
    python scripts/acceptance/acp3_network_contract_packet.py --check    # drift against it
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
PACKET_PATH = ROOT / "docs/reference/next-change/acp3-contracts/review/CN02_CONTRACT_FREEZE_CANDIDATE.json"
PACKET_SCHEMA = "acp3.chemistry.contract-freeze-candidate.v1"
CORPUS_PATH = ROOT / "tests/fixtures/acp3/network/candidate-corpus.json"

#: Candidate schema files, mirrored byte-for-byte between source and docs.
CANDIDATE_SCHEMAS = (
    "src/cccp/chemistry/contracts/network-science.candidate.schema.json",
    "docs/reference/next-change/acp3-contracts/chemistry/network-science.candidate.schema.json",
    "docs/reference/next-change/acp3-contracts/network/snapshot-page.candidate.schema.json",
)

#: Runtime contracts that are already mounted; listed so the reviewer sees the
#: whole wire surface, not only the candidates.
RUNTIME_CONTRACTS = (
    (
        "graph_v1",
        "acp3.chemistry.graph.v1",
        "FROZEN",
        "tests/test_chemistry_graph_projection.py",
    ),
    (
        "graph_v2",
        "acp3.chemistry.graph.v2",
        "IN_USE_ADDITIVE",
        "tests/test_acp_unified_network.py",
    ),
    (
        "claims",
        "acp3.chemistry.claim-cas.v1",
        "IN_USE_CAS",
        "tests/test_acp_unified_network.py",
    ),
)

COMPATIBILITY = (
    {
        "contract": "graph_v1",
        "change": "none",
        "old_client": "unchanged",
        "note": "旧图入口与响应保持原样，前端仍可回退",
    },
    {
        "contract": "graph_v2",
        "change": "additive",
        "old_client": "unchanged fields only",
        "note": "新增 diagnostics / claim_records / snapshot_id，不扩展旧 relation 闭集",
    },
    {
        "contract": "graph_pages",
        "change": "candidate",
        "old_client": "not consumed",
        "note": "快照分页为 DRAFT 候选；旧图无后续页时前端明确提示",
    },
    {
        "contract": "claims",
        "change": "none",
        "old_client": "unchanged",
        "note": "expected_revision CAS 与 idempotency_key 不变；claim 不是执行事实",
    },
    {
        "contract": "reads",
        "change": "additive",
        "old_client": "unchanged",
        "note": "collection-frame / conformer-analysis / frequency-evidence 均为新增只读 GET",
    },
)

REVIEW_CHECKLIST = (
    ("A-1", "科学语义：方向/条件/外部参与者与 claim 结论是否用同一组共享样本表达"),
    ("A-2", "身份边界：弱身份、未知端点与结构版本不被升级成严格物种等价"),
    ("B-1", "契约解码：CCCP 与平台投影对同一 fixture 给出相同接受/拒绝"),
    ("B-2", "分页语义：快照变更、过期与预算耗尽都要求显式重置，不静默续读"),
    ("AB-1", "兼容矩阵：旧 graph v1/v2 消费者不需要改动"),
    ("AB-2", "负例覆盖：跨项目、旧 attempt、错摘要、双投递在两端都被拒绝"),
)


def _digest(payload: bytes) -> str:
    return "sha256:" + hashlib.sha256(payload).hexdigest()


def _document(relative: str) -> dict[str, Any]:
    path = ROOT / relative
    payload = path.read_bytes()
    return {"path": relative, "sha256": _digest(payload), "size_bytes": len(payload)}


def _corpus() -> dict[str, Any]:
    payload = CORPUS_PATH.read_bytes()
    document = json.loads(payload)
    cases = document["cases"]
    accepted = {
        layer: sum(1 for case in cases if case["expected"][layer] is True)
        for layer in ("science", "platform", "frontend")
    }
    return {
        "path": CORPUS_PATH.relative_to(ROOT).as_posix(),
        "sha256": _digest(payload),
        "schema": document.get("schema"),
        "contract_status": document.get("contract_status"),
        "total": len(cases),
        "accepted": accepted,
        "rejected": {
            layer: len(cases) - accepted[layer] for layer in ("science", "platform", "frontend")
        },
    }


def _operations() -> list[dict[str, Any]]:
    from acp.api.chemistry_discovery import NETWORK_OPERATIONS

    return [
        {
            "key": key,
            "method": method,
            "path": path,
            "read_only": method == "GET",
        }
        for key, (method, path) in NETWORK_OPERATIONS.items()
    ]


def build_packet() -> dict[str, Any]:
    """Deterministic packet: no timestamps, no git revision, sorted keys on write."""
    documents = [_document(relative) for relative in CANDIDATE_SCHEMAS]
    science_source, science_mirror = documents[0], documents[1]
    contracts = [
        {
            "key": "network-science",
            "schema_id": json.loads(
                (ROOT / CANDIDATE_SCHEMAS[0]).read_text(encoding="utf-8")
            )["$id"],
            "status": "CANDIDATE",
            "source": science_source["path"],
            "digest": science_source["sha256"],
            "mirrored_to_docs": science_mirror["sha256"] == science_source["sha256"],
        },
        {
            "key": "snapshot-page",
            # The generated page schema carries no $id; its wire id is the one
            # the response model pins.
            "schema_id": "acp3.chemistry.snapshot-page.v1",
            "status": "CANDIDATE",
            "source": documents[2]["path"],
            "digest": documents[2]["sha256"],
            "mirrored_to_docs": True,
        },
    ]
    contracts.extend(
        {
            "key": key,
            "schema_id": schema_id,
            "status": status,
            "source": "mounted HTTP contract",
            "digest": None,
            "mirrored_to_docs": None,
            "evidence": evidence,
        }
        for key, schema_id, status, evidence in RUNTIME_CONTRACTS
    )
    return {
        "schema": PACKET_SCHEMA,
        "generated_by": "scripts/acceptance/acp3_network_contract_packet.py",
        "contract_status": "CANDIDATE",
        "review_status": "NOT_VERIFIED",
        "documents": documents,
        "contracts": contracts,
        "operations": _operations(),
        "corpus": _corpus(),
        "compatibility": list(COMPATIBILITY),
        "review": {
            "checklist": [
                {"id": identifier, "question": question, "status": "open"}
                for identifier, question in REVIEW_CHECKLIST
            ],
            "signatures": {"A": None, "B": None},
            "note": "本文件只准备评审材料；签署前 review_status 不得改为 PASS",
        },
    }


def render(packet: dict[str, Any]) -> str:
    return json.dumps(packet, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--write", action="store_true", help="write the committed packet")
    group.add_argument("--check", action="store_true", help="fail on drift against the committed packet")
    args = parser.parse_args(argv)
    text = render(build_packet())
    if args.check:
        if not PACKET_PATH.is_file() or PACKET_PATH.read_text(encoding="utf-8") != text:
            print(f"DRIFT: {PACKET_PATH.relative_to(ROOT)}")
            return 1
        print(f"PASS: {PACKET_PATH.relative_to(ROOT)} matches a fresh build")
        return 0
    if args.write:
        PACKET_PATH.parent.mkdir(parents=True, exist_ok=True)
        PACKET_PATH.write_text(text, encoding="utf-8", newline="\n")
        print(f"written {PACKET_PATH.relative_to(ROOT)}")
        return 0
    print(text, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
