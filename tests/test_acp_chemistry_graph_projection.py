"""Unit tests for the ACP3 layered chemistry graph projection.

The projection is pure: these tests build synthetic store rows and never touch a
DB, a Controller or a filesystem.  They pin the one link the frontend depends on
to nest structures under their species: a structure node must carry the
indexer's persisted ``molecule_identity_key`` verbatim.
"""

from __future__ import annotations

from acp.api.chemistry_graph_projection import GRAPH_SCHEMA, build_chemistry_graph

PROJECT = "proj_1"


def _source(
    checksum: str | None,
    *,
    job_id: str = "job_1",
    identity_key: str | None = None,
    role: str = "MINIMUM",
    formula: str = "C2H4",
    uid: str = "ss_1",
) -> dict[str, object]:
    """Build one ``structure_source_index`` shaped row."""
    return {
        "source_uid": uid,
        "job_id": job_id,
        "content_checksum": checksum,
        "molecule_identity_key": identity_key,
        "role": role,
        "formula": formula,
    }


def _graph(sources: list[dict[str, object]], **kwargs: object) -> dict[str, object]:
    return build_chemistry_graph(
        PROJECT,
        tasks=[],
        sources=sources,
        edges_raw=[],
        claims=None,
        limit=int(kwargs.pop("limit", 200)),
        **kwargs,  # type: ignore[arg-type]
    )


def _by_layer(graph: dict[str, object], layer: str) -> list[dict[str, object]]:
    nodes = graph["nodes"]
    assert isinstance(nodes, list)
    return [node for node in nodes if node["layer"] == layer]


def test_projection_reports_the_frozen_schema() -> None:
    graph = _graph([_source("sha256:aa", identity_key="mol_a")])
    assert graph["schema"] == GRAPH_SCHEMA
    assert graph["project_id"] == PROJECT
    assert set(graph["counts"]) == {
        "species",
        "structures",
        "transition_states",
        "task_attempts",
        "edges",
    }


def test_structure_node_carries_the_persisted_molecule_identity_key() -> None:
    """A structure node must expose the stable B1 grouping key, not re-derive it."""
    graph = _graph(
        [
            _source("sha256:aa", identity_key="mol_a", uid="ss_1"),
            _source("sha256:bb", identity_key="mol_a", uid="ss_2"),
            _source("sha256:cc", identity_key=None, uid="ss_3", formula="H2O"),
        ]
    )
    structures = {node["structure_checksum"]: node for node in _by_layer(graph, "structure")}
    assert structures["sha256:aa"]["molecule_identity_key"] == "mol_a"
    assert structures["sha256:bb"]["molecule_identity_key"] == "mol_a"
    # Unidentified stays unidentified: never guessed from a name, formula or path.
    assert structures["sha256:cc"]["molecule_identity_key"] is None
    assert structures["sha256:cc"]["identity_kind"] == "structure_content_v1"


def test_species_and_structure_layers_share_one_identity_key() -> None:
    """The nesting the panel performs is key equality only."""
    graph = _graph([_source("sha256:aa", identity_key="mol_a", uid="ss_1")])
    species = _by_layer(graph, "species")
    structures = _by_layer(graph, "structure")
    assert len(species) == 1 and len(structures) == 1
    assert species[0]["molecule_identity_key"] == species[0]["node_id"]
    assert species[0]["node_id"] == structures[0]["molecule_identity_key"]


def test_species_carries_registered_metadata_without_reidentifying() -> None:
    graph = _graph(
        [_source("sha256:aa", identity_key="mol_a")],
        identities=[{
            "identity_key": "mol_a", "scheme": "mol_identity_v1",
            "canonical_smiles": "CCO", "charge": 0, "multiplicity": 1,
        }],
    )
    node = _by_layer(graph, "species")[0]
    assert node["node_id"] == "mol_a"
    assert node["metadata"]["canonical_smiles"] == "CCO"
    assert node["metadata"]["identity_scheme"] == "mol_identity_v1"
    assert node["metadata"]["task_ids"] == ["job_1"]
    assert node["claim_status"] is None


def test_conflicting_identity_keys_for_one_checksum_are_all_reported() -> None:
    """Never silently pick one key for a checksum seen under two identities."""
    graph = _graph(
        [
            _source("sha256:aa", identity_key="mol_b", uid="ss_1"),
            _source("sha256:aa", identity_key="mol_a", uid="ss_2"),
        ]
    )
    structures = _by_layer(graph, "structure")
    assert len(structures) == 1
    node = structures[0]
    # Deterministic primary: the sorted first key (no "first row wins" surprise).
    assert node["molecule_identity_key"] == "mol_a"
    assert node["metadata"]["molecule_identity_keys"] == ["mol_a", "mol_b"]


def test_transition_state_role_selects_its_own_layer() -> None:
    graph = _graph(
        [
            _source("sha256:aa", identity_key="mol_a", uid="ss_1"),
            _source("sha256:ts", identity_key=None, role="TS", uid="ss_2"),
        ]
    )
    ts_nodes = _by_layer(graph, "transition_state")
    assert [node["structure_checksum"] for node in ts_nodes] == ["sha256:ts"]
    assert ts_nodes[0]["metadata"]["supports_transition_state"] is True
    assert _by_layer(graph, "structure")[0]["metadata"]["supports_transition_state"] is False


def test_source_without_checksum_is_skipped_rather_than_identified() -> None:
    graph = _graph(
        [
            _source(None, identity_key=None, uid="ss_1"),
            _source("sha256:aa", identity_key="mol_a", uid="ss_2"),
        ]
    )
    checksums = [node["structure_checksum"] for node in _by_layer(graph, "structure")]
    assert checksums == ["sha256:aa"]


def test_node_budget_truncates_with_a_cursor() -> None:
    sources = [
        _source(f"sha256:{index:02d}", identity_key=f"mol_{index:02d}", uid=f"ss_{index}")
        for index in range(5)
    ]
    graph = _graph(sources, limit=2)
    assert graph["truncated"] is True
    assert graph["next_cursor"]
    assert len(_by_layer(graph, "structure")) + len(_by_layer(graph, "species")) <= 2
