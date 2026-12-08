"""Canonical ``structure_viewer_v1`` contract — thin policy + entry-id helpers.

This module produces the per-job structure catalog consumed by the frontend
structure-viewer tab.  It is a **thin policy layer**: it selects a source and
delegates to existing authoritative readers (``acp.results.manifest``,
``acp.confsearch.manifest``, ``acp.results.frame_candidate_geometry``,
``acp.compat.legacy.manifests``).  It must **never** re-implement workflow
parsing or duplicate ``StructureSourceService``.

Design doc reference: ``docs/archive/2026-10-16/history/ACP_Structure_Viewer_Modification_Plan.md`` §4.1.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

__all__ = [
    "CONFORMER_KEY_LIMIT",
    "CONFORMER_ROW_STATUSES",
    "CONFORMER_STATUSES",
    "DFT_NOT_CONNECTED",
    "DFT_STATUSES",
    "StructureViewerEntry",
    "StructureViewerGroup",
    "StructureViewerPayload",
    "StructureViewerError",
    "build_species_conformer_metadata",
    "build_structure_viewer_payload",
    "conformer_rows_from_payload",
    "make_manual_entry",
    "compute_overlay",
    "confsearch_entry_id",
    "normalize_conformer_metadata",
    "normalize_dft",
    "normalize_initial_guess_geometries",
    "normalize_key_conformers",
    "pes_entry_id",
    "batch_entry_id",
    "simple_entry_id",
    "scan_entry_id",
    "irc_entry_id",
    "tsmode_entry_id",
    "manual_entry_id",
    "legacy_entry_id",
    "resolve_collision",
]

logger = logging.getLogger(__name__)

# ── Schema version ──────────────────────────────────────────────────────────

_SCHEMA_VERSION = "structure_viewer_v1"

# ── Primary source files for revision computation (fixed order) ─────────────
# Each tuple is (relative_path, filename_for_hash).
_REVISION_SOURCES: list[tuple[str, str]] = [
    ("RESULT/result_manifest.json", "result_manifest.json"),
    ("RESULT/confsearch/confsearch_manifest.json", "confsearch_manifest.json"),
    ("RESULT/pes_search/pes_profile.json", "pes_profile.json"),
    ("RESULT/pes_search/pes_recommendations.json", "pes_recommendations.json"),
    ("RESULT/pes_search/pes_review.json", "pes_review.json"),
    ("RESULT/trajectories/irc_trajectory.json", "irc_trajectory.json"),
]

_DEFAULT_TEMPERATURE_K = 298.15


def _number(value: Any) -> float | None:
    """Return a finite float or None."""
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


# ── Display-label normalization ─────────────────────────────────────────────

_FORMAL_RESULT_FALLBACK_LABEL = "计算结果"
_OPTIMIZE_RESULT_LABEL = "优化结果"
_TS_OPTIMIZE_RESULT_LABEL = "TS 优化结果"
_SIMPLE_RESULT_LABELS: dict[str, str] = {
    "singlepoint": "单点能计算结构",
    "frequency": "频率计算结构",
}
_OPTIMIZE_WORKFLOW_KEYS = frozenset(
    {"batch", "batchoptimize", "optimize", "xtb-optimize", "xtb_optimize"}
)
_INPUT_LABEL_RE = re.compile(r"^input\b", re.IGNORECASE)
_TS_LABEL_RE = re.compile(r"\bTS\b", re.IGNORECASE)


def _normalize_display_label(
    label: str,
    source_kind: str,
    workflow: str | None = None,
) -> str:
    """Normalize a formal-result display label at projection time.

    The BatchOptimize engine labels CLI ``--items-file`` products as
    ``"{item.name} ({tag}, {profile})"`` where ``item.name`` defaults to
    ``"input"`` — hence historical ``"input (TS, opt_freq)"`` labels in
    ``result_manifest.json``.  The structure viewer must never surface that
    raw ``input`` prefix as the main title of a *formal result*, so it is
    replaced with a workflow-appropriate label here.  Stored data is never
    rewritten.

    Rules:
        * ``source_kind != "formal_result"`` → label unchanged (input
          structures keep their original name).
        * Label not starting with ``input`` → unchanged.
        * Optimize-family workflows → ``"TS 优化结果"`` when the label
          carries a TS tag, else ``"优化结果"``.
        * Simple ``singlepoint``/``frequency`` → dedicated Chinese labels.
        * Anything else → ``"计算结果"``.

    Args:
        label: Raw product label from the result manifest.
        source_kind: Entry source kind (``"formal_result"``,
            ``"calculation_input"``, ...).
        workflow: Optional workflow hint (``"batch"``, ``"optimize"``,
            ``"singlepoint"``, ``"frequency"``, ...).

    Returns:
        The normalized label, or ``label`` unchanged.
    """
    if source_kind != "formal_result" or not label:
        return label
    if not _INPUT_LABEL_RE.match(label):
        return label
    workflow_key = (workflow or "").lower()
    if workflow_key in _OPTIMIZE_WORKFLOW_KEYS:
        if _TS_LABEL_RE.search(label):
            return _TS_OPTIMIZE_RESULT_LABEL
        return _OPTIMIZE_RESULT_LABEL
    simple_label = _SIMPLE_RESULT_LABELS.get(workflow_key)
    if simple_label is not None:
        return simple_label
    return _FORMAL_RESULT_FALLBACK_LABEL


# ── Exceptions ──────────────────────────────────────────────────────────────


class StructureViewerError(Exception):
    """Raised when the structure-viewer payload cannot be built."""


# ── Frozen dataclasses ──────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class StructureViewerGeometry:
    """Geometry reference for an entry.

    Attributes:
        endpoint: Relative API suffix (e.g.
            ``/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry``).
        format: Geometry format string (default ``"xyz"``).
    """

    endpoint: str = ""
    format: str = "xyz"

    def to_dict(self) -> dict[str, Any]:
        """Serialise to JSON-safe dict."""
        return {"endpoint": self.endpoint, "format": self.format}


@dataclass(frozen=True, slots=True)
class StructureViewerEnergy:
    """Energy information for an entry.

    Attributes:
        value: Energy value in the given unit.
        unit: Energy unit (e.g. ``"hartree"``).
        kind: Energy kind (``"electronic"``, ``"gibbs"``, ``"enthalpy"``).
        temperature_k: Temperature for Gibbs/enthalpy, if applicable.
    """

    value: float | None = None
    unit: str = "hartree"
    kind: str = "electronic"
    temperature_k: float | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialise to JSON-safe dict."""
        d: dict[str, Any] = {"value": self.value, "unit": self.unit, "kind": self.kind}
        if self.temperature_k is not None:
            d["temperature_k"] = self.temperature_k
        return d


@dataclass(frozen=True, slots=True)
class StructureViewerSource:
    """Source provenance for an entry.

    Attributes:
        kind: One of ``formal_result``, ``algorithm_recommendation``,
            ``manual_review``, ``last_valid_cycle``, ``calculation_input``,
            ``manual_file``, ``confsearch_manifest``.
        product_id: Result-manifest product id, if applicable.
        frame_index: Trajectory frame index, if applicable.
        geometry_ref: Relative path to the geometry file on disk.
    """

    kind: str = ""
    product_id: str | None = None
    frame_index: int | None = None
    geometry_ref: str | None = None
    confirmed: bool | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialise to JSON-safe dict."""
        d: dict[str, Any] = {"kind": self.kind}
        if self.product_id is not None:
            d["product_id"] = self.product_id
        if self.frame_index is not None:
            d["frame_index"] = self.frame_index
        if self.geometry_ref is not None:
            d["geometry_ref"] = self.geometry_ref
        if self.confirmed is not None:
            d["confirmed"] = self.confirmed
        return d


@dataclass(frozen=True, slots=True)
class StructureViewerVibrations:
    """Vibration availability for an entry.

    Attributes:
        available: Whether vibration data is available.
        endpoint: Relative API suffix for vibration data, if available.
        imaginary_count: Number of imaginary modes (``freq < 0``), or ``None``
            when unavailable or not yet probed.
        source: Data provenance (``"product"`` or ``"historical_projection"``),
            or ``None`` when unavailable.
    """

    available: bool = False
    endpoint: str | None = None
    imaginary_count: int | None = None
    source: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialise to JSON-safe dict."""
        return {
            "available": self.available,
            "endpoint": self.endpoint,
            "imaginary_count": self.imaginary_count,
            "source": self.source,
        }


@dataclass(frozen=True, slots=True)
class StructureViewerEntry:
    """One structure entry in the viewer catalog.

    Attributes:
        id: Stable deterministic entry id.
        group_id: Id of the parent group.
        label: Human-readable label.
        role: Structural role (``"minimum"``, ``"ts"``, ``"endpoint"``, etc.).
        status: Entry status (``"completed"``, ``"failed"``, etc.).
        geometry: Geometry reference.
        energy: Energy information.
        relative_energy_kcal: Energy relative to the group minimum (kcal/mol).
        boltzmann_weight: Boltzmann weight (0–1), if computable.
        weight_source: Where the weight came from (``"censo"``, ``"xtb"``,
            ``"dft"``, ``"computed"``), when the manifest declares it.
        source: Source provenance.
        badges: List of display badges.
        vibrations: Vibration availability.
    """

    id: str
    group_id: str = ""
    label: str = ""
    role: str = ""
    status: str = "completed"
    geometry: StructureViewerGeometry = field(default_factory=StructureViewerGeometry)
    energy: StructureViewerEnergy = field(default_factory=StructureViewerEnergy)
    relative_energy_kcal: float | None = None
    boltzmann_weight: float | None = None
    weight_source: str | None = None
    source: StructureViewerSource = field(default_factory=StructureViewerSource)
    badges: tuple[str, ...] = ()
    vibrations: StructureViewerVibrations = field(default_factory=StructureViewerVibrations)

    def to_dict(self) -> dict[str, Any]:
        """Serialise to the doc §4.1 entry JSON shape."""
        return {
            "id": self.id,
            "group_id": self.group_id,
            "label": self.label,
            "role": self.role,
            "status": self.status,
            "geometry": self.geometry.to_dict(),
            "energy": self.energy.to_dict(),
            "relative_energy_kcal": self.relative_energy_kcal,
            "boltzmann_weight": self.boltzmann_weight,
            "weight_source": self.weight_source,
            "source": self.source.to_dict(),
            "badges": list(self.badges),
            "vibrations": self.vibrations.to_dict(),
        }


