"""Static-contract guard for the ACP3 A-PR7 chemistry UI (导入 → 诊断 → 计划预览).

Three narrow assertions, each pinned to a rule the A-line plan states explicitly:

ANTI-UI-01 — one capability authority, one module registry
    ``frontend/**`` must never register anything into the CCCP science-plugin /
    capability registry. The chemistry capability authority is the backend
    (``cccp`` + the ``/api/v2/chemistry`` projection); a UI that registered its
    own capabilities would be a second authority. The check is a token scan, so
    it catches a copy-pasted registration call, not a deliberate obfuscation.

ANTI-UI-02 — the preview panels never judge chemistry
    ``chemistry-diagnostics`` and ``plan-preview`` (plus the client facade they
    read through) must not contain a chemistry-toolkit call (RDKit / ``Mol(`` /
    ``isValid(``) and must not ASSIGN a verdict: ``scientifically_supported`` and
    ``runtime_available`` may only be read from a payload and printed. There is
    also no submit path in either panel: no ``/jobs`` write and no
    ``submit…(`` call, so a "looks executable" plan can never become a task from
    the preview surface.

INVENTORY — the panels are actually wired
    A fixed list of module ids must still resolve in ``frontend/next/index.html``
    (a ``/js/modules/<id>/module.js`` script tag) and in the generated
    ``frontend/dsh-plugin/assets/manifest.json`` (the DSH plugin's module map), so
    a new panel cannot ship half-wired. The chemistry preview facade must load
    before the shell bootstrap that initialises it.

LIMITATION (deliberate, keep it stated): these are static text contracts over
the shipped sources. They prove the shapes above are absent/present; they do not
prove any server behaviour, any rendered pixel, or that the endpoints exist. A
commented-out call is stripped before the ANTI-UI-02 scan, so prose that names a
toolkit does not fail the guard; an aliased helper (``var f = window.Chem``) or a
verdict computed server-side would not be caught here either. Runtime behaviour is
covered by ``frontend/js/module_tests/acp2_module_{chemistry_diagnostics,
plan_preview}.test.js``; browser pixels are NOT covered by this file.

The IR rule (A-PR5 sends a Chemical IR, not free text) is guarded the same way:
the panels must not assemble an IR — ``source.digest``, ``source.relative_path``
and ``bonds`` are server-produced — so an IR-shaped object literal in a panel is
a failure, and ``ref.ir`` / ``E_IR_NOT_PROVIDED`` must both be present (the panel
consumes an IR it received and can name the 未就绪 reason).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
NEXT_INDEX = FRONTEND / "next" / "index.html"
DSH_MANIFEST = FRONTEND / "dsh-plugin" / "assets" / "manifest.json"

# Directories whose contents are build products, third-party vendor code or the
# Node test harness — none of them is shipped UI source.
EXCLUDED_PARTS = ("vendor", "dsh-plugin/assets", "module_tests")

# The panels added by A-PR7 and the facade that feeds them.
CHEMISTRY_PANELS = (
    FRONTEND / "js" / "modules" / "chemistry-diagnostics" / "module.js",
    FRONTEND / "js" / "modules" / "plan-preview" / "module.js",
)
CHEMISTRY_CLIENT = FRONTEND / "js" / "client" / "chemistry-preview-query.js"

# Every module id the NEXT entry must still resolve. Fixed on purpose: a rename or
# a dropped panel has to update this list in the same change.
MODULE_INVENTORY = (
    "agent-workspace",
    "approval-card",
    "capability-form",
    "chemistry-diagnostics",
    "config-workspace",
    "energy-profile",
    "exec-detail",
    "files-workspace",
    "job-edit",
    "mechanism-plan",
    "molecule-viewer",
    "nmr-report",
    "node-status",
    "path-view",
    "pes-handoff",
    "plan-preview",
    "reaction-network",
    "research-record",
    "results-workspace",
    "s2-scan",
    "structure-import",
    "task-config",
    "task-explorer",
    "task-wizard",
    "tsmode-editor",
)


def _shipped_frontend_sources() -> list[Path]:
    files: list[Path] = []
    for path in sorted(FRONTEND.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix.lower() not in (".js", ".html", ".css"):
            continue
        relative = path.relative_to(FRONTEND).as_posix()
        if any(part in relative for part in EXCLUDED_PARTS):
            continue
        files.append(path)
    return files


def _strip_comments(source: str) -> str:
    """Remove /* … */ and // … so prose cannot trip a code-shaped assertion."""
    without_block = re.sub(r"/\*.*?\*/", " ", source, flags=re.DOTALL)
    return re.sub(r"(?m)(^|[^:\\])//[^\n]*", r"\1 ", without_block)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# ANTI-UI-01 — no capability-registry / science-plugin registration in the UI
# ---------------------------------------------------------------------------


