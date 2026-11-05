"""Real net462 WinForms/WebView2 APP tests using only the FakeAcp fixture.

No real ACP service or scientific process is started.  The build always uses an
explicit official WebView2 nupkg; a missing compiler/package/runtime or an
unavailable Windows process sandbox is reported as NOT_VERIFIED, never PASS.
"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

import pytest

if sys.platform == "win32":
    import winreg

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "packaging" / "windows" / "build_app.py"
FAKE_SOURCE = ROOT / "tests" / "fixtures" / "acp2" / "windows_launcher" / "FakeAcp.cs"
WEBVIEW2_VERSION = "1.0.4314.35"
WEBVIEW2_SHA256 = "90778deb1b77e36292828b4b5833c9255c27533f40e0ddd55891ae718944edc4"
WEBVIEW2_URL = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.4314.35"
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

pytestmark = pytest.mark.skipif(
    sys.platform != "win32",
    reason="NOT_VERIFIED: Windows APP tests require Windows",
)


def _find_csc() -> Path | None:
    explicit = os.environ.get("CSC")
    if explicit and Path(explicit).is_file():
        return Path(explicit)
    for candidate in CSC_CANDIDATES:
        if candidate.is_file():
            return candidate
    return None


def _temp_root(prefix: str) -> Path:
    root = Path(tempfile.gettempdir()) / f"{prefix}-{uuid.uuid4().hex}"
    root.mkdir()
    return root


def _runtime_version() -> str | None:
    if sys.platform != "win32":
        return None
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


def _free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def _wait_pid(path: Path, timeout: float = 12.0) -> int:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            text = path.read_text(encoding="utf-8").strip()
            if text:
                return int(text)
        time.sleep(0.05)
    raise AssertionError(f"FakeAcp pid file was not written: {path}")


def _service_ready(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.0) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def _stop_service(pid_file: Path, port: int) -> None:
    if not pid_file.exists():
        return
    try:
        pid = int(pid_file.read_text(encoding="utf-8").strip())
    except (ValueError, OSError):
        return
    try:
        request = urllib.request.Request(f"http://127.0.0.1:{port}/__shutdown", method="POST")
        urllib.request.urlopen(request, timeout=1.0).close()
    except (OSError, urllib.error.URLError):
        pass
    subprocess.run(
        ["taskkill", "/PID", str(pid), "/F"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )


def _setup_case(fake_acp: Path, prefix: str) -> dict[str, object]:
    root = _temp_root(prefix)
    home = root / "home"
    home.mkdir()
    work = root / "work"
    work.mkdir()
    run_root = root / "run root"
    run_root.mkdir()
    local_app_data = root / "local appdata"
    local_app_data.mkdir()
    port = _free_port()
    profile = {
        "schema": "acp.launcher.profile.v1",
        "mode": "managed-local",
        "controller": f"http://127.0.0.1:{port}",
        "acpExecutable": str(fake_acp),
        "workingDirectory": str(work),
        "runRoot": str(run_root),
    }
    profile_path = home / "profiles" / "default.json"
    profile_path.parent.mkdir(parents=True)
    profile_path.write_text(json.dumps(profile), encoding="utf-8")
    pid_file = root / "fake.pid"
    spawn_log = root / "spawn.log"
    environment = dict(os.environ)
    environment.pop("ACP_PUBLIC_ORIGIN", None)
    environment.update(
        {
            "ACP_LAUNCHER_HOME": str(home),
            "ACP_FAKE_PID_FILE": str(pid_file),
            "ACP_FAKE_SPAWN_LOG": str(spawn_log),
            "LOCALAPPDATA": str(local_app_data),
        }
    )
    return {
        "root": root,
        "home": home,
        "port": port,
        "pid_file": pid_file,
        "spawn_log": spawn_log,
        "local_app_data": local_app_data,
        "env": environment,
    }


def _records(path: Path) -> list[dict[str, object]]:
    if not path.exists():
        return []
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            records.append(json.loads(line))
    return records


def _wait_record(
    path: Path,
    predicate,
    process: subprocess.Popen[bytes] | None = None,
    timeout: float = 90.0,
) -> dict[str, object]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = _records(path)
        for record in records:
            if predicate(record):
                return record
        failures = [row for row in records if row.get("state") == "failed"]
        if failures:
            raise AssertionError(f"APP failed before the expected status: {failures[-1]}")
        if process is not None and process.poll() is not None:
            raise AssertionError(
                f"APP exited {process.returncode} before the expected status: {records}"
            )
        time.sleep(0.1)
    raise AssertionError(f"APP status timeout; records={_records(path)}")


def _start_app(
    executable: Path,
    env: dict[str, str],
    running: list[subprocess.Popen[bytes]],
    *args: str,
) -> subprocess.Popen[bytes]:
    try:
        process = subprocess.Popen(
            [str(executable), *args],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except (PermissionError, OSError) as error:
        pytest.skip(f"NOT_VERIFIED: Windows APP process could not start in this sandbox: {error}")
    running.append(process)
    return process


@pytest.fixture(scope="session")
def app_build() -> dict[str, object]:
    if sys.platform != "win32":
        pytest.skip("NOT_VERIFIED: Windows APP tests require Windows")
    csc = _find_csc()
    if csc is None:
        pytest.skip("NOT_VERIFIED: csc.exe (or $env:CSC) is unavailable")
    root = _temp_root("acp-windows-app-build")
    configured = os.environ.get("ACP_WEBVIEW2_PACKAGE")
    package = Path(configured) if configured else root / "Microsoft.Web.WebView2.nupkg"
    if not package.exists():
        try:
            with urllib.request.urlopen(WEBVIEW2_URL, timeout=90) as response:
                package.write_bytes(response.read())
        except (OSError, urllib.error.URLError) as error:
            pytest.skip(f"NOT_VERIFIED: official WebView2 nupkg is unavailable: {error}")
    actual = hashlib.sha256(package.read_bytes()).hexdigest()
    assert actual == WEBVIEW2_SHA256, f"WebView2 package hash mismatch: {actual}"
    with zipfile.ZipFile(package) as archive:
        for entry in (
            "lib/net462/Microsoft.Web.WebView2.Core.dll",
            "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
            "runtimes/win-x64/native/WebView2Loader.dll",
        ):
            assert entry in archive.namelist()

    outputs = {}
    for name, hooked in (("production", False), ("hooked", True)):
        out = root / name
        command = [
            sys.executable,
            str(BUILD),
            "--out",
            str(out),
            "--csc",
            str(csc),
            "--webview2-package",
            str(package),
        ]
        if hooked:
            command.append("--test-hooks")
        completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)
        assert completed.returncode == 0, completed.stdout + completed.stderr
        outputs[name] = out
    return {
        "root": root,
        "csc": csc,
        "package": package,
        "production": outputs["production"],
        "hooked": outputs["hooked"],
    }


@pytest.fixture(scope="session")
def fake_acp(app_build: dict[str, object]) -> Path:
    root = _temp_root("acp-windows-app-fake")
    output = root / "FakeAcp.exe"
    completed = subprocess.run(
        [
            str(app_build["csc"]),
            "/nologo",
            "/target:exe",
            "/platform:anycpu",
            "/codepage:65001",
            f"/out:{output}",
            str(FAKE_SOURCE),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
    return output


@pytest.fixture
def running_apps():
    processes: list[subprocess.Popen[bytes]] = []
    yield processes
    for process in reversed(processes):
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=10)


@pytest.fixture
def fake_cases():
    cases: list[dict[str, object]] = []
    yield cases
    for case in reversed(cases):
        _stop_service(case["pid_file"], int(case["port"]))


def test_manifest_hashes_and_dependency_layout(app_build: dict[str, object]) -> None:
    out = Path(app_build["production"])
    manifest = json.loads((out / "AcpWorkbench.manifest.json").read_text(encoding="utf-8"))
    assert manifest["schema"] == "acp.windows.app.manifest.v1"
    assert manifest["product"] == "AcpWorkbench"
    assert manifest["defines"] == []
    assert manifest["compiler"]["framework"] == "net462"
    assert manifest["compiler"]["platform"] == "x64"
    assert manifest["webview2_sdk"]["version"] == WEBVIEW2_VERSION
    assert manifest["webview2_sdk"]["sha256"] == WEBVIEW2_SHA256
    required = {
        "AcpLauncher.exe",
        "AcpLauncher.manifest.json",
        "AcpWorkbench.exe",
        "Microsoft.Web.WebView2.Core.dll",
        "Microsoft.Web.WebView2.WinForms.dll",
        "runtimes/win-x64/native/WebView2Loader.dll",
    }
    rows = {row["path"]: row for row in manifest["files"]}
    assert required <= set(rows)
    actual_payload = {
        path.relative_to(out).as_posix()
        for path in out.rglob("*")
        if path.is_file() and path.name != "AcpWorkbench.manifest.json"
    }
    assert actual_payload == set(rows), "manifest must cover every payload file"
    for relative, row in rows.items():
        path = out / relative
        assert path.is_file(), relative
        assert hashlib.sha256(path.read_bytes()).hexdigest() == row["sha256"]
        assert path.stat().st_size == row["size_bytes"]
    assert not list(out.rglob("*.nupkg"))
    production = (out / "AcpWorkbench.exe").read_bytes()
    hooked = (Path(app_build["hooked"]) / "AcpWorkbench.exe").read_bytes()
    assert b"ACP_APP_TEST_STATUS_FILE" not in production
    assert b"ACP_APP_TEST_NAVIGATE" not in production
    assert "ACP_APP_TEST_STATUS_FILE".encode("utf-16-le") not in production
    assert "ACP_APP_TEST_STATUS_FILE".encode("utf-16-le") in hooked


def test_build_refuses_non_empty_output_and_bad_hash(app_build: dict[str, object]) -> None:
    root = Path(app_build["root"])
    non_empty = root / "non-empty"
    non_empty.mkdir()
    (non_empty / "stale.bin").write_bytes(b"x")
    command = [
        sys.executable,
        str(BUILD),
        "--out",
        str(non_empty),
        "--webview2-package",
        str(app_build["package"]),
    ]
    completed = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)
    assert completed.returncode != 0
    assert "must be empty" in completed.stdout + completed.stderr

    bad_package = root / "bad.nupkg"
    bad_package.write_bytes(b"not the pinned package")
    bad_out = root / "bad-package-out"
    bad_command = [
        sys.executable,
        str(BUILD),
        "--out",
        str(bad_out),
        "--webview2-package",
        str(bad_package),
    ]
    bad = subprocess.run(bad_command, cwd=ROOT, capture_output=True, text=True, check=False)
    assert bad.returncode != 0
    assert "SHA-256 mismatch" in bad.stdout + bad.stderr


def test_invalid_profile_is_rejected_before_ui(app_build: dict[str, object]) -> None:
    executable = Path(app_build["hooked"]) / "AcpWorkbench.exe"
    for args in (["--profile", "../bad"], ["--profile", "default", "--json"], ["--unknown"]):
        completed = subprocess.run(
            [str(executable), *args],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        assert completed.returncode == 2


def test_missing_launcher_is_a_structured_failure(
    app_build: dict[str, object],
    running_apps: list[subprocess.Popen[bytes]],
) -> None:
    root = _temp_root("acp-app-missing-launcher")
    status = root / "status.jsonl"
    env = dict(os.environ)
    env["ACP_APP_TEST_STATUS_FILE"] = str(status)
    env["ACP_LAUNCHER"] = str(root / "absent" / "AcpLauncher.exe")
    process = _start_app(Path(app_build["hooked"]) / "AcpWorkbench.exe", env, running_apps)
    record = _wait_record(status, lambda row: row.get("state") == "failed", process, timeout=20)
    assert record["error"]["code"] == "LAUNCHER_NOT_FOUND"


def test_runtime_detection_uses_webview2_api(
    app_build: dict[str, object],
    running_apps: list[subprocess.Popen[bytes]],
) -> None:
    root = _temp_root("acp-app-runtime-detect")
    home = root / "empty-home"
    home.mkdir()
    status = root / "status.jsonl"
    env = dict(os.environ)
    env["ACP_APP_TEST_STATUS_FILE"] = str(status)
    env["ACP_LAUNCHER"] = str(Path(app_build["hooked"]) / "AcpLauncher.exe")
    env["ACP_LAUNCHER_HOME"] = str(home)
    env["LOCALAPPDATA"] = str(root / "local")
    process = _start_app(Path(app_build["hooked"]) / "AcpWorkbench.exe", env, running_apps)
    failed = _wait_record(status, lambda row: row.get("state") == "failed", process, timeout=45)
    expected_runtime = _runtime_version()
    if expected_runtime is None:
        assert failed["error"]["code"] == "WEBVIEW2_RUNTIME_NOT_FOUND"
    else:
        assert failed["error"]["code"] == "PROFILE_NOT_FOUND"
        runtime_rows = [row for row in _records(status) if row.get("state") == "runtime"]
        assert runtime_rows and runtime_rows[-1]["runtimeVersion"] == expected_runtime


def test_real_webview2_loads_exact_workbench_and_backend_survives(
    app_build: dict[str, object],
    fake_acp: Path,
    running_apps: list[subprocess.Popen[bytes]],
    fake_cases: list[dict[str, object]],
) -> None:
    expected_runtime = _runtime_version()
    if expected_runtime is None:
        pytest.skip(
            "NOT_VERIFIED: WebView2 Runtime is not installed; APP shows the official install link"
        )
    case = _setup_case(fake_acp, "acp-app-webview-ready")
    fake_cases.append(case)
    status = Path(case["root"]) / "status.jsonl"
    env = dict(case["env"])
    env.update(
        {
            "ACP_LAUNCHER": str(Path(app_build["hooked"]) / "AcpLauncher.exe"),
            "ACP_APP_TEST_STATUS_FILE": str(status),
            "ACP_APP_TEST_CLOSE_AFTER_READY": "1",
        }
    )
    process = _start_app(
        Path(app_build["hooked"]) / "AcpWorkbench.exe",
        env,
        running_apps,
        "--profile",
        "default",
    )
    ready = _wait_record(status, lambda row: row.get("state") == "ready", process)
    expected_source = f"http://127.0.0.1:{case['port']}/"
    assert ready["source"] == expected_source
    assert ready["runtimeVersion"] == expected_runtime
    _wait_pid(case["pid_file"])
    assert _service_ready(int(case["port"]))
    assert Path(case["local_app_data"], "ACP", "app", "WebView2", "default").is_dir()
    process.wait(timeout=20)
    assert process.returncode == 0
    assert _service_ready(int(case["port"])), "closing the APP must not stop the backend"


def test_external_navigation_is_cancelled_without_network(
    app_build: dict[str, object],
    fake_acp: Path,
    running_apps: list[subprocess.Popen[bytes]],
    fake_cases: list[dict[str, object]],
) -> None:
    if _runtime_version() is None:
        pytest.skip("NOT_VERIFIED: WebView2 Runtime is required for the navigation test")
    case = _setup_case(fake_acp, "acp-app-webview-navigation")
    fake_cases.append(case)
    status = Path(case["root"]) / "status.jsonl"
    target = "https://example.invalid/not-acp"
    env = dict(case["env"])
    env.update(
        {
            "ACP_LAUNCHER": str(Path(app_build["hooked"]) / "AcpLauncher.exe"),
            "ACP_APP_TEST_STATUS_FILE": str(status),
            "ACP_APP_TEST_NAVIGATE": target,
            "ACP_APP_TEST_CLOSE_AFTER_NAVIGATION_BLOCKED": "1",
        }
    )
    process = _start_app(
        Path(app_build["hooked"]) / "AcpWorkbench.exe",
        env,
        running_apps,
        "--profile",
        "default",
    )
    blocked = _wait_record(status, lambda row: row.get("state") == "navigation_blocked", process)
    assert blocked["cancelledUri"] == target
    assert blocked["source"] == f"http://127.0.0.1:{case['port']}/"
    _wait_pid(case["pid_file"])
    process.wait(timeout=20)
    assert process.returncode == 0
    assert _service_ready(int(case["port"]))
