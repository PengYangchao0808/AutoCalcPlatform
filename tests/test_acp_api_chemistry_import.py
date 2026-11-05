"""ACP3 server-side chemistry import API tests (C1 loop closure).

Covers ``POST /api/v2/chemistry/import``: the server-side "import → Chemical IR"
step whose three facts (``source.digest``, ``source.relative_path``, ``bonds``)
a client cannot honestly claim.

What is pinned here:

* the IR really round-trips through ``cccp.chemistry.ir.codec`` and its
  ``atom_uid`` values are ``a1..aN`` with the source order preserved;
* the digest is the bare sha256 of the exact parsed bytes (emitted on the wire
  with the documented ``sha256:`` prefix while the IR keeps the bare hex);
* a molfile's bonds come from the Foundation provider's perceived graph, and an
  XYZ document (which carries no graph) never gets an invented bond — the
  response distinguishes "no bonds because nothing was perceived"
  (``foundation.available=false`` + a perception warning) from "a species with no
  bonds" (``foundation.available=true``, no perception warning);
* charge/multiplicity are the caller's, else the source's, else the closed
  ``{"unknown_reason": ...}`` object — never ``0``/``1`` defaults;
* the returned diagnostics are exactly ``validate_molecular``'s report for the
  same IR (no second check implementation);
* identical bodies answer identical bytes;
* rejections are typed (``422 input_invalid`` / typed ``409``) and project scope
  keeps the existing chemistry routes' 404 parity;
* ANTI-PREVIEW-01: ``manager.store.counts()`` is unchanged and no task is created.

All cases are in-process over ``create_app`` (``TestClient``).  They are skipped
on a host without ``fcntl`` because importing ``acp.api.server`` pulls
``acp_services.runtime.attempt_freeze``; a skip is recorded as SKIP /
NOT_VERIFIED, never as a pass.
"""

from __future__ import annotations

import hashlib
import importlib.util
import sys
from collections.abc import Generator
from typing import Any

import pytest

_IMPORT = "/api/v2/chemistry/import"

#: Execution-fact words that must never appear in an import response.
_EXECUTION_WORDS: tuple[str, ...] = (
    "job_id",
    "attempt",
    "queue",
    "account",
    "price",
    "cost",
    "host",
    "argv",
    "executable",
)

_ETHANOL_SMILES = "CCO"

_ETHANOL_MOLFILE = """ethanol
  ACP3

  3  2  0  0  0  0            999 V2000
   -0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    1.2990    0.7500    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.5981    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0  0  0  0
  2  3  1  0  0  0  0
M  END
"""

_WATER_XYZ = """3
water charge=0 multiplicity=1
O 0.0000 0.0000 0.0000
H 0.9584 0.0000 0.0000
H -0.2400 0.9310 0.0000
"""


# ── app / client plumbing ────────────────────────────────────────────────


def _load_create_app() -> Any:
    try:
        from acp.api.server import create_app
    except ImportError as exc:  # pragma: no cover - platform limitation
        if sys.platform == "win32" and "fcntl" in str(exc):
            pytest.skip(f"acp.api.server needs fcntl (POSIX only): {exc}")
        raise
    return create_app


