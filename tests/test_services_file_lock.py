"""Native cross-platform file-lock helper: real behavior, no mocks, no skips.

These tests exercise :mod:`acp_services.runtime.file_lock` against the running
platform's native primitive (POSIX ``flock`` or Windows ``msvcrt`` byte-range
locks).  Nothing here fakes ``fcntl`` or mocks the platform difference: the
conflict / release / wait semantics asserted below are the same semantics the
attempt-recovery guard and the PES publication lock rely on.
"""

from __future__ import annotations

import errno
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from acp_services.runtime.file_lock import lock_exclusive, unlock_exclusive

_REPO_SRC = Path(__file__).resolve().parents[1] / "src"

#: Child process that takes the lock and exits WITHOUT unlocking: the OS must
#: release the lock on process death (the guard/recovery crash-safety contract).
_CHILD_LOCK_SCRIPT = """
import os
import sys

from acp_services.runtime.file_lock import lock_exclusive

fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o644)
lock_exclusive(fd)
print("locked", flush=True)
"""

#: Child process that holds the lock for a while, keeping another PROCESS out.
_CHILD_HOLD_SCRIPT = """
import os
import sys
import time

from acp_services.runtime.file_lock import lock_exclusive

fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o644)
lock_exclusive(fd, blocking=False)
print("locked", flush=True)
time.sleep(float(sys.argv[2]))
"""


def _child_env() -> dict[str, str]:
    env = dict(os.environ)
    existing = env.get("PYTHONPATH")
    env["PYTHONPATH"] = str(_REPO_SRC) + (os.pathsep + existing if existing else "")
    return env


def _open_fd(path: Path) -> int:
    """Open (creating) the lock target file as a plain read/write descriptor."""
    return os.open(path, os.O_CREAT | os.O_RDWR, 0o644)


def _lock_when_free(path: Path, *, timeout: float = 10.0) -> int:
    """Wait (bounded) for the OS to release a dead holder's lock; return the holder fd.

    Windows tears down a terminated process's file handles asynchronously, so a
    dead holder's byte-range lock can stay visible for a few milliseconds after
    ``wait()``.  The lock is still guaranteed to be released by the OS; the
    caller-side contract (publication's 30s retry loop, guard's blocking wait)
    is exactly this bounded "becomes free" behaviour.
    """
    deadline = time.monotonic() + timeout
    while True:
        fd = _open_fd(path)
        try:
            lock_exclusive(fd, blocking=False)
            return fd
        except BlockingIOError:
            os.close(fd)
            if time.monotonic() > deadline:
                raise
            time.sleep(0.02)


@pytest.fixture()
def lock_target(tmp_path: Path) -> Path:
    return tmp_path / "guard.lock"


def test_non_blocking_second_handle_conflicts(lock_target: Path) -> None:
    """One exclusive holder wins; a second handle fails immediately, not by waiting."""
    first = _open_fd(lock_target)
    try:
        lock_exclusive(first, blocking=False)
    except BaseException:
        os.close(first)
        raise
    second = _open_fd(lock_target)
    try:
        started = time.monotonic()
        with pytest.raises(BlockingIOError) as excinfo:
            lock_exclusive(second, blocking=False)
        assert excinfo.value.errno == errno.EAGAIN
        assert time.monotonic() - started < 5.0
    finally:
        os.close(second)
        unlock_exclusive(first)
        os.close(first)


def test_unlock_lets_another_handle_take_the_lock(lock_target: Path) -> None:
    first = _open_fd(lock_target)
    lock_exclusive(first, blocking=False)
    unlock_exclusive(first)

    second = _open_fd(lock_target)
    try:
        lock_exclusive(second, blocking=False)
        unlock_exclusive(second)
    finally:
        os.close(second)
        os.close(first)


def test_blocking_lock_succeeds_after_holder_releases(lock_target: Path) -> None:
    """``blocking=True`` waits (no fixed timeout, no ``EDEADLK`` give-up)."""
    holder = _open_fd(lock_target)
    lock_exclusive(holder)
    released = threading.Event()
    outcome: dict[str, Any] = {}

    def _release() -> None:
        time.sleep(0.25)
        unlock_exclusive(holder)
        released.set()

    def _wait_for_lock() -> None:
        waiter = _open_fd(lock_target)
        try:
            started = time.monotonic()
            lock_exclusive(waiter, blocking=True)
            outcome["elapsed"] = time.monotonic() - started
            unlock_exclusive(waiter)
        except BaseException as exc:  # recorded, asserted in the test thread
            outcome["error"] = exc
        finally:
            os.close(waiter)

    releaser = threading.Thread(target=_release, daemon=True)
    waiter = threading.Thread(target=_wait_for_lock, daemon=True)
    try:
        releaser.start()
        waiter.start()
        waiter.join(timeout=30)
        assert not waiter.is_alive(), "blocking lock never returned"
        assert "error" not in outcome, outcome.get("error")
        assert released.is_set()
        assert outcome["elapsed"] >= 0.1
    finally:
        releaser.join(timeout=10)
        os.close(holder)


def test_lock_always_targets_byte_zero(lock_target: Path) -> None:
    """Position independence: an ``a+`` handle moved to EOF still locks byte 0."""
    lock_target.write_bytes(b"x" * 64)
    first = open(lock_target, "a+", encoding="utf-8")
    try:
        os.lseek(first.fileno(), 0, os.SEEK_END)
        lock_exclusive(first.fileno(), blocking=False)
        second = _open_fd(lock_target)
        try:
            with pytest.raises(BlockingIOError):
                lock_exclusive(second, blocking=False)
        finally:
            os.close(second)
        unlock_exclusive(first.fileno())
    finally:
        first.close()


def test_other_process_holds_lock_exclusively(lock_target: Path) -> None:
    """A competing *process* is excluded (the publication two-publisher race)."""
    child = subprocess.Popen(
        [sys.executable, "-c", _CHILD_HOLD_SCRIPT, str(lock_target), "5"],
        env=_child_env(),
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert child.stdout is not None
        assert child.stdout.readline().strip() == "locked"

        contender = _open_fd(lock_target)
        try:
            with pytest.raises(BlockingIOError) as excinfo:
                lock_exclusive(contender, blocking=False)
            assert excinfo.value.errno == errno.EAGAIN
        finally:
            os.close(contender)
    finally:
        child.kill()
        child.wait(timeout=30)

    after = _lock_when_free(lock_target)
    try:
        unlock_exclusive(after)
    finally:
        os.close(after)


def test_process_death_releases_lock(lock_target: Path) -> None:
    env = _child_env()
    completed = subprocess.run(
        [sys.executable, "-c", _CHILD_LOCK_SCRIPT, str(lock_target)],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    assert "locked" in completed.stdout

    fd = _lock_when_free(lock_target)
    try:
        unlock_exclusive(fd)
    finally:
        os.close(fd)