def test_frontend_registers_nothing_into_the_science_registries() -> None:
    """ANTI-UI-01: the chemistry capability authority stays on the server."""
    offenders: list[str] = []
    tokens = ("cccp_science_plugin", "capability_registry", "registerCapability(")
    for path in _shipped_frontend_sources():
        text = _read(path)
        for token in tokens:
            if token in text:
                offenders.append(f"{path.relative_to(ROOT).as_posix()}: {token}")
    assert offenders == [], (
        "frontend must not register capabilities or science plugins (ANTI-UI-01); "
        "offenders: " + "; ".join(offenders)
    )


def test_frontend_keeps_exactly_one_module_registry() -> None:
    """ANTI-UI-01: `ACPShell.registry` is defined once — no second module table."""
    definitions = []
    for path in _shipped_frontend_sources():
        if path.suffix != ".js":
            continue
        if re.search(r"ACPShell\.registry\s*=\s*\(", _read(path)):
            definitions.append(path.relative_to(ROOT).as_posix())
    assert definitions == ["frontend/js/shell/module-registry.js"], (
        "exactly one module registry implementation may exist; found: " + repr(definitions)
    )


# ---------------------------------------------------------------------------
# ANTI-UI-02 — the preview panels read verdicts, they never compute them
# ---------------------------------------------------------------------------


def test_chemistry_panels_contain_no_chemistry_toolkit_call() -> None:
    """ANTI-UI-02: no RDKit / Mol() / isValid() style chemistry in the UI."""
    forbidden = re.compile(r"rdkit|\bChem\.|\bMol\s*\(|\bisValid\s*\(|\bMolFrom", re.IGNORECASE)
    offenders: list[str] = []
    for path in CHEMISTRY_PANELS + (CHEMISTRY_CLIENT,):
        assert path.is_file(), f"missing chemistry preview source: {path}"
        code = _strip_comments(_read(path))
        for match in forbidden.finditer(code):
            offenders.append(f"{path.relative_to(ROOT).as_posix()}: {match.group(0)!r}")
    assert offenders == [], (
        "the preview panels must not evaluate chemistry in the browser (ANTI-UI-02); "
        "offenders: " + "; ".join(offenders)
    )


def test_chemistry_panels_never_assign_a_server_verdict() -> None:
    """ANTI-UI-02: `scientifically_supported` / `runtime_available` are reads only.

    A definition or assignment (`runtime_available: true`, `x.runtime_available =
    …`) would mean the UI decided a verdict. Property reads on a payload and the
    i18n label keys (``next.plan.state.runtime_available``) stay legal.
    """
    assignment = re.compile(r"\b(runtime_available|scientifically_supported)\b\s*[:=](?!=)")
    offenders: list[str] = []
    for path in CHEMISTRY_PANELS + (CHEMISTRY_CLIENT,):
        code = _strip_comments(_read(path))
        for match in assignment.finditer(code):
            line = code.count("\n", 0, match.start()) + 1
            offenders.append(f"{path.relative_to(ROOT).as_posix()}:{line} {match.group(0).strip()!r}")
    assert offenders == [], (
        "a verdict must be read from the payload, never written by the UI "
        "(ANTI-UI-02); offenders: " + "; ".join(offenders)
    )


def test_chemistry_panels_have_no_submit_path() -> None:
    """A preview panel that can submit would turn a plan into an execution entry."""
    offenders: list[str] = []
    for path in CHEMISTRY_PANELS:
        code = _strip_comments(_read(path))
        for pattern in (r"/jobs\b", r"\bsubmit[A-Za-z]*\s*\(", r"\bjobCommands\b"):
            match = re.search(pattern, code)
            if match:
                offenders.append(f"{path.relative_to(ROOT).as_posix()}: {match.group(0)!r}")
    assert offenders == [], (
        "the chemistry preview panels are read-only (no submit path); offenders: "
        + "; ".join(offenders)
    )


def test_chemistry_panels_never_build_a_chemical_ir() -> None:
    """Only the server may produce a Chemical IR.

    The A-PR5 request body is an IR, and three of its facts are server-produced
    and unverifiable from `/structures/parse`: `source.digest` (sha256 of the
    imported bytes), `source.relative_path` (workspace-relative) and `bonds`
    (a molfile-only fact — an empty list would assert "no bonds"). A panel that
    assembled an IR would therefore fabricate science, so the panels must send an
    IR they RECEIVED (`ref.ir`) and otherwise stay 未就绪.
    """
    ir_keys = re.compile(
        r"\b(schema_version|atom_uid|a_uid|b_uid|index_map|relative_path)\s*:"
        r"|\b(atoms|bonds)\s*:\s*[\[{]"
    )
    offenders: list[str] = []
    for path in CHEMISTRY_PANELS:
        code = _strip_comments(_read(path))
        for match in ir_keys.finditer(code):
            line = code.count("\n", 0, match.start()) + 1
            offenders.append(f"{path.relative_to(ROOT).as_posix()}:{line} {match.group(0).strip()!r}")
    assert offenders == [], (
        "the panels must not assemble a Chemical IR in the browser (ANTI-UI-02); "
        "offenders: " + "; ".join(offenders)
    )
    # And they must really consume an IR that the source reference carries.
    for path in CHEMISTRY_PANELS:
        code = _strip_comments(_read(path))
        assert "ref.ir" in code, f"{path.name} must read the IR off the source reference"
        assert "E_IR_NOT_PROVIDED" in code, f"{path.name} must name the 未就绪 reason"


