#!/usr/bin/env python3
"""Three-state acceptance probe for the Windows AcpLauncher.exe.

It compiles the production launcher with the .NET Framework compiler, verifies
the acp.windows.manifest.v1 facts, and executes a no-spawn ``status --json``
probe.  On a non-Windows host or without csc.exe the result is NOT_VERIFIED,
never PASS.  Optional ``--run-tests`` runs the isolated launcher pytest file.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

SCHEMA = "acp.windows.launcher.acceptance.v1"
ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "packaging" / "windows" / "build.py"
TESTS = ROOT / "tests" / "test_acp2_windows_launcher.py"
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


def _emit(report: dict[str, object], output: str | None) -> int:
    text = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
    sys.stdout.write(text)
    if output:
        Path(output).write_text(text, encoding="utf-8")
    status = report["status"]
    return 0 if status == "PASS" else 1 if status == "FAIL" else 2


def _base_report(status: str, reason: str | None = None) -> dict[str, object]:
    report: dict[str, object] = {
        "schema": SCHEMA,
        "status": status,
        "facts": {
            "platform": sys.platform,
            "csc": None,
            "exe": None,
            "manifest": None,
            "version": None,
            "status_probe": None,
            "pytest": None,
        },
        "reason": reason,
        "commands": [],
    }
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", default=None, help="write this JSON report here")
    parser.add_argument(
        "--run-tests",
        action="store_true",
        help="run tests/test_acp2_windows_launcher.py after the build probe",
    )
    args = parser.parse_args(argv)

    report = _base_report("NOT_VERIFIED")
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

    out = Path(tempfile.gettempdir()) / f"acp-launcher-acceptance-{uuid.uuid4().hex}"
    command = [sys.executable, str(BUILD), "--out", str(out), "--csc", str(csc)]
    report["commands"].append(command)
    build = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)
    if build.returncode != 0:
        report["status"] = "FAIL"
        report["reason"] = "build failed: " + (build.stdout + build.stderr).strip()
        return _emit(report, args.output)

    executable = out / "AcpLauncher.exe"
    manifest_path = out / "AcpLauncher.manifest.json"
    facts["exe"] = str(executable)
    facts["manifest"] = str(manifest_path)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    facts["version"] = manifest.get("version")
    if manifest.get("schema") != "acp.windows.manifest.v1" or not executable.is_file():
        report["status"] = "FAIL"
        report["reason"] = "manifest or executable missing required facts"
        return _emit(report, args.output)

    home = out / "home"
    home.mkdir()
    environment = dict(os.environ)
    environment["ACP_LAUNCHER_HOME"] = str(home)
    probe_command = [str(executable), "status", "--profile", "default", "--json"]
    report["commands"].append(probe_command)
    probe = subprocess.run(
        probe_command,
        cwd=ROOT,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    try:
        payload = json.loads(probe.stdout)
    except json.JSONDecodeError:
        report["status"] = "FAIL"
        report["reason"] = "status probe did not emit one JSON object"
        return _emit(report, args.output)
    facts["status_probe"] = {
        "exit": probe.returncode,
        "schema": payload.get("schema"),
        "ok": payload.get("ok"),
        "error": (payload.get("error") or {}).get("code"),
    }
    if (
        probe.returncode != 3
        or payload.get("schema") != "acp.launcher.result.v1"
        or (payload.get("error") or {}).get("code") != "PROFILE_NOT_FOUND"
    ):
        report["status"] = "FAIL"
        report["reason"] = "status probe did not return the structured PROFILE_NOT_FOUND result"
        return _emit(report, args.output)

    if args.run_tests:
        test_command = [
            sys.executable,
            "-m",
            "pytest",
            str(TESTS),
            "-q",
            "-p",
            "no:cacheprovider",
        ]
        report["commands"].append(test_command)
        test_environment = dict(os.environ)
        test_environment["PYTHONPATH"] = str(ROOT / "src")
        tests = subprocess.run(
            test_command,
            cwd=ROOT,
            env=test_environment,
            capture_output=True,
            text=True,
            check=False,
            timeout=1800,
        )
        facts["pytest"] = {
            "exit": tests.returncode,
            "tail": (tests.stdout + tests.stderr).strip().splitlines()[-12:],
        }
        if tests.returncode != 0:
            report["status"] = "FAIL"
            report["reason"] = "isolated launcher tests failed"
            return _emit(report, args.output)

    report["status"] = "PASS"
    report["reason"] = "production EXE built; manifest verified; no-spawn status probe passed"
    return _emit(report, args.output)


if __name__ == "__main__":
    raise SystemExit(main())
