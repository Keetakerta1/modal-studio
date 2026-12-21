# Modal Studio

A native Desktop App, Local, and LAN Visual Control Center for [modal.com](https://modal.com) — built with Python 3 stdlib, `pywebview`, and the official Modal CLI.

> **Disclaimer:** Modal Studio is an independent, unofficial open-source project and is **not** affiliated with, endorsed by, or sponsored by Modal Labs, Inc. "Modal" is a trademark of Modal Labs, Inc.

## Features

- **Native Desktop App (Windows, macOS `.app`, Linux):** Single-instance window with custom icon, remembered window size/position, and close confirmation when `serve` / `run` / `deploy` tasks are still active.
- **Overview, Apps & Containers:** Real-time polling for deployed/ephemeral apps, running containers, live log streaming, and one-click stop actions.
- **Deploy & Run + Built-in `.py` Code Editor:** Pick or drag-and-drop Python files, edit code inline with line numbers & instant syntax validation (`Ctrl+S`), run Pre-flight Checks (syntax, GPU, Volumes, Secrets), and stream live output.
- **Volumes 2-Pane File Manager:** Inspect recursive folder & per-volume storage sizes, total workspace storage, drag-and-drop uploads, downloads, and safe type-to-confirm volume deletion.
- **Secrets, Billing & Command Runner:** Create/delete Modal Secrets (with type-to-confirm protection), view monthly credit usage & GPU cost estimator, and run custom Modal CLI commands with saved snippets.
- **Keyboard Shortcuts:** `Ctrl/Cmd + R` (refresh workspace), `Ctrl/Cmd + 1–8` (switch views), `/` (focus search/filter).

## Quick Start

### Option 1: Download Standalone Release (No Python Required)

Download the latest build for your OS from the **[Releases](https://github.com/Keetakerta1/modal-studio/releases)** page:
- **Windows:** `ModalStudio.exe`
- **macOS:** `ModalStudio-macOS.zip` → extract `ModalStudio.app` and drag to **Applications**
- **Linux:** `ModalStudio` (`chmod +x ModalStudio && ./ModalStudio`)

> **Note on Unsigned Binaries:** Because releases are built automatically via GitHub Actions without commercial code-signing certificates, Windows SmartScreen or macOS Gatekeeper may show a warning on first launch. On Windows, click **More info → Run anyway**; on macOS, right-click `ModalStudio.app` → **Open** (or allow in *System Settings → Privacy & Security*).

### Option 2: Run from Source (Python 3.10+)

```bash
pip install modal pywebview
python modal_studio.py
```

#### Web Browser / LAN Mode

```bash
# Local browser mode (without native desktop window)
python modal_studio.py --web

# LAN mode (auto-generates an access token printed in the console)
python modal_studio.py --lan
```

## Build Standalone Executable

```bash
pip install -r requirements-build.txt
python build_standalone.py
```

Outputs `dist/ModalStudio.exe` (Windows), `dist/ModalStudio.app` (macOS), or `dist/ModalStudio` (Linux).

## Third-Party Licenses

Standalone binaries bundle open-source dependencies under their respective licenses:
- **Modal Python Client (`modal`)** — Apache-2.0
- **pywebview** — BSD-3-Clause
- **Pillow** — MIT-CMU
- **PyInstaller** — GPL-2.0 with Bootloader Exception

## License

Released under the [MIT License](LICENSE). See [SECURITY.md](SECURITY.md) for security details.
