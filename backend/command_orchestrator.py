"""Advanced Multi-Step Command Orchestrator: Browser Fullscreen, Direct YouTube Play, Media & Chained Execution."""

from __future__ import annotations

import asyncio
import html as _html
import re
import subprocess
import sys
import time
from typing import Any
import urllib.parse

import httpx

from backend.security import escape_applescript_str, validate_external_url

_VIDEO_ID_RE = re.compile(r'"videoId":"([A-Za-z0-9_-]{11})"')
_VIDEO_RENDERER_RE = re.compile(r'"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"')
_VIDEO_TITLE_RE = re.compile(r'"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})".{0,420}?"title":\{"runs":\[\{"text":"([^"]{1,160})"')
_PLAYLIST_META_RE = re.compile(
    r'"lockupMetadataViewModel":\{"title":\{"content":"([^"]{1,160})".{0,1800}?"playlistId":"([A-Za-z0-9_\-]{12,64})"',
    re.DOTALL,
)
_PLAYLIST_LEGACY_RE = re.compile(
    r'"playlistRenderer":\{"playlistId":"([A-Za-z0-9_\-]{12,64})","title":\{"simpleText":"([^"]{1,160})"',
)
_LAST_YT_RESULTS: list[dict[str, str]] = []
_LAST_YT_PLAYLISTS: list[dict[str, str]] = []
_LAST_YT_QUERY: str = ""
_YT_CACHE: dict[str, tuple[float, list[dict[str, str]]]] = {}
_YT_PL_CACHE: dict[str, tuple[float, list[dict[str, str]]]] = {}
_YT_HTTP: httpx.AsyncClient | None = None


def _get_yt_http() -> httpx.AsyncClient:
    global _YT_HTTP
    if _YT_HTTP is None or _YT_HTTP.is_closed:
        _YT_HTTP = httpx.AsyncClient(
            timeout=5.0,
            follow_redirects=False,
            limits=httpx.Limits(max_connections=6, max_keepalive_connections=3),
            headers={
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9",
            },
        )
    return _YT_HTTP

_ORDINALS: dict[str, int] = {
    "first": 1, "1st": 1, "pehla": 1, "pehle": 1, "pahla": 1,
    "second": 2, "2nd": 2, "doosra": 2, "dusra": 2, "doosri": 2, "dusri": 2,
    "third": 3, "3rd": 3, "teesra": 3, "tisra": 3, "teesri": 3,
    "fourth": 4, "4th": 4, "chautha": 4, "chauthi": 4,
    "fifth": 5, "5th": 5, "paanchva": 5, "panchva": 5,
    "sixth": 6, "6th": 6, "seventh": 7, "7th": 7, "eighth": 8, "8th": 8,
    "ninth": 9, "9th": 9, "tenth": 10, "10th": 10,
}
_BROWSER_ALIASES: dict[str, str] = {
    "chrome": "Google Chrome",
    "google chrome": "Google Chrome",
    "safari": "Safari",
    "brave": "Brave Browser",
    "arc": "Arc",
    "edge": "Microsoft Edge",
    "firefox": "Firefox",
}
_SITE_SHORTCUTS: dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "yt": "https://www.youtube.com",
    "github": "https://github.com",
    "chatgpt": "https://chatgpt.com",
    "gmail": "https://mail.google.com",
    "google": "https://www.google.com",
    "instagram": "https://www.instagram.com",
    "reddit": "https://www.reddit.com",
    "linkedin": "https://www.linkedin.com",
    "leetcode": "https://leetcode.com",
    "netflix": "https://www.netflix.com",
    "spotify web": "https://open.spotify.com",
    "wikipedia": "https://www.wikipedia.org",
    "colab": "https://colab.research.google.com",
    "kaggle": "https://www.kaggle.com",
    "hugging face": "https://huggingface.co",
    "huggingface": "https://huggingface.co",
    "twitter": "https://x.com",
    "x.com": "https://x.com",
    "whatsapp web": "https://web.whatsapp.com",
    "classroom": "https://classroom.google.com",
    "drive": "https://drive.google.com",
}

_SAFE_APP_RE = re.compile(r"^[A-Za-z0-9 ._+\-]{1,64}$")

