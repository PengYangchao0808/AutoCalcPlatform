"""Windows-native attempt-lock liveness probe: real OS behavior, no console signals.

``os.kill(pid, 0)`` cannot be used on Windows (``signal.CTRL_C_EVENT`` is 0
there, so it emits a console control event instead of probing liveness).  These
tests exercise the replacement probe used by
:mod:`acp_services.runtime.attempt_freeze` on the running platform: no mocks,
no faked platform difference.  They are Windows-only because the probe under
test is the Windows branch; the POSIX branch is unchanged and covered by the
existing attempt-lock suites.
"""

from __future__ import annotations

import ctypes
import os
import socket
import subprocess
import sys
import time
from ctypes import wintypes

import pytest

from acp_services.runtime import attempt_freeze as af
from acp_services.runtime.attempt_freeze import AttemptLockClaim

pytestmark = pytest.mark.skipif(
    os.name != "nt", reason="Windows-native process liveness probe (POSIX branch unchanged)"
)

_PROCESS_QUERY_INFORMATION = 0x0400


def _spawn_sleeper() -> subprocess.Popen:
    return subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])


def _handle_count() -> int:
    """Open-process handle count of this process (real CloseHandle evidence)."""
    kernel32 = af._windows_kernel32()
    handle = kernel32.OpenProcess(_PROCESS_QUERY_INFORMATION, False, os.getpid())
    assert handle, "could not open the current process for handle accounting"
    try:
        count = wintypes.DWORD()
        assert kernel32.GetProcessHandleCount(handle, ctypes.byref(count))
        return int(count.value)
    finally:
        kernel32.CloseHandle(handle)


def _claim_for_pid(
    pid: int, *, pid_starttime: str = "", host: str | None = None
) -> AttemptLockClaim:
    return AttemptLockClaim(
        job_id="job-liveness",
        attempt=1,
        owner="owner-liveness",
        fencing_token="fence-liveness",
        pid=pid,
        pid_starttime=pid_starttime,
        host=socket.gethostname() if host is None else host,
    )


def test_current_process_probe_is_true_and_console_keeps_running() -> None:
    """The live self-probe answers True and never interrupts this console."""
    assert af._windows_process_alive(os.getpid()) is True
    assert af._holder_alive(_claim_for_pid(os.getpid())) is True
    started = time.monotonic()
    time.sleep(0.2)
    # Reaching this assertion proves no CTRL_C/CTRL_BREAK was delivered.
    assert time.monotonic() - started >= 0.1
    assert af._windows_process_alive(os.getpid()) is True


def test_child_process_death_is_detected() -> None:
    child = _spawn_sleeper()
    try:
        assert af._windows_process_alive(child.pid) is True
        assert af._holder_alive(_claim_for_pid(child.pid)) is True
    finally:
        child.kill()
        child.wait(timeout=30)

    deadline = time.monotonic() + 10
    while af._windows_process_alive(child.pid) is not False and time.monotonic() < deadline:
        time.sleep(0.01)
    assert af._windows_process_alive(child.pid) is False
    assert af._holder_alive(_claim_for_pid(child.pid)) is False


def test_invalid_pids_are_conservative_and_signal_nothing() -> None:
    """Invalid/absent pids never signal a process and keep the conservative contract."""
    sentinel = _spawn_sleeper()
    try:
        # Absent pid: provably dead (no kernel process object exists).
        assert af._windows_process_alive(0x7FFFFFF0) is False
        # Conservative contract: pid <= 0 is never a steal proof.
        assert af._windows_process_alive(0) is False
        assert af._holder_alive(_claim_for_pid(0)) is None
        assert af._holder_alive(_claim_for_pid(-5)) is None
        # Foreign / unknown host claims are never locally verifiable.
        assert af._holder_alive(_claim_for_pid(os.getpid(), host="some-other-host")) is None
        # Sentinel and this console survived the probes.
        assert sentinel.poll() is None
    finally:
        sentinel.kill()
        sentinel.wait(timeout=30)


def test_recycled_pid_starttime_mismatch_is_detected() -> None:
    assert af._holder_alive(_claim_for_pid(os.getpid(), pid_starttime="999999999")) is False


def test_probe_closes_every_process_handle() -> None:
    """Repeated probes must not leak kernel handles (CloseHandle is executed)."""
    af._windows_process_alive(os.getpid())  # warm up lazy DLL/ctypes setup
    af._proc_start_time(os.getpid())
    before = _handle_count()
    for _ in range(200):
        assert af._windows_process_alive(os.getpid()) is True
        assert af._proc_start_time(os.getpid())
        assert af._windows_process_alive(0x7FFFFFF0) is False
    after = _handle_count()
    assert after - before <= 2, f"handle leak: {before} -> {after}"
