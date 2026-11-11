"""Native cross-platform exclusive file locks for guard/publication targets.

Two platforms need the same advisory "*one holder at a time*" semantics for a
lock **target file** (an empty/observability-only file that guards a critical
section — the attempt-recovery guard file and the PES publication lock file):

* POSIX uses the stdlib ``fcntl`` module (``flock``) exactly as before;
* Windows has no ``fcntl``.  ``msvcrt.locking`` is the native stdlib primitive:
  a 1-byte byte-range lock at offset 0 of the target file (``LK_NBLCK`` for the
  non-blocking try, ``LK_UNLCK`` to release).  ``LK_LOCK`` is deliberately NOT
  used: it gives up after roughly 10 seconds with ``EDEADLK``, which would turn
  a legitimate waiter into a spurious failure.  The blocking variant here is an
  explicit ``LK_NBLCK`` + short-sleep loop with no deadline.

This module is a *single native helper*, never an ``fcntl`` shim: nothing in
the tree fakes POSIX modules or hides the platform difference from tests.

Contract
--------
``lock_exclusive(fd, *, blocking=True)``
    Take the exclusive lock on the 1-byte region at offset 0 of ``fd``.
    ``blocking=True`` waits until the lock is available; ``blocking=False``
    makes exactly one attempt.  On contention (``EACCES``/``EDEADLK``/``EAGAIN``
    from the Windows byte-range lock) a :class:`BlockingIOError` with
    ``errno.EAGAIN`` is raised so callers keep one platform-independent
    "try again later" exception (the publication adapter's 30s retry loop and
    typed timeout stay unchanged).  Any other ``OSError`` propagates untouched.

``unlock_exclusive(fd)``
    Release the lock.  The descriptor itself is owned and closed by the caller.

Both functions re-seek to offset 0 before touching the lock so the locked byte
is position-independent (Windows byte-range locks are relative to the current
file position; an append-mode publication handle must still lock byte 0).

Scope
-----
Only the dedicated guard/publication lock target files use this helper.  It is
**not** a content read/write lock, not a transactional file primitive and not a
substitute for the atomic-rename writes used for real payloads.  Locks are
released by the OS when the descriptor is closed or the process dies, so
crash-safety comes from the kernel, not from cleanup code.
"""

from __future__ import annotations

import errno
import os
import time

__all__ = ["lock_exclusive", "unlock_exclusive"]

#: Windows byte-range locking reports contention through these errno values.
_CONTENTION_ERRNOS = frozenset({errno.EACCES, errno.EDEADLK, errno.EAGAIN})

#: Poll interval of the Windows blocking loop (``LK_LOCK`` is not used, see
#: the module docstring; ~50ms keeps the wait cheap without busy-spinning).
_RETRY_INTERVAL_SECONDS = 0.05

#: Windows byte-range locks always cover exactly this many bytes.
_LOCK_BYTES = 1


def lock_exclusive(fd: int, *, blocking: bool = True) -> None:
    """Take the exclusive lock on byte 0 of ``fd``.

    Args:
        fd: Open, readable/writable file descriptor of the lock target file.
        blocking: Wait for the lock (``True``) or try once and raise on
            contention (``False``).

    Raises:
        BlockingIOError: The lock is held elsewhere and ``blocking`` is
            ``False`` (``errno.EAGAIN``, platform-independent).
        OSError: Any non-contention locking failure (never swallowed).
    """
    if os.name == "nt":
        _lock_windows(fd, blocking=blocking)
    else:
        _lock_posix(fd, blocking=blocking)


def unlock_exclusive(fd: int) -> None:
    """Release the exclusive lock on byte 0 of ``fd``."""
    if os.name == "nt":
        _unlock_windows(fd)
    else:
        _unlock_posix(fd)


def _seek_to_lock_start(fd: int) -> None:
    """Position ``fd`` at byte 0 before every Windows byte-range operation."""
    os.lseek(fd, 0, os.SEEK_SET)


def _contention(fd: int) -> BlockingIOError:
    """Map a Windows locking-contention error onto ``BlockingIOError(EAGAIN)``."""
    return BlockingIOError(errno.EAGAIN, "the exclusive file lock is held elsewhere", fd)


def _lock_posix(fd: int, *, blocking: bool) -> None:
    import fcntl

    flags = fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB
    fcntl.flock(fd, flags)


def _unlock_posix(fd: int) -> None:
    import fcntl

    fcntl.flock(fd, fcntl.LOCK_UN)


def _lock_windows(fd: int, *, blocking: bool) -> None:
    import msvcrt

    if not blocking:
        _seek_to_lock_start(fd)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, _LOCK_BYTES)
        except OSError as exc:
            if exc.errno in _CONTENTION_ERRNOS:
                raise _contention(fd) from exc
            raise
        return

    while True:
        _seek_to_lock_start(fd)
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, _LOCK_BYTES)
        except OSError as exc:
            if exc.errno not in _CONTENTION_ERRNOS:
                raise
        else:
            return
        time.sleep(_RETRY_INTERVAL_SECONDS)


def _unlock_windows(fd: int) -> None:
    import msvcrt

    _seek_to_lock_start(fd)
    msvcrt.locking(fd, msvcrt.LK_UNLCK, _LOCK_BYTES)
