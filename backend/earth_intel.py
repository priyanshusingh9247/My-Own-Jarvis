"""Live Planetary Intelligence & OSINT engine for J.A.R.V.I.S. Earth Command Mode."""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import asdict, dataclass
import math
from pathlib import Path
import time
from typing import Any

import httpx

from backend.config import ROOT_DIR

DATA_DIR = ROOT_DIR / "data"
TILE_CACHE_DIR = DATA_DIR / "tile_cache"

_USGS_25_DAY = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson"
_USGS_45_WEEK = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson"
_ISS_URL = "https://api.wheretheiss.at/v1/satellites/25544"
_OPENSKY_URL = "https://opensky-network.org/api/states/all"
_OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
_GEO_SEARCH_URL = "https://geocoding-api.open-meteo.com/v1/search"
_NOMINATIM_REV_URL = "https://nominatim.openstreetmap.org/reverse"

_TILE_TEMPLATES = {
    "satellite": "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    "labels": "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
}

CITY_GAZETTEER: list[dict[str, Any]] = [
    {"name": "New York", "country": "United States", "lat": 40.7128, "lon": -74.0060, "alt": 2800},
    {"name": "West Virginia", "country": "United States", "lat": 38.5976, "lon": -80.4549, "alt": 1800},
    {"name": "Washington D.C.", "country": "United States", "lat": 38.9072, "lon": -77.0369, "alt": 1500},
    {"name": "San Francisco", "country": "United States", "lat": 37.7749, "lon": -122.4194, "alt": 1600},
    {"name": "Los Angeles", "country": "United States", "lat": 34.0522, "lon": -118.2437, "alt": 1600},
    {"name": "Seattle", "country": "United States", "lat": 47.6062, "lon": -122.3321, "alt": 1600},
    {"name": "United States", "country": "United States", "lat": 39.8283, "lon": -98.5795, "alt": 8200},
    {"name": "Pune", "country": "India", "lat": 18.5204, "lon": 73.8567, "alt": 1800},
    {"name": "Mumbai", "country": "India", "lat": 19.0760, "lon": 72.8777, "alt": 1500},
    {"name": "New Delhi", "country": "India", "lat": 28.6139, "lon": 77.2090, "alt": 1800},
    {"name": "Delhi", "country": "India", "lat": 28.6139, "lon": 77.2090, "alt": 1800},
    {"name": "Bengaluru", "country": "India", "lat": 12.9716, "lon": 77.5946, "alt": 1600},
    {"name": "Hyderabad", "country": "India", "lat": 17.3850, "lon": 78.4867, "alt": 1600},
    {"name": "India", "country": "India", "lat": 21.1458, "lon": 79.0882, "alt": 6800},
    {"name": "London", "country": "United Kingdom", "lat": 51.5072, "lon": -0.1276, "alt": 1800},
    {"name": "Paris", "country": "France", "lat": 48.8566, "lon": 2.3522, "alt": 1800},
    {"name": "Berlin", "country": "Germany", "lat": 52.5200, "lon": 13.4050, "alt": 1800},
    {"name": "Zurich", "country": "Switzerland", "lat": 47.3769, "lon": 8.5417, "alt": 1800},
    {"name": "Europe", "country": "Europe", "lat": 50.1109, "lon": 10.1234, "alt": 7200},
    {"name": "Tokyo", "country": "Japan", "lat": 35.6762, "lon": 139.6503, "alt": 1800},
    {"name": "Japan", "country": "Japan", "lat": 36.2048, "lon": 138.2529, "alt": 4200},
    {"name": "Seoul", "country": "South Korea", "lat": 37.5665, "lon": 126.9780, "alt": 1800},
    {"name": "Singapore", "country": "Singapore", "lat": 1.3521, "lon": 103.8198, "alt": 1200},
    {"name": "Dubai", "country": "UAE", "lat": 25.2048, "lon": 55.2708, "alt": 1800},
    {"name": "Sydney", "country": "Australia", "lat": -33.8688, "lon": 151.2093, "alt": 2200},
    {"name": "Toronto", "country": "Canada", "lat": 43.6532, "lon": -79.3832, "alt": 2000},
    {"name": "Beijing", "country": "China", "lat": 39.9042, "lon": 116.4074, "alt": 2200},
    {"name": "Moscow", "country": "Russia", "lat": 55.7558, "lon": 37.6173, "alt": 2600},
    {"name": "Cairo", "country": "Egypt", "lat": 30.0444, "lon": 31.2357, "alt": 2200},
    {"name": "Sao Paulo", "country": "Brazil", "lat": -23.5505, "lon": -46.6333, "alt": 2400},
    {"name": "Mexico City", "country": "Mexico", "lat": 19.4326, "lon": -99.1332, "alt": 2200},
    {"name": "Reykjavik", "country": "Iceland", "lat": 64.1466, "lon": -21.9426, "alt": 2200},
    {"name": "Honolulu", "country": "United States", "lat": 21.3069, "lon": -157.8583, "alt": 2400},
    {"name": "California", "country": "United States", "lat": 36.7783, "lon": -119.4179, "alt": 3200},
]

