"""FastAPI + WebSocket hub for J.A.R.V.I.S. HUD, Voice Engine, and Holodesk."""

from __future__ import annotations

import os

# Prevent OpenMP/CTranslate2/PyTorch worker pools from busy-waiting at 100-300% CPU when idle
os.environ.setdefault("OMP_WAIT_POLICY", "PASSIVE")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("VECLIB_MAXIMUM_THREADS", "2")

import asyncio
import math
import re
import sys
import traceback
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

import uvicorn
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.agent import (
    JarvisAgent,
    _detect_device_toggles,
    _extract_app_launch_query,
    detect_solve_all_intent,
    detect_solve_write_intent,
    detect_submit_finish_intent,
)
from backend.app_context import AllAppsContextEngine
from backend.audio_engine import VOICE_PERSONAS, AudioEngine, is_pause_and_listen_command, is_stop_command, strip_barge_prefix
from backend.companion import CompanionEngine
from backend.config import MODELS_DIR, RENDERER_DIR, load_settings, save_settings
from backend.docker_sandbox import get_container_logs, get_docker_status, run_sandbox_self_test
from backend.earth_intel import EarthIntelEngine
from backend.evals import run_eval_suite
from backend.gesture_ml import get_sample_counts, load_gesture_model, record_sample, train_gesture_model
from backend.life_os import LifeOSEngine
from backend.mac_input import MacInputController
from backend.memory import HybridMemoryEngine
from backend.productivity import ProductivityEngine, parse_duration_seconds
from backend.security import (
    SlidingWindowRateLimiter,
    extract_session_token,
    get_or_create_session_token,
    get_security_headers,
    harden_data_permissions,
    validate_capture_path,
    validate_index_path,
    validate_local_origin_and_host,
    verify_session_token,
)
from backend.sigil_engine import SIGIL_META, classify_sigil, load_custom_templates, record_custom_sigil
from backend.telemetry import _active_app, collect_telemetry, refresh_weather_loop
from backend.vision_llm import VisionAssistant

_clients: set[WebSocket] = set()
_settings = load_settings()
_agent: JarvisAgent | None = None
_audio: AudioEngine | None = None
_rate_limiter = SlidingWindowRateLimiter()
_RATE_LIMITS: dict[str, tuple[int, float]] = {
    "/api/chat": (90, 60.0),
    "/api/docker/sandbox/test": (30, 60.0),
    "/api/memory/index": (20, 60.0),
}
_mac = MacInputController()
_memory = HybridMemoryEngine(ollama_host=_settings.ollama_host)
_vision = VisionAssistant(ollama_host=_settings.ollama_host, text_model=_settings.ollama_model)
_earth = EarthIntelEngine()
_productivity = ProductivityEngine()
_life = LifeOSEngine()
_app_context = AllAppsContextEngine()
_companion = CompanionEngine(_settings, _memory, _app_context, _earth)
_current_mode: str = "main"
_ax_notice_sent: bool = False
_active_chat_task: asyncio.Task[Any] | None = None
_active_speak_task: asyncio.Task[Any] | None = None


def _cancel_active_tasks() -> None:
    global _active_chat_task, _active_speak_task
    for task in (_active_chat_task, _active_speak_task):
        if task is not None and not task.done():
            task.cancel()
    _active_chat_task = None
    _active_speak_task = None


async def perform_stop(transcript_text: str | None = None) -> dict[str, Any]:
    """Immediately interrupt speech, cancel active AI work, and reset HUD state."""
    if _audio is not None:
        _audio.interrupt()
    _cancel_active_tasks()
    if transcript_text:
        await broadcast({"type": "transcript", "text": transcript_text})
    await broadcast({"type": "hud_command", "thinking": False})
    await broadcast({"type": "tts_state", "speaking": False})
    await broadcast({"type": "listening", "active": False})
    await broadcast({"type": "agent_reply", "text": "Stopped.", "tools": [], "stopped": True})
    return {"reply": "Stopped.", "action": "stop", "stopped": True}


_ALLOWED_PET_OUTFITS = ("winter", "antenna", "headset", "cap", "halo")
_ALLOWED_PET_SIZES = ("s", "m", "l")
_ALLOWED_PET_ACTIONS = ("pat", "wave", "dance", "nap", "wake", "jump", "toggle_nap")


def _pet_state_dict() -> dict[str, Any]:
    return {
        "enabled": bool(_settings.pet_enabled),
        "floating": bool(_settings.pet_floating),
        "name": _settings.pet_name,
        "outfit": _settings.pet_outfit,
        "size": _settings.pet_size,
        "roam": bool(_settings.pet_roam),
        "snow": bool(_settings.pet_snow),
    }


