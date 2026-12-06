"""Coordinate replacement of servers from the same checkout on Linux."""

import ctypes
import os
import select
import signal
import sys
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path


OpenProcess = Callable[[int], int]
TerminateProcess = Callable[[int], None]


def checked_syscall(result: int) -> int:
    if result < 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    return result


def process_handles() -> tuple[OpenProcess, TerminateProcess]:
    if hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"):
        return os.pidfd_open, lambda handle: signal.pidfd_send_signal(
            handle, signal.SIGTERM
        )

    if sys.platform != "linux":
        raise OSError("Replacing previous servers requires Linux process handles.")

    # Some Python builds omit these wrappers even when libc supports them.
    libc = ctypes.CDLL(None, use_errno=True)
    try:
        open_pidfd = libc.pidfd_open
        send_signal = libc.pidfd_send_signal
    except AttributeError as error:
        raise OSError(
            "Replacing previous servers requires Linux process handles."
        ) from error

    open_pidfd.argtypes = [ctypes.c_int, ctypes.c_uint]
    open_pidfd.restype = ctypes.c_int
    send_signal.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint]
    send_signal.restype = ctypes.c_int

    def open_process(pid: int) -> int:
        return checked_syscall(int(open_pidfd(pid, 0)))

    def terminate_process(handle: int) -> None:
        checked_syscall(int(send_signal(handle, signal.SIGTERM, None, 0)))

    return open_process, terminate_process


def identity(process: Path) -> str:
    # After the parenthesized process name, field 22 is the start time.
    fields = (process / "stat").read_bytes().rsplit(b") ", 1)[1].split()
    return f"{process.name} {fields[19].decode()}"


def own_server(process: Path, registered: str, project: Path) -> bool:
    if process.name == str(os.getpid()) or process.stat().st_uid != os.getuid():
        return False
    executable = (process / "exe").resolve(strict=True).name.lower()
    if not executable.startswith(("python", "pypy")):
        return False
    args = (process / "cmdline").read_bytes().rstrip(b"\0").split(b"\0")
    try:
        mode = args.index(b"-m")
    except ValueError:
        return False
    if args[mode + 1 : mode + 2] != [b"explorer.server"] or any(
        not arg.startswith(b"-") or arg in (b"-c", b"--") for arg in args[1:mode]
    ):
        return False
    # Another launcher may be waiting for our lock. Only the recorded
    # launcher has finished starting and can be replaced.
    if b"--replace" in args[mode + 2 :]:
        return identity(process) == registered
    return (process / "cwd").resolve(strict=True) == project


def stop_server(
    process: Path,
    registered: str,
    project: Path,
    open_process: OpenProcess,
    terminate_process: TerminateProcess,
) -> None:
    try:
        # Match the process after opening the handle, so a reused PID cannot
        # cause the signal to be delivered to a different process.
        handle = open_process(int(process.name))
        try:
            if not own_server(process, registered, project):
                return
            terminate_process(handle)
            stopped = select.poll()
            stopped.register(handle, select.POLLIN)
            if not stopped.poll(50_000):
                raise TimeoutError(
                    f"Previous Catala Explorer server {process.name} is still stopping."
                )
        finally:
            os.close(handle)
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return


@contextmanager
def replace_servers(project: Path) -> Iterator[None]:
    open_process, terminate_process = process_handles()

    import fcntl

    with (project / ".start.lock").open("a+", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        lock.seek(0)
        registered = lock.read().strip()
        for process in Path("/proc").iterdir():
            if process.name.isdecimal() and process.name != str(os.getpid()):
                stop_server(
                    process, registered, project, open_process, terminate_process
                )
        yield
        lock.seek(0)
        lock.truncate()
        lock.write(identity(Path(f"/proc/{os.getpid()}")))
