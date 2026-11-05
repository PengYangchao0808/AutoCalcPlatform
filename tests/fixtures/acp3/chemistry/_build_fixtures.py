"""Read-only integrity check for the ACP3 chemistry fixture corpus.

The fixtures under ``positive/`` and ``negative/`` are the checked-in single
source (the B line reads them by path).  This helper re-runs the canonical
round-trip on every positive fixture and asserts that every listed negative
fixture is rejected with its intended error type — it never writes a file.

The A-PR2 semantic negatives (``*.semantic.*.json``) are deliberately **not**
listed here: they decode successfully on purpose (the IR is well formed) and are
rejected by ``cccp.chemistry.semantic`` instead, where
``tests/test_cccp_chemistry_semantic.py`` asserts the exact codes.

Run with ``$env:PYTHONPATH="src"; python tests/fixtures/acp3/chemistry/_build_fixtures.py``.
(The historical file name is kept so a regeneration helper and this check share
one entry point; regeneration is done through the canonical codec by hand when
the corpus intentionally changes.)
"""

from __future__ import annotations

import sys
from pathlib import Path

from cccp.chemistry.ir import codec

ROOT = Path(__file__).resolve().parent

_POSITIVE = (
    ("molecular-ir.json", codec.molecular_ir_from_json, codec.molecular_ir_to_json),
    ("reaction-ir.json", codec.reaction_ir_from_json, codec.reaction_ir_to_json),
    ("research-ir.json", codec.research_ir_from_json, codec.research_ir_to_json),
    (
        "open-system-charge-balanced.reaction-ir.json",
        codec.reaction_ir_from_json,
        codec.reaction_ir_to_json,
    ),
)

_NEGATIVE = (
    ("stale-revision.molecular-ir.json", codec.molecular_ir_from_json),
    ("unknown-multiplicity-as-singlet.molecular-ir.json", codec.molecular_ir_from_json),
    ("unknown-field.molecular-ir.json", codec.molecular_ir_from_json),
    ("charge-imbalance.reaction-ir.json", codec.reaction_ir_from_json),
    ("missing-atom-mapping.reaction-ir.json", codec.reaction_ir_from_json),
)


def main() -> int:
    failures: list[str] = []
    for name, decode, encode in _POSITIVE:
        text = (ROOT / "positive" / name).read_text(encoding="utf-8")
        try:
            if encode(decode(text)) != text:
                failures.append(f"{name}: not canonical after round-trip")
        except ValueError as exc:
            failures.append(f"{name}: positive fixture rejected: {exc}")
    for name, decode in _NEGATIVE:
        text = (ROOT / "negative" / name).read_text(encoding="utf-8")
        try:
            decode(text)
        except ValueError:
            continue
        failures.append(f"{name}: negative fixture was accepted")
    if failures:
        print("\n".join(failures))
        return 1
    print(f"{len(_POSITIVE)} positive canonical, {len(_NEGATIVE)} negative rejected")
    return 0


if __name__ == "__main__":
    sys.exit(main())
