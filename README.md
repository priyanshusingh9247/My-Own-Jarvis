<div align="center">
  <img src="app/assets/jarvis.png" alt="J.A.R.V.I.S. Logo" width="96" height="96" />

  <h1>J.A.R.V.I.S. — Personal AI Voice, HUD &amp; Holodesk</h1>
  <p><strong>A local-first, security-hardened macOS desktop assistant with full-duplex English/Hindi/Hinglish voice AI, a futuristic 3D MediaPipe Holodesk, universal screen control, Live Earth intelligence, Life OS, and an isolated Docker code sandbox.</strong></p>

  <p>
    <a href="https://github.com/priyanshusingh9247/My-Own-Jarvis/actions/workflows/ci.yml"><img src="https://github.com/priyanshusingh9247/My-Own-Jarvis/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-111827" alt="macOS and Windows" />
    <img src="https://img.shields.io/badge/Python-3.11%20%7C%203.12-3776AB?logo=python&logoColor=white" alt="Python 3.11-3.12" />
    <img src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white" alt="Electron 45" />
    <img src="https://img.shields.io/badge/LLM-Ollama%20%28qwen2.5%3A3b%29-000000" alt="Ollama" />
    <img src="https://img.shields.io/badge/Sandbox-Docker%20Hardened-2496ED?logo=docker&logoColor=white" alt="Docker Sandbox" />
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#usage--hotkeys">Usage &amp; Hotkeys</a> •
    <a href="#security-architecture">Security</a> •
    <a href="#api-overview">API</a>
  </p>
</div>

---

## Overview

**J.A.R.V.I.S.** runs natively on macOS to combine low-latency local AI with deep OS integration—CoreAudio microphone and TTS, Metal/MPS acceleration for Whisper and Ollama, Apple Vision OCR, EventKit Calendar/Reminders, Accessibility automation, and a menu bar tray—paired with a futuristic Electron + Three.js + MediaPipe interface.

> **Why native + Docker instead of fully containerized?**  
> Desktop hardware APIs (CoreAudio, Metal GPU, Apple Vision OCR, Accessibility cursor control, and the macOS tray) run natively on macOS, while untrusted Python/JavaScript code execution is isolated inside an ephemeral, read-only, `--network none` Docker container (`jarvis-sandbox:latest`).

---

## Features

### 🎙️ Voice AI & Full-Duplex Barge-In
- **Faster-Whisper STT** (`small` model) with automatic **English, Hindi & Hinglish** understanding and translation (`task="translate"` for seamless command routing) using Apple Metal (MPS) acceleration with CPU fallback.
- **Kokoro TTS** streaming speech output with selectable personas:
  - `bm_george` — J.A.R.V.I.S. (George)
  - `bm_lewis` — Executive (Lewis)
  - `bf_emma` — F.R.I.D.A.Y. (Emma)
  - `Daniel` — macOS fallback voice
- **Speech Styles**: `natural`, `concise`, and `detailed` delivery modes.
- **Mid-Answer Barge-In**: Interrupt J.A.R.V.I.S. naturally while it is speaking—smooth acoustic ducking and echo rejection stop playback and listen immediately.
- **Wake Word, Clap Detection & Voice Lock**: Owner voiceprint verification (`Priyanshu` default profile, configurable threshold and toggle).

### 🪩 Circular HUD & 6 Tri-Color Palettes
- Futuristic main circular HUD, transparent **All-Apps Gesture Overlay**, and **Top Notch Dynamic Island** mode.
- Six synchronized themes across the Main HUD and Holodesk:
  - **Cyber Rose** (`#0A0A0A` / `#007BA7` / `#FF2D95`)
  - **Wildhouse** (`#12302A` / `#DDE6DA` / `#FF2E8A`)
  - **Siq Canyon** (`#2B1710` / `#EADBC8` / `#19D3C5`)
  - **Northfall** (`#2C3540` / `#DCE7F0` / `#FFD21F`)
  - **Classic Stark Cyan** (`#010409` / `#24E6FF` / `#FFAE38`)
  - **Emerald Matrix** (`#021A12` / `#2AFF9D` / `#22E3FF`)

