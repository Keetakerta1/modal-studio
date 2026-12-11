"""Modal CLI execution, JSON normalization, diagnostics, health, and pre-flight checks."""

import ast
import datetime
import importlib.util
import json
import os
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.config import APP_DIR, LOG_FILE, append_log, modal_subprocess_env, strip_ansi

_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0


def detect_modal_cmd() -> Optional[List[str]]:
    """Return the base command to invoke Modal CLI, or None if not installed."""
    if getattr(sys, "frozen", False) and importlib.util.find_spec("modal") is not None:
        return [sys.executable, "--modal-cli"]
    modal_bin = shutil.which("modal")
    if modal_bin:
        return [modal_bin]
    candidates = [
        Path(sys.executable).parent / ("modal.exe" if os.name == "nt" else "modal"),
        Path.home() / ".local" / "bin" / "modal",
        Path("/opt/homebrew/bin/modal"),
        Path("/usr/local/bin/modal"),
    ]
    for cand in candidates:
        if cand.exists() and cand.is_file():
            return [str(cand)]
    try:
        res = subprocess.run(
            [sys.executable, "-m", "modal", "--version"],
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=_NO_WINDOW,
        )
        if res.returncode == 0:
            return [sys.executable, "-m", "modal"]
    except Exception:
        pass
    return None


def normalize_key(key: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", key.strip().lower()).strip("_")


def normalize_records(data: Any) -> List[Dict[str, Any]]:
    """Normalize Modal CLI --json output across older and newer CLI versions."""
    if isinstance(data, dict):
        for val in data.values():
            if isinstance(val, list):
                data = val
                break
        else:
            data = [data]
    if not isinstance(data, list):
        return []
    out = []
    for item in data:
        if isinstance(item, dict):
            out.append({normalize_key(k): v for k, v in item.items()})
        else:
            out.append({"value": item})
    return out


def run_modal(
    args: List[str],
    env_name: Optional[str] = None,
    timeout: int = 30,
    cwd: Optional[str] = None,
    redact_log: bool = False,
) -> Dict[str, Any]:
    """Execute a Modal CLI command safely without shell=True."""
    base = detect_modal_cmd()
    if not base:
        return {
            "ok": False,
            "error": "Modal CLI not found. Install it with `pip install modal`.",
            "command": "modal " + " ".join(args),
            "stdout": "",
            "stderr": "",
        }

    full_args = list(base) + list(args)
    if env_name and env_name.strip() and "--env" not in args and "-e" not in args:
        full_args.extend(["--env", env_name.strip()])

    display_cmd = "modal [redacted]" if redact_log else ("modal " + " ".join(full_args[len(base):]))
    try:
        proc = subprocess.run(
            full_args,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            cwd=cwd or os.getcwd(),
            env=modal_subprocess_env(),
            creationflags=_NO_WINDOW,
        )
        if proc.returncode != 0:
            append_log("CLI_ERROR", f"{display_cmd} (exit {proc.returncode})\n{proc.stderr.strip() or proc.stdout.strip()}")
        return {
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "command": display_cmd,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "error": proc.stderr.strip() if proc.returncode != 0 else "",
        }
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "error": f"Command timed out after {timeout}s.",
            "command": display_cmd,
            "stdout": "",
            "stderr": "",
        }
    except Exception as exc:
        return {
            "ok": False,
            "error": str(exc),
            "command": display_cmd,
            "stdout": "",
            "stderr": "",
        }


def parse_json_output(stdout: str) -> Any:
    text = stdout.strip()
    if not text:
        return []
    start_arr = text.find("[")
    start_obj = text.find("{")
    starts = [i for i in (start_arr, start_obj) if i != -1]
    if starts:
        text = text[min(starts):]
    return json.loads(text)


def build_diagnostic_report(extra_output: str = "", history: Optional[List[Dict[str, Any]]] = None) -> str:
    """Build a full diagnostic log bundle for troubleshooting."""
    base = detect_modal_cmd()
    ver = run_modal(["--version"], timeout=10)["stdout"].strip() if base else "not installed"
    lines = [
        "=== Modal Studio Diagnostic Log ===",
        f"Generated: {datetime.datetime.now().isoformat(timespec='seconds')}",
        f"OS: {platform.system()} {platform.release()} ({platform.platform()})",
        f"Python: {sys.version.splitlines()[0]}",
        f"Modal CLI: {ver}",
        f"App Dir: {APP_DIR}",
        f"Working Dir: {os.getcwd()}",
        f"Log File: {LOG_FILE}",
        "",
    ]
    if extra_output.strip():
        lines.append("=== Latest Live Output ===")
        lines.append(extra_output.strip())
        lines.append("")
    if history:
        lines.append("=== Recent UI Command History ===")
        for h in history[:30]:
            status = "OK" if h.get("ok") else f"ERR: {h.get('detail', '')}"
            lines.append(f"[{h.get('ts', '')}] $ {h.get('cmd', '')} -> {status}")
        lines.append("")
    if LOG_FILE.exists():
        lines.append("=== modal_studio.log (tail) ===")
        tail = LOG_FILE.read_text(encoding="utf-8", errors="replace")[-32000:]
        lines.append(tail.strip())
    return "\n".join(lines) + "\n"