@dataclass(frozen=True, slots=True)
class StructureViewerGroup:
    """A logical grouping of entries (e.g. "final_conformers").

    Attributes:
        id: Group identifier.
        label: Human-readable label.
        kind: Group kind (``"ensemble"``, ``"scan"``, etc.).
    """

    id: str
    label: str = ""
    kind: str = ""

    def to_dict(self) -> dict[str, Any]:
        """Serialise to JSON-safe dict."""
        return {"id": self.id, "label": self.label, "kind": self.kind}


@dataclass(frozen=True, slots=True)
class StructureViewerPayload:
    """Top-level structure-viewer payload (doc §4.1).

    Attributes:
        schema_version: Always ``"structure_viewer_v1"``.
        job_id: The job identifier.
        workflow: The workflow name.
        job_status: The job status at payload build time.
        revision: Content fingerprint for change detection.
        default_entry_id: The entry id to select by default.
        groups: Ordered list of entry groups.
        entries: Ordered list of structure entries.
        warnings: Accumulated non-fatal warnings.
        ensemble_thermo: Parsed ``ensemble_thermo.json`` (``conformers`` key
            stripped) for Confsearch jobs; ``None`` otherwise or when absent.
    """

    schema_version: str = _SCHEMA_VERSION
    job_id: str = ""
    workflow: str = ""
    job_status: str = ""
    revision: str = "empty"
    default_entry_id: str | None = None
    groups: tuple[StructureViewerGroup, ...] = ()
    entries: tuple[StructureViewerEntry, ...] = ()
    warnings: tuple[str, ...] = ()
    ensemble_thermo: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        """Serialise to the doc §4.1 JSON shape."""
        return {
            "schema_version": self.schema_version,
            "job_id": self.job_id,
            "workflow": self.workflow,
            "job_status": self.job_status,
            "revision": self.revision,
            "default_entry_id": self.default_entry_id,
            "groups": [g.to_dict() for g in self.groups],
            "entries": [e.to_dict() for e in self.entries],
            "warnings": list(self.warnings),
            "ensemble_thermo": self.ensemble_thermo,
        }


# ── Entry-id helpers ────────────────────────────────────────────────────────
# Pure functions; todos 2-6 import and reuse these.


def confsearch_entry_id(
    conformer_id: str | None = None,
    rank: int | None = None,
) -> str:
    """Build a Confsearch entry id.

    Prefers ``conformer_id``; falls back to ``conf_rank_<rank>``.

    Args:
        conformer_id: Conformer identifier from the manifest (e.g. ``"0001"``).
        rank: Numeric rank (1-based) when conformer_id is unavailable.

    Returns:
        Deterministic entry id string.
    """
    if conformer_id is not None:
        return f"conf_{conformer_id}"
    if rank is not None:
        return f"conf_rank_{rank}"
    return "conf_unknown"


def pes_entry_id(candidate_id: str) -> str:
    """Build a PES entry id from a candidate id.

    Args:
        candidate_id: PES candidate identifier.

    Returns:
        Deterministic entry id string.
    """
    return f"pes_{candidate_id}"


def batch_entry_id(item_id: str) -> str:
    """Build a BatchOptimize entry id from an item id.

    Args:
        item_id: Batch item identifier.

    Returns:
        Deterministic entry id string.
    """
    return f"batch_{item_id}"


def simple_entry_id(step_kind: str) -> str:
    """Build a simple-workflow entry id from a step kind.

    Args:
        step_kind: Calculation step kind (e.g. ``"optimize"``, ``"singlepoint"``).

    Returns:
        Deterministic entry id string.
    """
    return f"simple_{step_kind}"


def scan_entry_id(frame_index: int) -> str:
    """Build a scan entry id from a frame index.

    Args:
        frame_index: 0-based scan frame index.

    Returns:
        Deterministic entry id string.
    """
    return f"scan_frame_{frame_index}"


def irc_entry_id(endpoint: str, frame_index: int) -> str:
    """Build an IRC entry id from endpoint direction and frame index.

    Args:
        endpoint: IRC endpoint direction (``"forward"`` or ``"reverse"``).
        frame_index: 0-based frame index.

    Returns:
        Deterministic entry id string.
    """
    return f"irc_{endpoint}_{frame_index}"


def tsmode_entry_id(step: str) -> str:
    """Build a tsmode entry id from a step label.

    Args:
        step: Step label (e.g. ``"optimized"``, ``"source"``).

    Returns:
        Deterministic entry id string.
    """
    return f"tsmode_{step}"


def manual_entry_id(relpath: str) -> str:
    """Build a manual-file entry id from a relative path.

    The hash is deterministic and collision-resistant.

    Args:
        relpath: Relative file path.

    Returns:
        ``manual_<sha256(relpath)[:12]>``
    """
    digest = hashlib.sha256(relpath.encode("utf-8")).hexdigest()[:12]
    return f"manual_{digest}"


def legacy_entry_id(relpath: str) -> str:
    """Build a legacy-fallback entry id from a relative path.

    Args:
        relpath: Relative file path.

    Returns:
        ``legacy_<sha256(relpath)[:12]>``
    """
    digest = hashlib.sha256(relpath.encode("utf-8")).hexdigest()[:12]
    return f"legacy_{digest}"


def resolve_collision(entry_id: str, geometry_ref: str) -> str:
    """Append a geometry-based suffix to resolve an identity collision.

    When two entries would share the same id, the caller invokes this with
    the geometry reference to produce a unique variant.

    Args:
        entry_id: The base entry id (e.g. ``"conf_0001"``).
        geometry_ref: Geometry file reference (e.g. ``"conformers/conf_0001.xyz"``).

    Returns:
        ``entry_id`` when no collision, or
        ``entry_id_<sha256(geometry_ref)[:6]>`` on collision.
    """
    suffix = hashlib.sha256(geometry_ref.encode("utf-8")).hexdigest()[:6]
    return f"{entry_id}_{suffix}"


# ── Contract A — species conformer metadata ─────────────────────────────────
# ``docs/reference/next-change/ACP_NEXT_Molecule_Workspace_Implementation_20261203.md``
# §1.  A species node's ``metadata`` carries at most three key conformers, an
# explicit conformer status, a closed DFT status and initial-guess geometry
# pointers.  Everything here is a pure reshape of already-produced catalog rows:
# no file is read, no identity/energy is recomputed and missing data stays an
# explicit empty state (``not_registered`` / ``not_connected``), never a guessed
# value.  A conformer is never invented from an ``initial_guess`` geometry.

#: Upper bound of ``metadata.key_conformers`` (contract A §1).
CONFORMER_KEY_LIMIT = 3

#: Closed ``metadata.dft.status`` enum (contract A §1).
DFT_STATUSES: tuple[str, ...] = (
    "not_connected",
    "not_planned",
    "not_computed",
    "failed",
    "partial",
    "synthetic",
    "available",
)

#: Closed ``metadata.conformer_status`` enum.
CONFORMER_STATUSES: tuple[str, ...] = ("not_registered", "available", "not_connected")

#: Closed per-conformer ``status`` enum.
CONFORMER_ROW_STATUSES: tuple[str, ...] = ("available", "pending", "unreadable")

_DFT_STATUS_LABELS: dict[str, str] = {
    "not_connected": "DFT 结果尚未接入",
    "not_planned": "DFT 未计划",
    "not_computed": "DFT 未计算",
    "failed": "DFT 计算失败",
    "partial": "DFT 部分结果可用",
    "synthetic": "DFT 合成演示",
    "available": "DFT 可用",
}

#: Explicit empty state for a species whose DFT evidence is not connected.
DFT_NOT_CONNECTED: dict[str, str] = {
    "status": "not_connected",
    "label": _DFT_STATUS_LABELS["not_connected"],
}

#: ``structure_viewer`` carries relative energies in kcal/mol; contract A names
#: the field in kJ/mol.  Conversion only — never an energy model.
_KCAL_TO_KJ = 4.184

#: Deterministic "no rank" sort sentinel: ranked rows sort before unranked ones.
_UNRANKED = 10**9

#: Group id the Confsearch resolver assigns to its conformer entries.
_CONFORMER_GROUP_ID = "final_conformers"


def _as_text(value: Any) -> str:
    """Return a stripped string for *value* (``""`` for ``None``)."""
    if value is None:
        return ""
    return str(value).strip()


