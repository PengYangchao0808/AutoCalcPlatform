"""ANTI-PLUGIN-01 guard: the A-line must not build a second recipe compiler.

The ACP3 A-line lowerer consumes B's frozen recipe contracts; it must never
re-implement `compile_recipe` / `validate_recipe`, never import a private
`cccp.calculation` symbol, and never smuggle execution-side concepts
(remote install, scheduler, native input) into the chemical compilation layer.

These assertions are deliberately source-level (AST + text) so they keep
working without a running Controller, and they fail loudly if somebody
re-introduces a competing implementation instead of adapting the port.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPILER_ROOT = ROOT / "src" / "cccp" / "compiler"
CHEMISTRY_ROOT = ROOT / "src" / "cccp" / "chemistry"

#: Names B owns. A may import them, never define them.
B_OWNED_RECIPE_NAMES = frozenset({"compile_recipe", "validate_recipe", "blocked_steps", "materialize_step_identity"})

#: Tokens that would mean the A-layer is doing execution/install work.
EXECUTION_TOKENS = ("bsub", "sbatch", "slurm", "subprocess", "paramiko", "ssh ")


def _py_files(root: Path) -> list[Path]:
    assert root.is_dir(), f"missing package root: {root}"
    return sorted(path for path in root.rglob("*.py") if "__pycache__" not in path.parts)


def _tree(path: Path) -> ast.Module:
    return ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def test_the_compiler_never_defines_b_owned_recipe_names() -> None:
    """A second `compile_recipe`/`validate_recipe` body would be a fork of B's compiler."""
    offenders: list[str] = []
    for path in _py_files(COMPILER_ROOT):
        for node in ast.walk(_tree(path)):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in B_OWNED_RECIPE_NAMES:
                offenders.append(f"{path.relative_to(ROOT)}:{node.lineno}: def {node.name}")
    assert not offenders, (
        "ANTI-PLUGIN-01: the A-line must not define B-owned recipe compiler entry points; "
        "import them from cccp.calculation.recipes instead:\n" + "\n".join(offenders)
    )


def test_recipe_imports_are_public_only() -> None:
    """No private `cccp.calculation` symbol may be pulled into the A-layer."""
    offenders: list[str] = []
    for root in (COMPILER_ROOT, CHEMISTRY_ROOT):
        for path in _py_files(root):
            for node in ast.walk(_tree(path)):
                if isinstance(node, ast.ImportFrom) and node.module:
                    if not node.module.startswith("cccp.calculation"):
                        continue
                    for alias in node.names:
                        if alias.name.startswith("_") and not alias.name.startswith("__"):
                            offenders.append(
                                f"{path.relative_to(ROOT)}:{node.lineno}: from {node.module} import {alias.name}"
                            )
    assert not offenders, (
        "ANTI-PLUGIN-01: A must consume B's public contracts only, never a private symbol:\n" + "\n".join(offenders)
    )


def test_compiler_layer_has_no_execution_side_effects() -> None:
    """No scheduler/SSH/subprocess token may appear in the chemical compilation layer."""
    offenders: list[str] = []
    for path in _py_files(COMPILER_ROOT):
        text = path.read_text(encoding="utf-8").lower()
        for token in EXECUTION_TOKENS:
            if token in text:
                offenders.append(f"{path.relative_to(ROOT)}: contains {token!r}")
    assert not offenders, (
        "ANTI-PLUGIN-01: chemical compilation must stay free of execution/install concerns:\n" + "\n".join(offenders)
    )


def test_no_science_plugin_registration_in_the_a_layer() -> None:
    """A science plugin manifest under the A packages would be a second plugin registry."""
    offenders = [
        str(path.relative_to(ROOT))
        for root in (COMPILER_ROOT, CHEMISTRY_ROOT)
        for path in root.rglob("*")
        if path.is_file() and path.name in {"cccp_science_plugin.json", "pyproject_entry_points.txt"}
    ]
    assert not offenders, "ANTI-PLUGIN-01: the A-line must not ship a CCCP science-plugin manifest:\n" + "\n".join(
        offenders
    )


def test_lowering_imports_validation_from_the_public_module() -> None:
    """The single lowerer must reuse B's `validate_recipe`, not a local fork of it."""
    lowering = COMPILER_ROOT / "chemical" / "lowering.py"
    assert lowering.is_file(), "lowering.py is missing"
    text = lowering.read_text(encoding="utf-8")
    assert "validate_recipe" in text, "the lowerer must call B's validate_recipe before returning a recipe"
    assert "from cccp.calculation.recipes.validation import" in text, (
        "the lowerer must import validate_recipe from the public recipes.validation module"
    )
