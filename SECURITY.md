# Security Policy

## Local-First Architecture

Modal Studio runs entirely on your local machine and talks directly to [modal.com](https://modal.com) through the official Modal CLI. It does not include telemetry, analytics, or external backend servers.

- **Default Local Binding:** By default, the local HTTP server binds strictly to `127.0.0.1` and enforces `Host` header validation (`127.0.0.1` / `localhost` / `::1`) plus same-origin `Origin` checks on `POST /api/*` endpoints to mitigate DNS rebinding and cross-site requests.
- **LAN Mode (`--lan`):** When explicitly exposing the UI on your local network, Modal Studio automatically generates a random access token (or uses `--token <secret>`) and requires it via URL cookie, query parameter, or `X-Modal-Studio-Token` header on all `/api/*` routes. Only share the tokenized URL with trusted devices on a trusted network.
- **Credentials:** Modal authentication tokens are managed exclusively by the official Modal CLI (`~/.modal.toml`). Modal Studio does not store or transmit your credentials anywhere else.
- **Unsigned Binaries:** Standalone builds published via GitHub Actions are not commercially code-signed or Apple-notarized (macOS `.app` uses ad-hoc signing for Apple Silicon compatibility). You can inspect the build workflow in `.github/workflows/build-standalone.yml` or build from source with `python build_standalone.py`.

## Reporting a Vulnerability

If you discover a security issue, please open a private security advisory on GitHub or report it responsibly before public disclosure.
