"""Offline receipt: can the real BCB frames get a trusted atom mapping?

Reads the prepared browse index and the real collection files (read-only) and,
for every indexed collection member, reports the frame's atom count, element
sequence digest and the :func:`resolve_atom_mapping` verdict.

Nothing is written to the project. With no registered species atom UIDs the
verdict is ``unverified_species_mapping`` — that is the honest answer, not a
failure of the script. ``--synthetic-uids`` additionally exercises the resolved
path on the real geometry, with explicitly synthetic UIDs, to prove the resolver
works on real frames once a registration exists.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

from acp.results.structure_policy import collection_frame_xyz
from cccp.chemistry.semantic.atom_mapping import resolve_atom_mapping
from cccp.io.xyz_validation import parse_single_frame_xyz

ROOT = Path(__file__).resolve().parents[2]


def _sha256(payload: bytes) -> str:
    return "sha256:" + hashlib.sha256(payload).hexdigest()


def _collections(index: dict[str, Any]) -> list[dict[str, Any]]:
    rows = []
    for task in index.get("tasks", []):
        members = [m for m in task.get("materials", []) if m.get("role") == "collection_member"]
        if members:
            rows.append({"task_id": task["task_id"], "members": members})
    return rows


def build_receipt(
    *,
    index_path: Path,
    project_root: Path,
    synthetic_uids: bool = False,
) -> dict[str, Any]:
    index = json.loads(index_path.read_text(encoding="utf-8-sig"))
    collections = []
    for collection in _collections(index):
        frames = []
        sequences = []
        for member in collection["members"]:
            path = project_root / member["path"]
            payload = path.read_bytes()
            digest = _sha256(payload)
            text = payload.decode("utf-8", errors="strict")
            xyz = collection_frame_xyz(text, member["frame_index"], member["line_start"])
            _coordinates, symbols = parse_single_frame_xyz(xyz)
            symbol_tuple = tuple(symbols)
            sequences.append(symbol_tuple)
            frames.append(
                {
                    "path": member["path"],
                    "frame_index": member["frame_index"],
                    "line_start": member["line_start"],
                    "atom_count": len(symbol_tuple),
                    "element_sequence_sha256": _sha256(
                        "\n".join(symbol_tuple).encode("ascii")
                    ),
                    "collection_sha256": digest,
                    "declared_sha256": "sha256:" + member["sha256"],
                    "digest_matches": digest == "sha256:" + member["sha256"],
                    "symbols": list(symbol_tuple),
                }
            )
        same_order = len(set(sequences)) <= 1
        species_atoms: tuple[tuple[str, str], ...] = ()
        if synthetic_uids and sequences:
            species_atoms = tuple(
                (f"synthetic-{index + 1}", symbol)
                for index, symbol in enumerate(sequences[0])
            )
        for frame, symbols in zip(frames, sequences, strict=True):
            resolution = resolve_atom_mapping(
                frame_symbols=symbols, species_atoms=species_atoms
            )
            frame["resolution"] = resolution.to_dict()
        collections.append(
            {
                "task_id": collection["task_id"],
                "frames": frames,
                "same_element_order": same_order,
                "provisional_mapping_rule": "registered_order" if same_order else None,
            }
        )
    resolved = sum(
        1
        for collection in collections
        for frame in collection["frames"]
        if frame["resolution"]["resolved"]
    )
    total = sum(len(collection["frames"]) for collection in collections)
    return {
        "schema": "acp3.chemistry.atom-mapping-receipt.v1",
        "browse_index": index_path.name,
        "project_root": project_root.name,
        "synthetic_uids": bool(synthetic_uids),
        "collections": collections,
        "summary": {
            "collections": len(collections),
            "frames": total,
            "resolved": resolved,
            "refused": total - resolved,
            "all_digests_match": all(
                frame["digest_matches"]
                for collection in collections
                for frame in collection["frames"]
            ),
            "all_collections_keep_element_order": all(
                collection["same_element_order"] for collection in collections
            ),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browse", type=Path, required=True)
    parser.add_argument("--project-root", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    parser.add_argument(
        "--synthetic-uids",
        action="store_true",
        help="exercise the resolved path with explicitly synthetic UIDs",
    )
    args = parser.parse_args(argv)
    receipt = build_receipt(
        index_path=args.browse,
        project_root=args.project_root,
        synthetic_uids=args.synthetic_uids,
    )
    text = json.dumps(receipt, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    if args.out is not None:
        args.out.write_text(text, encoding="utf-8", newline="\n")
    print(text, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