_HINGLISH_REPLACEMENTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\b(?:kholo|khol\s+do|kholdo|open\s+karo|open\s+kardo|chalu\s+karo|chalu\s+kardo)\b", re.I), "open"),
    (re.compile(r"\b(?:uss?\s*mai|usme|us\s*me|iss?\s*mai|isme|uske\s+andar|in\s+that|in\s+it)\b", re.I), "in it"),
    (re.compile(r"\b(?:phir|fir|uske\s+baad|aur\s+phir|aur\s+fir)\b", re.I), " and then "),
    (re.compile(r"\b(?:bajao|baja\s+do|bajado|chalao|chala\s+do|play\s+karo|play\s+kardo|laga\s+do|lagao)\b", re.I), "play"),
    (re.compile(r"\b(?:gaana|gana|songs?)\b", re.I), "song"),
    (re.compile(r"\bfull\s*screen(?:\s+(?:karo|kardo|kar\s+do|pe|per|par|mein|mai))?\b", re.I), "full screen"),
    (re.compile(r"\b(?:awaz|awaaz|sound)\s*(?:badhao|badha\s+do|up|jyada|zyada)\b", re.I), "volume up"),
    (re.compile(r"\b(?:awaz|awaaz|sound)\s*(?:kam\s+karo|kam\s+kardo|down|neeche)\b", re.I), "volume down"),
    (re.compile(r"\b(?:aur)\b", re.I), " and "),
    (re.compile(r"\b(?:par|pe|per|mein|mai)\b", re.I), " on "),
]


def normalize_hinglish_command(text: str) -> str:
    """Normalize mixed Hinglish/English phrasing into clean English command clauses."""
    s = (text or "").strip()
    if not s:
        return ""
    for rx, repl in _HINGLISH_REPLACEMENTS:
        s = rx.sub(repl, s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _detect_browser(low: str) -> str | None:
    for alias, app_name in _BROWSER_ALIASES.items():
        if re.search(rf"\b{re.escape(alias)}\b", low):
            return app_name
    return None


def set_app_fullscreen_sync(app_name: str, enable: bool = True) -> dict[str, Any]:
    """Idempotently set an app window to native macOS full-screen mode (or exit it)."""
    clean_app = (app_name or "").strip()
    if clean_app and not _SAFE_APP_RE.fullmatch(clean_app):
        return {"ok": False, "error": "Invalid app name"}
    target = clean_app or "Google Chrome"
    esc_app = escape_applescript_str(target)
    want = "true" if enable else "false"
    # Open/focus app first if entering full screen
    if enable:
        subprocess.run(["open", "-a", target], capture_output=True, text=True, timeout=5)
    script = (
        f'tell application "{esc_app}" to activate\n'
        "delay 0.45\n"
        'tell application "System Events"\n'
        f'  repeat 6 times\n'
        f'    if exists process "{esc_app}" then\n'
        f'      if (count of windows of process "{esc_app}") > 0 then exit repeat\n'
        "    end if\n"
        "    delay 0.15\n"
        "  end repeat\n"
        f'  tell process "{esc_app}"\n'
        '    set frontmost to true\n'
        '    if (count of windows) > 0 then\n'
        '      try\n'
        '        set curFS to value of attribute "AXFullScreen" of window 1\n'
        f'        if curFS is not {want} then\n'
        f'          set value of attribute "AXFullScreen" of window 1 to {want}\n'
        '        end if\n'
        '        return "ax_ok"\n'
        '      on error\n'
        '        keystroke "f" using {control down, command down}\n'
        '        return "key_fallback"\n'
        '      end try\n'
        '    else\n'
        '      keystroke "f" using {control down, command down}\n'
        '      return "key_nowin"\n'
        '    end if\n'
        '  end tell\n'
        'end tell'
    )
    try:
        proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=8)
        return {
            "ok": proc.returncode == 0,
            "app": target,
            "fullscreen": enable,
            "method": (proc.stdout or "").strip(),
            "stderr": (proc.stderr or "").strip()[:200],
        }
    except Exception as exc:
        return {"ok": False, "app": target, "error": str(exc)[:180]}


def open_url_in_browser_sync(url: str, browser: str = "Google Chrome", fullscreen: bool = False, server_port: int = 8765) -> dict[str, Any]:
    """Safely open a validated HTTP/HTTPS URL inside a specific browser, optionally full-screen."""
    ok_u, clean_u_or_err = validate_external_url(url, server_port=server_port)
    if not ok_u:
        return {"ok": False, "error": clean_u_or_err}
    b_name = browser if _SAFE_APP_RE.fullmatch(browser or "") else "Google Chrome"
    if sys.platform == "win32":
        from backend.platform_win import open_url_in_browser

        return open_url_in_browser(clean_u_or_err, browser=b_name, fullscreen=fullscreen)
    try:
        proc = subprocess.run(["open", "-a", b_name, clean_u_or_err], capture_output=True, text=True, timeout=6)
        if proc.returncode != 0:
            # Fallback to default browser if named browser not installed
            proc = subprocess.run(["open", clean_u_or_err], capture_output=True, text=True, timeout=5)
        fs_res = None
        if fullscreen and proc.returncode == 0:
            fs_res = set_app_fullscreen_sync(b_name, enable=True)
        return {
            "ok": proc.returncode == 0,
            "browser": b_name,
            "url": clean_u_or_err,
            "fullscreen": bool(fs_res and fs_res.get("ok")) if fullscreen else False,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:180]}


