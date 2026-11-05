#!/usr/bin/env python3
"""Build the native Windows AcpWorkbench.exe without an SDK or implicit network.

The caller must download the pinned official Microsoft.Web.WebView2 nupkg and
pass it explicitly.  This script verifies its SHA-256, invokes the existing
``packaging/windows/build.py`` for AcpLauncher.exe, compiles the C# 5 / net462
WinForms shell with the .NET Framework compiler, copies the two managed
WebView2 DLLs and win-x64 loader, and writes SHA-256 facts for every payload
file.  Generated binaries and packages are never source-tree artifacts.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import re
import subprocess
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

WEBVIEW2_VERSION = "1.0.4314.35"
WEBVIEW2_URL = (
    "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/"
    + WEBVIEW2_VERSION
)
WEBVIEW2_SHA256 = "90778deb1b77e36292828b4b5833c9255c27533f40e0ddd55891ae718944edc4"
SCHEMA = "acp.windows.app.manifest.v1"
CORE_ENTRY = "lib/net462/Microsoft.Web.WebView2.Core.dll"
WINFORMS_ENTRY = "lib/net462/Microsoft.Web.WebView2.WinForms.dll"
LOADER_ENTRY = "runtimes/win-x64/native/WebView2Loader.dll"
REQUIRED_ENTRIES = (CORE_ENTRY, WINFORMS_ENTRY, LOADER_ENTRY)

HERE = Path(__file__).resolve().parent
LAUNCHER_BUILD = HERE / "build.py"


def _load_launcher_builder():
    spec = importlib.util.spec_from_file_location("acp_windows_launcher_builder", LAUNCHER_BUILD)
    if spec is None or spec.loader is None:
        raise SystemExit(f"could not load {LAUNCHER_BUILD}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _package_entries(package: Path) -> dict[str, bytes]:
    if not package.is_file():
        raise SystemExit(f"--webview2-package is not a file: {package}")
    actual = _sha256(package)
    if actual != WEBVIEW2_SHA256:
        raise SystemExit(
            "WebView2 package SHA-256 mismatch: "
            f"expected {WEBVIEW2_SHA256}, got {actual}"
        )
    try:
        with zipfile.ZipFile(package) as archive:
            names = set(archive.namelist())
            missing = [entry for entry in REQUIRED_ENTRIES if entry not in names]
            if missing:
                raise SystemExit("WebView2 package is missing: " + ", ".join(missing))
            nuspec = archive.read("Microsoft.Web.WebView2.nuspec").decode("utf-8")
            match = re.search(r"<version>([^<]+)</version>", nuspec)
            if not match or match.group(1) != WEBVIEW2_VERSION:
                raise SystemExit(
                    f"WebView2 nuspec version must be {WEBVIEW2_VERSION}"
                )
            return {entry: archive.read(entry) for entry in REQUIRED_ENTRIES}
    except zipfile.BadZipFile as error:
        raise SystemExit(f"invalid WebView2 nupkg: {error}") from error


def _compile_app(root: Path, out: Path, csc: Path, entries: dict[str, bytes], test_hooks: bool) -> Path:
    source_dir = HERE / "app"
    sources = sorted(source_dir.glob("*.cs"))
    if not sources:
        raise SystemExit(f"no APP sources found under {source_dir}")
    executable = out / "AcpWorkbench.exe"
    command = [
        str(csc),
        "/nologo",
        "/target:winexe",
        "/platform:x64",
        "/langversion:5",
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
        f"/reference:{out / 'Microsoft.Web.WebView2.Core.dll'}",
        f"/reference:{out / 'Microsoft.Web.WebView2.WinForms.dll'}",
    ]
    if test_hooks:
        command.append("/define:ACP_APP_TEST_HOOKS")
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
        raise SystemExit(f"AcpWorkbench csc failed with exit code {completed.returncode}:\n{detail}")
    if not executable.is_file():
        raise SystemExit("csc reported success but AcpWorkbench.exe is missing")
    return executable


def _write_manifest(
    root: Path,
    out: Path,
    csc: Path,
    package: Path,
    test_hooks: bool,
    version: str,
) -> Path:
    manifest_path = out / "AcpWorkbench.manifest.json"
    files = []
    for path in sorted(out.rglob("*")):
        if not path.is_file() or path == manifest_path:
            continue
        files.append(
            {
                "path": path.relative_to(out).as_posix(),
                "sha256": _sha256(path),
                "size_bytes": path.stat().st_size,
            }
        )
    sources = []
    for path in sorted((HERE / "app").glob("*.cs")):
        sources.append(
            {
                "path": path.relative_to(root).as_posix(),
                "sha256": _sha256(path),
                "size_bytes": path.stat().st_size,
            }
        )
    manifest = {
        "schema": SCHEMA,
        "product": "AcpWorkbench",
        "version": version,
        "version_source": "src/cccp/version.py",
        "built_at_utc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "compiler": {
            "path": str(csc),
            "target": "winexe",
            "platform": "x64",
            "language": "C# 5",
            "framework": "net462",
        },
        "webview2_sdk": {
            "package": "Microsoft.Web.WebView2",
            "version": WEBVIEW2_VERSION,
            "url": WEBVIEW2_URL,
            "sha256": WEBVIEW2_SHA256,
            "input_package": str(package),
        },
        "defines": ["ACP_APP_TEST_HOOKS"] if test_hooks else [],
        "build_script": {
            "path": Path(__file__).resolve().relative_to(root).as_posix(),
            "sha256": _sha256(Path(__file__).resolve()),
        },
        "sources": sources,
        "files": files,
    }
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return manifest_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="empty output directory")
    parser.add_argument("--csc", default=None, help="explicit .NET Framework csc.exe")
    parser.add_argument(
        "--webview2-package",
        required=True,
        help="already-downloaded pinned Microsoft.Web.WebView2 nupkg; never downloaded by this build",
    )
    parser.add_argument(
        "--test-hooks",
        action="store_true",
        help="compile ACP_APP_TEST_HOOKS into a test-only EXE",
    )
    args = parser.parse_args(argv)

    builder = _load_launcher_builder()
    root = builder.repository_root()
    out = Path(args.out).expanduser().resolve()
    package = Path(args.webview2_package).expanduser().resolve()
    builder.prepare_output(out)
    csc = builder.find_csc(args.csc)
    entries = _package_entries(package)

    launcher_command = [
        sys.executable,
        str(LAUNCHER_BUILD),
        "--out",
        str(out),
        "--csc",
        str(csc),
    ]
    completed = subprocess.run(
        launcher_command,
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0:
        detail = (completed.stdout or "") + (completed.stderr or "")
        raise SystemExit(f"existing launcher build failed:\n{detail}")
    if not (out / "AcpLauncher.exe").is_file():
        raise SystemExit("existing launcher build did not produce AcpLauncher.exe")

    (out / "Microsoft.Web.WebView2.Core.dll").write_bytes(entries[CORE_ENTRY])
    (out / "Microsoft.Web.WebView2.WinForms.dll").write_bytes(entries[WINFORMS_ENTRY])
    loader = out / "runtimes" / "win-x64" / "native" / "WebView2Loader.dll"
    loader.parent.mkdir(parents=True)
    loader.write_bytes(entries[LOADER_ENTRY])
    executable = _compile_app(root, out, csc, entries, args.test_hooks)
    version = builder.release_version(root)
    manifest = _write_manifest(root, out, csc, package, args.test_hooks, version)
    print(
        json.dumps(
            {
                "exe": str(executable),
                "launcher": str(out / "AcpLauncher.exe"),
                "manifest": str(manifest),
                "version": version,
                "webview2_version": WEBVIEW2_VERSION,
                "webview2_sha256": WEBVIEW2_SHA256,
                "test_hooks": args.test_hooks,
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
