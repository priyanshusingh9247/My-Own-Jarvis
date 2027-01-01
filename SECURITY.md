# Security Policy

## Defense-in-Depth Architecture

J.A.R.V.I.S. is designed as a **local-first, security-hardened** desktop assistant:

1. **Authenticated Loopback API**: The FastAPI backend and WebSocket hub bind exclusively to `127.0.0.1:8765` and enforce a per-launch 256-bit random token (`X-Jarvis-Token` header or `HttpOnly; SameSite=Strict` `jarvis_session` cookie).
2. **Strict Browser & Electron Hardening**:
   - `Content-Security-Policy` with SHA-256 importmap hash, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, and restrictive `Permissions-Policy`.
   - Electron windows enforce `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, `webviewTag: false`, and `navigateOnDragDrop: false`.
3. **Anti-CSRF / CSWSH & Input Validation**: Origin checks, Pydantic payload bounds, path traversal / symlink escape guards, URL/mailto/AppleScript escaping, and SSRF validation (`validate_public_fetch_url`) for outbound fetches.
4. **Isolated Code Execution**:
   - Python AST restriction checks disallow unsafe modules/builtins.
   - Optional ephemeral Docker sandbox (`jarvis-sandbox:latest`) runs code with `--network none`, `--read-only`, `--user 65534:65534`, `--cap-drop ALL`, `--security-opt no-new-privileges:true`, `noexec,nosuid` `/tmp` tmpfs (`32m`), `128m` RAM limit, `0.5` CPU, and `48` PIDs.
5. **Private Storage Permissions**: Local configuration (`jarvis_config.json`), session tokens, memory/life SQLite databases, logs, and captures live outside Git tracking with `0700` directory and `0600` file permissions.

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.2.x` (`main`) | Yes |
| `< 1.2.0` | No — please upgrade to `main` |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead:
1. Open a private advisory via **GitHub Security → Report a vulnerability** on this repository (if enabled), **or** contact the repository maintainer directly via GitHub.
2. Include:
   - Affected component/file (e.g., `backend/security.py`, `app/main.js`, `docker_sandbox.py`)
   - Steps to reproduce or a minimal proof of concept
   - Expected vs. actual security impact
3. Never include real API keys, tokens, personal databases, or private captures in your report.

We aim to acknowledge reports promptly, validate the issue, ship a minimal fix, and add a regression check.