def parse_ordinal_index(text: str) -> int | None:
    """Return 1-based ordinal index from phrases like 'second song', '2nd video', 'dusra gaana', 'result 3'."""
    low = (text or "").lower()
    for word, idx in _ORDINALS.items():
        if re.search(rf"\b{re.escape(word)}\b", low):
            return idx
    m_num = re.search(r"\b(?:number|no\.?|result|song|video|item|option|link)\s*(\d{1,2})\b", low)
    if m_num:
        n = int(m_num.group(1))
        if 1 <= n <= 10:
            return n
    return None


def get_chrome_active_url_sync(browser: str = "Google Chrome") -> str:
    """Read the active tab URL from Google Chrome / Safari / Brave / Arc cleanly."""
    b_name = browser if _SAFE_APP_RE.fullmatch(browser or "") else "Google Chrome"
    esc_b = escape_applescript_str(b_name)
    prop = "URL of current tab of front window" if "safari" in b_name.lower() else "URL of active tab of front window"
    script = (
        f'if application "{esc_b}" is running then\n'
        f'  tell application "{esc_b}"\n'
        f'    if (count of windows) > 0 then return {prop}\n'
        "  end tell\n"
        "end if\n"
        'return ""'
    )
    try:
        proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=2.5)
        return (proc.stdout or "").strip() if proc.returncode == 0 else ""
    except Exception:
        return ""


async def resolve_youtube_results(query: str, limit: int = 8) -> list[dict[str, str]]:
    """Fetch ordered real YouTube video results and cache them for ordinal follow-ups ('play the 2nd song')."""
    global _LAST_YT_RESULTS, _LAST_YT_QUERY
    q = (query or "").strip()[:140]
    if not q:
        return []
    key = q.lower()
    cached = _YT_CACHE.get(key)
    if cached and (time.monotonic() - cached[0]) < 90.0:
        _LAST_YT_RESULTS = list(cached[1])
        _LAST_YT_QUERY = q
        return list(cached[1])[:limit]
    search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}"
    results: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    try:
        r = await _get_yt_http().get(search_url)
        r.raise_for_status()
        body = r.text[:2_500_000]
        for m in _VIDEO_TITLE_RE.finditer(body):
            vid = m.group(1)
            if vid in seen_ids:
                continue
            seen_ids.add(vid)
            title = _html.unescape(m.group(2)).encode("utf-8", "ignore").decode("utf-8", "ignore")
            results.append(
                {
                    "url": f"https://www.youtube.com/watch?v={vid}&autoplay=1",
                    "title": title,
                    "video_id": vid,
                }
            )
            if len(results) >= limit:
                break
        if not results:
            for m in _VIDEO_RENDERER_RE.finditer(body):
                vid = m.group(1)
                if vid in seen_ids:
                    continue
                seen_ids.add(vid)
                results.append(
                    {
                        "url": f"https://www.youtube.com/watch?v={vid}&autoplay=1",
                        "title": q,
                        "video_id": vid,
                    }
                )
                if len(results) >= limit:
                    break
    except Exception:
        pass
    if results:
        _YT_CACHE[key] = (time.monotonic(), list(results))
        _LAST_YT_RESULTS = results
        _LAST_YT_QUERY = q
    return results