def _as_int_or_none(value: Any) -> int | None:
    """Return *value* as ``int`` when it carries a usable number, else ``None``."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _as_mapping(value: Any) -> Mapping[str, Any]:
    """Return *value* when it is a mapping, else an empty mapping."""
    return value if isinstance(value, Mapping) else {}


def normalize_dft(value: Any) -> dict[str, str]:
    """Return the closed contract-A ``dft`` object for *value*.

    An absent, malformed or out-of-enum status degrades to the explicit
    ``not_connected`` empty state; it is never upgraded to a plausible value.
    """
    source = _as_mapping(value)
    status = _as_text(source.get("status"))
    if status not in DFT_STATUSES:
        return dict(DFT_NOT_CONNECTED)
    return {"status": status, "label": _as_text(source.get("label")) or _DFT_STATUS_LABELS[status]}


def _conformer_row_status(value: Any) -> str:
    """Map a structure-viewer entry status onto the closed conformer enum."""
    text = _as_text(value).lower()
    if text in CONFORMER_ROW_STATUSES:
        return text
    if text == "completed":
        return "available"
    if text in ("failed", "unreadable"):
        return "unreadable"
    # queued/running/waiting_review/unknown: never claim the geometry is usable
    return "pending"


def _rank_of(row: Mapping[str, Any]) -> int | None:
    """Return the declared conformer rank, else ``None`` (never inferred)."""
    rank = _as_int_or_none(row.get("rank"))
    if rank is not None and rank > 0:
        return rank
    for badge in row.get("badges") or []:
        match = re.fullmatch(r"rank-(\d+)", _as_text(badge))
        if match:
            return int(match.group(1))
    return None


def _conformer_status_of(row: Mapping[str, Any]) -> str:
    """Return the per-conformer status, preferring an explicit enum value."""
    explicit = _as_text(row.get("status")).lower()
    if explicit in CONFORMER_ROW_STATUSES:
        return explicit
    return _conformer_row_status(explicit)


def normalize_key_conformers(rows: Any) -> list[dict[str, Any]]:
    """Normalize at most :data:`CONFORMER_KEY_LIMIT` contract-A conformer rows.

    Deterministic order is ``(source_task_id, rank, conformer_id)`` with
    unranked rows after ranked rows of the same task.  A row without either a
    ``conformer_id`` or a ``geometry_ref`` has no identity to point at and is
    dropped; nothing is synthesised for a missing energy, weight or rank.
    Labels of unranked rows never claim "lowest energy"/"best conformer".
    """
    normalized: list[dict[str, Any]] = []
    for raw in rows or []:
        row = _as_mapping(raw)
        if not row:
            continue
        conformer_id = _as_text(row.get("conformer_id")) or _as_text(row.get("id"))
        geometry_ref = _as_text(row.get("geometry_ref"))
        source = _as_mapping(row.get("source"))
        if not geometry_ref:
            geometry_ref = _as_text(source.get("geometry_ref"))
        if not conformer_id and not geometry_ref:
            continue
        rank = _rank_of(row)
        relative_kj = _number(row.get("relative_energy_kj"))
        if relative_kj is None:
            relative_kcal = _number(row.get("relative_energy_kcal"))
            if relative_kcal is not None:
                relative_kj = relative_kcal * _KCAL_TO_KJ
        source_task_id = _as_text(row.get("source_task_id"))
        source_label = _as_text(row.get("source_label"))
        selection_reason = _as_text(row.get("selection_reason"))
        if not selection_reason:
            if rank is not None:
                selection_reason = f"{source_label or 'Confsearch'} rank {rank}"
            else:
                # Unranked rows are ordered by source only; never "lowest".
                selection_reason = f"{source_label or 'Confsearch'} source order"
        normalized.append(
            {
                "conformer_id": conformer_id or None,
                "label": _as_text(row.get("label")) or None,
                "rank": rank,
                "relative_energy_kj": relative_kj,
                "boltzmann_weight": _number(row.get("boltzmann_weight")),
                "geometry_ref": geometry_ref or None,
                "source_task_id": source_task_id or None,
                "source_label": source_label or None,
                "method_label": _as_text(row.get("method_label")) or None,
                "status": _conformer_status_of(row),
                "selection_reason": selection_reason,
            }
        )
    normalized.sort(
        key=lambda item: (
            item["source_task_id"] or "",
            item["rank"] if item["rank"] is not None else _UNRANKED,
            item["conformer_id"] or item["geometry_ref"] or "",
        )
    )
    return normalized[:CONFORMER_KEY_LIMIT]


def normalize_initial_guess_geometries(rows: Any) -> list[dict[str, Any]]:
    """Normalize initial-guess geometry pointers (never conformers).

    ``initial_guess`` is a starting geometry, not a conformer (contract A §1):
    these rows live in their own field and never leak into ``key_conformers``.
    A row without a ``geometry_ref`` carries no pointer and is dropped.
    """
    normalized: list[dict[str, Any]] = []
    for raw in rows or []:
        row = _as_mapping(raw)
        if not row:
            continue
        geometry_ref = _as_text(row.get("geometry_ref"))
        if not geometry_ref:
            continue
        status = _as_text(row.get("status")).lower()
        if status not in ("available", "pending", "unavailable"):
            status = "unavailable"
        normalized.append(
            {
                "geometry_ref": geometry_ref,
                "label": _as_text(row.get("label")) or None,
                "source": _as_text(row.get("source")) or None,
                "status": status,
            }
        )
    normalized.sort(key=lambda item: item["geometry_ref"])
    return normalized


def normalize_conformer_metadata(metadata: Any) -> dict[str, Any]:
    """Return the four contract-A fields for a species metadata block.

    The status can never contradict the evidence: rows imply ``available`` and
    no rows imply ``not_registered`` (an explicit ``not_connected`` is kept when
    the source declared it and there are no rows).
    """
    source = _as_mapping(metadata)
    rows = normalize_key_conformers(source.get("key_conformers"))
    status = _as_text(source.get("conformer_status"))
    if status not in CONFORMER_STATUSES:
        status = "available" if rows else "not_registered"
    if rows and status == "not_registered":
        status = "available"
    if not rows and status == "available":
        status = "not_registered"
    return {
        "conformer_status": status,
        "key_conformers": rows,
        "dft": normalize_dft(source.get("dft")),
        "initial_guess_geometries": normalize_initial_guess_geometries(
            source.get("initial_guess_geometries")
        ),
    }


def conformer_rows_from_payload(payload: Any, *, task_id: str = "") -> list[dict[str, Any]]:
    """Project one structure-viewer payload's Confsearch entries as conformer rows.

    Only the ``final_conformers`` group is a conformer ensemble; input/scan/TS
    entries are not conformers and are ignored here (the caller keeps their own
    roles).  ``rank`` comes from the entry badges, ``relative_energy_kj`` from
    the catalog's kcal value by unit conversion, and the geometry reference from
    ``source.geometry_ref`` — all existing fields, nothing re-derived.
    """
    if not isinstance(payload, Mapping) and hasattr(payload, "to_dict"):
        payload = payload.to_dict()
    source_payload = _as_mapping(payload)
    workflow = _as_text(source_payload.get("workflow")) or "Confsearch"
    rows: list[dict[str, Any]] = []
    for raw in source_payload.get("entries") or []:
        entry = _as_mapping(raw)
        if not entry or _as_text(entry.get("group_id")) != _CONFORMER_GROUP_ID:
            continue
        entry_source = _as_mapping(entry.get("source"))
        rows.append(
            {
                "conformer_id": _as_text(entry.get("id")),
                "label": _as_text(entry.get("label")),
                "rank": _rank_of(entry),
                "relative_energy_kcal": _number(entry.get("relative_energy_kcal")),
                "boltzmann_weight": _number(entry.get("boltzmann_weight")),
                "geometry_ref": _as_text(entry_source.get("geometry_ref")),
                "source_task_id": task_id,
                "source_label": workflow,
                "method_label": None,
                "status": entry.get("status"),
            }
        )
    return rows


def build_species_conformer_metadata(
    payloads_by_task: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """Build contract-A metadata for one species from its tasks' catalogs.

    ``payloads_by_task`` maps ``task_id`` → a ``structure_viewer_v1`` payload
    (mapping or :class:`StructureViewerPayload`) for the tasks behind the
    species.  No payloads is the explicit empty state: ``not_registered``, no
    key conformers, ``not_connected`` DFT and no initial-guess pointers.
    """
    rows: list[dict[str, Any]] = []
    for task_id in sorted(payloads_by_task or {}):
        rows.extend(conformer_rows_from_payload(payloads_by_task[task_id], task_id=task_id))
    return normalize_conformer_metadata({"key_conformers": rows})


def make_manual_entry(
    *,
    job_id: str,
    relpath: str,
    label: str,
) -> StructureViewerEntry:
    """Build a ``manual_file`` entry for API-layer injection.

    This is a **pure helper** (no disk I/O) called by the API layer
    (todo 17) after ``build_structure_viewer_payload`` to inject
    manually-selected files into the payload entries.

    Args:
        job_id: Job identifier (for geometry endpoint construction).
        relpath: Relative path to the geometry file.
        label: Human-readable label.

    Returns:
        A ``StructureViewerEntry`` with ``source.kind="manual_file"``
        and ``vibrations.available=False``.
    """
    entry_id = manual_entry_id(relpath)
    return StructureViewerEntry(
        id=entry_id,
        group_id="",
        label=label,
        role="minimum",
        status="completed",
        geometry=StructureViewerGeometry(
            endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
            format="xyz",
        ),
        source=StructureViewerSource(
            kind="manual_file",
            geometry_ref=relpath,
        ),
        vibrations=StructureViewerVibrations(available=False),
    )


# ── Revision computation ────────────────────────────────────────────────────


def _compute_revision(task_root: Path, job_status: str) -> str:
    """Compute the content fingerprint over primary source files.

    SHA-256 over concatenation where each existing source file contributes
    ``filename.encode() + file_bytes`` in fixed order, then
    ``job_status.encode()``.  Returns ``"empty"`` when no sources exist.

    Args:
        task_root: Job working directory.
        job_status: Current job status string.

    Returns:
        16-character hex digest or ``"empty"``.
    """
    hasher = hashlib.sha256()
    found_any = False

    for rel_path, filename in _REVISION_SOURCES:
        full_path = task_root / rel_path
        if full_path.is_file():
            try:
                data = full_path.read_bytes()
            except OSError as exc:
                logger.debug("revision: cannot read %s: %s", full_path, exc)
                continue
            hasher.update(filename.encode("utf-8"))
            hasher.update(data)
            found_any = True

    # Historical IRC jobs expose a growing ORCA trajectory without a RESULT
    # snapshot. Include its file identity so the catalog refresh sees new
    # frames while the calculation runs.
    from cccp.qc.interfaces.orca_ts import discover_irc_trajectory_files

    raw_irc_dir = task_root / "WORK" / "07_PATH" / "ORCA"
    if raw_irc_dir.is_dir():
        for direction, path in discover_irc_trajectory_files(raw_irc_dir).items():
            try:
                stat = path.stat()
            except OSError:
                continue
            hasher.update(f"irc:{direction}:{path.name}:{stat.st_size}:{stat.st_mtime_ns}".encode())
            found_any = True

    if not found_any:
        return "empty"

    hasher.update(job_status.encode("utf-8"))
    return hasher.hexdigest()[:16]


# ── Workflow dispatch table ─────────────────────────────────────────────────
# Type alias for resolver functions.
# Each resolver receives (task_root, workflow, job_id, warnings, item_id) and
# returns (groups, entries, default_entry_id).
_ResolverResult = tuple[
    list[StructureViewerGroup],
    list[StructureViewerEntry],
    str | None,
]
_Resolver = Any  # Callable[[Path, str, str, list[str], str | None], _ResolverResult]


def _resolve_confsearch(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve Confsearch manifest → structure viewer entries.

    Reads ``RESULT/confsearch/confsearch_manifest.json`` via the authoritative
    ``acp.confsearch.manifest`` readers.  Produces one entry per conformer in
    manifest order, with rank-1 as the default selection.
    """
    from acp.confsearch.manifest import find_confsearch_manifest, read_manifest
    from acp.confsearch.shared.boltzmann import HARTREE_TO_KCAL, boltzmann_weights

    manifest_path = find_confsearch_manifest(task_root)
    if manifest_path is None:
        warnings.append("No confsearch manifest found")
        return [], [], None

    try:
        payload = read_manifest(manifest_path)
    except (OSError, json.JSONDecodeError, ValueError, KeyError) as exc:
        warnings.append(f"Cannot read confsearch manifest: {exc}")
        return [], [], None

    conformers_raw = payload.get("conformers")
    if not isinstance(conformers_raw, list) or not conformers_raw:
        warnings.append("Confsearch manifest has no conformers")
        return [], [], None

    temperature_k = _number(payload.get("temperature_k"))
    if temperature_k is None:
        provenance = payload.get("provenance")
        if isinstance(provenance, dict):
            temperature_k = _number(provenance.get("temperature_k"))
    if temperature_k is None:
        temperature_k = _DEFAULT_TEMPERATURE_K

    groups = [StructureViewerGroup(id="final_conformers", label="最终构象", kind="ensemble")]

    # Skip malformed (non-dict) conformer rows BEFORE parsing so that
    # entries and energies_for_weights stay 1:1 aligned by construction —
    # a skipped row must never shift weights onto the wrong conformer.
    valid_conformers = [c for c in conformers_raw if isinstance(c, dict)]
    dropped = len(conformers_raw) - len(valid_conformers)
    if dropped:
        warnings.append(f"Skipped {dropped} malformed conformer entries")

    parsed: list[dict[str, Any]] = []
    for conformer in valid_conformers:
        has_gibbs = conformer.get("free_energy_hartree") is not None
        energy_val = _number(
            conformer.get("free_energy_hartree") if has_gibbs
            else conformer.get("energy_hartree")
        )
        parsed.append({
            "conformer": conformer,
            "has_gibbs": has_gibbs,
            "energy_val": energy_val,
        })

    any_rel_missing = any(
        p.get("conformer", {}).get("relative_energy_kcal") is None
        and p.get("energy_val") is not None
        for p in parsed
        if p
    )
    min_energy: float | None = None
    if any_rel_missing:
        valid_energies = [p["energy_val"] for p in parsed if p.get("energy_val") is not None]
        if valid_energies:
            min_energy = min(valid_energies)

    entries: list[StructureViewerEntry] = []
    seen_ids: set[str] = set()
    rank1_entry_id: str | None = None

    for item in parsed:
        if not item:
            continue
        conformer = item["conformer"]
        has_gibbs: bool = item["has_gibbs"]
        energy_value: float | None = item["energy_val"]

        conf_id = str(conformer.get("conf_id") or "")
        rank_raw = conformer.get("rank")
        rank = int(rank_raw) if isinstance(rank_raw, (int, float)) and rank_raw > 0 else None

        entry_id = confsearch_entry_id(conformer_id=conf_id or None, rank=rank)
        if entry_id in seen_ids:
            geometry_ref = str(conformer.get("geometry") or "")
            entry_id = resolve_collision(entry_id, geometry_ref)
        seen_ids.add(entry_id)

        energy_kind = "gibbs" if has_gibbs else "electronic"

        relative_kcal = _number(conformer.get("relative_energy_kcal"))
        if relative_kcal is None and energy_value is not None and min_energy is not None:
            relative_kcal = (energy_value - min_energy) * HARTREE_TO_KCAL

        weight = _number(conformer.get("boltzmann_weight"))
        weight_source_raw = conformer.get("weight_source")
        weight_source = (
            weight_source_raw if isinstance(weight_source_raw, str) and weight_source_raw else None
        )

        badges: list[str] = []
        if rank is not None:
            badges.append(f"rank-{rank}")
            if rank == 1:
                badges.append("selected")
                rank1_entry_id = entry_id

        geometry_ref = str(conformer.get("geometry") or "")
        full_geometry_ref = f"RESULT/confsearch/{geometry_ref}" if geometry_ref else None

        entries.append(StructureViewerEntry(
            id=entry_id,
            group_id="final_conformers",
            label=f"构象 {conf_id}" if conf_id else f"构象 rank-{rank}",
            role="minimum",
            status="completed",
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(
                value=energy_value,
                unit="hartree",
                kind=energy_kind,
                temperature_k=temperature_k if has_gibbs else None,
            ),
            relative_energy_kcal=relative_kcal,
            boltzmann_weight=weight,
            weight_source=weight_source,
            source=StructureViewerSource(
                kind="formal_result",
                geometry_ref=full_geometry_ref,
            ),
            badges=tuple(badges),
            vibrations=StructureViewerVibrations(available=False),
        ))

    if not entries:
        warnings.append("No valid conformer entries in confsearch manifest")
        return [], [], None

    any_weight_missing = any(e.boltzmann_weight is None for e in entries)
    if any_weight_missing:
        warnings.append("Boltzmann weights missing from manifest; computed from energies")
        energies_for_weights: list[float | None] = [
            p.get("energy_val") if p else None for p in parsed
        ]
        computed_weights = boltzmann_weights(energies_for_weights, temperature_k, missing="none")
        rebuilt: list[StructureViewerEntry] = []
        for entry, cw in zip(entries, computed_weights, strict=True):
            if entry.boltzmann_weight is None and cw is not None:
                rebuilt.append(StructureViewerEntry(
                    id=entry.id,
                    group_id=entry.group_id,
                    label=entry.label,
                    role=entry.role,
                    status=entry.status,
                    geometry=entry.geometry,
                    energy=entry.energy,
                    relative_energy_kcal=entry.relative_energy_kcal,
                    boltzmann_weight=cw,
                    weight_source=entry.weight_source,
                    source=entry.source,
                    badges=entry.badges,
                    vibrations=entry.vibrations,
                ))
            else:
                rebuilt.append(entry)
        entries = rebuilt

    if rank1_entry_id is None and entries:
        rank1_entry_id = entries[0].id

    return groups, entries, rank1_entry_id


