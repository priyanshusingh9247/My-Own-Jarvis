"""Native macOS CoreGraphics pointer, scroll, and OS gesture controller."""

from __future__ import annotations

import ctypes
import re
import subprocess
import sys
import time
from typing import Any

from backend.security import escape_applescript_str
from backend.security import validate_ui_terminal_command
from backend.telemetry import _active_app, get_target_external_app, is_self_app

_IS_MAC = sys.platform == "darwin"
_IS_WIN = sys.platform == "win32"


class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class _CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class _CGRect(ctypes.Structure):
    _fields_ = [("origin", _CGPoint), ("size", _CGSize)]


_cg: Any = None
_ax: Any = None
_cf: Any = None
if _IS_MAC:
    _cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    _ax = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
    _cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

    _cg.CGMainDisplayID.restype = ctypes.c_uint32
    _cg.CGDisplayBounds.argtypes = [ctypes.c_uint32]
    _cg.CGDisplayBounds.restype = _CGRect

    _cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, _CGPoint, ctypes.c_uint32]
    _cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    _cg.CGEventCreateScrollWheelEvent.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_uint32,
        ctypes.c_int32,
        ctypes.c_int32,
    ]
    _cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
    _cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
    _cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
    _cg.CGEventKeyboardSetUnicodeString.argtypes = [
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_uint16),
    ]
    _cg.CGEventKeyboardSetUnicodeString.restype = None
    _cg.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
    _cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
    _cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    _cg.CFRelease.argtypes = [ctypes.c_void_p]
    _cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool

    _ax.AXIsProcessTrusted.restype = ctypes.c_bool
    _ax.AXIsProcessTrustedWithOptions.argtypes = [ctypes.c_void_p]
    _ax.AXIsProcessTrustedWithOptions.restype = ctypes.c_bool

    _cf.CFDictionaryCreate.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_long,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    _cf.CFDictionaryCreate.restype = ctypes.c_void_p

kCGHIDEventTap = 0
kCGEventLeftMouseDown = 1
kCGEventLeftMouseUp = 2
kCGEventRightMouseDown = 3
kCGEventRightMouseUp = 4
kCGEventMouseMoved = 5
kCGEventLeftMouseDragged = 6
kCGScrollEventUnitPixel = 0
kCGMouseEventClickState = 1

kCGEventFlagMaskControl = 0x00040000
kCGEventFlagMaskShift = 0x00020000
kCGEventFlagMaskCommand = 0x00100000


