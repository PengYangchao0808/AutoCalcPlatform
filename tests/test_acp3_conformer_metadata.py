"""Contract-A conformer metadata projection (ACP-NEXT 2026-12-03 §1).

These are pure projection tests: no DB, no filesystem, no Controller.  They pin

* the species ``metadata`` block (``conformer_status`` / ``key_conformers`` /
  ``dft`` / ``initial_guess_geometries``) added on top of the existing graph,
* the deterministic ``(source_task_id, rank, conformer_id)`` order and the
  three-row cap,
* the explicit empty state and the "never fabricate" rules (initial guesses are
  not conformers, unranked rows never claim a lowest energy),
* that node counts / pagination / snapshot node identity are unchanged.
"""

from __future__ import annotations

from typing import Any

from acp.api.chemistry_graph_projection import build_chemistry_graph
from acp.results.structure_viewer import (
    CONFORMER_KEY_LIMIT,
    DFT_NOT_CONNECTED,
    build_species_conformer_metadata,
    conformer_rows_from_payload,
    normalize_conformer_metadata,
    normalize_dft,
    normalize_initial_guess_geometries,
    normalize_key_conformers,
)

PROJECT = "proj_1"

_KCAL_TO_KJ = 4.184


def _entry(
    entry_id: str,
    *,
    rank: int | None,
    label: str | None = None,
    status: str = "completed",
    relative_energy_kcal: float | None = 0.0,
    boltzmann_weight: float | None = 0.5,
    geometry_ref: str | None = None,
    group_id: str = "final_conformers",
) -> dict[str, Any]:
    badges = [f"rank-{rank}"] if rank is not None else []
    return {
        "id": entry_id,
        "group_id": group_id,
        "label": label or f"构象 {entry_id}",
        "role": "minimum",
        "status": status,
        "geometry": {"endpoint": f"/api/v1/jobs/j1/structure-viewer/entries/{entry_id}/geometry"},
        "energy": {"value": -100.0, "unit": "hartree", "kind": "electronic"},
        "relative_energy_kcal": relative_energy_kcal,
        "boltzmann_weight": boltzmann_weight,
        "weight_source": None,
        "source": {
            "kind": "formal_result",
            "geometry_ref": geometry_ref or f"RESULT/confsearch/conformers/{entry_id}.xyz",
        },
        "badges": badges,
        "vibrations": {"available": False},
    }


def _payload(
    task_id: str,
    entries: list[dict[str, Any]],
    *,
    workflow: str = "Confsearch",
    status: str = "completed",
) -> dict[str, Any]:
    return {
        "schema_version": "structure_viewer_v1",
        "job_id": task_id,
        "workflow": workflow,
        "job_status": status,
        "revision": "abcd1234efgh5678",
        "default_entry_id": entries[0]["id"] if entries else None,
        "groups": [{"id": "final_conformers", "label": "最终构象", "kind": "ensemble"}],
        "entries": entries,
        "warnings": [],
        "ensemble_thermo": None,
    }


def _source(
    checksum: str,
    *,
    job_id: str = "job_1",
    identity_key: str = "mol_a",
) -> dict[str, Any]:
    return {
        "source_uid": f"ss_{checksum[-2:]}",
        "job_id": job_id,
        "content_checksum": checksum,
        "molecule_identity_key": identity_key,
        "role": "MINIMUM",
        "formula": "C2H4",
    }


def _graph(
    sources: list[dict[str, Any]],
    *,
    conformer_payloads: dict[str, dict[str, Any]] | None = None,
    limit: int = 200,
) -> dict[str, Any]:
    return build_chemistry_graph(
        PROJECT,
        tasks=[],
        sources=sources,
        edges_raw=[],
        claims=None,
        limit=limit,
        conformer_payloads=conformer_payloads,
    )


def _species_metadata(graph: dict[str, Any]) -> dict[str, Any]:
    nodes = [node for node in graph["nodes"] if node["layer"] == "species"]
    assert len(nodes) == 1
    return nodes[0]["metadata"]