async def resolve_youtube_playlists(query: str, limit: int = 8) -> list[dict[str, str]]:
    """Fetch real ordered YouTube playlists (supports modern lockupMetadataViewModel + legacy playlistRenderer)."""
    global _LAST_YT_PLAYLISTS
    q = (query or "").strip()[:140]
    if not q:
        return []
    key = q.lower()
    cached = _YT_PL_CACHE.get(key)
    if cached and (time.monotonic() - cached[0]) < 90.0:
        _LAST_YT_PLAYLISTS = list(cached[1])
        return list(cached[1])[:limit]
    search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}&sp=EgIQAw%253D%253D"
    playlists: list[dict[str, str]] = []
    seen: set[str] = set()
    try:
        r = await _get_yt_http().get(search_url)
        r.raise_for_status()
        body = r.text[:2_500_000]
        for m in _PLAYLIST_META_RE.finditer(body):
            title_raw, pid = m.group(1), m.group(2)
            if pid in seen:
                continue
            seen.add(pid)
            title = _html.unescape(title_raw).encode("utf-8", "ignore").decode("utf-8", "ignore")
            playlists.append(
                {
                    "playlist_id": pid,
                    "title": title,
                    "url": f"https://www.youtube.com/playlist?list={pid}",
                }
            )
            if len(playlists) >= limit:
                break
        if not playlists:
            for m in _PLAYLIST_LEGACY_RE.finditer(body):
                pid, title_raw = m.group(1), m.group(2)
                if pid in seen:
                    continue
                seen.add(pid)
                title = _html.unescape(title_raw).encode("utf-8", "ignore").decode("utf-8", "ignore")
                playlists.append(
                    {
                        "playlist_id": pid,
                        "title": title,
                        "url": f"https://www.youtube.com/playlist?list={pid}",
                    }
                )
                if len(playlists) >= limit:
                    break
    except Exception:
        pass
    if playlists:
        _YT_PL_CACHE[key] = (time.monotonic(), list(playlists))
        _LAST_YT_PLAYLISTS = playlists
    return playlists


async def open_youtube_playlist(
    query: str = "",
    index_1based: int = 1,
    browser: str = "Google Chrome",
    fullscreen: bool = False,
    server_port: int = 8765,
) -> dict[str, Any]:
    """Open a matching or N-th YouTube playlist directly in Chrome (falls back to Vision OCR click if on screen)."""
    idx = max(1, min(10, int(index_1based)))
    q = (query or "").strip()
    if q:
        await resolve_youtube_playlists(q, limit=max(8, idx))
    else:
        active_url = await asyncio.to_thread(get_chrome_active_url_sync, browser)
        if "youtube.com/results" in active_url and "search_query=" in active_url:
            parsed = urllib.parse.parse_qs(urllib.parse.urlparse(active_url).query)
            q_live = (parsed.get("search_query") or [""])[0].strip()
            if q_live:
                await resolve_youtube_playlists(q_live, limit=max(8, idx))
    if not _LAST_YT_PLAYLISTS:
        return {
            "ok": False,
            "need_ax_fallback": True,
            "reply": "No YouTube playlist URL cached yet — scanning your screen directly with Vision OCR.",
            "action": "youtube:playlist_ocr_fallback",
        }
    pick_idx = min(len(_LAST_YT_PLAYLISTS), idx) - 1
    chosen = _LAST_YT_PLAYLISTS[pick_idx]
    res = await asyncio.to_thread(open_url_in_browser_sync, chosen["url"], browser, fullscreen, server_port)
    if res.get("ok"):
        fs_txt = " in full screen" if fullscreen else ""
        return {
            **res,
            "playlist_id": chosen["playlist_id"],
            "playlist_title": chosen["title"],
            "reply": f"Opened playlist '{chosen['title']}' in {browser}{fs_txt}, sir.",
            "action": "youtube:playlist",
        }
    return {**res, "reply": f"Could not open playlist: {res.get('error', 'failed')}"}


async def resolve_youtube_video(query: str) -> dict[str, str]:
    """Resolve the top YouTube watch URL + title from YouTube search HTML (hardcoded safe domain)."""
    q = (query or "").strip()[:140]
    search_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}"
    if not q:
        return {"url": "https://www.youtube.com", "title": "YouTube", "video_id": ""}
    results = await resolve_youtube_results(q, limit=8)
    if results:
        return results[0]
    return {"url": search_url, "title": q, "video_id": ""}


