"""Native ACP project registration and chemistry integration for RPH results.

Supports three real RPH result layouts purely inside ACP (no runtime import
from ``rph_core`` and zero writes back into external RPH directories):

1. ``rphp.acp-snapshot.v1`` (``snapshot.json`` + optional ``geometries/*.xyz``)
2. Raw RPH-P batch / record directories (``run_summary.json`` or record dirs
   carrying ``completed_graph.json`` / ``core_graph.json`` + optional validation,
   dissipation, species candidates and ``work/geometry/.../*.xyz``)
3. RPH M0 / V5 mechanism graph (``reaction_graph.v1.json`` or run dir with
   ``p/reaction_graph.v1.json``)

Each registered unit creates (or reuses/refreshes) a real native ACP project via
``ProjectManager``, copies verified XYZ geometries safely under
``<project_root>/rph/geometries/``, rewrites ``geometry_ref`` pointers to
project-scoped ``{"kind": "project-file", "projectId", "path"}`` references so
the single 3D Viewer opens them natively, and persists
``<project_root>/rph/projection.v1.json`` for cache-only GET reads across
``/chemistry/recursive-space``, ``/chemistry/graph-v2`` and
``/chemistry/graph-pages``.
"""

from __future__ import annotations

import copy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from acp.api.rph_p_projection import SNAPSHOT_SCHEMA, project_snapshot
from acp.api.rph_p_routes import RphPError
from acp.api.v1_routes import _EntryClass, _require_entry_access
from acp.api.v2_routes import _manager
from acp_services.contracts.access import AccessAction
from acp_services.data import project_files

router = APIRouter()

RPH_PROJECT_SETTINGS_SCHEMA = "acp3.rph.project.v1"
RPH_REGISTER_RESPONSE_SCHEMA = "acp3.rph.register.v1"
RPH_PERSISTED_REL_PATH = PurePosixPath("rph/projection.v1.json")
RPH_GEOMETRY_REL_DIR = PurePosixPath("rph/geometries")
DEFAULT_RPH_ROOTS: tuple[str, ...] = (
    r"E:\Calculations\AI4S_ML_Studys\Phobol\_scratch\rph_p_snapshot",
    r"E:\Calculations\AI4S_ML_Studys\Phobol\RPH\.v5_local\rph-p-minimal",
    r"E:\Calculations\AI4S_ML_Studys\Phobol\RPH\.v5_local",
)

MAX_DISCOVER_SOURCES = 64
MAX_REGISTER_BATCH = 32
MAX_SYSTEMS_PER_SPLIT = 100
MAX_JSON_BYTES = 16 * 1024 * 1024
MAX_XYZ_BYTES = 2 * 1024 * 1024
MAX_GEOMETRIES_PER_PROJECT = 500
MAX_SCAN_VISITED = 2000

_SKIP_DIR_NAMES = frozenset(
    {
        "__pycache__",
        ".git",
        ".venv",
        "venv",
        "node_modules",
        ".pytest_cache",
        "geometries",
        "work",
        "assets",
    }
)
_WINDOWS_REPARSE = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)


class RphRegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    path: str | None = Field(default=None, max_length=4096)
    paths: list[str] = Field(default_factory=list, max_length=MAX_REGISTER_BATCH)
    mode: Literal["batch", "per_system"] = "batch"
    system_ids: list[str] | None = Field(default=None, max_length=MAX_SYSTEMS_PER_SPLIT)
    if_exists: Literal["reuse", "refresh", "duplicate"] = "reuse"
    name_prefix: str = Field(default="", max_length=64)

    @model_validator(mode="after")
    def require_at_least_one_path(self) -> RphRegisterRequest:
        cleaned: list[str] = []
        if self.path and self.path.strip():
            cleaned.append(self.path.strip())
        for item in self.paths:
            text = str(item or "").strip()
            if text and text not in cleaned:
                cleaned.append(text)
        if not cleaned:
            raise ValueError("at least one RPH result path is required")
        self.paths = cleaned
        return self


def _is_link_or_reparse(path: Path) -> bool:
    try:
        info = path.lstat()
    except OSError:
        return True
    if stat.S_ISLNK(info.st_mode):
        return True
    return bool(getattr(info, "st_file_attributes", 0) & _WINDOWS_REPARSE)


def _validate_abs_path(raw_path: str, *, code: str = "rph_path_invalid") -> Path:
    text = str(raw_path or "").strip()
    if not text or "\x00" in text:
        raise RphPError(code, 400, "RPH path must be a non-empty local path")
    normalized = text.replace("\\", "/")
    parts = [part for part in normalized.split("/") if part]
    if ".." in parts:
        raise RphPError(code, 400, "RPH path must not contain '..' traversal segments")
    candidate = Path(text)
    if not candidate.is_absolute():
        raise RphPError(code, 400, "RPH path must be absolute")
    if not candidate.exists():
        raise RphPError("rph_source_not_found", 404, "RPH result path does not exist")
    if _is_link_or_reparse(candidate):
        raise RphPError(code, 400, "RPH path must not be a symlink or reparse point")
    return candidate.resolve(strict=True)


def _read_bounded_json(path: Path, *, max_bytes: int = MAX_JSON_BYTES) -> Any:
    if not path.is_file() or _is_link_or_reparse(path):
        raise RphPError("rph_source_not_found", 404, f"Missing RPH JSON file: {path.name}")
    size = path.stat().st_size
    if size > max_bytes:
        raise RphPError(
            "rph_source_too_large",
            413,
            f"RPH file exceeds {max_bytes // (1024 * 1024)} MiB budget",
        )
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RphPError(
            "rph_source_invalid",
            422,
            f"Unreadable or malformed JSON ({path.name}): {exc}",
        ) from exc


def _source_id(resolved_path: Path, kind: str) -> str:
    payload = f"{kind}:{resolved_path}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]


