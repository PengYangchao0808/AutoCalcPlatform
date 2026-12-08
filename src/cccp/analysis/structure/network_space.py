"""Bounded, pure chemical-space analysis; groups never assert identity."""

from __future__ import annotations

from typing import Any

import numpy as np

from cccp.analysis.identity import identity_fingerprint

__all__ = ["molecular_space", "geometry_space", "geometry_record", "recursive_chemical_space"]

MAX_OBJECTS = 500


def geometry_record(
    *,
    record_id: str,
    species_ref: str,
    charge: int,
    multiplicity: int,
    atom_uids: list[str] | tuple[str, ...],
    symbols: list[str] | tuple[str, ...],
    positions: list[list[float]] | tuple[tuple[float, ...], ...],
) -> dict[str, Any]:
    """One coordinate-bearing record for :func:`geometry_space`.

    The record shape is owned here so a caller outside this module never has to
    spell a coordinate key itself; callers stay responsible for the identity and
    atom-mapping facts they pass in.
    """
    return {
        "id": str(record_id),
        "species_ref": str(species_ref),
        "charge": charge,
        "multiplicity": multiplicity,
        "atom_uids": [str(uid) for uid in atom_uids],
        "symbols": [str(symbol) for symbol in symbols],
        "coordinates": [[float(value) for value in row] for row in positions],
    }


def _ids(records: list[dict[str, Any]]) -> list[str]:
    ids = [str(row["id"]) for row in records]
    if len(ids) > MAX_OBJECTS or len(set(ids)) != len(ids) or any(not x for x in ids):
        raise ValueError("objects must have unique ids and fit the 500-object budget")
    return ids


def _embedding(distances: np.ndarray) -> list[list[float]]:
    """Classical metric MDS baseline, with deterministic eigenvector signs."""
    n = len(distances)
    if n == 0:
        return []
    center = np.eye(n) - np.ones((n, n)) / n
    gram = -0.5 * center @ distances**2 @ center
    values, vectors = np.linalg.eigh(gram)
    coords = np.zeros((n, 2))
    for axis, index in enumerate(np.argsort(values)[::-1][:2]):
        vector = vectors[:, index]
        if vector[np.argmax(np.abs(vector))] < 0:
            vector = -vector
        coords[:, axis] = vector * np.sqrt(max(0.0, values[index]))
    return coords.tolist()


def _result(
    ids: list[str],
    distances: np.ndarray,
    groups: list[list[int]],
    method: str,
    config: dict[str, Any],
    excluded: list[dict[str, str]],
) -> dict[str, Any]:
    positions = _embedding(distances)
    clusters = []
    for members in groups:
        medoid = min(members, key=lambda i: (float(distances[i, members].sum()), ids[i]))
        clusters.append({"members": [ids[i] for i in members], "representative": ids[medoid]})
    return {
        "schema": "acp3.chemistry.space.v1",
        "method": method,
        "config": config,
        "object_ids": ids,
        "clusters": clusters,
        "reference_positions": dict(zip(ids, positions)),
        "excluded": excluded,
        "analysis_id": identity_fingerprint(
            {"ids": ids, "distances": distances.tolist(), "method": method, "config": config}
        ),
        "distance_matrix": distances.tolist(),
        "embedding": "classical_mds",
        "identity_equivalence": False,
    }