@pytest.fixture()
def client(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> Generator[Any, None, None]:
    import unittest.mock as mock

    from fastapi.testclient import TestClient

    create_app = _load_create_app()
    monkeypatch.setenv("ACP_RUN_ROOT", str(tmp_path))
    monkeypatch.setenv("ACP_DEPLOYMENT_TIER", "local-single")
    monkeypatch.setenv("ACP_PUBLIC_ORIGIN", "")
    monkeypatch.setenv("ACP_MAX_RUNNING", "1")
    with mock.patch("acp.scheduler.capabilities.local_satisfies", return_value=True):
        with TestClient(create_app(run_root=tmp_path, max_running=1)) as test_client:
            yield test_client


def _default_project_id(client: Any) -> str:
    response = client.get("/api/v2/projects")
    assert response.status_code == 200, response.text
    for project in response.json():
        if project["name"] == "Uncategorized":
            return str(project["project_id"])
    raise AssertionError("default project missing")


def _store_counts(client: Any) -> Any:
    return client.app.state.job_manager.store.counts()


def _post(client: Any, url: str, body: dict[str, Any]) -> Any:
    """POST with the frozen zero-side-effect guard (``store.counts()``)."""
    before = _store_counts(client)
    response = client.post(url, json=body)
    after = _store_counts(client)
    assert after == before, f"POST {url} changed store counts: {before} -> {after}"
    return response


def _rdkit_available() -> bool:
    return importlib.util.find_spec("rdkit") is not None


def _inject_foundation(client: Any) -> None:
    """Install the real default provider (skips honestly without the toolkit)."""
    if not _rdkit_available():
        pytest.skip("rdkit is not importable on this host: NOT_VERIFIED")
    from cccp.chemistry.foundation.rdkit_provider import RDKitFoundation

    client.app.state.chemistry_foundation = RDKitFoundation()


class _RefusingFoundation:
    """A provider that refuses every parse (a typed, closed-set refusal)."""

    def __init__(self, reason: str = "backend_not_importable") -> None:
        self.reason = reason
        self.calls = 0

    def parse_structure(self, source: str, *, format_hint: str | None = None) -> Any:
        from cccp.chemistry.foundation.errors import FoundationUnavailable

        self.calls += 1
        raise FoundationUnavailable(self.reason, "no perception backend is available")

    def normalize_structure(self, structure: Any) -> Any:  # pragma: no cover - never reached
        raise AssertionError("normalize_structure must not be reached")

    def validate_structure(self, structure: Any) -> Any:  # pragma: no cover - never reached
        raise AssertionError("validate_structure must not be reached")


requires_rdkit = pytest.mark.skipif(
    not _rdkit_available(),
    reason="the default perception backend is not importable: NOT_VERIFIED",
)


def _import_body(project_id: str, **source: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"project_id": project_id, "source": dict(source)}
    return body


def _walk_keys(payload: Any) -> list[str]:
    keys: list[str] = []
    if isinstance(payload, dict):
        for key, value in payload.items():
            keys.append(str(key))
            keys.extend(_walk_keys(value))
    elif isinstance(payload, list):
        for item in payload:
            keys.extend(_walk_keys(item))
    return keys


# ── 1. SMILES import: wire shape, IR round-trip, atom uids, digest ────────


@requires_rdkit
def test_smiles_import_wire_shape(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    response = _post(client, _IMPORT, body)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.import.v1"
    assert body["preview_only"] is True
    assert body["project_id"] == project_id
    assert body["ir"]["kind"] == "molecular"
    assert body["revision"] == 1
    assert body["ir_digest"].startswith("v2:")
    assert set(body["source"]) == {"digest", "relative_path", "kind"}
    assert body["source"]["kind"] == "smiles"
    assert isinstance(body["warnings"], list)
    assert isinstance(body["diagnostics"], list)
    assert set(body["foundation"]) == {"available", "reason"}


@requires_rdkit
def test_smiles_ir_decodes_and_reencodes_identically(client: Any) -> None:
    from cccp.chemistry.ir.codec import molecular_ir_from_dict, molecular_ir_to_dict

    project_id = _default_project_id(client)
    body = _post(
        client, _IMPORT, _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    ).json()
    payload = body["ir"]["payload"]
    decoded = molecular_ir_from_dict(payload)
    assert molecular_ir_to_dict(decoded) == payload
    assert decoded.source.digest == payload["source"]["digest"]


@requires_rdkit
def test_atom_uids_are_stable_import_ids_and_index_map_records_source_order(
    client: Any,
) -> None:
    project_id = _default_project_id(client)
    body = _post(
        client, _IMPORT, _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    ).json()
    payload = body["ir"]["payload"]
    uids = [atom["atom_uid"] for atom in payload["atoms"]]
    assert uids == ["a1", "a2", "a3"]
    assert [entry["atom_uid"] for entry in payload["source"]["index_map"]] == uids
    assert [entry["source_index"] for entry in payload["source"]["index_map"]] == [0, 1, 2]
    assert [atom["element"] for atom in payload["atoms"]] == ["C", "C", "O"]


@requires_rdkit
def test_source_digest_is_the_sha256_of_the_parsed_bytes(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(
        client, _IMPORT, _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    ).json()
    expected = hashlib.sha256(_ETHANOL_SMILES.encode("utf-8")).hexdigest()
    assert body["source"]["digest"] == f"sha256:{expected}"
    # The IR keeps the bare lowercase hex (the convention `content_sha256` uses).
    assert body["ir"]["payload"]["source"]["digest"] == expected
    assert all(char in "0123456789abcdef" for char in expected)


@pytest.mark.parametrize(
    "data",
    [
        _ETHANOL_SMILES.encode("utf-8"),
        _ETHANOL_MOLFILE.encode("utf-8"),
        "\ufeffO 0.0000 0.0000 0.0000\nH 0.9584 0.0000 0.0000\n".encode("utf-8"),
        "水\n水 0.0000 0.0000 0.0000\n".encode(),
    ],
    ids=["smiles-ascii", "molfile-ascii", "xyz-with-bom", "non-ascii"],
)
def test_document_digest_is_exactly_content_sha256(tmp_path: Any, data: bytes) -> None:
    """The two must be the same function, not two implementations of one contract.

    ``document_digest`` exists only because :func:`content_sha256` is path-bound
    and a preview must not persist a document just to hash it; this test fails the
    moment the two evolve apart (including BOM and non-ASCII bytes, where an
    encoding assumption would show up).
    """
    from acp.api import chemistry_import
    from cccp.analysis.identity import content_sha256

    target = tmp_path / "document.bin"
    target.write_bytes(data)
    assert chemistry_import.document_digest(data) == content_sha256(target)
    assert chemistry_import.document_digest(data) == content_sha256(str(target))


@requires_rdkit
def test_relative_path_is_server_supplied_and_workspace_relative(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(
        client, _IMPORT, _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    ).json()
    path = body["source"]["relative_path"]
    assert body["ir"]["payload"]["source"]["relative_path"] == path
    assert path and not path.startswith("/") and ":" not in path and ".." not in path


@requires_rdkit
def test_caller_relative_path_is_honoured(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(
        client,
        _IMPORT,
        _import_body(
            project_id, kind="smiles", value=_ETHANOL_SMILES, relative_path="inputs/ethanol.smi"
        ),
    ).json()
    assert body["source"]["relative_path"] == "inputs/ethanol.smi"
    assert body["ir"]["payload"]["source"]["relative_path"] == "inputs/ethanol.smi"


# ── 2. molfile import: perceived bonds + preserved index map ──────────────


@requires_rdkit
def test_molfile_import_reports_perceived_bonds(client: Any) -> None:
    _inject_foundation(client)
    project_id = _default_project_id(client)
    body = _import_body(project_id, kind="molfile", value=_ETHANOL_MOLFILE)
    response = _post(client, _IMPORT, body)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["foundation"]["available"] is True
    assert body["foundation"]["reason"] is None
    payload = body["ir"]["payload"]
    assert [atom["element"] for atom in payload["atoms"]] == ["C", "C", "O"]
    pairs = {frozenset((bond["a_uid"], bond["b_uid"])) for bond in payload["bonds"]}
    # The molfile bond block is `1 2` and `2 3`; bonds 1-based -> a1/a2, a2/a3.
    assert pairs == {frozenset({"a1", "a2"}), frozenset({"a2", "a3"})}
    assert [bond["order"] for bond in payload["bonds"]] == [1, 1]
    assert [entry["source_index"] for entry in payload["source"]["index_map"]] == [0, 1, 2]


def test_molfile_atoms_are_read_in_source_order(client: Any) -> None:
    client.app.state.chemistry_foundation = _RefusingFoundation()
    project_id = _default_project_id(client)
    body = _post(
        client, _IMPORT, _import_body(project_id, kind="molfile", value=_ETHANOL_MOLFILE)
    ).json()
    payload = body["ir"]["payload"]
    assert [atom["atom_uid"] for atom in payload["atoms"]] == ["a1", "a2", "a3"]
    assert [atom["element"] for atom in payload["atoms"]] == ["C", "C", "O"]
    assert payload["bonds"] == []


# ── 3. XYZ import: no invented bond, distinguishable from "no bonds" ──────


def test_xyz_import_never_invents_a_bond(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ))
    assert response.status_code == 200, response.text
    body = response.json()
    payload = body["ir"]["payload"]
    assert payload["bonds"] == []
    assert body["foundation"]["available"] is False
    assert body["foundation"]["reason"] in {"format_not_supported", "provider_not_configured"}
    assert any("perception" in warning for warning in body["warnings"]), body["warnings"]
    assert [atom["element"] for atom in payload["atoms"]] == ["O", "H", "H"]


def test_xyz_import_does_not_call_the_provider(client: Any) -> None:
    provider = _RefusingFoundation()
    client.app.state.chemistry_foundation = provider
    project_id = _default_project_id(client)
    response = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ))
    assert response.status_code == 200, response.text
    assert provider.calls == 0, "an XYZ document must not be offered to a provider that "
    "does not speak it"
    assert response.json()["foundation"]["available"] is False


@requires_rdkit
def test_unperceived_bonds_and_no_bonds_are_distinguishable(client: Any) -> None:
    _inject_foundation(client)
    project_id = _default_project_id(client)
    xyz = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ)).json()
    # A single-atom species really has no bonds, and perception DID run.
    single = _post(
        client, _IMPORT, _import_body(project_id, kind="smiles", value="[Cl-]")
    ).json()
    assert xyz["ir"]["payload"]["bonds"] == []
    assert single["ir"]["payload"]["bonds"] == []
    assert xyz["foundation"]["available"] is False
    assert single["foundation"]["available"] is True
    assert any("perception" in warning for warning in xyz["warnings"])
    assert not any("perception" in warning for warning in single["warnings"])


