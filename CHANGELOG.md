# Changelog

All notable changes to **My-Own-Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **Cross-Platform macOS + Windows Support** (`backend/platform_win.py`, `bin/jarvis.bat`): Native Win32 `SendInput`/`user32` cursor, click, scroll, typing, hotkeys, and window discovery; PowerShell clipboard, Windows SAPI TTS, and screen capture; Windows Electron `.venv\Scripts\python.exe` & tray support; and a live `windows-latest` CI job.
- **Low-RAM Eco Mode** (`JARVIS_PROFILE=eco` / `performance_mode: "eco"`): Uses `qwen2.5:1.5b`, Whisper `base` (lazy-loaded on mic enable), native OS TTS (`macos_say` / `windows_sapi`), skips eager boot warm-up, and sets Ollama `keep_alive` to `2m`.
- Simplified **Life Hub** (4 clean tabs) and **ML Lab** (3 numbered step tabs) with plain-English guides and direct `VOICE ID` tab jump.
- Comprehensive `README.md`, `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.editorconfig`, and `.env.example`.
- GitHub Actions CI workflow (`.github/workflows/ci.yml`), Dependabot config (`.github/dependabot.yml`), structured issue forms, and pull request template.

## [1.2.0] - 2027-01-01 (`d2806a9`)

### Added
- **Life OS** (`backend/life_os.py`): Persistent SQLite tasks, daily habits with streak tracking, journal/wins, and focus ledger (`data/jarvis_life.db`).
- **Proactive Ambient Companion** (`backend/companion.py`): Passive auto-memory extraction, English/Hinglish mood-aware reply cues, calendar/battery/weather nudges, and toggleable alerts.
- **Hardened Docker Sandbox** (`backend/docker_sandbox.py`, `docker/sandbox.Dockerfile`, `docker-compose.yml`): Isolated Python/Node.js execution (`--network none`, `--read-only`, `--cap-drop ALL`, UID `65534`) and read-only container inspector.
- **Multi-Step Command Orchestrator** (`backend/command_orchestrator.py`): Browser fullscreen launch, direct YouTube play, ordinal song/playlist picker (`lockupMetadataViewModel`), and 90-second cached search.
- **Vision OCR Clicker** (`backend/vision_ocr.swift` → `bin/mac_ocr`): Bounding-box OCR (`--boxes`) for clicking UI elements such as YouTube playlists and `Play all`.
- **Voice Personas & Speech Styles**: Kokoro personas (`bm_george`, `bm_lewis`, `bf_emma`, `Daniel`), `natural`/`concise` speech styles, and streaming TTS playback.
- **Full-Duplex Barge-In**: Mid-answer interruption with smooth acoustic ducking and echo rejection.

### Changed
- Optimized CPU/RAM usage and latency with `qwen2.5:3b` default LLM, Apple Metal (MPS) acceleration for Faster-Whisper (with CPU fallback), OpenMP/BLAS thread caps (`2` threads, `PASSIVE` wait policy), persistent HTTP clients, and throttled renderer effects.
- Expanded `.gitignore` to exclude `*.db-wal`, `*.db-shm`, `timers.json`, and `*.aiff`.

## [1.1.0] - 2026-12-30 (`820b5a1`)

### Added
- Tri-color synchronized palettes (`Cyber Rose`, `Wildhouse`, `Siq Canyon`, `Northfall`) alongside `Classic Stark Cyan` and `Emerald Matrix`.
- **Earth Command Center** (`backend/earth_intel.py`, `app/renderer/earth.js`): Blueprint & Satellite views with live USGS earthquakes, OpenSky flights, ISS/satellites, Open-Meteo weather, and geocoding.
- **Productivity Hub** (`backend/productivity.py`): Persistent timers/Pomodoro, Apple PIM writers, world clock, unit/FX/crypto conversions, ArXiv search, and tech news.

## [1.0.0] - 2026-12-30 (`cbfc38e`)

### Added
- Initial release of J.A.R.V.I.S. macOS desktop app with Electron shell, menu bar tray, global hotkeys, dynamic notch island, and all-apps gesture overlay.
- Circular HUD, 3D MediaPipe Holodesk (14 models, hand gestures, Palm Shields, hybrid `$1 + $P` air-drawn sigils), local Faster-Whisper/Kokoro voice stack, Ollama agent loop, persistent RAG memory, native Swift helpers (`bin/mac_ocr`, `bin/mac_pim`), and hardened security suite.