def _sanitize_pet_name(raw: str) -> str:
    cleaned = "".join(ch for ch in str(raw or "") if ch.isalnum() or ch in (" ", "-", "_")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return (cleaned[:20] or "SPARK").upper()


def _apply_pet_patch(data: dict[str, Any]) -> bool:
    changed = False
    if isinstance(data.get("enabled"), bool) and data["enabled"] != _settings.pet_enabled:
        _settings.pet_enabled = data["enabled"]
        changed = True
    if isinstance(data.get("floating"), bool) and data["floating"] != _settings.pet_floating:
        _settings.pet_floating = data["floating"]
        changed = True
    if isinstance(data.get("roam"), bool) and data["roam"] != _settings.pet_roam:
        _settings.pet_roam = data["roam"]
        changed = True
    if isinstance(data.get("snow"), bool) and data["snow"] != _settings.pet_snow:
        _settings.pet_snow = data["snow"]
        changed = True
    outfit = data.get("outfit")
    if isinstance(outfit, str) and outfit in _ALLOWED_PET_OUTFITS and outfit != _settings.pet_outfit:
        _settings.pet_outfit = outfit
        changed = True
    size = data.get("size")
    if isinstance(size, str) and size in _ALLOWED_PET_SIZES and size != _settings.pet_size:
        _settings.pet_size = size
        changed = True
    if isinstance(data.get("name"), str) and data["name"].strip():
        next_name = _sanitize_pet_name(data["name"])
        if next_name != _settings.pet_name:
            _settings.pet_name = next_name
            changed = True
    if changed:
        save_settings(_settings)
    return changed


async def broadcast(payload: dict[str, Any]) -> None:
    global _current_mode
    if payload.get("type") == "hud_command":
        if "mode" in payload:
            _current_mode = str(payload["mode"])
            if _audio is not None:
                _audio.set_hud_mode(_current_mode)
        if isinstance(payload.get("theme"), str) and payload["theme"] in ("cyan", "cyber", "aurora", "crimson", "northfall", "phantom"):
            _settings.hud_theme = str(payload["theme"])
            save_settings(_settings)
    elif payload.get("type") == "pet_command":
        _apply_pet_patch(payload)
        action = payload.get("action")
        payload = {
            "type": "pet_update",
            "pet": _pet_state_dict(),
            **({"action": action} if isinstance(action, str) and action in _ALLOWED_PET_ACTIONS else {}),
        }

    dead: list[WebSocket] = []
    for ws in list(_clients):
        try:
            await ws.send_json(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _clients.discard(ws)


async def handle_user_speech(text: str, is_wake: bool) -> None:
    global _active_chat_task, _active_speak_task
    assert _agent is not None and _audio is not None
    cleaned = text.strip()
    if is_stop_command(cleaned):
        await perform_stop(cleaned)
        return

    if is_pause_and_listen_command(cleaned):
        _audio.interrupt(clear_queue=False)
        _cancel_active_tasks()
        _audio.arm_listen_window(18.0)
        await broadcast({"type": "transcript", "text": cleaned})
        await broadcast({"type": "hud_command", "thinking": False})
        await broadcast({"type": "tts_state", "speaking": False})
        await broadcast({"type": "listening", "active": True})
        await broadcast({"type": "barge_in", "text": cleaned, "mode": "listen"})
        return

    cleaned = strip_barge_prefix(cleaned)

    mic_req, cam_req = _detect_device_toggles(
        re.sub(r"\s+", " ", re.sub(r"[^\w\s\u0900-\u097F]", " ", cleaned.lower())).strip()
    ) if cleaned else (None, None)
    if mic_req is False:
        _audio.interrupt()
        _cancel_active_tasks()
        await broadcast({"type": "transcript", "text": cleaned})
        res = await _agent.fast_path(cleaned)
        await broadcast({"type": "hud_command", "thinking": False})
        reply_txt = (res or {}).get("reply", "Microphone paused, sir.")
        await broadcast({"type": "agent_reply", "text": reply_txt, "tools": [], "stopped": True})
        if cam_req is not None:
            _active_speak_task = asyncio.create_task(_audio.speak_async(reply_txt))
        return

    if is_wake and (
        not cleaned
        or cleaned.lower()
        in {"wake up", "hey", "hello", "hi", "jarvis", "namaste", "suno", "arey", "नमस्ते", "सुनो", "अरे", "वेक अप"}
    ):
        _cancel_active_tasks()
        await broadcast({"type": "transcript", "text": text})
        await broadcast({"type": "hud_command", "mode": "main", "bring_to_front": True, "pulse": True})
        if _companion.should_greet_today():
            tod = _companion.time_of_day_label()
            greeting = f"Good {tod}, {_settings.owner_name}. Systems online and ready."
        else:
            greeting = f"Welcome home, {_settings.owner_name}."
        await broadcast({"type": "agent_reply", "text": greeting, "tools": []})
        _active_speak_task = asyncio.create_task(_audio.speak_async(greeting))
        try:
            await _active_speak_task
        except asyncio.CancelledError:
            pass
        return

    _audio.interrupt()
    _cancel_active_tasks()
    # Snapshot frontmost non-Jarvis app BEFORE doing any HUD broadcast!
    _active_app()
    norm_speech = re.sub(r"\s+", " ", re.sub(r"[^\w\s\u0900-\u097F]", " ", cleaned.lower())).strip()
    is_solve, _ = detect_solve_write_intent(norm_speech)
    is_app_launch = _extract_app_launch_query(norm_speech) is not None
    keep_focus = (
        is_solve
        or detect_solve_all_intent(norm_speech)
        or detect_submit_finish_intent(norm_speech)
        or is_app_launch
        or _current_mode in ("island", "overlay")
    )
    await broadcast({"type": "transcript", "text": cleaned})
    await broadcast({"type": "hud_command", "bring_to_front": not keep_focus, "thinking": True})

    sent_q: asyncio.Queue[str | None] = asyncio.Queue()
    full_ref = [""]

    async def _on_delta(partial_txt: str) -> None:
        full_ref[0] = partial_txt
        await broadcast({"type": "reply_delta", "text": partial_txt})

    speak_task = asyncio.create_task(_audio.speak_stream(sent_q, full_ref))
    _active_speak_task = speak_task
    task = asyncio.create_task(_agent.ask_stream(cleaned, _on_delta, sent_q))
    _active_chat_task = task
    try:
        result = await task
    except asyncio.CancelledError:
        try:
            sent_q.put_nowait(None)
        except Exception:
            pass
        await broadcast({"type": "hud_command", "thinking": False})
        return
    await broadcast({"type": "hud_command", "thinking": False})
    await broadcast(
        {
            "type": "agent_reply",
            "text": result["reply"],
            "tools": result.get("tools", []),
            "model": result.get("model", _settings.ollama_model),
            "stopped": bool(result.get("stopped")),
        }
    )
    try:
        await speak_task
    except asyncio.CancelledError:
        pass


async def _telemetry_loop() -> None:
    tick = 0
    apps_sum: dict[str, Any] = {}
    while True:
        try:
            if _clients:
                data = await asyncio.to_thread(collect_telemetry)
                jobs = [j.to_dict() for j in _agent.jobs] if _agent else []
                if _agent is not None and (tick % 3 == 0 or not apps_sum):
                    try:
                        snap = await _agent.app_context.get_snapshot_async(scope="windows", explicit=False)
                        apps_sum = snap.get("summary", {})
                    except Exception:
                        pass
                await broadcast({"type": "telemetry", "data": data, "jobs": jobs, "apps": apps_sum})
                tick += 1
        except Exception:
            pass
        await asyncio.sleep(3.0)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _agent, _audio
    harden_data_permissions()
    get_or_create_session_token()
    loop = asyncio.get_running_loop()
    _agent = JarvisAgent(
        _settings,
        broadcast,
        memory=_memory,
        vision=_vision,
        app_context=_app_context,
        earth=_earth,
        productivity=_productivity,
        companion=_companion,
        life_os=_life,
    )
    _audio = AudioEngine(_settings, loop, broadcast, handle_user_speech)
    _agent.mic_controller = _audio
    _audio.start()

    # Ensure owner identity ("Priyanshu") is always seeded in episodic memory
    async def _seed_owner_memory() -> None:
        try:
            res = await _memory.search(f"User's name is {_settings.owner_name}", top_k=2, scope="episodes")
            hits = res.get("results", [])
            if not any(_settings.owner_name.lower() in str(h.get("text", "")).lower() for h in hits):
                await _memory.remember(f"The owner and primary user's name is {_settings.owner_name}.", kind="fact", tags="owner identity")
        except Exception:
            pass

    asyncio.create_task(_seed_owner_memory())
    # Warm up local embedder / gesture neural weights + pin fast Ollama model without delaying boot
    async def _warm_ollama_model() -> None:
        if _settings.performance_mode == "eco":
            return
        try:
            import httpx

            model_tag = await _agent.resolve_model() if _agent else _settings.ollama_model
            async with httpx.AsyncClient(timeout=20.0) as client:
                await client.post(
                    f"{_settings.ollama_host}/api/chat",
                    json={"model": model_tag, "messages": [], "keep_alive": _settings.ollama_keep_alive(), "options": {"num_ctx": 2048}},
                )
        except Exception:
            pass

    asyncio.create_task(_warm_ollama_model())
    asyncio.create_task(_memory.detect_ollama_embedder())
    asyncio.create_task(asyncio.to_thread(load_gesture_model))
    # Pre-warm Earth planetary telemetry feeds cleanly in background
    asyncio.create_task(_earth.get_quakes())
    asyncio.create_task(_earth.get_satellites())
    asyncio.create_task(_earth.get_weather_and_region(_earth.viewport.lat, _earth.viewport.lon))

    async def _on_timer_fire(timer_info: dict[str, Any]) -> None:
        lbl = str(timer_info.get("label") or "your timer")
        dur_sec = int(timer_info.get("duration_sec") or 0)
        if timer_info.get("kind") == "pomodoro" or "focus" in lbl.lower() or "coding" in lbl.lower() or "study" in lbl.lower():
            mins = max(1, int(round(dur_sec / 60.0)))
            _life.record_focus_session(lbl, mins)
            await broadcast({"type": "life_update", **_life.overview()})
        msg = f"Time is up for {lbl}, sir."
        await broadcast({"type": "timer_alert", "timer": timer_info, "timers": _productivity.list_timers(), "text": msg})
        if _audio is not None:
            asyncio.create_task(_audio.speak_async(msg))

    async def _on_timer_tick(timers: list[dict[str, Any]]) -> None:
        await broadcast({"type": "timers_update", "timers": timers})

    async def _on_companion_pulse(pulse: dict[str, Any]) -> None:
        await broadcast({"type": "companion_pulse", **pulse})
        msg_txt = str(pulse.get("message") or "").strip()
        if pulse.get("speak") and msg_txt and _audio is not None and not _audio._is_speaking:
            asyncio.create_task(_audio.speak_async(msg_txt))

    t1 = asyncio.create_task(_telemetry_loop())
    t2 = asyncio.create_task(refresh_weather_loop())
    t3 = asyncio.create_task(_productivity.ticker_loop(_on_timer_fire, _on_timer_tick))
    t4 = asyncio.create_task(
        _companion.loop(lambda: bool(_audio and _audio._is_speaking), lambda: _current_mode, _on_companion_pulse)
    )
    try:
        yield
    finally:
        t1.cancel()
        t2.cancel()
        t3.cancel()
        t4.cancel()
        if _audio is not None:
            _audio.stop()


app = FastAPI(title="J.A.R.V.I.S. Core", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def _apply_security_headers(response: Any) -> Any:
    for k, v in get_security_headers(RENDERER_DIR, port=_settings.server_port).items():
        response.headers[k] = v
    return response


@app.middleware("http")
async def security_gate_middleware(request: Request, call_next: Any):
    ok_origin, reason = validate_local_origin_and_host(request.headers, port=_settings.server_port)
    if not ok_origin:
        return _apply_security_headers(JSONResponse({"detail": reason}, status_code=403))

    if request.method in ("POST", "PUT", "DELETE", "PATCH"):
        ct = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        cl = int(request.headers.get("content-length") or "0") if (request.headers.get("content-length") or "").isdigit() else 0
        if (cl > 0 or "transfer-encoding" in request.headers) and ct != "application/json":
            return _apply_security_headers(
                JSONResponse({"detail": "Only application/json request bodies are accepted"}, status_code=415)
            )

    path = request.url.path
    if path.startswith("/api/") and path != "/api/health":
        tok = extract_session_token(request.headers, request.cookies)
        if not verify_session_token(tok):
            return _apply_security_headers(JSONResponse({"detail": "Unauthorized"}, status_code=401))
        lim = _RATE_LIMITS.get(path)
        if lim is not None and request.method == "POST":
            client_key = f"{request.client.host if request.client else 'local'}:{path}"
            allowed, retry_after = _rate_limiter.allow(client_key, lim[0], lim[1])
            if not allowed:
                resp_429 = JSONResponse({"detail": "Rate limit exceeded; slow down briefly."}, status_code=429)
                resp_429.headers["Retry-After"] = str(retry_after)
                return _apply_security_headers(resp_429)

    resp = await call_next(request)
    return _apply_security_headers(resp)


if (RENDERER_DIR / "vendor").exists():
    app.mount("/vendor", StaticFiles(directory=str(RENDERER_DIR / "vendor")), name="vendor")
if MODELS_DIR.exists():
    app.mount("/models", StaticFiles(directory=str(MODELS_DIR)), name="models")


class ChatRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=8000)
    speak: bool = True


_ALLOWED_MODES = Literal["main", "holodesk", "earth", "overlay", "island", "standby"]
_ALLOWED_MODELS = Literal[
    "reactor", "helmet", "suit", "engine", "drone", "globe", "dna", "topology",
    "transformer", "armor", "harp", "neuro", "arcane", "particles",
]
_ALLOWED_THEMES = Literal["cyan", "cyber", "aurora", "crimson", "northfall", "phantom"]
_ALLOWED_CAMERAS = Literal["iso", "top", "front", "side"]


class ModeRequest(BaseModel):
    mode: _ALLOWED_MODES | None = None
    model_id: _ALLOWED_MODELS | None = None
    wireframe: bool | None = None
    explode: bool | None = None
    camera_preset: _ALLOWED_CAMERAS | None = None
    scan: bool | None = None
    auto_rotate: bool | None = None
    theme: _ALLOWED_THEMES | None = None
    axes: bool | None = None
    spatial: bool | None = None
    sigil_draw: bool | None = None
    palm_shields: bool | None = None
    webcam_bg: bool | None = None
    reset: bool | None = None
    earth_layer: Literal["blueprint", "satellite"] | None = None
    earth_focus: dict[str, Any] | None = None
    earth_quakes: bool | None = None
    earth_flights: bool | None = None
    earth_sats: bool | None = None
    earth_zoom: float | None = None


class PetRequest(BaseModel):
    enabled: bool | None = None
    floating: bool | None = None
    roam: bool | None = None
    snow: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=24)
    outfit: Literal["winter", "antenna", "headset", "cap", "halo"] | None = None
    size: Literal["s", "m", "l"] | None = None
    action: Literal["pat", "wave", "dance", "nap", "wake", "jump", "toggle_nap"] | None = None


class EarthStateRequest(BaseModel):
    lat: float | None = Field(default=None, ge=-85.0, le=85.0)
    lon: float | None = Field(default=None, ge=-180.0, le=180.0)
    altitude_km: float | None = Field(default=None, ge=1.0, le=22000.0)
    radius_km: float | None = Field(default=None, ge=50.0, le=12000.0)
    layer_mode: Literal["blueprint", "satellite"] | None = None
    region: str | None = Field(default=None, max_length=80)
    show_quakes: bool | None = None
    show_flights: bool | None = None
    show_sats: bool | None = None


class TimerRequest(BaseModel):
    action: Literal["start", "cancel"] = "start"
    seconds: int | None = Field(default=None, ge=5, le=86400)
    duration_text: str | None = Field(default=None, max_length=80)
    label: str = Field(default="Focus Timer", min_length=1, max_length=60)
    kind: Literal["timer", "pomodoro", "alarm"] = "timer"
    target: str = Field(default="all", max_length=60)


class PimCreateRequest(BaseModel):
    kind: Literal["reminder", "event", "note"]
    title: str = Field(..., min_length=1, max_length=180)
    body: str = Field(default="", max_length=4000)
    minutes_from_now: int | None = Field(default=None, ge=1, le=525600)
    duration_minutes: int = Field(default=60, ge=10, le=480)
    location: str = Field(default="", max_length=140)


class RoutineRequest(BaseModel):
    routine: Literal["coding", "study", "earth_watch", "break", "briefing", "focus", "wind_down"]


class SpeechStyleRequest(BaseModel):
    style: Literal["natural", "concise", "detailed"]


class LifeTaskRequest(BaseModel):
    action: Literal["add", "complete", "delete"] = "add"
    title: str = Field(default="", max_length=180)
    priority: Literal["high", "normal", "low"] = "normal"
    tag: str = Field(default="general", max_length=32)
    due_hint: str = Field(default="", max_length=60)
    task_id: int | None = Field(default=None, ge=1)


class LifeHabitRequest(BaseModel):
    action: Literal["add", "checkin", "delete"] = "add"
    name: str = Field(default="", max_length=60)
    target_note: str = Field(default="", max_length=100)
    habit_id: int | None = Field(default=None, ge=1)


class LifeJournalRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)
    kind: Literal["note", "win", "idea", "mood", "reflection"] = "note"