# ── empty state ─────────────────────────────────────────────────────────────


def test_native_species_without_catalog_is_not_registered() -> None:
    metadata = _species_metadata(_graph([_source("sha256:aa")]))
    assert metadata["conformer_status"] == "not_registered"
    assert metadata["key_conformers"] == []
    assert metadata["dft"] == DFT_NOT_CONNECTED
    assert metadata["initial_guess_geometries"] == []


def test_empty_metadata_never_invents_a_conformer() -> None:
    metadata = normalize_conformer_metadata({})
    assert metadata["conformer_status"] == "not_registered"
    assert metadata["key_conformers"] == []
    assert metadata["dft"]["status"] == "not_connected"


def test_dropped_and_unidentified_tasks_leave_the_empty_state() -> None:
    """A catalog for a task the species does not own must not leak metadata."""
    payloads = {"job_other": _payload("job_other", [_entry("conf_0001", rank=1)])}
    metadata = _species_metadata(_graph([_source("sha256:aa")], conformer_payloads=payloads))
    assert metadata["conformer_status"] == "not_registered"
    assert metadata["key_conformers"] == []


# ── populated state + determinism ───────────────────────────────────────────


def test_confsearch_catalog_projects_contract_a_fields() -> None:
    payload = _payload(
        "job_1",
        [
            _entry("conf_0001", rank=1, relative_energy_kcal=0.0, boltzmann_weight=0.62),
            _entry("conf_0002", rank=2, relative_energy_kcal=2.5, boltzmann_weight=0.30),
        ],
    )
    metadata = _species_metadata(
        _graph([_source("sha256:aa")], conformer_payloads={"job_1": payload})
    )
    assert metadata["conformer_status"] == "available"
    rows = metadata["key_conformers"]
    assert len(rows) == 2
    first = rows[0]
    assert first["conformer_id"] == "conf_0001"
    assert first["label"] == "构象 conf_0001"
    assert first["rank"] == 1
    assert first["relative_energy_kj"] == 0.0
    assert first["boltzmann_weight"] == 0.62
    assert first["geometry_ref"] == "RESULT/confsearch/conformers/conf_0001.xyz"
    assert first["source_task_id"] == "job_1"
    assert first["source_label"] == "Confsearch"
    assert first["status"] == "available"
    assert first["selection_reason"] == "Confsearch rank 1"
    assert rows[1]["relative_energy_kj"] == 2.5 * _KCAL_TO_KJ


def test_key_conformers_cap_is_three() -> None:
    payload = _payload(
        "job_1", [_entry(f"conf_{index:04d}", rank=index) for index in range(1, 6)]
    )
    rows = build_species_conformer_metadata({"job_1": payload})["key_conformers"]
    assert len(rows) == CONFORMER_KEY_LIMIT == 3
    assert [row["rank"] for row in rows] == [1, 2, 3]


def test_order_is_deterministic_by_task_then_rank_then_conformer_id() -> None:
    payloads = {
        "job_b": _payload("job_b", [_entry("conf_0001", rank=1)]),
        "job_a": _payload("job_a", [_entry("conf_0002", rank=2), _entry("conf_0001", rank=1)]),
    }
    rows = build_species_conformer_metadata(payloads)["key_conformers"]
    assert [(row["source_task_id"], row["rank"], row["conformer_id"]) for row in rows] == [
        ("job_a", 1, "conf_0001"),
        ("job_a", 2, "conf_0002"),
        ("job_b", 1, "conf_0001"),
    ]
    # Same input in a different insertion order is the same output.
    reversed_rows = build_species_conformer_metadata(
        dict(reversed(list(payloads.items())))
    )["key_conformers"]
    assert reversed_rows == rows


def test_unranked_conformer_never_claims_lowest_energy() -> None:
    rows = normalize_key_conformers(
        [{"conformer_id": "conf_0001", "geometry_ref": "a.xyz", "source_label": "Confsearch"}]
    )
    assert rows[0]["rank"] is None
    assert rows[0]["selection_reason"] == "Confsearch source order"
    assert "lowest" not in rows[0]["selection_reason"].lower()


