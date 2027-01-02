"""Native Windows OS adapter (Win32 ctypes + PowerShell fallbacks, zero mandatory extra deps)."""

from __future__ import annotations

import base64
import ctypes
from pathlib import Path
import re
import subprocess
import sys
import time
from typing import Any
import webbrowser

IS_WIN = sys.platform == "win32"
IS_MAC = sys.platform == "darwin"

# Win32 Virtual-Key & Mouse Constants
VK_BACK = 0x08
VK_RETURN = 0x0D
VK_SHIFT = 0x10
VK_CONTROL = 0x11
VK_MENU = 0x12
VK_ESCAPE = 0x1B
VK_SPACE = 0x20
VK_LEFT = 0x25
VK_UP = 0x26
VK_RIGHT = 0x27
VK_DOWN = 0x28
VK_F11 = 0x7A
VK_LWIN = 0x5B
VK_MEDIA_PLAY_PAUSE = 0xB3
VK_VOLUME_MUTE = 0xAD
VK_VOLUME_DOWN = 0xAE
VK_VOLUME_UP = 0xAF

_MOUSEEVENTF_MOVE = 0x0001
_MOUSEEVENTF_LEFTDOWN = 0x0002
_MOUSEEVENTF_LEFTUP = 0x0004
_MOUSEEVENTF_RIGHTDOWN = 0x0008
_MOUSEEVENTF_RIGHTUP = 0x0010
_MOUSEEVENTF_WHEEL = 0x0800
_MOUSEEVENTF_HWHEEL = 0x1000
_KEYEVENTF_KEYUP = 0x0002
_KEYEVENTF_UNICODE = 0x0004
_INPUT_KEYBOARD = 1


def _ps_quote(raw: str) -> str:
    clean = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", raw or "")
    return "'" + clean.replace("'", "''") + "'"


def _run_ps(script: str, timeout: float = 5.0, input_text: str | None = None) -> subprocess.CompletedProcess[str]:
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    return subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        input=input_text,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def get_display_bounds() -> tuple[float, float, float, float]:
    if not IS_WIN:
        return (0.0, 0.0, 1440.0, 900.0)
    try:
        user32 = ctypes.windll.user32
        return (0.0, 0.0, float(user32.GetSystemMetrics(0)), float(user32.GetSystemMetrics(1)))
    except Exception:
        return (0.0, 0.0, 1920.0, 1080.0)


def get_foreground_app() -> str:
    """Return active foreground window title or process name on Windows."""
    if not IS_WIN:
        return "Jarvis"
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return "Desktop"
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value:
            import psutil

            return psutil.Process(pid.value).name().replace(".exe", "")
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            return buf.value.strip() or "Desktop"
    except Exception:
        pass
    return "Desktop"


def list_visible_apps() -> list[dict[str, Any]]:
    """List visible top-level desktop windows on Windows (no extra dependencies)."""
    if not IS_WIN:
        return []
    items: list[dict[str, Any]] = []
    seen: set[tuple[int, str]] = set()
    try:
        import psutil

        user32 = ctypes.windll.user32
        enum_proc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def _cb(hwnd: int, _lparam: int) -> bool:
            if not user32.IsWindowVisible(hwnd):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            title = buf.value.strip()
            if not title:
                return True
            pid = ctypes.c_ulong(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            app_name = title
            if pid.value:
                try:
                    app_name = psutil.Process(pid.value).name().replace(".exe", "")
                except Exception:
                    pass
            key = (int(pid.value or 0), title)
            if key in seen:
                return True
            seen.add(key)
            items.append({"name": app_name, "pid": int(pid.value or 0), "windows": [title]})
            return True

        user32.EnumWindows(enum_proc(_cb), 0)
    except Exception:
        pass
    return items[:40]


def read_clipboard() -> str:
    if not IS_WIN:
        return ""
    try:
        proc = _run_ps("Get-Clipboard -Raw", timeout=2.0)
        return (proc.stdout or "").strip() if proc.returncode == 0 else ""
    except Exception:
        return ""


def write_clipboard(text: str) -> bool:
    if not IS_WIN:
        return False
    try:
        proc = _run_ps("$input | Set-Clipboard", timeout=2.5, input_text=text)
        return proc.returncode == 0
    except Exception:
        return False


def speak_windows_sapi(text: str, rate: int = 0) -> bool:
    """Speak text using built-in Windows SAPI SpeechSynthesizer (zero extra dependencies)."""
    if not IS_WIN or not text.strip():
        return False
    safe_text = text.strip()[:1200]
    safe_rate = max(-5, min(5, int(rate)))
    script = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$s.Rate = {safe_rate}; "
        f"$s.Speak({_ps_quote(safe_text)})"
    )
    try:
        proc = _run_ps(script, timeout=30.0)
        return proc.returncode == 0
    except Exception:
        return False


