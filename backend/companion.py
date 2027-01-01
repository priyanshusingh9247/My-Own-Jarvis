"""Proactive Ambient Companion Engine: Passive Auto-Memory, Calendar Heads-Up, Battery, Weather & Wellness."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import re
import time
from typing import Any, Awaitable, Callable

from backend.telemetry import collect_telemetry

_MEMORY_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bmy\s+(exam|test|interview|project|submission|deadline|birthday|flight|meeting|viva|presentation)\s+(?:is|on|at)\s+(.{3,90})", re.I), "fact"),
    (re.compile(r"\bi\s+(?:live|stay|am based)\s+in\s+(.{2,50})", re.I), "fact"),
    (re.compile(r"\bi\s+(?:am\s+studying|study|am\s+learning|major\s+in|work\s+on|am\s+building)\s+(.{3,80})", re.I), "project"),
    (re.compile(r"\bi\s+have\s+(?:to\s+submit|a\s+deadline|an?\s+exam|an?\s+interview)\s+(.{3,80})", re.I), "fact"),
    (re.compile(r"\b(?:my\s+favorite|i\s+prefer|i\s+love|i\s+like|i\s+usually)\s+(.{3,80})", re.I), "preference"),
    (re.compile(r"\bmera\s+(exam|test|project|interview|assignment|submission|viva)\s+(.{3,80})", re.I), "fact"),
    (re.compile(r"\bmujhe\s+(.{3,60})\s+(?:pasand|accha|achha)\b", re.I), "preference"),
]

_MOOD_CUES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(stressed|overwhelmed|anxious|burnout|burnt out|frustrated|stuck|hate this|giving up|tensed|tension)\b", re.I),
     "User sounds stressed or stuck. Be calm, grounding, empathetic, and offer ONE small concrete first step without cheesy therapy clichés."),
    (re.compile(r"\b(tired|exhausted|sleepy|drained|headache|neend|thak gaya)\b", re.I),
     "User sounds tired. Be warm, brief, and gently encourage hydration or wrapping up soon."),
    (re.compile(r"\b(i did it|we did it|it worked|passed|got selected|nailed it|crushed it|solved it|finally worked|woohoo|awesome news)\b", re.I),
     "User just hit a win! Share genuine, crisp warmth in one short line before answering."),
    (re.compile(r"\b(urgent|asap|hurry|quick|fast|jaldi|deadline in)\b", re.I),
     "User is in a hurry. Skip pleasantries and deliver the sharpest actionable answer immediately."),
]


def detect_user_mood_cue(user_text: str) -> str:
    """Detect lightweight conversational tone/mood guidance for human-like replies."""
    raw = (user_text or "").strip()
    if not raw:
        return ""
    for rx, cue in _MOOD_CUES:
        if rx.search(raw):
            return cue
    return ""


class CompanionEngine:
    """Delivers subtle, real-life proactive awareness without disrupting active focus."""

    def __init__(self, settings: Any, memory: Any, app_context: Any, earth: Any) -> None:
        self.settings = settings
        self.memory = memory
        self.app_context = app_context
        self.earth = earth
        self._notified_events: set[str] = set()
        self._notified_quakes: set[str] = set()
        self._low_batt_notified = False
        self._crit_batt_notified = False
        self._last_weather_alert_day = ""
        self._last_weather_alert_kind = ""
        self._last_night_care_day = ""
        self._session_start_ts = time.monotonic()
        self._last_break_nudge_ts = time.monotonic()
        self._greeted_day: str = ""
        self._last_pulse_msg: str = ""
        self._quiet_until_ts: float = 0.0

    def set_quiet_minutes(self, minutes: float) -> None:
        """Pause non-urgent ambient alerts during deep focus sessions."""
        self._quiet_until_ts = time.monotonic() + max(0.0, float(minutes) * 60.0)

    def clear_quiet(self) -> None:
        self._quiet_until_ts = 0.0

    def is_quiet_active(self) -> bool:
        return time.monotonic() < self._quiet_until_ts

    def should_greet_today(self) -> bool:
        today = datetime.now().strftime("%Y-%m-%d")
        if self._greeted_day != today:
            self._greeted_day = today
            return True
        return False

    def time_of_day_label(self) -> str:
        hr = datetime.now().hour
        if hr < 5:
            return "late night"
        if hr < 12:
            return "morning"
        if hr < 17:
            return "afternoon"
        if hr < 22:
            return "evening"
        return "late evening"

    async def extract_and_store_memory(self, user_text: str) -> str | None:
        """Silently remember durable personal facts/preferences mentioned in natural conversation."""
        raw = (user_text or "").strip()
        if len(raw) < 10 or len(raw) > 260 or raw.endswith("?"):
            return None
        low = raw.lower()
        if any(skip in low for skip in ("password", "api key", "token", "secret", "solve ", "code ", "add task", "remember that")):
            return None

        candidate: tuple[str, str] | None = None
        for rx, kind in _MEMORY_PATTERNS:
            if rx.search(raw):
                stmt = raw.rstrip(".! ")
                if len(stmt) >= 10:
                    body = stmt[0].lower() + stmt[1:] if stmt.startswith("I ") else stmt
                    candidate = (f"Owner {body}.", kind)
                break
        if candidate is None:
            return None

        fact_text, kind = candidate
        try:
            existing = await self.memory.search(fact_text, top_k=2, scope="episodes")
            for hit in existing.get("results", []):
                if hit.get("score", 0.0) >= 1.8 or fact_text.lower() in str(hit.get("text", "")).lower():
                    return None
            await self.memory.remember(fact_text, kind=kind, tags="auto-learned")
            return fact_text
        except Exception:
            return None

    async def _emit(
        self,
        on_pulse: Callable[[dict[str, Any]], Awaitable[None]],
        category: str,
        message: str,
        speak: bool,
    ) -> None:
        self._last_pulse_msg = message
        await on_pulse({"category": category, "message": message, "speak": speak})

    async def pulse_once(
        self,
        is_speaking_fn: Callable[[], bool],
        hud_mode_fn: Callable[[], str],
        on_pulse: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        if not getattr(self.settings, "proactive_alerts", True):
            return
        if hud_mode_fn() == "standby":
            return

        quiet = self.is_quiet_active()

        # 1. Battery guard when unplugged (critical <= 10% pierces quiet focus mode)
        telem = collect_telemetry()
        batt = telem.get("battery_percent")
        plugged = telem.get("power_plugged", True)
        if batt is not None and not plugged:
            if batt <= 10.0 and not self._crit_batt_notified:
                self._crit_batt_notified = True
                self._low_batt_notified = True
                msg = f"Urgent heads-up, sir — battery is down to {batt:.0f} percent. Plug in soon to avoid losing work."
                await self._emit(on_pulse, "battery", msg, not is_speaking_fn())
                return
            if batt <= 18.0 and not self._low_batt_notified:
                self._low_batt_notified = True
                msg = f"Pardon the interruption, sir — Mac battery is at {batt:.0f} percent on battery power."
                await self._emit(on_pulse, "battery", msg, (not quiet) and (not is_speaking_fn()))
                return
        elif plugged or (batt is not None and batt > 25.0):
            self._low_batt_notified = False
            self._crit_batt_notified = False

        # 2. Upcoming macOS Calendar event (2 to 12 minutes ahead; imminent <= 5m pierces quiet mode)
        try:
            snap = await self.app_context.get_snapshot_async(scope="calendar", explicit=False)
            events = (snap.get("pim") or {}).get("calendar_events") or []
            now_utc = datetime.now(timezone.utc)
            for ev in events[:6]:
                if ev.get("all_day"):
                    continue
                ev_id = f"{ev.get('title','')}|{ev.get('start','')}"
                if ev_id in self._notified_events:
                    continue
                start_s = str(ev.get("start") or "")
                if not start_s:
                    continue
                dt = datetime.fromisoformat(start_s.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                mins = (dt - now_utc).total_seconds() / 60.0
                if 2.0 <= mins <= 12.0:
                    self._notified_events.add(ev_id)
                    m_round = max(2, int(round(mins)))
                    loc = f" at {ev['location']}" if ev.get("location") else ""
                    msg = f"Quick reminder, {self.settings.owner_name}: {ev.get('title', 'Scheduled event')}{loc} starts in {m_round} minutes."
                    should_speak = (mins <= 5.0 or not quiet) and (not is_speaking_fn())
                    await self._emit(on_pulse, "calendar", msg, should_speak)
                    return
        except Exception:
            pass

        if quiet:
            return

        # 3. Local Weather Alert (rain/storm/extreme heat once per day per condition)
        try:
            today = datetime.now().strftime("%Y-%m-%d")
            w = await self.earth.get_weather_and_region(self.earth.viewport.lat, self.earth.viewport.lon)
            if isinstance(w, dict) and w.get("temp_c") is not None:
                desc_l = str(w.get("desc") or "").lower()
                temp = float(w["temp_c"])
                alert_kind = ""
                alert_msg = ""
                if any(k in desc_l for k in ("thunderstorm", "heavy rain", "showers", "rain")):
                    alert_kind = "rain"
                    alert_msg = f"Weather heads-up: {w.get('desc')} reported in {w.get('region', 'your area')} ({temp:.0f}°C). Keep an umbrella handy if heading out."
                elif temp >= 38.0:
                    alert_kind = "heat"
                    alert_msg = f"Heat advisory: {w.get('region', 'your area')} is at {temp:.0f}°C. Stay hydrated."
                if alert_kind and (self._last_weather_alert_day != today or self._last_weather_alert_kind != alert_kind):
                    self._last_weather_alert_day = today
                    self._last_weather_alert_kind = alert_kind
                    await self._emit(on_pulse, "weather", alert_msg, False)
                    return
        except Exception:
            pass

        # 4. Significant Global Seismic Alert (M6.0+ recent quake, HUD notice only)
        try:
            qk = await self.earth.get_quakes()
            now_ms = int(time.time() * 1000)
            for q in qk.get("quakes", [])[:10]:
                qid = str(q.get("id") or "")
                if q.get("mag", 0.0) >= 6.0 and qid and qid not in self._notified_quakes:
                    age_hrs = (now_ms - int(q.get("time_ms") or now_ms)) / 3_600_000.0
                    self._notified_quakes.add(qid)
                    if 0 <= age_hrs <= 3.5:
                        msg = f"Planetary Intel Notice: Magnitude {q['mag']} earthquake recorded near {q.get('place', 'unknown region')}."
                        await self._emit(on_pulse, "seismic", msg, False)
                        return
        except Exception:
            pass

        # 5. Late-Night Care (00:30–04:30 after >= 60m active session)
        now_dt = datetime.now()
        today_str = now_dt.strftime("%Y-%m-%d")
        minutes_now = now_dt.hour * 60 + now_dt.minute
        if (
            30 <= minutes_now <= 270
            and self._last_night_care_day != today_str
            and (time.monotonic() - self._session_start_ts) >= 3600.0
        ):
            self._last_night_care_day = today_str
            msg = f"It's past midnight, {self.settings.owner_name}. Whenever you hit a clean checkpoint, consider wrapping up — I can summarize today's progress on 'wind down'."
            await self._emit(on_pulse, "wellness", msg, False)
            return

        # 6. Gentle 90-minute focus hydration/stretch nudge
        if (time.monotonic() - self._last_break_nudge_ts) >= 5400.0:
            self._last_break_nudge_ts = time.monotonic()
            msg = f"You've been working steadily for 90 minutes, {self.settings.owner_name}. A quick stretch and a glass of water might sharpen the next sprint."
            await self._emit(on_pulse, "wellness", msg, False)

    async def loop(
        self,
        is_speaking_fn: Callable[[], bool],
        hud_mode_fn: Callable[[], str],
        on_pulse: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        await asyncio.sleep(25.0)
        while True:
            try:
                await self.pulse_once(is_speaking_fn, hud_mode_fn, on_pulse)
            except Exception:
                pass
            await asyncio.sleep(60.0)