def _default_label(resolved: Path, kind: str, snapshot: dict[str, Any] | None = None) -> str:
    if kind == "rphp_snapshot":
        source_batch = str(((snapshot or {}).get("source") or {}).get("batch_dir") or "").strip()
        leaf = Path(source_batch).name if source_batch else ""
        parent = resolved.parent.name
        if leaf and parent and leaf.lower() != parent.lower():
            return f"{parent} ({leaf})"
        return parent or leaf or resolved.stem
    if kind == "rph_batch":
        return resolved.parent.name if resolved.is_file() else (resolved.name or "RPH Batch")
    if kind == "rph_m0_graph":
        if resolved.parent.name == "p" and resolved.parent.parent.name:
            return resolved.parent.parent.name
        return resolved.parent.name or resolved.stem
    return resolved.name or "RPH Result"


def _iso_mtime(path: Path) -> str:
    try:
        ts = path.stat().st_mtime
        return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        return ""


def _infer_family(reaction_type: str, fallback: str = "other") -> str:
    lowered = str(reaction_type or "").strip().lower()
    if "nitrone" in lowered or "3_2" in lowered or "[3+2]" in lowered:
        return "nitrone"
    if "oxyallyl" in lowered or "4_3" in lowered or "[4+3]" in lowered:
        return "oxyallyl_4_3"
    return str(reaction_type or fallback or "other").strip()


def _safe_rel_geometry_candidate(root: Path, rel_str: str) -> Path | None:
    clean = str(rel_str or "").strip().replace("\\", "/")
    if not clean or ":" in clean or clean.startswith("/"):
        return None
    parts = [p for p in clean.split("/") if p]
    if not parts or any(p in {".", ".."} or p.startswith(".") for p in parts):
        return None
    candidate = root.joinpath(*parts)
    try:
        if not candidate.is_file() or _is_link_or_reparse(candidate):
            return None
        resolved_root = root.resolve(strict=True)
        resolved = candidate.resolve(strict=True)
        resolved.relative_to(resolved_root)
        return resolved
    except (OSError, ValueError):
        return None


def _discover_xyz_under(directory: Path, limit: int = 8) -> list[Path]:
    found: list[Path] = []
    if not directory.is_dir() or _is_link_or_reparse(directory):
        return found
    for item in sorted(directory.rglob("*.xyz")):
        if _is_link_or_reparse(item) or not item.is_file():
            continue
        try:
            if item.stat().st_size <= MAX_XYZ_BYTES:
                found.append(item)
        except OSError:
            continue
        if len(found) >= limit:
            break
    return found