class SigilRecordRequest(BaseModel):
    label: str = Field(..., min_length=1, max_length=40, pattern=r"^[a-zA-Z0-9_\- ]+$")
    points: list[dict[str, float]] = Field(..., min_length=2, max_length=2000)


class SigilClassifyRequest(BaseModel):
    points: list[dict[str, float]] = Field(..., min_length=2, max_length=2000)


class JobRequest(BaseModel):
    action: Literal["start", "status", "cancel"] = "start"
    name: str = Field("Mark VII Servo Mount.stl", min_length=1, max_length=120)
    eta_minutes: int = Field(260, ge=1, le=2880)


class MicRequest(BaseModel):
    enabled: bool


class CameraRequest(BaseModel):
    enabled: bool


class LanguageRequest(BaseModel):
    mode: Literal["auto", "en", "hi"]


class VoicePersonaRequest(BaseModel):
    voice_id: Literal["bm_george", "bm_lewis", "bf_emma", "Daniel"]


class CompanionToggleRequest(BaseModel):
    enabled: bool


class GestureRequest(BaseModel):
    gesture: str = Field(..., min_length=1, max_length=40, pattern=r"^[a-zA-Z0-9_]+$")
    speak: bool = False


class MemoryRememberRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    kind: Literal["fact", "preference", "project"] = "fact"
    tags: str = Field("", max_length=240)


class MemorySearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=1000)
    top_k: int = Field(5, ge=1, le=25)
    scope: Literal["all", "episodes", "docs"] = "all"


class MemoryIndexRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=512)


class GestureRecordRequest(BaseModel):
    label: str = Field(..., min_length=1, max_length=40, pattern=r"^[a-zA-Z0-9_ ]+$")
    landmarks: list[dict[str, float]] = Field(..., min_length=21, max_length=21)


class GestureTrainRequest(BaseModel):
    epochs: int = Field(45, ge=1, le=150)
    bootstrap_per_class: int = Field(40, ge=5, le=100)


class VisionFrameRequest(BaseModel):
    image: str = Field(..., min_length=16, max_length=6_000_000)
    question: str | None = Field(None, max_length=1000)


@app.get("/api/health")
async def health(request: Request) -> JSONResponse:
    tok = extract_session_token(request.headers, request.cookies)
    if not verify_session_token(tok):
        return JSONResponse({"status": "ok"})
    return JSONResponse(
        {
            "status": "ok",
            "platform": sys.platform,
            "performance_mode": _settings.performance_mode,
            "model_routing": _settings.model_routing,
            "installed_models": await _agent.list_installed_models() if _agent else [],
            "mode": _current_mode,
            "model": await _agent.resolve_model() if _agent else _settings.ollama_model,
            "mic_enabled": _audio.is_mic_enabled() if _audio else False,
            "camera_enabled": _settings.camera_enabled,
            "accessibility_trusted": _mac.is_trusted(),
            "screen_capture_trusted": _mac.is_screen_capture_trusted(),
            "language_mode": _settings.stt_language,
            "stt_language": _settings.stt_language,
            "tts_voice": _settings.tts_voice,
            "speech_style": _settings.speech_style,
            "proactive_alerts": _settings.proactive_alerts,
            "quiet_mode": _companion.is_quiet_active(),
            "audio": _audio.health_info() if _audio else {},
            "hud_theme": _settings.hud_theme,
            "pet": _pet_state_dict(),
            "owner_name": _settings.owner_name,
            "timers": _productivity.list_timers(),
            "life_summary": _life.overview()["stats"],
            "docker": await asyncio.to_thread(get_docker_status, True),
            "earth_viewport": _earth.viewport.to_dict(),
            "voice_id": _audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold) if _audio else {},
            "apps_summary": (_agent.app_context._last_snapshot or {}).get("summary", {}) if _agent else {},
        }
    )


@app.get("/api/apps/context")
async def apps_context_endpoint(
    scope: str = "all",
    app_name: str | None = None,
    explicit: bool = False,
    refresh: bool = False,
) -> JSONResponse:
    ctx_eng = _agent.app_context if _agent is not None else AllAppsContextEngine()
    snap = await ctx_eng.get_snapshot_async(scope=scope, app_name=app_name, explicit=explicit, force=refresh)
    return JSONResponse({**snap, "formatted": ctx_eng.format_for_llm(snap, max_chars=1600)})


@app.post("/api/apps/connect")
async def apps_connect_endpoint() -> JSONResponse:
    ctx_eng = _agent.app_context if _agent is not None else AllAppsContextEngine()
    snap = await ctx_eng.get_snapshot_async(scope="all", explicit=True, force=True)
    await broadcast(
        {
            "type": "apps_context",
            "summary": snap.get("summary", {}),
            "permissions_needed": snap.get("permissions_needed", []),
        }
    )
    return JSONResponse({**snap, "formatted": ctx_eng.format_for_llm(snap, max_chars=1600)})


@app.get("/api/apps/inspect_ui")
async def apps_inspect_ui_endpoint(
    app_name: str | None = None,
    capture_path: str | None = None,
    activate: bool = False,
) -> JSONResponse:
    if app_name and (len(app_name) > 120 or re.search(r"[\r\n\x00]", app_name)):
        return JSONResponse({"ok": False, "error": "Invalid app_name"}, status_code=400)
    safe_cap_path: Path | None = None
    if capture_path is not None:
        ok_cap, safe_cap_path, cap_err = validate_capture_path(capture_path)
        if not ok_cap or safe_cap_path is None:
            return JSONResponse({"ok": False, "error": cap_err}, status_code=400)
    ctx_eng = _agent.app_context if _agent is not None else AllAppsContextEngine()
    if activate and app_name:
        await asyncio.to_thread(_mac.activate_app, app_name)
        await asyncio.sleep(0.25)
    ui = await asyncio.to_thread(ctx_eng.inspect_app_ui, app_name)
    if safe_cap_path is not None:
        wid = int(ui.get("window_id") or 0)
        ok, ocr = await asyncio.to_thread(_vision.capture_window_file, safe_cap_path, wid)
        harden_data_permissions()
        ui["capture_ok"] = ok
        ui["capture_path"] = str(safe_cap_path)
        ui["ocr"] = ocr[:4000]
    return JSONResponse(ui)


