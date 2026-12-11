# Modal Studio

Visual local & LAN Web UI Control Center for [modal.com](https://modal.com) with zero external runtime dependencies (Python 3 stdlib + Modal CLI), plus standalone PyInstaller builds for Windows, macOS, and Linux.

## Quick Start (Python)

```bash
python modal_studio.py
```

### LAN Mode (Access from other computers / phones on your network)

```bash
python modal_studio.py --lan
```

## In-App Modal.com Login

Click the account card at the bottom-left of the sidebar (or **Sign in to Modal** on the banner) to authenticate via:
- **Browser Login**: Runs `modal token new` with a 1-click approval button.
- **API Token**: Paste your Token ID (`ak-...`) and Token Secret (`as-...`).

## Build Standalone Executable (No Python Required on Target PC)

```bash
pip install -r requirements-build.txt
python build_standalone.py
```

Output is written to `dist/ModalStudio.exe` (Windows) or `dist/ModalStudio` (macOS/Linux).
