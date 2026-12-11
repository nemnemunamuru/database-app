"""Windows desktop launcher used by the PyInstaller distribution."""

import logging
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
import argparse
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


APP_NAME = "LaserExperimentDatabase"


def _bundle_dir() -> Path:
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))


def _data_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "db"
    return Path(__file__).resolve().parents[1] / "db"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _edge_executable() -> str | None:
    edge = shutil.which("msedge.exe")
    if edge:
        return edge
    candidates = [
        Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/Edge/Application/msedge.exe",
    ]
    return next((str(path) for path in candidates if path.is_file()), None)


def _launch_browser(url: str, profile_dir: Path) -> subprocess.Popen | None:
    edge = _edge_executable()
    if edge:
        try:
            return subprocess.Popen(
                [
                    edge,
                    "--kiosk",
                    url,
                    "--edge-kiosk-type=fullscreen",
                    "--no-first-run",
                    f"--user-data-dir={profile_dir}",
                ],
                close_fds=True,
            )
        except OSError:
            logging.exception("Could not launch Microsoft Edge")
    webbrowser.open(url)
    return None


def _open_browser(url: str, log_path: Path, app, profile_dir: Path) -> None:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        try:
            with urlopen(url, timeout=2) as response:
                content_type = response.headers.get("Content-Type", "")
                if response.status == 200 and "text/html" in content_type:
                    app.state.desktop_browser_process = _launch_browser(url, profile_dir)
                    return
        except (OSError, URLError):
            pass
        time.sleep(0.25)

    logging.error("The local app did not return its web page within 60 seconds: %s", url)
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(
            None,
            f"画面を起動できませんでした。ログを確認してください:\n{log_path}",
            APP_NAME,
            0x10,
        )
    except Exception:
        pass


def _stop_server_when_browser_closes(server, app) -> None:
    idle_timeout = 30
    startup_timeout = 120
    started_at = time.monotonic()
    while not server.should_exit:
        if getattr(app.state, "desktop_close_requested", False):
            browser_process = getattr(app.state, "desktop_browser_process", None)
            if browser_process and browser_process.poll() is None:
                browser_process.terminate()
                try:
                    browser_process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    browser_process.kill()
            server.should_exit = True
            return
        time.sleep(0.25)
        now = time.monotonic()
        last_seen = getattr(app.state, "desktop_last_seen", None)
        expired = (now - started_at >= startup_timeout) if last_seen is None else (now - last_seen >= idle_timeout)
        if expired:
            timeout = startup_timeout if last_seen is None else idle_timeout
            logging.info("No browser heartbeat for %s seconds; stopping desktop server", timeout)
            server.should_exit = True
            return


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--local", action="store_true")
    args, _ = parser.parse_known_args(sys.argv[1:])

    data_dir = _data_dir()
    log_dir = data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / "startup.log"
    logging.basicConfig(
        filename=str(log_path),
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        force=True,
    )

    try:
        logging.info("Starting %s; bundle=%s", APP_NAME, _bundle_dir())
        data_dir.mkdir(parents=True, exist_ok=True)
        os.environ["LASER_EXPERIMENT_DATA_DIR"] = str(data_dir)
        files_dir = Path(sys.executable).resolve().parent / "data"
        files_dir.mkdir(parents=True, exist_ok=True)
        os.environ["LASER_EXPERIMENT_FILES_DIR"] = str(files_dir)
        os.environ["CORS_ORIGINS"] = ""

        import uvicorn
        from backend.main import app

        if args.local:
            host, port = "127.0.0.1", _free_port()
            browser_url = f"http://127.0.0.1:{port}/"
            logging.info("Starting local web server at %s:%s", host, port)
        else:
            host, port = "0.0.0.0", 8000
            browser_url = "http://127.0.0.1:8000/"
            logging.info("Starting LAN server at %s:%s", host, port)
        browser_url = f"{browser_url}?desktop=1"
        app.state.desktop_mode = True
        app.state.desktop_last_seen = None
        app.state.desktop_close_requested = False
        app.state.desktop_browser_process = None
        profile_dir = Path(os.environ.get("LOCALAPPDATA", str(data_dir))) / APP_NAME / "EdgeProfile"
        profile_dir.mkdir(parents=True, exist_ok=True)
        threading.Thread(
            target=_open_browser,
            args=(browser_url, log_path, app, profile_dir),
            daemon=True,
        ).start()
        server = uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_config=None, access_log=False))
        threading.Thread(target=_stop_server_when_browser_closes, args=(server, app), daemon=True).start()
        server.run()
    except BaseException:
        logging.critical("Application startup failed\n%s", traceback.format_exc())
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(
                None,
                f"アプリを起動できませんでした。ログを確認してください:\n{log_path}",
                APP_NAME,
                0x10,
            )
        except Exception:
            pass
        raise


if __name__ == "__main__":
    main()