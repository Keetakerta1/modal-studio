# Security

- Modal Studio runs locally and talks to modal.com through the official Modal CLI. There is no telemetry or external server.
- By default, the HTTP server binds to `127.0.0.1` and validates `Host` (`127.0.0.1` / `localhost` / `::1`) plus same-origin `Origin` headers on `POST /api/*` requests.
- When started with `--lan`, a random access token is generated (or set via `--token`) and required on all `/api/*` requests. Only share the tokenized URL on trusted networks.
- Modal credentials are stored and managed by the Modal CLI (`~/.modal.toml`).

If you find a security issue, please report it via GitHub Security Advisories before public disclosure.
