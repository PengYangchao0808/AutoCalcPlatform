"""Read prepared electronic-energy evidence for one task.

Same contract as the frequency reader: only what the task already published
(``RESULT/result_manifest.json`` + its ``energy_report`` products) is read, and
nothing is derived. Deliberately **no comparison**: the reader reports each
value with the conditions the producer declared and a digest of those
conditions, so a surface can show which values share a level. Whether a numeric
comparison is scientifically allowed stays with the reviewed validators.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
from pathlib import Path
from typing import Any

__all__ = ["ENERGY_PRODUCT_SCHEMA", "EVIDENCE_SCHEMA", "energy_evidence"]

logger = logging.getLogger(__name__)

EVIDENCE_SCHEMA = "acp3.chemistry.energy-evidence.v1"
#: Wire schema of the per-step energy document (single writer in ACP).
ENERGY_PRODUCT_SCHEMA = "acp_energy_product_v1"
ENERGY_PRODUCT_KINDS = ("energy_report",)
MAX_PRODUCTS = 16
MAX_PRODUCT_BYTES = 1_000_000
RESULT_DIRNAME = "RESULT"
MANIFEST_FILENAME = "result_manifest.json"
#: Declared fields that decide "same level". A missing value stays ``None``.
CONDITION_FIELDS = ("method", "basis", "solvent", "charge", "multiplicity")


def _condition_digest(document: dict[str, Any], metadata: dict[str, Any]) -> str:
    declared = {field: document.get(field, metadata.get(field)) for field in CONDITION_FIELDS}
    payload = json.dumps(declared, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _source_evidence(product: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
    metadata = product.get("metadata") if isinstance(product.get("metadata"), dict) else {}
    value = payload.get("energy_hartree")
    return {
        "product_id": str(product.get("id") or ""),
        "label": str(product.get("label") or ""),
        "path": str(product.get("path") or ""),
        "step_id": str(payload.get("step_id") or ""),
        "step_kind": str(payload.get("step_kind") or ""),
        "energy_hartree": round(float(value), 8),
        "unit": str(payload.get("unit") or ""),
        "method": payload.get("method") if isinstance(payload.get("method"), str) else None,
        "source": str(payload.get("source") or ""),
        "condition_digest": _condition_digest(payload, metadata),
        "conditions": {
            field: payload.get(field, metadata.get(field)) for field in CONDITION_FIELDS
        },
    }


def energy_evidence(task_dir: Path) -> dict[str, Any]:
    """Read the task's prepared ``energy_report`` products (bounded, local, read-only)."""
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
        if isinstance(product, dict) and product.get("kind") in ENERGY_PRODUCT_KINDS
    ]
    if not wanted:
        result["reasons"].append("no_energy_product")
        return result
    if len(wanted) > MAX_PRODUCTS:
        wanted = wanted[:MAX_PRODUCTS]
        result["truncated"] = True
        result["reasons"].append("energy_product_budget_exceeded")
    root = result_dir.resolve()
    for product in wanted:
        candidate = (result_dir / str(product.get("path") or "")).resolve()
        if not candidate.is_relative_to(root) or not candidate.is_file():
            result["reasons"].append("energy_product_missing")
            continue
        try:
            if candidate.stat().st_size > MAX_PRODUCT_BYTES:
                result["reasons"].append("energy_product_over_budget")
                continue
            payload = json.loads(candidate.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            result["reasons"].append("energy_product_unreadable")
            continue
        if not isinstance(payload, dict) or payload.get("schema_version") != ENERGY_PRODUCT_SCHEMA:
            result["reasons"].append("energy_product_malformed")
            continue
        value = payload.get("energy_hartree")
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(float(value))
            or payload.get("unit") != "hartree"
        ):
            result["reasons"].append("energy_product_invalid_value")
            continue
        result["sources"].append(_source_evidence(product, payload))
    if result["sources"]:
        result["state"] = "read"
    elif result["state"] == "absent":
        result["state"] = "unavailable"
    return result
