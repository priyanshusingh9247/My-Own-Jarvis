"""Real-life personal productivity suite: Timers/Pomodoro, Apple PIM writers, Clipboard, ArXiv & FX."""

from __future__ import annotations

import ast
import asyncio
from collections import deque
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
import html as _html
import json
import math
import operator
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from typing import Any, Awaitable, Callable
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

import httpx

from backend.config import ROOT_DIR
from backend.security import escape_applescript_str, validate_public_fetch_url

DATA_DIR = ROOT_DIR / "data"
TIMERS_PATH = DATA_DIR / "timers.json"

_ARXIV_API = "https://export.arxiv.org/api/query"
_FX_API = "https://open.er-api.com/v6/latest/{base}"
_COINGECKO_API = "https://api.coingecko.com/api/v3/simple/price"
_HN_NEWS_API = "https://hn.algolia.com/api/v1/search"

WORLD_TIMEZONES: dict[str, tuple[str, str]] = {
    "pune": ("Pune", "Asia/Kolkata"),
    "mumbai": ("Mumbai", "Asia/Kolkata"),
    "delhi": ("New Delhi", "Asia/Kolkata"),
    "india": ("India (IST)", "Asia/Kolkata"),
    "ist": ("India (IST)", "Asia/Kolkata"),
    "new york": ("New York", "America/New_York"),
    "nyc": ("New York", "America/New_York"),
    "san francisco": ("San Francisco", "America/Los_Angeles"),
    "los angeles": ("Los Angeles", "America/Los_Angeles"),
    "seattle": ("Seattle", "America/Los_Angeles"),
    "chicago": ("Chicago", "America/Chicago"),
    "london": ("London", "Europe/London"),
    "uk": ("London", "Europe/London"),
    "paris": ("Paris", "Europe/Paris"),
    "berlin": ("Berlin", "Europe/Berlin"),
    "zurich": ("Zurich", "Europe/Zurich"),
    "dubai": ("Dubai", "Asia/Dubai"),
    "tokyo": ("Tokyo", "Asia/Tokyo"),
    "japan": ("Tokyo", "Asia/Tokyo"),
    "seoul": ("Seoul", "Asia/Seoul"),
    "singapore": ("Singapore", "Asia/Singapore"),
    "sydney": ("Sydney", "Australia/Sydney"),
    "toronto": ("Toronto", "America/Toronto"),
    "utc": ("UTC", "UTC"),
}

_UNIT_FACTORS: dict[str, tuple[str, float]] = {
    "m": ("len", 1.0), "meter": ("len", 1.0), "meters": ("len", 1.0),
    "km": ("len", 1000.0), "kilometer": ("len", 1000.0), "kilometers": ("len", 1000.0),
    "cm": ("len", 0.01), "mm": ("len", 0.001),
    "mi": ("len", 1609.344), "mile": ("len", 1609.344), "miles": ("len", 1609.344),
    "ft": ("len", 0.3048), "foot": ("len", 0.3048), "feet": ("len", 0.3048),
    "in": ("len", 0.0254), "inch": ("len", 0.0254), "inches": ("len", 0.0254),
    "kg": ("mass", 1.0), "kilogram": ("mass", 1.0), "kilograms": ("mass", 1.0),
    "g": ("mass", 0.001), "gram": ("mass", 0.001), "grams": ("mass", 0.001),
    "lb": ("mass", 0.45359237), "lbs": ("mass", 0.45359237), "pound": ("mass", 0.45359237), "pounds": ("mass", 0.45359237),
    "mb": ("data", 1.0), "gb": ("data", 1024.0), "tb": ("data", 1048576.0), "kb": ("data", 1.0 / 1024.0),
}

_SECRET_CLIP_RE = re.compile(
    r"(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN .*KEY-----|bearer\s+[A-Za-z0-9._-]{20,})",
    re.IGNORECASE,
)

_SAFE_OPS: dict[type[ast.AST], Any] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def safe_eval_math(expr: str) -> float | None:
    """Safely evaluate basic arithmetic expressions without eval()."""
    cleaned = expr.strip().replace("^", "**").replace("×", "*").replace("÷", "/")
    if not cleaned or len(cleaned) > 80 or not re.fullmatch(r"[0-9+\-*/().%\s]+", cleaned):
        return None
    try:
        node = ast.parse(cleaned, mode="eval").body
    except SyntaxError:
        return None

    def _eval(n: ast.AST, depth: int = 0) -> float:
        if depth > 14:
            raise ValueError("Expression too nested")
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return float(n.value)
        if isinstance(n, ast.UnaryOp) and type(n.op) in _SAFE_OPS:
            return float(_SAFE_OPS[type(n.op)](_eval(n.operand, depth + 1)))
        if isinstance(n, ast.BinOp) and type(n.op) in _SAFE_OPS:
            left = _eval(n.left, depth + 1)
            right = _eval(n.right, depth + 1)
            if isinstance(n.op, ast.Pow) and abs(right) > 100:
                raise ValueError("Exponent out of range")
            return float(_SAFE_OPS[type(n.op)](left, right))
        raise ValueError("Unsupported syntax")

    try:
        val = _eval(node)
        return val if math.isfinite(val) else None
    except Exception:
        return None


