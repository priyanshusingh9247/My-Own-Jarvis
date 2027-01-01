# Contributing to J.A.R.V.I.S.

Thanks for contributing to **My-Own-Jarvis**!

## Development Setup

1. Fork and clone the repository.
2. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
3. Install dependencies:
   ```bash
   uv sync
   npm install
   ollama pull qwen2.5:3b
   ```
4. *(Optional)* Build the hardened code-execution sandbox:
   ```bash
   docker compose build jarvis-sandbox
   ```

## Coding Guidelines

- **Python (`backend/`)**: Target Python `3.11–3.12`, keep functions focused and type-annotated, and reuse helpers in `backend/security.py` for URL, path, AppleScript, and command validation.
- **JavaScript (`app/`)**: Keep Electron renderer code compatible with strict CSP (`no inline scripts`, `no eval`, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
- **Swift helpers (`backend/*.swift`)**: Keep source and compiled helper changes minimal and document recompilation steps when modifying `bin/mac_ocr` or `bin/mac_pim`.
- **Docker (`docker/`)**: Keep sandbox containers unprivileged (`65534:65534`), read-only, capability-dropped, and network-disabled.

## Privacy & Security Checklist (Required)

Before committing or opening a PR, confirm:
- [ ] Zero secrets, API keys, tokens, `.env` files, or personal paths committed.
- [ ] No runtime files staged (`data/`, `jarvis_config.json`, `*.db*`, `*.log`, `timers.json`, `*.npz`).
- [ ] Any new external HTTP fetch passes `validate_public_fetch_url` or an explicit allowlist.
- [ ] Any new Electron IPC or API endpoint respects session token auth and CSP rules.
- [ ] Local checks pass (`compileall`, `node --check`, and `/api/evals` when running locally).

## Pull Request Process

1. Keep PRs small, focused, and clearly scoped.
2. Fill out the PR checklist in `.github/pull_request_template.md`.
3. Update `README.md` or `CHANGELOG.md` if behavior, endpoints, hotkeys, or setup steps change.
4. Wait for CI checks to pass before merging.
