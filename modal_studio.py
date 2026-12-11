#!/usr/bin/env python3
"""
Modal Studio - Cross-Platform Desktop App, Local & LAN Control Center for modal.com
Runs as a native Desktop App window via pywebview by default (or browser/LAN server via --web / --lan).

Usage:
    ModalStudio.exe                  # Opens native Desktop App window
    python3 modal_studio.py          # Opens native Desktop App window (falls back to browser if pywebview absent)
    python3 modal_studio.py --web    # Opens in system web browser instead of Desktop App
    python3 modal_studio.py --lan    # Expose on local network (0.0.0.0) in server mode
"""

import argparse
import multiprocessing
import os
import platform
import signal
import socket
import sys
import threading
import webbrowser
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import List

from backend.config import LOG_FILE, RUNTIME_INFO, append_log
from backend.server import ModalStudioHandler


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def get_lan_ips() -> List[str]:
    """Discover non-loopback local IPv4 addresses without external packages."""
    ips: List[str] = []
    for probe in ("8.8.8.8", "1.1.1.1"):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.settimeout(0.5)
                s.connect((probe, 80))
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127.") and ip not in ips:
                    ips.append(ip)
        except OSError:
            pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    return ips


def _can_open_browser() -> bool:
    if sys.platform.startswith("linux"):
        return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
    return True


def _force_utf8_stdio() -> None:
    os.environ.setdefault("PYTHONUTF8", "1")
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def _resolve_asset_path(rel_path: str) -> Path:
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return base / rel_path


def _detect_window_geometry(webview_mod) -> tuple[int, int, bool]:
    """Compute an auto-scaled window size based on the primary display's logical work area."""
    screen_w, screen_h = 0, 0
    try:
        screens = getattr(webview_mod, "screens", None)
        if screens:
            s0 = screens[0]
            screen_w = int(getattr(s0, "width", 0) or 0)
            screen_h = int(getattr(s0, "height", 0) or 0)
    except Exception:
        pass

    if (screen_w <= 0 or screen_h <= 0) and os.name == "nt":
        try:
            import ctypes
            user32 = ctypes.windll.user32
            screen_w = int(user32.GetSystemMetrics(0))
            screen_h = int(user32.GetSystemMetrics(1))
        except Exception:
            pass

    if screen_w <= 0 or screen_h <= 0:
        return (1440, 900, False)

    # On compact / high-DPI logical screens (< 1480px wide), start maximized so tables never clip
    if screen_w < 1480 or screen_h < 860:
        w = max(960, screen_w - 40)
        h = max(640, screen_h - 80)
        return (w, h, True)

    w = min(int(screen_w * 0.90), 1640)
    h = min(int(screen_h * 0.88), 1000)
    return (w, h, False)


def _launch_desktop_window(local_url: str, server: ReusableThreadingHTTPServer) -> bool:
    """Launch a native Desktop App window using pywebview. Returns False if unavailable."""
    try:
        import webview  # type: ignore
    except Exception:
        return False

    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("ModalStudio.Desktop.App")
        except Exception:
            pass

    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    storage_dir = Path.home() / ".modal_studio" / "webview"
    try:
        storage_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass

    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    webview.settings["ALLOW_DOWNLOADS"] = True

    win_w, win_h, start_maximized = _detect_window_geometry(webview)
    icon_png = _resolve_asset_path("assets/icon.png")
    start_kwargs = {"private_mode": False, "storage_path": str(storage_dir)}
    if icon_png.exists() and sys.platform.startswith("linux"):
        start_kwargs["icon"] = str(icon_png)

    try:
        webview.create_window(
            "Modal Studio",
            local_url,
            width=win_w,
            height=win_h,
            min_size=(900, 600),
            resizable=True,
            maximized=start_maximized,
            background_color="#090d11",
        )
        webview.start(**start_kwargs)
        return True
    except Exception as exc:
        append_log("DESKTOP_FALLBACK", f"pywebview failed ({exc}); falling back to browser mode")
        return False
    finally:
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass


def main() -> None:
    multiprocessing.freeze_support()
    _force_utf8_stdio()
    if len(sys.argv) >= 2 and sys.argv[1] == "--modal-cli":
        sys.argv = ["modal"] + sys.argv[2:]
        from modal.__main__ import main as modal_main
        modal_main()
        return

    parser = argparse.ArgumentParser(description="Modal Studio - Desktop App, Local & LAN Control Center for modal.com")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1, use 0.0.0.0 for LAN)")
    parser.add_argument("--lan", action="store_true", help="Expose on local network (shortcut for --host 0.0.0.0 --web)")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on (default: 8765)")
    parser.add_argument("--web", action="store_true", help="Run in web browser mode instead of Desktop App window")
    parser.add_argument("--no-browser", action="store_true", help="Do not automatically open browser (implies --web)")
    args = parser.parse_args()

    use_desktop = not (args.web or args.no_browser or args.lan)
    bind_host = "0.0.0.0" if args.lan else args.host
    is_lan = bind_host in ("0.0.0.0", "::", "")
    local_host = "127.0.0.1" if is_lan else bind_host

    try:
        server = ReusableThreadingHTTPServer((bind_host, args.port), ModalStudioHandler)
    except OSError:
        if use_desktop:
            # If default port is already in use, pick a free ephemeral port so the Desktop App still launches
            server = ReusableThreadingHTTPServer((bind_host, 0), ModalStudioHandler)
        else:
            raise

    actual_port = int(server.server_address[1])
    local_url = f"http://{local_host}:{actual_port}"
    lan_urls = [f"http://{ip}:{actual_port}" for ip in get_lan_ips()] if is_lan else []

    RUNTIME_INFO.update({
        "host": bind_host,
        "port": actual_port,
        "lan": is_lan,
        "lan_urls": lan_urls,
        "os": platform.system(),
        "desktop": use_desktop,
    })

    append_log("SERVER", f"Modal Studio started at {local_url} (bind={bind_host}, lan={is_lan}, desktop={use_desktop}) on {platform.system()}")

    if use_desktop and _can_open_browser():
        if _launch_desktop_window(local_url, server):
            append_log("SERVER", "Modal Studio desktop window closed.")
            return
        # If pywebview failed and closed server, recreate server for browser fallback
        server = ReusableThreadingHTTPServer((bind_host, actual_port), ModalStudioHandler)

    def _shutdown_handler(signum, _frame):
        raise KeyboardInterrupt

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown_handler)

    if sys.stdout is not None:
        print("============================================================")
        print(f"  Modal Studio ({platform.system()} - Visual Control Center for modal.com)")
        print(f"  Local URL  : {local_url}")
        if is_lan:
            if lan_urls:
                for u in lan_urls:
                    print(f"  LAN URL    : {u}")
            else:
                print(f"  LAN Bind   : http://0.0.0.0:{actual_port} (check your machine's LAN IP)")
            print("  Security   : LAN mode exposes local CLI & file controls to your network.")
        print(f"  Log File   : {LOG_FILE}")
        print("  Press Ctrl+C to stop.")
        print("============================================================")

    if not args.no_browser and _can_open_browser():
        threading.Timer(0.6, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        if sys.stdout is not None:
            print("\nShutting down Modal Studio...")
        append_log("SERVER", "Modal Studio stopped.")
        server.server_close()


if __name__ == "__main__":
    main()
