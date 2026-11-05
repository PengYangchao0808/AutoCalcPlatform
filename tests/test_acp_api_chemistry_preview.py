"""ACP3 zero-side-effect chemistry preview API tests (A-PR5).

Covers ``POST /api/v2/chemistry/diagnostics``,
``POST /api/v2/chemistry/compile-preview`` and ``GET /api/v2/chemistry/catalog``:

* the settled semantic layer's findings are projected unchanged (an explicitly
  unknown charge is a warning, never a fabricated parity error);
* the two-stage compile outcome is honest — a compile refusal is a normal 200
  with ``plan: null``, a lowering refusal keeps the plan and lists its gaps;
* the catalog reports ``freshness="unknown"`` and never claims
  ``runtime_available`` without a probe;
* ANTI-PREVIEW-01: ``manager.store.counts()`` is byte-identical before and after
  every endpoint and the response carries no execution fact;
* determinism: two identical requests answer identical bytes.

All cases are in-process over ``create_app`` (``TestClient``).  They are skipped
on a host without ``fcntl`` because importing ``acp.api.server`` pulls
``acp_services.runtime.attempt_freeze``; a skip is recorded as SKIP /
NOT_VERIFIED, never as a pass.
"""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Generator
from pathlib import Path
from typing import Any

import pytest

_DIAGNOSTICS = "/api/v2/chemistry/diagnostics"
_COMPILE = "/api/v2/chemistry/compile-preview"
_CATALOG = "/api/v2/chemistry/catalog"

_FIXTURES = Path(__file__).parent / "fixtures" / "acp3"
_CHEMISTRY = _FIXTURES / "chemistry"
_RESEARCH_PLAN = _FIXTURES / "research_plan"
_CATALOG_SNAPSHOT = _FIXTURES / "catalog" / "capability_catalog_snapshot.fixture.json"

#: Execution-fact words that must never appear anywhere in a preview response
#: (the platform execution preflight owns resource/budget/cost, A-PR9).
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
    "estimated",
)

#: ANTI-COMPILER-01 word list: a lowered recipe stays 100 % scientific.
_RECIPE_FORBIDDEN = re.compile(
    r"job|queue|account|price|status|ssh|host_path|argv|executable|"
    r"retrieved_at|freshness|snapshot|source",
    re.IGNORECASE,
)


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
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[Any, None, None]:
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


def _get(client: Any, url: str) -> Any:
    """GET with the frozen zero-side-effect guard (``store.counts()``)."""
    before = _store_counts(client)
    response = client.get(url)
    after = _store_counts(client)
    assert after == before, f"GET {url} changed store counts: {before} -> {after}"
    return response


# ── fixtures / payload builders ──────────────────────────────────────────