async def play_ordinal_youtube_video(index_1based: int, browser: str = "Google Chrome", fullscreen: bool = False, server_port: int = 8765) -> dict[str, Any]:
    """Play the N-th song/video from the active Chrome YouTube search page or last cached YouTube query."""
    idx = max(1, min(10, int(index_1based)))
    active_url = await asyncio.to_thread(get_chrome_active_url_sync, browser)
    if "youtube.com/results" in active_url and "search_query=" in active_url:
        parsed = urllib.parse.parse_qs(urllib.parse.urlparse(active_url).query)
        q_live = (parsed.get("search_query") or [""])[0].strip()
        if q_live:
            await resolve_youtube_results(q_live, limit=max(8, idx))
    if not _LAST_YT_RESULTS:
        return {
            "ok": False,
            "need_ax_fallback": True,
            "reply": "No recent YouTube search results cached yet — inspecting your screen directly.",
            "action": "youtube:nth_miss",
        }
    if idx > len(_LAST_YT_RESULTS):
        idx = len(_LAST_YT_RESULTS)
    chosen = _LAST_YT_RESULTS[idx - 1]
    res = await asyncio.to_thread(open_url_in_browser_sync, chosen["url"], browser, fullscreen, server_port)
    if res.get("ok"):
        suffix = {1: "1st", 2: "2nd", 3: "3rd"}.get(idx, f"{idx}th")
        fs_txt = " in full screen" if fullscreen else ""
        return {
            **res,
            "video_id": chosen["video_id"],
            "video_title": chosen["title"],
            "index": idx,
            "reply": f"Playing the {suffix} result: '{chosen['title']}' in {browser}{fs_txt}, sir.",
            "action": "youtube:play_nth",
        }
    return {**res, "reply": f"Could not open the selected YouTube song: {res.get('error', 'failed')}"}


def browser_tab_or_key_sync(action: str, browser: str = "Google Chrome") -> dict[str, Any]:
    """Execute safe browser window/tab/media shortcuts cleanly inside the active or named browser."""
    esc_b = escape_applescript_str(browser if _SAFE_APP_RE.fullmatch(browser or "") else "Google Chrome")
    key_map = {
        "new_tab": 'keystroke "t" using {command down}',
        "close_tab": 'keystroke "w" using {command down}',
        "reopen_tab": 'keystroke "t" using {command down, shift down}',
        "reload": 'keystroke "r" using {command down}',
        "next_tab": 'key code 48 using {control down}',
        "prev_tab": 'key code 48 using {control down, shift down}',
        "play_pause_video": 'key code 49',
        "next_video": 'keystroke "N" using {shift down}',
        "prev_video": 'keystroke "P" using {shift down}',
        "mute_video": 'keystroke "m"',
        "fullscreen_video": 'keystroke "f"',
        "back": 'keystroke "[" using {command down}',
        "forward": 'keystroke "]" using {command down}',
    }
    if action not in key_map:
        return {"ok": False, "error": f"Unknown browser action: {action}"}
    script = (
        f'tell application "{esc_b}" to activate\n'
        "delay 0.2\n"
        f'tell application "System Events" to {key_map[action]}\n'
    )
    try:
        proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=4)
        return {"ok": proc.returncode == 0, "action": action, "browser": browser}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:180]}


def extract_youtube_song_query(text: str) -> str | None:
    """Extract song/video query cleanly from English, Hinglish, or translated Hindi voice commands."""
    raw = normalize_hinglish_command(text)
    low = raw.lower()
    if "play" not in low:
        return None
    # Patterns:
    # "play <song> on youtube ..." / "on youtube play <song>" / "open youtube and play <song>"
    patterns = [
        r"\bplay\s+(?:the\s+)?(?:song\s+)?(.+?)\s+(?:on|in)\s+(?:youtube|yt)\b",
        r"\b(?:youtube|yt)(?:\s+and|\s+then|,)?\s+play\s+(?:the\s+)?(?:song\s+)?(?:this\s+song\s+)?(.+?)(?:\s+(?:on|in)\s+(?:chrome|safari|brave|arc|full\s*screen|fullscreen))?$",
        r"\bplay\s+(?:the\s+)?(?:song\s+)?(.+?)(?:\s+(?:on|in)\s+(?:youtube|yt|chrome|safari|full\s*screen|fullscreen))?$",
        r"\b(?:youtube|yt)\s+(?:on|in)\s+((?:(?!\band\b).){2,80}?)\s+(?:song\s+)?play\b",
    ]
    wants_yt = any(k in low for k in ("youtube", "yt", "video"))
    wants_spotify = "spotify" in low
    if wants_spotify and not wants_yt:
        return None
    if not wants_yt and not re.search(r"\bplay\s+(?:song|music|track)\b", low):
        # Don't steal generic "play pause" or "play/pause" media toggles
        return None
    for pat in patterns:
        m = re.search(pat, raw, flags=re.IGNORECASE)
        if m:
            q = m.group(1).strip(" ,.!?\"'")
            q = re.sub(r"\b(?:on|in)\s+(?:it|chrome|google chrome|safari|youtube|yt|full\s*screen|fullscreen)\b", "", q, flags=re.I).strip(" ,.!?")
            q = re.sub(r"^(?:the|this|a|that|song|video|music)\s+", "", q, flags=re.I).strip()
            q = re.sub(r"\s+song$", "", q, flags=re.I).strip()
            if q and q.lower() not in ("pause", "resume", "music", "song", "video", "youtube", "it", "this"):
                return q
    return None