@app.post("/api/chat")
async def chat_endpoint(req: ChatRequest) -> JSONResponse:
    global _active_chat_task, _active_speak_task
    assert _agent is not None and _audio is not None
    if is_stop_command(req.text):
        return JSONResponse(await perform_stop(req.text))

    _audio.interrupt()
    _cancel_active_tasks()
    # Only spawn osascript _active_app() when the request actually interacts with an external screen/app (~130ms saved!)
    low_req = req.text.lower()
    if any(k in low_req for k in ("solve", "screen", "question", "click", "type", "scroll", "write", "paste", "code", "submit", "finish", "app", "chrome", "safari", "youtube", "playlist", "ugsot")):
        _active_app()
    await broadcast({"type": "transcript", "text": req.text})
    await broadcast({"type": "hud_command", "thinking": True})
    if req.speak:
        sent_q: asyncio.Queue[str | None] = asyncio.Queue()
        full_ref = [""]

        async def _on_delta(partial_txt: str) -> None:
            full_ref[0] = partial_txt
            await broadcast({"type": "reply_delta", "text": partial_txt})

        _active_speak_task = asyncio.create_task(_audio.speak_stream(sent_q, full_ref))
        task = asyncio.create_task(_agent.ask_stream(req.text, _on_delta, sent_q))
    else:
        task = asyncio.create_task(_agent.ask(req.text))
    _active_chat_task = task
    try:
        result = await task
    except asyncio.CancelledError:
        await broadcast({"type": "hud_command", "thinking": False})
        return JSONResponse({"reply": "Stopped.", "action": "stop", "stopped": True})
    except Exception:
        tb = traceback.format_exc()
        print(f"[chat_endpoint error]\n{tb}", flush=True)
        await broadcast({"type": "hud_command", "thinking": False})
        return JSONResponse({"reply": "Encountered an internal processing error, sir.", "action": "error"}, status_code=500)
    await broadcast({"type": "hud_command", "thinking": False})
    await broadcast(
        {
            "type": "agent_reply",
            "text": result["reply"],
            "tools": result.get("tools", []),
            "model": result.get("model", _settings.ollama_model),
            "stopped": bool(result.get("stopped")),
        }
    )
    return JSONResponse(result)


@app.post("/api/stop")
async def stop_endpoint() -> JSONResponse:
    return JSONResponse(await perform_stop())


@app.post("/api/hud")
async def hud_endpoint(req: ModeRequest) -> JSONResponse:
    payload: dict[str, Any] = {"type": "hud_command"}
    for field_name in (
        "mode",
        "model_id",
        "wireframe",
        "explode",
        "camera_preset",
        "scan",
        "auto_rotate",
        "theme",
        "axes",
        "spatial",
        "sigil_draw",
        "palm_shields",
        "webcam_bg",
        "reset",
        "earth_layer",
        "earth_focus",
        "earth_quakes",
        "earth_flights",
        "earth_sats",
        "earth_zoom",
    ):
        val = getattr(req, field_name)
        if val is not None:
            payload[field_name] = val
    await broadcast(payload)
    return JSONResponse({"ok": True, **payload})


@app.get("/api/pet")
async def get_pet_endpoint() -> JSONResponse:
    return JSONResponse({"ok": True, "pet": _pet_state_dict()})


@app.post("/api/pet")
async def update_pet_endpoint(req: PetRequest) -> JSONResponse:
    patch = req.model_dump(exclude_none=True)
    action = patch.pop("action", None)
    _apply_pet_patch(patch)
    msg: dict[str, Any] = {"type": "pet_update", "pet": _pet_state_dict()}
    if action:
        msg["action"] = action
    await broadcast(msg)
    return JSONResponse({"ok": True, "pet": _pet_state_dict(), **({"action": action} if action else {})})


@app.post("/api/jobs")
async def jobs_endpoint(req: JobRequest) -> JSONResponse:
    assert _agent is not None
    res = await _agent._execute_tool(
        "manage_workshop_job",
        {"action": req.action, "job_name": req.name, "eta_minutes": req.eta_minutes},
    )
    return JSONResponse(res)


@app.post("/api/mic")
async def mic_endpoint(req: MicRequest) -> JSONResponse:
    assert _audio is not None
    _audio.set_mic_enabled(req.enabled)
    save_settings(_settings)
    await broadcast({"type": "status", "mic_enabled": req.enabled})
    return JSONResponse({"mic_enabled": req.enabled})


@app.post("/api/camera")
async def camera_endpoint(req: CameraRequest) -> JSONResponse:
    _settings.camera_enabled = req.enabled
    save_settings(_settings)
    await broadcast({"type": "status", "camera_enabled": req.enabled})
    return JSONResponse({"camera_enabled": req.enabled})


@app.get("/api/accessibility")
async def accessibility_status() -> JSONResponse:
    _, _, w, h = _mac.display_bounds()
    return JSONResponse({"trusted": _mac.is_trusted(), "display": {"width": w, "height": h}})


@app.post("/api/accessibility/prompt")
async def accessibility_prompt() -> JSONResponse:
    trusted = _mac.prompt_accessibility()
    await broadcast({"type": "status", "accessibility_trusted": trusted})
    return JSONResponse({"trusted": trusted})


@app.get("/api/memory/stats")
async def memory_stats() -> JSONResponse:
    return JSONResponse(_memory.stats())


@app.get("/api/memory/episodes")
async def memory_episodes() -> JSONResponse:
    return JSONResponse({"episodes": _memory.list_episodes(limit=40)})


@app.delete("/api/memory/episodes/{episode_id}")
async def memory_delete(episode_id: int) -> JSONResponse:
    return JSONResponse({"deleted": _memory.delete_episode(episode_id)})


@app.post("/api/memory/remember")
async def memory_remember(req: MemoryRememberRequest) -> JSONResponse:
    return JSONResponse(await _memory.remember(req.text, kind=req.kind, tags=req.tags))


@app.post("/api/memory/search")
async def memory_search(req: MemorySearchRequest) -> JSONResponse:
    return JSONResponse(await _memory.search(req.query, top_k=req.top_k, scope=req.scope))


@app.post("/api/memory/index")
async def memory_index(req: MemoryIndexRequest) -> JSONResponse:
    ok_p, _, reason = validate_index_path(req.path)
    if not ok_p:
        status = 404 if reason.startswith("Path not found:") else 403
        return JSONResponse({"ok": False, "error": reason}, status_code=status)
    return JSONResponse(await _memory.index_path(req.path))


@app.get("/api/ml/gesture/model")
async def ml_gesture_model() -> JSONResponse:
    model = await asyncio.to_thread(load_gesture_model)
    return JSONResponse({"model": model, "recorded_counts": get_sample_counts()})


@app.post("/api/ml/gesture/record")
async def ml_gesture_record(req: GestureRecordRequest) -> JSONResponse:
    return JSONResponse(record_sample(req.label, req.landmarks))


@app.post("/api/ml/gesture/train")
async def ml_gesture_train(req: GestureTrainRequest) -> JSONResponse:
    model = await asyncio.to_thread(train_gesture_model, req.epochs, req.bootstrap_per_class)
    await broadcast({"type": "gesture_model_updated", "metrics": model.get("metrics", {}), "classes": model.get("classes", [])})
    return JSONResponse({"ok": True, "metrics": model.get("metrics", {}), "classes": model.get("classes", []), "recorded_counts": get_sample_counts()})