def parse_duration_seconds(text: str) -> int | None:
    """Parse English & Hinglish timer durations such as '25 minutes', '1 hour 15 min', '45 sec'."""
    low = (text or "").lower()
    total = 0
    matched = False
    for num_s, unit in re.findall(
        r"(\d+(?:\.\d+)?)\s*(hours?|hrs?|hr|ghant[ae]|hours?|minutes?|mins?|min|seconds?|secs?|sec|m\b|h\b|s\b)",
        low,
    ):
        matched = True
        v = float(num_s)
        if unit.startswith(("h", "ghant")):
            total += int(round(v * 3600))
        elif unit.startswith("m"):
            total += int(round(v * 60))
        else:
            total += int(round(v))
    if not matched:
        if any(p in low for p in ("half hour", "half an hour", "aadha ghanta", "adha ghanta")):
            return 1800
        if any(p in low for p in ("pomodoro", "focus session")):
            return 1500
    return max(5, min(24 * 3600, total)) if matched and total > 0 else None


def format_duration_hms(seconds: int) -> str:
    sec = max(0, int(seconds))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


@dataclass
class JarvisTimer:
    id: str
    label: str
    kind: str  # "timer" | "pomodoro" | "alarm"
    duration_sec: int
    ends_at: float
    created_at: float = field(default_factory=time.time)
    status: str = "running"

    def remaining_sec(self, now: float | None = None) -> int:
        ref = time.time() if now is None else now
        return max(0, int(round(self.ends_at - ref)))

    def to_dict(self, now: float | None = None) -> dict[str, Any]:
        rem = self.remaining_sec(now)
        pct = min(100.0, max(0.0, round((1.0 - rem / max(1, self.duration_sec)) * 100.0, 1)))
        return {
            "id": self.id,
            "label": self.label,
            "kind": self.kind,
            "duration_sec": self.duration_sec,
            "remaining_sec": rem,
            "remaining_text": format_duration_hms(rem),
            "progress": pct,
            "status": self.status,
            "ends_at": self.ends_at,
        }