def parse_compound_browser_plan(raw_text: str) -> dict[str, Any] | None:
    """Parse chained browser + fullscreen + YouTube/site + song playback intents deterministically."""
    norm = normalize_hinglish_command(raw_text)
    low = norm.lower()
    if not low:
        return None

    # Exclude unrelated domains (coding solve, holodesk, email, mic/cam)
    if any(b in low for b in ("solve ", "holodesk", "palm shield", "laser harp", "neuro brain", "email", "mail ", "mic ", "camera", "webcam", "remind me", "add task", "habit", "journal")):
        return None

    browser = _detect_browser(low)
    wants_fs_on = bool(re.search(r"\b(?:full\s*screen|fullscreen|maximize|maximise)\b", low)) and not bool(
        re.search(r"\b(?:exit|leave|close|off|disable)\s+(?:full\s*screen|fullscreen)\b", low)
    )
    wants_fs_off = bool(re.search(r"\b(?:exit|leave|off|disable|normal\s+size)\s+(?:full\s*screen|fullscreen)\b", low))
    wants_yt = bool(re.search(r"\b(?:youtube|yt)\b", low))
    song_q = extract_youtube_song_query(norm)

    # Check Spotify play request
    m_spot = re.search(r"\bplay\s+(.+?)\s+on\s+spotify\b", norm, flags=re.I)
    if m_spot and not wants_yt:
        return {"kind": "spotify_play", "query": m_spot.group(1).strip(" ,.!?\"'")}

    # YouTube Playlist selection / click ("open playlist <name>", "play the second playlist", "click on playlist", "dusri playlist chalao")
    if "playlist" in low or "mix" in low:
        p_ord = parse_ordinal_index(low)
        m_pl_name = re.search(
            r"\b(?:open|play|click(?:\s+on)?|select|start)\s+(?:the\s+)?(?:youtube\s+)?playlist\s+(?:called\s+|named\s+)?(.+?)(?:\s+(?:on|in)\s+(?:youtube|yt|chrome|safari|full\s*screen|fullscreen))?$",
            norm,
            flags=re.I,
        )
        m_pl_pre = re.search(
            r"\b(?:open|play|click(?:\s+on)?|select|start)\s+(?:the\s+)?(.+?)\s+playlist(?:\s+(?:on|in)\s+(?:youtube|yt|chrome|safari|full\s*screen|fullscreen))?$",
            norm,
            flags=re.I,
        )
        pl_q = ""
        if m_pl_name:
            pl_q = m_pl_name.group(1).strip(" ,.!?\"'")
        elif m_pl_pre:
            cand = m_pl_pre.group(1).strip(" ,.!?\"'")
            if not parse_ordinal_index(cand) and cand.lower() not in ("this", "that", "a", "my", "the", "on", "in", "at", "per", "par", "pe", "ko", "youtube", "yt", "first", "second", "third"):
                pl_q = cand
        if re.search(r"\b(?:click|tap|select)\b", low) and p_ord is None and not pl_q:
            # Generic "click on playlist" -> scan live screen directly with Vision OCR!
            return {"kind": "ocr_playlist_click", "browser": browser or "Google Chrome", "index": 1}
        if p_ord is not None and not pl_q:
            return {
                "kind": "youtube_playlist",
                "browser": browser or "Google Chrome",
                "query": "",
                "index": p_ord,
                "fullscreen": wants_fs_on,
            }
        if pl_q:
            return {
                "kind": "youtube_playlist",
                "browser": browser or "Google Chrome",
                "query": pl_q,
                "index": 1,
                "fullscreen": wants_fs_on,
            }

    # Ordinal selection ("play the second song", "2nd video play karo", "click the 3rd result", "dusra gaana bajao")
    ord_idx = parse_ordinal_index(low)
    if ord_idx is not None and re.search(r"\b(?:song|video|track|music|result|link|wala|play|playlist)\b", low):
        return {
            "kind": "youtube_play_nth",
            "browser": browser or "Google Chrome",
            "index": ord_idx,
            "fullscreen": wants_fs_on,
        }

    # Explicit YouTube search (caches ordered results so "play the second song" works next!)
    m_yt_search = re.search(r"\b(?:search\s+(?:for\s+)?)(.+?)\s+(?:on|in)\s+(?:youtube|yt)\b", norm, flags=re.I)
    if m_yt_search:
        return {
            "kind": "youtube_search",
            "browser": browser or "Google Chrome",
            "query": m_yt_search.group(1).strip(" ,.!?"),
            "fullscreen": wants_fs_on,
        }

    # Next / skip video on YouTube
    if any(p in low for p in ("next video", "next song", "skip song", "skip video", "agla gaana", "agla song")):
        return {"kind": "browser_key", "browser": browser or "Google Chrome", "action": "next_video"}

    if any(p in low for p in ("previous video", "previous song", "prev song", "pichla gaana", "pichla song")):
        return {"kind": "browser_key", "browser": browser or "Google Chrome", "action": "prev_video"}

    # Check Google search in browser
    m_goog = re.search(r"\b(?:search\s+(?:for\s+)?|google\s+)(.+?)(?:\s+on\s+(?:google|chrome|safari|browser))?$", norm, flags=re.I)
    if m_goog and ("google" in low or "search " in low) and not wants_yt and not any(k in low for k in ("arxiv", "news", "memory", "remember", "file")):
        q = m_goog.group(1).strip(" ,.!?")
        q = re.sub(r"\s+(?:on|in)\s+(?:google|chrome|safari|browser|full\s*screen|fullscreen)$", "", q, flags=re.I).strip()
        if q and len(q) >= 2 and "search arxiv" not in low:
            return {
                "kind": "open_url",
                "browser": browser or "Google Chrome",
                "url": f"https://www.google.com/search?q={urllib.parse.quote_plus(q)}",
                "label": f"Google search for '{q}'",
                "fullscreen": wants_fs_on,
            }

    # Direct YouTube song play (with optional browser + optional fullscreen)
    if song_q:
        return {
            "kind": "youtube_play",
            "browser": browser or "Google Chrome",
            "query": song_q,
            "fullscreen": wants_fs_on,
        }

    # Exit full screen
    if wants_fs_off:
        return {"kind": "fullscreen", "browser": browser or "Google Chrome", "enable": False}

    # Open named website shortcut (optionally in Chrome/Safari + fullscreen)
    if any(v in low for v in ("open ", "go to ", "launch ", "navigate to ", "load ")):
        for site_key, site_url in _SITE_SHORTCUTS.items():
            if re.search(rf"\b{re.escape(site_key)}\b", low):
                return {
                    "kind": "open_url",
                    "browser": browser or "Google Chrome",
                    "url": site_url,
                    "label": site_key.title(),
                    "fullscreen": wants_fs_on,
                }

    # Pure browser fullscreen (e.g. "chrome on full screen", "open chrome in full screen", "make safari fullscreen")
    if wants_fs_on and (browser or "window" in low or "screen" in low):
        return {"kind": "fullscreen", "browser": browser or "Google Chrome", "enable": True}

    # Browser tab / video control shortcuts
    tab_cmds = [
        (("new tab", "open tab"), "new_tab"),
        (("close tab", "band tab"), "close_tab"),
        (("reopen tab", "restore tab", "undo close tab"), "reopen_tab"),
        (("reload page", "refresh page", "refresh tab"), "reload"),
        (("next tab", "switch tab"), "next_tab"),
        (("previous tab", "prev tab"), "prev_tab"),
        (("pause video", "pause youtube", "resume video", "resume youtube"), "play_pause_video"),
        (("mute video", "mute youtube", "unmute video"), "mute_video"),
        (("full screen video", "video fullscreen"), "fullscreen_video"),
        (("go back", "previous page", "browser back", "piche jao"), "back"),
        (("go forward", "next page", "browser forward", "aage jao"), "forward"),
    ]
    for phrases, act_key in tab_cmds:
        if any(p in low for p in phrases):
            return {"kind": "browser_key", "browser": browser or "Google Chrome", "action": act_key}

    return None