def _batch_dir_to_snapshot(target: Path) -> tuple[dict[str, Any], list[Path]]:
    """Convert an RPH-P batch directory (or run_summary.json / record dir) into snapshot v1."""
    batch_dir = target.parent if target.is_file() else target
    summary_path = batch_dir / "run_summary.json"
    summary_doc = _read_bounded_json(summary_path) if summary_path.is_file() else {}
    row_status_by_id: dict[str, str] = {}
    if isinstance(summary_doc, dict):
        for row in summary_doc.get("rows") or []:
            if isinstance(row, dict) and row.get("record_id"):
                row_status_by_id[str(row["record_id"])] = str(row.get("status") or "UNKNOWN")

    record_dirs: list[Path] = []
    if (batch_dir / "completed_graph.json").is_file() or (batch_dir / "core_graph.json").is_file():
        record_dirs = [batch_dir]
    else:
        for child in sorted(batch_dir.iterdir()):
            if not child.is_dir() or _is_link_or_reparse(child):
                continue
            if (child / "completed_graph.json").is_file() or (child / "core_graph.json").is_file():
                record_dirs.append(child)

    if not record_dirs:
        raise RphPError(
            "rph_source_invalid",
            422,
            "Directory contains no completed_graph.json or core_graph.json records",
        )

    systems: list[dict[str, Any]] = []
    families: dict[str, int] = {}
    geom_search_roots: list[Path] = [batch_dir]
    if (batch_dir / "geometries").is_dir():
        geom_search_roots.append(batch_dir / "geometries")

    for rec_dir in record_dirs:
        rec_id = rec_dir.name
        comp_path = rec_dir / "completed_graph.json"
        core_path = rec_dir / "core_graph.json"
        comp_doc = _read_bounded_json(comp_path) if comp_path.is_file() else {}
        if isinstance(comp_doc, dict) and isinstance(comp_doc.get("core_graph"), dict):
            core_doc = comp_doc["core_graph"]
            overall_status = str(comp_doc.get("status") or core_doc.get("status") or "")
        elif core_path.is_file():
            core_doc = _read_bounded_json(core_path)
            overall_status = str(core_doc.get("status") or "") if isinstance(core_doc, dict) else ""
        else:
            core_doc = {}
            overall_status = ""

        if not isinstance(core_doc, dict):
            core_doc = {}
        status = row_status_by_id.get(rec_id) or overall_status or "UNKNOWN"
        reaction_type = str(core_doc.get("reaction_type") or "")
        family = _infer_family(reaction_type, fallback="nitrone" if "nitrone" in rec_id else "other")
        families[family] = families.get(family, 0) + 1

        raw_species = list(core_doc.get("species") or [])
        if not raw_species and (rec_dir / "species_candidates.json").is_file():
            cand_doc = _read_bounded_json(rec_dir / "species_candidates.json")
            if isinstance(cand_doc, dict):
                raw_species = list(cand_doc.get("candidates") or [])
                if not reaction_type:
                    reaction_type = str(cand_doc.get("reaction_type") or "")

        species_list: list[dict[str, Any]] = []
        species_geometries: list[dict[str, Any]] = []
        for sp in raw_species:
            if not isinstance(sp, dict):
                continue
            sp_id = str(sp.get("species_id") or sp.get("id") or "")
            if not sp_id:
                continue
            smiles = sp.get("smiles")
            canonical = sp.get("canonical_smiles") or sp.get("canonical_isomeric_smiles") or smiles
            sp_xyz_candidates = (
                _discover_xyz_under(rec_dir / "work" / "geometry" / "species" / sp_id, limit=2)
                or _discover_xyz_under(rec_dir / "geometries", limit=2)
            )
            ig_entries: list[dict[str, Any]] = []
            for xyz_path in sp_xyz_candidates:
                rel = xyz_path.relative_to(batch_dir).as_posix()
                digest = hashlib.sha256(xyz_path.read_bytes()).hexdigest()
                ig_entry = {
                    "geometry_ref": rel,
                    "label": "初猜几何",
                    "source": "RPH initial_guess",
                    "status": "available",
                }
                ig_entries.append(ig_entry)
                species_geometries.append(
                    {
                        "owner": sp_id,
                        "kind": "initial_guess",
                        "asset_id": f"asset_{digest[:16]}",
                        "conformer_id": None,
                        "xyz_file": rel,
                        "geometry_sha256": digest,
                        "method": None,
                        "status": "available",
                        "evidence_kind": "real",
                        "provenance": {"record": rec_id, "pointer": "work/geometry"},
                    }
                )

            species_list.append(
                {
                    "id": sp_id,
                    "role": str(sp.get("role") or "species"),
                    "name": sp.get("name"),
                    "smiles": smiles,
                    "canonical_isomeric_smiles": canonical,
                    "formula": sp.get("formula"),
                    "charge": sp.get("charge"),
                    "multiplicity": sp.get("multiplicity"),
                    "identity_kind": "molecule_identity",
                    "metadata": {
                        "conformer_status": "not_registered",
                        "key_conformers": [],
                        "dft": {"status": "not_connected", "label": "DFT 结果尚未接入"},
                        "initial_guess_geometries": ig_entries,
                    },
                }
            )

        steps: list[dict[str, Any]] = []
        for st in core_doc.get("steps") or []:
            if not isinstance(st, dict):
                continue
            step_id = str(st.get("step_id") or st.get("id") or "")
            if not step_id:
                continue
            refs: list[str] = []
            for key in ("reactants", "products"):
                for r in st.get(key) or []:
                    if r and str(r) not in refs:
                        refs.append(str(r))
            ts_id = st.get("transition_state_id")
            if ts_id and str(ts_id) not in refs:
                refs.append(str(ts_id))
            label = str(st.get("template_rule") or st.get("description") or step_id)
            steps.append(
                {
                    "id": step_id,
                    "label": label,
                    "species_refs": refs,
                    "claim_status": "not_evaluated",
                }
            )

        paths: list[dict[str, Any]] = []
        for pw in core_doc.get("pathways") or []:
            if not isinstance(pw, dict) or not pw.get("path_id"):
                continue
            pw_label = " / ".join(
                str(part)
                for part in (pw.get("kind"), pw.get("regio_id"), pw.get("stereo_id"))
                if part
            ) or str(pw.get("path_id"))
            paths.append(
                {
                    "id": str(pw["path_id"]),
                    "label": pw_label,
                    "status": status,
                    "notes": [],
                }
            )

        diagnostics: list[dict[str, Any]] = []
        val_path = rec_dir / "validation.json"
        if val_path.is_file():
            val_doc = _read_bounded_json(val_path)
            if isinstance(val_doc, dict):
                for chk in val_doc.get("checks") or []:
                    if isinstance(chk, dict) and str(chk.get("status") or "").lower() in {"fail", "error", "warn", "warning"}:
                        diagnostics.append(
                            {
                                "code": str(chk.get("check_id") or "VALIDATION_ISSUE"),
                                "severity": "warning" if "warn" in str(chk.get("status") or "").lower() else "error",
                                "message": str(chk.get("message") or chk.get("check_id") or "validation diagnostic"),
                                "record": rec_id,
                            }
                        )
        unres_path = rec_dir / "unresolved.jsonl"
        if unres_path.is_file() and not _is_link_or_reparse(unres_path):
            try:
                raw_lines = unres_path.read_text(encoding="utf-8", errors="replace").splitlines()
                for line in raw_lines[:20]:
                    line = line.strip()
                    if not line:
                        continue
                    item = json.loads(line)
                    if isinstance(item, dict):
                        diagnostics.append(
                            {
                                "code": str(item.get("reason") or "UNRESOLVED_RECORD"),
                                "severity": "warning",
                                "message": str(item.get("detail") or item.get("reason") or "unresolved item"),
                                "record": rec_id,
                            }
                        )
            except (OSError, json.JSONDecodeError):
                pass

        systems.append(
            {
                "system_id": rec_id,
                "records": [rec_id],
                "family": family,
                "status": status,
                "reference_state": {
                    "hash": str(core_doc.get("core_graph_hash") or ""),
                    "label": str(reaction_type or rec_id),
                },
                "species": species_list,
                "steps": steps,
                "paths": paths,
                "observations": [],
                "geometries": species_geometries,
                "dft": {"status": "not_connected", "label": "DFT 结果尚未接入"},
                "diagnostics": diagnostics,
                "denominators": [],
            }
        )

    snapshot = {
        "schema": SNAPSHOT_SCHEMA,
        "generated_at": _iso_mtime(summary_path if summary_path.is_file() else record_dirs[0]),
        "generator": {"name": "rph-batch", "version": "5.0", "revision": "native-reader"},
        "source": {
            "batch_dir": batch_dir.name,
            "predict_batch_dir": None,
            "mode": str(summary_doc.get("mode") or "explain") if isinstance(summary_doc, dict) else "explain",
            "digests": {},
        },
        "batch": {
            "records": len(record_dirs),
            "systems": len(systems),
            "families": families,
        },
        "systems": systems,
    }
    return snapshot, geom_search_roots