### 🖐️ 3D Holodesk, Hand Gestures & Air-Drawn Sigils
- **14 Interactive 3D Models** (Three.js): Arc Reactor, MK-VII Helmet, MK-VII Exo-Suit, Repulsor Jet, Recon Drone, Sat Globe, Quantum DNA, Neural Mesh, Transformer AI, Armor Particles, Laser Harp, Neuro Brain, Arcane Portal, and Swords Matrix.
- **Two-Hand MediaPipe Tracking**: 12+ calibrated hand gestures (`open_palm`, `fist`, `index_point`, `peace`, `three_fingers`, `four_fingers`, `thumbs_up`, `thumbs_down`, `horns`, `shaka`, `pinch_index`, `pinch_middle`), interactive **Palm Shields** with rotation response, and Spatial Cards.
- **8 Air-Drawn Sigils** (aspect-preserving hybrid `$1 + $P` recognizer in `backend/sigil_engine.py`): `circle` (Arc Halo), `hourglass` (Time Freeze), `bowtie` (X-Ray Mirror), `triangle` (Transformer 3D), `square` (Spatial Cards), `star` (Optics Theme), `lightning` (Solve Screen), and `spiral` (Vortex Reset), plus custom user calibration.

### 🖥️ Universal Screen Control & Multi-Step Command Orchestrator
- **Vision OCR Clicker**: Native Swift helper (`bin/mac_ocr`, compiled from `backend/vision_ocr.swift`) supports bounding-box OCR (`--boxes`) to locate and click on-screen UI elements such as YouTube playlists and `Play all` buttons.
- **Compound Orchestration** (`backend/command_orchestrator.py`): Chains browser launch, fullscreen mode, YouTube search/auto-play, ordinal song & playlist selection (`lockupMetadataViewModel`), media controls, and fast 90-second cached lookups.
- **All-Apps Context & Screen Solver**: Inspects running apps, browser tabs, Calendar, Reminders, Notes, and Mail via AppleScript and native EventKit (`bin/mac_pim`), and solves on-screen questions directly.

### 🌍 Earth Command Center
- Interactive Blueprint & Satellite globe views (`backend/earth_intel.py`, `app/renderer/earth.js`) featuring:
  - Live **USGS Earthquakes**
  - **OpenSky** aircraft tracking
  - **ISS / Orbiting Satellites**
  - **Open-Meteo** weather & geocoding search
  - ArcGIS satellite imagery & cached tiles

### 🧠 Life OS, Proactive Companion & Productivity Hub
- **Life OS** (`backend/life_os.py`, local SQLite `data/jarvis_life.db`): Tasks with priorities, daily habits with streak tracking, journal/wins, and focus session ledger.
- **Proactive Ambient Companion** (`backend/companion.py`): Passive auto-memory capture, mood-aware reply cues (English & Hinglish), calendar heads-up, battery/weather nudges, and toggleable proactive alerts (`PULSE`).
- **Productivity Hub** (`backend/productivity.py`): Persistent timers/Pomodoro, Apple PIM writers, world clock, unit/FX/crypto conversions, ArXiv paper search, and Hacker News live tech headlines.
- **Persistent Hybrid Memory (RAG)** (`backend/memory.py`): Local SQLite memory store with semantic search and safe workspace indexing (skipping sensitive dotfiles, keys, and databases).

### 🐳 Hardened Docker Code Sandbox
- Optional isolated execution engine (`backend/docker_sandbox.py`, `docker/sandbox.Dockerfile`, `docker-compose.yml`) for Python and Node.js snippets:
  - `--network none`, `--read-only`, `--user 65534:65534` (`nobody`)
  - `--cap-drop ALL`, `--security-opt no-new-privileges:true`
  - Writable `noexec,nosuid` `/tmp` tmpfs (`32m`), `128m` RAM, `0.5` CPU, `48` PID limit
  - Read-only container status & log inspector (`SBX: DOCKER` pill in HUD)

---

## Architecture

