"""HTTP and SSE request handler for Modal Studio."""

import datetime
import hashlib
import hmac
from http.cookies import SimpleCookie
import json
import os
import sys
import re
import shlex
import signal
import subprocess
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.config import (
    RUNTIME_INFO,
    APP_DIR,
    STAGING_ROOT,
    WEB_DIR,
    append_log,
    cleanup_staging_batch,
    modal_subprocess_env,
    safe_staging_dir,
    strip_ansi,
)
from backend.local_fs import (
    browse_local_dir,
    open_native_dir_dialog,
    open_native_file_dialog,
)
from backend.modal_cli import (
    build_diagnostic_report,
    detect_modal_cmd,
    inspect_modal_python_file,
    normalize_records,
    parse_json_output,
    run_health_check,
    run_modal,
)


_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0
_ACTIVE_PROCS_LOCK = threading.Lock()
_ACTIVE_PROCS: Dict[subprocess.Popen, str] = {}


def _kill_process_tree(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=5,
                creationflags=_NO_WINDOW,
            )
        except Exception:
            pass
    elif hasattr(os, "killpg"):
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            proc.wait(timeout=3)
        except Exception:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                pass
    if proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def _parse_size_to_bytes(val: Any) -> Optional[int]:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return int(val)
    if not isinstance(val, str):
        return None
    s = val.strip()
    if not s:
        return None
    if s.isdigit():
        return int(s)
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)$", s)
    if not m:
        return None
    num = float(m.group(1))
    unit = m.group(2).lower()
    mults = {
        "b": 1,
        "kb": 1000, "kib": 1024, "k": 1024,
        "mb": 1000**2, "mib": 1024**2, "m": 1024**2,
        "gb": 1000**3, "gib": 1024**3, "g": 1024**3,
        "tb": 1000**4, "tib": 1024**4, "t": 1024**4,
    }
    mult = mults.get(unit)
    return int(round(num * mult)) if mult else None


def _compute_volume_stats(name: str, vol_path: str, env_name: str = "") -> Dict[str, Any]:
    """Compute recursive file count, folder count, and total bytes under vol_path + per-child-folder breakdown."""
    norm_base = "/" + vol_path.strip("/") if vol_path.strip("/") else "/"
    base_prefix = "" if norm_base == "/" else norm_base.lstrip("/") + "/"

    total_bytes = 0
    total_files = 0
    total_folders = 0
    folders: Dict[str, Dict[str, int]] = {}

    def _record_entry(rel_full: str, is_dir: bool, size_bytes: int) -> None:
        nonlocal total_bytes, total_files, total_folders
        clean = rel_full.strip("/")
        if not clean:
            return
        if base_prefix:
            if not clean.startswith(base_prefix):
                return
            rel = clean[len(base_prefix):]
        else:
            rel = clean
        if not rel:
            return
        parts = rel.split("/")
        top_key = ("/" + base_prefix + parts[0]).rstrip("/")
        if is_dir:
            if len(parts) == 1:
                folders.setdefault(top_key, {"files": 0, "folders": 0, "bytes": 0})
            else:
                total_folders += 1
                finfo = folders.setdefault(top_key, {"files": 0, "folders": 0, "bytes": 0})
                finfo["folders"] += 1
            return
        total_files += 1
        total_bytes += max(0, size_bytes)
        if len(parts) >= 2:
            finfo = folders.setdefault(top_key, {"files": 0, "folders": 0, "bytes": 0})
            finfo["files"] += 1
            finfo["bytes"] += max(0, size_bytes)

    last_err = ""
    for attempt in range(3):
        total_bytes = 0
        total_files = 0
        total_folders = 0
        folders = {}
        try:
            import modal  # type: ignore
            vol = modal.Volume.from_name(name, environment_name=env_name or None)
            entries = vol.listdir(norm_base, recursive=True)
            for ent in entries:
                etype = str(getattr(ent, "type", "")).upper()
                is_dir = "DIRECTORY" in etype or getattr(ent, "type", None) == 2
                epath = str(getattr(ent, "path", "") or "")
                esize = int(getattr(ent, "size", 0) or 0)
                _record_entry(epath, is_dir, 0 if is_dir else esize)
            return {
                "ok": True,
                "path": norm_base,
                "total_bytes": total_bytes,
                "total_files": total_files,
                "total_folders": total_folders,
                "folders": folders,
            }
        except Exception as exc:
            last_err = str(exc)
            if attempt < 2:
                time.sleep(0.45 * (attempt + 1))
    return {"ok": False, "error": last_err}


def get_active_run_commands() -> List[str]:
    """Return active non-log streaming commands (e.g. modal serve, deploy, run) still running."""
    active: List[str] = []
    with _ACTIVE_PROCS_LOCK:
        dead = [p for p in _ACTIVE_PROCS if p.poll() is not None]
        for p in dead:
            _ACTIVE_PROCS.pop(p, None)
        for cmd_str in _ACTIVE_PROCS.values():
            low = cmd_str.lower()
            if low.startswith("modal app logs") or low.startswith("modal container logs"):
                continue
            active.append(cmd_str)
    return active