class MacInputController:
    """Drives macOS mouse pointer, drags, clicks, scroll, and app shortcuts across all apps."""

    def __init__(self) -> None:
        self._dragging = False
        self._last_pos = (0.0, 0.0)

    def display_bounds(self) -> tuple[float, float, float, float]:
        rect = _cg.CGDisplayBounds(_cg.CGMainDisplayID())
        return (rect.origin.x, rect.origin.y, rect.size.width, rect.size.height)

    def is_trusted(self) -> bool:
        try:
            return bool(_ax.AXIsProcessTrusted())
        except Exception:
            return False

    def is_screen_capture_trusted(self) -> bool:
        """Return whether macOS Screen Recording permission is currently granted."""
        try:
            return bool(_cg.CGPreflightScreenCaptureAccess())
        except Exception:
            return False

    def prompt_accessibility(self) -> bool:
        """Open Apple's official Accessibility permission prompt / System Settings pane."""
        trusted = self.is_trusted()
        if trusted:
            return True
        try:
            key = ctypes.c_void_p.in_dll(_ax, "kAXTrustedCheckOptionPrompt")
            val = ctypes.c_void_p.in_dll(_cf, "kCFBooleanTrue")
            keys = (ctypes.c_void_p * 1)(key)
            vals = (ctypes.c_void_p * 1)(val)
            opts = _cf.CFDictionaryCreate(None, keys, vals, 1, None, None)
            if opts:
                trusted = bool(_ax.AXIsProcessTrustedWithOptions(opts))
                _cg.CFRelease(opts)
        except Exception:
            pass
        if not trusted:
            subprocess.Popen(
                ["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        return trusted

    def _norm_to_point(self, nx: float, ny: float) -> _CGPoint:
        ox, oy, w, h = self.display_bounds()
        cx = ox + max(0.0, min(1.0, float(nx))) * max(1.0, w - 1.0)
        cy = oy + max(0.0, min(1.0, float(ny))) * max(1.0, h - 1.0)
        self._last_pos = (cx, cy)
        return _CGPoint(cx, cy)

    def move(self, nx: float, ny: float, dragging: bool | None = None) -> None:
        if dragging is not None:
            self._dragging = dragging
        pt = self._norm_to_point(nx, ny)
        ev_type = kCGEventLeftMouseDragged if self._dragging else kCGEventMouseMoved
        ev = _cg.CGEventCreateMouseEvent(None, ev_type, pt, 0)
        if ev:
            _cg.CGEventPost(kCGHIDEventTap, ev)
            _cg.CFRelease(ev)

    def mouse_down(self, nx: float, ny: float, click_count: int = 1) -> None:
        self._dragging = True
        pt = self._norm_to_point(nx, ny)
        mv = _cg.CGEventCreateMouseEvent(None, kCGEventMouseMoved, pt, 0)
        if mv:
            _cg.CGEventPost(kCGHIDEventTap, mv)
            _cg.CFRelease(mv)
        ev = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseDown, pt, 0)
        if ev:
            _cg.CGEventSetIntegerValueField(ev, kCGMouseEventClickState, int(click_count))
            _cg.CGEventPost(kCGHIDEventTap, ev)
            _cg.CFRelease(ev)

    def mouse_up(self, nx: float, ny: float, click_count: int = 1) -> None:
        self._dragging = False
        pt = self._norm_to_point(nx, ny)
        ev = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseUp, pt, 0)
        if ev:
            _cg.CGEventSetIntegerValueField(ev, kCGMouseEventClickState, int(click_count))
            _cg.CGEventPost(kCGHIDEventTap, ev)
            _cg.CFRelease(ev)

    def click(self, nx: float, ny: float, count: int = 1) -> None:
        pt = self._norm_to_point(nx, ny)
        mv = _cg.CGEventCreateMouseEvent(None, kCGEventMouseMoved, pt, 0)
        if mv:
            _cg.CGEventPost(kCGHIDEventTap, mv)
            _cg.CFRelease(mv)
        time.sleep(0.008)
        for idx in range(1, max(1, count) + 1):
            ev_down = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseDown, pt, 0)
            if ev_down:
                _cg.CGEventSetIntegerValueField(ev_down, kCGMouseEventClickState, idx)
                _cg.CGEventPost(kCGHIDEventTap, ev_down)
                _cg.CFRelease(ev_down)
            time.sleep(0.028)
            ev_up = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseUp, pt, 0)
            if ev_up:
                _cg.CGEventSetIntegerValueField(ev_up, kCGMouseEventClickState, idx)
                _cg.CGEventPost(kCGHIDEventTap, ev_up)
                _cg.CFRelease(ev_up)
            if idx < count:
                time.sleep(0.035)
        self._dragging = False

    def click_abs(self, x: float, y: float, count: int = 1) -> None:
        """Click an exact macOS global logical point coordinate."""
        ox, oy, w, h = self.display_bounds()
        cx = max(ox + 2.0, min(ox + w - 2.0, float(x)))
        cy = max(oy + 2.0, min(oy + h - 2.0, float(y)))
        pt = _CGPoint(cx, cy)
        self._last_pos = (cx, cy)
        mv = _cg.CGEventCreateMouseEvent(None, kCGEventMouseMoved, pt, 0)
        if mv:
            _cg.CGEventPost(kCGHIDEventTap, mv)
            _cg.CFRelease(mv)
        time.sleep(0.01)
        for idx in range(1, max(1, count) + 1):
            ev_down = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseDown, pt, 0)
            if ev_down:
                _cg.CGEventSetFlags(ev_down, 0)
                _cg.CGEventSetIntegerValueField(ev_down, kCGMouseEventClickState, idx)
                _cg.CGEventPost(kCGHIDEventTap, ev_down)
                _cg.CFRelease(ev_down)
            time.sleep(0.03)
            ev_up = _cg.CGEventCreateMouseEvent(None, kCGEventLeftMouseUp, pt, 0)
            if ev_up:
                _cg.CGEventSetFlags(ev_up, 0)
                _cg.CGEventSetIntegerValueField(ev_up, kCGMouseEventClickState, idx)
                _cg.CGEventPost(kCGHIDEventTap, ev_up)
                _cg.CFRelease(ev_up)
            if idx < count:
                time.sleep(0.035)
        self._dragging = False

    def right_click(self, nx: float, ny: float) -> None:
        pt = self._norm_to_point(nx, ny)
        mv = _cg.CGEventCreateMouseEvent(None, kCGEventMouseMoved, pt, 0)
        if mv:
            _cg.CGEventPost(kCGHIDEventTap, mv)
            _cg.CFRelease(mv)
        time.sleep(0.008)
        ev_down = _cg.CGEventCreateMouseEvent(None, kCGEventRightMouseDown, pt, 1)
        if ev_down:
            _cg.CGEventPost(kCGHIDEventTap, ev_down)
            _cg.CFRelease(ev_down)
        time.sleep(0.024)
        ev_up = _cg.CGEventCreateMouseEvent(None, kCGEventRightMouseUp, pt, 1)
        if ev_up:
            _cg.CGEventPost(kCGHIDEventTap, ev_up)
            _cg.CFRelease(ev_up)

    def scroll(self, dx: int, dy: int) -> None:
        if dx == 0 and dy == 0:
            return
        ev = _cg.CGEventCreateScrollWheelEvent(None, kCGScrollEventUnitPixel, 2, int(dy), int(dx))
        if ev:
            _cg.CGEventPost(kCGHIDEventTap, ev)
            _cg.CFRelease(ev)

    def key_combo(self, keycode: int, flags: int = 0) -> None:
        for idx, down in enumerate((True, False)):
            ev = _cg.CGEventCreateKeyboardEvent(None, int(keycode), down)
            if ev:
                # Explicitly set flags (including 0) so prior Cmd/Ctrl modifiers never stick to subsequent keys
                _cg.CGEventSetFlags(ev, int(flags))
                _cg.CGEventPost(kCGHIDEventTap, ev)
                _cg.CFRelease(ev)
            if idx == 0:
                time.sleep(0.015)

    def activate_app(self, app_name: str | None) -> bool:
        """Bring the target external macOS app process back to focus safely."""
        if not app_name or is_self_app(app_name):
            return False
        clean_name = str(app_name).strip()
        if not clean_name or len(clean_name) > 120 or clean_name.startswith("-") or re.search(r"[\r\n\x00]", clean_name):
            return False
        safe_name = escape_applescript_str(clean_name)
        script = f'tell application "System Events" to set frontmost of application process "{safe_name}" to true'
        res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=2, check=False)
        if res.returncode != 0:
            res = subprocess.run(["open", "-a", clean_name], capture_output=True, text=True, timeout=2, check=False)
        time.sleep(0.24)
        return res.returncode == 0

    _MAC_ANSI_KEYCODES: dict[str, tuple[int, int]] = {
        "a": (0, 0), "b": (11, 0), "c": (8, 0), "d": (2, 0), "e": (14, 0),
        "f": (3, 0), "g": (5, 0), "h": (4, 0), "i": (34, 0), "j": (38, 0),
        "k": (40, 0), "l": (37, 0), "m": (46, 0), "n": (45, 0), "o": (31, 0),
        "p": (35, 0), "q": (12, 0), "r": (15, 0), "s": (1, 0), "t": (17, 0),
        "u": (32, 0), "v": (9, 0), "w": (13, 0), "x": (7, 0), "y": (16, 0),
        "z": (6, 0),
        "0": (29, 0), "1": (18, 0), "2": (19, 0), "3": (20, 0), "4": (21, 0),
        "5": (23, 0), "6": (22, 0), "7": (26, 0), "8": (28, 0), "9": (25, 0),
        " ": (49, 0), "\t": (48, 0),
        "-": (27, 0), "=": (24, 0), "[": (33, 0), "]": (30, 0), "\\": (42, 0),
        ";": (41, 0), "'": (39, 0), ",": (43, 0), ".": (47, 0), "/": (44, 0),
        "`": (50, 0),
        "!": (18, kCGEventFlagMaskShift), "@": (19, kCGEventFlagMaskShift),
        "#": (20, kCGEventFlagMaskShift), "$": (21, kCGEventFlagMaskShift),
        "%": (23, kCGEventFlagMaskShift), "^": (22, kCGEventFlagMaskShift),
        "&": (26, kCGEventFlagMaskShift), "*": (28, kCGEventFlagMaskShift),
        "(": (25, kCGEventFlagMaskShift), ")": (29, kCGEventFlagMaskShift),
        "_": (27, kCGEventFlagMaskShift), "+": (24, kCGEventFlagMaskShift),
        "{": (33, kCGEventFlagMaskShift), "}": (30, kCGEventFlagMaskShift),
        "|": (42, kCGEventFlagMaskShift), ":": (41, kCGEventFlagMaskShift),
        '"': (39, kCGEventFlagMaskShift), "<": (43, kCGEventFlagMaskShift),
        ">": (47, kCGEventFlagMaskShift), "?": (44, kCGEventFlagMaskShift),
        "~": (50, kCGEventFlagMaskShift),
    }

    def _emit_unicode_char(self, ch: str) -> None:
        raw_u16 = ch.encode("utf-16-le")
        count = max(1, len(raw_u16) // 2)
        buf = (ctypes.c_uint16 * count).from_buffer_copy(raw_u16)
        for down in (True, False):
            ev = _cg.CGEventCreateKeyboardEvent(None, 0, down)
            if ev:
                _cg.CGEventSetFlags(ev, 0)
                _cg.CGEventKeyboardSetUnicodeString(ev, count, buf)
                _cg.CGEventPost(kCGHIDEventTap, ev)
                _cg.CFRelease(ev)
            time.sleep(0.002)

    def _emit_ansi_char(self, ch: str) -> None:
        """Emit real hardware ANSI virtual keycode + Shift flag so xterm.js/Chromium/Electron accept every char."""
        if "A" <= ch <= "Z":
            entry = (self._MAC_ANSI_KEYCODES[ch.lower()][0], kCGEventFlagMaskShift)
        else:
            entry = self._MAC_ANSI_KEYCODES.get(ch)
        if entry is None:
            self._emit_unicode_char(ch)
            return
        kc, flags = entry
        for idx, down in enumerate((True, False)):
            ev = _cg.CGEventCreateKeyboardEvent(None, int(kc), down)
            if ev:
                _cg.CGEventSetFlags(ev, int(flags))
                _cg.CGEventPost(kCGHIDEventTap, ev)
                _cg.CFRelease(ev)
            if idx == 0:
                time.sleep(0.004)

    def _clear_new_line_auto_indent(self) -> None:
        """Reset cursor on a freshly created line back to Column 0 without touching newlines."""
        self.key_combo(123, kCGEventFlagMaskCommand)
        time.sleep(0.005)
        self.key_combo(123, kCGEventFlagMaskCommand)
        time.sleep(0.005)
        self.key_combo(124, kCGEventFlagMaskCommand | kCGEventFlagMaskShift)
        time.sleep(0.005)
        self._emit_unicode_char(" ")
        time.sleep(0.005)
        self.key_combo(51, 0)
        time.sleep(0.005)

    def type_text(
        self,
        text: str,
        target_app: str | None = None,
        replace_existing: bool = False,
        click_point: tuple[float, float] | None = None,
    ) -> dict[str, Any]:
        """Type Unicode text key-by-key cleanly at the target cursor (auto-indent compensated)."""
        if not text:
            return {"ok": False, "error": "Empty text"}
        clean = text.replace("\r\n", "\n").replace("\r", "\n")
        try:
            subprocess.run(["pbcopy"], input=clean.encode("utf-8"), check=True, timeout=3)
        except Exception:
            pass

        front = _active_app()
        chosen_app = target_app or (front if not is_self_app(front) else get_target_external_app())
        if is_self_app(front) and chosen_app and not is_self_app(chosen_app):
            self.activate_app(chosen_app)

        if not self.is_trusted():
            return {
                "ok": False,
                "copied": True,
                "typed": False,
                "needs_ax": True,
                "target_app": chosen_app or front,
                "error": "Accessibility permission required to type directly; answer copied to clipboard.",
            }

        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.09)
        if replace_existing:
            self.key_combo(0, kCGEventFlagMaskCommand)
            time.sleep(0.04)
            self.key_combo(51, 0)
            time.sleep(0.05)

        time.sleep(0.04)
        for ch in clean:
            if ch == "\n":
                self.key_combo(36, 0)
                time.sleep(0.015)
                self._clear_new_line_auto_indent()
                continue
            if ch == "\t":
                self.key_combo(48, 0)
                time.sleep(0.008)
                continue
            self._emit_ansi_char(ch)
            time.sleep(0.003)

        return {
            "ok": True,
            "copied": True,
            "typed": True,
            "target_app": chosen_app or _active_app(),
        }

    def paste_text(
        self,
        text: str,
        target_app: str | None = None,
        force_type: bool = False,
        replace_existing: bool = False,
        click_point: tuple[float, float] | None = None,
        verify_paste_fn: Any = None,
    ) -> dict[str, Any]:
        """Insert text cleanly into target_app: focuses box, pastes via Cmd+V, and falls back to type_text if paste is blocked."""
        if not text:
            return {"ok": False, "error": "Empty text"}
        clean = text.replace("\r\n", "\n").replace("\r", "\n")

        front = _active_app()
        chosen_app = target_app or (front if not is_self_app(front) else get_target_external_app())
        if force_type:
            return self.type_text(
                clean,
                chosen_app,
                replace_existing=replace_existing,
                click_point=click_point,
            )

        was_self = is_self_app(front)
        if was_self and chosen_app and not is_self_app(chosen_app):
            self.activate_app(chosen_app)

        if not self.is_trusted():
            return {
                "ok": False,
                "copied": False,
                "pasted": False,
                "needs_ax": True,
                "target_app": chosen_app or front,
                "error": "Accessibility permission required to paste automatically.",
            }

        # Write clipboard AFTER activating target app and verify pbpaste matches so stale code is never pasted
        copied_ok = False
        for _ in range(2):
            try:
                subprocess.run(["pbcopy"], input=clean.encode("utf-8"), check=True, timeout=3)
                chk = subprocess.run(["pbpaste"], capture_output=True, text=True, timeout=2)
                if chk.returncode == 0 and chk.stdout.replace("\r\n", "\n") == clean:
                    copied_ok = True
                    break
            except Exception as exc:
                if _ == 1:
                    return {"ok": False, "copied": False, "error": f"Clipboard error: {exc}"}
        if not copied_ok:
            try:
                subprocess.run(["pbcopy"], input=clean.encode("utf-8"), check=True, timeout=3)
            except Exception as exc:
                return {"ok": False, "copied": False, "error": f"Clipboard error: {exc}"}

        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.12)
            if was_self:
                # Extra click ensures Electron/Monaco receives editor caret even right after focus handover
                self.click_abs(click_point[0], click_point[1])
                time.sleep(0.10)
        if replace_existing:
            self.key_combo(0, kCGEventFlagMaskCommand)
            time.sleep(0.08)
            self.key_combo(51, 0)
            time.sleep(0.08)

        time.sleep(0.05)
        self.key_combo(9, kCGEventFlagMaskCommand)
        time.sleep(0.22)

        if callable(verify_paste_fn):
            try:
                if not verify_paste_fn(clean):
                    return self.type_text(
                        clean,
                        chosen_app,
                        replace_existing=replace_existing,
                        click_point=click_point,
                    )
            except Exception:
                pass

        return {
            "ok": True,
            "copied": True,
            "pasted": True,
            "target_app": chosen_app or _active_app(),
        }

    def type_text_raw(self, line: str) -> None:
        """Type a single line directly using real ANSI hardware keycodes (works in xterm.js/bash/git)."""
        clean = (line or "").replace("\r", "").replace("\n", "")
        for ch in clean:
            self._emit_ansi_char(ch)
            time.sleep(0.004)

    def press_enter(
        self,
        target_app: str | None = None,
        click_point: tuple[float, float] | None = None,
    ) -> dict[str, Any]:
        """Press Return/Enter inside target_app (optionally clicking focus point first)."""
        front = _active_app()
        chosen_app = target_app or (front if not is_self_app(front) else get_target_external_app())
        if is_self_app(front) and chosen_app and not is_self_app(chosen_app):
            self.activate_app(chosen_app)
            time.sleep(0.12)
        if not self.is_trusted():
            return {"ok": False, "needs_ax": True, "error": "Accessibility permission required to press Enter."}
        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.08)
        self.key_combo(36, 0)
        time.sleep(0.12)
        return {"ok": True, "target_app": chosen_app or _active_app()}

    def execute_terminal_commands(
        self,
        commands: list[str],
        target_app: str | None = None,
        click_point: tuple[float, float] | None = None,
        delay_between: float = 0.42,
        clear_line: bool = True,
        use_type: bool = True,
    ) -> dict[str, Any]:
        """Execute shell/git commands one-by-one inside a live terminal, pressing Enter after every command."""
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

        front = _active_app()
        chosen_app = target_app or (front if not is_self_app(front) else get_target_external_app())
        was_self = is_self_app(front)
        if was_self and chosen_app and not is_self_app(chosen_app):
            self.activate_app(chosen_app)
            time.sleep(0.16)

        if not self.is_trusted():
            return {
                "ok": False,
                "needs_ax": True,
                "executed_count": 0,
                "executed_commands": [],
                "blocked_commands": [],
                "target_app": chosen_app or front,
                "error": "Accessibility permission required to execute commands in terminal.",
            }

        if click_point is not None:
            self.click_abs(click_point[0], click_point[1])
            time.sleep(0.12)
            if was_self:
                # Extra click ensures xterm.js canvas receives focus right after app activation
                self.click_abs(click_point[0], click_point[1])
                time.sleep(0.10)

        if clear_line:
            # Ctrl+U clears any partial typed text on a shell prompt (never Cmd+A + Backspace!)
            self.key_combo(32, kCGEventFlagMaskControl)
            time.sleep(0.10)

        executed: list[str] = []
        for cmd in safe_cmds:
            if use_type or len(cmd) <= 180:
                self.type_text_raw(cmd)
            else:
                try:
                    subprocess.run(["pbcopy"], input=cmd.encode("utf-8"), check=True, timeout=3)
                    self.key_combo(9, kCGEventFlagMaskCommand)
                except Exception:
                    self.type_text_raw(cmd)
            time.sleep(0.06)
            # Always press Return (keycode 36) after every single command!
            self.key_combo(36, 0)
            executed.append(cmd)
            slow_cmd = any(
                cmd.startswith(p)
                for p in ("git clone", "git pull", "git fetch", "npm ", "find ", "tar ", "python", "node ", "curl ")
            )
            time.sleep(max(delay_between, 0.85 if slow_cmd else delay_between))

        return {
            "ok": True,
            "executed_count": len(executed),
            "executed_commands": executed,
            "blocked_commands": [],
            "target_app": chosen_app or _active_app(),
        }

    def os_action(self, action: str) -> dict[str, Any]:
        act = action.strip().lower()
        if act == "mission_control":
            subprocess.Popen(["open", "-a", "Mission Control"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return {"ok": True, "action": act}
        if act == "space_left":
            self.key_combo(123, kCGEventFlagMaskControl)
            return {"ok": True, "action": act}
        if act == "space_right":
            self.key_combo(124, kCGEventFlagMaskControl)
            return {"ok": True, "action": act}
        if act == "app_next":
            self.key_combo(48, kCGEventFlagMaskCommand)
            return {"ok": True, "action": act}
        if act == "browser_back":
            self.key_combo(33, kCGEventFlagMaskCommand)
            return {"ok": True, "action": act}
        if act == "browser_forward":
            self.key_combo(30, kCGEventFlagMaskCommand)
            return {"ok": True, "action": act}
        if act == "meeting_toggle_cam":
            script = (
                'tell application "System Events" to get name of first application process whose frontmost is true'
            )
            front = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=2).stdout.strip().lower()
            if "zoom" in front:
                # Zoom Mac: Cmd+Shift+V toggles video
                self.key_combo(9, kCGEventFlagMaskCommand | kCGEventFlagMaskShift)
                return {"ok": True, "action": act, "app": "zoom"}
            # Google Meet / Chrome / Safari / FaceTime: Cmd+E toggles Meet camera cleanly
            self.key_combo(14, kCGEventFlagMaskCommand)
            return {"ok": True, "action": act, "app": front or "browser"}
        if act == "play_pause":
            script = (
                'if application "Spotify" is running then\n'
                '  tell application "Spotify" to playpause\n'
                'else if application "Music" is running then\n'
                '  tell application "Music" to playpause\n'
                'else\n'
                '  tell application "System Events" to key code 49\n'
                'end if'
            )
            subprocess.run(["osascript", "-e", script], timeout=3, check=False)
            return {"ok": True, "action": act}
        return {"ok": False, "error": f"Unknown OS action: {action}"}


if _IS_WIN:
    from backend.platform_win import WinInputController

    MacInputController = WinInputController  # type: ignore[misc,assignment]
