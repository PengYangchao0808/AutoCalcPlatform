#!/usr/bin/env python3
"""Three-state build/runtime acceptance for the native Windows AcpWorkbench.

The APP build itself never downloads anything.  This probe may fetch the pinned
official nupkg explicitly when --webview2-package is not supplied.  --run-tests
also exercises FakeAcp and real WebView2 navigation; sandbox/runtime failures
remain NOT_VERIFIED rather than being promoted to PASS.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "packaging" / "windows" / "build_app.py"
TESTS = ROOT / "tests" / "test_acp2_windows_app.py"
SCHEMA = "acp.windows.app.acceptance.v1"
WEBVIEW2_URL = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.4314.35"
WEBVIEW2_SHA256 = "90778deb1b77e36292828b4b5833c9255c27533f40e0ddd55891ae718944edc4"
RUNTIME_GUID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
CSC_CANDIDATES = (
    Path(os.environ.get("WINDIR", r"C:\Windows"))
    / "Microsoft.NET"
    / "Framework64"
    / "v4.0.30319"
    / "csc.exe",
    Path(os.environ.get("WINDIR", r"C:\Windows"))
    / "Microsoft.NET"
    / "Framework"
    / "v4.0.30319"
    / "csc.exe",
)


def _find_csc() -> Path | None:
    explicit = os.environ.get("CSC")
    if explicit and Path(explicit).is_file():
        return Path(explicit)
    for candidate in CSC_CANDIDATES:
        if candidate.is_file():
            return candidate
    return None


def _runtime_version() -> str | None:
    if sys.platform != "win32":
        return None
    import winreg

    relative = "SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\" + RUNTIME_GUID
    views = (
        (winreg.HKEY_LOCAL_MACHINE, winreg.KEY_WOW64_32KEY),
        (winreg.HKEY_CURRENT_USER, 0),
        (winreg.HKEY_LOCAL_MACHINE, winreg.KEY_WOW64_64KEY),
    )
    for hive, view in views:
        try:
            with winreg.OpenKey(hive, relative, 0, winreg.KEY_READ | view) as key:
                value, _ = winreg.QueryValueEx(key, "pv")
                if value:
                    return str(value)
        except OSError:
            continue
    return None


def _emit(report: dict[str, object], output: str | None) -> int:
    text = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
    sys.stdout.write(text)
    if output:
        Path(output).write_text(text, encoding="utf-8")
    status = report["status"]
    return 0 if status == "PASS" else 1 if status == "FAIL" else 2


def _sandboxed(text: str) -> bool:
    return any(token in text for token in ("EPERM", "file access denied", "拒绝访问"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--webview2-package", default=None)
    parser.add_argument("--run-tests", action="store_true")
    parser.add_argument("--output", default=None)
    args = parser.parse_args(argv)

    report: dict[str, object] = {
        "schema": SCHEMA,
        "status": "NOT_VERIFIED",
        "reason": None,
        "facts": {
            "platform": sys.platform,
            "csc": None,
            "package_sha256": None,
            "runtime_version": None,
            "manifest": None,
            "pytest": None,
        },
        "commands": [],
    }
    facts = report["facts"]
    assert isinstance(facts, dict)
    if sys.platform != "win32":
        report["reason"] = "NOT_VERIFIED: Windows is required"
        return _emit(report, args.output)
    csc = _find_csc()
    if csc is None:
        report["reason"] = "NOT_VERIFIED: csc.exe (or $env:CSC) is unavailable"
        return _emit(report, args.output)
    facts["csc"] = str(csc)

    root = Path(tempfile.gettempdir()) / f"acp-app-acceptance-{uuid.uuid4().hex}"
    root.mkdir()
    package = (
        Path(args.webview2_package).expanduser().resolve()
        if args.webview2_package
        else root / "Microsoft.Web.WebView2.nupkg"
    )
    if not package.exists():
        try:
            with urllib.request.urlopen(WEBVIEW2_URL, timeout=90) as response:
                package.write_bytes(response.read())
        except (OSError, urllib.error.URLError) as error:
            report["reason"] = f"NOT_VERIFIED: official WebView2 package download failed: {error}"
            return _emit(report, args.output)
    package_hash = hashlib.sha256(package.read_bytes()).hexdigest()
    facts["package_sha256"] = package_hash
    if package_hash != WEBVIEW2_SHA256:
        report["status"] = "FAIL"
        report["reason"] = "WebView2 package SHA-256 mismatch"
        return _emit(report, args.output)

    out = root / "out"
    build_command = [
        sys.executable,
        str(BUILD),
        "--out",
        str(out),
        "--csc",
        str(csc),
        "--webview2-package",
        str(package),
    ]
    report["commands"].append(build_command)
    build = subprocess.run(build_command, cwd=ROOT, capture_output=True, text=True, check=False)
    if build.returncode != 0:
        detail = build.stdout + build.stderr
        report["status"] = "NOT_VERIFIED" if _sandboxed(detail) else "FAIL"
        report["reason"] = "build failed: " + detail.strip()
        return _emit(report, args.output)

    manifest_path = out / "AcpWorkbench.manifest.json"
    facts["manifest"] = str(manifest_path)
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert manifest["schema"] == "acp.windows.app.manifest.v1"
        rows = {row["path"]: row for row in manifest["files"]}
        for relative, row in rows.items():
            path = out / relative
            assert path.is_file()
            assert hashlib.sha256(path.read_bytes()).hexdigest() == row["sha256"]
        for required in (
            "AcpLauncher.exe",
            "AcpWorkbench.exe",
            "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.WinForms.dll",
            "runtimes/win-x64/native/WebView2Loader.dll",
        ):
            assert required in rows
    except (OSError, KeyError, AssertionError, json.JSONDecodeError) as error:
        report["status"] = "FAIL"
        report["reason"] = f"manifest verification failed: {error}"
        return _emit(report, args.output)

    runtime = _runtime_version()
    facts["runtime_version"] = runtime
    if runtime is None:
        report["reason"] = (
            "NOT_VERIFIED: WebView2 Runtime is absent; real navigation was not run. "
            "Official install: https://developer.microsoft.com/microsoft-edge/webview2/consumer/"
        )
        return _emit(report, args.output)

    if args.run_tests:
        junit = root / "pytest.xml"
        command = [
            sys.executable,
            "-m",
            "pytest",
            str(TESTS),
            "-q",
            "-p",
            "no:cacheprovider",
            f"--junitxml={junit}",
        ]
        report["commands"].append(command)
        env = dict(os.environ)
        env["PYTHONPATH"] = str(ROOT / "src")
        env["ACP_WEBVIEW2_PACKAGE"] = str(package)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        completed = subprocess.run(
            command,
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            check=False,
            timeout=1800,
        )
        detail = completed.stdout + completed.stderr
        junit_root = ET.parse(junit).getroot() if junit.exists() else None
        suite = (
            junit_root
            if junit_root is not None and junit_root.tag == "testsuite"
            else (junit_root.find("testsuite") if junit_root is not None else None)
        )
        skipped = int(suite.attrib.get("skipped", "0")) if suite is not None else 0
        tests = int(suite.attrib.get("tests", "0")) if suite is not None else 0
        facts["pytest"] = {
            "exit": completed.returncode,
            "tests": tests,
            "skipped": skipped,
            "tail": detail.strip().splitlines()[-16:],
        }
        if completed.returncode != 0:
            if "WEBVIEW2_INIT_FAILED" in detail and "E_UNEXPECTED" in detail:
                report["status"] = "NOT_VERIFIED"
                report["reason"] = (
                    "NOT_VERIFIED: WebView2 EnsureCoreWebView2Async returned E_UNEXPECTED "
                    "in this process sandbox; rerun the real navigation tests "
                    "in an unrestricted Windows host"
                )
            else:
                report["status"] = "FAIL"
                report["reason"] = "isolated Windows APP tests failed"
            return _emit(report, args.output)
        if skipped:
            report["status"] = "NOT_VERIFIED"
            report["reason"] = f"NOT_VERIFIED: {skipped} APP tests were skipped"
            return _emit(report, args.output)

    report["status"] = "PASS"
    report["reason"] = (
        "production APP built; all payload hashes and WebView2 runtime verified; "
        + ("FakeAcp/WebView2 tests passed" if args.run_tests else "navigation tests not requested")
    )
    return _emit(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
