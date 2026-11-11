"""The offline atom-mapping receipt: real files, honest verdicts, no writes."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _script():
    path = ROOT / "scripts" / "acceptance" / "acp3_atom_mapping_receipt.py"
    spec = importlib.util.spec_from_file_location("acp3_atom_mapping_receipt", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _project(tmp_path: Path) -> tuple[Path, Path]:
    collection = "3\nframe a\nC 0 0 0\nN 1 0 0\nC 0 1 0\n3\nframe b\nC 0 0 0\nN 1.1 0 0\nC 0 1 0\n"
    task_dir = tmp_path / "TASK" / "RESULT" / "structures"
    task_dir.mkdir(parents=True)
    path = task_dir / "all_conformers.xyz"
    path.write_bytes(collection.encode("utf-8"))
    index = {
        "schema": "acp3.chemistry.browse-index.v1",
        "project_id": "p",
        "tasks": [
            {
                "task_id": "t1",
                "task_binding": "b",
                "disposition": "local_material",
                "materials": [
                    {
                        "role": "collection_member",
                        "path": "TASK/RESULT/structures/all_conformers.xyz",
                        "frame_index": 0,
                        "line_start": 1,
                        "sha256": __import__("hashlib").sha256(collection.encode()).hexdigest(),
                        "availability": "present",
                    },
                    {
                        "role": "collection_member",
                        "path": "TASK/RESULT/structures/all_conformers.xyz",
                        "frame_index": 1,
                        "line_start": 6,
                        "sha256": __import__("hashlib").sha256(collection.encode()).hexdigest(),
                        "availability": "present",
                    },
                ],
            }
        ],
    }
    index_path = tmp_path / "browse.json"
    index_path.write_text(json.dumps(index), encoding="utf-8")
    return index_path, tmp_path


def test_without_registered_uids_every_frame_is_refused(tmp_path: Path) -> None:
    index_path, project_root = _project(tmp_path)
    receipt = _script().build_receipt(index_path=index_path, project_root=project_root)
    assert receipt["summary"]["frames"] == 2
    assert receipt["summary"]["resolved"] == 0
    assert receipt["summary"]["refused"] == 2
    assert receipt["summary"]["all_digests_match"] is True
    assert receipt["summary"]["all_collections_keep_element_order"] is True
    reasons = {
        frame["resolution"]["reason"]
        for collection in receipt["collections"]
        for frame in collection["frames"]
    }
    assert reasons == {"unverified_species_mapping"}


def test_synthetic_uids_prove_the_resolved_path_on_the_same_frames(tmp_path: Path) -> None:
    index_path, project_root = _project(tmp_path)
    receipt = _script().build_receipt(
        index_path=index_path, project_root=project_root, synthetic_uids=True
    )
    assert receipt["synthetic_uids"] is True
    assert receipt["summary"]["resolved"] == 2
    frames = [frame for collection in receipt["collections"] for frame in collection["frames"]]
    assert {frame["resolution"]["rule"] for frame in frames} == {"registered_order"}
    assert all(frame["atom_count"] == 3 for frame in frames)


def test_a_changed_file_is_reported_as_a_digest_mismatch(tmp_path: Path) -> None:
    index_path, project_root = _project(tmp_path)
    target = project_root / "TASK/RESULT/structures/all_conformers.xyz"
    target.write_bytes(target.read_text(encoding="utf-8").replace("N 1.1 0 0", "N 1.2 0 0").encode("utf-8"))
    receipt = _script().build_receipt(index_path=index_path, project_root=project_root)
    assert receipt["summary"]["all_digests_match"] is False