async def execute_browser_plan(plan: dict[str, Any], server_port: int = 8765) -> dict[str, Any]:
    """Execute a structured compound browser/YouTube/media plan with real macOS actions."""
    kind = plan.get("kind", "")
    browser = str(plan.get("browser") or "Google Chrome")
    fs = bool(plan.get("fullscreen"))

    if kind == "youtube_playlist":
        return await open_youtube_playlist(
            query=str(plan.get("query") or ""),
            index_1based=int(plan.get("index") or 1),
            browser=browser,
            fullscreen=fs,
            server_port=server_port,
        )

    if kind == "ocr_playlist_click":
        return {
            "ok": False,
            "need_ax_fallback": True,
            "reply": "Scanning your screen for the playlist directly.",
            "action": "youtube:playlist_ocr_fallback",
        }

    if kind == "youtube_play_nth":
        return await play_ordinal_youtube_video(int(plan.get("index") or 2), browser=browser, fullscreen=fs, server_port=server_port)

    if kind == "youtube_search":
        q = str(plan.get("query") or "").strip()
        await resolve_youtube_results(q, limit=8)
        s_url = f"https://www.youtube.com/results?search_query={urllib.parse.quote_plus(q)}"
        res = await asyncio.to_thread(open_url_in_browser_sync, s_url, browser, fs, server_port)
        if res.get("ok"):
            return {**res, "reply": f"Opened YouTube search for '{q}' in {browser}, sir. Say 'play the second song' anytime.", "action": "youtube:search"}
        return {**res, "reply": f"Could not search YouTube: {res.get('error', 'failed')}"}

    if kind == "youtube_play":
        q = str(plan.get("query") or "").strip()
        vid = await resolve_youtube_video(q)
        res = await asyncio.to_thread(open_url_in_browser_sync, vid["url"], browser, fs, server_port)
        if res.get("ok"):
            fs_txt = " in full screen" if fs else ""
            title = vid.get("title") or q
            mode_txt = f"playing '{title}'" if vid.get("video_id") else f"showing YouTube results for '{q}'"
            return {
                **res,
                "video_title": title,
                "reply": f"Opening {browser}{fs_txt} and {mode_txt} on YouTube, sir.",
                "action": "youtube:play",
            }
        return {**res, "reply": f"Could not open YouTube in {browser}: {res.get('error', 'failed')}"}

    if kind == "spotify_play":
        q = str(plan.get("query") or "").strip()
        uri = f"spotify:search:{urllib.parse.quote(q)}"
        try:
            subprocess.run(["open", uri], check=True, timeout=5)
            return {"ok": True, "reply": f"Opening '{q}' in Spotify, sir.", "action": "spotify:search"}
        except Exception as exc:
            return {"ok": False, "reply": f"Could not open Spotify: {exc}", "action": "spotify:error"}

    if kind == "open_url":
        url = str(plan.get("url") or "")
        lbl = str(plan.get("label") or url)
        res = await asyncio.to_thread(open_url_in_browser_sync, url, browser, fs, server_port)
        if res.get("ok"):
            fs_txt = " in full screen" if fs else ""
            return {**res, "reply": f"Opened {lbl} in {browser}{fs_txt}, sir.", "action": "browser:open_url"}
        return {**res, "reply": f"Blocked or failed to open {lbl}: {res.get('error', 'invalid URL')}"}

    if kind == "fullscreen":
        enable = bool(plan.get("enable", True))
        res = await asyncio.to_thread(set_app_fullscreen_sync, browser, enable)
        state = "full screen" if enable else "windowed mode"
        return {
            **res,
            "reply": f"Switched {browser} to {state}, sir." if res.get("ok") else f"Could not toggle full screen for {browser}.",
            "action": "browser:fullscreen" if enable else "browser:exit_fullscreen",
        }

    if kind == "browser_key":
        act = str(plan.get("action") or "")
        res = await asyncio.to_thread(browser_tab_or_key_sync, act, browser)
        label = act.replace("_", " ")
        return {
            **res,
            "reply": f"Executed {label} in {browser}, sir." if res.get("ok") else f"Could not execute {label}.",
            "action": f"browser:{act}",
        }

    return {"ok": False, "reply": "Unsupported browser command, sir.", "action": "browser:unknown"}


def split_compound_clauses(raw_text: str) -> list[str]:
    """Split safe multi-step commands like 'open terminal and set volume to 40' into ordered clauses."""
    norm = normalize_hinglish_command(raw_text)
    low = norm.lower()
    if any(skip in low for skip in ("mic and cam", "cam and mic", "between ", "remind me", "remember ", "add task", "solve ", "email", "pick ", "choose ", "youtube", "full screen")):
        return []
    parts = [p.strip(" ,.") for p in re.split(r"\b(?:and then|then|after that)\b|,\s*(?:and\s+)?|\band\b", norm, flags=re.I) if p.strip(" ,.")]
    if not (2 <= len(parts) <= 4):
        return []
    # Only split when EVERY clause starts with a clear imperative action verb
    action_re = re.compile(r"^(?:open|launch|start|set|turn|switch|mute|unmute|volume|increase|decrease|lower|raise|pause|play|show|close|take)\b", re.I)
    if not all(action_re.search(p) for p in parts):
        return []
    return parts