def molecular_space(
    records: list[dict[str, Any]],
    *,
    distance_threshold: float = 0.4,
    min_objects_for_clustering: int = 1,
) -> dict[str, Any]:
    """Morgan/Tanimoto + Butina; no neutralization, tautomer or species merging.

    Inputs are registered stable molecular topologies, not inferred TS graphs.
    Unknown electronic state is excluded instead of defaulted to singlet.
    """
    from rdkit import Chem, DataStructs, rdBase
    from rdkit.Chem import GraphDescriptors, rdFingerprintGenerator
    from rdkit.ML.Cluster import Butina

    _ids(records)
    if not 0 <= distance_threshold <= 1:
        raise ValueError("distance_threshold must be between 0 and 1")
    if type(min_objects_for_clustering) is not int or min_objects_for_clustering < 1:
        raise ValueError("min_objects_for_clustering must be a positive integer")
    valid, fps, descriptions, excluded = [], [], {}, []
    generator = rdFingerprintGenerator.GetMorganGenerator(
        radius=2, fpSize=2048, includeChirality=True
    )
    for row in sorted(records, key=lambda r: str(r["id"])):
        key = str(row["id"])
        reason = ""
        if row.get("charge") is None or row.get("multiplicity") is None:
            reason = "unknown_electronic_state"
        elif row.get("role") in {"TS", "ts", "transition_state"}:
            reason = "transition_state_requires_geometry"
        mol = Chem.MolFromSmiles(str(row.get("smiles") or "")) if not reason else None
        if not reason and (mol is None or mol.GetNumAtoms() == 0):
            reason = "invalid_topology"
        if not reason and Chem.GetFormalCharge(mol) != row["charge"]:
            reason = "charge_conflict"
        if reason:
            excluded.append({"id": key, "reason": reason})
            continue
        valid.append(key)
        fps.append(generator.GetFingerprint(mol))
        descriptions[key] = {
            "bertz_ct": GraphDescriptors.BertzCT(mol),
            "heavy_atoms": mol.GetNumHeavyAtoms(),
        }
    n = len(valid)
    distances = np.zeros((n, n))
    for i in range(n):
        for j in range(i):
            distances[i, j] = distances[j, i] = 1 - DataStructs.TanimotoSimilarity(fps[i], fps[j])
    groups = (
        [
            list(x)
            for x in Butina.ClusterData(
                distances, n, distance_threshold, isDistData=True, reordering=True
            )
        ]
        if n >= min_objects_for_clustering
        else []
    )
    result = _result(
        valid,
        distances,
        groups,
        "morgan_tanimoto_butina",
        {
            "radius": 2,
            "bits": 2048,
            "chirality": True,
            "distance_threshold": distance_threshold,
            "rdkit": rdBase.rdkitVersion,
        },
        excluded,
    )
    result["descriptors"] = descriptions
    if min_objects_for_clustering > 1:
        result["config"]["min_objects_for_clustering"] = min_objects_for_clustering
        if n < min_objects_for_clustering:
            result["limitation"] = "insufficient_objects_for_clustering"
    result["input_digest"] = identity_fingerprint(sorted(records, key=lambda r: str(r["id"])))
    # Small research sets use MDS; UMAP is optional and never blocks browsing.
    if n >= 30 and len({tuple(fp.GetOnBits()) for fp in fps}) >= 5:
        try:
            from umap import UMAP
        except ImportError:
            result["limitation"] = "umap_not_installed"
        else:
            from importlib.metadata import version

            result["config"]["umap"] = {
                "version": version("umap-learn"),
                "n_neighbors": min(15, n - 1),
                "min_dist": 0.15,
                "seed": 42,
            }
            coords = UMAP(
                metric="precomputed",
                n_neighbors=min(15, n - 1),
                min_dist=0.15,
                random_state=42,
                init="random",
            ).fit_transform(distances)
            result["reference_positions"] = dict(zip(valid, coords.tolist()))
            result["embedding"] = "umap"
    result["analysis_id"] = identity_fingerprint(
        {key: value for key, value in result.items() if key != "analysis_id"}
    )
    return result


def geometry_space(records: list[dict[str, Any]], *, threshold: float = 0.5) -> dict[str, Any]:
    """Mapped-atom proper-rotation RMSD, complete linkage and MDS.

    Caller supplies a previously verified cohort and a stable atom UID for each
    source-order coordinate. File order may differ. Atom mappings and chemical
    identity are never inferred.
    """
    from scipy.cluster.hierarchy import fcluster, linkage
    from scipy.spatial.distance import squareform

    _ids(records)
    if not np.isfinite(threshold) or threshold <= 0:
        raise ValueError("threshold must be positive and finite")
    rows = sorted(records, key=lambda r: str(r["id"]))
    if not rows:
        return _result(
            [], np.zeros((0, 0)), [], "mapped_rmsd_complete", {"threshold": threshold}, []
        )
    first = rows[0]
    expected = (first["species_ref"], first["charge"], first["multiplicity"])
    if not expected[0] or expected[1] is None or expected[2] is None:
        raise ValueError("known species and electronic state required")
    canonical_uids = None
    canonical_symbols = None
    xyz = []
    for row in rows:
        if (row["species_ref"], row["charge"], row["multiplicity"]) != expected:
            raise ValueError("incompatible cohort")
        uids = row.get("atom_uids")
        if (
            not isinstance(uids, (list, tuple))
            or not uids
            or any(not isinstance(uid, str) or not uid.strip() for uid in uids)
            or len(set(uids)) != len(uids)
        ):
            raise ValueError("unique atom mapping required")
        points = np.asarray(row["coordinates"], dtype=float)
        if points.shape != (len(uids), 3) or not np.isfinite(points).all():
            raise ValueError("invalid geometry")
        if len(row["symbols"]) != len(uids):
            raise ValueError("atom mapping must cover every symbol")
        order = sorted(range(len(uids)), key=uids.__getitem__)
        ordered_uids = tuple(uids[i] for i in order)
        ordered_symbols = tuple(row["symbols"][i] for i in order)
        if canonical_uids is None:
            canonical_uids = ordered_uids
            canonical_symbols = ordered_symbols
        elif ordered_uids != canonical_uids or ordered_symbols != canonical_symbols:
            raise ValueError("incompatible atom mapping")
        points = points[order]
        xyz.append(points - points.mean(axis=0))
    distances = np.zeros((len(rows), len(rows)))
    for i in range(len(rows)):
        for j in range(i):
            u, _, vt = np.linalg.svd(xyz[i].T @ xyz[j])
            correction = np.eye(3)
            correction[2, 2] = np.linalg.det(u @ vt)
            rotation = u @ correction @ vt
            distances[i, j] = distances[j, i] = np.sqrt(
                np.mean(np.sum((xyz[i] @ rotation - xyz[j]) ** 2, axis=1))
            )
    labels = (
        fcluster(linkage(squareform(distances), method="complete"), threshold, criterion="distance")
        if len(rows) > 1
        else [1]
    )
    groups = [
        [i for i, value in enumerate(labels) if value == label] for label in sorted(set(labels))
    ]
    return _result(
        [str(r["id"]) for r in rows],
        distances,
        groups,
        "mapped_rmsd_complete",
        {"threshold": threshold, "units": "angstrom", "reflection": False},
        [],
    )


