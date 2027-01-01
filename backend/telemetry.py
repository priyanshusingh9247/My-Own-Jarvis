"""Real-time macOS system telemetry and environmental sensors."""

from __future__ import annotations

import asyncio
import os
import platform
import subprocess
import sys
import time
from typing import Any

import httpx
import psutil

_START_TIME = time.monotonic()
_CPU_BRAND_CACHE: str | None = None
_WEATHER_CACHE: dict[str, Any] = {"fetched_at": 0.0, "data": None}
_LAST_NET = {"ts": 0.0, "sent": 0, "recv": 0}
_LAST_APP_CACHE = {"ts": 0.0, "name": "Jarvis"}
_SELF_APP_NAMES = {"electron", "jarvis", "j.a.r.v.i.s."}
_LAST_EXTERNAL_APP: str | None = None


def is_self_app(name: str | None) -> bool:
    return not name or name.strip().lower() in _SELF_APP_NAMES


def _active_app(max_age: float = 0.0) -> str:
    global _LAST_EXTERNAL_APP
    now = time.monotonic()
    if max_age > 0.0 and (now - _LAST_APP_CACHE["ts"]) < max_age:
        return str(_LAST_APP_CACHE["name"])
    if sys.platform == "win32":
        from backend.platform_win import get_foreground_app

        out = get_foreground_app()
        if out and not is_self_app(out):
            _LAST_EXTERNAL_APP = out
        val = out or "Jarvis"
        _LAST_APP_CACHE["ts"] = now
        _LAST_APP_CACHE["name"] = val
        return val
    try:
        out = subprocess.check_output(
            [
                "osascript",
                "-e",
                'tell application "System Events" to get name of first application process whose frontmost is true',
            ],
            text=True,
            timeout=1.0,
            stderr=subprocess.DEVNULL,
        ).strip()
        if out and not is_self_app(out):
            _LAST_EXTERNAL_APP = out
        val = out or "Jarvis"
        _LAST_APP_CACHE["ts"] = now
        _LAST_APP_CACHE["name"] = val
        return val
    except Exception:
        return str(_LAST_APP_CACHE["name"] or "Jarvis")


def get_target_external_app() -> str | None:
    """Return the active external Mac app, or the most recent non-Jarvis app."""
    cur = _active_app()
    if not is_self_app(cur):
        return cur
    return _LAST_EXTERNAL_APP


def _cpu_brand() -> str:
    global _CPU_BRAND_CACHE
    if _CPU_BRAND_CACHE is not None:
        return _CPU_BRAND_CACHE
    if sys.platform == "win32":
        _CPU_BRAND_CACHE = platform.processor() or f"Windows ({platform.machine()})"
        return _CPU_BRAND_CACHE
    try:
        out = subprocess.check_output(
            ["sysctl", "-n", "machdep.cpu.brand_string"],
            text=True,
            timeout=1.0,
        ).strip()
        if out:
            _CPU_BRAND_CACHE = out
            return out
    except Exception:
        pass
    _CPU_BRAND_CACHE = f"Apple Silicon ({platform.machine()})" if sys.platform == "darwin" else (platform.processor() or platform.machine())
    return _CPU_BRAND_CACHE


def collect_telemetry() -> dict[str, Any]:
    """Collect lightweight live system metrics (macOS & Windows)."""
    vm = psutil.virtual_memory()
    disk_root = (os.environ.get("SystemDrive", "C:") + "\\") if sys.platform == "win32" else "/"
    disk = psutil.disk_usage(disk_root)
    cpu_pct = psutil.cpu_percent(interval=None)
    per_core = psutil.cpu_percent(interval=None, percpu=True)

    batt = psutil.sensors_battery()
    battery_pct = round(batt.percent, 1) if batt else None
    power_plugged = bool(batt.power_plugged) if batt else True

    now = time.monotonic()
    net = psutil.net_io_counters()
    dt = max(0.1, now - _LAST_NET["ts"]) if _LAST_NET["ts"] else 1.0
    up_kbps = round(max(0, net.bytes_sent - _LAST_NET["sent"]) / dt / 1024.0, 1) if _LAST_NET["ts"] else 0.0
    down_kbps = round(max(0, net.bytes_recv - _LAST_NET["recv"]) / dt / 1024.0, 1) if _LAST_NET["ts"] else 0.0
    _LAST_NET["ts"] = now
    _LAST_NET["sent"] = net.bytes_sent
    _LAST_NET["recv"] = net.bytes_recv

    try:
        boot_age = int(time.time() - psutil.boot_time())
    except Exception:
        boot_age = int(now - _START_TIME)

    return {
        "cpu_brand": _cpu_brand(),
        "cpu_percent": round(cpu_pct, 1),
        "cpu_cores": len(per_core) or psutil.cpu_count() or 1,
        "per_core": [round(x, 1) for x in per_core[:12]],
        "ram_used_gb": round(vm.used / (1024**3), 2),
        "ram_total_gb": round(vm.total / (1024**3), 1),
        "ram_percent": round(vm.percent, 1),
        "disk_used_gb": round(disk.used / (1024**3), 1),
        "disk_total_gb": round(disk.total / (1024**3), 1),
        "disk_percent": round(disk.percent, 1),
        "battery_percent": battery_pct,
        "power_plugged": power_plugged,
        "net_up_kbps": up_kbps,
        "net_down_kbps": down_kbps,
        "uptime_seconds": boot_age,
        "active_app": _active_app(max_age=4.0),
        "weather": _WEATHER_CACHE["data"],
    }


async def refresh_weather_loop() -> None:
    """Periodically fetch local weather without ever blocking telemetry."""
    while True:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get("https://wttr.in/?format=j1")
                if resp.status_code == 200:
                    payload = resp.json()
                    cur = (payload.get("current_condition") or [{}])[0]
                    area = (payload.get("nearest_area") or [{}])[0]
                    city = ((area.get("areaName") or [{}])[0]).get("value", "Local")
                    desc = ((cur.get("weatherDesc") or [{}])[0]).get("value", "")
                    _WEATHER_CACHE["data"] = {
                        "city": city,
                        "temp_c": cur.get("temp_C", "--"),
                        "desc": desc,
                    }
                    _WEATHER_CACHE["fetched_at"] = time.monotonic()
        except Exception:
            pass
        await asyncio.sleep(900)