def _m0_graph_to_snapshot(graph_path: Path) -> tuple[dict[str, Any], list[Path]]:
    """Convert an RPH M0 ``reaction_graph.v1.json`` into snapshot v1."""
    doc = _read_bounded_json(graph_path)
    if not isinstance(doc, dict) or doc.get("schema_version") != "reaction_graph.v1":
        raise RphPError("rph_source_invalid", 422, "Expected reaction_graph.v1 JSON document")

    all_species: dict[str, dict[str, Any]] = {}
    for sp in doc.get("species") or []:
        if isinstance(sp, dict) and sp.get("species_id"):
            all_species[str(sp["species_id"])] = sp

    steps_by_pathway: dict[str, list[dict[str, Any]]] = {}
    for st in doc.get("steps") or []:
        if not isinstance(st, dict):
            continue
        pw = str(st.get("pathway_id") or st.get("step_id") or "main")
        steps_by_pathway.setdefault(pw, []).append(st)

    pathway_meta = ((doc.get("metadata") or {}).get("pathways") or {})
    reaction_type = str(doc.get("reaction_type") or ((doc.get("template") or {}).get("name")) or "reaction")
    family = _infer_family(reaction_type, fallback="nitrone")
    pathway_ids = list(dict.fromkeys([str(p) for p in (doc.get("pathways") or [])] + list(steps_by_pathway.keys())))
    if not pathway_ids:
        pathway_ids = [str(doc.get("graph_id") or "m0_graph")]

    systems: list[dict[str, Any]] = []
    for pw_id in pathway_ids:
        pw_steps = steps_by_pathway.get(pw_id, [])
        sp_ids_needed: list[str] = []
        norm_steps: list[dict[str, Any]] = []
        for st in pw_steps:
            refs: list[str] = []
            for key in ("reactants", "products"):
                for sid in st.get(key) or []:
                    s_str = str(sid)
                    if s_str and s_str not in refs:
                        refs.append(s_str)
                    if s_str and s_str not in sp_ids_needed:
                        sp_ids_needed.append(s_str)
                        origin_pre = ((all_species.get(s_str) or {}).get("origin") or {}).get("precursor_species_ids") or []
                        for pre_id in origin_pre:
                            if str(pre_id) not in sp_ids_needed:
                                sp_ids_needed.append(str(pre_id))
            norm_steps.append(
                {
                    "id": str(st.get("step_id") or f"{pw_id}_step"),
                    "label": str(st.get("template_rule") or reaction_type),
                    "species_refs": refs,
                    "claim_status": "not_evaluated",
                }
            )
        if not pw_steps and len(pathway_ids) == 1:
            sp_ids_needed = list(all_species.keys())

        sys_species: list[dict[str, Any]] = []
        for sid in sp_ids_needed:
            raw = all_species.get(sid)
            if not raw:
                continue
            sys_species.append(
                {
                    "id": sid,
                    "role": str(raw.get("role") or "species"),
                    "name": raw.get("name"),
                    "smiles": raw.get("smiles"),
                    "canonical_isomeric_smiles": raw.get("canonical_smiles") or raw.get("smiles"),
                    "formula": raw.get("formula"),
                    "charge": raw.get("charge"),
                    "multiplicity": raw.get("multiplicity"),
                    "identity_kind": "molecule_identity",
                    "metadata": {
                        "conformer_status": "not_registered",
                        "key_conformers": [],
                        "dft": {"status": "not_connected", "label": "DFT 结果尚未接入"},
                        "initial_guess_geometries": [],
                    },
                }
            )

        pw_info = pathway_meta.get(pw_id) if isinstance(pathway_meta, dict) else {}
        source_rows = [str(r) for r in ((pw_info or {}).get("source_rows") or [])] or [pw_id]
        systems.append(
            {
                "system_id": pw_id,
                "records": source_rows,
                "family": family,
                "status": "READY",
                "reference_state": {
                    "hash": str(doc.get("content_hash") or ""),
                    "label": str((pw_info or {}).get("kind") or reaction_type),
                },
                "species": sys_species,
                "steps": norm_steps,
                "paths": [{"id": pw_id, "label": str((pw_info or {}).get("notes") or pw_id), "status": "READY", "notes": []}],
                "observations": [],
                "geometries": [],
                "dft": {"status": "not_connected", "label": "DFT 结果尚未接入"},
                "diagnostics": [],
                "denominators": [],
            }
        )

    snapshot = {
        "schema": SNAPSHOT_SCHEMA,
        "generated_at": str(doc.get("created_utc") or _iso_mtime(graph_path)),
        "generator": {"name": "rph-m0", "version": "reaction_graph.v1", "revision": str(doc.get("revision") or 1)},
        "source": {
            "batch_dir": graph_path.parent.name,
            "predict_batch_dir": None,
            "mode": "mechanism",
            "digests": {},
        },
        "batch": {
            "records": len(systems),
            "systems": len(systems),
            "families": {family: len(systems)},
        },
        "systems": systems,
    }
    return snapshot, [graph_path.parent]


