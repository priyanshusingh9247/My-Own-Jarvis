"""Always-on Audio Engine: Clap detection, multilingual EN/HI/Hinglish Whisper STT, and Dual Kokoro TTS."""

from __future__ import annotations

import asyncio
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

import numpy as np
import sounddevice as sd

from backend.config import JarvisSettings
from backend.vad import NeuralVAD
from backend.voice_id import VoiceVerifier

EventCallback = Callable[[dict[str, Any]], Awaitable[None]]

SAMPLE_RATE = 16000
BLOCK_SAMPLES = 512  # ~32 ms per audio frame
PRE_ROLL_FRAMES = 18  # ~576 ms pre-roll so opening syllables are never clipped
SILENCE_HANG_SEC = 0.82  # crisp yet natural pause inside multi-step commands
MAX_UTTERANCE_SEC = 18.0

DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
HINGLISH_MARKERS = frozenset(
    {
        "bhai", "yaar", "bro", "namaste", "kaise", "kya", "haal", "chalu", "band",
        "kholo", "dikhao", "batao", "karo", "karna", "karega", "issko", "isko",
        "mujhe", "mera", "meri", "tum", "aaj", "abhi", "haan", "nahi", "theek",
        "thik", "suno", "sunao", "samjhao", "jao", "aao", "wapas", "shuru",
        "mausam", "kitna", "kitni", "kahan", "kyun", "chal", "raha", "rahi", "hai",
        "hoon", "ho", "ka", "ki", "ke", "mein", "mai", "par", "se", "ko",
    }
)

WAKE_ALIASES = (
    r"jarvis|j\.a\.r\.v\.i\.s\.?|जार्विस|जार्बिस|जाविश|जाविस|जर्विस"
)
WAKE_PREFIX_RE = re.compile(
    rf"^\s*(?:hey|hi|hello|ok|okay|wake\s+up|bhai|arey|arre|suno|namaste|अरे|सुनो|नमस्ते|भाई|वेक\s*अप)?[\s,!.:;-]*(?:{WAKE_ALIASES})[\s,!.:;-]*(.*)$",
    re.IGNORECASE,
)
WAKE_ONLY_RE = re.compile(
    rf"(?:wake\s+up\s+(?:{WAKE_ALIASES})|hey\s+(?:{WAKE_ALIASES})|hello\s+(?:{WAKE_ALIASES})|सुनो\s+(?:{WAKE_ALIASES})|अरे\s+(?:{WAKE_ALIASES})|\b(?:jarvis)\b|(?:जार्विस|जार्बिस|जाविश|जाविस|जर्विस))",
    re.IGNORECASE,
)

STT_INITIAL_PROMPT = (
    "Jarvis, open Chrome in full screen, open YouTube, play song, Spotify, Safari, VS Code, Terminal, uGSOT, "
    "Holodesk, open palm shields, laser harp, neuro brain, spatial cards, sigil draw, wireframe, explode, "
    "solve all questions, submit, finish, volume up, volume down, mute, pause video, new tab, close tab, "
    "switch off mic and cam, stop, cancel."
)
BARGE_IN_PROMPT = (
    "Jarvis, wait, hold on, listen, stop, cancel, ruko, suno, ek minute, actually, instead, "
    "open Chrome, full screen, YouTube, play song, second song, next song, pause, mute, scroll down, "
    "volume up, volume down, click, what is, switch off mic."
)
_NON_LATIN_OR_DEV_RE = re.compile(r"[^\u0000-\u024F\u0900-\u097F\s\d\W]")
_TRANSLATE_LANGS = frozenset({"hi", "ur", "mr", "ne", "bn", "pa", "gu"})

_ECHO_STOPWORDS = frozenset(
    {
        "the", "is", "are", "was", "were", "am", "be", "been", "to", "of", "in", "on", "at", "by",
        "for", "with", "an", "and", "or", "it", "its", "this", "that", "your", "you", "my", "me",
        "sir", "priyanshu", "has", "have", "had", "can", "will", "just", "from", "into", "about",
        "there", "here", "all", "one", "out", "up", "as", "so", "if",
    }
)

_BARGE_ACTION_WORDS = frozenset(
    {
        "wait", "hold", "listen", "pause", "mute", "unmute", "next", "skip", "prev", "previous",
        "back", "forward", "scroll", "click", "tap", "open", "play", "search", "stop", "ruko",
        "suno", "actually", "instead", "cancel", "abort", "volume", "switch", "turn", "show",
        "close", "type", "press", "what", "when", "where", "how", "who", "check", "solve", "no",
    }
)

PAUSE_LISTEN_PHRASES = frozenset(
    {
        "wait", "wait a second", "wait a sec", "wait a minute", "wait please", "hold on", "hold up",
        "one second", "one sec", "one moment", "just a second", "just a moment", "listen",
        "listen to me", "listen up", "hey listen", "pause talking", "excuse me", "pardon",
        "suno", "ek minute", "ek second", "ek sec", "ruko suno", "thoda ruko", "sun", "arre suno",
        "सुनो", "एक मिनट", "एक सेकंड", "रुको सुनो", "थोड़ा रुको",
    }
)

_BARGE_PREFIX_RE = re.compile(
    r"^(?:(?:wait(?:\s+a\s+(?:sec|second|minute|moment))?|hold\s+on|hold\s+up|listen(?:\s+to\s+me)?|excuse\s+me|actually|instead|no|nope|okay|ok|hey|suno|ek\s+minute|ek\s+second)[\s,!.:;-]+)+",
    re.IGNORECASE,
)

STOP_PHRASES = frozenset(
    {
        "stop", "stop it", "stop now", "stop that", "stop talking", "stop speaking",
        "stop jarvis", "jarvis stop", "abort", "cancel", "cancel that", "shut up",
        "quiet", "be quiet", "silence", "enough", "never mind", "nevermind",
        "ruko", "ruk jao", "bas", "bas karo", "band karo", "chup", "chup ho jao",
        "rehne do", "chhodo", "रुको", "रुक जाओ", "बस", "बस करो", "बंद करो",
        "चुप", "चुप हो जाओ", "स्टॉप", "कैंसल", "रहने दो",
    }
)