def capture_screen_to_file(out_path: Path) -> tuple[bool, str]:
    """Capture primary Windows display into out_path via mss, Pillow, or System.Drawing."""
    if not IS_WIN:
        return (False, "Not on Windows")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        import mss  # type: ignore

        with mss.mss() as sct:
            sct.shot(output=str(out_path))
        if out_path.exists() and out_path.stat().st_size > 100:
            return (True, str(out_path))
    except Exception:
        pass
    try:
        from PIL import ImageGrab  # type: ignore

        img = ImageGrab.grab()
        img.save(str(out_path))
        if out_path.exists() and out_path.stat().st_size > 100:
            return (True, str(out_path))
    except Exception:
        pass
    script = (
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; "
        "$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "
        "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height; "
        "$g = [System.Drawing.Graphics]::FromImage($bmp); "
        "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); "
        f"$bmp.Save({_ps_quote(str(out_path))}, [System.Drawing.Imaging.ImageFormat]::Png); "
        "$g.Dispose(); $bmp.Dispose()"
    )
    try:
        proc = _run_ps(script, timeout=8.0)
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 100:
            return (True, str(out_path))
        return (False, proc.stderr.strip() or "Windows screenshot failed")
    except Exception as exc:
        return (False, str(exc))


def open_url_in_browser(url: str, browser: str = "chrome", fullscreen: bool = False) -> dict[str, Any]:
    """Open a pre-validated HTTP/HTTPS URL on Windows, optionally pressing F11 for fullscreen."""
    if not IS_WIN:
        return {"ok": False, "error": "Not on Windows"}
    u = (url or "").strip()
    if not u or u.startswith("-") or not u.lower().startswith(("http://", "https://")) or re.search(r"[\s\x00-\x1f\x7f]", u):
        return {"ok": False, "error": "Rejected unsafe URL"}
    url = u
    b_low = (browser or "").lower()
    opened = False
    if "chrome" in b_low:
        candidates = [
            Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
            Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        ]
        for exe in candidates:
            if exe.exists():
                args = [str(exe)]
                if fullscreen:
                    args.append("--start-fullscreen")
                args.append(url)
                subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                opened = True
                break
    elif "edge" in b_low:
        try:
            args = ["msedge"]
            if fullscreen:
                args.append("--start-fullscreen")
            args.append(url)
            subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            opened = True
        except Exception:
            pass
    if not opened:
        webbrowser.open(url)
        if fullscreen:
            time.sleep(1.0)
            tap_vk(VK_F11)
    return {"ok": True, "url": url, "browser": browser, "fullscreen": fullscreen}


def _send_vk(vk: int, key_up: bool = False) -> None:
    flags = _KEYEVENTF_KEYUP if key_up else 0
    ctypes.windll.user32.keybd_event(int(vk), 0, flags, 0)


def tap_vk(vk: int) -> None:
    if not IS_WIN:
        return
    try:
        _send_vk(vk, False)
        time.sleep(0.02)
        _send_vk(vk, True)
    except Exception:
        pass


def send_hotkey(*vks: int) -> None:
    if not IS_WIN or not vks:
        return
    try:
        for vk in vks:
            _send_vk(vk, False)
        time.sleep(0.02)
        for vk in reversed(vks):
            _send_vk(vk, True)
    except Exception:
        pass


def send_unicode_text(text: str) -> None:
    """Type arbitrary Unicode text on Windows using Win32 SendInput."""
    if not IS_WIN or not text:
        return
    try:
        class _KEYBDINPUT(ctypes.Structure):
            _fields_ = [
                ("wVk", ctypes.c_ushort),
                ("wScan", ctypes.c_ushort),
                ("dwFlags", ctypes.c_ulong),
                ("time", ctypes.c_ulong),
                ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
            ]

        class _INPUT_UNION(ctypes.Union):
            _fields_ = [("ki", _KEYBDINPUT)]

        class _INPUT(ctypes.Structure):
            _fields_ = [("type", ctypes.c_ulong), ("union", _INPUT_UNION)]

        extra = ctypes.c_ulong(0)
        for ch in text:
            if ch == "\n":
                tap_vk(VK_RETURN)
                continue
            if ch == "\r":
                continue
            code = ord(ch)
            for flags in (_KEYEVENTF_UNICODE, _KEYEVENTF_UNICODE | _KEYEVENTF_KEYUP):
                inp = _INPUT(type=_INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(0, code, flags, 0, ctypes.pointer(extra))))
                ctypes.windll.user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(inp))
    except Exception:
        pass