def _classify_rph_target(resolved: Path) -> tuple[str, Path]:
    if resolved.is_file():
        if resolved.name == "snapshot.json":
            return "rphp_snapshot", resolved
        if resolved.name == "reaction_graph.v1.json":
            return "rph_m0_graph", resolved
        if resolved.name in {"run_summary.json", "completed_graph.json", "core_graph.json"}:
            return "rph_batch", resolved.parent
        raise RphPError("rph_source_unsupported", 422, f"Unsupported RPH file: {resolved.name}")

    if (resolved / "snapshot.json").is_file():
        return "rphp_snapshot", resolved / "snapshot.json"
    if (resolved / "reaction_graph.v1.json").is_file():
        return "rph_m0_graph", resolved / "reaction_graph.v1.json"
    if (resolved / "p" / "reaction_graph.v1.json").is_file():
        return "rph_m0_graph", resolved / "p" / "reaction_graph.v1.json"
    if (resolved / "run_summary.json").is_file() or (resolved / "completed_graph.json").is_file() or (resolved / "core_graph.json").is_file():
        return "rph_batch", resolved
    for child in resolved.iterdir():
        if child.is_dir() and not _is_link_or_reparse(child):
            if (child / "completed_graph.json").is_file() or (child / "core_graph.json").is_file():
                return "rph_batch", resolved
    raise RphPError(
        "rph_source_not_found",
        404,
        "Path is not a recognized RPH snapshot, batch run, or reaction_graph directory",
    )


def load_rph_source_snapshot(raw_path: str) -> tuple[str, Path, dict[str, Any], list[Path]]:
    """Resolve and normalize any supported RPH result target into (kind, manifest_path, snapshot_v1, geom_roots)."""
    resolved = _validate_abs_path(raw_path)
    kind, target = _classify_rph_target(resolved)
    if kind == "rphp_snapshot":
        doc = _read_bounded_json(target)
        if not isinstance(doc, dict) or doc.get("schema") != SNAPSHOT_SCHEMA:
            raise RphPError("snapshot_schema_unsupported", 422, "snapshot.json must carry schema rphp.acp-snapshot.v1")
        roots: list[Path] = [target.parent]
        batch_raw = str(((doc.get("source") or {}).get("batch_dir")) or "").strip()
        if batch_raw:
            batch_candidate = Path(batch_raw)
            if batch_candidate.is_absolute() and batch_candidate.is_dir() and not _is_link_or_reparse(batch_candidate):
                roots.append(batch_candidate.resolve())
        return kind, target, doc, roots
    if kind == "rph_batch":
        doc, roots = _batch_dir_to_snapshot(target)
        return kind, target, doc, roots
    doc, roots = _m0_graph_to_snapshot(target)
    return kind, target, doc, roots