def test_initial_guess_geometry_is_not_a_conformer() -> None:
    """An initial-guess entry is not in the conformer group and must not surface."""
    initial_guess = _entry(
        "ig_0001", rank=None, geometry_ref="geometries/ig_001.xyz", group_id="inputs"
    )
    payload = _payload("job_1", [initial_guess])
    metadata = build_species_conformer_metadata({"job_1": payload})
    assert metadata["conformer_status"] == "not_registered"
    assert metadata["key_conformers"] == []


def test_initial_guess_pointer_kept_in_its_own_field() -> None:
    metadata = normalize_conformer_metadata(
        {
            "initial_guess_geometries": [
                {
                    "geometry_ref": "geometries/ig_001.xyz",
                    "label": "初猜几何",
                    "source": "RPH-P initial_guess",
                    "status": "available",
                },
                {"geometry_ref": "", "label": "no pointer"},
            ]
        }
    )
    assert metadata["key_conformers"] == []
    assert metadata["conformer_status"] == "not_registered"
    assert metadata["initial_guess_geometries"] == [
        {
            "geometry_ref": "geometries/ig_001.xyz",
            "label": "初猜几何",
            "source": "RPH-P initial_guess",
            "status": "available",
        }
    ]


# ── closed enums / boundary values ─────────────────────────────────────────


def test_dft_status_is_closed_and_degrades_to_not_connected() -> None:
    for status in (
        "not_connected",
        "not_planned",
        "not_computed",
        "failed",
        "partial",
        "synthetic",
        "available",
    ):
        assert normalize_dft({"status": status})["status"] == status
    assert normalize_dft({"status": "definitely_connected"}) == DFT_NOT_CONNECTED
    assert normalize_dft(None) == DFT_NOT_CONNECTED
    assert normalize_dft("available") == DFT_NOT_CONNECTED


def test_conformer_status_cannot_contradict_evidence() -> None:
    assert normalize_conformer_metadata({"conformer_status": "available"})[
        "conformer_status"
    ] == "not_registered"
    with_rows = normalize_conformer_metadata(
        {
            "conformer_status": "not_registered",
            "key_conformers": [
                {"conformer_id": "conf_0001", "geometry_ref": "a.xyz", "source_task_id": "j"}
            ],
        }
    )
    assert with_rows["conformer_status"] == "available"
    assert normalize_conformer_metadata({"conformer_status": "not_connected"})[
        "conformer_status"
    ] == "not_connected"


def test_malformed_conformer_rows_are_skipped_not_fabricated() -> None:
    rows = normalize_key_conformers(
        [
            "not a mapping",
            {"label": "no pointer at all"},
            {"conformer_id": "conf_0002", "geometry_ref": "b.xyz", "rank": "2"},
        ]
    )
    assert [row["conformer_id"] for row in rows] == ["conf_0002"]
    assert rows[0]["rank"] == 2


def test_entry_status_maps_to_the_closed_conformer_enum() -> None:
    for entry_status, expected in (
        ("completed", "available"),
        ("failed", "unreadable"),
        ("queued", "pending"),
        ("running", "pending"),
    ):
        rows = normalize_key_conformers(
            [
                {
                    "conformer_id": f"conf_{entry_status}",
                    "geometry_ref": f"{entry_status}.xyz",
                    "status": entry_status,
                }
            ]
        )
        assert rows[0]["status"] == expected, entry_status


def test_payload_entry_rank_comes_from_badges() -> None:
    payload = _payload("job_1", [_entry("conf_0009", rank=4)])
    rows = conformer_rows_from_payload(payload, task_id="job_1")
    assert rows[0]["rank"] == 4
    assert rows[0]["source_task_id"] == "job_1"


# ── graph invariants ────────────────────────────────────────────────────────