@app.get("/api/ml/sigil/templates")
async def ml_sigil_templates() -> JSONResponse:
    custom = await asyncio.to_thread(load_custom_templates)
    return JSONResponse({"meta": SIGIL_META, "custom": custom})


@app.post("/api/ml/sigil/record")
async def ml_sigil_record(req: SigilRecordRequest) -> JSONResponse:
    res = await asyncio.to_thread(record_custom_sigil, req.label, req.points)
    if res.get("ok"):
        custom = await asyncio.to_thread(load_custom_templates)
        await broadcast({"type": "sigil_templates_updated", "custom": custom})
    return JSONResponse(res)


@app.post("/api/ml/sigil/classify")
async def ml_sigil_classify(req: SigilClassifyRequest) -> JSONResponse:
    return JSONResponse(await asyncio.to_thread(classify_sigil, req.points))


@app.get("/api/ml/voice/status")
async def ml_voice_status() -> JSONResponse:
    assert _audio is not None
    return JSONResponse(_audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold))


@app.post("/api/ml/voice/enroll")
async def ml_voice_enroll() -> JSONResponse:
    assert _audio is not None
    audio = await asyncio.to_thread(_audio.capture_voice_sample, 3.2)
    if audio is None or len(audio) < 3200:
        return JSONResponse({"ok": False, "error": "Microphone capture returned too little audio."})
    res = await asyncio.to_thread(_audio._voice_id.enroll_audio, audio)
    st = _audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold)
    await broadcast({"type": "voice_id_status", **st})
    return JSONResponse({**res, "status": st})


@app.post("/api/ml/voice/verify")
async def ml_voice_verify() -> JSONResponse:
    assert _audio is not None
    audio = await asyncio.to_thread(_audio.capture_voice_sample, 2.6)
    if audio is None or len(audio) < 3200:
        return JSONResponse({"ok": False, "error": "Microphone capture returned too little audio."})
    res = await asyncio.to_thread(_audio._voice_id.verify, audio, 16000, _settings.voice_threshold)
    await broadcast({"type": "voice_auth", "verified": res.get("verified"), "score": res.get("score"), "owner": _settings.owner_name})
    return JSONResponse({"ok": True, **res})


@app.post("/api/ml/voice/toggle")
async def ml_voice_toggle(req: MicRequest) -> JSONResponse:
    assert _audio is not None
    _settings.voice_lock_enabled = bool(req.enabled)
    save_settings(_settings)
    st = _audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold)
    await broadcast({"type": "voice_id_status", **st})
    return JSONResponse({"ok": True, **st})


@app.post("/api/ml/voice/reset")
async def ml_voice_reset() -> JSONResponse:
    assert _audio is not None
    _audio._voice_id.clear()
    st = _audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold)
    await broadcast({"type": "voice_id_status", **st})
    return JSONResponse({"ok": True, **st})


@app.get("/api/vision/status")
async def vision_status() -> JSONResponse:
    model = await _vision.find_vision_model()
    return JSONResponse({"vlm_model": model, "has_webcam_frame": _vision.latest_webcam_b64 is not None})


@app.post("/api/vision/frame")
async def vision_frame(req: VisionFrameRequest) -> JSONResponse:
    _vision.set_webcam_frame(req.image)
    if req.question:
        return JSONResponse(await _vision.inspect_webcam(req.question))
    return JSONResponse({"ok": True})


@app.post("/api/evals")
async def evals_endpoint() -> JSONResponse:
    assert _agent is not None
    return JSONResponse(await run_eval_suite(_agent))


@app.post("/api/language")
async def language_endpoint(req: LanguageRequest) -> JSONResponse:
    assert _audio is not None
    mode = req.mode if req.mode in ("auto", "en", "hi") else "auto"
    _audio.set_language_mode(mode)
    save_settings(_settings)
    await broadcast({"type": "status", "language_mode": mode, "stt_language": mode})
    return JSONResponse({"language_mode": mode, "stt_language": mode})


@app.post("/api/voice/persona")
async def voice_persona_endpoint(req: VoicePersonaRequest) -> JSONResponse:
    assert _audio is not None
    label = _audio.set_tts_voice(req.voice_id)
    save_settings(_settings)
    await broadcast({"type": "status", "tts": _settings.tts_voice, "tts_voice": _settings.tts_voice})
    return JSONResponse({"ok": True, "tts_voice": _settings.tts_voice, "label": label, "personas": list(VOICE_PERSONAS.keys())})


@app.post("/api/companion/toggle")
async def companion_toggle_endpoint(req: CompanionToggleRequest) -> JSONResponse:
    _settings.proactive_alerts = bool(req.enabled)
    save_settings(_settings)
    await broadcast({"type": "status", "proactive_alerts": _settings.proactive_alerts})
    return JSONResponse({"ok": True, "proactive_alerts": _settings.proactive_alerts})


@app.post("/api/speech/style")
async def speech_style_endpoint(req: SpeechStyleRequest) -> JSONResponse:
    assert _audio is not None
    style = _audio.set_speech_style(req.style)
    save_settings(_settings)
    await broadcast({"type": "status", "speech_style": style})
    return JSONResponse({"ok": True, "speech_style": style})


class ModelRoutingRequest(BaseModel):
    mode: Literal["auto", "fast", "smart"]


@app.post("/api/model/select")
async def model_select_endpoint(req: ModelRoutingRequest) -> JSONResponse:
    _settings.model_routing = req.mode
    save_settings(_settings)
    installed = await _agent.list_installed_models() if _agent else []
    await broadcast({"type": "status", "model_routing": req.mode})
    return JSONResponse({"ok": True, "model_routing": req.mode, "installed_models": installed})


@app.post("/api/gesture")
async def gesture_endpoint(req: GestureRequest) -> JSONResponse:
    assert _agent is not None
    g = req.gesture.strip().lower()
    result: dict[str, Any] = {"ok": False, "gesture": g}

    action_map = {
        "volume_up": ("mac_system_control", {"action": "volume_up"}, "Volume up"),
        "volume_down": ("mac_system_control", {"action": "volume_down"}, "Volume down"),
        "play_pause": ("mac_system_control", {"action": "play_pause"}, "Media play/pause"),
        "screenshot": ("mac_system_control", {"action": "screenshot"}, "Screenshot saved to Desktop"),
        "next_track": ("mac_system_control", {"action": "next_track"}, "Next track"),
        "start_job": ("manage_workshop_job", {"action": "start", "job_name": "Mark VII Servo Mount.stl", "eta_minutes": 260}, "Workshop job started"),
    }
    if g in action_map:
        tool_name, args, label = action_map[g]
        res = await _agent._execute_tool(tool_name, args)
        result = {"ok": bool(res.get("ok", True)), "gesture": g, "label": label, "detail": res}
        await broadcast({"type": "gesture_feedback", "gesture": g, "label": label})
    elif g in ("mission_control", "space_left", "space_right", "app_next", "browser_back", "browser_forward", "meeting_toggle_cam"):
        res = _mac.os_action(g)
        label = g.replace("_", " ").title()
        result = {"ok": bool(res.get("ok", True)), "gesture": g, "label": label, "detail": res}
        await broadcast({"type": "gesture_feedback", "gesture": g, "label": label})
    return JSONResponse(result)