_SAT_CONSTELLATION = [
    {"id": "ISS-ZARYA", "name": "ISS (ZARYA)", "inc": 51.64, "period_min": 92.9, "raan": 18.0, "phase0": 0.4, "alt_km": 419.0, "vel_kms": 7.66},
    {"id": "HST-31", "name": "HUBBLE-HST", "inc": 28.47, "period_min": 95.4, "raan": 92.0, "phase0": 1.9, "alt_km": 535.0, "vel_kms": 7.59},
    {"id": "NOAA-20", "name": "NOAA-20", "inc": 98.7, "period_min": 101.4, "raan": 144.0, "phase0": 3.1, "alt_km": 824.0, "vel_kms": 7.44},
    {"id": "ODALYS-26", "name": "ODALYS-26", "inc": 53.2, "period_min": 96.0, "raan": 205.0, "phase0": 4.4, "alt_km": 560.0, "vel_kms": 7.58},
    {"id": "POLO-26", "name": "POLO-26", "inc": 62.5, "period_min": 99.2, "raan": 270.0, "phase0": 0.9, "alt_km": 715.0, "vel_kms": 7.49},
    {"id": "FAY-26", "name": "FAY-26", "inc": 44.8, "period_min": 94.5, "raan": 318.0, "phase0": 2.7, "alt_km": 495.0, "vel_kms": 7.61},
]

_WMO_CODES = {
    0: "Clear", 1: "Mainly Clear", 2: "Partly Cloudy", 3: "Overcast",
    45: "Fog", 48: "Rime Fog", 51: "Light Drizzle", 53: "Drizzle", 55: "Dense Drizzle",
    61: "Light Rain", 63: "Rain", 65: "Heavy Rain", 71: "Light Snow", 73: "Snow",
    80: "Rain Showers", 95: "Thunderstorm",
}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