def test_contract_a_metadata_does_not_change_graph_identity_or_paging() -> None:
    sources = [
        _source("sha256:aa", job_id="job_1", identity_key="mol_a"),
        _source("sha256:bb", job_id="job_2", identity_key="mol_b"),
    ]
    payloads = {"job_1": _payload("job_1", [_entry("conf_0001", rank=1)])}
    plain = _graph(sources)
    enriched = _graph(sources, conformer_payloads=payloads)

    assert [node["node_id"] for node in plain["nodes"]] == [
        node["node_id"] for node in enriched["nodes"]
    ]
    assert [node["layer"] for node in plain["nodes"]] == [
        node["layer"] for node in enriched["nodes"]
    ]
    assert plain["counts"] == enriched["counts"]
    assert plain["truncated"] == enriched["truncated"]
    assert plain["next_cursor"] == enriched["next_cursor"]

    plain_meta = {
        node["node_id"]: node["metadata"]
        for node in plain["nodes"]
        if node["layer"] == "species"
    }
    enriched_meta = {
        node["node_id"]: node["metadata"]
        for node in enriched["nodes"]
        if node["layer"] == "species"
    }
    # The empty state is emitted in both; only the conformer evidence differs and
    # every pre-existing metadata key keeps its value.
    contract_a_keys = {
        "conformer_status",
        "key_conformers",
        "dft",
        "initial_guess_geometries",
    }
    for node_id, metadata in enriched_meta.items():
        for key, value in plain_meta[node_id].items():
            if key in contract_a_keys:
                continue
            assert metadata[key] == value
        assert set(metadata) - contract_a_keys == set(plain_meta[node_id]) - contract_a_keys
        assert plain_meta[node_id]["conformer_status"] == "not_registered"
    assert enriched_meta["mol_a"]["conformer_status"] == "available"
    assert enriched_meta["mol_b"]["conformer_status"] == "not_registered"


def test_metadata_enrichment_respects_the_page_cursor() -> None:
    sources = [
        _source(f"sha256:{index:02d}", job_id=f"job_{index}", identity_key=f"mol_{index}")
        for index in range(4)
    ]
    payloads = {
        f"job_{index}": _payload(f"job_{index}", [_entry(f"conf_{index}", rank=1)])
        for index in range(4)
    }
    first = _graph(sources, conformer_payloads=payloads, limit=2)
    assert first["truncated"] is True
    assert first["next_cursor"] == "2"
    second = build_chemistry_graph(
        PROJECT,
        tasks=[],
        sources=sources,
        edges_raw=[],
        claims=None,
        limit=2,
        offset=2,
        conformer_payloads=payloads,
    )
    assert {node["node_id"] for node in first["nodes"]}.isdisjoint(
        {node["node_id"] for node in second["nodes"]}
    )
    for node in [*first["nodes"], *second["nodes"]]:
        assert node["metadata"]["conformer_status"] == "available"


def test_species_with_two_tasks_merges_their_conformers_deterministically() -> None:
    sources = [
        _source("sha256:aa", job_id="job_2", identity_key="mol_a"),
        _source("sha256:bb", job_id="job_1", identity_key="mol_a"),
    ]
    payloads = {
        "job_1": _payload("job_1", [_entry("conf_0001", rank=1)]),
        "job_2": _payload("job_2", [_entry("conf_0002", rank=1)]),
    }
    metadata = _species_metadata(_graph(sources, conformer_payloads=payloads))
    rows = metadata["key_conformers"]
    assert [(row["source_task_id"], row["conformer_id"]) for row in rows] == [
        ("job_1", "conf_0001"),
        ("job_2", "conf_0002"),
    ]


def test_initial_guess_rows_sort_deterministically() -> None:
    rows = normalize_initial_guess_geometries(
        [
            {"geometry_ref": "b.xyz", "status": "available"},
            {"geometry_ref": "a.xyz", "status": "pending"},
        ]
    )
    assert [row["geometry_ref"] for row in rows] == ["a.xyz", "b.xyz"]
