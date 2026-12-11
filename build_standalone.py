#!/usr/bin/env python3
"""Build a standalone Modal Studio Desktop App executable (Windows/macOS/Linux) with PyInstaller."""

import argparse
import importlib.util
import os
import platform
import subprocess
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build standalone Modal Studio executable")
    parser.add_argument("--onedir", action="store_true", help="Build as a folder bundle instead of single-file binary")
    parser.add_argument("--console", action="store_true", help="Keep console terminal window attached (debug mode)")
    parser.add_argument("--name", default="ModalStudio", help="Executable name (default: ModalStudio)")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    sep = ";" if os.name == "nt" else ":"

    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir" if args.onedir else "--onefile",
        "--name", args.name,
        "--add-data", f"{root / 'web'}{sep}web",
        "--collect-all", "modal",
        "--collect-all", "grpclib",
        "--collect-all", "synchronicity",
        "--collect-all", "certifi",
        "--collect-submodules", "rich",
        "--collect-submodules", "typer",
        "--collect-submodules", "click",
        "--hidden-import", "modal.__main__",
        "--hidden-import", "backend.config",
        "--hidden-import", "backend.local_fs",
        "--hidden-import", "backend.modal_cli",
        "--hidden-import", "backend.server",
    ]

    # Bundle assets (app icons) and attach platform-specific executable icon
    assets_dir = root / "assets"
    if assets_dir.exists():
        cmd.extend(["--add-data", f"{assets_dir}{sep}assets"])
        if os.name == "nt" and (assets_dir / "icon.ico").exists():
            cmd.extend(["--icon", str(assets_dir / "icon.ico")])
        elif sys.platform == "darwin" and (assets_dir / "icon.icns").exists():
            cmd.extend(["--icon", str(assets_dir / "icon.icns")])

    # Use windowed (no console) mode on Windows by default for a clean Desktop App experience
    if os.name == "nt" and not args.console:
        cmd.append("--windowed")

    if importlib.util.find_spec("webview") is not None:
        cmd.extend(["--collect-all", "webview"])
    if os.name == "nt":
        for mod in ("clr_loader", "pythonnet"):
            if importlib.util.find_spec(mod) is not None:
                cmd.extend(["--collect-all", mod])

    cmd.append(str(root / "modal_studio.py"))

    print(f"Building {args.name} for {platform.system()} ({'onedir' if args.onedir else 'onefile'})...")
    subprocess.run(cmd, cwd=str(root), check=True)
    out = root / "dist" / (f"{args.name}.exe" if os.name == "nt" and not args.onedir else args.name)
    print(f"Build complete: {out}")


if __name__ == "__main__":
    main()