def inspect_modal_python_file(file_target: str, env_name: str = "") -> Dict[str, Any]:
    """Static pre-flight check on a local Modal Python file (syntax, GPUs, secrets, volumes)."""
    raw_path = file_target.split("::")[0].strip()
    if not raw_path:
        return {"ok": False, "error": "Please enter or select a Python file path first."}
    fp = Path(raw_path).expanduser()
    if not fp.is_absolute():
        fp = (Path.cwd() / fp).resolve()
    if not fp.exists() or not fp.is_file():
        return {"ok": False, "error": f"File not found: {fp}"}

    try:
        code = fp.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return {"ok": False, "error": f"Cannot read file: {exc}"}

    try:
        ast.parse(code, filename=str(fp))
        syntax_ok = True
        syntax_err = ""
    except SyntaxError as exc:
        syntax_ok = False
        syntax_err = f"Line {exc.lineno}: {exc.msg}"

    gpus = sorted(set(re.findall(r'gpu\s*=\s*["\']([^"\']+)["\']', code)))
    secrets_used = sorted(set(re.findall(r'Secret\.from_name\(\s*["\']([^"\']+)["\']', code)))
    volumes_used = sorted(set(re.findall(r'Volume\.from_name\(\s*["\']([^"\']+)["\']', code)))
    has_modal_import = bool(re.search(r'(?:^|\n)\s*(?:import\s+modal|from\s+modal\s+import)', code))

    missing_secrets: List[str] = []
    missing_volumes: List[str] = []
    if secrets_used:
        s_res = run_modal(["secret", "list", "--json"], env_name=env_name, timeout=15)
        if s_res["ok"]:
            try:
                existing = {str(r.get("name", r.get("secret_name", ""))) for r in normalize_records(parse_json_output(s_res["stdout"]))}
                missing_secrets = [s for s in secrets_used if s not in existing]
            except Exception:
                pass
    if volumes_used:
        v_res = run_modal(["volume", "list", "--json"], env_name=env_name, timeout=15)
        if v_res["ok"]:
            try:
                existing = {str(r.get("name", r.get("volume_name", ""))) for r in normalize_records(parse_json_output(v_res["stdout"]))}
                missing_volumes = [v for v in volumes_used if v not in existing]
            except Exception:
                pass

    return {
        "ok": True,
        "path": str(fp),
        "size_bytes": fp.stat().st_size,
        "syntax_ok": syntax_ok,
        "syntax_error": syntax_err,
        "has_modal_import": has_modal_import,
        "gpus": gpus,
        "secrets_used": secrets_used,
        "volumes_used": volumes_used,
        "missing_secrets": missing_secrets,
        "missing_volumes": missing_volumes,
    }


def run_health_check(env_name: str = "") -> Dict[str, Any]:
    """Run a comprehensive workspace health check."""
    checks: List[Dict[str, Any]] = []
    base = detect_modal_cmd()
    checks.append({
        "name": "Modal CLI Binary",
        "ok": base is not None,
        "detail": " ".join(base) if base else "Not found in PATH (pip install modal)",
    })
    if not base:
        return {"ok": True, "checks": checks}

    ver = run_modal(["--version"], timeout=10)
    checks.append({
        "name": "CLI Version",
        "ok": ver["ok"],
        "detail": ver["stdout"].strip() or ver["error"],
    })

    tok = run_modal(["token", "info"], timeout=15)
    checks.append({
        "name": "Authentication Token",
        "ok": tok["ok"],
        "detail": "Active token verified" if tok["ok"] else (tok["error"] or "Run `modal token new`"),
    })

    prof = run_modal(["profile", "current"], timeout=10)
    checks.append({
        "name": "Active Profile",
        "ok": prof["ok"],
        "detail": prof["stdout"].strip() if prof["ok"] else "default",
    })

    if tok["ok"]:
        c_res = run_modal(["container", "list", "--json"], env_name=env_name, timeout=15)
        c_count = 0
        if c_res["ok"]:
            try:
                c_count = len(normalize_records(parse_json_output(c_res["stdout"])))
            except Exception:
                pass
        checks.append({
            "name": "Running Containers (Billing Check)",
            "ok": True,
            "warn": c_count > 0,
            "detail": f"{c_count} container(s) currently active" if c_count else "0 active containers (no idle GPU cost)",
        })

    return {"ok": True, "checks": checks}
