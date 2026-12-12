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
import subprocess
import secrets
import json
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
from backend.server import ModalStudioHandler, get_active_run_commands, terminate_active_processes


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


_SINGLE_INSTANCE_HANDLE = None


def _acquire_single_instance_or_focus() -> bool:
    """Ensure only one Desktop App instance runs. Focuses the existing window and returns False if already running."""
    global _SINGLE_INSTANCE_HANDLE
    if os.name == "nt":
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            user32 = ctypes.windll.user32
            mutex = kernel32.CreateMutexW(None, False, "Local\\ModalStudio_Desktop_SingleInstance")
            if mutex:
                last_err = kernel32.GetLastError()
                if last_err == 183:  # ERROR_ALREADY_EXISTS
                    kernel32.CloseHandle(mutex)
                    hwnd = user32.FindWindowW(None, "Modal Studio")
                    if hwnd:
                        user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                        user32.SetForegroundWindow(hwnd)
                    return False
                _SINGLE_INSTANCE_HANDLE = mutex
        except Exception:
            pass
        return True

    try:
        import fcntl
        lock_dir = Path.home() / ".modal_studio"
        lock_dir.mkdir(parents=True, exist_ok=True)
        lock_fp = open(lock_dir / "desktop.lock", "w", encoding="utf-8")
        fcntl.flock(lock_fp.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        lock_fp.write(str(os.getpid()))
        lock_fp.flush()
        _SINGLE_INSTANCE_HANDLE = lock_fp
    except OSError:
        if sys.platform == "darwin":
            try:
                subprocess.Popen(
                    ["osascript", "-e", 'tell application "ModalStudio" to activate'],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except Exception:
                pass
        return False
    except Exception:
        pass
    return True


def _apply_windows_titlebar_icon(icon_ico: Path) -> None:
    """Explicitly apply custom .ico to the native Windows titlebar & taskbar icon."""
    if os.name != "nt" or not icon_ico.exists():
        return
    try:
        import ctypes
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, "Modal Studio")
        if not hwnd:
            return
        IMAGE_ICON = 1
        LR_LOADFROMFILE = 0x0010
        WM_SETICON = 0x0080
        hicon_small = user32.LoadImageW(None, str(icon_ico), IMAGE_ICON, 16, 16, LR_LOADFROMFILE)
        hicon_big = user32.LoadImageW(None, str(icon_ico), IMAGE_ICON, 32, 32, LR_LOADFROMFILE)
        if hicon_small:
            user32.SendMessageW(hwnd, WM_SETICON, 0, hicon_small)
        if hicon_big:
            user32.SendMessageW(hwnd, WM_SETICON, 1, hicon_big)
    except Exception:
        pass


def _confirm_close_if_busy(win) -> bool:
    """Ask confirmation before closing the Desktop App if serve/run/deploy tasks are still active."""
    active = get_active_run_commands()
    if not active:
        return True
    shown = active[:3]
    lines = "\n".join(f"• {c[:90]}" for c in shown)
    if len(active) > 3:
        lines += f"\n• ...and {len(active) - 3} more"
    noun = "task is" if len(active) == 1 else "tasks are"
    msg = (
        f"{len(active)} active {noun} still running:\n\n"
        f"{lines}\n\n"
        "Closing Modal Studio will stop them immediately. Are you sure you want to exit?"
    )
    if os.name == "nt":
        try:
            import ctypes
            user32 = ctypes.windll.user32
            hwnd = user32.FindWindowW(None, "Modal Studio")
            MB_YESNO = 0x00000004
            MB_ICONWARNING = 0x00000030
            MB_DEFBUTTON2 = 0x00000100
            MB_SYSTEMMODAL = 0x00001000
            IDYES = 6
            res = user32.MessageBoxW(hwnd or 0, msg, "Modal Studio — Active Tasks Running", MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SYSTEMMODAL)
            return res == IDYES
        except Exception:
            return True
    try:
        return bool(win.create_confirmation_dialog("Modal Studio — Active Tasks Running", msg))
    except Exception:
        return True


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


_WINDOW_STATE_FILE = Path.home() / ".modal_studio" / "window.json"


def _load_window_state(webview_mod) -> dict:
    try:
        if not _WINDOW_STATE_FILE.exists():
            return {}
        data = json.loads(_WINDOW_STATE_FILE.read_text(encoding="utf-8"))
        w = int(data.get("width", 0))
        h = int(data.get("height", 0))
        x = data.get("x")
        y = data.get("y")
        if w < 900 or h < 600:
            return {}
        screens = getattr(webview_mod, "screens", None) or []
        if x is not None and y is not None:
            x, y = int(x), int(y)
            if screens:
                visible = False
                for s in screens:
                    sx = int(getattr(s, "x", 0) or 0)
                    sy = int(getattr(s, "y", 0) or 0)
                    sw = int(getattr(s, "width", 0) or 0)
                    sh = int(getattr(s, "height", 0) or 0)
                    if sx - 120 <= x < sx + sw - 120 and sy - 40 <= y < sy + sh - 80:
                        visible = True
                        break
                if not visible:
                    x, y = None, None
            elif x < -100 or y < -40:
                x, y = None, None
        return {"width": w, "height": h, "x": x, "y": y}
    except Exception:
        return {}


def _save_window_state(win) -> None:
    try:
        w = int(getattr(win, "width", 0) or 0)
        h = int(getattr(win, "height", 0) or 0)
        x = getattr(win, "x", None)
        y = getattr(win, "y", None)
        if w >= 900 and h >= 600:
            _WINDOW_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
            payload = {"width": w, "height": h}
            if x is not None and y is not None:
                payload["x"] = int(x)
                payload["y"] = int(y)
            _WINDOW_STATE_FILE.write_text(json.dumps(payload), encoding="utf-8")
    except Exception:
        pass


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
    saved_state = _load_window_state(webview)
    win_x, win_y = None, None
    if saved_state:
        win_w = saved_state["width"]
        win_h = saved_state["height"]
        win_x = saved_state.get("x")
        win_y = saved_state.get("y")
        start_maximized = False
    icon_png = _resolve_asset_path("assets/icon.png")
    start_kwargs = {"private_mode": False, "storage_path": str(storage_dir)}
    if icon_png.exists() and sys.platform.startswith("linux"):
        start_kwargs["icon"] = str(icon_png)

    icon_ico = _resolve_asset_path("assets/icon.ico")
    try:
        create_kwargs = dict(
            width=win_w,
            height=win_h,
            min_size=(900, 600),
            resizable=True,
            maximized=start_maximized,
            background_color="#090d11",
        )
        if win_x is not None and win_y is not None:
            create_kwargs["x"] = win_x
            create_kwargs["y"] = win_y
        win = webview.create_window("Modal Studio", local_url, **create_kwargs)

        def _on_closing():
            if not _confirm_close_if_busy(win):
                return False
            _save_window_state(win)
            return True

        try:
            win.events.closing += _on_closing
        except Exception:
            pass
        if os.name == "nt" and icon_ico.exists():
            try:
                win.events.shown += lambda: _apply_windows_titlebar_icon(icon_ico)
            except Exception:
                pass
        webview.start(**start_kwargs)
        return True
    except Exception as exc:
        append_log("DESKTOP_FALLBACK", f"pywebview failed ({exc}); falling back to browser mode")
        return False
    finally:
        terminate_active_processes()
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
    parser.add_argument("--token", default="", help="Access token for LAN mode (auto-generated when --lan is used)")
    args = parser.parse_args()

    use_desktop = not (args.web or args.no_browser or args.lan)
    if use_desktop and not _acquire_single_instance_or_focus():
        return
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
    auth_token = args.token.strip() or (secrets.token_urlsafe(12) if is_lan else "")
    tok_qs = f"/?token={auth_token}" if auth_token else ""
    local_url = f"http://{local_host}:{actual_port}{tok_qs}"
    lan_urls = [f"http://{ip}:{actual_port}{tok_qs}" for ip in get_lan_ips()] if is_lan else []

    RUNTIME_INFO.update({
        "host": bind_host,
        "port": actual_port,
        "lan": is_lan,
        "lan_urls": lan_urls,
        "auth_token": auth_token,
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
            if auth_token:
                print(f"  LAN Token  : {auth_token} (included in URLs above)")
            print("  Security   : LAN mode is protected by an access token; share the URL only with trusted devices.")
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
        terminate_active_processes()
        append_log("SERVER", "Modal Studio stopped.")
        server.server_close()


if __name__ == "__main__":
    main()