_CLUSTER_COLOR_KEYS = ("blue", "sage", "lavender", "sand", "rose", "cyan", "olive", "slate")


def _butina_groups(distances: np.ndarray, threshold: float) -> list[list[int]]:
    n = len(distances)
    if n == 0:
        return []
    if n == 1:
        return [[0]]
    from rdkit.ML.Cluster import Butina

    return [
        list(group)
        for group in Butina.ClusterData(
            distances, n, threshold, isDistData=True, reordering=True
        )
    ]


def _normalize_coords(coords: list[list[float]]) -> list[list[float]]:
    if not coords:
        return []
    arr = np.asarray(coords, dtype=float)
    if len(arr) == 1:
        return [[0.0, 0.0]]
    arr = arr - arr.mean(axis=0)
    max_norm = float(np.max(np.linalg.norm(arr, axis=1)))
    if max_norm > 1e-9:
        arr = arr / max_norm
    return arr.tolist()


def _adaptive_radius(
    n_children: int, *, r0: float, r_min: float, r_max: float
) -> float:
    return float(np.clip(r0 * np.sqrt(max(1, n_children)), r_min, r_max))


def _resolve_overlap(
    items: list[dict[str, Any]], *, min_gap: float = 12.0, max_iters: int = 12
) -> None:
    """Finite deterministic overlap resolution on sibling display coordinates."""
    n = len(items)
    if n <= 1:
        return
    for _ in range(max_iters):
        moved = False
        for i in range(n):
            for j in range(i + 1, n):
                dx = items[j]["x"] - items[i]["x"]
                dy = items[j]["y"] - items[i]["y"]
                dist = float(np.hypot(dx, dy))
                req = float(items[i]["r"] + items[j]["r"] + min_gap)
                if dist < req:
                    if dist < 1e-6:
                        angle = ((i * 137.5 + j * 43.0) % 360.0) * np.pi / 180.0
                        ux, uy = float(np.cos(angle)), float(np.sin(angle))
                    else:
                        ux, uy = dx / dist, dy / dist
                    push = 0.5 * (req - dist)
                    items[i]["x"] -= ux * push
                    items[i]["y"] -= uy * push
                    items[j]["x"] += ux * push
                    items[j]["y"] += uy * push
                    moved = True
        if not moved:
            break


def _jaccard_distance(a: set[str], b: set[str], *, empty_distance: float = 0.65) -> float:
    if not a and not b:
        return empty_distance
    union = a | b
    if not union:
        return empty_distance
    return 1.0 - (len(a & b) / len(union))


def _enclosing_radius(items: list[dict[str, Any]], *, min_radius: float) -> float:
    if not items:
        return min_radius
    cx = float(np.mean([it["dx"] for it in items]))
    cy = float(np.mean([it["dy"] for it in items]))
    # Re-center local offsets around centroid so parent circle tightly encloses children
    for it in items:
        it["dx"] -= cx
        it["dy"] -= cy
    max_extent = max(float(np.hypot(it["dx"], it["dy"]) + it["r"]) for it in items)
    return max(min_radius, max_extent * 1.12)


