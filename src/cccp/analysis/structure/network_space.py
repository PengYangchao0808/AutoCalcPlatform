"""Bounded, pure chemical-space analysis; groups never assert identity."""

from __future__ import annotations

from typing import Any

import numpy as np

from cccp.analysis.identity import identity_fingerprint

__all__ = ["molecular_space", "geometry_space"]

MAX_OBJECTS = 500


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
