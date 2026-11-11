"""Read prepared frequency evidence for one task.

The network must be able to say "this task has 1 imaginary mode" without
parsing a QC log on a GET. This module therefore reads only what the task
already published: ``RESULT/result_manifest.json`` and the JSON payload of its
frequency products. No log parsing, no remote fetch, no preparation.

The result is evidence, never a conclusion: it reports mode counts and the
imaginary values the producer wrote, and leaves "is this a true TS?" to the
scientific validators.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

__all__ = ["EVIDENCE_SCHEMA", "frequency_evidence"]

logger = logging.getLogger(__name__)

EVIDENCE_SCHEMA = "acp3.chemistry.frequency-evidence.v1"
#: Product kinds a producer may use for a frequency payload.
FREQUENCY_PRODUCT_KINDS = ("frequency_modes", "frequency_report")
MAX_PRODUCTS = 8
MAX_PRODUCT_BYTES = 2_000_000
MAX_IMAGINARY_VALUES = 8
RESULT_DIRNAME = "RESULT"
MANIFEST_FILENAME = "result_manifest.json"


def _mode_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    modes = payload.get("modes")
    if isinstance(modes, list):
        return [row for row in modes if isinstance(row, dict)]
    return []


def _frequency_values(payload: dict[str, Any]) -> list[float]:
    rows = _mode_rows(payload)
    if rows:
        values = []
        for row in rows:
            value = row.get("frequency_cm1")
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                values.append(float(value))
        return values
    raw = payload.get("frequencies")
    if isinstance(raw, list):
        return [
            float(value)
            for value in raw
            if isinstance(value, (int, float)) and not isinstance(value, bool)
        ]
    return []


def _source_evidence(product: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    values = _frequency_values(payload)
    imaginary = sorted(value for value in values if value < 0)
    declared = payload.get("imaginary_modes")
    declared_count = len(declared) if isinstance(declared, list) else None
    return {
        "product_id": str(product.get("id") or ""),
        "label": str(product.get("label") or ""),
        "path": str(product.get("path") or ""),
        "kind": str(product.get("kind") or ""),
        "mode_count": len(values) if values else declared_count or 0,
        "imaginary_count": len(imaginary) if imaginary else (declared_count or 0),
        "imaginary": [round(value, 3) for value in imaginary[:MAX_IMAGINARY_VALUES]],
        "imaginary_truncated": len(imaginary) > MAX_IMAGINARY_VALUES,
        "lowest_mode_cm1": round(min(values), 3) if values else None,
        "has_imaginary": bool(imaginary) or bool(declared_count),
        "normal_modes_available": bool(payload.get("normal_modes_available")),
    }


def frequency_evidence(task_dir: Path) -> dict[str, Any]:
    """Read the task's prepared frequency products (bounded, local, read-only)."""
    result: dict[str, Any] = {
        "schema": EVIDENCE_SCHEMA,
        "state": "absent",
        "sources": [],
        "truncated": False,
        "reasons": [],
    }
    result_dir = Path(task_dir) / RESULT_DIRNAME
    manifest_path = result_dir / MANIFEST_FILENAME
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        result["reasons"].append("result_manifest_missing")
        return result
    except (OSError, ValueError) as exc:
        logger.debug("unreadable result manifest under %s: %s", result_dir, exc)
        result["state"] = "unavailable"
        result["reasons"].append("result_manifest_unreadable")
        return result
    products = manifest.get("products") if isinstance(manifest, dict) else None
    if not isinstance(products, list):
        result["state"] = "unavailable"
        result["reasons"].append("result_manifest_malformed")
        return result
    wanted = [
        product
        for product in products
        if isinstance(product, dict) and product.get("kind") in FREQUENCY_PRODUCT_KINDS
    ]
    if not wanted:
        result["reasons"].append("no_frequency_product")
        return result
    if len(wanted) > MAX_PRODUCTS:
        wanted = wanted[:MAX_PRODUCTS]
        result["truncated"] = True
        result["reasons"].append("frequency_product_budget_exceeded")
    root = result_dir.resolve()
    for product in wanted:
        relative = str(product.get("path") or "")
        candidate = (result_dir / relative).resolve()
        # A product path is RESULT-relative by contract; never read outside it.
        if not candidate.is_relative_to(root) or not candidate.is_file():
            result["reasons"].append("frequency_product_missing")
            continue
        try:
            if candidate.stat().st_size > MAX_PRODUCT_BYTES:
                result["reasons"].append("frequency_product_over_budget")
                continue
            payload = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            result["reasons"].append("frequency_product_unreadable")
            continue
        if not isinstance(payload, dict):
            result["reasons"].append("frequency_product_malformed")
            continue
        result["sources"].append(_source_evidence(product, payload))
    if result["sources"]:
        result["state"] = "read"
    elif result["state"] == "absent":
        result["state"] = "unavailable"
    return result