```mermaid
flowchart LR
    User["User (Voice / Hand / Hotkeys)"] --> Electron["Electron 35 Shell<br/>(Tray, Hotkeys, Island, Overlay)"]
    User --> Audio["CoreAudio Mic / TTS<br/>(Faster-Whisper MPS + Kokoro)"]
    Electron <-->|"WS + REST (127.0.0.1:8765)<br/>X-Jarvis-Token + HttpOnly Cookie"| FastAPI["FastAPI Backend<br/>(backend/main.py)"]
    Audio <--> FastAPI
    FastAPI --> Orchestrator["Command Orchestrator<br/>& Security Layer"]
    Orchestrator --> Agent["Agent & Tool Router<br/>(Ollama qwen2.5:3b)"]
    Orchestrator --> MacHelpers["Native macOS Helpers<br/>(bin/mac_ocr, bin/mac_pim, Accessibility)"]
    Orchestrator --> Sandbox["Hardened Docker Sandbox<br/>(jarvis-sandbox:latest)"]
    FastAPI --> Storage["Local Private Store (0700/0600)<br/>data/jarvis_memory.db & jarvis_life.db"]
    FastAPI --> OSINT["Public Feeds<br/>(USGS, OpenSky, ISS, Open-Meteo, ArXiv, HN)"]
```

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Desktop Shell & UI** | Electron 45, HTML5/CSS3, Three.js (`^0.172.0`), MediaPipe Tasks Vision (`^0.10.18`) |
| **Backend API** | Python 3.11–3.12, FastAPI, Uvicorn, HTTPX, WebSockets, SQLite |
| **AI / Speech** | Ollama (`qwen2.5:3b`), Faster-Whisper (`small`, MPS/CPU), Kokoro TTS (`>=0.9`), PyTorch |
| **macOS Native** | Swift helpers (`Vision` OCR & `EventKit` PIM), AppleScript, CoreAudio, Accessibility APIs |
| **Isolation & Security** | Docker (`python:3.11-alpine` + Node.js), CSP + SHA-256 importmap hash, AST guard |

---

## Quick Start