_WHISPER_HALLUCINATIONS = {
    "you", "you.", "thank you", "thanks", "bye", "bye.", "mbc", "thank you.", "thanks.",
    "thanks for watching", "thank you for watching", "please subscribe", "i'm sorry",
    "so...", "...", "huh", "hmm", "okay.", "ok.",
    "धन्यवाद", "शुक्रिया", "subtitles by", "amara.org",
}


VOICE_PERSONAS: dict[str, dict[str, Any]] = {
    "bm_george": {"label": "J.A.R.V.I.S. (George)", "speed": 1.05, "backend": "kokoro"},
    "bm_lewis": {"label": "Executive (Lewis)", "speed": 1.00, "backend": "kokoro"},
    "bf_emma": {"label": "F.R.I.D.A.Y. (Emma)", "speed": 1.06, "backend": "kokoro"},
    "Daniel": {"label": "Native (Daniel)", "speed": 1.04, "backend": "macos_say"},
}


def humanize_spoken_text(text: str) -> str:
    """Convert telemetry/markdown output into natural, human-phrased speech for TTS."""
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text or "")
    s = re.sub(r"https?://\S+", "", s)
    s = re.sub(r"[*_`#]", "", s)
    s = re.sub(r"°\s*C\b", " degrees Celsius", s)
    s = re.sub(r"°\s*F\b", " degrees Fahrenheit", s)
    s = re.sub(r"\bkm/h\b", " kilometers per hour", s, flags=re.IGNORECASE)
    s = re.sub(r"\bkm/s\b", " kilometers per second", s, flags=re.IGNORECASE)
    s = re.sub(r"\bvs\.?\b", "versus", s, flags=re.IGNORECASE)
    s = re.sub(r"\bETA\b", "estimated time of arrival", s)
    s = re.sub(r"\be\.g\.", "for example", s, flags=re.IGNORECASE)
    s = re.sub(r"\bi\.e\.", "that is", s, flags=re.IGNORECASE)
    s = re.sub(r"\b(\d+)\s*mins?\b", r"\1 minutes", s, flags=re.IGNORECASE)
    s = re.sub(r"\b(\d+)\s*hrs?\b", r"\1 hours", s, flags=re.IGNORECASE)
    s = re.sub(r"\b(\d+)\s*secs?\b", r"\1 seconds", s, flags=re.IGNORECASE)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*%", r"\1 percent", s)
    s = s.replace("—", ", ").replace("–", ", ").replace("&", " and ").replace("•", ", ").replace("//", ", ").replace("|", ", ").replace("→", " to ")
    s = re.sub(r"\s*,\s*,+", ", ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def detect_speech_prosody(text: str, base_speed: float = 1.05) -> float:
    """Slightly adapt speaking pace for urgent warnings vs warm/calm remarks."""
    low = (text or "").lower()
    speed = float(base_speed)
    if any(k in low for k in ("urgent", "critical", "warning", "battery is down", "alert")):
        speed += 0.04
    elif any(k in low for k in ("good night", "stretch", "past midnight", "rest", "take a breath", "relax", "calm")):
        speed -= 0.05
    elif any(k in low for k in ("congratulations", "well done", "nailed", "awesome", "welcome home")):
        speed += 0.02
    return round(max(0.88, min(1.22, speed)), 3)


def is_likely_tts_echo(heard: str, spoken: str) -> bool:
    """Detect whether speech captured during TTS playback is acoustic bleed from Jarvis himself."""
    h_all = [w for w in re.findall(r"[a-zA-Z0-9\u0900-\u097F]{2,}", (heard or "").lower())]
    s_all = set(re.findall(r"[a-zA-Z0-9\u0900-\u097F]{2,}", (spoken or "").lower()))
    if not h_all:
        return True
    if is_stop_command(heard) or is_pause_and_listen_command(heard):
        return False
    # Never reject short action commands ("pause", "mute", "next", "skip", "scroll", "wait", "back")
    if len(h_all) <= 2 and any(w in _BARGE_ACTION_WORDS for w in h_all):
        return False
    if not s_all:
        return False

    h_content = [w for w in h_all if w not in _ECHO_STOPWORDS] or h_all
    s_content = {w for w in s_all if w not in _ECHO_STOPWORDS} or s_all
    overlap = sum(1 for w in h_content if w in s_content) / float(len(h_content))
    if WAKE_ONLY_RE.search(heard or "") and overlap < 0.78:
        return False
    if any(w in _BARGE_ACTION_WORDS for w in h_all) and overlap < 0.75:
        return False
    return overlap >= 0.55


def is_pause_and_listen_command(text: str) -> bool:
    """Return True for standalone 'wait / hold on / listen / suno' cues asking Jarvis to pause and listen."""
    cleaned = re.sub(r"[^\w\s\u0900-\u097F]", " ", (text or "").lower()).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return False
    m = WAKE_PREFIX_RE.match(cleaned)
    candidate = m.group(1).strip() if m and m.group(1).strip() else cleaned
    candidate = re.sub(r"^(?:please|hey|hi|bhai|yaar|arey|arre)\s+", "", candidate).strip()
    candidate = re.sub(r"\s+(?:please|now|bhai|yaar|jarvis)$", "", candidate).strip()
    return candidate in PAUSE_LISTEN_PHRASES or cleaned in PAUSE_LISTEN_PHRASES


def strip_barge_prefix(text: str) -> str:
    """Strip conversational interruption lead-ins ('wait, open chrome' -> 'open chrome')."""
    raw = (text or "").strip()
    if not raw or is_pause_and_listen_command(raw) or is_stop_command(raw):
        return raw
    stripped = _BARGE_PREFIX_RE.sub("", raw).strip()
    return stripped if len(stripped) >= 2 else raw


def is_stop_command(text: str) -> bool:
    """Return True when the utterance is a standalone stop/interrupt request."""
    cleaned = re.sub(r"[^\w\s\u0900-\u097F]", " ", text.lower()).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return False
    m = WAKE_PREFIX_RE.match(cleaned)
    candidate = m.group(1).strip() if m and m.group(1).strip() else cleaned
    candidate = re.sub(r"^(?:please|ok|okay|hey|hi|bhai|arey|arre|yaar|now)\s+", "", candidate).strip()
    candidate = re.sub(r"\s+(?:please|now|bhai|yaar|jarvis)$", "", candidate).strip()
    return candidate in STOP_PHRASES or cleaned in STOP_PHRASES


def is_hindi_or_hinglish(text: str) -> bool:
    """Detect Devanagari Hindi or common Romanized Hinglish words."""
    if DEVANAGARI_RE.search(text):
        return True
    words = set(re.findall(r"[a-zA-Z]+", text.lower()))
    hits = words & HINGLISH_MARKERS
    return len(hits) >= 2 or (len(hits) == 1 and bool(hits & {"namaste", "kholo", "chalu", "batao", "dikhao", "sunao", "kaise", "bhai", "issko", "samjhao"}))


class AudioEngine:
    """Manages microphone clap/speech detection and bilingual English + Hindi/Hinglish TTS."""

    def __init__(
        self,
        settings: JarvisSettings,
        loop: asyncio.AbstractEventLoop,
        on_event: EventCallback,
        on_user_speech: Callable[[str, bool], Awaitable[None]],
    ) -> None:
        self.settings = settings
        self.loop = loop
        self.on_event = on_event
        self.on_user_speech = on_user_speech

        self._stop_event = threading.Event()
        self._interrupt_event = threading.Event()
        self._audio_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=200)
        self._speech_q: queue.Queue[tuple[np.ndarray, bool]] = queue.Queue(maxsize=16)
        self._tts_lock = threading.Lock()
        self._tts_gen_lock = threading.Lock()
        self._speech_gen = 0
        self._speaking_until = 0.0
        self._is_speaking = False
        self._current_tts_text = ""
        self._active_out_stream = None
        self._duck_gain = 1.0
        self._target_duck_gain = 1.0
        self._self_tts_rms = 0.0
        self._followup_until = 0.0
        self._last_clap_ts = 0.0
        self._last_audio_frame_ts = time.monotonic()
        self._vad = NeuralVAD(SAMPLE_RATE)
        self._voice_id = VoiceVerifier(owner_name=settings.owner_name)
        self._capture_lock = threading.Lock()
        self._stream_lock = threading.RLock()
        self._out_stream_lock = threading.Lock()
        self._watchdog_backoff = 4.5
        self._watchdog_recoveries = 0
        self._capture_q: queue.Queue[np.ndarray] | None = None
        self._mic_paused = not settings.mic_enabled
        self._whisper_loading = False
        self._hud_mode = "main"

        self._whisper_model = None
        self._kokoro_en = None
        self._kokoro_en_ready = False
        self._stream: sd.InputStream | None = None

    def set_hud_mode(self, mode: str) -> None:
        self._hud_mode = mode

    def _drain_input_queues(self) -> None:
        for q_obj in (self._audio_q, self._speech_q):
            while True:
                try:
                    q_obj.get_nowait()
                except queue.Empty:
                    break

    def _open_stream(self) -> None:
        with self._stream_lock:
            if self._stream is not None or self._stop_event.is_set() or self._mic_paused:
                return
            try:
                stream = sd.InputStream(
                    samplerate=SAMPLE_RATE,
                    channels=1,
                    dtype="float32",
                    blocksize=BLOCK_SAMPLES,
                    latency="low",
                    callback=self._mic_callback,
                )
                stream.start()
                self._stream = stream
                self._last_audio_frame_ts = time.monotonic()
                self._watchdog_backoff = 4.5
            except Exception as exc:
                self._stream = None
                self._emit({"type": "status", "mic": "unavailable", "detail": str(exc)})

    def _close_stream(self) -> None:
        with self._stream_lock:
            stream = self._stream
            self._stream = None
            if stream is not None:
                try:
                    stream.stop()
                except Exception:
                    pass
                try:
                    stream.close()
                except Exception:
                    pass

    def set_mic_enabled(self, enabled: bool) -> None:
        with self._stream_lock:
            self._mic_paused = not enabled
            self.settings.mic_enabled = enabled
            self._drain_input_queues()
            if enabled:
                self._open_stream()
                if self._whisper_model is None and not self._whisper_loading and not self._stop_event.is_set():
                    threading.Thread(target=self._lazy_load_whisper, name="jarvis-lazy-whisper", daemon=True).start()
            else:
                self._close_stream()
                self._emit({"type": "listening", "active": False})
                self._emit({"type": "audio_level", "level": 0.0, "source": "mic"})

    def _lazy_load_whisper(self) -> None:
        if self._whisper_loading or self._whisper_model is not None or self._stop_event.is_set():
            return
        self._whisper_loading = True
        try:
            from faster_whisper import WhisperModel

            accel = "mps" if sys.platform == "darwin" else "cpu"
            if sys.platform == "win32":
                try:
                    import torch as _t

                    if _t.cuda.is_available():
                        accel = "cuda"
                except Exception:
                    pass
            try:
                if accel == "cpu":
                    raise RuntimeError("No GPU accelerator")
                wm = WhisperModel(self.settings.stt_model, device=accel, compute_type="float16")
                self._whisper_model = wm
                self._emit({"type": "status", "stt": f"{self.settings.stt_model} {accel.upper()}"})
            except Exception:
                wm = WhisperModel(self.settings.stt_model, device="cpu", compute_type="int8", cpu_threads=2, num_workers=1)
                self._whisper_model = wm
                self._emit({"type": "status", "stt": f"{self.settings.stt_model} CPU"})
        except Exception as exc:
            self._emit({"type": "status", "stt": "error", "detail": str(exc)})
        finally:
            self._whisper_loading = False

    def health_info(self) -> dict[str, Any]:
        with self._stream_lock:
            mic_active = self._stream is not None
        return {
            "mic_enabled": not self._mic_paused,
            "mic_stream_active": mic_active,
            "watchdog_recoveries": self._watchdog_recoveries,
            "stt_ready": self._whisper_model is not None,
            "tts_ready": bool(self._kokoro_en_ready or self.settings.tts_backend != "kokoro"),
            "is_speaking": self._is_speaking,
        }

    def is_mic_enabled(self) -> bool:
        return not self._mic_paused

    def set_language_mode(self, mode: str) -> None:
        if mode in ("auto", "en", "hi"):
            self.settings.stt_language = mode

    def set_tts_voice(self, voice_id: str) -> str:
        """Switch Jarvis voice persona cleanly across Kokoro British & macOS voices."""
        vid = voice_id if voice_id in VOICE_PERSONAS else "bm_george"
        meta = VOICE_PERSONAS[vid]
        self.settings.tts_voice = vid
        self.settings.tts_speed = float(meta["speed"])
        self.settings.tts_backend = str(meta["backend"])
        return str(meta["label"])

    def set_speech_style(self, style: str) -> str:
        st = (style or "natural").strip().lower()
        if st not in ("natural", "concise", "detailed"):
            st = "natural"
        self.settings.speech_style = st
        return st

    def start(self) -> None:
        threading.Thread(target=self._preload_models, name="jarvis-models", daemon=True).start()
        threading.Thread(target=self._process_audio_loop, name="jarvis-vad", daemon=True).start()
        threading.Thread(target=self._transcribe_loop, name="jarvis-stt", daemon=True).start()
        if self.settings.mic_enabled:
            self._open_stream()
        else:
            self._emit({"type": "status", "mic_enabled": False})

    def stop(self) -> None:
        self._stop_event.set()
        self.interrupt()
        self._drain_input_queues()
        self._close_stream()

    def arm_listen_window(self, seconds: float = 18.0) -> None:
        """Keep Jarvis ready for a wake-free follow-up command after 'wait / hold on / listen'."""
        self._followup_until = time.monotonic() + max(3.0, min(45.0, float(seconds)))
        self._target_duck_gain = 1.0
        self._duck_gain = 1.0

    def interrupt(self, clear_queue: bool = True) -> int:
        """Immediately halt active/queued speech output without blocking the event loop on CoreAudio."""
        with self._tts_gen_lock:
            self._speech_gen += 1
            gen = self._speech_gen
            self._interrupt_event.set()
        # Never call sd.stop()/stream.abort() synchronously here — on macOS CoreAudio
        # calling FinishStoppingStream across threads races HALB_Mutex against the owning
        # audio thread's write/stop/close and can deadlock uvloop. Both _write_stream_metered
        # and _play_with_meter check _should_abort_speech(gen) every <=25-40ms and stop cleanly.
        if clear_queue:
            while True:
                try:
                    self._speech_q.get_nowait()
                except queue.Empty:
                    break
        self._is_speaking = False
        self._self_tts_rms = 0.0
        self._target_duck_gain = 1.0
        self._duck_gain = 1.0
        self._emit({"type": "tts_state", "speaking": False})
        self._emit({"type": "audio_level", "level": 0.0, "source": "tts"})
        return gen

    def _should_abort_speech(self, gen: int) -> bool:
        return self._stop_event.is_set() or self._interrupt_event.is_set() or gen != self._speech_gen

    def _emit(self, payload: dict[str, Any]) -> None:
        if not self.loop.is_closed():
            asyncio.run_coroutine_threadsafe(self.on_event(payload), self.loop)

    def _preload_models(self) -> None:
        import gc

        try:
            import torch

            torch.set_num_threads(2)
            try:
                torch.set_num_interop_threads(1)
            except Exception:
                pass
        except Exception:
            pass

        def _load_whisper() -> None:
            if self.settings.performance_mode == "eco" and self._mic_paused:
                self._emit({"type": "status", "stt": f"{self.settings.stt_model} LAZY (ECO)"})
                return
            try:
                from faster_whisper import WhisperModel

                backend_tag = "CPU"
                accel_device = "mps" if sys.platform == "darwin" else "cuda"
                if sys.platform == "win32":
                    try:
                        import torch as _t

                        if not _t.cuda.is_available():
                            accel_device = "cpu"
                    except Exception:
                        accel_device = "cpu"
                try:
                    if accel_device == "cpu":
                        raise RuntimeError("No GPU accelerator")
                    # Apple Silicon Metal (MPS) or NVIDIA CUDA for fast STT
                    wm = WhisperModel(self.settings.stt_model, device=accel_device, compute_type="float16")
                    list(
                        wm.transcribe(
                            np.zeros(SAMPLE_RATE // 2, dtype=np.float32),
                            beam_size=1,
                            temperature=0.0,
                            without_timestamps=True,
                        )[0]
                    )
                    self._whisper_model = wm
                    backend_tag = accel_device.upper()
                except Exception:
                    wm = WhisperModel(
                        self.settings.stt_model,
                        device="cpu",
                        compute_type="int8",
                        cpu_threads=2,
                        num_workers=1,
                    )
                    list(
                        wm.transcribe(
                            np.zeros(SAMPLE_RATE // 2, dtype=np.float32),
                            beam_size=1,
                            temperature=0.0,
                            without_timestamps=True,
                        )[0]
                    )
                    self._whisper_model = wm
                    backend_tag = "CPU"
                silero_ok = self._vad.try_load_cached_silero()
                vad_tag = "SILERO" if silero_ok else "SPECTRAL"
                self._emit({"type": "status", "stt": f"{self.settings.stt_model} {backend_tag} {vad_tag}"})
            except Exception as exc:
                self._emit({"type": "status", "stt": "error", "detail": str(exc)})

        def _load_kokoro() -> None:
            if self.settings.tts_backend != "kokoro":
                return
            try:
                from kokoro import KPipeline

                kp = KPipeline(lang_code="b", repo_id="hexgrad/Kokoro-82M")
                # Warm up first synthesis graph so spoken reply #1 starts in ~350ms instead of ~1.5s
                list(kp("Ready.", voice=self.settings.tts_voice, speed=self.settings.tts_speed))
                self._kokoro_en = kp
                self._kokoro_en_ready = True
                self._emit(
                    {
                        "type": "status",
                        "tts": f"kokoro {self.settings.tts_voice}",
                        "voice": self.settings.tts_voice,
                    }
                )
            except Exception as exc:
                self._emit({"type": "status", "tts": "macos_say", "detail": str(exc)})

        t_w = threading.Thread(target=_load_whisper, name="jarvis-load-whisper", daemon=True)
        t_k = threading.Thread(target=_load_kokoro, name="jarvis-load-kokoro", daemon=True)
        t_w.start()
        t_k.start()
        t_w.join(timeout=40.0)
        t_k.join(timeout=40.0)
        gc.collect()

    def capture_voice_sample(self, duration_sec: float = 3.2) -> np.ndarray | None:
        """Capture clean 16 kHz microphone audio for owner voice enrollment or verification."""
        with self._capture_lock:
            cap_q: queue.Queue[np.ndarray] = queue.Queue(maxsize=400)
            self._capture_q = cap_q
            opened_temp = False
            if self._stream is None:
                self._open_stream()
                opened_temp = True
            chunks: list[np.ndarray] = []
            target_samples = int(SAMPLE_RATE * max(1.5, duration_sec))
            collected = 0
            deadline = time.monotonic() + duration_sec + 1.5
            try:
                while collected < target_samples and time.monotonic() < deadline and not self._stop_event.is_set():
                    try:
                        chunk = cap_q.get(timeout=0.2)
                        chunks.append(chunk)
                        collected += len(chunk)
                    except queue.Empty:
                        continue
            finally:
                self._capture_q = None
                self._drain_input_queues()
                if opened_temp and self._mic_paused:
                    self._close_stream()
            return np.concatenate(chunks) if chunks else None

    def _mic_callback(self, indata: np.ndarray, frames: int, time_info: Any, status: Any) -> None:
        if self._stop_event.is_set():
            return
        self._last_audio_frame_ts = time.monotonic()
        chunk = np.nan_to_num(indata[:, 0], nan=0.0, posinf=0.0, neginf=0.0).copy()
        cap_q = self._capture_q
        if cap_q is not None:
            try:
                cap_q.put_nowait(chunk)
            except queue.Full:
                pass
        if self._mic_paused or cap_q is not None:
            return
        try:
            self._audio_q.put_nowait(chunk)
        except queue.Full:
            pass

    def _process_audio_loop(self) -> None:
        ring: list[np.ndarray] = []
        recording: list[np.ndarray] = []
        in_speech = False
        last_speech_ts = 0.0
        speech_start_ts = 0.0
        barge_recording: list[np.ndarray] = []
        barge_active = False
        barge_hits = 0
        barge_start_ts = 0.0
        barge_last_ts = 0.0
        noise_floor = 0.008
        last_level_emit = 0.0

        while not self._stop_event.is_set():
            try:
                frame = self._audio_q.get(timeout=0.1)
            except queue.Empty:
                if (
                    not self._stop_event.is_set()
                    and not self._mic_paused
                    and self._capture_q is None
                    and (time.monotonic() - self._last_audio_frame_ts) > self._watchdog_backoff
                ):
                    # Recover safely under _stream_lock with exponential backoff after macOS sleep/wake or headset change
                    self._last_audio_frame_ts = time.monotonic()
                    self._watchdog_backoff = min(30.0, self._watchdog_backoff * 2.0)
                    self._watchdog_recoveries += 1
                    with self._stream_lock:
                        if not self._stop_event.is_set() and not self._mic_paused and self._capture_q is None:
                            self._close_stream()
                            self._open_stream()
                continue

            if self._mic_paused:
                in_speech = False
                barge_active = False
                recording.clear()
                barge_recording.clear()
                continue

            now = time.monotonic()
            rms = float(np.sqrt(np.mean(frame * frame)))
            peak = float(np.max(np.abs(frame)))

            # Maintain short pre-roll ring continuously for snappy stop barge-in.
            ring.append(frame)
            if len(ring) > PRE_ROLL_FRAMES:
                ring.pop(0)

            if self._is_speaking or now < self._speaking_until:
                in_speech = False
                recording.clear()
                # Adaptive full-duplex barge-in: accounts for speaker bleed energy + instantly ducks volume on voice
                barge_thresh = max(0.0115, noise_floor * 2.2, self._self_tts_rms * 0.36)
                is_voice = rms > barge_thresh and self._vad.speech_probability(frame, noise_floor) >= 0.24
                if not barge_active:
                    if is_voice:
                        barge_hits += 1
                        if barge_hits >= 2:
                            barge_active = True
                            barge_start_ts = now
                            barge_last_ts = now
                            barge_recording = list(ring[-14:])
                            # Instant Siri-style acoustic ducking while confirming real human speech
                            self._target_duck_gain = 0.14
                            self._emit({"type": "listening", "active": True})
                    else:
                        barge_hits = 0
                        self._target_duck_gain = 1.0
                else:
                    barge_recording.append(frame)
                    if is_voice or rms > barge_thresh * 0.65:
                        barge_last_ts = now
                    if (now - barge_last_ts) >= 0.56 or (now - barge_start_ts) >= 5.5:
                        barge_active = False
                        barge_hits = 0
                        audio = np.concatenate(barge_recording)
                        barge_recording.clear()
                        if len(audio) >= int(SAMPLE_RATE * 0.26) and float(np.percentile(np.abs(audio), 95)) >= 0.007:
                            try:
                                self._speech_q.put_nowait((audio, True))
                            except queue.Full:
                                pass
                        else:
                            self._target_duck_gain = 1.0
                            self._emit({"type": "listening", "active": False})
                continue

            if barge_active or barge_hits:
                barge_active = False
                barge_hits = 0
                barge_recording.clear()
                self._target_duck_gain = 1.0

            if now - last_level_emit >= 0.055:
                last_level_emit = now
                self._emit(
                    {
                        "type": "audio_level",
                        "level": min(1.0, round(rms * 9.0, 3)),
                        "vad": self._vad.last_prob,
                        "source": "mic",
                    }
                )

            if self.settings.clap_enabled and not in_speech and (now - self._last_clap_ts) > 1.3:
                if self._vad.is_clap_transient(
                    frame,
                    noise_floor,
                    self.settings.clap_peak_threshold,
                    self.settings.clap_ratio_threshold,
                ):
                    self._last_clap_ts = now
                    self._emit({"type": "clap_detected"})
                    asyncio.run_coroutine_threadsafe(self._handle_clap(), self.loop)
                    continue

            speech_thresh = max(0.0052, noise_floor * 1.68)
            if not in_speech:
                if rms < speech_thresh:
                    noise_floor = max(0.0025, 0.96 * noise_floor + 0.04 * min(rms, 0.022))
                if rms > speech_thresh and self._vad.speech_probability(frame, noise_floor) >= 0.22:
                    in_speech = True
                    speech_start_ts = now
                    last_speech_ts = now
                    recording = list(ring)
                    self._emit({"type": "listening", "active": True})
            else:
                recording.append(frame)
                if rms > speech_thresh * 0.68:
                    last_speech_ts = now
                if (now - last_speech_ts) >= SILENCE_HANG_SEC or (now - speech_start_ts) >= MAX_UTTERANCE_SEC:
                    in_speech = False
                    self._emit({"type": "listening", "active": False})
                    audio = np.concatenate(recording)
                    recording.clear()
                    if (
                        not self._mic_paused
                        and (now - speech_start_ts) >= 0.14
                        and len(audio) >= int(SAMPLE_RATE * 0.26)
                        and float(np.percentile(np.abs(audio), 95)) >= 0.006
                    ):
                        try:
                            self._speech_q.put_nowait((audio, False))
                        except queue.Full:
                            pass

    async def _handle_clap(self) -> None:
        if self._hud_mode == "standby":
            await self.on_event({"type": "hud_command", "mode": "main", "bring_to_front": True})
            await self.speak_async("Welcome home, sir.")
        else:
            await self.on_event({"type": "hud_command", "bring_to_front": True, "pulse": True})
            await self.speak_async("At your service, sir.")

    def _transcribe_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                audio, barge_in_only = self._speech_q.get(timeout=0.2)
            except queue.Empty:
                continue
            if self._mic_paused or self._whisper_model is None:
                continue
            if self._voice_id.is_enrolled and self.settings.voice_lock_enabled:
                auth = self._voice_id.verify(audio, SAMPLE_RATE, self.settings.voice_threshold)
                self._emit(
                    {
                        "type": "voice_auth",
                        "verified": bool(auth.get("verified")),
                        "score": auth.get("score", 0.0),
                        "owner": self.settings.owner_name,
                    }
                )
                if not auth.get("verified"):
                    continue
            try:
                wav = np.nan_to_num(np.asarray(audio, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0).flatten()
                if len(wav) > 0:
                    wav = wav - float(np.mean(wav))
                    peak = float(np.max(np.abs(wav)))
                    if 0.005 <= peak < 0.25:
                        wav = wav * min(8.0, 0.32 / peak)
                    wav = np.clip(wav, -0.98, 0.98).astype(np.float32)

                lang_arg = None
                task_arg = "transcribe"
                if self.settings.stt_language == "en":
                    lang_arg = "en"
                    task_arg = "transcribe"
                elif self.settings.stt_language == "hi":
                    # Directly translate Hindi / Hinglish speech into crisp English for exact command execution
                    lang_arg = "hi"
                    task_arg = "translate"

                prompt_txt = BARGE_IN_PROMPT if barge_in_only else STT_INITIAL_PROMPT
                segments, info = self._whisper_model.transcribe(
                    wav,
                    language=lang_arg,
                    task=task_arg,
                    beam_size=1,
                    temperature=0.0,
                    without_timestamps=True,
                    vad_filter=False,
                    condition_on_previous_text=False,
                    no_speech_threshold=0.82,
                    log_prob_threshold=-2.0,
                    initial_prompt=prompt_txt,
                )
                seg_list = list(segments)
                valid_parts = [
                    seg.text.strip()
                    for seg in seg_list
                    if getattr(seg, "no_speech_prob", 0.0) <= 0.85
                    and getattr(seg, "avg_logprob", 0.0) >= -2.0
                ]
                text = " ".join(p for p in valid_parts if p).strip()
                detected_lang = str(getattr(info, "language", "") or "").lower()
                translated_from = ""

                # Auto mode: whenever Hindi/Urdu/regional Indic speech or Devanagari is detected, translate straight to English!
                needs_translate = (
                    task_arg == "transcribe"
                    and (
                        detected_lang in _TRANSLATE_LANGS
                        or bool(DEVANAGARI_RE.search(text))
                        or (lang_arg is None and bool(_NON_LATIN_OR_DEV_RE.search(text)))
                    )
                )
                if needs_translate and text:
                    translated_from = text
                    src_lang = detected_lang if detected_lang in _TRANSLATE_LANGS else "hi"
                    segs_tr, _ = self._whisper_model.transcribe(
                        wav,
                        language=src_lang,
                        task="translate",
                        beam_size=1,
                        temperature=0.0,
                        without_timestamps=True,
                        vad_filter=False,
                        condition_on_previous_text=False,
                        no_speech_threshold=0.85,
                        log_prob_threshold=-2.0,
                        initial_prompt=STT_INITIAL_PROMPT,
                    )
                    tr_parts = [
                        seg.text.strip()
                        for seg in segs_tr
                        if getattr(seg, "no_speech_prob", 0.0) <= 0.88
                        and getattr(seg, "avg_logprob", 0.0) >= -2.0
                    ]
                    tr_text = " ".join(p for p in tr_parts if p).strip()
                    if tr_text:
                        text = tr_text
                elif lang_arg is None and (not text or len(text) < 2):
                    # Quiet fallback pass in English if auto-detect returned blank
                    segs_en, _ = self._whisper_model.transcribe(
                        wav,
                        language="en",
                        task="transcribe",
                        beam_size=1,
                        temperature=0.0,
                        without_timestamps=True,
                        vad_filter=False,
                        condition_on_previous_text=False,
                        no_speech_threshold=0.85,
                        log_prob_threshold=-2.0,
                        initial_prompt=prompt_txt,
                    )
                    en_parts = [
                        seg.text.strip()
                        for seg in segs_en
                        if getattr(seg, "no_speech_prob", 0.0) <= 0.88
                        and getattr(seg, "avg_logprob", 0.0) >= -2.0
                    ]
                    en_text = " ".join(p for p in en_parts if p).strip()
                    if en_text:
                        text = en_text

                # Also capture translated flag for HUD transparency
                if translated_from and translated_from != text:
                    self._emit({"type": "stt_translated", "from": translated_from, "to": text})
            except Exception:
                continue
            if self._mic_paused or not text or len(text) < 2:
                continue
            if text.lower().strip(".!?। ") in _WHISPER_HALLUCINATIONS:
                continue

            if barge_in_only:
                if is_stop_command(text):
                    self.interrupt(clear_queue=False)
                    asyncio.run_coroutine_threadsafe(self.on_user_speech(text, False), self.loop)
                    continue
                if is_pause_and_listen_command(text):
                    self.interrupt(clear_queue=False)
                    self.arm_listen_window(18.0)
                    self._emit({"type": "barge_in", "text": text, "mode": "listen"})
                    asyncio.run_coroutine_threadsafe(self.on_user_speech(text, True), self.loop)
                    continue
                if is_likely_tts_echo(text, self._current_tts_text):
                    # Acoustic bleed from Jarvis himself — restore full speaking volume smoothly
                    self._target_duck_gain = 1.0
                    self._emit({"type": "listening", "active": False})
                    continue
                # True human barge-in: user gave a fresh command mid-answer!
                self.interrupt(clear_queue=False)
                self.arm_listen_window(18.0)
                m_bi = WAKE_PREFIX_RE.match(text)
                cmd_bi = m_bi.group(1).strip() if m_bi and m_bi.group(1).strip() else text
                cmd_bi = strip_barge_prefix(cmd_bi)
                self._emit({"type": "barge_in", "text": cmd_bi, "mode": "command"})
                asyncio.run_coroutine_threadsafe(
                    self.on_user_speech(cmd_bi, bool(WAKE_ONLY_RE.search(text))),
                    self.loop,
                )
                continue

            if is_stop_command(text):
                self.interrupt()
                asyncio.run_coroutine_threadsafe(self.on_user_speech(text, False), self.loop)
                continue

            is_wake = bool(WAKE_ONLY_RE.search(text)) or (time.monotonic() < self._followup_until)
            m = WAKE_PREFIX_RE.match(text)
            command_text = m.group(1).strip() if m else text

            if self._hud_mode == "standby" and not is_wake:
                continue

            asyncio.run_coroutine_threadsafe(
                self.on_user_speech(command_text or text, is_wake),
                self.loop,
            )

    async def speak_async(self, text: str) -> None:
        clean = humanize_spoken_text(text)
        if not clean:
            return
        with self._tts_gen_lock:
            my_gen = self._speech_gen
        await asyncio.to_thread(self._speak_blocking, [clean], my_gen, clean)

    async def speak_stream(self, sentence_queue: "asyncio.Queue[str | None]", full_text_ref: list[str]) -> None:
        """Consume streamed LLM sentences in real time so sentence 1 speaks immediately."""
        with self._tts_gen_lock:
            my_gen = self._speech_gen

        def _consume_blocking() -> None:
            with self._tts_lock:
                with self._tts_gen_lock:
                    if self._stop_event.is_set() or my_gen != self._speech_gen:
                        return
                    self._interrupt_event.clear()
                self._is_speaking = True
                self._current_tts_text = ""
                self._emit({"type": "tts_state", "speaking": True, "lang": "en"})
                out_stream = None
                try:
                    if self.settings.tts_backend == "kokoro" and self._kokoro_en_ready and self._kokoro_en is not None:
                        out_stream = sd.OutputStream(samplerate=24000, channels=1, dtype="float32")
                        out_stream.start()
                        with self._out_stream_lock:
                            self._active_out_stream = out_stream
                    while not self._should_abort_speech(my_gen):
                        fut = asyncio.run_coroutine_threadsafe(sentence_queue.get(), self.loop)
                        try:
                            sent = fut.result(timeout=20.0)
                        except Exception:
                            break
                        if sent is None:
                            break
                        clean = humanize_spoken_text(sent)
                        if not clean:
                            continue
                        self._current_tts_text = (self._current_tts_text + " " + clean).strip()
                        if out_stream is not None and self._kokoro_en is not None:
                            eff_speed = detect_speech_prosody(clean, self.settings.tts_speed)
                            for _, _, audio in self._kokoro_en(
                                clean,
                                voice=self.settings.tts_voice,
                                speed=eff_speed,
                            ):
                                if self._should_abort_speech(my_gen):
                                    return
                                self._write_stream_metered(out_stream, np.asarray(audio, dtype=np.float32), 24000, my_gen)
                        elif not self._should_abort_speech(my_gen):
                            self._speak_macos_say(clean, my_gen)
                except Exception:
                    if not self._should_abort_speech(my_gen) and full_text_ref:
                        rem = humanize_spoken_text("".join(full_text_ref))
                        if rem:
                            self._speak_macos_say(rem, my_gen)
                finally:
                    if out_stream is not None:
                        with self._out_stream_lock:
                            if self._active_out_stream is out_stream:
                                self._active_out_stream = None
                        try:
                            out_stream.stop()
                        except Exception:
                            pass
                        try:
                            out_stream.close()
                        except Exception:
                            pass
                    self._is_speaking = False
                    self._current_tts_text = ""
                    now_ts = time.monotonic()
                    self._speaking_until = now_ts + (0.08 if self._interrupt_event.is_set() else 0.16)
                    if not self._interrupt_event.is_set():
                        self._followup_until = now_ts + 16.0
                    self._emit({"type": "tts_state", "speaking": False})

        await asyncio.to_thread(_consume_blocking)

    def _write_stream_metered(self, stream: sd.OutputStream, waveform: np.ndarray, sample_rate: int, gen: int) -> None:
        wav = np.asarray(waveform, dtype=np.float32).flatten()
        step = max(1, int(sample_rate * 0.04))
        for idx in range(0, len(wav), step):
            if self._should_abort_speech(gen):
                return
            seg = wav[idx : idx + step]
            amp = float(np.sqrt(np.mean(seg * seg)))
            # Smoothly ramp duck gain so mid-sentence interruption ducks cleanly without audio clicks
            start_g = float(self._duck_gain)
            target_g = float(self._target_duck_gain)
            end_g = start_g + (target_g - start_g) * (0.65 if target_g < start_g else 0.35)
            self._duck_gain = end_g
            ramp = np.linspace(start_g, end_g, len(seg), dtype=np.float32)
            out_seg = seg * ramp
            self._self_tts_rms = float(amp * end_g)
            self._emit({"type": "audio_level", "level": min(1.0, round(amp * end_g * 5.0, 3)), "source": "tts"})
            stream.write(out_seg.reshape(-1, 1))

    def _speak_blocking(self, sentences: list[str], gen: int, display_text: str) -> None:
        with self._tts_lock:
            with self._tts_gen_lock:
                if self._stop_event.is_set() or gen != self._speech_gen:
                    return
                self._interrupt_event.clear()
            self._current_tts_text = display_text
            self._is_speaking = True
            self._emit({"type": "tts_state", "speaking": True, "text": display_text, "lang": "en"})
            out_stream = None
            try:
                if self.settings.tts_backend == "kokoro" and self._kokoro_en_ready and self._kokoro_en is not None:
                    out_stream = sd.OutputStream(samplerate=24000, channels=1, dtype="float32")
                    out_stream.start()
                    with self._out_stream_lock:
                        self._active_out_stream = out_stream
                    for s in sentences:
                        eff_speed = detect_speech_prosody(s, self.settings.tts_speed)
                        for _, _, audio in self._kokoro_en(
                            s,
                            voice=self.settings.tts_voice,
                            speed=eff_speed,
                        ):
                            if self._should_abort_speech(gen):
                                return
                            self._write_stream_metered(out_stream, np.asarray(audio, dtype=np.float32), 24000, gen)
                    return
                if not self._should_abort_speech(gen):
                    self._speak_macos_say(display_text, gen)
            except Exception:
                if not self._should_abort_speech(gen):
                    self._speak_macos_say(display_text, gen)
            finally:
                if out_stream is not None:
                    with self._out_stream_lock:
                        if self._active_out_stream is out_stream:
                            self._active_out_stream = None
                    try:
                        out_stream.stop()
                    except Exception:
                        pass
                    try:
                        out_stream.close()
                    except Exception:
                        pass
                self._is_speaking = False
                self._current_tts_text = ""
                now_ts = time.monotonic()
                self._speaking_until = now_ts + (0.08 if self._interrupt_event.is_set() else 0.16)
                if not self._interrupt_event.is_set():
                    self._followup_until = now_ts + 16.0
                self._emit({"type": "tts_state", "speaking": False})

    def _play_with_meter(self, waveform: np.ndarray, sample_rate: int, gen: int) -> None:
        if self._should_abort_speech(gen):
            return
        sd.play(waveform, samplerate=sample_rate)
        step = max(1, int(sample_rate * 0.04))
        total = len(waveform)
        start = time.monotonic()
        idx = 0
        interrupted = False
        while idx < total:
            if self._should_abort_speech(gen):
                interrupted = True
                try:
                    sd.stop()
                except Exception:
                    pass
                break
            seg = waveform[idx : idx + step]
            amp = float(np.sqrt(np.mean(seg * seg)))
            self._emit({"type": "audio_level", "level": min(1.0, round(amp * 5.0, 3)), "source": "tts"})
            idx += step
            target_t = start + (idx / sample_rate)
            while True:
                if self._should_abort_speech(gen):
                    interrupted = True
                    try:
                        sd.stop()
                    except Exception:
                        pass
                    break
                rem = target_t - time.monotonic()
                if rem <= 0:
                    break
                time.sleep(min(0.025, rem))
            if interrupted:
                break
        if not interrupted:
            sd.wait()

    def _speak_macos_say(self, text: str, gen: int) -> None:
        if sys.platform == "win32":
            from backend.platform_win import speak_windows_sapi

            if not self._should_abort_speech(gen):
                rate = int(round((float(self.settings.tts_speed) - 1.0) * 6.0))
                speak_windows_sapi(text, rate=rate)
            return
        voice = self.settings.macos_fallback_voice
        with tempfile.NamedTemporaryFile(suffix=".aiff", delete=False) as f:
            tmp_path = f.name
        try:
            subprocess.run(["say", "-v", voice, "-o", tmp_path, text], check=True, timeout=30)
            if self._should_abort_speech(gen):
                return
            import soundfile as sf

            data, sr = sf.read(tmp_path, dtype="float32")
            if data.ndim > 1:
                data = data.mean(axis=1)
            self._play_with_meter(data, sr, gen)
        except Exception:
            if not self._should_abort_speech(gen):
                subprocess.run(["say", "-v", voice, text], check=False)
        finally:
            Path(tmp_path).unlink(missing_ok=True)
