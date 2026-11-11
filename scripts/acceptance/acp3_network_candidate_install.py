"""Verify the CN-02 science corpus from an offline, standalone CCCP wheel install."""

from __future__ import annotations

import argparse
import copy
import hashlib
import importlib.abc
import json
import sys
from importlib.resources import files
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class _NoPlatform(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname: str, path=None, target=None):
        if fullname.split(".")[0] in {"acp", "acp_services"}:
            raise ModuleNotFoundError(fullname)
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--wheel", type=Path, required=True)
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    target = args.target.resolve(strict=True)
    sys.path.insert(0, str(target))
    sys.meta_path.insert(0, _NoPlatform())

    from cccp.chemistry import network

    installed = Path(network.__file__).resolve()
    assert installed.is_relative_to(target), installed
    assert installed.read_bytes() == (ROOT / "src/cccp/chemistry/network.py").read_bytes()
    schema = "network-science.candidate.schema.json"
    packaged = files("cccp.chemistry").joinpath("contracts", schema).read_bytes()
    assert packaged == (ROOT / "src/cccp/chemistry/contracts" / schema).read_bytes()
    corpus = json.loads(
        (ROOT / "tests/fixtures/acp3/network/candidate-corpus.json").read_text(encoding="utf-8")
    )
    for case in corpus["cases"]:
        page = copy.deepcopy(corpus["base_page"])
        for change in case["changes"]:
            parent = page
            for key in change["path"][:-1]:
                parent = parent[int(key) if isinstance(parent, list) else key]
            key = change["path"][-1]
            parent[int(key) if isinstance(parent, list) else key] = change["value"]
        try:
            science = network.NetworkScience.from_dict(page["science"])
        except ValueError:
            assert not case["expected"]["science"], case["name"]
        else:
            assert case["expected"]["science"], case["name"]
            assert network.NetworkScience.from_dict(science.to_dict()) == science
    result = {
        "status": "PASS",
        "scope": "standalone CCCP wheel offline target install; candidate science only",
        "platform_imports_blocked": True,
        "wheel": args.wheel.name,
        "wheel_sha256": hashlib.sha256(args.wheel.read_bytes()).hexdigest(),
        "schema_sha256": hashlib.sha256(packaged).hexdigest(),
        "shared_science_cases": len(corpus["cases"]),
    }
    body = json.dumps(result, indent=2) + "\n"
    if args.receipt:
        args.receipt.write_text(body, encoding="utf-8")
    print(body, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
