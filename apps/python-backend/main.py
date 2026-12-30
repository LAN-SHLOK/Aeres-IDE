import os
import socket
import sys

# PyInstaller --noconsole on Windows sets stdout/stderr to None, which crashes
# uvicorn's logging formatter (.isatty() on NoneType). Redirect safely to devnull.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

# ALWAYS set the working directory to the backend folder so Uvicorn reloader works!
os.chdir(os.path.dirname(os.path.abspath(__file__)))

import uvicorn
import asyncio

if os.name == 'nt':
    asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

if getattr(sys, "frozen", False):
    import platformdirs
    import app.server

    data_dir = platformdirs.user_data_dir("AeresIDE", "Aeres")
    os.makedirs(data_dir, exist_ok=True)
    os.environ["CHROMA_DB_PATH"] = os.path.join(data_dir, "chroma_db")
    os.environ["EMBEDDING_CACHE"] = os.path.join(data_dir, "model_cache")

port = int(os.environ.get("BACKEND_PORT", "8008"))

if __name__ == "__main__":
    import multiprocessing
    multiprocessing.freeze_support()

    # Stops this backend and its programs when the desktop app ends, also after a crash (RUN-27)
    from app import lifeline
    lifeline.start_from_env()

    is_frozen = getattr(sys, "frozen", False)
    if port == 0:
        # Bind atomically on an OS-assigned free port to avoid TOCTOU races with portpicker.
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", 0))
        sock.listen(128)
        actual_port = sock.getsockname()[1]
        print(f"AERES_BACKEND_PORT={actual_port}", flush=True)

        config = uvicorn.Config(
            "app.server:app" if not is_frozen else app.server.app,
            host="127.0.0.1",
            port=actual_port,
            log_level="info",
            use_colors=not is_frozen,
            reload=False,
        )
        server = uvicorn.Server(config)
        server.run(sockets=[sock])
    else:
        print(f"AERES_BACKEND_PORT={port}", flush=True)
        uvicorn.run(
            "app.server:app" if not is_frozen else app.server.app,
            host="127.0.0.1",
            port=port,
            log_level="info",
            use_colors=not is_frozen,
            reload=not is_frozen,
            reload_dirs=["app"] if not is_frozen else None,
        )
