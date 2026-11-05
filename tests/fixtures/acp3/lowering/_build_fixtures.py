"""Read-only integrity check for the ACP3 lowering fixture corpus (A-PR4).

The fixtures under ``positive/`` and ``negative/`` are the checked-in single
source: the expected ``Recipe`` JSON and the expected refusal records are stored
byte-exactly, so determinism is pinned by *data* rather than by a self-comparison.
This helper re-runs the lowering adapter on every positive case (the output must
be byte-identical to the stored recipe) and on every negative case of the
manifest (it must be refused with the stored refusal record).  It never writes a
file 閳?regeneration is done by hand through the canonical encoders when the
corpus intentionally changes.

Run with ``$env:PYTHONPATH="src"; python tests/fixtures/acp3/lowering/_build_fixtures.py``.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from cccp.compiler.chemical import (
    CapabilitySnapshotMetadata,
    CapabilityView,
    FixtureCapabilityCatalog,
    LoweringRefused,
    compute_snapshot_digest,
    lower_plan,
    research_plan_from_json,
)

ROOT = Path(__file__).resolve().parent
CATALOG = ROOT.parent / "catalog" / "capability_catalog_snapshot.fixture.json"
PLAN_FIXTURES = ROOT.parent / "research_plan" / "positive"

_POSITIVE = ("path-connectivity", "activation-energy")
#: Cases whose plan is the shipped ``research_plan`` fixture (one single source).
_SHARED_PLANS = frozenset({"activation-energy"})



class _DeferredSnapshotPort:
    """A port that loads a snapshot file on first use (refusal stays typed)."""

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


def _plan_of(case: dict[str, Any]):
    source = case["plan"]
    if source.startswith("research_plan/"):
        name = source.split("/", 1)[1]
        return research_plan_from_json(
            (PLAN_FIXTURES / f"{name}.plan.json").read_text(encoding="utf-8")
        )
    return research_plan_from_json((ROOT / "negative" / source).read_text(encoding="utf-8"))


def _catalog_of(case: dict[str, Any]):
    source = case["catalog"]
    if source == "fixture":
        return FixtureCapabilityCatalog.from_path(CATALOG)
    return _DeferredSnapshotPort(ROOT / "negative" / source)


def main() -> int:
    failures: list[str] = []
    catalog = FixtureCapabilityCatalog.from_path(CATALOG)
    if catalog.snapshot_digest() != compute_snapshot_digest(
        schema_version=1, capabilities=catalog.capabilities()
    ):
        failures.append("catalog: snapshot digest does not verify")
    for name in _POSITIVE:
        plan_path = (
            PLAN_FIXTURES / f"{name}.plan.json"
            if name in _SHARED_PLANS
            else ROOT / "positive" / f"{name}.plan.json"
        )
        plan = research_plan_from_json(plan_path.read_text(encoding="utf-8"))
        expected = (ROOT / "positive" / f"{name}.recipe.json").read_text(encoding="utf-8")
        if lower_plan(plan, catalog=catalog).recipe.to_json() != expected:
            failures.append(f"{name}: lowered recipe is not byte-identical to the fixture")
    cases = json.loads((ROOT / "negative" / "cases.json").read_text(encoding="utf-8"))["cases"]
    for case in cases:
        expected = json.loads((ROOT / "negative" / case["refusal"]).read_text(encoding="utf-8"))
        try:
            lower_plan(_plan_of(case), catalog=_catalog_of(case))
        except LoweringRefused as exc:
            if exc.to_dict() != expected:
                failures.append(f"{case['case']}: refusal record drifted from the fixture")
            continue
        failures.append(f"{case['case']}: negative case was lowered instead of refused")
    if failures:
        print("\n".join(failures))
        return 1
    print(
        f"{len(_POSITIVE)} positive byte-identical, "
        f"{len(cases)} negative refused, catalog digest verified"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())