@app.post("/api/clap-test")
async def clap_test_endpoint() -> JSONResponse:
    if _audio is not None:
        await _audio._handle_clap()
    return JSONResponse({"ok": True})


@app.get("/api/earth/state")
async def earth_state_get() -> JSONResponse:
    return JSONResponse({"ok": True, "viewport": _earth.viewport.to_dict()})


@app.post("/api/earth/state")
async def earth_state_post(req: EarthStateRequest) -> JSONResponse:
    vp = _earth.update_viewport(req.model_dump(exclude_none=True))
    return JSONResponse({"ok": True, "viewport": vp})


@app.get("/api/earth/quakes")
async def earth_quakes_get(lat: float | None = None, lon: float | None = None, radius_km: float | None = None) -> JSONResponse:
    q_lat = _earth.viewport.lat if lat is None else max(-85.0, min(85.0, lat))
    q_lon = _earth.viewport.lon if lon is None else max(-180.0, min(180.0, lon))
    q_rad = _earth.viewport.radius_km if radius_km is None else max(50.0, min(12000.0, radius_km))
    return JSONResponse(await _earth.get_quakes(lat=q_lat, lon=q_lon, radius_km=q_rad))


@app.get("/api/earth/satellites")
async def earth_satellites_get() -> JSONResponse:
    return JSONResponse(await _earth.get_satellites())


@app.get("/api/earth/flights")
async def earth_flights_get(lat: float | None = None, lon: float | None = None, span_deg: float = 12.0) -> JSONResponse:
    f_lat = _earth.viewport.lat if lat is None else max(-85.0, min(85.0, lat))
    f_lon = _earth.viewport.lon if lon is None else max(-180.0, min(180.0, lon))
    return JSONResponse(await _earth.get_flights(lat=f_lat, lon=f_lon, span_deg=span_deg))


@app.get("/api/earth/weather")
async def earth_weather_get(lat: float | None = None, lon: float | None = None) -> JSONResponse:
    w_lat = _earth.viewport.lat if lat is None else max(-85.0, min(85.0, lat))
    w_lon = _earth.viewport.lon if lon is None else max(-180.0, min(180.0, lon))
    return JSONResponse({"ok": True, "weather": await _earth.get_weather_and_region(w_lat, w_lon)})


@app.get("/api/earth/search")
async def earth_search_get(q: str) -> JSONResponse:
    if len(q) > 120:
        return JSONResponse({"ok": False, "error": "Query too long"}, status_code=400)
    hit = await _earth.resolve_place(q)
    return JSONResponse({"ok": hit is not None, "place": hit})


