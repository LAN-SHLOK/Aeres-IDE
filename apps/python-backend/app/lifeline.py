"""Ends the backend, and every program it started, when the desktop app is gone.

The app normally stops the backend on exit. After a crash or a forced end it cannot, so the
backend kept running and held its files, and a new version could not be installed (RUN-27).
"""

import os
import sys
import threading
import time

SYNCHRONIZE = 0x00100000
INFINITE = 0xFFFFFFFF
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9


def _end() -> None:
    if os.name != "nt":
        try:
            import signal
            os.killpg(os.getpgrp(), signal.SIGKILL)  # this process and the programs it started
        except OSError:
            pass
    os._exit(0)


def _kill_children_with_me() -> bool:
    """Puts this process in a Windows job that ends all its programs when this process ends."""
    if os.name != "nt":
        try:
            os.setpgrp()  # the programs it starts join this group, so _end can stop them together
        except OSError:
            return False
        return True
    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class IoCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in (
            "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
            "ReadTransferCount", "WriteTransferCount", "OtherTransferCount",
        )]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return False
    info = ExtendedLimits()
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not kernel32.SetInformationJobObject(
        wintypes.HANDLE(job), JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS, ctypes.byref(info), ctypes.sizeof(info)
    ):
        return False
    # The handle stays open on purpose: Windows closes it when this process ends, which ends the job.
    return bool(kernel32.AssignProcessToJobObject(wintypes.HANDLE(job), wintypes.HANDLE(kernel32.GetCurrentProcess())))


def _wait_for_windows_process(pid: int) -> None:
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
    if not handle:
        return  # it has already ended
    kernel32.WaitForSingleObject(wintypes.HANDLE(handle), INFINITE)


def _watch(pid: int) -> None:
    if os.name == "nt":
        _wait_for_windows_process(pid)
    else:
        while os.getppid() == pid:
            time.sleep(1)
    print("Aeres desktop app has ended; stopping the backend.", file=sys.stderr, flush=True)
    _end()


def start(parent_pid: int) -> bool:
    """Watches the app with this process id. Returns whether started programs end with the backend."""
    try:
        tied = _kill_children_with_me()
    except Exception:
        tied = False
    threading.Thread(target=_watch, args=(parent_pid,), name="aeres-lifeline", daemon=True).start()
    return tied


def start_from_env() -> None:
    value = os.environ.get("AERES_PARENT_PID", "")
    if value.isdigit():
        start(int(value))