def activate_window_by_name(app_name: str | None) -> bool:
    if not IS_WIN or not app_name:
        return False
    target = app_name.strip().lower()
    matched_hwnd: list[int] = []
    try:
        user32 = ctypes.windll.user32
        enum_proc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        def _cb(hwnd: int, _lparam: int) -> bool:
            if not user32.IsWindowVisible(hwnd):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            if target in buf.value.lower():
                matched_hwnd.append(hwnd)
                return False
            return True

        user32.EnumWindows(enum_proc(_cb), 0)
        if matched_hwnd:
            user32.SetForegroundWindow(matched_hwnd[0])
            return True
    except Exception:
        pass
    return False


class WinInputController:
    """Drop-in Windows counterpart to MacInputController."""

    def __init__(self) -> None:
        self._dragging = False
        self._last_pos = (0.0, 0.0)

    def display_bounds(self) -> tuple[float, float, float, float]:
        return get_display_bounds()

    def is_trusted(self) -> bool:
        return True

    def is_screen_capture_trusted(self) -> bool:
        return True

    def prompt_accessibility(self) -> bool:
        return True

    def _to_abs(self, nx: float, ny: float) -> tuple[int, int]:
        x0, y0, w, h = self.display_bounds()
        return (int(x0 + max(0.0, min(1.0, nx)) * w), int(y0 + max(0.0, min(1.0, ny)) * h))

    def move(self, nx: float, ny: float, dragging: bool | None = None) -> None:
        if not IS_WIN:
            return
        x, y = self._to_abs(nx, ny)
        self._last_pos = (float(x), float(y))
        try:
            ctypes.windll.user32.SetCursorPos(x, y)
        except Exception:
            pass

    def mouse_down(self, nx: float, ny: float, click_count: int = 1) -> None:
        if not IS_WIN:
            return
        self.move(nx, ny)
        self._dragging = True
        try:
            ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
        except Exception:
            pass

    def mouse_up(self, nx: float, ny: float, click_count: int = 1) -> None:
        if not IS_WIN:
            return
        self.move(nx, ny)
        self._dragging = False
        try:
            ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
        except Exception:
            pass

    def click(self, nx: float, ny: float, count: int = 1) -> None:
        if not IS_WIN:
            return
        self.move(nx, ny)
        for _ in range(max(1, min(3, int(count)))):
            try:
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
                time.sleep(0.015)
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
            except Exception:
                pass

    def click_abs(self, x: float, y: float, count: int = 1) -> None:
        if not IS_WIN:
            return
        try:
            ctypes.windll.user32.SetCursorPos(int(x), int(y))
            for _ in range(max(1, min(3, int(count)))):
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
                time.sleep(0.015)
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
        except Exception:
            pass

    def right_click(self, nx: float, ny: float) -> None:
        if not IS_WIN:
            return
        self.move(nx, ny)
        try:
            ctypes.windll.user32.mouse_event(_MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0)
            time.sleep(0.015)
            ctypes.windll.user32.mouse_event(_MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0)
        except Exception:
            pass

    def scroll(self, dx: int, dy: int) -> None:
        if not IS_WIN:
            return
        try:
            if dy:
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_WHEEL, 0, 0, int(dy) * 10, 0)
            if dx:
                ctypes.windll.user32.mouse_event(_MOUSEEVENTF_HWHEEL, 0, 0, int(dx) * 10, 0)
        except Exception:
            pass

    def key_combo(self, keycode: int, flags: int = 0) -> None:
        # Map common macOS virtual keycodes used by agent.py (36=Enter, 53=Esc, 32=U, 8=C, 123/124=Arrows)
        vk_map = {
            36: VK_RETURN, 53: VK_ESCAPE, 49: VK_SPACE, 32: ord("U"), 8: ord("C"),
            9: ord("V"), 48: 0x09, 123: VK_LEFT, 124: VK_RIGHT, 125: VK_DOWN, 126: VK_UP,
        }
        vk = vk_map.get(int(keycode), int(keycode))
        if flags:
            send_hotkey(VK_CONTROL, vk)
        else:
            tap_vk(vk)

    def activate_app(self, app_name: str | None) -> bool:
        return activate_window_by_name(app_name)

    def type_text_raw(self, line: str) -> None:
        send_unicode_text((line or "").replace("\r", "").replace("\n", ""))

    def press_enter(self, target_app: str | None = None, click_point: tuple[float, float] | None = None) -> dict[str, Any]:
        if target_app:
            activate_window_by_name(target_app)
        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.08)
        tap_vk(VK_RETURN)
        return {"ok": True, "target_app": target_app or get_foreground_app()}

    def execute_terminal_commands(
        self,
        commands: list[str],
        target_app: str | None = None,
        click_point: tuple[float, float] | None = None,
        delay_between: float = 0.42,
        clear_line: bool = True,
        use_type: bool = True,
    ) -> dict[str, Any]:
        from backend.security import validate_ui_terminal_command

        clean_cmds = [str(c).strip() for c in (commands or []) if str(c).strip()]
        if not clean_cmds:
            return {"ok": False, "executed_commands": [], "blocked_commands": [], "error": "No commands to execute"}
        blocked: list[dict[str, str]] = []
        safe_cmds: list[str] = []
        for cmd in clean_cmds:
            ok_cmd, reason = validate_ui_terminal_command(cmd)
            if not ok_cmd:
                blocked.append({"command": cmd, "reason": reason})
            else:
                safe_cmds.append(cmd)
        if blocked:
            return {
                "ok": False,
                "executed_count": 0,
                "executed_commands": [],
                "blocked_commands": blocked,
                "error": f"Blocked unsafe terminal command: {blocked[0]['reason']}",
            }
        if target_app:
            activate_window_by_name(target_app)
            time.sleep(0.15)
        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.10)
        if clear_line:
            send_hotkey(VK_CONTROL, ord("U"))
            time.sleep(0.05)
        executed: list[str] = []
        for cmd in safe_cmds:
            if not use_type and len(cmd) > 180 and write_clipboard(cmd):
                send_hotkey(VK_CONTROL, ord("V"))
            else:
                send_unicode_text(cmd)
            time.sleep(0.06)
            tap_vk(VK_RETURN)
            executed.append(cmd)
            time.sleep(max(0.2, delay_between))
        return {"ok": True, "executed_count": len(executed), "executed_commands": executed, "blocked_commands": [], "target_app": target_app or get_foreground_app()}

    def type_text(self, text: str, app_name: str | None = None, **_: Any) -> dict[str, Any]:
        if app_name:
            activate_window_by_name(app_name)
        send_unicode_text(text)
        return {"ok": True, "chars": len(text or "")}

    def paste_text(self, text: str, app_name: str | None = None, **_: Any) -> dict[str, Any]:
        if app_name:
            activate_window_by_name(app_name)
        if write_clipboard(text):
            send_hotkey(VK_CONTROL, ord("V"))
            return {"ok": True, "chars": len(text or ""), "method": "clipboard"}
        send_unicode_text(text)
        return {"ok": True, "chars": len(text or ""), "method": "send_input"}

    def os_action(self, action: str) -> dict[str, Any]:
        act = re.sub(r"[^a-z_]", "", (action or "").lower())
        if act == "browser_back":
            send_hotkey(VK_MENU, VK_LEFT)
            return {"ok": True, "action": act}
        if act == "browser_forward":
            send_hotkey(VK_MENU, VK_RIGHT)
            return {"ok": True, "action": act}
        if act == "play_pause":
            tap_vk(VK_MEDIA_PLAY_PAUSE)
            return {"ok": True, "action": act}
        if act == "meeting_toggle_cam":
            send_hotkey(VK_CONTROL, ord("E"))
            return {"ok": True, "action": act}
        if act in ("volume_up", "volume_down", "volume_mute"):
            tap_vk({"volume_up": VK_VOLUME_UP, "volume_down": VK_VOLUME_DOWN, "volume_mute": VK_VOLUME_MUTE}[act])
            return {"ok": True, "action": act}
        if act in ("desktop_next", "next_space"):
            send_hotkey(VK_CONTROL, VK_LWIN, VK_RIGHT)
            return {"ok": True, "action": act}
        if act in ("desktop_prev", "prev_space"):
            send_hotkey(VK_CONTROL, VK_LWIN, VK_LEFT)
            return {"ok": True, "action": act}
        return {"ok": False, "error": f"OS action '{action}' is not mapped on Windows yet"}