# ── 4/5. charge and multiplicity sourcing ────────────────────────────────


def test_unreported_charge_and_multiplicity_stay_explicitly_unknown(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ)).json()
    payload = body["ir"]["payload"]
    for field in ("charge", "multiplicity"):
        value = payload[field]
        assert isinstance(value, dict), f"{field} must be the closed unknown object"
        assert set(value) == {"unknown_reason"}
        assert isinstance(value["unknown_reason"], str) and value["unknown_reason"]
    assert payload["charge"] != 0
    assert payload["multiplicity"] != 1


@requires_rdkit
def test_caller_supplied_charge_and_multiplicity_are_honoured(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(
        client,
        _IMPORT,
        _import_body(
            project_id, kind="smiles", value=_ETHANOL_SMILES, charge=0, multiplicity=1
        ),
    ).json()
    payload = body["ir"]["payload"]
    assert payload["charge"] == 0
    assert payload["multiplicity"] == 1


@requires_rdkit
def test_source_reported_charge_is_used_when_the_caller_is_silent(client: Any) -> None:
    _inject_foundation(client)
    project_id = _default_project_id(client)
    body = _post(client, _IMPORT, _import_body(project_id, kind="smiles", value="[Cl-]")).json()
    payload = body["ir"]["payload"]
    assert payload["charge"] == -1
    assert payload["multiplicity"] == 1


# ── 6. diagnostics are the semantic layer's, unchanged ───────────────────


def test_diagnostics_are_exactly_validate_molecular_output(client: Any) -> None:
    from acp.api import chemistry_import
    from cccp.chemistry.ir.codec import molecular_ir_from_dict
    from cccp.chemistry.semantic import validate_molecular

    provider = getattr(client.app.state, "chemistry_foundation", None)
    if provider is None:
        provider = chemistry_import.default_foundation()
    project_id = _default_project_id(client)
    body = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ)).json()
    ir = molecular_ir_from_dict(body["ir"]["payload"])
    expected = [item.to_dict() for item in validate_molecular(ir, foundation=provider).diagnostics]
    assert body["diagnostics"] == expected
    assert {record["code"] for record in body["diagnostics"]} == {
        "chem.ir.unknown_state"
    }