def _conformer_rmsd_matrix(confs: list[dict[str, Any]]) -> np.ndarray | None:
    """Compute pairwise Kabsch heavy-atom/mapped-atom RMSD if coordinates exist."""
    n = len(confs)
    if n <= 1:
        return np.zeros((n, n))
    coords_list: list[np.ndarray] = []
    for conf in confs:
        raw = conf.get("coordinates")
        if not isinstance(raw, (list, tuple)) or not raw:
            return None
        arr = np.asarray(raw, dtype=float)
        if arr.ndim != 2 or arr.shape[1] != 3 or not np.isfinite(arr).all():
            return None
        coords_list.append(arr - arr.mean(axis=0))
    shapes = {c.shape for c in coords_list}
    if len(shapes) != 1:
        return None
    distances = np.zeros((n, n))
    for i in range(n):
        for j in range(i):
            u, _, vt = np.linalg.svd(coords_list[i].T @ coords_list[j])
            corr = np.eye(3)
            corr[2, 2] = np.linalg.det(u @ vt)
            rot = u @ corr @ vt
            distances[i, j] = distances[j, i] = float(
                np.sqrt(np.mean(np.sum((coords_list[i] @ rot - coords_list[j]) ** 2, axis=1)))
            )
    return distances


def recursive_chemical_space(
    *,
    project_id: str,
    species: list[dict[str, Any]],
    reactions: list[dict[str, Any]] | None = None,
    conformers: list[dict[str, Any]] | None = None,
    systems: list[dict[str, Any]] | None = None,
    l2_threshold: float = 0.45,
    l3_threshold: float = 0.48,
    l1_threshold: float = 0.5,
) -> dict[str, Any]:
    """Build 4-level Recursive Chemical Space Snapshot (L4 -> L3 -> L2 -> L1 -> Geometry)."""
    from datetime import datetime, timezone
    from rdkit import Chem, DataStructs
    from rdkit.Chem import rdFingerprintGenerator

    reactions = list(reactions or [])
    conformers = list(conformers or [])
    systems = list(systems or [])

    gen = rdFingerprintGenerator.GetMorganGenerator(
        radius=2, fpSize=2048, includeChirality=True
    )

    # 1. Index species and fingerprints
    species_by_id: dict[str, dict[str, Any]] = {}
    fps_by_species: dict[str, Any] = {}
    excluded: list[dict[str, str]] = []
    for row in sorted(species, key=lambda r: str(r.get("id") or "")):
        sid = str(row.get("id") or "").strip()
        if not sid:
            continue
        species_by_id[sid] = row
        smi = str(row.get("smiles") or row.get("canonical_smiles") or "").strip()
        mol = Chem.MolFromSmiles(smi) if smi else None
        if mol is not None and mol.GetNumAtoms() > 0:
            fps_by_species[sid] = gen.GetFingerprint(mol)
        else:
            excluded.append({"entityId": sid, "reason": "missing_or_invalid_smiles"})

    # 2. Group conformers by species_id (L1)
    confs_by_species: dict[str, list[dict[str, Any]]] = {}
    for conf in conformers:
        sid = str(conf.get("species_id") or conf.get("species_ref") or "").strip()
        if sid:
            confs_by_species.setdefault(sid, []).append(conf)

    # 3. Group into reaction systems (L2)
    sys_map: dict[str, dict[str, Any]] = {}
    if systems:
        for sys_row in systems:
            sys_id = str(sys_row.get("id") or "").strip()
            if sys_id:
                sys_map[sys_id] = {
                    "id": sys_id,
                    "label": str(sys_row.get("label") or sys_id),
                    "family": str(sys_row.get("family") or ""),
                    "system_status": str(sys_row.get("status") or ""),
                    "has_dft": bool(sys_row.get("has_dft")),
                    "species_ids": list(sys_row.get("species_ids") or []),
                    "reaction_ids": list(sys_row.get("reaction_ids") or []),
                    "bond_edits": set(str(x) for x in (sys_row.get("bond_edits") or []) if x),
                    "stage_types": set(str(x) for x in (sys_row.get("stage_types") or []) if x),
                    "branch_count": int(sys_row.get("branch_count") or 0),
                }
    else:
        sys_map["sys:default"] = {
            "id": "sys:default",
            "label": "Default Reaction System",
            "family": "",
            "system_status": "",
            "has_dft": False,
            "species_ids": sorted(species_by_id.keys()),
            "reaction_ids": [str(r.get("id") or f"rxn:{idx}") for idx, r in enumerate(reactions)],
            "bond_edits": set(),
            "stage_types": set(),
            "branch_count": 0,
        }

    # Attach orphan species (if any) to a fallback system so nothing is lost
    assigned_species: set[str] = set()
    for s in sys_map.values():
        assigned_species.update(s["species_ids"])
    orphan_species = sorted(set(species_by_id.keys()) - assigned_species)
    if orphan_species:
        sys_map["sys:unassigned"] = {
            "id": "sys:unassigned",
            "label": "Unassigned Species",
            "family": "unassigned",
            "system_status": "PARTIAL",
            "has_dft": False,
            "species_ids": orphan_species,
            "reaction_ids": [],
            "bond_edits": set(),
            "stage_types": set(),
            "branch_count": 0,
        }

    rxn_by_id: dict[str, dict[str, Any]] = {}
    for idx, rxn in enumerate(reactions):
        rid = str(rxn.get("id") or f"rxn:{idx}")
        rxn_by_id[rid] = rxn
        sys_id = str(rxn.get("system_id") or "").strip()
        if sys_id and sys_id in sys_map and rid not in sys_map[sys_id]["reaction_ids"]:
            sys_map[sys_id]["reaction_ids"].append(rid)

    sys_ids = sorted(sys_map.keys())
    n_sys = len(sys_ids)

    # 4. L3 Mechanism distance matrix: D^(3) = 0.50 D_mol + 0.35 D_center + 0.15 D_graph
    d3 = np.zeros((n_sys, n_sys))
    for i in range(n_sys):
        si = sys_map[sys_ids[i]]
        fps_i = [fps_by_species[s] for s in si["species_ids"] if s in fps_by_species]
        for j in range(i):
            sj = sys_map[sys_ids[j]]
            fps_j = [fps_by_species[s] for s in sj["species_ids"] if s in fps_by_species]
            if fps_i and fps_j:
                sims_ij = [
                    max(DataStructs.TanimotoSimilarity(fa, fb) for fb in fps_j)
                    for fa in fps_i
                ]
                sims_ji = [
                    max(DataStructs.TanimotoSimilarity(fb, fa) for fa in fps_i)
                    for fb in fps_j
                ]
                d_mol = 1.0 - 0.5 * (float(np.mean(sims_ij)) + float(np.mean(sims_ji)))
            else:
                d_mol = 1.0
            d_center = _jaccard_distance(si["bond_edits"], sj["bond_edits"], empty_distance=0.65)
            d_graph = _jaccard_distance(si["stage_types"], sj["stage_types"], empty_distance=0.65)
            d3[i, j] = d3[j, i] = 0.50 * d_mol + 0.35 * d_center + 0.15 * d_graph

    l3_groups = _butina_groups(d3, l3_threshold)
    l3_medoids = [
        min(g, key=lambda idx: (float(d3[idx, g].sum()), sys_ids[idx]))
        for g in l3_groups
    ]
    n_l3 = len(l3_groups)
    d4 = np.zeros((n_l3, n_l3))
    for i in range(n_l3):
        for j in range(i):
            d4[i, j] = d4[j, i] = d3[l3_medoids[i], l3_medoids[j]]
    l4_coords = _normalize_coords(_embedding(d4))

    # 5. Bottom-up local layouts (L1 -> L2 -> L3) so children stay strictly inside parents
    l2_local_plans: dict[str, dict[str, Any]] = {}
    for sys_id in sys_ids:
        sys_obj = sys_map[sys_id]
        sp_ids = sorted(set(sys_obj["species_ids"]))
        n_sp = len(sp_ids)
        d2 = np.zeros((n_sp, n_sp))
        for a in range(n_sp):
            fa = fps_by_species.get(sp_ids[a])
            for b in range(a):
                fb = fps_by_species.get(sp_ids[b])
                if fa is not None and fb is not None:
                    d2[a, b] = d2[b, a] = 1.0 - DataStructs.TanimotoSimilarity(fa, fb)
                else:
                    d2[a, b] = d2[b, a] = 0.85
        l2_coords = _normalize_coords(_embedding(d2))
        l1_children: list[dict[str, Any]] = []
        base_r2 = _adaptive_radius(n_sp, r0=95.0, r_min=110.0, r_max=340.0)
        scale_l2 = base_r2 * 0.62
        for s_pos, sid in enumerate(sp_ids):
            confs = confs_by_species.get(sid, [])
            r_l1 = _adaptive_radius(max(1, len(confs)), r0=22.0, r_min=26.0, r_max=58.0)
            sx, sy = l2_coords[s_pos] if s_pos < len(l2_coords) else (0.0, 0.0)
            # Local L0 geometry coordinates inside L1
            l0_items: list[dict[str, Any]] = []
            if confs:
                rmsd_mat = _conformer_rmsd_matrix(confs)
                if rmsd_mat is not None:
                    c_coords = _normalize_coords(_embedding(rmsd_mat))
                else:
                    n_c = len(confs)
                    c_coords = [
                        [float(np.cos(2.0 * np.pi * k / max(1, n_c))), float(np.sin(2.0 * np.pi * k / max(1, n_c)))]
                        if n_c > 1
                        else [0.0, 0.0]
                        for k in range(n_c)
                    ]
                energies = [
                    float(c["energy"]) for c in confs
                    if c.get("energy") is not None and np.isfinite(float(c["energy"]))
                ]
                min_e = min(energies) if energies else None
                for k, conf in enumerate(confs):
                    cx, cy = c_coords[k] if k < len(c_coords) else (0.0, 0.0)
                    l0_items.append({
                        "conf": conf,
                        "dx": cx * (r_l1 * 0.56),
                        "dy": cy * (r_l1 * 0.56),
                        "r": 7.0,
                        "x": cx * (r_l1 * 0.56),
                        "y": cy * (r_l1 * 0.56),
                        "rel_energy": (
                            (float(conf["energy"]) - min_e) * 627.5095
                            if min_e is not None and conf.get("energy") is not None
                            else None
                        ),
                    })
                _resolve_overlap(l0_items, min_gap=4.0, max_iters=8)
                for it in l0_items:
                    it["dx"], it["dy"] = it["x"], it["y"]
                r_l1 = _enclosing_radius(l0_items, min_radius=r_l1)

            l1_children.append({
                "sid": sid,
                "confs": confs,
                "l0_items": l0_items,
                "ax": sx,
                "ay": sy,
                "x": sx * scale_l2,
                "y": sy * scale_l2,
                "dx": sx * scale_l2,
                "dy": sy * scale_l2,
                "r": r_l1,
            })
        _resolve_overlap(l1_children, min_gap=18.0, max_iters=16)
        for it in l1_children:
            it["dx"], it["dy"] = it["x"], it["y"]
        r_l2 = _enclosing_radius(l1_children, min_radius=base_r2)
        l2_local_plans[sys_id] = {
            "sys_obj": sys_obj,
            "r": r_l2,
            "l1_children": l1_children,
        }

    # Build L3 plans enclosing their L2 clusters
    l3_plans: list[dict[str, Any]] = []
    for idx, (group, medoid_idx) in enumerate(zip(l3_groups, l3_medoids)):
        l3_id = f"l3:mech:{idx}"
        sub_d3 = d3[np.ix_(group, group)] if len(group) > 1 else np.zeros((1, 1))
        l3_local_coords = _normalize_coords(_embedding(sub_d3))
        l2_items: list[dict[str, Any]] = []
        base_r3 = _adaptive_radius(len(group), r0=380.0, r_min=240.0, r_max=1100.0)
        scale_l3 = base_r3 * 0.65
        families_in_group: list[str] = []
        for g_pos, sys_idx in enumerate(group):
            sys_id = sys_ids[sys_idx]
            plan2 = l2_local_plans[sys_id]
            if plan2["sys_obj"]["family"]:
                families_in_group.append(plan2["sys_obj"]["family"])
            lx, ly = l3_local_coords[g_pos] if g_pos < len(l3_local_coords) else (0.0, 0.0)
            l2_items.append({
                "sys_id": sys_id,
                "plan2": plan2,
                "ax": lx,
                "ay": ly,
                "x": lx * scale_l3,
                "y": ly * scale_l3,
                "dx": lx * scale_l3,
                "dy": ly * scale_l3,
                "r": plan2["r"],
            })
        _resolve_overlap(l2_items, min_gap=44.0, max_iters=20)
        for it in l2_items:
            it["dx"], it["dy"] = it["x"], it["y"]
        r_l3 = _enclosing_radius(l2_items, min_radius=base_r3)
        medoid_sys = sys_ids[medoid_idx]
        dom_family = max(set(families_in_group), key=families_in_group.count) if families_in_group else ""
        label_suffix = f" ({dom_family})" if dom_family else ""
        l3_plans.append({
            "id": l3_id,
            "label": f"Mechanism Cluster {idx + 1}{label_suffix}",
            "medoid_sys": medoid_sys,
            "l2_items": l2_items,
            "ax": l4_coords[idx][0] if idx < len(l4_coords) else 0.0,
            "ay": l4_coords[idx][1] if idx < len(l4_coords) else 0.0,
            "x": (l4_coords[idx][0] if idx < len(l4_coords) else 0.0) * 1400.0,
            "y": (l4_coords[idx][1] if idx < len(l4_coords) else 0.0) * 1400.0,
            "r": r_l3,
            "colorKey": _CLUSTER_COLOR_KEYS[idx % len(_CLUSTER_COLOR_KEYS)],
        })
    _resolve_overlap(l3_plans, min_gap=140.0, max_iters=24)

    # 6. Top-down world coordinate synthesis & cluster/connection emission
    clusters: list[dict[str, Any]] = []
    connections: list[dict[str, Any]] = []
    views_by_species: dict[str, list[tuple[str, str]]] = {}  # sid -> [(l1_id, l2_id)]

    root_id = f"l4:{project_id}"
    l3_ids: list[str] = []
    for l3_plan in l3_plans:
        l3_id = l3_plan["id"]
        l3_ids.append(l3_id)
        l2_ids: list[str] = []
        l3_conf_total = 0
        l3_dft_count = 0

        for l2_item in l3_plan["l2_items"]:
            sys_id = l2_item["sys_id"]
            plan2 = l2_item["plan2"]
            sys_obj = plan2["sys_obj"]
            l2_id = f"l2:{sys_id}"
            l2_ids.append(l2_id)
            x2 = l3_plan["x"] + l2_item["dx"]
            y2 = l3_plan["y"] + l2_item["dy"]
            r2 = plan2["r"]

            l1_view_by_species: dict[str, str] = {}
            l1_ids: list[str] = []
            sys_conf_total = 0

            for l1_item in plan2["l1_children"]:
                sid = l1_item["sid"]
                l1_id = f"l1:{sys_id}:{sid}"
                l1_ids.append(l1_id)
                l1_view_by_species[sid] = l1_id
                views_by_species.setdefault(sid, []).append((l1_id, l2_id))
                x1 = x2 + l1_item["dx"]
                y1 = y2 + l1_item["dy"]
                r1 = l1_item["r"]

                sp_row = species_by_id.get(sid, {})
                geom_ids: list[str] = []
                for k, l0_item in enumerate(l1_item["l0_items"]):
                    conf = l0_item["conf"]
                    gid = str(conf.get("id") or f"geom:{sid}:{k}")
                    geom_ids.append(gid)
                    gx = x1 + l0_item["dx"]
                    gy = y1 + l0_item["dy"]
                    clusters.append({
                        "id": gid,
                        "level": 0,
                        "parentId": l1_id,
                        "label": str(conf.get("label") or gid),
                        "entityRef": gid,
                        "children": [],
                        "representativeId": None,
                        "position": {"x": gx, "y": gy},
                        "analysisPosition": {"x": l0_item["dx"], "y": l0_item["dy"]},
                        "radius": l0_item["r"],
                        "localScale": 1.0,
                        "bounds": {"xMin": gx - l0_item["r"], "xMax": gx + l0_item["r"], "yMin": gy - l0_item["r"], "yMax": gy + l0_item["r"]},
                        "colorKey": l3_plan["colorKey"],
                        "metrics": {
                            "energy": conf.get("energy"),
                            "relativeEnergy": l0_item["rel_energy"],
                            "source": conf.get("source"),
                            "isLowestEnergy": l0_item["rel_energy"] == 0.0,
                        },
                        "statisticsRef": None,
                        "status": "ready",
                    })
                sys_conf_total += len(geom_ids)
                clusters.append({
                    "id": l1_id,
                    "level": 1,
                    "parentId": l2_id,
                    "label": str(sp_row.get("label") or sp_row.get("name") or sid),
                    "entityRef": sid,
                    "children": geom_ids,
                    "representativeId": geom_ids[0] if geom_ids else None,
                    "position": {"x": x1, "y": y1},
                    "analysisPosition": {"x": l1_item["ax"], "y": l1_item["ay"]},
                    "radius": r1,
                    "localScale": r1,
                    "bounds": {"xMin": x1 - r1, "xMax": x1 + r1, "yMin": y1 - r1, "yMax": y1 + r1},
                    "colorKey": l3_plan["colorKey"],
                    "metrics": {
                        "smiles": sp_row.get("smiles") or sp_row.get("canonical_smiles") or "",
                        "formula": sp_row.get("formula") or "",
                        "role": sp_row.get("role") or "",
                        "family": sys_obj["family"],
                        "systemStatus": sys_obj["system_status"],
                        "conformerCount": len(geom_ids),
                        "coverage": 1.0 if (geom_ids or sp_row.get("has_dft")) else 0.0,
                        "claimStatus": sp_row.get("claim_status") or sys_obj["system_status"],
                    },
                    "statisticsRef": None,
                    "status": "ready" if geom_ids else "partial",
                })

            l3_conf_total += sys_conf_total
            if sys_obj["has_dft"]:
                l3_dft_count += 1

            for rid in sys_obj["reaction_ids"]:
                rxn = rxn_by_id.get(rid)
                if not rxn:
                    continue
                participants = list(rxn.get("participants") or [])
                p_views = [
                    l1_view_by_species[str(p.get("entityId") or p.get("species_id") or "")]
                    for p in participants
                    if str(p.get("entityId") or p.get("species_id") or "") in l1_view_by_species
                ]
                if p_views:
                    connections.append({
                        "id": f"conn:{rid}",
                        "kind": "reaction",
                        "ownerClusterId": l2_id,
                        "participantViewIds": p_views,
                        "reactionRefs": [rid],
                        "label": str(rxn.get("label") or rid),
                        "participants": participants,
                        "status": str(rxn.get("status") or "observed"),
                    })

            clusters.append({
                "id": l2_id,
                "level": 2,
                "parentId": l3_id,
                "label": sys_obj["label"],
                "entityRef": sys_id,
                "children": l1_ids,
                "representativeId": l1_ids[0] if l1_ids else None,
                "position": {"x": x2, "y": y2},
                "analysisPosition": {"x": l2_item["ax"], "y": l2_item["ay"]},
                "radius": r2,
                "localScale": r2,
                "bounds": {"xMin": x2 - r2, "xMax": x2 + r2, "yMin": y2 - r2, "yMax": y2 + r2},
                "colorKey": l3_plan["colorKey"],
                "metrics": {
                    "family": sys_obj["family"],
                    "systemStatus": sys_obj["system_status"],
                    "speciesCount": len(l1_ids),
                    "reactionCount": len(sys_obj["reaction_ids"]),
                    "conformerCount": sys_conf_total,
                    "coverage": 1.0 if sys_obj["has_dft"] else (0.5 if sys_obj["reaction_ids"] else 0.0),
                    "claimStatus": sys_obj["system_status"] or "PARTIAL",
                },
                "statisticsRef": None,
                "status": "ready" if sys_obj["reaction_ids"] else "partial",
            })

        n_l2 = max(1, len(l2_ids))
        clusters.append({
            "id": l3_id,
            "level": 3,
            "parentId": root_id,
            "label": l3_plan["label"],
            "entityRef": l3_plan["medoid_sys"],
            "children": l2_ids,
            "representativeId": f"l2:{l3_plan['medoid_sys']}",
            "position": {"x": l3_plan["x"], "y": l3_plan["y"]},
            "analysisPosition": {"x": l3_plan["ax"], "y": l3_plan["ay"]},
            "radius": l3_plan["r"],
            "localScale": l3_plan["r"],
            "bounds": {
                "xMin": l3_plan["x"] - l3_plan["r"],
                "xMax": l3_plan["x"] + l3_plan["r"],
                "yMin": l3_plan["y"] - l3_plan["r"],
                "yMax": l3_plan["y"] + l3_plan["r"],
            },
            "colorKey": l3_plan["colorKey"],
            "metrics": {
                "systemCount": len(l2_ids),
                "conformerCount": l3_conf_total,
                "coverage": l3_dft_count / n_l2,
                "claimStatus": "READY" if l3_dft_count == n_l2 else "PARTIAL",
            },
            "statisticsRef": None,
            "status": "ready",
        })

    # Shared species connections across distinct L2 reaction clusters
    for sid, view_pairs in sorted(views_by_species.items()):
        if len(view_pairs) > 1:
            connections.append({
                "id": f"shared:{sid}",
                "kind": "shared_species",
                "ownerClusterId": root_id,
                "participantViewIds": [vp[0] for vp in view_pairs],
                "reactionRefs": [],
                "participants": [{"entityId": sid, "role": "other"}],
                "status": "observed",
            })

    if l3_plans:
        x_min = min(p["x"] - p["r"] for p in l3_plans)
        x_max = max(p["x"] + p["r"] for p in l3_plans)
        y_min = min(p["y"] - p["r"] for p in l3_plans)
        y_max = max(p["y"] + p["r"] for p in l3_plans)
        cx = 0.5 * (x_min + x_max)
        cy = 0.5 * (y_min + y_max)
        root_r = max(1200.0, 0.55 * max(x_max - x_min, y_max - y_min))
    else:
        cx, cy, root_r = 0.0, 0.0, 1200.0
        x_min, x_max, y_min, y_max = -1200.0, 1200.0, -1200.0, 1200.0

    clusters.append({
        "id": root_id,
        "level": 4,
        "parentId": None,
        "label": f"Project {project_id}",
        "entityRef": project_id,
        "children": l3_ids,
        "representativeId": l3_ids[0] if l3_ids else None,
        "position": {"x": cx, "y": cy},
        "radius": root_r,
        "localScale": 1.0,
        "bounds": {"xMin": float(x_min - 80), "xMax": float(x_max + 80), "yMin": float(y_min - 80), "yMax": float(y_max + 80)},
        "colorKey": "slate",
        "statisticsRef": None,
        "status": "ready" if not excluded else "partial",
    })

    input_digest = identity_fingerprint({
        "project_id": project_id,
        "species": sorted(species_by_id.keys()),
        "reactions": sorted(rxn_by_id.keys()),
        "systems": sys_ids,
    })
    return {
        "schemaVersion": "acp.chemical-space.v1",
        "projectId": project_id,
        "analysisId": identity_fingerprint({"inputDigest": input_digest, "seed": 42}),
        "inputDigest": input_digest,
        "rootClusterId": root_id,
        "clusters": clusters,
        "connections": connections,
        "layoutConfig": {
            "algorithm": "mds",
            "randomSeed": 42,
            "fingerprintVersion": "morgan_r2_2048_chiral",
            "distanceVersion": "l1_rmsd_l2_tanimoto_l3_mech_v1",
        },
        "excludedEntities": excluded,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "status": "ready" if not excluded else "partial",
    }
