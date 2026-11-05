"""Read-only integrity check for the ACP3 research-plan fixture corpus.

The fixtures under ``positive/`` and ``negative/`` are the checked-in single
source: the expected plan JSON is stored byte-exactly, so determinism is pinned
by *data* rather than by a self-comparison.  This helper re-runs the compiler on
every positive IR (the output must be byte-identical to the stored plan) and
re-runs every negative IR (it must be refused with the stored refusal record).
It never writes a file — regeneration is done by hand through the canonical
codec when the corpus intentionally changes.

Run with ``$env:PYTHONPATH="src"; python tests/fixtures/acp3/research_plan/_build_fixtures.py``.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from cccp.chemistry.ir.codec import research_ir_from_json
from cccp.compiler.chemical import compile_research_plan, research_plan_to_json
from cccp.compiler.chemical.refusal import CompilationRefused

ROOT = Path(__file__).resolve().parent

_POSITIVE = ("path-connectivity", "activation-energy")
_NEGATIVE = ("missing-required-evidence", "unknown-electronic-state")


def main() -> int:
    failures: list[str] = []
    for name in _POSITIVE:
        ir = research_ir_from_json(
            (ROOT / "positive" / f"{name}.research-ir.json").read_text(encoding="utf-8")
        )
        expected = (ROOT / "positive" / f"{name}.plan.json").read_text(encoding="utf-8")
        actual = research_plan_to_json(compile_research_plan(ir))
        if actual != expected:
            failures.append(f"{name}: compiled plan is not byte-identical to the fixture")
    for name in _NEGATIVE:
        ir = research_ir_from_json(
            (ROOT / "negative" / f"{name}.research-ir.json").read_text(encoding="utf-8")
        )
        expected = json.loads(
            (ROOT / "negative" / f"{name}.refusal.json").read_text(encoding="utf-8")
        )
        try:
            compile_research_plan(ir)
        except CompilationRefused as exc:
            if exc.to_dict() != expected:
                failures.append(f"{name}: refusal record drifted from the fixture")
            continue
        failures.append(f"{name}: negative fixture was compiled instead of refused")
    if failures:
        print("\n".join(failures))
        return 1
    print(f"{len(_POSITIVE)} positive byte-identical, {len(_NEGATIVE)} negative refused")
    return 0


if __name__ == "__main__":
    sys.exit(main())