def test_perception_diagnostics_are_not_duplicated(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _post(client, _IMPORT, _import_body(project_id, kind="xyz", value=_WATER_XYZ)).json()
    codes = [record["code"] for record in body["diagnostics"]]
    assert codes.count("chem.ir.perception_unavailable") <= 1
    identities = [
        (record["code"], record["object_uid"], record["field_path"])
        for record in body["diagnostics"]
    ]
    assert len(identities) == len(set(identities)), "a finding must not be reported twice"


# ── 7. determinism ───────────────────────────────────────────────────────


@requires_rdkit
def test_identical_bodies_answer_identical_bytes(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    first = _post(client, _IMPORT, body)
    second = _post(client, _IMPORT, body)
    assert first.status_code == second.status_code == 200
    assert first.content == second.content
    assert first.json()["ir_digest"] == second.json()["ir_digest"]
    assert first.json()["source"]["digest"] == second.json()["source"]["digest"]


# ── 8. typed rejections (never a 500) ────────────────────────────────────


def test_unknown_source_kind_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    response = client.post(_IMPORT, json=_import_body(project_id, kind="polymer", value="CCO"))
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"] == {"rule": "source_kind_unknown", "where": "source.kind"}
    assert detail["retryable"] is False


@requires_rdkit
def test_undecodable_smiles_is_input_invalid(client: Any) -> None:
    _inject_foundation(client)
    project_id = _default_project_id(client)
    response = client.post(
        _IMPORT, json=_import_body(project_id, kind="smiles", value="C1CC(((")
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "source_undecodable"
    assert detail["params"]["where"] == "source.value"


def test_missing_source_value_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    response = client.post(_IMPORT, json=_import_body(project_id, kind="smiles", value="  "))
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["params"] == {"rule": "source_value_missing", "where": "source.value"}


def test_invalid_relative_path_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    response = client.post(
        _IMPORT,
        json=_import_body(
            project_id, kind="smiles", value=_ETHANOL_SMILES, relative_path="/etc/passwd"
        ),
    )
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["params"]["rule"] == "relative_path_invalid"


def test_conflicting_format_hint_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    body["format_hint"] = "molfile"
    response = client.post(_IMPORT, json=body)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["params"] == {
        "rule": "format_hint_conflict",
        "where": "format_hint",
    }


def test_smiles_without_a_provider_is_a_typed_refusal(client: Any) -> None:
    client.app.state.chemistry_foundation = _RefusingFoundation()
    project_id = _default_project_id(client)
    response = client.post(
        _IMPORT, json=_import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["params"]["rule"] == "foundation_required"
    assert detail["retryable"] is False


def test_unknown_asset_id_is_a_typed_error(client: Any) -> None:
    project_id = _default_project_id(client)
    response = client.post(
        _IMPORT,
        json=_import_body(
            project_id, kind="asset_id", value="job_20990101_999_optimize:RESULT/x.xyz"
        ),
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "asset_not_found"
    assert detail["params"]["where"] == "source.value"


def test_malformed_asset_id_is_a_typed_error(client: Any) -> None:
    project_id = _default_project_id(client)
    response = client.post(
        _IMPORT, json=_import_body(project_id, kind="asset_id", value="not-an-asset-id")
    )
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["params"]["rule"] == "asset_id_invalid"


class _StubStore:
    """Minimal read-only store stand-in for the asset-read unit cases."""

    def __init__(self, record: Any) -> None:
        self._record = record

    def get(self, job_id: str) -> Any:
        return self._record


class _RemoteRecord:
    """A finished remote task record (its files are not readable locally)."""

    remote_job_id = "12345"
    result: dict[str, Any] = {"execution_kind": "remote"}


def test_remote_asset_read_is_a_typed_conflict_not_a_fabricated_digest() -> None:
    from acp.api import chemistry_import

    manager = type(
        "Manager", (), {"store": _StubStore(_RemoteRecord()), "run_root": "."}
    )()
    with pytest.raises(chemistry_import.ChemistryImportError) as excinfo:
        chemistry_import.read_document(
            chemistry_import.ImportSource(kind="asset_id", value="job_1:RESULT/x.xyz"),
            format_hint=None,
            manager=manager,
        )
    assert excinfo.value.rule == "asset_remote_unsupported"
    assert excinfo.value.status == 409


def test_reachable_store_is_required_for_an_asset_digest() -> None:
    from acp.api import chemistry_import

    with pytest.raises(chemistry_import.ChemistryImportError) as excinfo:
        chemistry_import.read_document(
            chemistry_import.ImportSource(kind="asset_id", value="job_1:RESULT/x.xyz"),
            format_hint=None,
            manager=None,
        )
    assert excinfo.value.rule == "asset_unreadable"
    assert excinfo.value.status == 409


# ── 9. project scope keeps 404 parity ───────────────────────────────────


def test_unknown_project_is_404(client: Any) -> None:
    response = client.post(
        _IMPORT, json=_import_body("ghost-project", kind="smiles", value=_ETHANOL_SMILES)
    )
    assert response.status_code == 404, response.text
    assert response.json()["detail"] == "Project not found: ghost-project"


def test_unknown_and_foreign_project_share_the_404(
    client: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    from acp.api import v2_routes
    from acp_services.workspace.server_identity import ServerIdentity

    project_id = _default_project_id(client)
    client.app.state.server_identity = ServerIdentity.build(verified_project="other")
    monkeypatch.setattr(v2_routes, "_verified_project", lambda request: "other")

    foreign = client.post(
        _IMPORT, json=_import_body(project_id, kind="smiles", value=_ETHANOL_SMILES)
    )
    unknown = client.post(
        _IMPORT, json=_import_body("ghost-project", kind="smiles", value=_ETHANOL_SMILES)
    )
    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json()["detail"] == f"Project not found: {project_id}"
    assert unknown.json()["detail"] == "Project not found: ghost-project"


# ── 10. ANTI-PREVIEW-01: zero side effects ──────────────────────────────


def test_import_creates_no_task_and_leaves_store_counts_unchanged(client: Any) -> None:
    project_id = _default_project_id(client)
    before = _store_counts(client)
    bodies = [
        _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES),
        _import_body(project_id, kind="molfile", value=_ETHANOL_MOLFILE),
        _import_body(project_id, kind="xyz", value=_WATER_XYZ),
        _import_body(project_id, kind="polymer", value="CCO"),
    ]
    for body in bodies:
        response = client.post(_IMPORT, json=body)
        assert response.status_code in {200, 422}, response.text
    after = _store_counts(client)
    assert after == before, f"the import endpoint changed store counts: {before} -> {after}"
    assert client.app.state.job_manager.store.list_by_project(project_id, limit=10) == []


# ── 11. no execution facts on the wire ──────────────────────────────────


@requires_rdkit
def test_import_response_carries_no_execution_fact(client: Any) -> None:
    project_id = _default_project_id(client)
    for body in (
        _import_body(project_id, kind="smiles", value=_ETHANOL_SMILES),
        _import_body(project_id, kind="molfile", value=_ETHANOL_MOLFILE),
        _import_body(project_id, kind="xyz", value=_WATER_XYZ),
    ):
        response = _post(client, _IMPORT, body)
        assert response.status_code == 200, response.text
        text = response.text.lower()
        for word in _EXECUTION_WORDS:
            assert word not in text, f"import response leaks the execution word {word!r}"
        for key in _walk_keys(response.json()):
            assert not key.startswith("estimated"), f"import response leaks {key!r}"