@dataclass
class EarthViewportState:
    lat: float = 18.5204
    lon: float = 73.8567
    altitude_km: float = 12742.0
    radius_km: float = 2800.0
    layer_mode: str = "blueprint"  # "blueprint" | "satellite"
    region: str = "Pune, India"
    show_quakes: bool = True
    show_flights: bool = True
    show_sats: bool = True

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class EarthIntelEngine:
    """Async cached live Earth OSINT, flights, earthquakes, weather, satellites, and tile proxy."""

    def __init__(self) -> None:
        self.viewport = EarthViewportState()
        self._quakes_cache: dict[str, Any] = {"ts": 0.0, "items": []}
        self._iss_cache: dict[str, Any] = {"ts": 0.0, "data": None}
        self._flights_cache: dict[str, dict[str, Any]] = {}
        self._weather_cache: dict[str, dict[str, Any]] = {}
        self._place_cache: dict[str, dict[str, Any]] = {}
        self._tile_mem: OrderedDict[str, tuple[bytes, str]] = OrderedDict()

    def update_viewport(self, data: dict[str, Any]) -> dict[str, Any]:
        if isinstance(data.get("lat"), (int, float)):
            self.viewport.lat = max(-85.0, min(85.0, float(data["lat"])))
        if isinstance(data.get("lon"), (int, float)):
            lon = float(data["lon"])
            while lon > 180.0:
                lon -= 360.0
            while lon < -180.0:
                lon += 360.0
            self.viewport.lon = lon
        if isinstance(data.get("altitude_km"), (int, float)):
            self.viewport.altitude_km = max(1.2, min(22000.0, float(data["altitude_km"])))
        if isinstance(data.get("radius_km"), (int, float)):
            self.viewport.radius_km = max(50.0, min(12000.0, float(data["radius_km"])))
        if data.get("layer_mode") in ("blueprint", "satellite"):
            self.viewport.layer_mode = str(data["layer_mode"])
        if isinstance(data.get("region"), str) and data["region"].strip():
            self.viewport.region = data["region"].strip()[:80]
        for flag in ("show_quakes", "show_flights", "show_sats"):
            if isinstance(data.get(flag), bool):
                setattr(self.viewport, flag, data[flag])
        return self.viewport.to_dict()

    def _nearest_city(self, lat: float, lon: float) -> tuple[str, str]:
        best = ("Atlantic Sector", "International")
        best_d = 1e9
        for item in CITY_GAZETTEER:
            d = haversine_km(lat, lon, item["lat"], item["lon"])
            if d < best_d:
                best_d = d
                best = (item["name"], item["country"])
        if best_d < 420:
            return best
        if best_d < 1600:
            return (f"Near {best[0]}", best[1])
        return (best[1] if best_d < 2600 else "Global Ocean", "International")

    async def resolve_place(self, query: str) -> dict[str, Any] | None:
        q = query.strip().lower()
        if not q:
            return None
        short_map = {
            "nyc": "New York",
            "ny": "New York",
            "ldn": "London",
            "tyo": "Tokyo",
            "sf": "San Francisco",
            "la": "Los Angeles",
            "dc": "Washington D.C.",
            "wv": "West Virginia",
        }
        q = short_map.get(q, query.strip()).lower()
        for c in CITY_GAZETTEER:
            if q == c["name"].lower() or q == c["country"].lower() or q in c["name"].lower():
                return dict(c)
        if q in self._place_cache:
            return self._place_cache[q]
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                r = await client.get(_GEO_SEARCH_URL, params={"name": query.strip(), "count": 1, "language": "en", "format": "json"})
                if r.status_code == 200:
                    hits = r.json().get("results") or []
                    if hits:
                        h = hits[0]
                        out = {
                            "name": str(h.get("name") or query.title()),
                            "country": str(h.get("country") or ""),
                            "lat": float(h["latitude"]),
                            "lon": float(h["longitude"]),
                            "alt": 1400,
                        }
                        self._place_cache[q] = out
                        return out
        except Exception:
            pass
        return None

    async def get_quakes(self, lat: float | None = None, lon: float | None = None, radius_km: float | None = None) -> dict[str, Any]:
        now = time.monotonic()
        items: list[dict[str, Any]] = self._quakes_cache.get("items") or []
        if (now - self._quakes_cache["ts"] > 90.0) or not items:
            merged: dict[str, dict[str, Any]] = {}
            async with httpx.AsyncClient(timeout=7.0) as client:
                for url in (_USGS_25_DAY, _USGS_45_WEEK):
                    try:
                        resp = await client.get(url)
                        if resp.status_code != 200:
                            continue
                        for feat in resp.json().get("features") or []:
                            qid = str(feat.get("id") or "")
                            coords = (feat.get("geometry") or {}).get("coordinates") or []
                            props = feat.get("properties") or {}
                            if len(coords) < 2 or props.get("mag") is None:
                                continue
                            merged[qid] = {
                                "id": qid,
                                "mag": round(float(props["mag"]), 1),
                                "place": str(props.get("place") or "Unknown region")[:100],
                                "time_ms": int(props.get("time") or 0),
                                "lon": float(coords[0]),
                                "lat": float(coords[1]),
                                "depth_km": round(float(coords[2]), 1) if len(coords) > 2 and coords[2] is not None else 10.0,
                                "tsunami": int(props.get("tsunami") or 0),
                            }
                    except Exception:
                        pass
            if merged:
                items = sorted(merged.values(), key=lambda x: (-x["mag"], -x["time_ms"]))[:220]
                self._quakes_cache = {"ts": now, "items": items}

        area_items: list[dict[str, Any]] = []
        if lat is not None and lon is not None and radius_km is not None:
            for q in items:
                d = haversine_km(lat, lon, q["lat"], q["lon"])
                if d <= radius_km:
                    area_items.append({**q, "distance_km": round(d, 1)})
        else:
            area_items = items

        return {
            "ok": True,
            "total": len(items),
            "area_count": len(area_items),
            "max_mag": max((x["mag"] for x in area_items), default=None),
            "quakes": items,
            "area_quakes": area_items[:40],
        }

    async def get_satellites(self) -> dict[str, Any]:
        now = time.monotonic()
        t_unix = time.time()
        iss_real = self._iss_cache.get("data")
        if now - self._iss_cache["ts"] > 12.0:
            try:
                async with httpx.AsyncClient(timeout=2.2) as client:
                    r = await client.get(_ISS_URL)
                    if r.status_code == 200:
                        d = r.json()
                        iss_real = {
                            "lat": float(d["latitude"]),
                            "lon": float(d["longitude"]),
                            "alt_km": round(float(d.get("altitude", 420.0)), 1),
                            "vel_kms": round(float(d.get("velocity", 27580.0)) / 3600.0, 2),
                            "visibility": str(d.get("visibility") or "daylight"),
                        }
                        self._iss_cache = {"ts": now, "data": iss_real}
            except Exception:
                pass

        sats: list[dict[str, Any]] = []
        earth_rot_deg = ((t_unix % 86164.0) / 86164.0) * 360.0
        for idx, cfg in enumerate(_SAT_CONSTELLATION):
            if idx == 0 and iss_real:
                lat = iss_real["lat"]
                lon = iss_real["lon"]
                alt_km = iss_real["alt_km"]
                vel_kms = iss_real["vel_kms"]
            else:
                u = cfg["phase0"] + (2.0 * math.pi * (t_unix / (cfg["period_min"] * 60.0)))
                inc = math.radians(cfg["inc"])
                lat = math.degrees(math.asin(max(-1.0, min(1.0, math.sin(inc) * math.sin(u)))))
                lon_rel = math.degrees(math.atan2(math.cos(inc) * math.sin(u), math.cos(u)))
                lon = ((cfg["raan"] + lon_rel - earth_rot_deg + 180.0) % 360.0) - 180.0
                alt_km = cfg["alt_km"]
                vel_kms = cfg["vel_kms"]

            # Compute compact 36-point orbital ground track
            track: list[list[float]] = []
            inc_r = math.radians(cfg["inc"])
            base_phase = cfg["phase0"] + (2.0 * math.pi * (t_unix / (cfg["period_min"] * 60.0)))
            lon_shift = lon - math.degrees(math.atan2(math.cos(inc_r) * math.sin(base_phase), math.cos(base_phase)))
            for s in range(37):
                uu = base_phase + (s / 36.0) * math.pi * 2.0
                tlat = round(math.degrees(math.asin(max(-1.0, min(1.0, math.sin(inc_r) * math.sin(uu))))), 2)
                tlon_raw = math.degrees(math.atan2(math.cos(inc_r) * math.sin(uu), math.cos(uu))) + lon_shift
                tlon = round(((tlon_raw + 180.0) % 360.0) - 180.0, 2)
                track.append([tlon, tlat])

            sats.append(
                {
                    "id": cfg["id"],
                    "name": cfg["name"],
                    "lat": round(lat, 3),
                    "lon": round(lon, 3),
                    "alt_km": alt_km,
                    "vel_kms": vel_kms,
                    "track": track,
                    "live": idx == 0 and iss_real is not None,
                }
            )
        return {"ok": True, "satellites": sats}

    async def get_flights(self, lat: float, lon: float, span_deg: float = 12.0) -> dict[str, Any]:
        span = max(2.0, min(18.0, float(span_deg)))
        lamin = max(-85.0, lat - span)
        lamax = min(85.0, lat + span)
        lomin = max(-180.0, lon - span)
        lomax = min(180.0, lon + span)
        key = f"{round(lat / 2) * 2}:{round(lon / 2) * 2}:{round(span / 2) * 2}"
        now = time.monotonic()
        cached = self._flights_cache.get(key)
        if cached and (now - cached["ts"] < 25.0):
            return {"ok": True, "cached": True, "count": len(cached["flights"]), "flights": cached["flights"]}

        flights: list[dict[str, Any]] = []
        try:
            async with httpx.AsyncClient(timeout=6.5) as client:
                r = await client.get(
                    _OPENSKY_URL,
                    params={
                        "lamin": round(lamin, 2),
                        "lomin": round(lomin, 2),
                        "lamax": round(lamax, 2),
                        "lomax": round(lomax, 2),
                    },
                )
                if r.status_code == 200:
                    states = r.json().get("states") or []
                    for st in states[:180]:
                        if not isinstance(st, list) or len(st) < 11:
                            continue
                        f_lon, f_lat = st[5], st[6]
                        if f_lat is None or f_lon is None:
                            continue
                        if st[8]:  # on_ground
                            continue
                        callsign = str(st[1] or st[0] or "UNK").strip()
                        alt_m = round(float(st[7] or st[13] or 0.0))
                        spd_kmh = round(float(st[9] or 0.0) * 3.6)
                        hdg = round(float(st[10] or 0.0), 1)
                        flights.append(
                            {
                                "icao": str(st[0] or ""),
                                "callsign": callsign,
                                "country": str(st[2] or ""),
                                "lat": round(float(f_lat), 4),
                                "lon": round(float(f_lon), 4),
                                "alt_m": alt_m,
                                "speed_kmh": spd_kmh,
                                "heading": hdg,
                            }
                        )
                    self._flights_cache[key] = {"ts": now, "flights": flights}
        except Exception:
            if cached:
                flights = cached["flights"]

        return {"ok": True, "count": len(flights), "flights": flights}

    async def get_weather_and_region(self, lat: float, lon: float) -> dict[str, Any]:
        q_lat = round(lat * 4.0) / 4.0
        q_lon = round(lon * 4.0) / 4.0
        key = f"{q_lat:.2f},{q_lon:.2f}"
        now = time.monotonic()
        cached = self._weather_cache.get(key)
        if cached and (now - cached["ts"] < 300.0):
            return cached["data"]

        place_name, country = self._nearest_city(lat, lon)
        weather: dict[str, Any] = {
            "region": place_name,
            "country": country,
            "lat": round(lat, 4),
            "lon": round(lon, 4),
            "temp_c": None,
            "temp_min_c": None,
            "temp_max_c": None,
            "humidity": None,
            "wind_kmh": None,
            "desc": "Telemetry Ready",
            "sunrise": "--:--",
            "sunset": "--:--",
            "utc_offset_s": 0,
            "tz_label": "UTC",
        }
        try:
            async with httpx.AsyncClient(timeout=2.8) as client:
                w_req = client.get(
                    _OPEN_METEO_URL,
                    params={
                        "latitude": round(lat, 4),
                        "longitude": round(lon, 4),
                        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code",
                        "daily": "temperature_2m_max,temperature_2m_min,sunrise,sunset",
                        "timezone": "auto",
                        "forecast_days": 1,
                    },
                )
                g_req = client.get(
                    _NOMINATIM_REV_URL,
                    params={"format": "jsonv2", "lat": round(lat, 4), "lon": round(lon, 4), "zoom": 8},
                    headers={"User-Agent": "JarvisDesktopHUD/3.0"},
                )
                w_resp, g_resp = await asyncio.gather(w_req, g_req, return_exceptions=True)

                if isinstance(w_resp, httpx.Response) and w_resp.status_code == 200:
                    wd = w_resp.json()
                    cur = wd.get("current") or {}
                    daily = wd.get("daily") or {}
                    off_s = int(wd.get("utc_offset_seconds") or 0)
                    hrs = off_s // 3600
                    mins = abs(off_s % 3600) // 60 if off_s >= 0 else abs(-off_s % 3600) // 60
                    sign = "+" if off_s >= 0 else "-"
                    weather.update(
                        {
                            "temp_c": cur.get("temperature_2m"),
                            "temp_min_c": (daily.get("temperature_2m_min") or [None])[0],
                            "temp_max_c": (daily.get("temperature_2m_max") or [None])[0],
                            "humidity": cur.get("relative_humidity_2m"),
                            "wind_kmh": cur.get("wind_speed_10m"),
                            "desc": _WMO_CODES.get(int(cur.get("weather_code") or 0), "Active"),
                            "sunrise": str((daily.get("sunrise") or ["--T--:--"])[0]).split("T")[-1][:5],
                            "sunset": str((daily.get("sunset") or ["--T--:--"])[0]).split("T")[-1][:5],
                            "utc_offset_s": off_s,
                            "tz_label": f"UTC{sign}{abs(hrs):02d}:{mins:02d}",
                        }
                    )
                if isinstance(g_resp, httpx.Response) and g_resp.status_code == 200:
                    addr = (g_resp.json() or {}).get("address") or {}
                    reg = addr.get("city") or addr.get("town") or addr.get("state") or addr.get("country")
                    ctry = addr.get("country") or country
                    if reg:
                        weather["region"] = str(reg)[:50]
                    if ctry:
                        weather["country"] = str(ctry)[:40]
        except Exception:
            pass

        self._weather_cache[key] = {"ts": now, "data": weather}
        return weather

    async def get_tile(self, style: str, z: int, x: int, y: int) -> tuple[bytes, str] | None:
        if style not in _TILE_TEMPLATES:
            return None
        if z < 0 or z > 18 or x < 0 or y < 0:
            return None
        max_idx = (1 << z) - 1
        if x > max_idx or y > max_idx:
            return None
        cache_key = f"{style}/{z}/{x}/{y}"
        if cache_key in self._tile_mem:
            self._tile_mem.move_to_end(cache_key)
            return self._tile_mem[cache_key]

        disk_path = TILE_CACHE_DIR / style / str(z) / str(x) / f"{y}.bin"
        if disk_path.exists() and disk_path.stat().st_size > 100:
            raw = disk_path.read_bytes()
            ctype = "image/jpeg" if raw[:3] == b"\xff\xd8\xff" else "image/png"
            self._remember_tile(cache_key, raw, ctype)
            return raw, ctype

        url = _TILE_TEMPLATES[style].format(z=z, x=x, y=y)
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                r = await client.get(url, headers={"User-Agent": "JarvisDesktopHUD/3.0"})
                if r.status_code != 200 or len(r.content) < 60 or len(r.content) > 512_000:
                    return None
                raw = r.content
                ctype = r.headers.get("content-type", "image/jpeg").split(";")[0].strip()
                if ctype not in ("image/jpeg", "image/png", "image/webp"):
                    ctype = "image/jpeg" if raw[:3] == b"\xff\xd8\xff" else "image/png"
                try:
                    disk_path.parent.mkdir(parents=True, exist_ok=True)
                    disk_path.write_bytes(raw)
                except Exception:
                    pass
                self._remember_tile(cache_key, raw, ctype)
                return raw, ctype
        except Exception:
            return None

    def _remember_tile(self, key: str, raw: bytes, ctype: str) -> None:
        self._tile_mem[key] = (raw, ctype)
        while len(self._tile_mem) > 420:
            self._tile_mem.popitem(last=False)
