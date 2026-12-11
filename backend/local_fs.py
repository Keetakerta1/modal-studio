"""Native OS file/folder pickers and built-in local directory explorer (Windows/macOS/Linux)."""

import json
import os
import shutil
import string
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0


def _has_linux_display() -> bool:
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _mac_osascript_file(py_only: bool, start_dir: str) -> Optional[str]:
    type_clause = 'of type {"py"}' if py_only else ""
    script = (
        f'set defaultLoc to POSIX file {json.dumps(start_dir)}\n'
        f'try\n'
        f'  set picked to choose file with prompt "Select Python File" {type_clause} default location defaultLoc\n'
        f'  return POSIX path of picked\n'
        f'on error number -128\n'
        f'  return ""\n'
        f'end try'
    )
    res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=120)
    if res.returncode == 0:
        return res.stdout.strip()
    return None


def _mac_osascript_dir(start_dir: str) -> Optional[str]:
    script = (
        f'set defaultLoc to POSIX file {json.dumps(start_dir)}\n'
        f'try\n'
        f'  set picked to choose folder with prompt "Select Folder" default location defaultLoc\n'
        f'  return POSIX path of picked\n'
        f'on error number -128\n'
        f'  return ""\n'
        f'end try'
    )
    res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=120)
    if res.returncode == 0:
        return res.stdout.strip()
    return None


def _win_ps_dialog(is_dir: bool, py_only: bool, start_dir: str) -> Optional[str]:
    safe_dir = start_dir.replace("'", "''")
    if is_dir:
        ps = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
            f"$d.SelectedPath = '{safe_dir}'; "
            "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }"
        )
    else:
        flt = "Python files (*.py)|*.py|All files (*.*)|*.*" if py_only else "All files (*.*)|*.*"
        ps = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$d = New-Object System.Windows.Forms.OpenFileDialog; "
            f"$d.InitialDirectory = '{safe_dir}'; "
            f"$d.Filter = '{flt}'; "
            "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }"
        )
    res = subprocess.run(
        ["powershell", "-NoProfile", "-STA", "-Command", ps],
        capture_output=True,
        text=True,
        timeout=120,
        creationflags=_NO_WINDOW,
    )
    if res.returncode == 0:
        return res.stdout.strip()
    return None


def _linux_desktop_dialog(is_dir: bool, py_only: bool, start_dir: str) -> Optional[str]:
    if shutil.which("zenity"):
        cmd = ["zenity", "--file-selection", f"--filename={start_dir.rstrip('/')}/"]
        if is_dir:
            cmd.append("--directory")
        elif py_only:
            cmd.append("--file-filter=Python files (*.py) | *.py")
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if res.returncode in (0, 1):
            return res.stdout.strip() if res.returncode == 0 else ""
    if shutil.which("kdialog"):
        cmd = ["kdialog", "--getexistingdirectory" if is_dir else "--getopenfilename", start_dir]
        if not is_dir and py_only:
            cmd.append("*.py|Python files")
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if res.returncode in (0, 1):
            return res.stdout.strip() if res.returncode == 0 else ""
    return None


def open_native_file_dialog(py_only: bool = True, initial_dir: Optional[str] = None) -> Dict[str, Any]:
    """Open an OS-native file dialog (macOS osascript, Windows/Linux tkinter + zenity/kdialog fallback)."""
    start_dir = initial_dir or os.getcwd()
    try:
        if sys.platform == "darwin":
            mac_path = _mac_osascript_file(py_only, start_dir)
            if mac_path is not None:
                return {"ok": True, "path": mac_path}
        if sys.platform == "win32" and getattr(sys, "frozen", False):
            win_path = _win_ps_dialog(False, py_only, start_dir)
            if win_path is not None:
                return {"ok": True, "path": win_path}

        if sys.platform.startswith("linux") and not _has_linux_display():
            return {
                "ok": False,
                "error": "Headless Linux detected (no DISPLAY/WAYLAND_DISPLAY). Use the built-in Folder Explorer instead.",
            }

        filetypes = [("Python files", "*.py"), ("All files", "*.*")] if py_only else [("All files", "*.*")]
        code = (
            "import json, tkinter as tk\n"
            "from tkinter import filedialog\n"
            "root = tk.Tk()\n"
            "root.withdraw()\n"
            "try:\n"
            "    root.attributes('-topmost', True)\n"
            "except Exception:\n"
            "    pass\n"
            f"path = filedialog.askopenfilename(initialdir={start_dir!r}, filetypes={filetypes!r})\n"
            "root.destroy()\n"
            "print(json.dumps({'path': path or ''}))\n"
        )
        res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
        if res.returncode == 0:
            payload = json.loads(res.stdout.strip() or "{}")
            return {"ok": True, "path": payload.get("path", "")}

        if sys.platform.startswith("linux"):
            lin_path = _linux_desktop_dialog(False, py_only, start_dir)
            if lin_path is not None:
                return {"ok": True, "path": lin_path}

        return {
            "ok": False,
            "error": "Native file dialog is unavailable in this environment. Use the built-in Folder Explorer instead.",
            "detail": res.stderr.strip(),
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "File picker timed out."}
    except Exception as exc:
        return {"ok": False, "error": f"Could not open native dialog: {exc}"}