def test_chemistry_panels_render_the_four_states_separately() -> None:
    """The four capability states are declared as four distinct keys, in order."""
    plan = _read(FRONTEND / "js" / "modules" / "plan-preview" / "module.js")
    block = re.search(r"var CAPABILITY_STATES = \[(.*?)\];", plan, re.DOTALL)
    assert block is not None, "plan-preview must declare CAPABILITY_STATES"
    states = re.findall(r'"([a-z_]+)"', block.group(1))
    assert states == ["installed", "enabled", "runtime_available", "scientifically_supported"], (
        "the four capability states must stay separate and ordered; got " + repr(states)
    )
    assert "unknown" in plan, "an absent state must be representable as 未知"


# ---------------------------------------------------------------------------
# INVENTORY — every panel id resolves in the entry and in the DSH manifest
# ---------------------------------------------------------------------------


def test_module_inventory_resolves_in_the_next_entry() -> None:
    html = _read(NEXT_INDEX)
    missing = [
        module_id for module_id in MODULE_INVENTORY
        if f'<script src="/js/modules/{module_id}/module.js"></script>' not in html
    ]
    assert missing == [], "module scripts missing from frontend/next/index.html: " + repr(missing)

    # Dependency order: the preview facade must load before the shell bootstrap
    # that initialises it, and the panel modules register before the boot call.
    facade = html.index('/js/client/chemistry-preview-query.js')
    bootstrap = html.index('/js/shell/bootstrap.js')
    assert facade < bootstrap, "chemistry-preview-query.js must load before shell/bootstrap.js"
    for module_id in ("chemistry-diagnostics", "plan-preview"):
        script = html.index(f'/js/modules/{module_id}/module.js')
        assert script < html.index("ACPShell.bootstrap.boot()"), (
            f"{module_id} must be registered before the boot call"
        )

    # Bilingual panel titles live in the shell dictionary (zh + en, same batch).
    i18n = _read(FRONTEND / "js" / "shell" / "i18n.js")
    for key in (
        '"shell.module.chemistry_diagnostics"',
        '"shell.module.plan_preview"',
        '"next.diag.preview_only"',
        '"next.plan.preview_only"',
        '"next.plan.catalog.unknown_runtime"',
    ):
        assert i18n.count(key) == 2, f"{key} must be defined once per language (zh-CN + en-US)"


def test_module_inventory_resolves_in_the_dsh_manifest() -> None:
    assert DSH_MANIFEST.is_file(), (
        "missing frontend/dsh-plugin/assets/manifest.json; rebuild it with "
        "`node frontend/dsh-plugin/scripts/build.mjs`"
    )
    manifest = json.loads(_read(DSH_MANIFEST))
    assert manifest["schema"] == "acp2.dsh.assets.v1"
    shipped = set(manifest["modules"])
    missing = sorted(set(MODULE_INVENTORY) - shipped)
    assert missing == [], (
        "the generated DSH asset manifest is stale against the module inventory: "
        + repr(missing) + "; re-run node frontend/dsh-plugin/scripts/build.mjs"
    )
    for module_id in ("chemistry-diagnostics", "plan-preview"):
        assert manifest["modules"][module_id] == [f"js/modules/{module_id}/module.js"], (
            f"{module_id} must ship exactly its module file"
        )
        assert f"modules/{module_id}.js" in {entry["path"] for entry in manifest["entries"]}


def test_chemistry_preview_css_is_linked() -> None:
    """Both panels ship a stylesheet, linked before the shell layout overrides."""
    html = _read(NEXT_INDEX)
    for name in ("chemistry-diagnostics", "plan-preview", "structure-import"):
        href = f'<link rel="stylesheet" href="/css/modules/{name}.css">'
        assert href in html, f"missing stylesheet link: {href}"
        assert (FRONTEND / "css" / "modules" / f"{name}.css").is_file(), (
            f"missing stylesheet file: css/modules/{name}.css"
        )
        assert html.index(href) < html.index('/css/shell/next-layout.css'), (
            f"{name}.css must load before the shell layout sheet"
        )
