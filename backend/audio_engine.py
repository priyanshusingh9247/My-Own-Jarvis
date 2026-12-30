"""Always-on Audio Engine: Clap detection, multilingual EN/HI/Hinglish Whisper STT, and Dual Kokoro TTS."""

from __future__ import annotations

import asyncio
import queue
import re
import subprocess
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
PRE_ROLL_FRAMES = 14  # ~450 ms pre-roll
SILENCE_HANG_SEC = 0.78
MAX_UTTERANCE_SEC = 14.0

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
    "Jarvis, Holodesk, Open palm shields, Palm shields, Arcane portal, Laser harp, Neuro brain, "
    "Spatial cards, Sigil draw, Wireframe, Explode, Open Chrome, Open Safari, VS Code, Terminal, uGSOT, "
    "Solve all questions, Submit, Finish, Stop, Ruko, Mic, Cam, Camera, Switch off mic and cam, Band karo, जार्विस, स्टॉप, रुको."
)
BARGE_IN_PROMPT = "Stop, Stop Jarvis, Stop talking, Cancel, Abort, Ruko, Bas, Band karo, Chup, रुको, बस करो, स्टॉप."
_NON_LATIN_OR_DEV_RE = re.compile(r"[^\u0000-\u024F\u0900-\u097F\s\d\W]")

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
        self._last_clap_ts = 0.0
        self._last_audio_frame_ts = time.monotonic()
        self._vad = NeuralVAD(SAMPLE_RATE)
        self._voice_id = VoiceVerifier(owner_name=settings.owner_name)
        self._capture_lock = threading.Lock()
        self._capture_q: queue.Queue[np.ndarray] | None = None
        self._mic_paused = not settings.mic_enabled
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
        if self._stream is not None:
            return
        try:
            self._stream = sd.InputStream(
                samplerate=SAMPLE_RATE,
                channels=1,
                dtype="float32",
                blocksize=BLOCK_SAMPLES,
                latency="low",
                callback=self._mic_callback,
            )
            self._stream.start()
            self._last_audio_frame_ts = time.monotonic()
        except Exception as exc:
            self._stream = None
            self._emit({"type": "status", "mic": "unavailable", "detail": str(exc)})

    def _close_stream(self) -> None:
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    def set_mic_enabled(self, enabled: bool) -> None:
        self._mic_paused = not enabled
        self.settings.mic_enabled = enabled
        self._drain_input_queues()
        if enabled:
            self._open_stream()
        else:
            self._close_stream()
            self._emit({"type": "listening", "active": False})
            self._emit({"type": "audio_level", "level": 0.0, "source": "mic"})

    def is_mic_enabled(self) -> bool:
        return not self._mic_paused

    def set_language_mode(self, mode: str) -> None:
        if mode in ("auto", "en", "hi"):
            self.settings.stt_language = mode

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

    def interrupt(self) -> int:
        """Immediately halt active/queued speech output and drain stale mic utterances."""
        with self._tts_gen_lock:
            self._speech_gen += 1
            gen = self._speech_gen
            self._interrupt_event.set()
        try:
            sd.stop()
        except Exception:
            pass
        while True:
            try:
                self._speech_q.get_nowait()
            except queue.Empty:
                break
        self._is_speaking = False
        self._emit({"type": "tts_state", "speaking": False})
        self._emit({"type": "audio_level", "level": 0.0, "source": "tts"})
        return gen

    def _should_abort_speech(self, gen: int) -> bool:
        return self._stop_event.is_set() or self._interrupt_event.is_set() or gen != self._speech_gen

    def _emit(self, payload: dict[str, Any]) -> None:
        if not self.loop.is_closed():
            asyncio.run_coroutine_threadsafe(self.on_event(payload), self.loop)

    def _preload_models(self) -> None:
        try:
            from faster_whisper import WhisperModel

            self._whisper_model = WhisperModel(
                self.settings.stt_model,
                device="cpu",
                compute_type="int8",
            )
            # Warm up inference graph on silence so first user utterance is snappy.
            list(self._whisper_model.transcribe(np.zeros(SAMPLE_RATE // 2, dtype=np.float32), beam_size=1)[0])
            silero_ok = self._vad.try_load_cached_silero()
            vad_tag = "SILERO" if silero_ok else "SPECTRAL"
            self._emit({"type": "status", "stt": f"{self.settings.stt_model} {vad_tag} EN/HI"})
        except Exception as exc:
            self._emit({"type": "status", "stt": "error", "detail": str(exc)})

        if self.settings.tts_backend == "kokoro":
            try:
                from kokoro import KPipeline

                self._kokoro_en = KPipeline(lang_code="b", repo_id="hexgrad/Kokoro-82M")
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
        barge_start_ts = 0.0
        barge_last_ts = 0.0
        noise_floor = 0.008
        last_level_emit = 0.0

        while not self._stop_event.is_set():
            try:
                frame = self._audio_q.get(timeout=0.1)
            except queue.Empty:
                if (
                    not self._mic_paused
                    and self._capture_q is None
                    and (time.monotonic() - self._last_audio_frame_ts) > 4.5
                ):
                    # Recover seamlessly if macOS sleep/wake or headset switch stalled the PortAudio stream
                    self._last_audio_frame_ts = time.monotonic()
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
                barge_thresh = max(0.022, noise_floor * 3.0)
                if not barge_active:
                    if rms > barge_thresh:
                        barge_active = True
                        barge_start_ts = now
                        barge_last_ts = now
                        barge_recording = list(ring[-8:])
                else:
                    barge_recording.append(frame)
                    if rms > barge_thresh * 0.75:
                        barge_last_ts = now
                    if (now - barge_last_ts) >= 0.38 or (now - barge_start_ts) >= 1.65:
                        barge_active = False
                        audio = np.concatenate(barge_recording)
                        barge_recording.clear()
                        if len(audio) >= int(SAMPLE_RATE * 0.35):
                            try:
                                self._speech_q.put_nowait((audio, True))
                            except queue.Full:
                                pass
                continue

            if barge_active:
                barge_active = False
                barge_recording.clear()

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

            speech_thresh = max(0.0075, noise_floor * 1.95)
            if not in_speech:
                if rms < speech_thresh:
                    noise_floor = 0.96 * noise_floor + 0.04 * min(rms, 0.025)
                if rms > speech_thresh and self._vad.speech_probability(frame, noise_floor) >= 0.28:
                    in_speech = True
                    speech_start_ts = now
                    last_speech_ts = now
                    recording = list(ring)
                    self._emit({"type": "listening", "active": True})
            else:
                recording.append(frame)
                if rms > speech_thresh * 0.72:
                    last_speech_ts = now
                if (now - last_speech_ts) >= 0.56 or (now - speech_start_ts) >= MAX_UTTERANCE_SEC:
                    in_speech = False
                    self._emit({"type": "listening", "active": False})
                    audio = np.concatenate(recording)
                    recording.clear()
                    if (
                        not self._mic_paused
                        and (now - speech_start_ts) >= 0.14
                        and len(audio) >= int(SAMPLE_RATE * 0.30)
                        and float(np.percentile(np.abs(audio), 95)) >= 0.011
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
                if self.settings.stt_language == "en":
                    lang_arg = "en"
                elif self.settings.stt_language == "hi":
                    lang_arg = "hi"

                prompt_txt = BARGE_IN_PROMPT if barge_in_only else STT_INITIAL_PROMPT
                segments, _ = self._whisper_model.transcribe(
                    wav,
                    language=lang_arg,
                    beam_size=1,
                    vad_filter=False,
                    condition_on_previous_text=False,
                    no_speech_threshold=0.72,
                    log_prob_threshold=-1.8,
                    initial_prompt=prompt_txt,
                )
                seg_list = list(segments)
                valid_parts = [
                    seg.text.strip()
                    for seg in seg_list
                    if getattr(seg, "no_speech_prob", 0.0) <= 0.78
                    and getattr(seg, "avg_logprob", 0.0) >= -1.65
                ]
                text = " ".join(p for p in valid_parts if p).strip()

                # Retry short Hinglish/English utterances forced to English if auto-detect produced empty or foreign script
                if lang_arg is None and (not text or len(text) < 2 or bool(_NON_LATIN_OR_DEV_RE.search(text))):
                    segs_en, _ = self._whisper_model.transcribe(
                        wav,
                        language="en",
                        beam_size=1,
                        vad_filter=False,
                        condition_on_previous_text=False,
                        no_speech_threshold=0.75,
                        log_prob_threshold=-1.8,
                        initial_prompt=prompt_txt,
                    )
                    en_parts = [
                        seg.text.strip()
                        for seg in segs_en
                        if getattr(seg, "no_speech_prob", 0.0) <= 0.80
                        and getattr(seg, "avg_logprob", 0.0) >= -1.70
                    ]
                    en_text = " ".join(p for p in en_parts if p).strip()
                    if en_text:
                        text = en_text
            except Exception:
                continue
            if self._mic_paused or not text or len(text) < 2:
                continue
            if text.lower().strip(".!?। ") in _WHISPER_HALLUCINATIONS:
                continue

            if barge_in_only:
                if not is_stop_command(text):
                    continue
                cleaned_text = re.sub(r"[^\w\s\u0900-\u097F]", " ", text.lower()).strip()
                cleaned_tts = re.sub(r"[^\w\s\u0900-\u097F]", " ", self._current_tts_text.lower()).strip()
                if cleaned_tts and cleaned_text in cleaned_tts and len(cleaned_text.split()) >= 2:
                    continue
                self.interrupt()
                asyncio.run_coroutine_threadsafe(self.on_user_speech(text, False), self.loop)
                continue

            if is_stop_command(text):
                self.interrupt()
                asyncio.run_coroutine_threadsafe(self.on_user_speech(text, False), self.loop)
                continue

            is_wake = bool(WAKE_ONLY_RE.search(text))
            m = WAKE_PREFIX_RE.match(text)
            command_text = m.group(1).strip() if m else text

            if self._hud_mode == "standby" and not is_wake:
                continue

            asyncio.run_coroutine_threadsafe(
                self.on_user_speech(command_text or text, is_wake),
                self.loop,
            )

    async def speak_async(self, text: str) -> None:
        clean = re.sub(r"[*_`#]", "", text).strip()
        if not clean:
            return
        with self._tts_gen_lock:
            my_gen = self._speech_gen
        await asyncio.to_thread(self._speak_blocking, clean, my_gen)

    def _speak_blocking(self, text: str, gen: int) -> None:
        with self._tts_lock:
            with self._tts_gen_lock:
                if self._stop_event.is_set() or gen != self._speech_gen:
                    return
                self._interrupt_event.clear()
            self._current_tts_text = text
            self._is_speaking = True
            self._emit({"type": "tts_state", "speaking": True, "text": text, "lang": "en"})
            try:
                if self._kokoro_en_ready and self._kokoro_en is not None:
                    chunks = []
                    for _, _, audio in self._kokoro_en(
                        text,
                        voice=self.settings.tts_voice,
                        speed=self.settings.tts_speed,
                    ):
                        if self._should_abort_speech(gen):
                            return
                        chunks.append(audio)
                    if chunks and not self._should_abort_speech(gen):
                        waveform = np.concatenate(chunks)
                        self._play_with_meter(waveform, 24000, gen)
                        return
                if not self._should_abort_speech(gen):
                    self._speak_macos_say(text, gen)
            except Exception:
                if not self._should_abort_speech(gen):
                    self._speak_macos_say(text, gen)
            finally:
                self._is_speaking = False
                self._current_tts_text = ""
                self._speaking_until = time.monotonic() + (0.12 if self._interrupt_event.is_set() else 0.18)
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