def _load(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _kind_for(fixture_name: str) -> str | None:
    """Map a fixture filename onto the request ``ir.kind`` it carries."""
    for kind in ("molecular", "reaction", "research"):
        if kind in fixture_name:
            return kind
    return None


def _molecular_ir() -> dict[str, Any]:
    return _load(_CHEMISTRY / "positive" / "molecular-ir.json")


def _aromatic_molecular_ir() -> dict[str, Any]:
    """Ethene with one declared aromatic bond (a perception-dependent claim)."""
    payload = _molecular_ir()
    payload["bonds"][0]["order"] = "aromatic"
    return payload


def _charge_imbalanced_reaction_ir() -> dict[str, Any]:
    """A closed-system reaction whose charge ledger cannot balance."""
    return {
        "schema_version": 1,
        "revision": 1,
        "participants": [
            {
                "species_ref": "artifact.cccp.chemistry.cation",
                "role": "reactant",
                "stoichiometry": 1,
                "charge": 1,
            },
            {
                "species_ref": "artifact.cccp.chemistry.adduct",
                "role": "product",
                "stoichiometry": 1,
                "charge": 0,
            },
        ],
        "atom_mapping": [
            {
                "reactant_uid": "atom.cation.C0",
                "product_uid": "atom.adduct.C0",
            }
        ],
        "bond_changes": [],
        "external_participants": [],
        "unresolved": [],
    }


def _activation_energy_ir() -> dict[str, Any]:
    return _load(_RESEARCH_PLAN / "positive" / "activation-energy.research-ir.json")


def _path_connectivity_ir() -> dict[str, Any]:
    return _load(_RESEARCH_PLAN / "positive" / "path-connectivity.research-ir.json")


def _missing_evidence_ir() -> dict[str, Any]:
    return _load(_RESEARCH_PLAN / "negative" / "missing-required-evidence.research-ir.json")


def _diagnostics_body(project_id: str, kind: str, payload: dict[str, Any], **extra: Any) -> dict:
    body: dict[str, Any] = {
        "project_id": project_id,
        "ir": {"kind": kind, "payload": payload},
    }
    body.update(extra)
    return body


def _compile_body(project_id: str, payload: dict[str, Any], **extra: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "project_id": project_id,
        "ir": {"kind": "research", "payload": payload},
    }
    body.update(extra)
    return body


def _inject_catalog(client: Any) -> None:
    from cccp.compiler.chemical import FixtureCapabilityCatalog

    client.app.state.chemistry_catalog = FixtureCapabilityCatalog.from_path(_CATALOG_SNAPSHOT)


def _walk_keys(payload: Any) -> list[str]:
    """Return every key of a nested JSON payload (recursive scan helper)."""
    keys: list[str] = []
    if isinstance(payload, dict):
        for key, value in payload.items():
            keys.append(str(key))
            keys.extend(_walk_keys(value))
    elif isinstance(payload, list):
        for item in payload:
            keys.extend(_walk_keys(item))
    return keys


# ── 1. diagnostics: wire shape ───────────────────────────────────────────


def test_diagnostics_wire_shape(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client, _DIAGNOSTICS, _diagnostics_body(project_id, "molecular", _molecular_ir())
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.diagnostics.v1"
    assert body["preview_only"] is True
    assert body["project_id"] == project_id
    assert body["ir_kind"] == "molecular"
    assert body["ir_digest"].startswith("v2:")
    assert body["revision"] == 3
    assert set(body["counts"]) == {"error", "warning", "info"}
    assert body["report_fingerprint"].startswith("v2:")
    assert set(body) == {
        "schema",
        "preview_only",
        "project_id",
        "ir_kind",
        "ir_digest",
        "revision",
        "counts",
        "diagnostics",
        "report_fingerprint",
    }


def test_diagnostics_counts_match_the_list(client: Any) -> None:
    project_id = _default_project_id(client)
    reaction = _load(_CHEMISTRY / "positive" / "reaction-ir.json")
    response = _post(client, _DIAGNOSTICS, _diagnostics_body(project_id, "reaction", reaction))
    assert response.status_code == 200, response.text
    body = response.json()
    counts = body["counts"]
    assert sum(counts.values()) == len(body["diagnostics"])
    for severity, expected in (
        ("error", 0),
        ("warning", counts["warning"]),
        ("info", 0),
    ):
        actual = sum(1 for item in body["diagnostics"] if item["severity"] == severity)
        assert actual == expected
    for item in body["diagnostics"]:
        assert set(item) == {
            "action",
            "cause",
            "code",
            "detail",
            "field_path",
            "object_kind",
            "object_uid",
            "retryable",
            "severity",
        }
        assert item["retryable"] is False


def test_diagnostics_unknown_charge_is_a_warning_without_a_parity_error(client: Any) -> None:
    project_id = _default_project_id(client)
    unknown_charge = _load(_CHEMISTRY / "negative" / "unknown-charge.semantic.molecular-ir.json")
    response = _post(
        client, _DIAGNOSTICS, _diagnostics_body(project_id, "molecular", unknown_charge)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    codes = [item["code"] for item in body["diagnostics"]]
    assert "chem.ir.unknown_state" in codes
    assert "chem.ir.charge_multiplicity_parity" not in codes
    assert body["counts"]["error"] == 0
    assert body["counts"]["warning"] >= 1


def test_diagnostics_charge_imbalance_is_refused_by_the_ir_contract(client: Any) -> None:
    """An unbalanced closed system cannot even be represented as a reaction IR.

    The frozen ``ReactionIR`` refuses to construct with a charge ledger that does
    not balance (a hole is encoded as ``Unknown``, never filled with ``0``), so
    the honest surface for that fixture is a typed ``422 input_invalid`` — never
    a partially-filled preview and never a 500.
    """
    project_id = _default_project_id(client)
    response = _post(
        client,
        _DIAGNOSTICS,
        _diagnostics_body(project_id, "reaction", _charge_imbalanced_reaction_ir()),
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "ir_decode_failed"
    assert detail["params"]["where"] == "ir.payload"
    assert "chain" not in detail  # the envelope stays machine-shaped, no traceback


@pytest.mark.parametrize(
    "fixture",
    sorted(path.name for path in (_CHEMISTRY / "positive").glob("*.json")),
)
def test_diagnostics_fixture_corpus_is_never_a_500(client: Any, fixture: str) -> None:
    project_id = _default_project_id(client)
    payload = _load(_CHEMISTRY / "positive" / fixture)
    kind = _kind_for(fixture)
    assert kind is not None, f"unclassified fixture {fixture}"
    response = _post(client, _DIAGNOSTICS, _diagnostics_body(project_id, kind, payload))
    assert response.status_code in (200, 422), response.text
    if response.status_code == 422:
        assert response.json()["detail"]["code"] == "input_invalid"


def test_diagnostics_repeated_calls_are_byte_identical(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _diagnostics_body(project_id, "molecular", _molecular_ir())
    first = _post(client, _DIAGNOSTICS, body)
    second = _post(client, _DIAGNOSTICS, body)
    assert first.status_code == second.status_code == 200
    assert first.content == second.content
    assert first.json()["report_fingerprint"] == second.json()["report_fingerprint"]


# ── 2. diagnostics: foundation flag ──────────────────────────────────────


def test_diagnostics_without_foundation_reports_no_perception_claim(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client, _DIAGNOSTICS, _diagnostics_body(project_id, "molecular", _aromatic_molecular_ir())
    )
    assert response.status_code == 200, response.text
    codes = [item["code"] for item in response.json()["diagnostics"]]
    assert "chem.ir.perception_unavailable" not in codes


def test_diagnostics_include_foundation_without_provider_is_a_warning(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client,
        _DIAGNOSTICS,
        _diagnostics_body(
            project_id,
            "molecular",
            _aromatic_molecular_ir(),
            include_foundation=True,
        ),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    perception = [
        item for item in body["diagnostics"] if item["code"] == "chem.ir.perception_unavailable"
    ]
    assert len(perception) == 1
    assert perception[0]["severity"] == "warning"
    assert perception[0]["detail"]["foundation_reason"] == "provider_not_configured"
    assert body["counts"]["error"] == 0


# ── 3. request errors (422, never 500 / never a partial preview) ─────────


def test_unknown_body_field_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _diagnostics_body(project_id, "molecular", _molecular_ir(), unexpected=True)
    response = client.post(_DIAGNOSTICS, json=body)
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "unknown_field"
    assert detail["params"]["field"] == "unexpected"


def test_unknown_ir_kind_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    body = {"project_id": project_id, "ir": {"kind": "polymer", "payload": {}}}
    response = client.post(_DIAGNOSTICS, json=body)
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "ir_kind_unknown"
    assert detail["params"]["where"] == "ir.kind"


def test_malformed_ir_is_422_not_500(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(client, _DIAGNOSTICS, _diagnostics_body(project_id, "molecular", {"a": 1}))
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "ir_decode_failed"


# ── 4. project scope (404 parity) ────────────────────────────────────────


def test_unknown_project_is_404(client: Any) -> None:
    response = client.post(
        _DIAGNOSTICS, json=_diagnostics_body("ghost-project", "molecular", _molecular_ir())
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

    body = _diagnostics_body(project_id, "molecular", _molecular_ir())
    foreign = client.post(_DIAGNOSTICS, json=body)
    unknown = client.post(
        _DIAGNOSTICS, json=_diagnostics_body("ghost-project", "molecular", _molecular_ir())
    )
    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json()["detail"] == f"Project not found: {project_id}"
    assert unknown.json()["detail"] == "Project not found: ghost-project"


# ── 5. compile-preview: the default catalog tells the truth ──────────────


@pytest.mark.parametrize(
    "loader", [_activation_energy_ir, _path_connectivity_ir], ids=["activation-energy", "path"]
)
def test_compile_preview_plan_present_but_lowering_blocked(client: Any, loader: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(client, _COMPILE, _compile_body(project_id, loader()))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.plan-preview.v1"
    assert body["preview_only"] is True
    assert body["plan"] is not None
    assert body["refusal"] is None
    # One digest, emitted twice: the fingerprint IS the plan identity.
    assert body["plan_id"] == body["preview_fingerprint"] == body["plan"]["plan_id"]
    assert body["plan"]["plan_id"] == body["plan_id"]
    assert body["ir_ref"]["kind"] == "research_ir"
    assert body["ir_ref"]["ir_digest"] == body["plan"]["ir_ref"]["ir_digest"]
    assert body["compiler_version"] == "cccp.compiler.chemical.v1"
    assert body["rulepack"]["rule_id"] == "rulepack.cccp.research_plan.core"
    # The default snapshot never claims a runtime prerequisite it did not probe.
    assert body["catalog"]["freshness"] == "unknown"
    assert body["catalog"]["source"] == "builtin-default"
    assert all(entry["runtime_available"] is False for entry in body["capability_view"])
    assert all(entry["selectable"] is False for entry in body["capability_view"])
    # A blocked lowering is an explicit failure, not a success with no recipe.
    lowering = body["lowering"]
    assert lowering is not None
    assert lowering["ok"] is False
    assert "recipe" not in lowering
    gaps = lowering["gaps"]
    assert gaps
    assert {gap["step_id"] for gap in gaps} == {
        step["step_id"] for step in body["plan"]["steps"]
    }
    assert all(
        gap["code"] in {"no_capability_for_step", "capability_runtime_unavailable"}
        for gap in gaps
    )


def test_compile_preview_include_lowering_false_leaves_it_null(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client, _COMPILE, _compile_body(project_id, _activation_energy_ir(), include_lowering=False)
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["plan"] is not None
    assert body["lowering"] is None


def test_compile_preview_injected_catalog_succeeds(client: Any) -> None:
    project_id = _default_project_id(client)
    _inject_catalog(client)
    response = _post(client, _COMPILE, _compile_body(project_id, _activation_energy_ir()))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["catalog"]["source"] == "fixture"
    assert body["catalog"]["freshness"] == "fresh"
    lowering = body["lowering"]
    assert lowering is not None
    assert lowering["ok"] is True
    assert lowering["recipe"]["steps"]
    assert lowering["step_map"] == {
        step["step_id"]: step["step_id"] for step in body["plan"]["steps"]
    }
    assert lowering["recipe_validation"]["ok"] is True
    assert lowering["recipe_validation"]["issues"] == []


def test_compile_preview_recipe_carries_no_platform_metadata(client: Any) -> None:
    project_id = _default_project_id(client)
    _inject_catalog(client)
    response = _post(client, _COMPILE, _compile_body(project_id, _activation_energy_ir()))
    assert response.status_code == 200, response.text
    recipe = response.json()["lowering"]["recipe"]
    text = json.dumps(recipe, sort_keys=True)
    hit = _RECIPE_FORBIDDEN.search(text)
    assert hit is None, f"recipe carries the forbidden word {hit.group(0)!r}"
    assert "cost" not in text.lower()


# ── 6. compile-preview: refusal is a normal outcome ──────────────────────


def test_compile_preview_refusal_is_200_with_no_plan(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(client, _COMPILE, _compile_body(project_id, _missing_evidence_ir()))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["plan"] is None
    assert body["plan_id"] is None
    assert body["preview_fingerprint"] is None
    assert body["lowering"] is None
    assert body["diagnostics"] == []
    refusal = body["refusal"]
    assert refusal["code"] == "missing_required_evidence"
    assert refusal["message"]
    assert refusal["where"] == "rules[irc_forward].requires_evidence"
    assert body["ir_ref"]["kind"] == "research_ir"


def test_compile_preview_non_research_ir_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client,
        _COMPILE,
        {
            "project_id": project_id,
            "ir": {"kind": "molecular", "payload": _molecular_ir()},
        },
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "input_invalid"
    assert detail["params"]["rule"] == "ir_kind_not_compilable"
    assert detail["params"]["where"] == "ir.kind"


def test_compile_preview_unknown_rulepack_is_input_invalid(client: Any) -> None:
    project_id = _default_project_id(client)
    response = _post(
        client,
        _COMPILE,
        _compile_body(project_id, _activation_energy_ir(), rulepack_id="rulepack.other"),
    )
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["params"]["rule"] == "unknown_rulepack"
    assert detail["params"]["where"] == "rulepack_id"


# ── 7. determinism + no execution facts ──────────────────────────────────


def test_compile_preview_is_byte_identical_across_calls(client: Any) -> None:
    project_id = _default_project_id(client)
    body = _compile_body(project_id, _activation_energy_ir())
    first = _post(client, _COMPILE, body)
    second = _post(client, _COMPILE, body)
    assert first.status_code == second.status_code == 200
    assert first.content == second.content


def test_preview_responses_carry_no_execution_fact(client: Any) -> None:
    project_id = _default_project_id(client)
    _inject_catalog(client)
    diagnostics = _post(
        client, _DIAGNOSTICS, _diagnostics_body(project_id, "molecular", _molecular_ir())
    )
    compilation = _post(client, _COMPILE, _compile_body(project_id, _activation_energy_ir()))
    catalog = _get(client, _CATALOG)
    for response in (diagnostics, compilation, catalog):
        assert response.status_code == 200, response.text
        text = response.text.lower()
        for word in _EXECUTION_WORDS:
            assert word not in text, f"preview response leaks the execution word {word!r}"
        for key in _walk_keys(response.json()):
            assert not key.startswith("estimated"), f"preview response leaks {key!r}"


# ── 8. catalog endpoint ──────────────────────────────────────────────────


def test_catalog_endpoint_reports_the_default_snapshot(client: Any) -> None:
    response = _get(client, _CATALOG)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["schema"] == "acp3.chemistry.catalog.v1"
    assert body["preview_only"] is True
    assert set(body["catalog"]) == {"snapshot_digest", "source", "freshness"}
    assert body["catalog"]["source"] == "builtin-default"
    assert body["catalog"]["freshness"] == "unknown"
    assert body["catalog"]["snapshot_digest"].startswith("v2:")
    entries = body["capability_view"]
    assert entries
    assert [entry["capability_id"] for entry in entries] == sorted(
        entry["capability_id"] for entry in entries
    )
    for entry in entries:
        assert set(entry) == {
            "capability_id",
            "selectable",
            "blocked_state",
            "installed",
            "enabled",
            "runtime_available",
            "scientifically_supported",
        }
        assert entry["runtime_available"] is False
        assert entry["selectable"] is False
        assert entry["blocked_state"] == "runtime_unavailable"


def test_catalog_endpoint_reflects_an_injected_snapshot(client: Any) -> None:
    _inject_catalog(client)
    response = _get(client, _CATALOG)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["catalog"]["source"] == "fixture"
    assert body["catalog"]["freshness"] == "fresh"
    selectable = [
        entry["capability_id"] for entry in body["capability_view"] if entry["selectable"]
    ]
    assert "geometry.optimize" in selectable


def test_catalog_endpoint_keeps_the_project_gate(client: Any) -> None:
    assert _get(client, f"{_CATALOG}?project_id=ghost-project").status_code == 404
    assert _get(client, f"{_CATALOG}?project_id=ghost-project").json()["detail"] == (
        "Project not found: ghost-project"
    )


# ── 9. ANTI-PREVIEW-01: zero side effects, projection purity ─────────────


def test_store_counts_are_unchanged_for_every_endpoint(client: Any) -> None:
    project_id = _default_project_id(client)
    before = _store_counts(client)
    assert client.post(
        _DIAGNOSTICS, json=_diagnostics_body(project_id, "molecular", _molecular_ir())
    ).status_code == 200
    assert client.post(
        _COMPILE, json=_compile_body(project_id, _activation_energy_ir())
    ).status_code == 200
    assert client.get(_CATALOG).status_code == 200
    after = _store_counts(client)
    assert after == before, f"preview endpoints changed store counts: {before} -> {after}"
    assert client.app.state.job_manager.store.list_by_project(project_id, limit=10) == []


def test_projection_module_imports_no_database_or_server() -> None:
    from acp.api import chemistry_preview

    source = Path(chemistry_preview.__file__).read_text(encoding="utf-8")
    for forbidden in (
        "acp.api.server",
        "acp.scheduler",
        "acp_services",
        "fastapi",
        "sqlite3",
        "subprocess",
        "socket",
        "urllib",
        "httpx",
    ):
        assert f"import {forbidden}" not in source, f"projection imports {forbidden}"
        assert f"from {forbidden}" not in source, f"projection imports {forbidden}"


def test_default_snapshot_is_computed_once_and_immutable() -> None:
    from acp.api import chemistry_preview

    first = chemistry_preview.default_catalog_snapshot()
    second = chemistry_preview.default_catalog_snapshot()
    assert first is second
    assert first.digest.startswith("v2:")
    with pytest.raises(Exception):
        first.digest = "v2:tampered"  # type: ignore[misc]
