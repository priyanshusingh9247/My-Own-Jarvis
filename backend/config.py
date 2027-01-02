"""Configuration and state persistence for J.A.R.V.I.S."""

from __future__ import annotations

import json
import os
import sys
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"
RENDERER_DIR = ROOT_DIR / "app" / "renderer"
CONFIG_PATH = ROOT_DIR / "jarvis_config.json"


@dataclass
class JarvisSettings:
    ollama_host: str = "http://127.0.0.1:11434"
    ollama_model: str = "qwen2.5:3b"
    stt_model: str = "small"
    stt_language: str = "auto"  # "auto" (EN+HI+Hinglish), "hi", "en"
    tts_backend: str = "kokoro" if sys.platform != "win32" else "windows_sapi"  # "kokoro" | "macos_say" | "windows_sapi"
    tts_voice: str = "bm_george"
    tts_speed: float = 1.05
    macos_fallback_voice: str = "Daniel"
    performance_mode: str = "balanced"  # "balanced" | "eco" (low-RAM mode for 8 GB laptops)
    model_routing: str = "auto"  # "auto" (3b fast / 7b heavy coding) | "fast" | "smart"
    clap_enabled: bool = True
    wake_word_enabled: bool = True
    mic_enabled: bool = True
    camera_enabled: bool = True
    clap_peak_threshold: float = 0.28
    clap_ratio_threshold: float = 5.0
    location_label: str = "Local Station"
    owner_name: str = "Priyanshu"
    hud_theme: str = "cyan"
    pet_enabled: bool = True
    pet_floating: bool = False
    pet_name: str = "SPARK"
    pet_outfit: str = "winter"  # "winter" | "antenna" | "headset" | "cap" | "halo"
    pet_size: str = "m"  # "s" | "m" | "l"
    pet_roam: bool = True
    pet_snow: bool = False
    voice_lock_enabled: bool = True
    voice_threshold: float = 0.48
    proactive_alerts: bool = True
    speech_style: str = "natural"  # "natural" | "concise" | "detailed"
    server_host: str = "127.0.0.1"
    server_port: int = 8765
    extra_voices: list[str] = field(default_factory=lambda: ["bm_george", "bm_lewis", "bf_emma", "Daniel"])

    def ollama_keep_alive(self) -> str:
        return "2m" if self.performance_mode == "eco" else "15m"


def apply_eco_defaults(settings: JarvisSettings) -> JarvisSettings:
    """Tune model defaults down for 8 GB laptops when eco/low-RAM profile is active."""
    if settings.performance_mode == "eco":
        if settings.ollama_model == "qwen2.5:3b":
            settings.ollama_model = "qwen2.5:1.5b"
        if settings.stt_model == "small":
            settings.stt_model = "base"
        if settings.tts_backend == "kokoro":
            settings.tts_backend = "windows_sapi" if sys.platform == "win32" else "macos_say"
    return settings


def load_settings() -> JarvisSettings:
    defaults = JarvisSettings()
    if CONFIG_PATH.exists():
        try:
            raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            for k, v in raw.items():
                if hasattr(defaults, k):
                    setattr(defaults, k, v)
        except Exception:
            pass
    env_host = os.environ.get("OLLAMA_HOST")
    if env_host:
        defaults.ollama_host = env_host
    env_profile = os.environ.get("JARVIS_PROFILE", "").strip().lower()
    if env_profile in ("eco", "low_ram", "lite"):
        defaults.performance_mode = "eco"
    elif env_profile == "balanced":
        defaults.performance_mode = "balanced"
    if defaults.performance_mode not in ("balanced", "eco"):
        defaults.performance_mode = "balanced"
    if defaults.model_routing not in ("auto", "fast", "smart"):
        defaults.model_routing = "auto"
    apply_eco_defaults(defaults)
    if defaults.hud_theme not in {"cyan", "cyber", "aurora", "crimson", "northfall", "phantom"}:
        defaults.hud_theme = "cyan"
    if defaults.pet_outfit not in {"winter", "antenna", "headset", "cap", "halo"}:
        defaults.pet_outfit = "winter"
    if defaults.pet_size not in {"s", "m", "l"}:
        defaults.pet_size = "m"
    clean_pet_name = "".join(ch for ch in str(defaults.pet_name or "SPARK") if ch.isalnum() or ch in (" ", "-", "_")).strip()
    defaults.pet_name = (clean_pet_name[:20] or "SPARK").upper()
    defaults.pet_enabled = bool(defaults.pet_enabled)
    defaults.pet_floating = bool(defaults.pet_floating)
    defaults.pet_roam = bool(defaults.pet_roam)
    defaults.pet_snow = bool(defaults.pet_snow)
    return defaults


def save_settings(settings: JarvisSettings) -> None:
    payload = json.dumps(asdict(settings), indent=2)
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(CONFIG_PATH.parent), prefix=".jarvis_cfg_", suffix=".tmp")
    try:
        try:
            if hasattr(os, "fchmod"):
                os.fchmod(fd, 0o600)
        except OSError:
            pass
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, CONFIG_PATH)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