def _read_pes_json(task_root: Path, relative: str) -> dict[str, Any] | None:
    path = task_root / relative
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.debug("cannot read %s: %s", path, exc)
        return None
    return payload if isinstance(payload, dict) else None


_CONFIDENCE_ORDER: dict[str, int] = {"high": 0, "medium": 1, "low": 2}


def _resolve_pessearch(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve PESsearch recommendations + review → structure viewer entries."""
    recs_payload = _read_pes_json(task_root, "RESULT/pes_search/pes_recommendations.json")
    review_payload = _read_pes_json(task_root, "RESULT/pes_search/pes_review.json")

    if recs_payload is None and review_payload is None:
        warnings.append("No PES search results found")
        return [], [], None

    groups: list[StructureViewerGroup] = []
    entries: list[StructureViewerEntry] = []
    seen_ids: set[str] = set()
    default_id: str | None = None

    scan_dir = "WORK/07_PATH/pes_scan_001"
    if recs_payload is not None:
        scan_dir = str(recs_payload.get("scan_dir") or scan_dir)

    if review_payload is not None:
        groups.append(StructureViewerGroup(
            id="pes_confirmed", label="人工确认", kind="confirmed"
        ))
        selected = review_payload.get("selected") or []
        for entry_data in selected:
            if not isinstance(entry_data, dict):
                continue
            candidate_id = str(entry_data.get("candidate_id") or "")
            if not candidate_id:
                continue

            entry_id = pes_entry_id(candidate_id)
            if entry_id in seen_ids:
                entry_id = resolve_collision(entry_id, candidate_id)
            seen_ids.add(entry_id)

            frame_index_raw = entry_data.get("frame_index")
            frame_index = int(frame_index_raw) if frame_index_raw is not None else None
            role_raw = str(entry_data.get("role") or "").upper()
            role = "ts" if role_raw == "TS" else "endpoint"
            structure_path = str(entry_data.get("structure_path") or "")
            geometry_ref = structure_path if structure_path else None
            name = str(entry_data.get("name") or candidate_id)

            entries.append(StructureViewerEntry(
                id=entry_id,
                group_id="pes_confirmed",
                label=name,
                role=role,
                status="completed",
                geometry=StructureViewerGeometry(
                    endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                    format="xyz",
                ),
                source=StructureViewerSource(
                    kind="manual_review",
                    frame_index=frame_index,
                    geometry_ref=geometry_ref,
                    confirmed=True,
                ),
                vibrations=StructureViewerVibrations(available=False),
            ))

            if default_id is None:
                default_id = entry_id

    if not entries:
        warnings.append("No PES entries found in recommendations or review")

    return groups, entries, default_id


def _resolve_batchoptimize(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve BatchOptimize result_manifest products + failed-item trajectories."""
    import re as _re

    from acp.results.manifest import find_products, load_result_manifest

    manifest = load_result_manifest(task_root)
    if manifest is None:
        warnings.append("No result manifest found for BatchOptimize")
        return [], [], None

    structure_products = find_products(manifest, "structure")
    from acp.results.structure_policy import reusable_product
    batch_products = [p for p in structure_products if p.id.startswith("batch_") and reusable_product(p.to_dict())]

    if item_id is not None:
        target_id = f"batch_{item_id}"
        matched = [p for p in batch_products if p.id == target_id]
        if not matched:
            traj_path = task_root / "WORK" / "03_OPT" / "batch" / item_id / "optimize" / "optimization_trajectory.json"
            if not traj_path.is_file():
                raise StructureViewerError(f"Unknown batch item: {item_id}")
        batch_products = matched

    groups = [StructureViewerGroup(id="batch_items", label="批量优化", kind="batch")]
    entries: list[StructureViewerEntry] = []
    completed_item_ids: set[str] = set()
    default_id: str | None = None

    tag_re = _re.compile(r"__TAG_(TS|INT)__", _re.IGNORECASE)

    for product in batch_products:
        raw_item_id = product.id.removeprefix("batch_")
        completed_item_ids.add(raw_item_id)

        tag_match = tag_re.search(product.path)
        tag = tag_match.group(1).upper() if tag_match else "INT"
        role = "ts" if tag == "TS" else "minimum"

        entry_id = batch_entry_id(raw_item_id)
        geometry_ref = f"RESULT/{product.path}"

        energy_val: float | None = None
        energy_meta = product.metadata.get("energy_hartree") if product.metadata else None
        if energy_meta is not None:
            energy_val = _number(energy_meta)

        # Frequency availability follows the shared 3-tier resolution
        # (product → global → historical) so catalog and endpoint never diverge.
        from acp.results.vibration_projection import probe_vibration_projection

        vib_probe = probe_vibration_projection(
            task_root, item_id=raw_item_id, is_batch=True,
        )
        if vib_probe.available:
            vibrations = StructureViewerVibrations(
                available=True,
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/vibrations",
                imaginary_count=vib_probe.imaginary_count,
                source=vib_probe.source,
            )
        else:
            vibrations = StructureViewerVibrations(available=False)

        entry = StructureViewerEntry(
            id=entry_id,
            group_id="batch_items",
            label=_normalize_display_label(product.label or raw_item_id, "formal_result", "batch"),
            role=role,
            status="completed",
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(value=energy_val, unit="hartree", kind="electronic"),
            source=StructureViewerSource(kind="formal_result", geometry_ref=geometry_ref),
            badges=(tag,) + tuple(text for key, value, text in (
                ("optimization_status", "converged", "OPT 已收敛"),
                ("frequency_status", "failed", "FREQ 失败"),
                ("ts_validation", "failed", "TS 验证未通过"),
                ("ts_validation", "passed", "TS 验证通过"),
            ) if product.metadata.get(key) == value),
            vibrations=vibrations,
        )
        entries.append(entry)

        if default_id is None:
            default_id = entry_id

    if item_id is None:
        batch_work = task_root / "WORK" / "03_OPT" / "batch"
        if batch_work.is_dir():
            for child in sorted(batch_work.iterdir()):
                if not child.is_dir():
                    continue
                child_id = child.name
                if child_id in completed_item_ids:
                    continue
                traj_path = child / "optimize" / "optimization_trajectory.json"
                if not traj_path.is_file():
                    continue
                try:
                    traj_payload = json.loads(traj_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if not isinstance(traj_payload, dict):
                    continue
                cycles = traj_payload.get("cycles")
                if not isinstance(cycles, list) or not cycles:
                    continue

                last_cycle = cycles[-1]
                last_geom_ref = str(last_cycle.get("geometry_ref") or "")
                last_energy = _number(last_cycle.get("energy_hartree"))
                cycle_count = len(cycles)

                entry_id = batch_entry_id(child_id)
                geometry_ref = f"WORK/03_OPT/batch/{child_id}/optimize/{last_geom_ref}" if last_geom_ref else None

                entry = StructureViewerEntry(
                    id=entry_id,
                    group_id="batch_items",
                    label=f"{child_id} 未收敛 · 最后有效结构",
                    role="minimum",
                    status="failed",
                    geometry=StructureViewerGeometry(
                        endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                        format="xyz",
                    ),
                    energy=StructureViewerEnergy(value=last_energy, unit="hartree", kind="electronic"),
                    source=StructureViewerSource(kind="last_valid_cycle", geometry_ref=geometry_ref),
                    badges=("failed-last-frame",),
                    # failed items have no frequency product by design — the
                    # frequency step never ran for them
                    vibrations=StructureViewerVibrations(available=False),
                )
                entries.append(entry)

    if not entries:
        warnings.append("No batch items found in result manifest or optimization trajectories")

    return groups, entries, default_id


def _resolve_simple(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve simple workflows (optimize/xtb-optimize/xtb_optimize/singlepoint/frequency).

    Priority chain: formal RESULT product > optimization trajectory (failed) >
    calculation input.  The workflow string selects which step kind to look for.
    """
    from acp.results.manifest import find_products, load_result_manifest

    # Map workflow name → step kind for product lookup
    _WORKFLOW_STEP_KIND = {
        "optimize": "optimize",
        "xtb-optimize": "optimize",
        "xtb_optimize": "optimize",
        "singlepoint": "singlepoint",
        "frequency": "frequency",
    }
    step_kind = _WORKFLOW_STEP_KIND.get(workflow, "optimize")

    # Map workflow name → display label
    _WORKFLOW_LABELS = {
        "optimize": "优化",
        "xtb-optimize": "xTB 优化",
        "xtb_optimize": "xTB 优化",
        "singlepoint": "单点能",
        "frequency": "频率",
    }
    label = _WORKFLOW_LABELS.get(workflow, workflow)

    manifest = load_result_manifest(task_root)
    if manifest is None:
        warnings.append(f"No result manifest found for {workflow}")
        return [], [], None

    # Look for formal structure products from this step
    structure_products = find_products(manifest, "structure")
    step_structure = [p for p in structure_products if step_kind in p.id.lower()]

    # Also look for energy products
    energy_products = find_products(manifest, "energy_report")
    step_energy = [p for p in energy_products if step_kind in p.id.lower()]

    groups: list[StructureViewerGroup] = []
    entries: list[StructureViewerEntry] = []
    default_id: str | None = None

    def _freq_vibrations(task_root: Path, job_id: str, entry_id: str) -> StructureViewerVibrations:
        from acp.results.vibration_projection import probe_vibration_projection

        vib_probe = probe_vibration_projection(task_root)
        if vib_probe.available:
            return StructureViewerVibrations(
                available=True,
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/vibrations",
                imaginary_count=vib_probe.imaginary_count,
                source=vib_probe.source,
            )
        return StructureViewerVibrations(available=False)

    # Priority 1: formal RESULT structure product
    if step_structure:
        product = step_structure[0]
        entry_id = simple_entry_id(step_kind)
        geometry_ref = f"RESULT/{product.path}" if product.path else None

        # Try to get energy from energy product
        energy_val: float | None = None
        if step_energy:
            energy_meta = step_energy[0].metadata.get("energy_hartree") if step_energy[0].metadata else None
            if energy_meta is not None:
                energy_val = _number(energy_meta)

        vib = _freq_vibrations(task_root, job_id, entry_id) if step_kind == "frequency" else StructureViewerVibrations(available=False)
        entries.append(StructureViewerEntry(
            id=entry_id,
            group_id="",
            label=label,
            role="minimum",
            status="completed",
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(value=energy_val, unit="hartree", kind="electronic"),
            source=StructureViewerSource(kind="formal_result", geometry_ref=geometry_ref),
            vibrations=vib,
        ))
        default_id = entry_id
        return groups, entries, default_id

    # Priority 2: optimization trajectory (for optimize/xtb-optimize)
    if step_kind == "optimize":
        from acp.results.energy_graph import find_optimization_trajectory

        traj_path, payload = find_optimization_trajectory(task_root)
        if traj_path is not None and payload is not None:
            cycles = payload.get("cycles")
            if isinstance(cycles, list) and cycles:
                last_cycle = cycles[-1]
                last_geom_ref = str(last_cycle.get("geometry_ref") or "")
                last_energy = _number(last_cycle.get("energy_hartree"))
                status = str(payload.get("status") or "").lower()
                converged = bool(payload.get("converged"))

                if not converged or status == "failed":
                    # Failed optimization — show last valid cycle
                    entry_id = simple_entry_id(step_kind)
                    geometry_ref = f"WORK/03_OPT/{last_geom_ref}" if last_geom_ref else None

                    entries.append(StructureViewerEntry(
                        id=entry_id,
                        group_id="",
                        label=f"{label} 未收敛 · 最后有效结构",
                        role="minimum",
                        status="failed",
                        geometry=StructureViewerGeometry(
                            endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                            format="xyz",
                        ),
                        energy=StructureViewerEnergy(value=last_energy, unit="hartree", kind="electronic"),
                        source=StructureViewerSource(kind="last_valid_cycle", geometry_ref=geometry_ref),
                        badges=("failed-last-frame",),
                        vibrations=StructureViewerVibrations(available=False),
                    ))
                    default_id = entry_id
                    return groups, entries, default_id

    # Priority 3: calculation input (for singlepoint/frequency, or as fallback)
    if step_kind in ("singlepoint", "frequency"):
        # For singlepoint/frequency, the input structure IS the structure
        input_xyz = task_root / "input.xyz"
        if input_xyz.is_file():
            entry_id = simple_entry_id(step_kind)
            geometry_ref = "input.xyz"

            # For singlepoint, try to get energy from energy product
            energy_val = None
            if step_kind == "singlepoint" and step_energy:
                energy_meta = step_energy[0].metadata.get("energy_hartree") if step_energy[0].metadata else None
                if energy_meta is not None:
                    energy_val = _number(energy_meta)

            badges: list[str] = []
            if step_kind == "singlepoint":
                badges.append("几何未改变")

            # frequency jobs: the vibrations endpoint serves the
            # normal_modes product AND the WORK/04_FREQ historical
            # projection — the catalog flag may safely enable fetching
            vibrations = _freq_vibrations(task_root, job_id, entry_id) if step_kind == "frequency" else StructureViewerVibrations(available=False)

            entries.append(StructureViewerEntry(
                id=entry_id,
                group_id="",
                label=label,
                role="minimum",
                status="completed",
                geometry=StructureViewerGeometry(
                    endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                    format="xyz",
                ),
                energy=StructureViewerEnergy(value=energy_val, unit="hartree", kind="electronic"),
                source=StructureViewerSource(kind="calculation_input", geometry_ref=geometry_ref),
                badges=tuple(badges),
                vibrations=vibrations,
            ))
            default_id = entry_id
            return groups, entries, default_id

    warnings.append(f"No structure found for {workflow}")
    return groups, entries, default_id


def _resolve_scan(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve scan trajectory → structure viewer entries.

    Reads ``RESULT/trajectories/scan_trajectory.json`` via the scan primitive's
    persisted output.  Produces one entry per frame in file order, with the
    lowest-energy frame as default selection.
    """
    traj_path = task_root / "RESULT" / "trajectories" / "scan_trajectory.json"
    if not traj_path.is_file():
        warnings.append("No scan trajectory found")
        return [], [], None

    try:
        payload = json.loads(traj_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        warnings.append(f"Cannot read scan trajectory: {exc}")
        return [], [], None

    if not isinstance(payload, dict):
        warnings.append("Scan trajectory is not a JSON object")
        return [], [], None

    frames = payload.get("frames")
    if not isinstance(frames, list) or not frames:
        warnings.append("Scan trajectory has no frames")
        return [], [], None

    groups: list[StructureViewerGroup] = []
    entries: list[StructureViewerEntry] = []
    default_id: str | None = None
    min_energy: float | None = None
    min_energy_entry_id: str | None = None

    for frame in frames:
        if not isinstance(frame, dict):
            continue
        frame_index_raw = frame.get("index")
        if frame_index_raw is None:
            continue
        frame_index = int(frame_index_raw)
        entry_id = scan_entry_id(frame_index)

        energy_val = _number(frame.get("energy_hartree"))
        relative_path = str(frame.get("path") or "")
        geometry_ref = f"RESULT/{relative_path}" if relative_path else None
        status = "failed" if energy_val is None else "completed"

        entries.append(StructureViewerEntry(
            id=entry_id,
            group_id="",
            label=f"扫描帧 {frame_index}",
            role="minimum",
            status=status,
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(value=energy_val, unit="hartree", kind="electronic"),
            source=StructureViewerSource(
                kind="formal_result",
                frame_index=frame_index,
                geometry_ref=geometry_ref,
            ),
            vibrations=StructureViewerVibrations(available=False),
        ))

        # Track lowest energy for default selection
        if energy_val is not None:
            if min_energy is None or energy_val < min_energy:
                min_energy = energy_val
                min_energy_entry_id = entry_id

    if not entries:
        warnings.append("No valid scan frames found")
        return groups, entries, None

    # Default = lowest-energy frame (NOT reordered — entries stay in file order)
    default_id = min_energy_entry_id or entries[0].id
    return groups, entries, default_id


def _resolve_irc(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve IRC path files → per-frame structure viewer entries (todo 39).

    Reads ``RESULT/irc/irc_forward.xyz`` + ``irc_reverse.xyz`` (single- or
    multi-frame) and emits ONE ENTRY PER FRAME via ``irc_entry_id(endpoint,
    frame_index)``.  Frames stay in FILE ORDER (IRC path order is physically
    meaningful — never reordered).  ``source.frame_index`` makes the todo-9
    geometry endpoint extract the exact frame block via
    ``read_traj_frame_xyz``.  Groups: ``irc_forward`` (正向) +
    ``irc_reverse`` (反向).  Default entry = ``irc_forward_0`` — frame 0 of
    the forward path as the TS/path-center proxy (doc §5); a pure display
    default, NOT a TS-identity claim.  A missing direction adds a warning
    when the other direction is present.
    """
    from acp.results.irc_projection import IRC_DIRECTIONS, parse_irc_xyz_frames

    direction_labels = {"forward": "正向", "reverse": "反向"}
    groups = [
        StructureViewerGroup(id="irc_forward", label="正向", kind="irc"),
        StructureViewerGroup(id="irc_reverse", label="反向", kind="irc"),
    ]
    entries: list[StructureViewerEntry] = []
    default_id: str | None = None
    found: list[str] = []

    irc_dir = task_root / "RESULT" / "irc"
    from cccp.qc.interfaces.orca_ts import discover_irc_trajectory_files

    raw_files: dict[str, Path] = {}
    for orca_dir in (task_root / "WORK" / "07_PATH" / "ORCA",):
        if orca_dir.is_dir():
            raw_files = discover_irc_trajectory_files(orca_dir)
            break

    for direction in IRC_DIRECTIONS:
        path_file = irc_dir / f"irc_{direction}_path.xyz"
        endpoint_file = irc_dir / f"irc_{direction}.xyz"
        xyz_path = path_file if path_file.is_file() else endpoint_file
        if not xyz_path.is_file():
            xyz_path = raw_files.get(direction, xyz_path)
        if not xyz_path.is_file():
            continue
        frames = parse_irc_xyz_frames(xyz_path)
        if not frames:
            warnings.append(f"IRC {direction} file has no parseable frames: {xyz_path.name}")
            continue
        found.append(direction)
        geometry_ref = xyz_path.relative_to(task_root).as_posix()

        for frame in frames:
            entry_id = irc_entry_id(direction, frame.index)
            is_endpoint = frame.index == len(frames) - 1
            entries.append(StructureViewerEntry(
                id=entry_id,
                group_id=f"irc_{direction}",
                label=f"IRC {direction_labels[direction]} {frame.index + 1}",
                role="endpoint" if is_endpoint else "path",
                status="completed",
                geometry=StructureViewerGeometry(
                    endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                    format="xyz",
                ),
                source=StructureViewerSource(
                    kind="formal_result",
                    frame_index=frame.index,
                    geometry_ref=geometry_ref,
                ),
                vibrations=StructureViewerVibrations(available=False),
            ))

        if default_id is None and direction == "forward":
            default_id = irc_entry_id("forward", 0)

    if found and len(found) < len(IRC_DIRECTIONS):
        missing = [d for d in IRC_DIRECTIONS if d not in found]
        for direction in missing:
            warnings.append(f"IRC {direction} trajectory missing (irc_{direction}.xyz)")

    if default_id is None and entries:
        # Forward absent → first reverse frame is the path-center proxy.
        default_id = entries[0].id

    return groups, entries, default_id


def _resolve_tsmode(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Resolve TS Mode results → structure viewer entries.

    Reads ``RESULT/tsmode/optimized.xyz`` for the optimised transition state
    and ``RESULT/tsmode/normal_modes.json`` for vibration data.  Also registers
    the source snapshot ``INPUT/tsmode/source.xyz`` as a read-only entry when
    present (discovered via ``RESULT/result_manifest.json``).
    """
    from acp.results.manifest import find_products, load_result_manifest

    groups: list[StructureViewerGroup] = []
    entries: list[StructureViewerEntry] = []
    default_id: str | None = None

    tsmode_dir = task_root / "RESULT" / "tsmode"

    # ── 1. Optimised structure ──────────────────────────────────────────────
    optimized_xyz = tsmode_dir / "optimized.xyz"
    if optimized_xyz.is_file():
        entry_id = tsmode_entry_id("optimized")
        geometry_ref = "RESULT/tsmode/optimized.xyz"

        # Read label from XYZ comment line (line 2)
        label = "TS Mode 优化结果"
        try:
            lines = optimized_xyz.read_text(encoding="utf-8").splitlines()
            if len(lines) >= 2:
                comment = lines[1].strip()
                if comment:
                    label = comment
        except OSError:
            pass

        # Probe vibrations via the shared resolution so the catalog and the
        # vibrations endpoint never diverge (todo 17).
        from acp.results.vibration_projection import probe_vibration_projection

        vib_probe = probe_vibration_projection(task_root)
        if vib_probe.available:
            vibrations = StructureViewerVibrations(
                available=True,
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/vibrations",
                imaginary_count=vib_probe.imaginary_count,
                source=vib_probe.source,
            )
        else:
            vibrations = StructureViewerVibrations(available=False)

        entries.append(StructureViewerEntry(
            id=entry_id,
            group_id="",
            label=label,
            role="transition_state",
            status="completed",
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(),
            source=StructureViewerSource(kind="formal_result", geometry_ref=geometry_ref),
            badges=(),
            vibrations=vibrations,
        ))
        default_id = entry_id

    # ── 2. Source snapshot from manifest ────────────────────────────────────
    source_xyz = task_root / "INPUT" / "tsmode" / "source.xyz"
    if source_xyz.is_file():
        source_id = tsmode_entry_id("source")
        entries.append(StructureViewerEntry(
            id=source_id,
            group_id="",
            label="Source structure",
            role="minimum",
            status="completed",
            geometry=StructureViewerGeometry(
                endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{source_id}/geometry",
                format="xyz",
            ),
            energy=StructureViewerEnergy(),
            source=StructureViewerSource(kind="calculation_input", geometry_ref="INPUT/tsmode/source.xyz"),
            badges=(),
            vibrations=StructureViewerVibrations(available=False),
        ))
        if default_id is None:
            default_id = source_id

    if not entries:
        warnings.append("tsmode results not found")

    return groups, entries, default_id


def _resolve_legacy(task_root: Path, workflow: str, job_id: str, warnings: list[str], item_id: str | None = None) -> _ResolverResult:
    """Legacy fallback for workflows without a dedicated resolver.

    Reads ``result_manifest.json`` products of kind ``structure`` first, then
    falls back to ``result_summary.json`` (via ``acp.compat.legacy.manifests``).
    Each product becomes an entry with ``source.kind="formal_result"`` and
    badge ``兼容模式``.  This covers retired workflows (ensemble, energy,
    mechanism, etc.) and unknown workflow strings.
    """
    from acp.results.manifest import find_products, load_result_manifest

    _STRUCTURE_KINDS = frozenset({"structure", "xyz"})
    groups: list[StructureViewerGroup] = []
    entries: list[StructureViewerEntry] = []
    default_id: str | None = None
    seen_paths: set[str] = set()

    manifest = load_result_manifest(task_root)
    if manifest is not None:
        for kind_str in _STRUCTURE_KINDS:
            for product in find_products(manifest, kind_str):
                if not product.path:
                    continue
                rel_posix = product.path.replace("\\", "/")
                if rel_posix in seen_paths:
                    continue
                seen_paths.add(rel_posix)

                entry_id = legacy_entry_id(rel_posix)
                geometry_ref = f"RESULT/{rel_posix}"

                entries.append(StructureViewerEntry(
                    id=entry_id,
                    group_id="",
                    label=_normalize_display_label(
                        product.label or rel_posix, "formal_result", "legacy"
                    ),
                    role="minimum",
                    status="completed",
                    geometry=StructureViewerGeometry(
                        endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                        format="xyz",
                    ),
                    source=StructureViewerSource(
                        kind="formal_result",
                        product_id=product.id,
                        geometry_ref=geometry_ref,
                    ),
                    badges=("兼容模式",),
                    vibrations=StructureViewerVibrations(available=False),
                ))
                if default_id is None:
                    default_id = entry_id

    if not entries:
        summary_path = task_root / "RESULT" / "result_summary.json"
        if summary_path.is_file():
            try:
                from acp.compat.legacy.manifests import read_result_summary
                summary = read_result_summary(summary_path)
                for product in summary.get("products") or []:
                    if not isinstance(product, dict):
                        continue
                    rel_path = str(product.get("path") or "")
                    if not rel_path:
                        continue
                    rel_posix = rel_path.replace("\\", "/")
                    if rel_posix in seen_paths:
                        continue
                    seen_paths.add(rel_posix)

                    entry_id = legacy_entry_id(rel_posix)
                    geometry_ref = f"RESULT/{rel_posix}"

                    entries.append(StructureViewerEntry(
                        id=entry_id,
                        group_id="",
                        label=_normalize_display_label(
                            str(product.get("label") or rel_posix), "formal_result", "legacy"
                        ),
                        role="minimum",
                        status="completed",
                        geometry=StructureViewerGeometry(
                            endpoint=f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry",
                            format="xyz",
                        ),
                        source=StructureViewerSource(
                            kind="formal_result",
                            geometry_ref=geometry_ref,
                        ),
                        badges=("兼容模式",),
                        vibrations=StructureViewerVibrations(available=False),
                    ))
                    if default_id is None:
                        default_id = entry_id
            except (ValueError, OSError) as exc:
                warnings.append(f"Cannot read result_summary.json: {exc}")

    if not entries:
        warnings.append(f"No structure products found for workflow '{workflow}'")

    return groups, entries, default_id


# Dispatch table: workflow string → resolver function.
# Todos 2-6 will replace the placeholder resolvers.
_DISPATCH_TABLE: dict[str, _Resolver] = {
    "Confsearch": _resolve_confsearch,
    "PESsearch": _resolve_pessearch,
    "BatchOptimize": _resolve_batchoptimize,
    "optimize": _resolve_simple,
    "singlepoint": _resolve_simple,
    "frequency": _resolve_simple,
    "xtb-optimize": _resolve_simple,
    "xtb_optimize": _resolve_simple,
    "scan": _resolve_scan,
    "irc": _resolve_irc,
    "tsmode": _resolve_tsmode,
}


# ── Public API ──────────────────────────────────────────────────────────────


def _probe_result_manifest(task_root: Path, warnings: list[str]) -> None:
    """Try reading ``RESULT/result_manifest.json``; append warnings on failure."""
    manifest_path = task_root / "RESULT" / "result_manifest.json"
    if not manifest_path.is_file():
        return
    try:
        json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        warnings.append(f"Corrupt result_manifest.json: {exc}")
        logger.debug("corrupt result manifest at %s: %s", manifest_path, exc)


def _load_ensemble_thermo(root: Path) -> dict[str, Any] | None:
    """Parse ``RESULT/energies/ensemble_thermo.json`` with ``conformers`` stripped.

    Returns ``None`` when the file is missing, unreadable, malformed, or not a
    dict — never raises and never appends a warning (absence is normal for
    pure-xTB Confsearch protocols).
    """
    path = root / "RESULT" / "energies" / "ensemble_thermo.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    data.pop("conformers", None)
    return data


def build_structure_viewer_payload(
    task_root: Path | str,
    *,
    job_id: str,
    workflow: str,
    job_status: str,
    item_id: str | None = None,
    input_xyz: str | None = None,
) -> StructureViewerPayload:
    """Build a ``structure_viewer_v1`` payload for a completed or failed job.

    This is the **thin policy** entry point.  It computes the revision,
    dispatches to the appropriate workflow resolver, and assembles the
    canonical payload.  It must **never** raise on missing or corrupt
    manifests — errors are collected as warnings.

    Args:
        task_root: Job working directory (must not be embedded in disk paths).
        job_id: Job identifier (used only in API endpoint strings).
        workflow: Workflow name (dispatch key).
        job_status: Job status at build time (incorporated into revision).
        item_id: Optional BatchOptimize item filter.
        input_xyz: Optional submitted input snapshot, used when a queued job
            has not created its on-disk ``input.xyz`` yet.

    Returns:
        A valid ``StructureViewerPayload`` (never raises on manifest errors).
    """
    root = Path(task_root).expanduser().resolve()
    warnings: list[str] = []

    if not root.is_dir():
        warnings.append(f"Task root does not exist: {root}")
        return StructureViewerPayload(
            schema_version=_SCHEMA_VERSION,
            job_id=job_id,
            workflow=workflow,
            job_status=job_status,
            revision="empty",
            default_entry_id=None,
            groups=(),
            entries=(),
            warnings=tuple(warnings),
        )

    _probe_result_manifest(root, warnings)

    if workflow == "BatchOptimize" and input_xyz is None:
        input_path = root / "input.xyz"
        if input_path.is_file():
            try:
                input_xyz = input_path.read_text(encoding="utf-8")
            except OSError:
                input_xyz = None

    revision = _compute_revision(root, job_status)
    if workflow == "BatchOptimize" and input_xyz:
        revision = hashlib.sha256(
            f"{revision}\n{job_status}\n{input_xyz}".encode("utf-8")
        ).hexdigest()[:16]

    resolver = _DISPATCH_TABLE.get(workflow, _resolve_legacy)
    try:
        groups_raw, entries_raw, default_id = resolver(root, workflow, job_id, warnings, item_id)
    except StructureViewerError:
        raise
    except Exception as exc:
        logger.warning("resolver for %s failed: %s", workflow, exc)
        warnings.append(f"Resolver for {workflow} failed: {exc}")
        groups_raw, entries_raw, default_id = [], [], None

    # The calculation input remains useful evidence while queued and as a
    # comparison entry after optimization. Put it beside formal batch results;
    # it becomes the default only while no result geometry exists yet.
    if workflow == "BatchOptimize" and input_xyz:
        from acp.calculations.batch._tag import parse_tag_comment

        input_lines = input_xyz.splitlines()
        tag = parse_tag_comment(input_lines[1] if len(input_lines) > 1 else "")["tag"]
        entry_id = "batch_input"
        if not any(entry.id == entry_id for entry in entries_raw):
            entries_raw.insert(
                0,
                StructureViewerEntry(
                    id=entry_id,
                    group_id="batch_input",
                    label="起始结构",
                    role="ts" if tag == "TS" else "minimum",
                    status=job_status or "queued",
                    geometry=StructureViewerGeometry(
                        endpoint=(
                            f"/api/v1/jobs/{job_id}/structure-viewer/entries/{entry_id}/geometry"
                        ),
                        format="xyz",
                    ),
                    source=StructureViewerSource(
                        kind="calculation_input", geometry_ref="input.xyz"
                    ),
                    badges=(tag,) if tag else ("input",),
                    vibrations=StructureViewerVibrations(available=False),
                ),
            )
            groups_raw.insert(
                0,
                StructureViewerGroup(
                    id="batch_input", label="输入结构", kind="input"
                ),
            )
        if default_id is None:
            default_id = entry_id

    # Build typed tuples
    groups = tuple(groups_raw)
    entries = tuple(entries_raw)

    ensemble_thermo: dict[str, Any] | None = None
    if workflow == "Confsearch":
        ensemble_thermo = _load_ensemble_thermo(root)

    return StructureViewerPayload(
        schema_version=_SCHEMA_VERSION,
        job_id=job_id,
        workflow=workflow,
        job_status=job_status,
        revision=revision,
        default_entry_id=default_id,
        groups=groups,
        entries=entries,
        warnings=tuple(warnings),
        ensemble_thermo=ensemble_thermo,
    )

# ── Structure overlay + RMSD (todo 40) ──────────────────────────────────────


def _parse_xyz_atoms(text: str) -> tuple[list[str], list[list[float]]] | None:
    """Parse the first XYZ frame into (symbols, coords); None when invalid."""
    lines = (text or "").strip().splitlines()
    if len(lines) < 2:
        return None
    try:
        n_atoms = int(lines[0].strip())
    except ValueError:
        return None
    if n_atoms <= 0 or len(lines) < 2 + n_atoms:
        return None
    symbols: list[str] = []
    coords: list[list[float]] = []
    for row in lines[2 : 2 + n_atoms]:
        parts = row.split()
        if len(parts) < 4:
            return None
        try:
            x, y, z = float(parts[1]), float(parts[2]), float(parts[3])
        except ValueError:
            return None
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
            return None
        symbols.append(parts[0])
        coords.append([x, y, z])
    return symbols, coords


def _read_entry_xyz(
    work_dir: Path, entry: StructureViewerEntry
) -> tuple[list[str], list[list[float]]] | None:
    """Resolve one entry's geometry to (symbols, coords).

    Mirrors the todo-9 geometry endpoint: path-safe ``resolve_safe`` under
    ``work_dir`` (with a bare-ref ``RESULT/`` probe), multi-frame extraction
    via ``read_traj_frame_xyz`` when ``source.frame_index`` is set.
    """
    from acp.confsearch.sampling_models import read_traj_frame_xyz
    from acp.scheduler.files import resolve_safe

    geometry_ref = getattr(entry.source, "geometry_ref", None)
    if not geometry_ref:
        return None
    resolved = resolve_safe(work_dir, geometry_ref)
    if resolved is None and not geometry_ref.startswith(("RESULT/", "WORK/")):
        resolved = resolve_safe(work_dir, f"RESULT/{geometry_ref}")
    if resolved is None:
        return None
    try:
        text = resolved.read_text(encoding="utf-8")
    except OSError:
        return None
    frame_index = getattr(entry.source, "frame_index", None)
    if frame_index is not None:
        frame = read_traj_frame_xyz(resolved, int(frame_index))
        if frame is not None:
            text = frame
    return _parse_xyz_atoms(text)


def _kabsch_pair_distances(
    coords_a: list[list[float]],
    coords_b: list[list[float]],
    pairs: list[tuple[int, int]],
) -> tuple[float, list[float]]:
    """Optimal (Kabsch) superposition of the mapped B atoms onto A atoms.

    Returns ``(rmsd, per_pair_distances)`` after superposition — the RMSD is
    the rotation/translation-invariant minimum over the mapped pairs.
    """
    import numpy as np

    p = np.asarray([coords_a[i] for i, _ in pairs], dtype=float)
    q = np.asarray([coords_b[j] for _, j in pairs], dtype=float)
    if len(pairs) == 1:
        return 0.0, [0.0]
    p_c = p - p.mean(axis=0)
    q_c = q - q.mean(axis=0)
    h = p_c.T @ q_c
    u, _s, vt = np.linalg.svd(h)
    d = float(np.sign(np.linalg.det(vt.T @ u.T)))
    diag = np.eye(3)
    diag[2, 2] = d
    rotation = vt.T @ diag @ u.T
    q_aligned = q_c @ rotation
    diff = p_c - q_aligned
    distances = np.sqrt(np.sum(diff * diff, axis=1))
    rmsd = float(np.sqrt(np.mean(distances**2)))
    return rmsd, [float(v) for v in distances]


def _mcs_mapping(
    symbols_a: list[str],
    coords_a: list[list[float]],
    symbols_b: list[str],
    coords_b: list[list[float]],
) -> list[tuple[int, int]] | None:
    """RDKit MCS mapping via the ``acp.calculations.pes.atom_mapping`` pattern.

    Only a UNIQUE candidate is accepted — an ambiguous mapping is never
    guessed.  Returns ``None`` when RDKit is unavailable or the search fails.
    """
    try:
        from acp.calculations.pes.atom_mapping import map_reactant_to_product
    except ImportError:
        logger.debug("atom_mapping import failed; overlay MCS path unavailable")
        return None
    try:
        result = map_reactant_to_product(symbols_a, coords_a, symbols_b, coords_b)
    except Exception as exc:  # noqa: BLE001 — mapping must never raise out
        logger.debug("overlay MCS mapping failed: %s", exc)
        return None
    if result.status != "unique" or not result.candidates:
        return None
    return [(int(i), int(j)) for i, j in result.candidates[0].mapping]


def compute_overlay(
    job_id: str,
    work_dir: Path,
    entry_a: StructureViewerEntry,
    entry_b: StructureViewerEntry,
) -> dict[str, Any]:
    """Compute the overlay mapping + optimal RMSD between two entries.

    Mapping authority (never guessed client-side):
    identity when both symbol sequences match exactly, else an RDKit MCS
    mapping accepted only when unique, else ``mapping=None, reason="unproven"``
    (RMSD withheld).  ``max_displacement`` is the largest mapped-pair distance
    AFTER Kabsch superposition.
    """
    _ = job_id  # reserved for provenance; mapping depends only on geometry
    loaded_a = _read_entry_xyz(Path(work_dir), entry_a)
    loaded_b = _read_entry_xyz(Path(work_dir), entry_b)
    if loaded_a is None or loaded_b is None:
        return {
            "ok": False,
            "mapping": None,
            "rmsd": None,
            "max_displacement": None,
            "n_mapped": 0,
            "reason": "geometry_unreadable",
        }
    symbols_a, coords_a = loaded_a
    symbols_b, coords_b = loaded_b
    norm_a = [s.strip().capitalize() for s in symbols_a]
    norm_b = [s.strip().capitalize() for s in symbols_b]

    if norm_a == norm_b and len(norm_a) == len(norm_b):
        pairs = [(i, i) for i in range(len(norm_a))]
        reason = "identity"
    else:
        pairs = _mcs_mapping(norm_a, coords_a, norm_b, coords_b) or []
        reason = "mcs" if pairs else "unproven"

    if not pairs:
        return {
            "ok": True,
            "mapping": None,
            "rmsd": None,
            "max_displacement": None,
            "n_mapped": 0,
            "reason": "unproven",
        }

    rmsd, distances = _kabsch_pair_distances(coords_a, coords_b, pairs)
    worst = max(range(len(distances)), key=lambda idx: distances[idx])
    max_displacement = {
        "i": int(pairs[worst][0]),
        "j": int(pairs[worst][1]),
        "distance": distances[worst],
    }
    return {
        "ok": True,
        "mapping": [[int(i), int(j)] for i, j in pairs],
        "rmsd": rmsd,
        "max_displacement": max_displacement,
        "n_mapped": len(pairs),
        "reason": reason,
    }