class ProductivityEngine:
    """Persistent timers/Pomodoro, Apple PIM writers, Clipboard monitor, ArXiv & Markets."""

    def __init__(self) -> None:
        self.timers: list[JarvisTimer] = []
        self.clipboard_history: deque[dict[str, Any]] = deque(maxlen=15)
        self._last_clip_hash: str = ""
        self._fx_cache: dict[str, dict[str, Any]] = {}
        self._load_timers()

    def _load_timers(self) -> None:
        if not TIMERS_PATH.exists():
            return
        try:
            raw = json.loads(TIMERS_PATH.read_text(encoding="utf-8"))
            now = time.time()
            for item in raw if isinstance(raw, list) else []:
                if item.get("status") == "running" and float(item.get("ends_at", 0)) > now:
                    self.timers.append(
                        JarvisTimer(
                            id=str(item["id"]),
                            label=str(item["label"])[:60],
                            kind=str(item.get("kind") or "timer"),
                            duration_sec=int(item.get("duration_sec") or 60),
                            ends_at=float(item["ends_at"]),
                            created_at=float(item.get("created_at") or now),
                            status="running",
                        )
                    )
        except Exception:
            pass

    def _save_timers(self) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        payload = json.dumps([asdict(t) for t in self.timers], indent=2)
        fd, tmp = tempfile.mkstemp(dir=str(DATA_DIR), prefix=".jarvis_tm_", suffix=".tmp")
        try:
            try:
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, 0o600)
            except OSError:
                pass
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
            os.chmod(tmp, 0o600)
            os.replace(tmp, TIMERS_PATH)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    def start_timer(self, seconds: int, label: str = "Focus Timer", kind: str = "timer") -> dict[str, Any]:
        sec = max(5, min(24 * 3600, int(seconds)))
        clean_lbl = re.sub(r"[\r\n\x00]+", " ", (label or "Focus Timer").strip())[:50] or "Focus Timer"
        t_kind = kind if kind in ("timer", "pomodoro", "alarm") else "timer"
        now = time.time()
        tm = JarvisTimer(
            id=f"tm-{int(now * 1000) % 1000000}",
            label=clean_lbl,
            kind=t_kind,
            duration_sec=sec,
            ends_at=now + sec,
        )
        self.timers.insert(0, tm)
        self.timers = self.timers[:8]
        self._save_timers()
        return tm.to_dict(now)

    def cancel_timer(self, target: str = "all") -> dict[str, Any]:
        t = (target or "all").strip().lower()
        removed = 0
        if t in ("all", "*"):
            removed = len(self.timers)
            self.timers.clear()
        else:
            kept: list[JarvisTimer] = []
            for tm in self.timers:
                if tm.id.lower() == t or t in tm.label.lower():
                    removed += 1
                else:
                    kept.append(tm)
            self.timers = kept
        self._save_timers()
        return {"ok": True, "removed": removed, "timers": self.list_timers()}

    def list_timers(self) -> list[dict[str, Any]]:
        now = time.time()
        return [t.to_dict(now) for t in self.timers]

    async def ticker_loop(self, on_fire: Callable[[dict[str, Any]], Awaitable[None]], on_tick: Callable[[list[dict[str, Any]]], Awaitable[None]]) -> None:
        while True:
            try:
                now = time.time()
                expired: list[JarvisTimer] = []
                active: list[JarvisTimer] = []
                for tm in self.timers:
                    if tm.ends_at <= now:
                        expired.append(tm)
                    else:
                        active.append(tm)
                if expired:
                    self.timers = active
                    self._save_timers()
                    for exp in expired:
                        payload = exp.to_dict(now)
                        self._notify_macos(
                            title="J.A.R.V.I.S. Timer Complete",
                            body=f"{exp.label} ({format_duration_hms(exp.duration_sec)}) finished.",
                        )
                        await on_fire(payload)
                if self.timers:
                    await on_tick([t.to_dict(now) for t in self.timers])
                # Poll clipboard safely every cycle
                self.sample_clipboard()
            except Exception:
                pass
            await asyncio.sleep(1.0)

    def _notify_macos(self, title: str, body: str) -> None:
        t_esc = escape_applescript_str(title)
        b_esc = escape_applescript_str(body)
        try:
            subprocess.run(
                ["osascript", "-e", f'display notification "{b_esc}" with title "{t_esc}" sound name "Glass"'],
                timeout=2.0,
                stderr=subprocess.DEVNULL,
            )
        except Exception:
            pass

    def sample_clipboard(self) -> dict[str, Any] | None:
        try:
            out = subprocess.check_output(["pbpaste"], text=True, timeout=1.0, stderr=subprocess.DEVNULL)
        except Exception:
            return None
        txt = (out or "").strip()
        if not txt or len(txt) > 3500 or _SECRET_CLIP_RE.search(txt):
            return None
        digest = str(hash(txt))
        if digest != self._last_clip_hash:
            self._last_clip_hash = digest
            entry = {
                "ts": datetime.now().strftime("%H:%M:%S"),
                "preview": txt[:140],
                "text": txt,
                "chars": len(txt),
            }
            self.clipboard_history.appendleft(entry)
            return entry
        return None

    def read_clipboard(self) -> str:
        if sys.platform == "win32":
            from backend.platform_win import read_clipboard as win_read_clip

            return win_read_clip()
        try:
            return subprocess.check_output(["pbpaste"], text=True, timeout=1.0, stderr=subprocess.DEVNULL).strip()
        except Exception:
            return ""

    def write_clipboard(self, text: str) -> bool:
        if sys.platform == "win32":
            from backend.platform_win import write_clipboard as win_write_clip

            if win_write_clip(text):
                self.sample_clipboard()
                return True
            return False
        try:
            proc = subprocess.run(["pbcopy"], input=text, text=True, timeout=2.0)
            if proc.returncode == 0:
                self.sample_clipboard()
                return True
        except Exception:
            pass
        return False

    def create_reminder(self, title: str, due_minutes: int | None = None, notes: str = "") -> dict[str, Any]:
        if sys.platform != "darwin":
            return {"ok": False, "error": "Apple Reminders is macOS-only — use Life Hub Tasks instead."}
        clean_title = (title or "").strip()[:180]
        if not clean_title:
            return {"ok": False, "error": "Reminder title is required"}
        t_esc = escape_applescript_str(clean_title)
        n_esc = escape_applescript_str(notes[:400])
        due_clause = ""
        if due_minutes is not None and due_minutes > 0:
            due_dt = datetime.now() + timedelta(minutes=int(due_minutes))
            due_clause = f', due date:(date "{due_dt.strftime("%B %d, %Y at %I:%M:%S %p")}")'
        script = (
            'tell application "Reminders"\n'
            f'  make new reminder at end of default list with properties {{name:"{t_esc}", body:"{n_esc}"{due_clause}}}\n'
            'end tell'
        )
        try:
            proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=5.0)
            if proc.returncode == 0:
                return {"ok": True, "title": clean_title, "due_minutes": due_minutes}
            return {"ok": False, "error": proc.stderr.strip() or "Apple Reminders rejected write"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def create_calendar_event(self, title: str, start_minutes_from_now: int = 60, duration_minutes: int = 60, location: str = "") -> dict[str, Any]:
        if sys.platform != "darwin":
            return {"ok": False, "error": "Apple Calendar is macOS-only — use Life Hub Tasks instead."}
        clean_title = (title or "").strip()[:180]
        if not clean_title:
            return {"ok": False, "error": "Event title is required"}
        start_dt = datetime.now() + timedelta(minutes=max(1, int(start_minutes_from_now)))
        end_dt = start_dt + timedelta(minutes=max(10, min(480, int(duration_minutes))))
        t_esc = escape_applescript_str(clean_title)
        loc_esc = escape_applescript_str(location[:140])
        script = (
            'tell application "Calendar"\n'
            '  set targetCal to first calendar whose writable is true\n'
            f'  make new event at end of events of targetCal with properties {{summary:"{t_esc}", location:"{loc_esc}", start date:(date "{start_dt.strftime("%B %d, %Y at %I:%M:%S %p")}"), end date:(date "{end_dt.strftime("%B %d, %Y at %I:%M:%S %p")}")}}\n'
            'end tell'
        )
        try:
            proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=6.0)
            if proc.returncode == 0:
                return {"ok": True, "title": clean_title, "start": start_dt.strftime("%Y-%m-%d %H:%M"), "duration_minutes": duration_minutes}
            return {"ok": False, "error": proc.stderr.strip() or "Apple Calendar rejected write"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def create_note(self, title: str, body: str) -> dict[str, Any]:
        if sys.platform != "darwin":
            return {"ok": False, "error": "Apple Notes is macOS-only — use Life Hub Journal instead."}
        clean_title = (title or "Jarvis Note").strip()[:140]
        clean_body = (body or "").strip()[:4000]
        if not clean_body:
            return {"ok": False, "error": "Note body cannot be empty"}
        html_body = f"<h1>{escape_applescript_str(clean_title)}</h1><p>{escape_applescript_str(clean_body)}</p>"
        script = (
            'tell application "Notes"\n'
            f'  make new note at folder "Notes" with properties {{body:"{html_body}"}}\n'
            'end tell'
        )
        try:
            proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=5.0)
            if proc.returncode == 0:
                return {"ok": True, "title": clean_title}
            return {"ok": False, "error": proc.stderr.strip() or "Apple Notes rejected write"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    async def search_arxiv(self, query: str, max_results: int = 4) -> dict[str, Any]:
        q = (query or "").strip()[:200]
        if not q:
            return {"ok": False, "error": "Empty ArXiv search query"}
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                r = await client.get(
                    _ARXIV_API,
                    params={"search_query": f"all:{q}", "start": 0, "max_results": max(1, min(6, max_results)), "sortBy": "submittedDate", "sortOrder": "descending"},
                )
                r.raise_for_status()
                raw_xml = r.text[:262144]
            root = ET.fromstring(raw_xml)
            ns = {"atom": "http://www.w3.org/2005/Atom"}
            papers: list[dict[str, Any]] = []
            for entry in root.findall("atom:entry", ns):
                title = re.sub(r"\s+", " ", (entry.findtext("atom:title", "", ns) or "")).strip()
                summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", "", ns) or "")).strip()[:280]
                pub = (entry.findtext("atom:published", "", ns) or "")[:10]
                url = (entry.findtext("atom:id", "", ns) or "").strip()
                authors = [a.findtext("atom:name", "", ns) for a in entry.findall("atom:author", ns)][:3]
                papers.append({"title": title, "authors": authors, "published": pub, "summary": summary, "url": url})
            return {"ok": True, "query": q, "papers": papers}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    async def convert_currency(self, amount: float, src: str, dst: str) -> dict[str, Any]:
        s = src.strip().upper()[:6]
        d = dst.strip().upper()[:6]
        if not s or not d:
            return {"ok": False, "error": "Currency code required"}
        crypto_map = {"BTC": "bitcoin", "ETH": "ethereum", "SOL": "solana", "DOGE": "dogecoin"}
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                if s in crypto_map:
                    cid = crypto_map[s]
                    r = await client.get(_COINGECKO_API, params={"ids": cid, "vs_currencies": d.lower()})
                    r.raise_for_status()
                    rate = r.json().get(cid, {}).get(d.lower())
                    if rate is None:
                        return {"ok": False, "error": f"Unavailable quote {s}->{d}"}
                    return {"ok": True, "amount": amount, "from": s, "to": d, "rate": round(float(rate), 4), "result": round(amount * float(rate), 2)}

                now = time.monotonic()
                cached = self._fx_cache.get(s)
                if not cached or (now - cached["ts"] > 900.0):
                    r = await client.get(_FX_API.format(base=s))
                    r.raise_for_status()
                    data = r.json()
                    rates = data.get("rates") or {}
                    self._fx_cache[s] = {"ts": now, "rates": rates}
                    cached = self._fx_cache[s]
                rates = cached["rates"]
                if d not in rates:
                    return {"ok": False, "error": f"Unsupported target currency {d}"}
                rate = float(rates[d])
                return {"ok": True, "amount": amount, "from": s, "to": d, "rate": round(rate, 4), "result": round(amount * rate, 2)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    async def get_tech_news(self, topic: str = "", limit: int = 5) -> dict[str, Any]:
        q = (topic or "").strip()[:120]
        params: dict[str, Any] = {"hitsPerPage": max(1, min(8, limit))}
        if q:
            params["query"] = q
            params["tags"] = "story"
        else:
            params["tags"] = "front_page"
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                r = await client.get(_HN_NEWS_API, params=params)
                r.raise_for_status()
                hits = r.json().get("hits") or []
            stories = [
                {
                    "title": str(h.get("title") or "").strip(),
                    "url": str(h.get("url") or f"https://news.ycombinator.com/item?id={h.get('objectID','')}"),
                    "points": int(h.get("points") or 0),
                    "comments": int(h.get("num_comments") or 0),
                }
                for h in hits
                if h.get("title")
            ][:limit]
            return {"ok": True, "topic": q or "top tech", "stories": stories}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    async def fetch_webpage_text(self, url: str) -> dict[str, Any]:
        ok_u, clean_or_err = validate_public_fetch_url(url)
        if not ok_u:
            return {"ok": False, "error": clean_or_err}
        try:
            async with httpx.AsyncClient(timeout=7.0, follow_redirects=False) as client:
                r = await client.get(clean_or_err, headers={"User-Agent": "JarvisReader/1.0"})
                r.raise_for_status()
                raw = r.text[:120_000]
            txt = re.sub(r"(?is)<(script|style|noscript|svg)[^>]*>.*?</\1>", " ", raw)
            txt = re.sub(r"<[^>]+>", " ", txt)
            txt = re.sub(r"\s+", " ", _html.unescape(txt)).strip()
            return {"ok": True, "url": clean_or_err, "text": txt[:6000]}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    @staticmethod
    def lookup_world_clock(place_query: str) -> dict[str, Any] | None:
        q = (place_query or "").strip().lower()
        for key, (label, tz_id) in WORLD_TIMEZONES.items():
            if key in q:
                dt = datetime.now(ZoneInfo(tz_id))
                return {"ok": True, "place": label, "time_str": dt.strftime("%I:%M %p"), "day_str": dt.strftime("%A, %d %b")}
        return None

    @staticmethod
    def convert_units(amount: float, src: str, dst: str) -> dict[str, Any] | None:
        s = src.strip().lower()
        d = dst.strip().lower()
        temp_aliases = {"c": "c", "celsius": "c", "centigrade": "c", "f": "f", "fahrenheit": "f", "k": "k", "kelvin": "k"}
        if s in temp_aliases and d in temp_aliases:
            ts, td = temp_aliases[s], temp_aliases[d]
            c_val = amount if ts == "c" else (amount - 32.0) * 5.0 / 9.0 if ts == "f" else amount - 273.15
            res = c_val if td == "c" else (c_val * 9.0 / 5.0 + 32.0) if td == "f" else c_val + 273.15
            return {"ok": True, "amount": amount, "from": s, "to": d, "result": round(res, 2)}
        if s in _UNIT_FACTORS and d in _UNIT_FACTORS:
            cat_s, fac_s = _UNIT_FACTORS[s]
            cat_d, fac_d = _UNIT_FACTORS[d]
            if cat_s == cat_d:
                res = (amount * fac_s) / fac_d
                return {"ok": True, "amount": amount, "from": s, "to": d, "result": round(res, 4)}
        return None
