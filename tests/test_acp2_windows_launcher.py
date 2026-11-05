"""Windows AcpLauncher production build and isolated lifecycle tests.

These tests exercise the real C# executable built with the .NET Framework
compiler on this machine (no dotnet SDK, no NuGet).  The fake ACP process is a
test fixture compiled from ``tests/fixtures/acp2/windows_launcher/FakeAcp.cs``;
it is never the real ACP service and performs no scientific work.
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BUILD_SCRIPT = ROOT / "packaging" / "windows" / "build.py"
FAKE_SOURCE = ROOT / "tests" / "fixtures" / "acp2" / "windows_launcher" / "FakeAcp.cs"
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
    reason="NOT_VERIFIED: Windows AcpLauncher tests require Windows",
)


def _find_csc() -> Path | None:
    explicit = os.environ.get("CSC")
    if explicit and Path(explicit).is_file():
        return Path(explicit)
    for candidate in CSC_CANDIDATES:
        if candidate.is_file():
            return candidate
    return None


def _find_node() -> Path | None:
    explicit = os.environ.get("ACP_TEST_NODE")
    if explicit and Path(explicit).is_file():
        return Path(explicit)
    located = shutil.which("node")
    if located:
        return Path(located)
    return None


def _node_can_spawn_with_pipes(node: Path, env: dict[str, str]) -> tuple[bool, str]:
    """The live handler uses execFile with captured stdio.  Some Windows
    sandboxes reject Node's pipe creation with EPERM; that is an environment
    limitation, so the live test must record NOT_VERIFIED rather than fail."""
    probe = (
        "const {execFile}=require('node:child_process');"
        "try { execFile(process.env.ComSpec,['/c','exit','0'],"
        "{encoding:'utf8'},()=>process.exit(0)); } "
        "catch (error) { process.stderr.write(String(error&&error.code)); process.exit(17); }"
    )
    completed = subprocess.run(
        [str(node), "-e", probe],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    if completed.returncode == 0:
        return True, ""
    detail = (completed.stderr or completed.stdout).strip()
    return False, detail or f"node exited {completed.returncode}"


def _temp_root(prefix: str) -> Path:
    # tempfile.mkdtemp creates a owner-only directory that some Windows
    # sandboxes cannot extend; an explicit child directory is portable enough.
    root = Path(tempfile.gettempdir()) / f"{prefix}-{uuid.uuid4().hex}"
    root.mkdir()
    return root


def _free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def _run_launcher(
    executable: Path,
    args: list[str],
    env: dict[str, str],
    timeout: float = 40.0,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [str(executable), *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def _json_output(result: subprocess.CompletedProcess[str]) -> dict[str, object]:
    payload = json.loads(result.stdout)
    assert isinstance(payload, dict)
    assert payload["schema"] == "acp.launcher.result.v1"
    return payload


def _wait_pid(path: Path, timeout: float = 8.0) -> int:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            text = path.read_text(encoding="utf-8").strip()
            if text:
                return int(text)
        time.sleep(0.05)
    raise AssertionError(f"fake ACP pid file was not written: {path}")


def _spawn_count(path: Path) -> int:
    if not path.exists():
        return 0
    return len([line for line in path.read_text(encoding="utf-8").splitlines() if line.strip()])


def _service_ready(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.0) as response:
            return response.status == 200
    except (OSError, urllib.error.URLError):
        return False


def _port_open(port: int) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(0.2)
    try:
        sock.connect(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def _stop_service(pid: int, port: int) -> None:
    """Stop a fixture backend precisely, even where taskkill is sandbox-denied."""
    if not pid:
        return
    deadline = time.monotonic() + 6.0
    while time.monotonic() < deadline:
        if _port_open(port):
            break
        time.sleep(0.05)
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
    time.sleep(0.2)


def _wait_tcp(port: int, timeout: float = 8.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(0.2)
        try:
            sock.connect(("127.0.0.1", port))
            return
        except OSError:
            time.sleep(0.05)
        finally:
            sock.close()
    raise AssertionError(f"fake ACP did not listen on port {port}")


@pytest.fixture(scope="session")
def launcher_build() -> dict[str, object]:
    if sys.platform != "win32":
        pytest.skip("NOT_VERIFIED: Windows AcpLauncher tests require Windows")
    csc = _find_csc()
    if csc is None:
        pytest.skip(
            "NOT_VERIFIED: csc.exe (or $env:CSC) is unavailable; cannot build AcpLauncher.exe"
        )
    root = _temp_root("acp-launcher-build")
    production_out = root / "production"
    hooked_out = root / "hooked"
    for out, defines in ((production_out, []), (hooked_out, ["ACP_LAUNCHER_TEST_HOOKS"])):
        command = [sys.executable, str(BUILD_SCRIPT), "--out", str(out)]
        for define in defines:
            command.extend(["--define", define])
        completed = subprocess.run(
            command,
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        assert completed.returncode == 0, completed.stdout + completed.stderr
    return {
        "csc": csc,
        "root": root,
        "production": production_out / "AcpLauncher.exe",
        "hooked": hooked_out / "AcpLauncher.exe",
        "production_manifest": production_out / "AcpLauncher.manifest.json",
        "hooked_manifest": hooked_out / "AcpLauncher.manifest.json",
    }


@pytest.fixture(scope="session")
def fake_acp(launcher_build: dict[str, object]) -> Path:
    root = _temp_root("acp-launcher-fake")
    output = root / "FakeAcp.exe"
    completed = subprocess.run(
        [
            str(launcher_build["csc"]),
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
def cleanup_pids() -> list[tuple[int, int]]:
    services: list[tuple[int, int]] = []
    yield services
    for pid, port in reversed(services):
        _stop_service(pid, port)


def _environment(
    home: Path,
    pid_file: Path,
    spawn_log: Path,
    **extra: str,
) -> dict[str, str]:
    environment = dict(os.environ)
    environment.update(
        {
            "ACP_LAUNCHER_HOME": str(home),
            "ACP_FAKE_PID_FILE": str(pid_file),
            "ACP_FAKE_SPAWN_LOG": str(spawn_log),
        }
    )
    environment.update(extra)
    return environment


def _write_profile(
    home: Path,
    profile_id: str,
    *,
    fake_acp: Path,
    work: Path,
    run_root: Path,
    controller: str,
    mode: str = "managed-local",
) -> None:
    profile = {
        "schema": "acp.launcher.profile.v1",
        "mode": mode,
        "controller": controller,
        "acpExecutable": str(fake_acp),
        "workingDirectory": str(work),
        "runRoot": str(run_root),
    }
    path = home / "profiles" / f"{profile_id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(profile, ensure_ascii=False), encoding="utf-8")


def _start_fake(
    fake_acp: Path,
    *,
    port: int,
    run_root: Path,
    env: dict[str, str],
    mode: str = "normal",
    extra_env: dict[str, str] | None = None,
) -> subprocess.Popen[bytes]:
    child_env = dict(env)
    child_env["ACP_FAKE_MODE"] = mode
    if extra_env:
        child_env.update(extra_env)
    process = subprocess.Popen(
        [
            str(fake_acp),
            "run",
            "serve",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--run-root",
            str(run_root),
            "--no-browser",
        ],
        env=child_env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    _wait_tcp(port)
    return process


def _setup(
    fake_acp: Path,
    *,
    profile_id: str = "default",
    controller_port: int | None = None,
    run_root: Path | None = None,
    mode: str = "managed-local",
    prefix: str = "acp-launcher-case",
) -> dict[str, object]:
    root = _temp_root(prefix)
    home = root / "home"
    home.mkdir()
    work = root / "work"
    work.mkdir()
    run = run_root or (root / "run root")
    run.mkdir(parents=True, exist_ok=True)
    port = controller_port or _free_port()
    pid_file = root / "fake.pid"
    spawn_log = root / "spawn.log"
    _write_profile(
        home,
        profile_id,
        fake_acp=fake_acp,
        work=work,
        run_root=run,
        controller=f"http://127.0.0.1:{port}",
        mode=mode,
    )
    return {
        "root": root,
        "home": home,
        "work": work,
        "run_root": run,
        "port": port,
        "pid_file": pid_file,
        "spawn_log": spawn_log,
        "env": _environment(home, pid_file, spawn_log),
    }


def _register_started_pid(case: dict[str, object], pids: list[tuple[int, int]]) -> int:
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    pids.append((pid, int(case["port"])))
    return pid


def test_build_manifest_has_version_and_hashes(launcher_build: dict[str, object]) -> None:
    manifest = json.loads(Path(launcher_build["production_manifest"]).read_text(encoding="utf-8"))
    assert manifest["schema"] == "acp.windows.manifest.v1"
    assert manifest["product"] == "AcpLauncher"
    version_text = (ROOT / "src" / "cccp" / "version.py").read_text(encoding="utf-8")
    expected_version = version_text.split('__version__ = "', 1)[1].split('"', 1)[0]
    assert manifest["version"] == expected_version
    assert manifest["version_source"] == "src/cccp/version.py"
    assert manifest["defines"] == []
    assert manifest["sources"]
    for source in manifest["sources"]:
        path = ROOT / source["path"]
        assert path.is_file()
        assert len(source["sha256"]) == 64
    executable = Path(launcher_build["production"])
    assert executable.is_file()
    assert manifest["executable"]["sha256"]
    assert "ACP_LAUNCHER_TEST_HOOKS" not in json.dumps(manifest)


def test_build_refuses_non_empty_output(launcher_build: dict[str, object]) -> None:
    out = Path(launcher_build["root"]) / "non-empty"
    out.mkdir()
    (out / "stale.bin").write_bytes(b"x")
    completed = subprocess.run(
        [sys.executable, str(BUILD_SCRIPT), "--out", str(out)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode != 0
    assert "must be empty" in (completed.stdout + completed.stderr)


def test_cold_start_json_lifecycle(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp)
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 0
    assert payload["ok"] is True
    backend = payload["backend"]
    assert backend["state"] == "ready"
    assert backend["action"] == "started"
    assert backend["url"] == f"http://127.0.0.1:{case['port']}"
    assert backend["workbenchUrl"].endswith("/")
    assert backend["version"] == "0.3.0-fake"
    assert payload["browser"] == {"state": "skipped", "reason": "no_browser"}

    _register_started_pid(case, cleanup_pids)
    assert _service_ready(int(case["port"])), "launcher exited but the backend was not left running"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_hot_reuse_does_not_spawn_again(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp)
    executable = Path(launcher_build["production"])
    first = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    assert first.returncode == 0
    _register_started_pid(case, cleanup_pids)

    second = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    payload = _json_output(second)
    assert second.returncode == 0
    assert payload["backend"]["action"] == "reused"
    assert payload["backend"]["state"] == "ready"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    assert _service_ready(int(case["port"]))


def test_concurrent_ensure_is_single_flight(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-concurrent")
    executable = Path(launcher_build["production"])
    processes = [
        subprocess.Popen(
            [str(executable), "ensure", "--json", "--no-browser"],
            env=case["env"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(4)
    ]
    outputs = [process.communicate(timeout=60) for process in processes]
    payloads = []
    for process, (stdout, stderr) in zip(processes, outputs, strict=True):
        assert process.returncode == 0, stderr
        payload = json.loads(stdout)
        payloads.append(payload)
    actions = [payload["backend"]["action"] for payload in payloads]
    assert actions.count("started") == 1
    assert actions.count("reused") == 3
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    _register_started_pid(case, cleanup_pids)
    assert _service_ready(int(case["port"]))


def test_lock_contention_suppresses_repeat_browser_then_later_open(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-browser")
    sink = Path(case["root"]) / "browser-sink.txt"
    env = dict(case["env"])
    env["ACP_LAUNCHER_TEST_BROWSER_SINK"] = str(sink)
    env["ACP_LAUNCHER_TEST_NO_UI"] = "1"
    executable = Path(launcher_build["hooked"])
    processes = [
        subprocess.Popen(
            [str(executable)],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(3)
    ]
    for process in processes:
        _, stderr = process.communicate(timeout=60)
        assert process.returncode == 0, stderr
    _register_started_pid(case, cleanup_pids)
    assert _service_ready(int(case["port"]))
    lines = sink.read_text(encoding="utf-8").splitlines() if sink.exists() else []
    assert len(lines) == 1, lines
    assert lines[0].startswith(f"http://127.0.0.1:{case['port']}")

    later = _run_launcher(executable, [], env)
    assert later.returncode == 0, later.stderr
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    lines = sink.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2


def test_status_does_not_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-status")
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["status", "--json"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 11
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CONTROLLER_UNREACHABLE"
    assert _spawn_count(case["spawn_log"]) == 0  # type: ignore[arg-type]


def test_incompatible_service_is_not_started_over(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-wrong-service")
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
        mode="wrong_service",
    )
    cleanup_pids.append((fake.pid, int(case["port"])))

    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 7
    assert payload["error"]["code"] == "INCOMPATIBLE_SERVICE"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_runroot_mismatch_is_an_instance_mismatch(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-runroot")
    other = Path(case["root"]) / "other-runroot"
    other.mkdir()
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
        extra_env={"ACP_FAKE_RUNROOT_OVERRIDE": str(other)},
    )
    cleanup_pids.append((fake.pid, int(case["port"])))

    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 6
    assert payload["error"]["code"] == "INSTANCE_MISMATCH"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_legacy_service_without_required_fields_is_incompatible(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-incompatible")
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
        mode="no_health_status",
    )
    cleanup_pids.append((fake.pid, int(case["port"])))

    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 7
    assert payload["error"]["code"] == "INCOMPATIBLE_SERVICE"


def test_unauthorized_service_is_not_started_over(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-unauthorized")
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
        mode="unauthorized",
    )
    cleanup_pids.append((fake.pid, int(case["port"])))
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 7
    assert payload["error"]["code"] == "INCOMPATIBLE_SERVICE"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_early_backend_exit_reports_process_exited(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-early")
    # The fake writes its pid first and then exits with code 42.
    result = _run_launcher(
        Path(launcher_build["hooked"]),
        ["ensure", "--json", "--no-browser"],
        {**case["env"], "ACP_FAKE_MODE": "early_exit", "ACP_LAUNCHER_READY_TIMEOUT_MS": "5000"},
    )
    payload = _json_output(result)
    assert result.returncode == 9
    assert payload["ok"] is False
    assert payload["error"]["code"] == "PROCESS_EXITED"
    log_path = Path(payload["error"]["logPath"])
    assert log_path.is_file()
    assert "exit code=42" in log_path.read_text(encoding="utf-8")


def test_missing_and_invalid_profiles(
    launcher_build: dict[str, object],
) -> None:
    root = _temp_root("acp-launcher-profile")
    home = root / "home"
    home.mkdir()
    pid_file = root / "fake.pid"
    spawn_log = root / "spawn.log"
    env = _environment(home, pid_file, spawn_log)
    executable = Path(launcher_build["production"])

    missing = _run_launcher(executable, ["ensure", "--json"], env)
    missing_payload = _json_output(missing)
    assert missing.returncode == 3
    assert missing_payload["error"]["code"] == "PROFILE_NOT_FOUND"

    profile = home / "profiles" / "bad.json"
    profile.parent.mkdir(parents=True, exist_ok=True)
    profile.write_text("{not json", encoding="utf-8")
    invalid = _run_launcher(executable, ["status", "--profile", "bad", "--json"], env)
    invalid_payload = _json_output(invalid)
    assert invalid.returncode == 2
    assert invalid_payload["error"]["code"] == "INVALID_PROFILE"
    assert _spawn_count(spawn_log) == 0


def test_external_profile_never_spawns(
    launcher_build: dict[str, object],
    fake_acp: Path,
) -> None:
    case = _setup(fake_acp, mode="external", prefix="acp-launcher-external")
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 11
    assert payload["error"]["code"] == "CONTROLLER_UNREACHABLE"
    assert _spawn_count(case["spawn_log"]) == 0  # type: ignore[arg-type]
    assert not Path(case["pid_file"]).exists()  # type: ignore[arg-type]


def test_external_profile_reuses_service_without_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, mode="external", prefix="acp-launcher-external-ready")
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
    )
    cleanup_pids.append((fake.pid, int(case["port"])))
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 0
    assert payload["backend"]["state"] == "ready"
    assert payload["backend"]["action"] == "reused"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_paths_with_spaces_and_chinese(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    root = _temp_root("acp-launcher-unicode")
    special = root / "路径 with spaces"
    special.mkdir()
    local_fake = special / "Fake ACP.exe"
    shutil.copy2(fake_acp, local_fake)
    home = special / "启动 home"
    home.mkdir()
    work = special / "工作 dir"
    work.mkdir()
    run = special / "运行 root"
    run.mkdir()
    port = _free_port()
    pid_file = special / "fake pid.txt"
    spawn_log = special / "spawn log.txt"
    _write_profile(
        home,
        "default",
        fake_acp=local_fake,
        work=work,
        run_root=run,
        controller=f"http://127.0.0.1:{port}",
    )
    env = _environment(home, pid_file, spawn_log)
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["ensure", "--json", "--no-browser"],
        env,
    )
    payload = _json_output(result)
    assert result.returncode == 0
    assert payload["backend"]["state"] == "ready"
    pid = _wait_pid(pid_file)
    cleanup_pids.append((pid, port))
    assert _service_ready(port)


def test_same_runroot_different_port_conflicts(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-port-conflict")
    executable = Path(launcher_build["production"])
    first = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    assert first.returncode == 0
    _register_started_pid(case, cleanup_pids)

    new_port = _free_port()
    _write_profile(
        case["home"],  # type: ignore[arg-type]
        "default",
        fake_acp=fake_acp,
        work=case["work"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        controller=f"http://127.0.0.1:{new_port}",
    )
    second = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    payload = _json_output(second)
    assert second.returncode == 5
    assert payload["error"]["code"] == "PORT_CONFLICT"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_same_port_different_runroot_conflicts(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-instance-conflict")
    executable = Path(launcher_build["production"])
    first = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    assert first.returncode == 0
    _register_started_pid(case, cleanup_pids)

    new_root = Path(case["root"]) / "different root"
    new_root.mkdir()
    _write_profile(
        case["home"],  # type: ignore[arg-type]
        "default",
        fake_acp=fake_acp,
        work=case["work"],  # type: ignore[arg-type]
        run_root=new_root,
        controller=f"http://127.0.0.1:{case['port']}",
    )
    second = _run_launcher(executable, ["ensure", "--json", "--no-browser"], case["env"])
    payload = _json_output(second)
    assert second.returncode == 6
    assert payload["error"]["code"] == "INSTANCE_MISMATCH"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_readiness_timeout_does_not_claim_process_stopped(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-timeout")
    env = {
        **case["env"],
        "ACP_FAKE_SLOW_START_MS": "5000",
        "ACP_LAUNCHER_READY_TIMEOUT_MS": "900",
        "ACP_LAUNCHER_POLL_MS": "100",
    }
    result = _run_launcher(
        Path(launcher_build["hooked"]),
        ["ensure", "--json", "--no-browser"],
        env,
        timeout=30,
    )
    payload = _json_output(result)
    assert result.returncode == 10
    assert payload["error"]["code"] == "READY_TIMEOUT"
    assert payload["warnings"]
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))
    _wait_tcp(int(case["port"]), timeout=8.0)
    assert _service_ready(int(case["port"]))


def test_lock_timeout_is_structured(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-lock-timeout")
    executable = Path(launcher_build["hooked"])
    first_env = {
        **case["env"],
        "ACP_FAKE_SLOW_START_MS": "3000",
        "ACP_LAUNCHER_READY_TIMEOUT_MS": "8000",
        "ACP_LAUNCHER_POLL_MS": "100",
    }
    first = subprocess.Popen(
        [str(executable), "ensure", "--json", "--no-browser"],
        env=first_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
        cleanup_pids.append((pid, int(case["port"])))
        second_env = {
            **case["env"],
            "ACP_LAUNCHER_LOCK_TIMEOUT_MS": "300",
            "ACP_LAUNCHER_READY_TIMEOUT_MS": "8000",
            "ACP_LAUNCHER_POLL_MS": "100",
        }
        second = _run_launcher(
            executable,
            ["ensure", "--json", "--no-browser"],
            second_env,
        )
        payload = _json_output(second)
        assert second.returncode == 4
        assert payload["error"]["code"] == "LOCK_TIMEOUT"
        assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
        stdout, stderr = first.communicate(timeout=30)
        assert first.returncode == 0, stderr
        assert json.loads(stdout)["backend"]["state"] == "ready"
    finally:
        if first.poll() is None:
            first.terminate()
            first.wait(timeout=10)


def test_live_dsh_host_ensure_and_status(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    """Real DSH handler -> real AcpLauncher.exe -> FakeAcp, no execFile mock."""
    node = _find_node()
    if node is None:
        pytest.skip(
            "NOT_VERIFIED: set ACP_TEST_NODE or put node on PATH for the live DSH host test"
        )
    case = _setup(fake_acp, prefix="acp-launcher-live-dsh")
    script = ROOT / "frontend" / "dsh-plugin" / "test" / "launcher-live.mjs"
    env = dict(case["env"])
    env["ACP_LAUNCHER"] = str(launcher_build["production"])
    env["ACP_TEST_CONTROLLER"] = f"http://127.0.0.1:{case['port']}"
    can_spawn, spawn_detail = _node_can_spawn_with_pipes(node, env)
    if not can_spawn:
        if "EPERM" in spawn_detail:
            pytest.skip(
                "NOT_VERIFIED: Node cannot create captured child pipes in this sandbox: "
                + spawn_detail
            )
        pytest.fail(f"Node child_process probe failed: {spawn_detail}")
    completed = subprocess.run(
        [str(node), str(script)],
        cwd=ROOT / "frontend" / "dsh-plugin",
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert len(lines) == 2, completed.stdout
    post = json.loads(lines[0])
    get = json.loads(lines[1])
    assert post["status"] == 200
    assert post["body"]["ok"] is True
    post_result = post["body"]["result"]
    assert post_result["backend"]["action"] == "started"
    assert post_result["backend"]["state"] == "ready"
    assert post_result["browser"]["state"] == "skipped"
    assert get["status"] == 200
    assert get["body"]["ok"] is True
    get_result = get["body"]["result"]
    assert get_result["backend"]["action"] == "reused"
    assert get_result["backend"]["url"] == post_result["backend"]["url"]

    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))
    assert _service_ready(int(case["port"]))
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]


def test_ready_timeout_retry_reconciles_without_second_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-timeout-retry")
    executable = Path(launcher_build["hooked"])
    slow = {
        **case["env"],
        "ACP_FAKE_SLOW_START_MS": "5000",
        "ACP_LAUNCHER_POLL_MS": "100",
    }
    first = _run_launcher(
        executable,
        ["ensure", "--json", "--no-browser"],
        {**slow, "ACP_LAUNCHER_READY_TIMEOUT_MS": "900"},
        timeout=30,
    )
    first_payload = _json_output(first)
    assert first.returncode == 10
    assert first_payload["error"]["code"] == "READY_TIMEOUT"
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]

    second = _run_launcher(
        executable,
        ["ensure", "--json", "--no-browser"],
        {**slow, "ACP_LAUNCHER_READY_TIMEOUT_MS": "12000"},
        timeout=30,
    )
    second_payload = _json_output(second)
    assert second.returncode == 0
    assert second_payload["ok"] is True
    assert second_payload["backend"]["state"] == "ready"
    assert second_payload["backend"]["action"] == "reused"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    assert _service_ready(int(case["port"]))


def test_different_profiles_same_target_share_one_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-shared-target")
    _write_profile(
        case["home"],  # type: ignore[arg-type]
        "alias",
        fake_acp=fake_acp,
        work=case["work"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        controller=f"http://127.0.0.1:{case['port']}",
    )
    executable = Path(launcher_build["production"])
    processes = [
        (
            profile,
            subprocess.Popen(
                [str(executable), "ensure", "--profile", profile, "--json", "--no-browser"],
                env=case["env"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            ),
        )
        for profile in ("default", "alias")
    ]
    actions = []
    for profile, process in processes:
        stdout, stderr = process.communicate(timeout=60)
        assert process.returncode == 0, (profile, stderr)
        actions.append(json.loads(stdout)["backend"]["action"])
    assert actions.count("started") == 1, actions
    assert actions.count("reused") == 1, actions
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))
    assert _service_ready(int(case["port"]))


def test_different_profiles_same_target_sequential_share_one_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-shared-sequential")
    _write_profile(
        case["home"],  # type: ignore[arg-type]
        "alias",
        fake_acp=fake_acp,
        work=case["work"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        controller=f"http://127.0.0.1:{case['port']}",
    )
    executable = Path(launcher_build["production"])
    first = _run_launcher(
        executable,
        ["ensure", "--profile", "default", "--json", "--no-browser"],
        case["env"],
    )
    first_payload = _json_output(first)
    assert first.returncode == 0
    assert first_payload["backend"]["action"] == "started"
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))

    second = _run_launcher(
        executable,
        ["ensure", "--profile", "alias", "--json", "--no-browser"],
        case["env"],
    )
    second_payload = _json_output(second)
    assert second.returncode == 0
    assert second_payload["backend"]["action"] == "reused"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    assert _service_ready(int(case["port"]))


def test_different_targets_do_not_block_each_other(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case_a = _setup(fake_acp, prefix="acp-launcher-target-a")
    root_b = Path(case_a["root"]) / "target-b"
    root_b.mkdir()
    work_b = root_b / "work"
    work_b.mkdir()
    run_b = root_b / "run root"
    run_b.mkdir()
    port_b = _free_port()
    pid_b = root_b / "fake.pid"
    spawn_b = root_b / "spawn.log"
    _write_profile(
        case_a["home"],  # type: ignore[arg-type]
        "other",
        fake_acp=fake_acp,
        work=work_b,
        run_root=run_b,
        controller=f"http://127.0.0.1:{port_b}",
    )
    env_b = _environment(case_a["home"], pid_b, spawn_b)  # type: ignore[arg-type]
    executable = Path(launcher_build["production"])
    processes = [
        subprocess.Popen(
            [str(executable), "ensure", "--json", "--no-browser"],
            env=case_a["env"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ),
        subprocess.Popen(
            [str(executable), "ensure", "--profile", "other", "--json", "--no-browser"],
            env=env_b,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ),
    ]
    for process in processes:
        stdout, stderr = process.communicate(timeout=60)
        assert process.returncode == 0, stderr
        assert json.loads(stdout)["backend"]["action"] == "started"
    pid_a = _wait_pid(case_a["pid_file"])  # type: ignore[arg-type]
    pid_b_value = _wait_pid(pid_b)
    cleanup_pids.append((pid_a, int(case_a["port"])))
    cleanup_pids.append((pid_b_value, port_b))
    assert _spawn_count(case_a["spawn_log"]) == 1  # type: ignore[arg-type]
    assert _spawn_count(spawn_b) == 1
    assert _service_ready(int(case_a["port"]))
    assert _service_ready(port_b)


def test_caller_killed_after_start_reconciles_without_second_spawn(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-caller-killed")
    executable = Path(launcher_build["hooked"])
    env = {
        **case["env"],
        "ACP_FAKE_SLOW_START_MS": "5000",
        "ACP_LAUNCHER_READY_TIMEOUT_MS": "15000",
        "ACP_LAUNCHER_POLL_MS": "100",
    }
    first = subprocess.Popen(
        [str(executable), "ensure", "--json", "--no-browser"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    pid = _wait_pid(case["pid_file"])  # type: ignore[arg-type]
    cleanup_pids.append((pid, int(case["port"])))
    try:
        first.kill()
    except OSError as error:  # pragma: no cover - sandbox-specific
        first.wait(timeout=10)
        pytest.skip(f"NOT_VERIFIED: cannot terminate the launcher caller: {error}")
    first.wait(timeout=10)

    second = _run_launcher(
        executable,
        ["ensure", "--json", "--no-browser"],
        {
            **case["env"],
            "ACP_LAUNCHER_READY_TIMEOUT_MS": "12000",
            "ACP_LAUNCHER_POLL_MS": "100",
        },
        timeout=30,
    )
    payload = _json_output(second)
    assert second.returncode == 0
    assert payload["backend"]["action"] == "reused"
    assert _spawn_count(case["spawn_log"]) == 1  # type: ignore[arg-type]
    assert _service_ready(int(case["port"]))


def test_status_ready_is_structured(
    launcher_build: dict[str, object],
    fake_acp: Path,
    cleanup_pids: list[tuple[int, int]],
) -> None:
    case = _setup(fake_acp, prefix="acp-launcher-status-ready")
    fake = _start_fake(
        fake_acp,
        port=case["port"],  # type: ignore[arg-type]
        run_root=case["run_root"],  # type: ignore[arg-type]
        env=case["env"],  # type: ignore[arg-type]
    )
    cleanup_pids.append((fake.pid, int(case["port"])))
    result = _run_launcher(
        Path(launcher_build["production"]),
        ["status", "--json"],
        case["env"],
    )
    payload = _json_output(result)
    assert result.returncode == 0
    assert payload["ok"] is True
    assert payload["backend"]["action"] == "reused"
    assert payload["browser"] == {"state": "skipped", "reason": "status"}
