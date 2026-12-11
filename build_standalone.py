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
    is_mac_app = sys.platform == "darwin" and not args.console
    use_onedir = args.onedir or is_mac_app

    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir" if use_onedir else "--onefile",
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
        icon_png = assets_dir / "icon.png"
        icon_ico = assets_dir / "icon.ico"
        icon_icns = assets_dir / "icon.icns"
        if icon_png.exists() and importlib.util.find_spec("PIL") is not None:
            try:
                from PIL import Image
                with Image.open(icon_png) as im:
                    rgba = im.convert("RGBA")
                    if os.name == "nt":
                        rgba.save(
                            icon_ico,
                            format="ICO",
                            sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
                        )
                    elif sys.platform == "darwin":
                        rgba.save(icon_icns, format="ICNS")
            except Exception as exc:
                print(f"Warning: icon conversion skipped ({exc})")
        cmd.extend(["--add-data", f"{assets_dir}{sep}assets"])
        if os.name == "nt" and icon_ico.exists():
            cmd.extend(["--icon", str(icon_ico)])
        elif sys.platform == "darwin" and icon_icns.exists():
            cmd.extend(["--icon", str(icon_icns)])

    # Use windowed (no console) mode on Windows & macOS (.app bundle) by default
    if (os.name == "nt" or sys.platform == "darwin") and not args.console:
        cmd.append("--windowed")
    if is_mac_app:
        cmd.extend(["--osx-bundle-identifier", "com.modalstudio.app"])

    if importlib.util.find_spec("webview") is not None:
        cmd.extend(["--collect-all", "webview"])
    if os.name == "nt":
        for mod in ("clr_loader", "pythonnet"):
            if importlib.util.find_spec(mod) is not None:
                cmd.extend(["--collect-all", mod])

    cmd.append(str(root / "modal_studio.py"))

    mode_label = "macOS .app bundle" if is_mac_app else ("onedir" if use_onedir else "onefile")
    print(f"Building {args.name} for {platform.system()} ({mode_label})...")
    subprocess.run(cmd, cwd=str(root), check=True)
    if is_mac_app:
        out = root / "dist" / f"{args.name}.app"
    elif os.name == "nt" and not use_onedir:
        out = root / "dist" / f"{args.name}.exe"
    else:
        out = root / "dist" / args.name
    print(f"Build complete: {out}")


if __name__ == "__main__":
    main()
