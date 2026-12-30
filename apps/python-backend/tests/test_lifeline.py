"""RUN-27: the backend and the programs it started end when the desktop app is killed."""

import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]


def alive(pid: int) -> bool:
    if os.name == "nt":
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True).stdout
        return str(pid) in out
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:  # a finished child that nobody waited for still answers, but is a zombie
        return "Z" not in Path(f"/proc/{pid}/stat").read_text().split()[2]
    except OSError:
        return True


def wait_until(check, seconds=10.0) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if check():
            return True
        time.sleep(0.2)
    return check()


def test_killing_the_app_ends_the_backend_and_its_programs(tmp_path):
    pids = tmp_path / "pids.txt"
    backend = tmp_path / "backend.py"
    backend.write_text(textwrap.dedent(f"""
        import os, subprocess, sys, time
        sys.path.insert(0, {str(BACKEND_DIR)!r})
        from app import lifeline
        lifeline.start_from_env()
        helper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        with open({str(pids)!r}, "w") as f:
            f.write(f"{{os.getpid()}} {{helper.pid}}")
        time.sleep(120)
    """))
    app = tmp_path / "app.py"
    app.write_text(textwrap.dedent(f"""
        import os, subprocess, sys, time
        env = dict(os.environ, AERES_PARENT_PID=str(os.getpid()))
        subprocess.Popen([sys.executable, {str(backend)!r}], env=env)
        time.sleep(120)
    """))

    app_proc = subprocess.Popen([sys.executable, str(app)])
    try:
        assert wait_until(lambda: pids.exists() and len(pids.read_text().split()) == 2, 20), "backend did not start"
        backend_pid, helper_pid = map(int, pids.read_text().split())
        assert alive(backend_pid) and alive(helper_pid)

        app_proc.kill()  # like a crash or End task: the app gets no chance to clean up
        app_proc.wait()

        assert wait_until(lambda: not alive(backend_pid)), "backend kept running after the app was killed"
        assert wait_until(lambda: not alive(helper_pid)), "a program started by the backend kept running"
    finally:
        if app_proc.poll() is None:
            app_proc.kill()


def test_no_parent_id_means_no_watch(monkeypatch):
    from app import lifeline

    started = []
    monkeypatch.setattr(lifeline, "start", lambda pid: started.append(pid))
    monkeypatch.delenv("AERES_PARENT_PID", raising=False)
    lifeline.start_from_env()
    monkeypatch.setenv("AERES_PARENT_PID", "not-a-number")
    lifeline.start_from_env()
    assert started == []
