"""Core configuration, logging, subprocess environment, and staging helpers."""

import datetime
import os
import platform
import re
import shutil
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, Optional

LOG_LOCK = threading.Lock()
IS_FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_DIR = (
    Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    if IS_FROZEN
    else Path(__file__).resolve().parent.parent
)
APP_DIR = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parent.parent
WEB_DIR = BUNDLE_DIR / "web"
LOG_FILE = APP_DIR / "modal_studio.log"
MAX_LOG_BYTES = 512 * 1024  # 512 KB rolling limit
STAGING_ROOT = Path(tempfile.gettempdir()) / "modal_studio_drop"
RUNTIME_INFO: Dict[str, Any] = {
    "host": "127.0.0.1",
    "port": 8765,
    "lan": False,
    "lan_urls": [],
    "os": platform.system(),
    "standalone": IS_FROZEN,
}


def safe_staging_dir(batch_id: str) -> Optional[Path]:
    clean = re.sub(r"[^a-zA-Z0-9_-]", "", batch_id or "")
    if not clean:
        return None
    target = (STAGING_ROOT / clean).resolve()
    try:
        target.relative_to(STAGING_ROOT.resolve())
    except ValueError:
        return None
    return target


def cleanup_staging_batch(batch_id: str) -> None:
    d = safe_staging_dir(batch_id)
    if d and d.exists():
        shutil.rmtree(d, ignore_errors=True)


def append_log(category: str, message: str) -> None:
    """Append a timestamped UTF-8 entry to modal_studio.log next to this script."""
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    entry = f"[{ts}] [{category}] {message.rstrip()}\n"
    try:
        with LOG_LOCK:
            if LOG_FILE.exists() and LOG_FILE.stat().st_size > MAX_LOG_BYTES:
                existing = LOG_FILE.read_text(encoding="utf-8", errors="replace")
                LOG_FILE.write_text(existing[-MAX_LOG_BYTES // 2:], encoding="utf-8")
            with LOG_FILE.open("a", encoding="utf-8") as fh:
                fh.write(entry)
    except OSError:
        pass


ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


def modal_subprocess_env(color: bool = False) -> Dict[str, str]:
    """Force UTF-8 I/O on Windows and disable Rich Live TTY animation over pipes to prevent duplicate frames."""
    env = {
        **os.environ,
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
        "COLUMNS": "300",
        "LINES": "60",
        "RICH_FORCE_TERMINAL": "0",
    }
    if os.name != "nt":
        extra_bins = [
            str(Path.home() / ".local" / "bin"),
            "/opt/homebrew/bin",
            "/usr/local/bin",
        ]
        cur_path = env.get("PATH", "")
        parts = cur_path.split(os.pathsep) if cur_path else []
        for b in extra_bins:
            if b not in parts and Path(b).exists():
                parts.append(b)
        env["PATH"] = os.pathsep.join(parts)
    env.pop("FORCE_COLOR", None)
    env.pop("CLICOLOR_FORCE", None)
    if color:
        env.pop("NO_COLOR", None)
        env["TERM"] = "xterm-256color"
    else:
        env["NO_COLOR"] = "1"
        env["TERM"] = "dumb"
    return env