@app.get("/api/earth/tile/{style}/{z}/{x}/{y}")
async def earth_tile_proxy(style: str, z: int, x: int, y: int):
    res = await _earth.get_tile(style, z, x, y)
    if res is None:
        return JSONResponse({"detail": "Tile unavailable"}, status_code=404)
    raw, ctype = res
    return Response(content=raw, media_type=ctype, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/productivity/overview")
async def productivity_overview() -> JSONResponse:
    _productivity.sample_clipboard()
    return JSONResponse(
        {
            "ok": True,
            "timers": _productivity.list_timers(),
            "clipboard": [
                {"ts": item["ts"], "preview": item["preview"], "chars": item["chars"]}
                for item in list(_productivity.clipboard_history)[:8]
            ],
        }
    )


@app.post("/api/productivity/timer")
async def productivity_timer(req: TimerRequest) -> JSONResponse:
    if req.action == "cancel":
        out = _productivity.cancel_timer(req.target)
        await broadcast({"type": "timers_update", "timers": out["timers"]})
        return JSONResponse(out)
    sec = req.seconds
    if sec is None and req.duration_text:
        sec = parse_duration_seconds(req.duration_text)
    if sec is None:
        sec = 1500 if req.kind == "pomodoro" else 300
    tm = _productivity.start_timer(sec, label=req.label, kind=req.kind)
    timers = _productivity.list_timers()
    await broadcast({"type": "timers_update", "timers": timers})
    return JSONResponse({"ok": True, "timer": tm, "timers": timers})


@app.post("/api/productivity/pim")
async def productivity_pim_create(req: PimCreateRequest) -> JSONResponse:
    if req.kind == "reminder":
        res = await asyncio.to_thread(_productivity.create_reminder, req.title, req.minutes_from_now, req.body)
    elif req.kind == "event":
        res = await asyncio.to_thread(
            _productivity.create_calendar_event,
            req.title,
            req.minutes_from_now or 60,
            req.duration_minutes,
            req.location,
        )
    else:
        res = await asyncio.to_thread(_productivity.create_note, req.title, req.body or req.title)
    return JSONResponse(res)


@app.get("/api/productivity/arxiv")
async def productivity_arxiv(q: str, max_results: int = 4) -> JSONResponse:
    return JSONResponse(await _productivity.search_arxiv(q, max_results=max_results))


@app.get("/api/productivity/news")
async def productivity_news(q: str = "", limit: int = 5) -> JSONResponse:
    return JSONResponse(await _productivity.get_tech_news(q, limit=limit))


@app.post("/api/productivity/routine")
async def productivity_routine(req: RoutineRequest) -> JSONResponse:
    assert _agent is not None
    res = await _agent._run_productivity_routine(req.routine)
    return JSONResponse(res)


@app.get("/api/life/overview")
async def life_overview_endpoint() -> JSONResponse:
    return JSONResponse(_life.overview())


@app.get("/api/docker/status")
async def docker_status_endpoint(refresh: bool = False) -> JSONResponse:
    return JSONResponse(await asyncio.to_thread(get_docker_status, not refresh))


@app.get("/api/docker/logs")
async def docker_logs_endpoint(container: str, lines: int = 25) -> JSONResponse:
    return JSONResponse(await asyncio.to_thread(get_container_logs, container, lines))


@app.post("/api/docker/sandbox/test")
async def docker_sandbox_test_endpoint() -> JSONResponse:
    return JSONResponse(await asyncio.to_thread(run_sandbox_self_test))


@app.post("/api/life/tasks")
async def life_tasks_endpoint(req: LifeTaskRequest) -> JSONResponse:
    if req.action == "complete":
        target: str | int = req.task_id if req.task_id is not None else req.title
        res = _life.complete_task(target)
    elif req.action == "delete":
        if req.task_id is None:
            return JSONResponse({"ok": False, "error": "task_id required"}, status_code=400)
        res = _life.delete_task(req.task_id)
    else:
        res = _life.add_task(req.title, priority=req.priority, tag=req.tag, due_hint=req.due_hint)
    ov = _life.overview()
    await broadcast({"type": "life_update", **ov})
    return JSONResponse({**res, "overview": ov})


@app.post("/api/life/habits")
async def life_habits_endpoint(req: LifeHabitRequest) -> JSONResponse:
    if req.action == "checkin":
        target: str | int = req.habit_id if req.habit_id is not None else req.name
        res = _life.checkin_habit(target)
    elif req.action == "delete":
        if req.habit_id is None:
            return JSONResponse({"ok": False, "error": "habit_id required"}, status_code=400)
        res = _life.delete_habit(req.habit_id)
    else:
        res = _life.add_habit(req.name, target_note=req.target_note)
    ov = _life.overview()
    await broadcast({"type": "life_update", **ov})
    return JSONResponse({**res, "overview": ov})


@app.post("/api/life/journal")
async def life_journal_endpoint(req: LifeJournalRequest) -> JSONResponse:
    res = _life.add_journal(req.text, kind=req.kind)
    ov = _life.overview()
    await broadcast({"type": "life_update", **ov})
    return JSONResponse({**res, "overview": ov})


_ALLOWED_OS_ACTIONS = frozenset(
    {
        "volume_up",
        "volume_down",
        "screenshot",
        "mission_control",
        "space_left",
        "space_right",
        "app_next",
        "browser_back",
        "browser_forward",
        "meeting_toggle_cam",
        "play_pause",
    }
)


async def _handle_os_input(msg: dict[str, Any], ws: WebSocket) -> None:
    global _ax_notice_sent
    if not _mac.is_trusted():
        if not _ax_notice_sent:
            _ax_notice_sent = True
            await ws.send_json({"type": "status", "accessibility_trusted": False, "accessibility_required": True})
        if msg.get("kind") != "action":
            return
    elif _ax_notice_sent:
        _ax_notice_sent = False
        await ws.send_json({"type": "status", "accessibility_trusted": True, "accessibility_required": False})

    kind = str(msg.get("kind", ""))
    try:
        rx = float(msg.get("x", 0.5))
        ry = float(msg.get("y", 0.5))
    except (TypeError, ValueError):
        return
    if not (math.isfinite(rx) and math.isfinite(ry)):
        return
    x = max(0.0, min(1.0, rx))
    y = max(0.0, min(1.0, ry))
    if kind == "move":
        dragging = msg.get("dragging")
        _mac.move(x, y, dragging=bool(dragging) if dragging is not None else None)
    elif kind in ("mouse_down", "mouse_up", "click"):
        try:
            cnt = max(1, min(3, int(msg.get("count", 1))))
        except (TypeError, ValueError):
            cnt = 1
        if kind == "mouse_down":
            _mac.mouse_down(x, y, cnt)
        elif kind == "mouse_up":
            _mac.mouse_up(x, y, cnt)
        else:
            await asyncio.to_thread(_mac.click, x, y, cnt)
    elif kind == "right_click":
        await asyncio.to_thread(_mac.right_click, x, y)
    elif kind == "scroll":
        try:
            dx = max(-240, min(240, int(msg.get("dx", 0))))
            dy = max(-240, min(240, int(msg.get("dy", 0))))
        except (TypeError, ValueError):
            return
        _mac.scroll(dx, dy)
    elif kind == "action":
        act = str(msg.get("action", "")).strip().lower()
        if act not in _ALLOWED_OS_ACTIONS:
            return
        if act in ("volume_up", "volume_down", "screenshot"):
            assert _agent is not None
            await _agent._execute_tool("mac_system_control", {"action": act})
        else:
            await asyncio.to_thread(_mac.os_action, act)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    ok_origin, _ = validate_local_origin_and_host(ws.headers, port=_settings.server_port)
    tok = extract_session_token(ws.headers, ws.cookies)
    if not ok_origin or not verify_session_token(tok):
        await ws.close(code=1008)
        return
    await ws.accept()
    _clients.add(ws)
    try:
        await ws.send_json(
            {
                "type": "init",
                "mode": _current_mode,
                "mic_enabled": _audio.is_mic_enabled() if _audio else True,
                "camera_enabled": _settings.camera_enabled,
                "telemetry": collect_telemetry(),
                "jobs": [j.to_dict() for j in _agent.jobs] if _agent else [],
                "apps": (
                    (await _agent.app_context.get_snapshot_async(scope="windows", explicit=False)).get("summary", {})
                    if _agent
                    else {}
                ),
                "settings": {
                    "clap_enabled": _settings.clap_enabled,
                    "tts_voice": _settings.tts_voice,
                    "speech_style": _settings.speech_style,
                    "proactive_alerts": _settings.proactive_alerts,
                    "camera_enabled": _settings.camera_enabled,
                    "accessibility_trusted": _mac.is_trusted(),
                    "screen_capture_trusted": _mac.is_screen_capture_trusted(),
                    "language_mode": _settings.stt_language,
                    "stt_language": _settings.stt_language,
                    "stt_model": _settings.stt_model,
                    "ollama_model": await _agent.resolve_model() if _agent else _settings.ollama_model,
                    "hud_theme": _settings.hud_theme,
                    "pet": _pet_state_dict(),
                    "owner_name": _settings.owner_name,
                    "timers": _productivity.list_timers(),
                    "life_summary": _life.overview()["stats"],
                    "docker": await asyncio.to_thread(get_docker_status, True),
                    "earth_viewport": _earth.viewport.to_dict(),
                    "voice_id": _audio._voice_id.status(_settings.voice_lock_enabled, _settings.voice_threshold) if _audio else {},
                },
            }
        )
        while True:
            msg = await ws.receive_json()
            if not isinstance(msg, dict):
                continue
            mtype = msg.get("type")
            if mtype == "chat" and isinstance(msg.get("text"), str):
                txt = msg["text"].strip()
                if 1 <= len(txt) <= 8000:
                    asyncio.create_task(handle_user_speech(txt, False))
            elif mtype == "stop":
                await perform_stop()
            elif mtype == "hud_command":
                try:
                    sanitized = ModeRequest(**{k: v for k, v in msg.items() if k in ModeRequest.model_fields})
                    safe_payload: dict[str, Any] = {"type": "hud_command"}
                    for fn in ModeRequest.model_fields:
                        val = getattr(sanitized, fn)
                        if val is not None:
                            safe_payload[fn] = val
                    if len(safe_payload) > 1:
                        await broadcast(safe_payload)
                except Exception:
                    pass
            elif mtype == "os_input":
                await _handle_os_input(msg, ws)
    except WebSocketDisconnect:
        pass
    finally:
        _clients.discard(ws)


_NO_CACHE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"}


@app.get("/")
async def index():
    return FileResponse(str(RENDERER_DIR / "index.html"), headers=_NO_CACHE_HEADERS)


@app.get("/{asset_path:path}")
async def static_renderer(asset_path: str):
    if "\x00" in asset_path or ".." in asset_path.replace("\\", "/").split("/"):
        return JSONResponse({"detail": "Not found"}, status_code=404)
    root_resolved = RENDERER_DIR.resolve()
    target_raw = RENDERER_DIR / asset_path
    if target_raw.is_symlink():
        return JSONResponse({"detail": "Not found"}, status_code=404)
    target = target_raw.resolve()
    if target.is_file() and target.is_relative_to(root_resolved):
        hdrs = _NO_CACHE_HEADERS if target.suffix.lower() in (".html", ".js", ".css", ".mjs") else None
        return FileResponse(str(target), headers=hdrs)
    return JSONResponse({"detail": "Not found"}, status_code=404)


def run() -> None:
    uvicorn.run(
        "backend.main:app",
        host=_settings.server_host,
        port=_settings.server_port,
        log_level="warning",
    )


if __name__ == "__main__":
    run()
