#!/usr/bin/env python3
"""Build a standalone Modal Studio executable (Windows/macOS/Linux) with PyInstaller."""

import argparse
import os
import platform
import subprocess
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build standalone Modal Studio executable")
    parser.add_argument("--onedir", action="store_true", help="Build as a folder bundle instead of single-file binary")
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
        str(root / "modal_studio.py"),
    ]

    print(f"Building {args.name} for {platform.system()} ({'onedir' if args.onedir else 'onefile'})...")
    subprocess.run(cmd, cwd=str(root), check=True)
    out = root / "dist" / (f"{args.name}.exe" if os.name == "nt" and not args.onedir else args.name)
    print(f"Build complete: {out}")


if __name__ == "__main__":
    main()