def terminate_active_processes() -> None:
    """Cleanly terminate all active streaming child processes (e.g. modal serve/run) on app exit."""
    with _ACTIVE_PROCS_LOCK:
        procs = list(_ACTIVE_PROCS.keys())
        _ACTIVE_PROCS.clear()
    for p in procs:
        _kill_process_tree(p)


class ModalStudioHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass

    def _send_json(self, payload: Dict[str, Any], status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _check_host_and_origin(self, require_same_origin: bool = False) -> bool:
        host_hdr = (self.headers.get("Host") or "").strip().lower()
        if not RUNTIME_INFO.get("lan") and host_hdr:
            # Strip port (handle IPv6 [::1]:port and host:port)
            if host_hdr.startswith("["):
                hostname = host_hdr.split("]")[0].lstrip("[")
            else:
                hostname = host_hdr.split(":")[0]
            if hostname not in ("127.0.0.1", "localhost", "::1"):
                return False
        if require_same_origin:
            origin = (self.headers.get("Origin") or "").strip()
            if origin and host_hdr:
                parsed_o = urllib.parse.urlparse(origin)
                if parsed_o.netloc.lower() != host_hdr:
                    return False
        return True

    def _check_auth(self, qs: Optional[Dict[str, List[str]]] = None) -> bool:
        token = str(RUNTIME_INFO.get("auth_token") or "").strip()
        if not token:
            return True
        hdr = (self.headers.get("X-Modal-Studio-Token") or "").strip()
        if hdr and hmac.compare_digest(hdr, token):
            return True
        if qs:
            q_tok = (qs.get("token", [""])[0] or "").strip()
            if q_tok and hmac.compare_digest(q_tok, token):
                return True
        raw_cookie = self.headers.get("Cookie") or ""
        if raw_cookie:
            try:
                c = SimpleCookie()
                c.load(raw_cookie)
                m = c.get("modal_studio_token")
                if m and hmac.compare_digest(m.value, token):
                    return True
            except Exception:
                pass
        return False

    def _send_static_file(self, file_path: Path, content_type: str, set_auth_cookie: str = "") -> None:
        if not file_path.exists() or not file_path.is_file():
            self._send_json({"ok": False, "error": f"Static asset not found: {file_path.name}"}, HTTPStatus.NOT_FOUND)
            return
        body = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        if set_auth_cookie:
            self.send_header("Set-Cookie", f"modal_studio_token={set_auth_cookie}; HttpOnly; SameSite=Lax; Path=/")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _stream_command(self, args: List[str], env_name: str = "", cwd: Optional[str] = None, force_progress: bool = False, cleanup_batch: str = "") -> None:
        base = detect_modal_cmd()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        def emit_raw(data: str, event: Optional[str] = None) -> bool:
            try:
                if event:
                    self.wfile.write(f"event: {event}\n".encode("utf-8"))
                self.wfile.write(f"data: {data}\n\n".encode("utf-8"))
                self.wfile.flush()
                return True
            except (BrokenPipeError, ConnectionResetError, OSError):
                return False

        def emit_chunk(chunk: str) -> bool:
            payload = json.dumps({"chunk": chunk}, ensure_ascii=False)
            return emit_raw(payload)

        if not base:
            emit_chunk("Modal CLI not found. Install it with `pip install modal`.\n")
            emit_raw("error", event="done")
            return

        full_args = list(base) + list(args)
        if env_name and "--env" not in args and "-e" not in args:
            full_args.extend(["--env", env_name])

        display_cmd = "modal " + " ".join(full_args[len(base):])
        append_log("STREAM_START", f"{display_cmd} (cwd={cwd or os.getcwd()})")
        proc = subprocess.Popen(
            full_args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
            cwd=cwd or os.getcwd(),
            start_new_session=(os.name != "nt"),
            creationflags=_NO_WINDOW,
            env={**modal_subprocess_env(color=True), **({"RICH_FORCE_TERMINAL": "1"} if force_progress else {})},
        )
        captured_tail: List[str] = []
        client_disconnected = False
        with _ACTIVE_PROCS_LOCK:
            _ACTIVE_PROCS[proc] = display_cmd
        try:
            assert proc.stdout is not None
            while True:
                chunk_bytes = proc.stdout.read1(2048) if hasattr(proc.stdout, "read1") else proc.stdout.read(512)
                if not chunk_bytes:
                    break
                text_chunk = chunk_bytes.decode("utf-8", errors="replace")
                for ln in strip_ansi(text_chunk).splitlines():
                    if ln.strip():
                        captured_tail.append(ln)
                        if len(captured_tail) > 80:
                            captured_tail.pop(0)
                if not emit_chunk(text_chunk):
                    client_disconnected = True
                    break
            if client_disconnected:
                append_log("STREAM_STOP", f"{display_cmd} stopped by client")
            else:
                rc = proc.wait(timeout=5)
                if rc != 0:
                    append_log("STREAM_ERROR", f"{display_cmd} exited with {rc}\n" + "\n".join(captured_tail[-25:]))
                else:
                    append_log("STREAM_OK", f"{display_cmd} exited with 0")
                emit_raw(f"exit code {rc}", event="done")
        except Exception as exc:
            append_log("STREAM_EXCEPTION", f"{display_cmd}: {exc}")
            emit_chunk(f"\nError: {exc}\n")
            emit_raw("error", event="done")
        finally:
            with _ACTIVE_PROCS_LOCK:
                _ACTIVE_PROCS.pop(proc, None)
            _kill_process_tree(proc)
            if cleanup_batch:
                cleanup_staging_batch(cleanup_batch)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)
        env_name = (qs.get("env", [""])[0] or "").strip()

        if path in ("/", "/index.html"):
            auth_tok = str(RUNTIME_INFO.get("auth_token") or "").strip()
            q_tok = (qs.get("token", [""])[0] or "").strip()
            cookie_val = auth_tok if (auth_tok and q_tok and hmac.compare_digest(q_tok, auth_tok)) else ""
            self._send_static_file(WEB_DIR / "index.html", "text/html; charset=utf-8", set_auth_cookie=cookie_val)
            return

        if path == "/static/styles.css":
            self._send_static_file(WEB_DIR / "styles.css", "text/css; charset=utf-8")
            return

        if path == "/static/app.js":
            self._send_static_file(WEB_DIR / "app.js", "application/javascript; charset=utf-8")
            return

        if path == "/static/icon.png":
            self._send_static_file(WEB_DIR / "icon.png", "image/png")
            return

        if path == "/favicon.ico":
            self._send_static_file(WEB_DIR / "favicon.ico", "image/x-icon")
            return

        if not self._check_host_and_origin(require_same_origin=False):
            self._send_json({"ok": False, "error": "Forbidden: invalid Host header."}, HTTPStatus.FORBIDDEN)
            return

        if path.startswith("/api/") and not self._check_auth(qs):
            self._send_json({"ok": False, "error": "Unauthorized: LAN access token required."}, HTTPStatus.UNAUTHORIZED)
            return

        if path == "/api/status":
            base = detect_modal_cmd()
            if not base:
                self._send_json({"ok": True, "installed": False, "authenticated": False, "network": RUNTIME_INFO})
                return
            ver = run_modal(["--version"], timeout=10)
            tok = run_modal(["token", "info"], timeout=15)
            prof = run_modal(["profile", "current"], timeout=10)
            profiles: List[str] = []
            prof_list = run_modal(["profile", "list", "--json"], timeout=10)
            if prof_list["ok"]:
                try:
                    recs = normalize_records(parse_json_output(prof_list["stdout"]))
                    profiles = [str(r.get("name", "")) for r in recs if r.get("name")]
                except Exception:
                    pass
            envs: List[str] = []
            if tok["ok"]:
                env_res = run_modal(["environment", "list", "--json"], timeout=15)
                if env_res["ok"]:
                    try:
                        records = normalize_records(parse_json_output(env_res["stdout"]))
                        envs = [str(r.get("name", "")) for r in records if r.get("name")]
                    except Exception:
                        pass
            self._send_json({
                "ok": True,
                "installed": True,
                "authenticated": tok["ok"],
                "version": ver["stdout"].strip() or "modal CLI",
                "profile": prof["stdout"].strip() if prof["ok"] else "default",
                "profiles": profiles,
                "environments": envs,
                "network": RUNTIME_INFO,
            })
            return

        if path == "/api/pick-file":
            py_only = (qs.get("py_only", ["1"])[0] or "1") == "1"
            self._send_json(open_native_file_dialog(py_only=py_only))
            return

        if path == "/api/pick-dir":
            self._send_json(open_native_dir_dialog())
            return

        if path == "/api/volume/ls-json":
            name = (qs.get("name", [""])[0] or "").strip()
            vol_path = (qs.get("path", ["/"])[0] or "/").strip() or "/"
            if not name:
                self._send_json({"ok": False, "error": "Volume name is required."}, HTTPStatus.BAD_REQUEST)
                return
            res = run_modal(["volume", "ls", "--json", name, vol_path], env_name=env_name, timeout=30)
            items = []
            if res["ok"]:
                try:
                    raw_records = normalize_records(parse_json_output(res["stdout"]))
                    for r in raw_records:
                        raw_fn = str(r.get("filename") or r.get("path") or r.get("name") or "").strip()
                        if not raw_fn:
                            continue
                        norm_full = "/" + raw_fn.lstrip("/")
                        display_name = norm_full.rstrip("/").split("/")[-1]
                        rtype = str(r.get("type") or "").lower()
                        is_dir = rtype in ("dir", "directory", "folder") or raw_fn.endswith("/")
                        size_val = r.get("size")
                        parsed_bytes = None if is_dir else _parse_size_to_bytes(size_val)
                        if parsed_bytes is not None:
                            size_val = parsed_bytes
                        mod_val = r.get("created_modified") or r.get("modified") or r.get("created_at") or "—"
                        items.append({
                            "name": display_name,
                            "path": norm_full.rstrip("/") or "/",
                            "is_dir": is_dir,
                            "size": None if is_dir else size_val,
                            "modified": str(mod_val),
                        })
                except Exception as exc:
                    res["ok"] = False
                    res["error"] = f"Failed to parse volume listing: {exc}"
            self._send_json({**res, "items": items})
            return

        if path == "/api/volume/stats":
            name = (qs.get("name", [""])[0] or "").strip()
            vol_path = (qs.get("path", ["/"])[0] or "/").strip() or "/"
            if not name:
                self._send_json({"ok": False, "error": "Volume name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(_compute_volume_stats(name, vol_path, env_name=env_name))
            return

        if path == "/api/volumes/sizes":
            raw_names = (qs.get("names", [""])[0] or "").strip()
            names = [n.strip() for n in raw_names.split(",") if n.strip()]
            if not names:
                self._send_json({"ok": True, "total_bytes": 0, "total_files": 0, "volumes": {}})
                return
            results: Dict[str, Any] = {}
            total_bytes = 0
            total_files = 0
            with ThreadPoolExecutor(max_workers=min(3, len(names))) as pool:
                futs = {pool.submit(_compute_volume_stats, n, "/", env_name): n for n in names}
                for fut, n in futs.items():
                    try:
                        st = fut.result(timeout=45)
                    except Exception as exc:
                        st = {"ok": False, "error": str(exc)}
                    results[n] = st
                    if st.get("ok"):
                        total_bytes += int(st.get("total_bytes") or 0)
                        total_files += int(st.get("total_files") or 0)
            self._send_json({
                "ok": True,
                "total_bytes": total_bytes,
                "total_files": total_files,
                "volumes": results,
            })
            return

        if path == "/api/fs/read":
            raw_p = (qs.get("path", [""])[0] or "").strip().strip('"').strip("'")
            file_part = raw_p.split("::")[0].strip()
            if not file_part:
                self._send_json({"ok": False, "error": "File path is required."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                target = Path(file_part).expanduser().resolve()
                if not target.exists() or not target.is_file():
                    self._send_json({"ok": False, "error": f"File not found: {file_part}"}, HTTPStatus.NOT_FOUND)
                    return
                size = target.stat().st_size
                if size > 2 * 1024 * 1024:
                    self._send_json({"ok": False, "error": "File is larger than 2 MB limit for inline editing."}, HTTPStatus.BAD_REQUEST)
                    return
                content = target.read_text(encoding="utf-8", errors="replace")
                self._send_json({
                    "ok": True,
                    "path": str(target),
                    "name": target.name,
                    "content": content,
                    "size": size,
                    "lines": content.count("\n") + 1,
                })
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/fs/browse":
            dir_path = (qs.get("path", [""])[0] or "").strip()
            py_only = (qs.get("py_only", ["0"])[0] or "0") == "1"
            self._send_json(browse_local_dir(dir_path or None, py_only=py_only))
            return

        if path == "/api/live-snapshot":
            def fetch_apps() -> Dict[str, Any]:
                r = run_modal(["app", "list", "--json"], env_name=env_name, timeout=20)
                items = []
                if r["ok"]:
                    try:
                        items = normalize_records(parse_json_output(r["stdout"]))
                    except Exception as exc:
                        r["ok"] = False
                        r["error"] = f"Failed to parse JSON output: {exc}"
                return {**r, "items": items}

            def fetch_containers() -> Dict[str, Any]:
                r = run_modal(["container", "list", "--json"], env_name=env_name, timeout=20)
                items = []
                if r["ok"]:
                    try:
                        items = normalize_records(parse_json_output(r["stdout"]))
                    except Exception as exc:
                        r["ok"] = False
                        r["error"] = f"Failed to parse JSON output: {exc}"
                return {**r, "items": items}

            with ThreadPoolExecutor(max_workers=2) as pool:
                f_apps = pool.submit(fetch_apps)
                f_cont = pool.submit(fetch_containers)
                apps_res = f_apps.result()
                cont_res = f_cont.result()

            self._send_json({
                "ok": apps_res["ok"] or cont_res["ok"],
                "apps": apps_res,
                "containers": cont_res,
                "ts": datetime.datetime.now().strftime("%H:%M:%S"),
            })
            return

        if path == "/api/apps":
            res = run_modal(["app", "list", "--json"], env_name=env_name)
            items = []
            if res["ok"]:
                try:
                    items = normalize_records(parse_json_output(res["stdout"]))
                except Exception as exc:
                    res["ok"] = False
                    res["error"] = f"Failed to parse JSON output: {exc}"
            self._send_json({**res, "items": items})
            return

        if path == "/api/app/info":
            app = (qs.get("app", [""])[0] or "").strip()
            if not app:
                self._send_json({"ok": False, "error": "App ID or name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["app", "info", app], env_name=env_name))
            return

        if path == "/api/app/history":
            app = (qs.get("app", [""])[0] or "").strip()
            if not app:
                self._send_json({"ok": False, "error": "App ID or name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["app", "history", app], env_name=env_name))
            return

        if path == "/api/containers":
            res = run_modal(["container", "list", "--json"], env_name=env_name)
            items = []
            if res["ok"]:
                try:
                    items = normalize_records(parse_json_output(res["stdout"]))
                except Exception as exc:
                    res["ok"] = False
                    res["error"] = f"Failed to parse JSON output: {exc}"
            self._send_json({**res, "items": items})
            return

        if path == "/api/volumes":
            res = run_modal(["volume", "list", "--json"], env_name=env_name)
            items = []
            if res["ok"]:
                try:
                    items = normalize_records(parse_json_output(res["stdout"]))
                except Exception as exc:
                    res["ok"] = False
                    res["error"] = f"Failed to parse JSON output: {exc}"
            self._send_json({**res, "items": items})
            return

        if path == "/api/volume/ls":
            name = (qs.get("name", [""])[0] or "").strip()
            if not name:
                self._send_json({"ok": False, "error": "Volume name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["volume", "ls", name, "/"], env_name=env_name))
            return

        if path == "/api/secrets":
            res = run_modal(["secret", "list", "--json"], env_name=env_name)
            items = []
            if res["ok"]:
                try:
                    items = normalize_records(parse_json_output(res["stdout"]))
                except Exception as exc:
                    res["ok"] = False
                    res["error"] = f"Failed to parse JSON output: {exc}"
            self._send_json({**res, "items": items})
            return

        if path == "/api/local-py-files":
            cwd = Path(os.getcwd())
            files = sorted(
                str(p) for p in cwd.glob("*.py")
                if p.is_file() and p.name != Path(__file__).name
            )
            self._send_json({"ok": True, "cwd": str(cwd), "files": files})
            return

        if path == "/api/stream/logs":
            app = (qs.get("app", [""])[0] or "").strip()
            if not app:
                self._send_json({"ok": False, "error": "App ID or name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._stream_command(["app", "logs", app], env_name=env_name)
            return

        if path == "/api/stream/exec":
            mode = (qs.get("mode", ["deploy"])[0] or "deploy").strip()
            target = (qs.get("target", [""])[0] or "").strip()
            extra = (qs.get("extra", [""])[0] or "").strip()
            if mode not in ("deploy", "run", "serve") or not target:
                self._send_json({"ok": False, "error": "Invalid execution parameters."}, HTTPStatus.BAD_REQUEST)
                return
            cmd_args = [mode, target]
            if extra:
                cmd_args.extend(shlex.split(extra, posix=(os.name != 'nt')))
            target_file = target.split("::")[0]
            exec_cwd = str(Path(target_file).parent) if Path(target_file).is_absolute() and Path(target_file).exists() else None
            self._stream_command(cmd_args, env_name=env_name, cwd=exec_cwd)
            return

        if path == "/api/stream/cli":
            raw_args = (qs.get("args", [""])[0] or "").strip()
            if not raw_args:
                self._send_json({"ok": False, "error": "CLI arguments are required."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                parsed_args = shlex.split(raw_args, posix=(os.name != "nt"))
            except ValueError as exc:
                self._send_json({"ok": False, "error": f"Invalid arguments: {exc}"}, HTTPStatus.BAD_REQUEST)
                return
            if parsed_args and parsed_args[0].lower() == "modal":
                parsed_args = parsed_args[1:]
            if not parsed_args:
                self._send_json({"ok": False, "error": "CLI subcommand is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._stream_command(parsed_args, env_name=env_name)
            return

        if path == "/api/billing/report":
            rng = (qs.get("range", ["month"])[0] or "month").strip().lower()
            period_map = {
                "today": "today",
                "7d": "last 7 days",
                "month": "this month",
                "last_month": "last month",
            }
            period = period_map.get(rng, "this month")
            ver_res = run_modal(["--version"], timeout=10)
            cli_ver = (ver_res.get("stdout") or "").strip()
            res = run_modal(["billing", "report", "--for", period, "--json"], env_name=env_name, timeout=30)
            if res.get("ok"):
                parsed = parse_json_output(res.get("stdout", ""))
                items = normalize_records(parsed) if parsed is not None else []
                total_cost = 0.0
                for it in items:
                    for ck in ("cost", "total_cost", "usd", "amount", "spend"):
                        if ck in it and it[ck] not in (None, ""):
                            try:
                                total_cost += float(str(it[ck]).replace("$", "").replace(",", "").strip())
                                break
                            except ValueError:
                                pass
                self._send_json({
                    "ok": True,
                    "available": True,
                    "range": rng,
                    "period": period,
                    "cli_version": cli_ver,
                    "items": items,
                    "total_cost": round(total_cost, 4),
                    "raw": res.get("stdout", ""),
                    "dashboard_url": "https://modal.com/settings/billing",
                })
            else:
                reason = (res.get("stderr") or res.get("error") or res.get("stdout") or "Billing report unavailable").strip()
                self._send_json({
                    "ok": True,
                    "available": False,
                    "range": rng,
                    "period": period,
                    "cli_version": cli_ver,
                    "reason": reason,
                    "items": [],
                    "total_cost": 0.0,
                    "dashboard_url": "https://modal.com/settings/billing",
                })
            return

        if path == "/api/health":
            self._send_json(run_health_check(env_name=env_name))
            return

        if path == "/api/stream/volume-put":
            name = (qs.get("name", [""])[0] or "").strip()
            local_path = (qs.get("local_path", [""])[0] or "").strip()
            remote_path = (qs.get("remote_path", ["/"])[0] or "/").strip() or "/"
            cleanup_batch = (qs.get("cleanup_batch", [""])[0] or "").strip()
            if not name or not local_path:
                self._send_json({"ok": False, "error": "Volume name and local_path are required."}, HTTPStatus.BAD_REQUEST)
                return
            self._stream_command(["volume", "put", name, local_path, remote_path], env_name=env_name, force_progress=True, cleanup_batch=cleanup_batch)
            return

        if path == "/api/stream/volume-get":
            name = (qs.get("name", [""])[0] or "").strip()
            remote_path = (qs.get("remote_path", [""])[0] or "").strip()
            local_dir = (qs.get("local_dir", [""])[0] or "").strip()
            if not name or not remote_path or not local_dir:
                self._send_json({"ok": False, "error": "Volume name, remote_path, and local_dir are required."}, HTTPStatus.BAD_REQUEST)
                return
            self._stream_command(["volume", "get", name, remote_path, local_dir], env_name=env_name, force_progress=True)
            return

        if path == "/api/stream/auth-login":
            prof = (qs.get("profile", [""])[0] or "").strip()
            cmd = ["token", "new"]
            if prof:
                cmd.extend(["--profile", prof])
            self._stream_command(cmd)
            return

        if path == "/api/stream/container-logs":
            cid = (qs.get("cid", [""])[0] or "").strip()
            if not cid:
                self._send_json({"ok": False, "error": "Container ID is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._stream_command(["container", "logs", cid], env_name=env_name)
            return

        if path == "/api/logs/export":
            report = build_diagnostic_report()
            body = report.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="modal_studio_diagnostic.log"')
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs_post = urllib.parse.parse_qs(parsed.query)
        if not self._check_host_and_origin(require_same_origin=True):
            self._send_json({"ok": False, "error": "Forbidden: invalid Host or Origin header."}, HTTPStatus.FORBIDDEN)
            return
        if path.startswith("/api/") and not self._check_auth(qs_post):
            self._send_json({"ok": False, "error": "Unauthorized: LAN access token required."}, HTTPStatus.UNAUTHORIZED)
            return

        if path == "/api/volume/stage-file":
            qs = urllib.parse.parse_qs(parsed.query)
            batch_id = (qs.get("batch_id", [""])[0] or "").strip()
            relpath = (qs.get("relpath", [""])[0] or "").strip()
            batch_dir = safe_staging_dir(batch_id)
            if not batch_dir or not relpath:
                self._send_json({"ok": False, "error": "Valid batch_id and relpath are required."}, HTTPStatus.BAD_REQUEST)
                return
            parts = [p for p in re.split(r"[\\/]+", relpath) if p and p not in (".", "..")]
            if not parts:
                self._send_json({"ok": False, "error": "Invalid relpath."}, HTTPStatus.BAD_REQUEST)
                return
            dest_file = (batch_dir / Path(*parts)).resolve()
            try:
                dest_file.relative_to(batch_dir.resolve())
            except ValueError:
                self._send_json({"ok": False, "error": "Invalid path."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                dest_file.parent.mkdir(parents=True, exist_ok=True)
                content_len = int(self.headers.get("Content-Length", "0") or "0")
                remaining = content_len
                written = 0
                with dest_file.open("wb") as out_f:
                    while remaining > 0:
                        chunk = self.rfile.read(min(65536, remaining))
                        if not chunk:
                            break
                        out_f.write(chunk)
                        written += len(chunk)
                        remaining -= len(chunk)
                self._send_json({"ok": True, "batch_dir": str(batch_dir), "file_path": str(dest_file), "size": written})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        try:
            body = self._read_json_body()
        except Exception:
            self._send_json({"ok": False, "error": "Invalid JSON body."}, HTTPStatus.BAD_REQUEST)
            return

        env_name = str(body.get("env", "")).strip()

        if path == "/api/auth/token-set":
            tid = str(body.get("token_id", "")).strip()
            tsec = str(body.get("token_secret", "")).strip()
            prof = str(body.get("profile", "")).strip()
            if not tid or not tsec:
                self._send_json({"ok": False, "error": "Both Token ID and Token Secret are required."}, HTTPStatus.BAD_REQUEST)
                return
            cmd = ["token", "set", "--token-id", tid, "--token-secret", tsec]
            if prof:
                cmd.extend(["--profile", prof])
            res = run_modal(cmd, timeout=20, redact_log=True)
            self._send_json({
                "ok": res["ok"],
                "stdout": res.get("stdout", ""),
                "error": res.get("error", ""),
            })
            return

        if path == "/api/profile/activate":
            prof = str(body.get("profile", "")).strip()
            if not prof:
                self._send_json({"ok": False, "error": "Profile name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["profile", "activate", prof]))
            return

        if path == "/api/app/stop":
            app_id = str(body.get("app_id", "")).strip()
            if not app_id:
                self._send_json({"ok": False, "error": "app_id is required."}, HTTPStatus.BAD_REQUEST)
                return
            res = run_modal(["app", "stop", "--yes", app_id], env_name=env_name)
            if not res["ok"] and "no such option" in (res.get("error", "")).lower():
                res = run_modal(["app", "stop", app_id], env_name=env_name)
            self._send_json(res)
            return

        if path == "/api/container/stop":
            cid = str(body.get("container_id", "")).strip()
            if not cid:
                self._send_json({"ok": False, "error": "container_id is required."}, HTTPStatus.BAD_REQUEST)
                return
            res = run_modal(["container", "stop", "--yes", cid], env_name=env_name)
            if not res["ok"] and "no such option" in (res.get("error", "")).lower():
                res = run_modal(["container", "stop", cid], env_name=env_name)
            self._send_json(res)
            return

        if path == "/api/volume/create":
            name = str(body.get("name", "")).strip()
            if not name:
                self._send_json({"ok": False, "error": "Volume name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["volume", "create", name], env_name=env_name))
            return

        if path == "/api/volume/delete":
            name = str(body.get("name", "")).strip()
            if not name:
                self._send_json({"ok": False, "error": "Volume name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["volume", "delete", "-y", name], env_name=env_name, timeout=30))
            return

        if path == "/api/volume/put":
            name = str(body.get("name", "")).strip()
            local_path = str(body.get("local_path", "")).strip()
            remote_path = str(body.get("remote_path", "/")).strip() or "/"
            if not name or not local_path:
                self._send_json({"ok": False, "error": "Volume name and local_path are required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["volume", "put", name, local_path, remote_path], env_name=env_name, timeout=180))
            return

        if path == "/api/volume/get":
            name = str(body.get("name", "")).strip()
            remote_path = str(body.get("remote_path", "")).strip()
            local_dir = str(body.get("local_dir", "")).strip()
            if not name or not remote_path or not local_dir:
                self._send_json({"ok": False, "error": "Volume name, remote_path, and local_dir are required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["volume", "get", name, remote_path, local_dir], env_name=env_name, timeout=300))
            return

        if path == "/api/volume/stage-cleanup":
            cleanup_staging_batch(str(body.get("batch_id", "")).strip())
            self._send_json({"ok": True})
            return

        if path == "/api/volume/rm":
            name = str(body.get("name", "")).strip()
            remote_path = str(body.get("remote_path", "")).strip()
            recursive = bool(body.get("recursive", False))
            if not name or not remote_path:
                self._send_json({"ok": False, "error": "Volume name and remote_path are required."}, HTTPStatus.BAD_REQUEST)
                return
            rm_args = ["volume", "rm", "-r", name, remote_path] if recursive else ["volume", "rm", name, remote_path]
            self._send_json(run_modal(rm_args, env_name=env_name, timeout=60))
            return

        if path == "/api/secret/create":
            name = str(body.get("name", "")).strip()
            pairs = body.get("pairs", [])
            if not name or not isinstance(pairs, list) or not pairs:
                self._send_json({"ok": False, "error": "Secret name and KEY=VALUE pairs are required."}, HTTPStatus.BAD_REQUEST)
                return
            valid_pairs = [str(p).strip() for p in pairs if "=" in str(p)]
            self._send_json(run_modal(["secret", "create", name, *valid_pairs], env_name=env_name))
            return

        if path == "/api/secret/delete":
            name = str(body.get("name", "")).strip()
            if not name:
                self._send_json({"ok": False, "error": "Secret name is required."}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(["secret", "delete", "-y", name], env_name=env_name, timeout=30))
            return

        if path == "/api/cli/run":
            raw_args = str(body.get("args", "")).strip()
            if not raw_args:
                self._send_json({"ok": False, "error": "CLI arguments are required."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                parsed_args = shlex.split(raw_args, posix=(os.name != 'nt'))
            except ValueError as exc:
                self._send_json({"ok": False, "error": f"Invalid arguments: {exc}"}, HTTPStatus.BAD_REQUEST)
                return
            self._send_json(run_modal(parsed_args, env_name=env_name, timeout=60))
            return

        if path == "/api/deploy/drop-file":
            filename = Path(str(body.get("filename", "")).strip()).name
            content = body.get("content", "")
            hint_dirs = body.get("hint_dirs") or []
            if not filename or not filename.lower().endswith(".py"):
                self._send_json({"ok": False, "error": "Please drop a valid Python (.py) file."}, HTTPStatus.BAD_REQUEST)
                return
            raw_bytes = content.encode("utf-8") if isinstance(content, str) else b""
            target_hash = hashlib.sha256(raw_bytes).hexdigest()

            candidates = []
            for d in list(hint_dirs) + [str(Path.cwd()), str(APP_DIR)]:
                if not d:
                    continue
                try:
                    p = Path(str(d)).expanduser()
                    if p.is_file():
                        p = p.parent
                    if p.is_dir() and p not in candidates:
                        candidates.append(p)
                except OSError:
                    continue

            matched_path = None
            for cand_dir in candidates:
                fp = cand_dir / filename
                try:
                    if fp.is_file() and hashlib.sha256(fp.read_bytes()).hexdigest() == target_hash:
                        matched_path = fp.resolve()
                        break
                except OSError:
                    continue

            if matched_path:
                self._send_json({"ok": True, "path": str(matched_path), "resolved": True})
                return

            try:
                drop_dir = STAGING_ROOT / "deploy_drop"
                drop_dir.mkdir(parents=True, exist_ok=True)
                staged_file = (drop_dir / filename).resolve()
                staged_file.write_bytes(raw_bytes)
                self._send_json({"ok": True, "path": str(staged_file), "resolved": False})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/preflight":
            target = str(body.get("target", "")).strip()
            self._send_json(inspect_modal_python_file(target, env_name=env_name))
            return

        if path == "/api/fs/write":
            raw_p = str(body.get("path", "")).strip().strip('"').strip("'")
            content = body.get("content")
            file_part = raw_p.split("::")[0].strip()
            if not file_part or not isinstance(content, str):
                self._send_json({"ok": False, "error": "Valid file path and text content are required."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                target = Path(file_part).expanduser().resolve()
                if not target.parent.exists():
                    self._send_json({"ok": False, "error": f"Parent directory does not exist: {target.parent}"}, HTTPStatus.BAD_REQUEST)
                    return
                target.write_text(content, encoding="utf-8", newline="\n")
                syntax_ok = True
                syntax_error = ""
                if target.suffix.lower() == ".py":
                    try:
                        compile(content, str(target), "exec")
                    except SyntaxError as se:
                        syntax_ok = False
                        syntax_error = f"Line {se.lineno}: {se.msg}"
                append_log("FS_WRITE", f"Saved {target} ({len(content)} chars, syntax_ok={syntax_ok})")
                self._send_json({
                    "ok": True,
                    "path": str(target),
                    "size": target.stat().st_size,
                    "lines": content.count("\n") + 1,
                    "syntax_ok": syntax_ok,
                    "syntax_error": syntax_error,
                })
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/fs/open-external":
            raw_p = str(body.get("path", "")).strip().strip('"').strip("'")
            file_part = raw_p.split("::")[0].strip()
            if not file_part:
                self._send_json({"ok": False, "error": "File path is required."}, HTTPStatus.BAD_REQUEST)
                return
            try:
                target = Path(file_part).expanduser().resolve()
                if not target.exists():
                    self._send_json({"ok": False, "error": f"File not found: {file_part}"}, HTTPStatus.NOT_FOUND)
                    return
                if os.name == "nt":
                    os.startfile(str(target))
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                else:
                    subprocess.Popen(["xdg-open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self._send_json({"ok": True, "path": str(target)})
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/logs/save":
            live_output = strip_ansi(str(body.get("live_output", "")))
            history = body.get("history", [])
            if not isinstance(history, list):
                history = []
            report = build_diagnostic_report(extra_output=live_output, history=history)
            stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
            out_file = APP_DIR / "modal_studio_latest_report.log"
            try:
                out_file.write_text(report, encoding="utf-8")
                append_log("EXPORT", f"Saved diagnostic report to {out_file.name}")
                self._send_json({
                    "ok": True,
                    "filename": f"modal_studio_{stamp}.log",
                    "file_path": str(out_file),
                    "report": report,
                })
            except OSError as exc:
                self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)
