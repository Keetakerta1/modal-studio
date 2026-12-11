#!/usr/bin/env python3
"""
Modal Studio - Cross-Platform Local & LAN Web UI Control Center for modal.com
Zero external dependencies (Python 3 stdlib + existing `modal` CLI).

Usage:
    python3 modal_studio.py
    python3 modal_studio.py --lan
    python3 modal_studio.py --host 0.0.0.0 --port 8765 --no-browser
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


def main() -> None:
    multiprocessing.freeze_support()
    _force_utf8_stdio()
    if len(sys.argv) >= 2 and sys.argv[1] == "--modal-cli":
        sys.argv = ["modal"] + sys.argv[2:]
        from modal.__main__ import main as modal_main
        modal_main()
        return

    parser = argparse.ArgumentParser(description="Modal Studio - Local & LAN Web UI for modal.com")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1, use 0.0.0.0 for LAN)")
    parser.add_argument("--lan", action="store_true", help="Expose on local network (shortcut for --host 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8765, help="Port to listen on (default: 8765)")
    parser.add_argument("--no-browser", action="store_true", help="Do not automatically open browser")
    args = parser.parse_args()

    bind_host = "0.0.0.0" if args.lan else args.host
    is_lan = bind_host in ("0.0.0.0", "::", "")
    local_host = "127.0.0.1" if is_lan else bind_host
    local_url = f"http://{local_host}:{args.port}"
    lan_urls = [f"http://{ip}:{args.port}" for ip in get_lan_ips()] if is_lan else []

    RUNTIME_INFO.update({
        "host": bind_host,
        "port": args.port,
        "lan": is_lan,
        "lan_urls": lan_urls,
        "os": platform.system(),
    })

    server = ReusableThreadingHTTPServer((bind_host, args.port), ModalStudioHandler)

    def _shutdown_handler(signum, _frame):
        raise KeyboardInterrupt

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown_handler)

    print("============================================================")
    print(f"  Modal Studio ({platform.system()} - Visual Control Center for modal.com)")
    print(f"  Local URL  : {local_url}")
    if is_lan:
        if lan_urls:
            for u in lan_urls:
                print(f"  LAN URL    : {u}")
        else:
            print(f"  LAN Bind   : http://<your-lan-ip>:{args.port}")
    print(f"  Log file   : {LOG_FILE}")
    print("  Press Ctrl+C to stop")
    print("============================================================")
    append_log("SERVER", f"Modal Studio started at {local_url} (bind={bind_host}, lan={is_lan}) on {platform.system()}")

    if not args.no_browser and _can_open_browser():
        threading.Timer(0.6, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Modal Studio...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