### Prerequisites
- **macOS** (Apple Silicon recommended for Metal/MPS speed) **or Windows 10/11** (`x64` / `arm64`, optional NVIDIA CUDA)
- **Python 3.11 or 3.12** and **[uv](https://docs.astral.sh/uv/)** (or standard `venv`/`pip`)
- **Node.js 20+** and `npm`
- **[Ollama](https://ollama.com/)** installed locally
- *(Optional)* **Docker** / Colima / Docker Desktop for isolated code execution
- *(Optional, macOS)* **Xcode Command Line Tools** (`swiftc`) if you want to recompile `bin/mac_ocr` or `bin/mac_pim`

### Platform Support Matrix

| Capability | macOS | Windows |
| --- | --- | --- |
| HUD, 6 Themes, 3D Holodesk, Gestures, Sigils, Earth, Tabbed Life Hub & ML Lab | Full | Full |
| Local LLM (Ollama), Voice (Whisper + Kokoro), RAG Memory, Life OS, Docker Sandbox | Full (MPS) | Full (CUDA / CPU) |
| Cursor, Click, Scroll, Keyboard, Typing & Active Window List | Native CoreGraphics / AX | Native Win32 `SendInput` / `user32` |
| Clipboard & Native Fallback TTS | `pbpaste`/`pbcopy` + `say` | PowerShell Clipboard + Windows SAPI |
| Browser Launch & YouTube Fullscreen | AppleScript + Chrome | Chrome/Edge `--start-fullscreen` / `F11` |
| Screen Capture / Vision OCR / Apple PIM | `screencapture` + Swift `mac_ocr` + `mac_pim` | Screen capture via `mss`/Pillow/`System.Drawing` *(Apple PIM gracefully disabled — use Life Hub Tasks/Journal)* |

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/priyanshusingh9247/My-Own-Jarvis.git
cd My-Own-Jarvis

# 2. Install Python dependencies (using uv)
uv sync

# 3. Install Electron, Three.js & MediaPipe dependencies
#    (postinstall automatically copies vendor assets to app/renderer/vendor)
npm install

# 4. Pull the default local LLM in Ollama (or qwen2.5:1.5b for Low-RAM Eco mode)
ollama pull qwen2.5:3b

# 5. (Optional) Copy environment example if overriding defaults
cp .env.example .env

# 6. (Optional) Build the hardened Docker code-execution sandbox
docker compose build jarvis-sandbox
```

### Low-RAM Eco Mode (Great for 8 GB Laptops)
Set `JARVIS_PROFILE=eco` (or `"performance_mode": "eco"` in `jarvis_config.json`) to cut RAM significantly:
- Uses **`qwen2.5:1.5b`** instead of `qwen2.5:3b` and unloads after **`2m`** idle (skips eager boot warm-up).
- Uses Whisper **`base`** and lazy-loads it only when the mic turns ON.
- Uses native OS TTS (`macos_say` on macOS / `windows_sapi` on Windows) instead of preloading PyTorch Kokoro-82M.

```bash
# macOS Eco launch
JARVIS_PROFILE=eco ./bin/jarvis open

# Windows Eco launch
bin\jarvis.bat eco
```

### First-Run macOS Permissions
When launching for the first time, grant these macOS Privacy & Security permissions as prompted:
- **Microphone** — Voice commands, wake word, and barge-in
- **Camera** — MediaPipe hand tracking, Holodesk gestures, and air-drawn sigils
- **Accessibility** — All-apps cursor and keyboard automation
- **Screen Recording** — Apple Vision OCR screen reading & clicking
- **Calendars / Reminders** *(optional)* — EventKit briefing and task sync

---

## Usage & Hotkeys

### CLI Launcher (`bin/jarvis` on macOS, `bin/jarvis.bat` on Windows)

```bash
# macOS
./bin/jarvis open      # Launch J.A.R.V.I.S. (default)
./bin/jarvis holodesk  # Launch directly into Holodesk mode
./bin/jarvis status    # Query authenticated local /api/health
./bin/jarvis close     # Stop running Electron & backend processes

# Windows
bin\jarvis.bat open      # Launch J.A.R.V.I.S.
bin\jarvis.bat eco       # Launch in Low-RAM Eco mode
bin\jarvis.bat holodesk  # Launch directly into Holodesk mode
bin\jarvis.bat status    # Query authenticated local /api/health
bin\jarvis.bat close     # Stop Electron
```

### Global Shortcuts

| Action | Shortcut |
| --- | --- |
| Toggle Main HUD | `⌘⇧J` |
| Toggle 3D Holodesk | `⌘⇧H` |
| All-Apps Gesture Overlay | `⌘⇧G` / `⌃⇧G` |
| Top Notch Dynamic Island | `⌘⇧I` / `⌃⇧I` / `⌥⇧I` |
| Quick Ask Over Current App | `⌘⇧Space` / `⌃⇧Space` / `⌥⇧Space` |
| Solve Question on Screen | `⌘⇧S` / `⌃⇧S` / `⌥S` |

### Example Voice Commands (English & Hinglish)
- `"open youtube in chrome fullscreen and play believer"`
- `"click on Play all"`
- `"show particle armor"` / `"open laser harp"` / `"open neuro brain"`
- `"open palm shields"` / `"close palm shields"`
- `"wildhouse hot pink theme"` / `"canyon turquoise theme"` / `"northfall sun yellow theme"`
- `"show me the earth"` / `"change the satellite view"` / `"show the earthquakes in this area"`
- `"start a 15 minute timer"` / `"give me my daily briefing"` / `"what is the time in Tokyo"`
- `"switch voice to emma"` / `"switch voice to george"` / `"proactive alerts off"`
- `"docker status"` / `"sandbox status"`
- `"भाई आज का system status बताओ"` / `"switch off my mic and cam"`

---

## Configuration

Settings persist locally in `jarvis_config.json` (gitignored, written atomically with `0600` permissions). Key options in `backend/config.py`:

| Key | Default | Description |
| --- | --- | --- |
| `ollama_host` | `http://127.0.0.1:11434` | Local Ollama endpoint (overridden by `OLLAMA_HOST`) |
| `ollama_model` | `qwen2.5:3b` | Default fast local LLM |
| `stt_model` | `small` | Faster-Whisper model size |
| `stt_language` | `auto` | `"auto"` (EN + HI + Hinglish), `"hi"`, or `"en"` |
| `tts_voice` | `bm_george` | `bm_george`, `bm_lewis`, `bf_emma`, or `Daniel` |
| `speech_style` | `natural` | `"natural"`, `"concise"`, or `"detailed"` |
| `hud_theme` | `cyan` | `cyan`, `cyber`, `wildhouse`, `canyon`, `northfall`, `emerald` |
| `voice_lock_enabled` | `true` | Require owner voiceprint verification |
| `proactive_alerts` | `true` | Toggle ambient Companion notifications |
| `server_host` / `server_port` | `127.0.0.1` / `8765` | Loopback-only API & WebSocket bind |

Optional environment variables are documented in [`.env.example`](.env.example).

---

## API Overview

All local API and WebSocket routes bind to `127.0.0.1:8765` and require `X-Jarvis-Token` or the `HttpOnly; SameSite=Strict` `jarvis_session` cookie.

| Area | Representative Endpoints |
| --- | --- |
| **Core & HUD** | `GET /api/health`, `POST /api/chat`, `POST /api/stop`, `POST /api/hud`, `POST /api/model/select`, `WS /ws` |
| **Devices & Voice** | `POST /api/mic`, `POST /api/camera`, `POST /api/language`, `POST /api/voice/persona`, `POST /api/speech/style`, `POST /api/ml/voice/*` |
| **Holodesk & ML** | `GET/POST /api/ml/gesture/*`, `GET/POST /api/ml/sigil/*`, `POST /api/gesture`, `POST /api/evals` |
| **Screen & Apps** | `GET /api/apps/context`, `GET /api/apps/inspect_ui`, `GET /api/accessibility`, `POST /api/vision/frame` |
| **Life OS & Companion** | `GET /api/life/overview`, `POST /api/life/tasks`, `POST /api/life/habits`, `POST /api/life/journal`, `POST /api/companion/toggle` |
| **Earth & Productivity** | `GET /api/earth/{quakes,satellites,flights,weather,search}`, `GET /api/productivity/{overview,arxiv,news}`, `POST /api/productivity/timer` |
| **Memory & Docker** | `GET /api/memory/stats`, `POST /api/memory/{remember,search,index}`, `GET /api/docker/{status,logs}`, `POST /api/docker/sandbox/test` |

---

## Security Architecture

J.A.R.V.I.S. is built with defense-in-depth defaults. See [SECURITY.md](SECURITY.md) for full details and vulnerability reporting.

- **Loopback-only** FastAPI & WebSocket server (`127.0.0.1:8765`) with per-launch 256-bit session token (`data/.jarvis_session_token`, `0600`)
- **Strict browser headers**: CSP with SHA-256 importmap hash, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`
- **Hardened Electron**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `webviewTag: false`, `navigateOnDragDrop: false`
- **Anti-CSRF / CSWSH**, path traversal & symlink escape prevention, SSRF checks (`validate_public_fetch_url`), command/URL/mailto allowlisting
- **Adaptive 3B ↔ 7B Brain Routing**: Runs fast **`qwen2.5:3b`** by default and automatically switches heavy coding/debugging/math turns to **`qwen2.5:7b`** (if installed, `2m` idle unload; skipped in `eco` mode) — toggle via `"smart mode"`, `"fast mode"`, `"auto brain"`, or `POST /api/model/select`
- **Prompt-Injection Defense, Rate Limiting & Privacy Controls**: Untrusted clipboard/app text is stripped of zero-width/bidi spoofing characters and wrapped in `<untrusted_data>` delimiters; expensive POST routes are rate-limited; say `"forget about <topic>"` or `"clear chat"` anytime
- **Code Execution Isolation**: Python AST restrictions plus ephemeral `--network none`, `--read-only`, `--cap-drop ALL`, UID `65534` Docker containers
- **Private local data** (`data/`, `jarvis_config.json`, `*.db*`, `*.log`, `timers.json`, `.env*`, biometrics, keys) excluded via `.gitignore` and locked to `0700`/`0600`

---

## Project Structure

```text
My-Own-Jarvis/
├── app/
│   ├── main.js               # Electron main process, tray, hotkeys, hardening
│   ├── preload.js            # Sandboxed preload bridge
│   ├── setup-assets.js       # Postinstall vendor copier (Three.js & MediaPipe)
│   ├── assets/               # App icon, tray template icons
│   └── renderer/             # HUD, Holodesk, Earth, 3D FX, Vision, Sigils UI
├── backend/
│   ├── main.py               # FastAPI server & WebSocket hub
│   ├── agent.py              # LLM agent loop, fast-paths & tool router
│   ├── audio_engine.py       # Faster-Whisper (MPS/CPU), Kokoro TTS & barge-in
│   ├── command_orchestrator.py # Multi-step Chrome/YouTube/media orchestration
│   ├── companion.py          # Proactive ambient alerts & mood cues
│   ├── config.py             # Settings schema & atomic 0600 persistence
│   ├── docker_sandbox.py     # Ephemeral hardened Docker execution & inspector
│   ├── earth_intel.py        # USGS, OpenSky, ISS, Open-Meteo & map tiles
│   ├── evals.py              # Automated evaluation suite
│   ├── gesture_ml.py         # Hand gesture classifier
│   ├── life_os.py            # SQLite tasks, habits, streaks & journal
│   ├── mac_input.py          # Accessibility mouse/keyboard controller
│   ├── mac_pim.swift         # Native EventKit helper source
│   ├── memory.py             # Local hybrid RAG memory store
│   ├── productivity.py       # Timers, world clock, FX, ArXiv & HN news
│   ├── security.py           # Auth, CSP, AST/path/URL/command guards
│   ├── sigil_engine.py       # Hybrid $1 + $P air-drawn sigil recognizer
│   ├── telemetry.py          # System telemetry collector
│   ├── vad.py                # Voice activity detection
│   ├── vision_llm.py         # Screen capture & OCR bridge
│   ├── vision_ocr.swift      # Native Apple Vision OCR (--boxes) source
│   └── voice_id.py           # Owner voiceprint verification
├── bin/                      # CLI launcher & compiled macOS helpers
├── docker/sandbox.Dockerfile # Minimal Alpine Python + Node.js sandbox image
├── docker-compose.yml        # Hardened sandbox service definition
├── models/                   # MediaPipe face & hand landmarker tasks
├── .github/                  # CI workflow, Dependabot, issue & PR templates
├── pyproject.toml            # Python dependencies (uv)
└── package.json              # Electron & frontend dependencies
```

---

## Verification & Checks

```bash
# Python syntax check
.venv/bin/python -m compileall -q backend

# Electron & setup script syntax check
node --check app/main.js app/preload.js app/setup-assets.js

# Docker sandbox build & isolation smoke test
docker compose build jarvis-sandbox
docker run --rm --network none --read-only --user 65534:65534 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  jarvis-sandbox:latest python3 -I -c "import os; print('UID', os.getuid())"

# Run live evaluation suite while J.A.R.V.I.S. is running
curl -sS -X POST -H "X-Jarvis-Token: $(tr -d '\r\n' < data/.jarvis_session_token)" \
  http://127.0.0.1:8765/api/evals
```

---

## Privacy

All voice audio, screen captures, personal memory (`data/jarvis_memory.db`), Life OS entries (`data/jarvis_life.db`), logs, and config files stay strictly on your local machine and are excluded from Git tracking. External network requests are limited to the public data feeds you invoke (USGS, OpenSky, ISS, Open-Meteo, ArcGIS tiles, ArXiv, ExchangeRate API, CoinGecko, Hacker News, and YouTube search when playing songs).

---

## Contributing & Community

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Review [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.
- Report security vulnerabilities via [SECURITY.md](SECURITY.md).
- Track release highlights in [CHANGELOG.md](CHANGELOG.md).

## License

Released under the [MIT License](LICENSE) — Copyright © 2027 Priyanshu Kumar Singh.
