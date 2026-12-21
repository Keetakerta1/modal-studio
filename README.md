# Modal Studio

Desktop and local web UI for managing [modal.com](https://modal.com) workspaces using Python 3 stdlib, `pywebview`, and the Modal CLI.

*Unofficial project - not affiliated with or endorsed by Modal Labs, Inc.*

## Screenshots

*All screenshots below are captured in Demo Mode. Click any image to view full size.*

<p align="center">
  <img src="docs/screenshots/overview.webp" alt="Modal Studio Overview" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/apps.webp" alt="Modal Apps" />
      <br />
      <sub><b>Modal Apps</b></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/deploy.webp" alt="Deploy & Run" />
      <br />
      <sub><b>Deploy &amp; Run</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/volumes.webp" alt="Modal Volumes" />
      <br />
      <sub><b>Modal Volumes</b></sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/billing.webp" alt="Usage & Billing" />
      <br />
      <sub><b>Usage &amp; Billing</b></sub>
    </td>
  </tr>
</table>

## What it does

- Native desktop window on Windows, macOS (`.app`), and Linux with single-instance focus, saved window size/position, and close confirmation when tasks are still running
- Live monitoring for Apps and Containers with log streaming and stop controls
- Deploy, Run, and Serve launcher with a built-in `.py` code editor (`Ctrl+S` save + syntax check) and pre-flight resource check
- 2-pane Volumes file manager with recursive folder/volume sizes, drag-and-drop upload, download, and type-to-confirm deletion
- Secrets create/delete, monthly credit & GPU cost estimator, and custom Modal CLI runner
- Keyboard shortcuts: `Ctrl/Cmd+R` (refresh), `Ctrl/Cmd+1-8` (switch tabs), `/` (focus search)

## Install & Run

### Prebuilt binaries

Download from [Releases](https://github.com/Keetakerta1/modal-studio/releases):
- Windows: `ModalStudio-<version>-Windows-x64.exe`
- macOS (Apple Silicon): `ModalStudio-<version>-macOS-arm64.zip` (extract `ModalStudio.app` into `/Applications`)
- Linux: `ModalStudio-<version>-Linux-x64` (`chmod +x ModalStudio-<version>-Linux-x64 && ./ModalStudio-<version>-Linux-x64`)

Note: Release binaries are built in GitHub Actions and are not code-signed. On first launch, Windows SmartScreen or macOS Gatekeeper may prompt you (Windows: *More info -> Run anyway*; macOS: right-click -> *Open* or allow in *System Settings -> Privacy & Security*).

### From source (Python 3.10+)

```bash
pip install modal pywebview
python modal_studio.py
```

Optional flags:

```bash
# Run in browser without desktop window
python modal_studio.py --web

# Expose on local network (generates a random access token printed in console)
python modal_studio.py --lan
```

## Build locally

```bash
pip install -r requirements-build.txt
python build_standalone.py
```

Outputs `dist/ModalStudio.exe` (Windows), `dist/ModalStudio.app` (macOS), or `dist/ModalStudio` (Linux).

## Third-party licenses

Standalone builds bundle:
- `modal` (Apache-2.0)
- `pywebview` (BSD-3-Clause)
- `Pillow` (MIT-CMU)
- `PyInstaller` (GPL-2.0 with Bootloader Exception)

## License

[MIT](LICENSE)
