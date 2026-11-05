#!/usr/bin/env python3
"""Build the dependency-free Windows AcpLauncher.exe with the .NET Framework compiler.

This is the verifiable first version on machines that do not have a dotnet SDK.
It reads the product version from ``src/cccp/version.py`` (never copies it),
requires an empty output directory, and writes an ``AcpLauncher.manifest.json``
with SHA-256 facts for every C# source file and the produced executable.

No generated binary is committed to the repository.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = "acp.windows.manifest.v1"
PRODUCT = "AcpLauncher"
WINDOWS_FRAMEWORK_CSC = (
    Path(os.environ.get("WINDIR", r"C:\Windows"))
    / "Microsoft.NET"
    / "Framework64"
    / "v4.0.30319"
    / "csc.exe"
)
WINDOWS_FRAMEWORK_CSC_X86 = (
    Path(os.environ.get("WINDIR", r"C:\Windows"))
    / "Microsoft.NET"
    / "Framework"
    / "v4.0.30319"
    / "csc.exe"
)


def repository_root() -> Path:
    return Path(__file__).resolve().parents[2]


def release_version(root: Path) -> str:
    version_file = root / "src" / "cccp" / "version.py"
    text = version_file.read_text(encoding="utf-8")
    match = re.search(r'^__version__\s*=\s*"([^"]+)"', text, re.MULTILINE)
    if not match:
        raise SystemExit(f"could not read __version__ from {version_file}")
    return match.group(1)


def find_csc(explicit: str | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    env_csc = os.environ.get("CSC")
    if env_csc:
        candidates.append(Path(env_csc))
    located = shutil.which("csc")
    if located:
        candidates.append(Path(located))
    candidates.extend((WINDOWS_FRAMEWORK_CSC, WINDOWS_FRAMEWORK_CSC_X86))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise SystemExit(
        "csc.exe was not found. Install the .NET Framework compiler or set CSC "
        "to csc.exe (this builder intentionally has no NuGet/SDK dependency)."
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def prepare_output(out: Path) -> None:
    if out.exists():
        if not out.is_dir():
            raise SystemExit(f"--out is not a directory: {out}")
        if any(out.iterdir()):
            raise SystemExit(
                "--out must be empty so stale launcher artifacts cannot enter the manifest"
            )
    else:
        out.mkdir(parents=True)


def compile_launcher(
    root: Path,
    out: Path,
    csc: Path,
    defines: list[str],
) -> Path:
    source_dir = root / "packaging" / "windows" / "src"
    sources = sorted(source_dir.glob("*.cs"))
    if not sources:
        raise SystemExit(f"no C# sources found under {source_dir}")

    executable = out / "AcpLauncher.exe"
    command = [
        str(csc),
        "/nologo",
        "/target:winexe",
        "/platform:anycpu",
        "/optimize+",
        "/codepage:65001",
        "/utf8output",
        "/warn:4",
        f"/out:{executable}",
        "/reference:System.dll",
        "/reference:System.Core.dll",
        "/reference:System.Drawing.dll",
        "/reference:System.Windows.Forms.dll",
        "/reference:System.Web.Extensions.dll",
    ]
    for define in defines:
        command.append(f"/define:{define}")
    command.extend(str(source) for source in sources)

    completed = subprocess.run(
        command,
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0:
        detail = (completed.stdout or "") + (completed.stderr or "")
        raise SystemExit(f"csc failed with exit code {completed.returncode}:\n{detail}")
    if not executable.is_file():
        raise SystemExit("csc reported success but AcpLauncher.exe is missing")
    return executable


def write_manifest(
    root: Path,
    out: Path,
    executable: Path,
    version: str,
    csc: Path,
    defines: list[str],
) -> Path:
    source_dir = root / "packaging" / "windows" / "src"
    sources = []
    for source in sorted(source_dir.glob("*.cs")):
        sources.append(
            {
                "path": source.relative_to(root).as_posix(),
                "sha256": sha256_file(source),
                "size_bytes": source.stat().st_size,
            }
        )
    build_script = Path(__file__).resolve()
    manifest = {
        "schema": SCHEMA,
        "product": PRODUCT,
        "version": version,
        "version_source": "src/cccp/version.py",
        "built_at_utc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "compiler": {
            "path": str(csc),
            "target": "winexe",
            "framework": ".NET Framework 4.x",
        },
        "defines": list(defines),
        "build_script": {
            "path": build_script.relative_to(root).as_posix(),
            "sha256": sha256_file(build_script),
        },
        "sources": sources,
        "executable": {
            "path": executable.relative_to(root).as_posix()
            if executable.is_relative_to(root)
            else str(executable),
            "sha256": sha256_file(executable),
            "size_bytes": executable.stat().st_size,
        },
    }
    manifest_path = out / "AcpLauncher.manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return manifest_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="empty output directory")
    parser.add_argument("--csc", default=None, help="explicit path to csc.exe")
    parser.add_argument(
        "--define",
        action="append",
        default=[],
        help="conditional compilation symbol (repeatable); tests use ACP_LAUNCHER_TEST_HOOKS",
    )
    args = parser.parse_args(argv)

    root = repository_root()
    out = Path(args.out).expanduser().resolve()
    prepare_output(out)
    csc = find_csc(args.csc)
    version = release_version(root)
    executable = compile_launcher(root, out, csc, list(args.define))
    manifest = write_manifest(root, out, executable, version, csc, list(args.define))
    print(
        json.dumps(
            {
                "exe": str(executable),
                "manifest": str(manifest),
                "version": version,
                "defines": list(args.define),
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