def open_native_dir_dialog(initial_dir: Optional[str] = None) -> Dict[str, Any]:
    """Open an OS-native folder selection dialog across Windows, macOS, and Linux."""
    start_dir = initial_dir or os.getcwd()
    try:
        if sys.platform == "darwin":
            mac_path = _mac_osascript_dir(start_dir)
            if mac_path is not None:
                return {"ok": True, "path": mac_path}
        if sys.platform == "win32" and getattr(sys, "frozen", False):
            win_path = _win_ps_dialog(True, False, start_dir)
            if win_path is not None:
                return {"ok": True, "path": win_path}

        if sys.platform.startswith("linux") and not _has_linux_display():
            return {
                "ok": False,
                "error": "Headless Linux detected (no DISPLAY/WAYLAND_DISPLAY). Use the built-in Folder Explorer instead.",
            }

        code = (
            "import json, tkinter as tk\n"
            "from tkinter import filedialog\n"
            "root = tk.Tk()\n"
            "root.withdraw()\n"
            "try:\n"
            "    root.attributes('-topmost', True)\n"
            "except Exception:\n"
            "    pass\n"
            f"path = filedialog.askdirectory(initialdir={start_dir!r})\n"
            "root.destroy()\n"
            "print(json.dumps({'path': path or ''}))\n"
        )
        res = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
        if res.returncode == 0:
            payload = json.loads(res.stdout.strip() or "{}")
            return {"ok": True, "path": payload.get("path", "")}

        if sys.platform.startswith("linux"):
            lin_path = _linux_desktop_dialog(True, False, start_dir)
            if lin_path is not None:
                return {"ok": True, "path": lin_path}

        return {"ok": False, "error": "Native folder dialog unavailable.", "detail": res.stderr.strip()}
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "Folder picker timed out."}
    except Exception as exc:
        return {"ok": False, "error": f"Could not open folder dialog: {exc}"}


def _list_os_roots() -> List[str]:
    if os.name == "nt":
        return [f"{d}:\\" for d in string.ascii_uppercase if Path(f"{d}:\\").exists()]
    roots = ["/", str(Path.home().resolve())]
    for extra in ("/Volumes", "/mnt", "/media"):
        if Path(extra).exists():
            roots.append(extra)
    return roots


def browse_local_dir(dir_path: Optional[str] = None, py_only: bool = False) -> Dict[str, Any]:
    """List directories and files in a local folder for the built-in file picker."""
    try:
        target = Path(dir_path).expanduser().resolve() if dir_path else Path.cwd().resolve()
        if not target.exists() or not target.is_dir():
            target = Path.cwd().resolve()

        entries = []
        for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if item.name.startswith("."):
                continue
            is_dir = item.is_dir()
            if not is_dir and py_only and item.suffix.lower() != ".py":
                continue
            try:
                size = item.stat().st_size if not is_dir else None
            except OSError:
                size = None
            entries.append({
                "name": item.name,
                "path": str(item),
                "is_dir": is_dir,
                "size": size,
            })

        parent = str(target.parent) if target.parent != target else None
        return {
            "ok": True,
            "current": str(target),
            "parent": parent,
            "home": str(Path.home().resolve()),
            "cwd": str(Path.cwd().resolve()),
            "roots": _list_os_roots(),
            "os": sys.platform,
            "entries": entries,
        }
    except PermissionError:
        return {"ok": False, "error": "Permission denied for this directory."}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