def discover_rph_sources(
    root: str,
    *,
    projects: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Bounded discovery of RPH snapshots, batch runs, and M0 graphs under ``root``."""
    base = _validate_abs_path(root, code="snapshots_root_invalid")
    if not base.is_dir():
        raise RphPError("snapshots_root_invalid", 400, "RPH directory root must be a directory")

    proj_by_source_id: dict[str, list[dict[str, str]]] = {}
    for proj in projects or []:
        rph_meta = (proj.get("settings") or {}).get("rph") if isinstance(proj.get("settings"), dict) else None
        if isinstance(rph_meta, dict) and rph_meta.get("source_id"):
            proj_by_source_id.setdefault(str(rph_meta["source_id"]), []).append(
                {
                    "project_id": str(proj["project_id"]),
                    "name": str(proj.get("name") or proj["project_id"]),
                    "scope": str(rph_meta.get("mode") or "batch"),
                }
            )

    discovered: list[dict[str, Any]] = []
    seen_targets: set[Path] = set()

    def _add_candidate(kind: str, target: Path) -> None:
        nonlocal discovered
        if len(discovered) >= MAX_DISCOVER_SOURCES:
            return
        resolved = target.resolve()
        if resolved in seen_targets:
            return
        seen_targets.add(resolved)
        try:
            _, _, snap, _ = load_rph_source_snapshot(str(resolved))
        except RphPError:
            return
        sid = _source_id(resolved, kind)
        sys_ids = [str(s.get("system_id") or "") for s in (snap.get("systems") or []) if isinstance(s, dict) and s.get("system_id")]
        discovered.append(
            {
                "id": sid,
                "kind": kind,
                "name": _default_label(resolved, kind, snap),
                "path": str(resolved),
                "generated_at": str(snap.get("generated_at") or _iso_mtime(resolved)),
                "batch": snap.get("batch") or {"records": len(sys_ids), "systems": len(sys_ids), "families": {}},
                "system_ids": sys_ids[:100],
                "registered_projects": proj_by_source_id.get(sid, []),
            }
        )

    # First check direct target at root itself.
    try:
        kind, target = _classify_rph_target(base)
        _add_candidate(kind, target)
    except RphPError:
        pass

    # Bounded BFS up to 3 levels excluding pytest/temp noise unless empty.
    queue: list[tuple[Path, int]] = [(base, 0)]
    visited = 0
    while queue and len(discovered) < MAX_DISCOVER_SOURCES and visited < MAX_SCAN_VISITED:
        cur, depth = queue.pop(0)
        visited += 1
        if depth > 0:
            try:
                kind, target = _classify_rph_target(cur)
                _add_candidate(kind, target)
                continue
            except RphPError:
                pass
        if depth >= 3:
            continue
        try:
            children = sorted(cur.iterdir())
        except OSError:
            continue
        for child in children:
            if not child.is_dir() or _is_link_or_reparse(child):
                continue
            name_lower = child.name.lower()
            if (
                name_lower in _SKIP_DIR_NAMES
                or name_lower.startswith(".")
                or name_lower.startswith("pytest-")
                or name_lower.startswith("independent-pytest")
                or name_lower.startswith("rphp-baseline-")
                or name_lower.startswith("rphp-v4-baseline-")
                or name_lower.startswith("test_")
            ):
                continue
            queue.append((child, depth + 1))

    discovered.sort(key=lambda item: (item["kind"], item["name"].lower(), item["path"]))
    return {"root": str(base), "sources": discovered}


def discover_default_rph_sources(*, projects: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Scan all existing default RPH directories and deduplicate discovered sources."""
    merged: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    roots_used: list[str] = []
    for cand in DEFAULT_RPH_ROOTS:
        if not Path(cand).is_dir():
            continue
        roots_used.append(cand)
        try:
            batch = discover_rph_sources(cand, projects=projects)
        except RphPError:
            continue
        for item in batch.get("sources") or []:
            sid = str(item.get("id") or "")
            if sid and sid in seen_ids:
                continue
            if sid:
                seen_ids.add(sid)
            merged.append(item)
    merged.sort(key=lambda item: (item["kind"], item["name"].lower(), item["path"]))
    return {"root": roots_used[0] if roots_used else DEFAULT_RPH_ROOTS[0], "sources": merged}


def _rewrite_geometry_refs_in_obj(
    obj: Any,
    geom_map: dict[str, str],
    project_id: str,
) -> Any:
    if isinstance(obj, list):
        for item in obj:
            _rewrite_geometry_refs_in_obj(item, geom_map, project_id)
        return obj
    if isinstance(obj, dict):
        if "geometry_ref" in obj and isinstance(obj["geometry_ref"], str):
            mapped_rel = geom_map.get(obj["geometry_ref"])
            if mapped_rel:
                obj["geometry_ref"] = {
                    "kind": "project-file",
                    "projectId": project_id,
                    "path": mapped_rel,
                }
        if "xyz_file" in obj and isinstance(obj["xyz_file"], str):
            mapped_rel = geom_map.get(obj["xyz_file"])
            if mapped_rel:
                obj["xyz_file"] = mapped_rel
        for val in obj.values():
            if isinstance(val, (dict, list)):
                _rewrite_geometry_refs_in_obj(val, geom_map, project_id)
    return obj


def _safe_geometry_filename(rel_str: str, seen_names: set[str]) -> str:
    raw_name = Path(str(rel_str).replace("\\", "/")).name or "structure.xyz"
    clean = re.sub(r"[^A-Za-z0-9_.-]+", "_", raw_name).lstrip(".")
    if not clean.lower().endswith(".xyz"):
        clean = f"{clean}.xyz"
    candidate = clean
    idx = 2
    while candidate in seen_names:
        stem = clean[:-4]
        candidate = f"{stem}_{idx}.xyz"
        idx += 1
    seen_names.add(candidate)
    return candidate


def _collect_referenced_geometries(snapshot: dict[str, Any]) -> list[str]:
    refs: list[str] = []

    def _add(val: Any) -> None:
        text = str(val or "").strip()
        if text and text not in refs:
            refs.append(text)

    for sys_item in snapshot.get("systems") or []:
        if not isinstance(sys_item, dict):
            continue
        for geom in sys_item.get("geometries") or []:
            if isinstance(geom, dict):
                _add(geom.get("xyz_file") or geom.get("geometry_ref"))
        for sp in sys_item.get("species") or []:
            if not isinstance(sp, dict):
                continue
            meta = sp.get("metadata") or {}
            for key in ("initial_guess_geometries", "key_conformers", "conformers"):
                for entry in meta.get(key) or []:
                    if isinstance(entry, dict):
                        _add(entry.get("geometry_ref"))
    return refs


def _copy_geometries_into_project(
    snapshot: dict[str, Any],
    geom_search_roots: list[Path],
    project_dir: Path,
) -> dict[str, str]:
    refs = _collect_referenced_geometries(snapshot)
    if not refs:
        return {}
    dest_dir = project_dir / RPH_GEOMETRY_REL_DIR
    dest_dir.mkdir(parents=True, exist_ok=True)
    mapping: dict[str, str] = {}
    seen_names: set[str] = set()
    copied = 0
    for ref in refs:
        if copied >= MAX_GEOMETRIES_PER_PROJECT:
            break
        src_path: Path | None = None
        for root in geom_search_roots:
            src_path = _safe_rel_geometry_candidate(root, ref)
            if src_path is not None:
                break
        if src_path is None:
            continue
        try:
            data = src_path.read_bytes()
        except OSError:
            continue
        if not data or len(data) > MAX_XYZ_BYTES:
            continue
        filename = _safe_geometry_filename(ref, seen_names)
        dest_file = dest_dir / filename
        tmp_file = dest_dir / f".tmp_{filename}.{os.getpid()}"
        tmp_file.write_bytes(data)
        os.replace(tmp_file, dest_file)
        rel_posix = (RPH_GEOMETRY_REL_DIR / filename).as_posix()
        mapping[ref] = rel_posix
        copied += 1
    return mapping


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".tmp_{path.name}.{os.getpid()}"
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def _unique_project_name(manager_projects: Any, desired: str) -> str:
    base = str(desired or "RPH Project").strip()[:80] or "RPH Project"
    existing = {str(p.get("name") or "").strip().lower() for p in manager_projects.list_projects()}
    if base.lower() not in existing:
        return base
    for idx in range(2, 1000):
        candidate = f"{base} ({idx})"
        if candidate.lower() not in existing:
            return candidate
    return f"{base} ({hashlib.sha256(base.encode()).hexdigest()[:6]})"


def _find_existing_rph_project(manager_projects: Any, unit_key: str) -> dict[str, Any] | None:
    for proj in manager_projects.list_projects():
        rph_meta = (proj.get("settings") or {}).get("rph") if isinstance(proj.get("settings"), dict) else None
        if isinstance(rph_meta, dict) and rph_meta.get("source_key") == unit_key:
            return proj
    return None


def _build_split_snapshot(full_snap: dict[str, Any], system_item: dict[str, Any]) -> dict[str, Any]:
    family = str(system_item.get("family") or "other")
    records = list(system_item.get("records") or [system_item.get("system_id") or ""])
    return {
        "schema": SNAPSHOT_SCHEMA,
        "generated_at": full_snap.get("generated_at") or "",
        "generator": copy.deepcopy(full_snap.get("generator") or {}),
        "source": copy.deepcopy(full_snap.get("source") or {}),
        "batch": {
            "records": len([r for r in records if r]) or 1,
            "systems": 1,
            "families": {family: 1},
        },
        "systems": [copy.deepcopy(system_item)],
    }


def _register_single_unit(
    manager: Any,
    *,
    unit_key: str,
    source_id: str,
    source_kind: str,
    mode: Literal["batch", "per_system"],
    desired_name: str,
    description: str,
    sub_snapshot: dict[str, Any],
    target_path: Path,
    geom_roots: list[Path],
    if_exists: Literal["reuse", "refresh", "duplicate"],
) -> dict[str, Any]:
    existing = None if if_exists == "duplicate" else _find_existing_rph_project(manager.projects, unit_key)
    projection = project_snapshot(
        sub_snapshot,
        snapshot_id=source_id,
        snapshot_path=target_path.name,
    )

    if existing is not None and if_exists == "reuse":
        proj_dir = Path(str(existing.get("run_root") or ""))
        if proj_dir.is_dir() and (proj_dir / RPH_PERSISTED_REL_PATH).is_file():
            return {
                "project_id": existing["project_id"],
                "name": existing["name"],
                "status": "existing",
                "mode": mode,
                "source_id": source_id,
                "source_kind": source_kind,
                "rph": ((existing.get("settings") or {}).get("rph") or {}),
            }

    sys_ids = [str(s.get("system_id") or "") for s in (sub_snapshot.get("systems") or []) if isinstance(s, dict) and s.get("system_id")]
    graph_nodes = (projection.get("graph") or {}).get("nodes") or []
    species_count = sum(1 for node in graph_nodes if isinstance(node, dict) and node.get("layer") == "species")
    steps_count = sum(1 for node in graph_nodes if isinstance(node, dict) and node.get("layer") == "reaction_step")
    rph_summary = {
        "schema": RPH_PROJECT_SETTINGS_SCHEMA,
        "source_key": unit_key,
        "source_id": source_id,
        "source_kind": source_kind,
        "mode": mode,
        "source_label": desired_name,
        "system_ids": sys_ids[:100],
        "records_count": int((sub_snapshot.get("batch") or {}).get("records") or len(sys_ids)),
        "systems_count": len(sys_ids),
        "species_count": species_count,
        "steps_count": steps_count,
        "registered_at": datetime.now(tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    if existing is not None:
        project = existing
        op_status = "updated"
    else:
        name = _unique_project_name(manager.projects, desired_name)
        tags = ["rph", source_kind]
        project = manager.projects.create_project(
            name,
            description=description,
            tags=tags,
            settings={"rph": rph_summary},
        )
        op_status = "created"

    project_id = str(project["project_id"])
    project_dir = Path(str(project["run_root"])).resolve()
    project_dir.mkdir(parents=True, exist_ok=True)
    geom_map = _copy_geometries_into_project(sub_snapshot, geom_roots, project_dir)
    rph_summary["geometries_count"] = len(geom_map)

    persisted = copy.deepcopy(projection)
    persisted["graph"]["project_id"] = project_id
    if isinstance(persisted.get("chemical_space"), dict):
        persisted["chemical_space"]["projectId"] = project_id
    if geom_map:
        _rewrite_geometry_refs_in_obj(persisted, geom_map, project_id)
    _write_json_atomic(project_dir / RPH_PERSISTED_REL_PATH, persisted)

    cur_settings = dict(project.get("settings") or {})
    cur_settings["rph"] = rph_summary
    cur_tags = list(dict.fromkeys([str(t) for t in (project.get("tags") or [])] + ["rph", source_kind]))
    manager.projects.update_project(project_id, tags=cur_tags, settings=cur_settings, description=description)

    return {
        "project_id": project_id,
        "name": project["name"],
        "status": op_status,
        "mode": mode,
        "source_id": source_id,
        "source_kind": source_kind,
        "rph": rph_summary,
    }


def register_rph_sources(
    manager: Any,
    req: RphRegisterRequest,
) -> dict[str, Any]:
    """Register one or more RPH result paths as independent native ACP projects."""
    registered: list[dict[str, Any]] = []
    for raw_path in req.paths:
        kind, target_path, full_snap, geom_roots = load_rph_source_snapshot(raw_path)
        sid = _source_id(target_path, kind)
        base_label = _default_label(target_path, kind, full_snap)
        prefix = f"{req.name_prefix.strip()} · " if req.name_prefix.strip() else ""

        if req.mode == "per_system":
            systems = [s for s in (full_snap.get("systems") or []) if isinstance(s, dict)]
            wanted = {str(x).strip() for x in (req.system_ids or []) if str(x).strip()}
            if wanted:
                systems = [s for s in systems if str(s.get("system_id") or "") in wanted]
            if not systems:
                raise RphPError("rph_no_matching_systems", 404, "No matching RPH systems found to register")
            for sys_item in systems[:MAX_SYSTEMS_PER_SPLIT]:
                sys_id = str(sys_item.get("system_id") or "system")
                unit_key = f"{sid}:system:{sys_id}"
                sub_snap = _build_split_snapshot(full_snap, sys_item)
                family = str(sys_item.get("family") or "rph")
                registered.append(
                    _register_single_unit(
                        manager,
                        unit_key=unit_key,
                        source_id=sid,
                        source_kind=kind,
                        mode="per_system",
                        desired_name=f"{prefix}{sys_id}",
                        description=f"RPH {kind} ({family}) — {sys_id}",
                        sub_snapshot=sub_snap,
                        target_path=target_path,
                        geom_roots=geom_roots,
                        if_exists=req.if_exists,
                    )
                )
        else:
            unit_key = f"{sid}:batch"
            rec_count = int((full_snap.get("batch") or {}).get("records") or len(full_snap.get("systems") or []))
            sys_count = len(full_snap.get("systems") or [])
            registered.append(
                _register_single_unit(
                    manager,
                    unit_key=unit_key,
                    source_id=sid,
                    source_kind=kind,
                    mode="batch",
                    desired_name=f"{prefix}{base_label}",
                    description=f"RPH {kind} ({rec_count} records · {sys_count} systems)",
                    sub_snapshot=full_snap,
                    target_path=target_path,
                    geom_roots=geom_roots,
                    if_exists=req.if_exists,
                )
            )

    counts = {
        "created": sum(1 for item in registered if item["status"] == "created"),
        "updated": sum(1 for item in registered if item["status"] == "updated"),
        "existing": sum(1 for item in registered if item["status"] == "existing"),
    }
    return {
        "schema": RPH_REGISTER_RESPONSE_SCHEMA,
        "registered": registered,
        "primary_project": registered[0] if registered else None,
        "counts": counts,
    }


def load_project_rph_projection(manager: Any, project_id: str) -> dict[str, Any] | None:
    """Read persisted native RPH projection for ``project_id``, or ``None`` if not an RPH project."""
    projects = getattr(manager, "projects", None)
    if projects is None or not hasattr(projects, "get_project"):
        return None
    project = projects.get_project(project_id)
    if project is None:
        return None
    raw_root = str(project.get("run_root") or "")
    if not raw_root:
        return None
    try:
        root = project_files.resolve_project_root(raw_root, manager.run_root)
    except project_files.ProjectFileError:
        return None
    target = root / RPH_PERSISTED_REL_PATH
    try:
        if _is_link_or_reparse(target.parent) or _is_link_or_reparse(target) or not target.is_file():
            return None
        if target.stat().st_size > MAX_JSON_BYTES:
            return None
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or payload.get("schema") != "acp3.rph-p.projection.v1":
        return None
    return payload


def merge_rph_projection_into_unified_graph(
    unified: dict[str, Any],
    projection: dict[str, Any],
    *,
    project_id: str,
    include_depictions: bool = True,
) -> dict[str, Any]:
    """Attach a project's persisted RPH graph & depictions to a ``unified_network`` response."""
    rph_graph = copy.deepcopy(projection.get("graph") or {})
    rph_nodes = [n for n in (rph_graph.get("nodes") or []) if isinstance(n, dict)]
    rph_edges = [e for e in (rph_graph.get("edges") or []) if isinstance(e, dict)]
    depictions = projection.get("depictions") or {}

    if include_depictions and isinstance(depictions, dict):
        for node in rph_nodes:
            if node.get("layer") != "species":
                continue
            nid = str(node.get("node_id") or "")
            svg = depictions.get(nid)
            if isinstance(svg, str) and svg.strip():
                meta = node.setdefault("metadata", {})
                if isinstance(meta, dict) and not meta.get("depiction"):
                    meta["depiction"] = {"svg": svg, "version": "rph-1"}

    existing_nodes = list(unified.get("nodes") or [])
    existing_ids = {str(n.get("node_id") or "") for n in existing_nodes if isinstance(n, dict)}
    merged_nodes = existing_nodes + [n for n in rph_nodes if str(n.get("node_id") or "") not in existing_ids]

    existing_edges = list(unified.get("edges") or [])
    existing_edge_ids = {str(e.get("edge_id") or "") for e in existing_edges if isinstance(e, dict)}
    merged_edges = existing_edges + [e for e in rph_edges if str(e.get("edge_id") or "") not in existing_edge_ids]

    unified["nodes"] = merged_nodes
    unified["edges"] = merged_edges
    unified["project_id"] = project_id
    if not existing_nodes and rph_graph.get("identity_kind"):
        unified["identity_kind"] = rph_graph["identity_kind"]

    counts = dict(unified.get("counts") or {})
    rph_counts = rph_graph.get("counts") or {}
    if not existing_nodes and isinstance(rph_counts, dict):
        for k, v in rph_counts.items():
            if isinstance(v, int):
                counts[k] = v
    else:
        for k, v in (rph_counts or {}).items():
            if isinstance(v, int):
                counts[k] = int(counts.get(k, 0)) + v
    counts["edges"] = len(merged_edges)
    unified["counts"] = counts

    if not unified.get("snapshot_id"):
        snap_id = ((projection.get("snapshot") or {}).get("id")) or ""
        if snap_id:
            unified["snapshot_id"] = f"rph:{snap_id}"

    raw_diags = list(unified.get("diagnostics") or [])
    rph_diags = list(projection.get("diagnostics") or [])
    if rph_diags:
        raw_diags.extend(d for d in rph_diags if isinstance(d, dict))
    unified["diagnostics"] = raw_diags
    return unified


@router.get("/rph-p/sources")
def list_rph_sources_route(
    request: Request,
    root: str | None = None,
) -> dict[str, Any]:
    """List RPH snapshots, batch directories, and reaction_graph results under ``root``."""
    _require_entry_access(request, _EntryClass.CACHE_READ, action=AccessAction.READ)
    manager = _manager(request)
    try:
        projects = manager.projects.list_projects()
        if not root or not root.strip():
            return discover_default_rph_sources(projects=projects)
        return discover_rph_sources(root, projects=projects)
    except RphPError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message},
        ) from exc


@router.post("/rph-p/register", status_code=201)
def register_rph_sources_route(
    body: RphRegisterRequest,
    request: Request,
) -> dict[str, Any]:
    """Persistently register RPH results as independent native ACP projects."""
    _require_entry_access(request, _EntryClass.STRUCTURE_SOURCES, action=AccessAction.WRITE)
    manager = _manager(request)
    try:
        return register_rph_sources(manager, body)
    except RphPError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message},
        ) from exc
