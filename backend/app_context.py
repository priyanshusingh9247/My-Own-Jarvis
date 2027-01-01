"""All-Apps Cross-Application Context Engine for J.A.R.V.I.S. (macOS).

Safely connects J.A.R.V.I.S. to running applications, browsers, Finder, media players,
developer workspaces, Calendar/Reminders (EventKit), Notes/Mail (AppleScript when
permitted), and any active native/Electron window via Accessibility + CoreGraphics.

Design guarantees:
- Never auto-launches closed apps during passive polling.
- Never hangs the backend: every OS subprocess has strict short timeouts.
- Never triggers repeated TCC/Automation dialogs: denials (-1743) are cached and
  surfaced transparently so Priyanshu knows what macOS toggle to approve if desired.
"""

from __future__ import annotations

import asyncio
import ctypes
import ctypes.util
import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Any

from backend.config import ROOT_DIR
from backend.telemetry import get_target_external_app, is_self_app

MAC_PIM_BIN = ROOT_DIR / "bin" / "mac_pim"

_CF_UTF8 = 0x08000100
_AX_SUCCESS = 0
_LSAPPINFO_BLOCK_RE = re.compile(r'\n(?=\s*\d+\)\s+")')

_NOISE_APP_NAMES = {
    "window server",
    "dock",
    "control center",
    "notification center",
    "systemuiserver",
    "spotlight",
    "autofill",
    "cursoruiviewservice",
    "loginwindow",
    "screencaptureui",
}


class _CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class _CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class _CGRect(ctypes.Structure):
    _fields_ = [("origin", _CGPoint), ("size", _CGSize)]


class _AXBindings:
    """Lazy ctypes bindings for macOS CoreGraphics + CoreFoundation + Accessibility."""

    def __init__(self) -> None:
        self._loaded = False
        self.cg = None
        self.cf = None
        self.ax = None
        self._cf_str_type_id = 0

    def _ensure(self) -> bool:
        if self._loaded:
            return bool(self.cg and self.cf and self.ax)
        self._loaded = True
        if sys.platform != "darwin":
            return False
        try:
            self.cg = ctypes.CDLL(ctypes.util.find_library("CoreGraphics"))
            self.cf = ctypes.CDLL(ctypes.util.find_library("CoreFoundation"))
            self.ax = ctypes.CDLL(
                "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"
            )

            self.cf.CFArrayGetCount.argtypes = [ctypes.c_void_p]
            self.cf.CFArrayGetCount.restype = ctypes.c_long
            self.cf.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
            self.cf.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
            self.cf.CFStringCreateWithCString.argtypes = [
                ctypes.c_void_p,
                ctypes.c_char_p,
                ctypes.c_uint32,
            ]
            self.cf.CFStringCreateWithCString.restype = ctypes.c_void_p
            self.cf.CFStringGetCString.argtypes = [
                ctypes.c_void_p,
                ctypes.c_char_p,
                ctypes.c_long,
                ctypes.c_uint32,
            ]
            self.cf.CFStringGetCString.restype = ctypes.c_bool
            self.cf.CFDictionaryGetValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            self.cf.CFDictionaryGetValue.restype = ctypes.c_void_p
            self.cf.CFNumberGetValue.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
            self.cf.CFNumberGetValue.restype = ctypes.c_bool
            self.cf.CFGetTypeID.argtypes = [ctypes.c_void_p]
            self.cf.CFGetTypeID.restype = ctypes.c_ulong
            self.cf.CFStringGetTypeID.argtypes = []
            self.cf.CFStringGetTypeID.restype = ctypes.c_ulong
            self.cf.CFNumberGetTypeID.argtypes = []
            self.cf.CFNumberGetTypeID.restype = ctypes.c_ulong
            self.cf.CFBooleanGetTypeID.argtypes = []
            self.cf.CFBooleanGetTypeID.restype = ctypes.c_ulong
            self.cf.CFArrayGetTypeID.argtypes = []
            self.cf.CFArrayGetTypeID.restype = ctypes.c_ulong
            self.cf.CFRetain.argtypes = [ctypes.c_void_p]
            self.cf.CFRetain.restype = ctypes.c_void_p
            self.cf.CFRelease.argtypes = [ctypes.c_void_p]
            self.cf.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
            self.cf.CFBooleanGetValue.restype = ctypes.c_bool

            self.cg.CGWindowListCopyWindowInfo.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
            self.cg.CGWindowListCopyWindowInfo.restype = ctypes.c_void_p
            self.cg.CGRectMakeWithDictionaryRepresentation.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(_CGRect),
            ]
            self.cg.CGRectMakeWithDictionaryRepresentation.restype = ctypes.c_bool

            self.ax.AXIsProcessTrusted.restype = ctypes.c_bool
            self.ax.AXUIElementCreateApplication.argtypes = [ctypes.c_int]
            self.ax.AXUIElementCreateApplication.restype = ctypes.c_void_p
            self.ax.AXUIElementCopyAttributeValue.argtypes = [
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.POINTER(ctypes.c_void_p),
            ]
            self.ax.AXUIElementCopyAttributeValue.restype = ctypes.c_int32
            self.ax.AXUIElementSetAttributeValue.argtypes = [
                ctypes.c_void_p,
                ctypes.c_void_p,
                ctypes.c_void_p,
            ]
            self.ax.AXUIElementSetAttributeValue.restype = ctypes.c_int32
            self.ax.AXValueGetValue.argtypes = [
                ctypes.c_void_p,
                ctypes.c_int32,
                ctypes.c_void_p,
            ]
            self.ax.AXValueGetValue.restype = ctypes.c_bool

            self._k_true = ctypes.c_void_p.in_dll(self.cf, "kCFBooleanTrue")
            self._cf_str_type_id = self.cf.CFStringGetTypeID()
            self._cf_num_type_id = self.cf.CFNumberGetTypeID()
            self._cf_bool_type_id = self.cf.CFBooleanGetTypeID()
            return True
        except Exception:
            self.cg = self.cf = self.ax = None
            return False

    def cfstr(self, s: str) -> ctypes.c_void_p:
        return self.cf.CFStringCreateWithCString(None, s.encode("utf-8"), _CF_UTF8)

    def read_cfstr(self, ptr: Any, max_len: int = 2048) -> str:
        if not ptr or self.cf.CFGetTypeID(ptr) != self._cf_str_type_id:
            return ""
        buf = ctypes.create_string_buffer(max_len)
        if self.cf.CFStringGetCString(ptr, buf, max_len, _CF_UTF8):
            return buf.value.decode("utf-8", "replace").strip()
        return ""

    def read_cf_scalar(self, ptr: Any, max_len: int = 2048) -> str:
        """Read CFString, CFBoolean, or CFNumber (used by AXValue on checkboxes/toggles)."""
        if not ptr:
            return ""
        tid = self.cf.CFGetTypeID(ptr)
        if tid == self._cf_str_type_id:
            return self.read_cfstr(ptr, max_len)
        if tid == self._cf_bool_type_id:
            return "1" if self.cf.CFBooleanGetValue(ptr) else "0"
        if tid == self._cf_num_type_id:
            num = ctypes.c_int(0)
            if self.cf.CFNumberGetValue(ptr, 3, ctypes.byref(num)):
                return str(num.value)
        return ""

    def list_windows(self) -> list[dict[str, Any]]:
        if not self._ensure():
            return []
        arr = None
        try:
            # 16 == kCGWindowListExcludeDesktopElements
            arr = self.cg.CGWindowListCopyWindowInfo(16, 0)
            if not arr:
                return []
            k_owner = self.cfstr("kCGWindowOwnerName")
            k_name = self.cfstr("kCGWindowName")
            k_layer = self.cfstr("kCGWindowLayer")
            k_pid = self.cfstr("kCGWindowOwnerPID")
            k_num = self.cfstr("kCGWindowNumber")
            k_bounds = self.cfstr("kCGWindowBounds")
            try:
                count = self.cf.CFArrayGetCount(arr)
                out: list[dict[str, Any]] = []
                for i in range(count):
                    d = self.cf.CFArrayGetValueAtIndex(arr, i)
                    layer = ctypes.c_int(0)
                    lp = self.cf.CFDictionaryGetValue(d, k_layer)
                    if lp:
                        self.cf.CFNumberGetValue(lp, 3, ctypes.byref(layer))
                    if layer.value != 0:
                        continue
                    owner = self.read_cfstr(self.cf.CFDictionaryGetValue(d, k_owner))
                    if not owner or owner.lower() in _NOISE_APP_NAMES or is_self_app(owner):
                        continue
                    title = self.read_cfstr(self.cf.CFDictionaryGetValue(d, k_name))
                    pid = ctypes.c_int(0)
                    pp = self.cf.CFDictionaryGetValue(d, k_pid)
                    if pp:
                        self.cf.CFNumberGetValue(pp, 3, ctypes.byref(pid))
                    wid = ctypes.c_int(0)
                    wp = self.cf.CFDictionaryGetValue(d, k_num)
                    if wp:
                        self.cf.CFNumberGetValue(wp, 3, ctypes.byref(wid))
                    rect = _CGRect()
                    bounds_dict: dict[str, int] = {}
                    bp = self.cf.CFDictionaryGetValue(d, k_bounds)
                    if bp and self.cg.CGRectMakeWithDictionaryRepresentation(bp, ctypes.byref(rect)):
                        bounds_dict = {
                            "x": int(rect.origin.x),
                            "y": int(rect.origin.y),
                            "w": int(rect.size.width),
                            "h": int(rect.size.height),
                        }
                    out.append(
                        {
                            "app": owner,
                            "pid": int(pid.value),
                            "window_id": int(wid.value),
                            "title": title,
                            "bounds": bounds_dict,
                        }
                    )
                return out
            finally:
                for k in (k_owner, k_name, k_layer, k_pid, k_num, k_bounds):
                    if k:
                        self.cf.CFRelease(k)
        except Exception:
            return []
        finally:
            if arr:
                self.cf.CFRelease(arr)

    def _copy_attr(self, el: Any, attr_name: str) -> Any:
        key = self.cfstr(attr_name)
        val = ctypes.c_void_p()
        try:
            err = self.ax.AXUIElementCopyAttributeValue(el, key, ctypes.byref(val))
            if err == _AX_SUCCESS and val.value:
                return val.value
            return None
        finally:
            if key:
                self.cf.CFRelease(key)

    def _read_bounds(self, el: Any) -> dict[str, int] | None:
        pos_ptr = self._copy_attr(el, "AXPosition")
        sz_ptr = self._copy_attr(el, "AXSize")
        pt = _CGPoint()
        sz = _CGSize()
        ok = False
        try:
            if pos_ptr and sz_ptr:
                ok_p = self.ax.AXValueGetValue(pos_ptr, 1, ctypes.byref(pt))
                ok_s = self.ax.AXValueGetValue(sz_ptr, 2, ctypes.byref(sz))
                ok = bool(ok_p and ok_s and sz.width > 0 and sz.height > 0)
        finally:
            if pos_ptr:
                self.cf.CFRelease(pos_ptr)
            if sz_ptr:
                self.cf.CFRelease(sz_ptr)
        if not ok:
            return None
        return {"x": int(pt.x), "y": int(pt.y), "w": int(sz.width), "h": int(sz.height)}

    def inspect_app_ui(self, pid: int, max_nodes: int = 7000) -> dict[str, Any]:
        """Deeply inspect Electron/Chromium or native app UI elements (controls, modals, editors, text)."""
        result: dict[str, Any] = {"titles": [], "controls": [], "inputs": [], "text": "", "urls": [], "has_dialog": False}
        if not pid or not self._ensure() or not self.ax.AXIsProcessTrusted():
            return result

        first_manual = int(pid) not in getattr(self, "_manual_ax_pids", set())
        if not hasattr(self, "_manual_ax_pids"):
            self._manual_ax_pids: set[int] = set()

        def _first_child_label(el: Any) -> str:
            kids = self._copy_attr(el, "AXChildren")
            if not kids:
                return ""
            try:
                if self.cf.CFGetTypeID(kids) == self.cf.CFArrayGetTypeID():
                    cnt = min(6, self.cf.CFArrayGetCount(kids))
                    parts: list[str] = []
                    for i in range(cnt):
                        ch = self.cf.CFArrayGetValueAtIndex(kids, i)
                        for a in ("AXValue", "AXTitle", "AXDescription"):
                            p = self._copy_attr(ch, a)
                            if p:
                                try:
                                    s = " ".join(self.read_cfstr(p, 160).split())
                                    if s:
                                        parts.append(s)
                                        break
                                finally:
                                    self.cf.CFRelease(p)
                    return " ".join(parts).strip()
            finally:
                self.cf.CFRelease(kids)
            return ""

        for attempt in range(2 if first_manual else 1):
            app_el = self.ax.AXUIElementCreateApplication(int(pid))
            if not app_el:
                return result
            try:
                for attr_name in ("AXManualAccessibility", "AXEnhancedUserInterface"):
                    k = self.cfstr(attr_name)
                    try:
                        self.ax.AXUIElementSetAttributeValue(app_el, k, self._k_true)
                    finally:
                        if k:
                            self.cf.CFRelease(k)
                self._manual_ax_pids.add(int(pid))

                if first_manual and attempt == 0:
                    time.sleep(0.18)

                roots: list[tuple[Any, bool]] = []
                fw = self._copy_attr(app_el, "AXFocusedWindow")
                wins_p = self._copy_attr(app_el, "AXWindows")
                if not fw and wins_p:
                    try:
                        if self.cf.CFArrayGetCount(wins_p) > 0:
                            fw = self.cf.CFArrayGetValueAtIndex(wins_p, 0)
                            self.cf.CFRetain(fw)
                    except Exception:
                        pass
                if fw:
                    roots.append((fw, False))
                    sheets_p = self._copy_attr(fw, "AXSheets")
                    if sheets_p:
                        try:
                            if self.cf.CFGetTypeID(sheets_p) == self.cf.CFArrayGetTypeID():
                                for idx in range(min(3, self.cf.CFArrayGetCount(sheets_p))):
                                    sh = self.cf.CFArrayGetValueAtIndex(sheets_p, idx)
                                    self.cf.CFRetain(sh)
                                    roots.append((sh, True))
                        finally:
                            self.cf.CFRelease(sheets_p)
                if wins_p:
                    try:
                        if self.cf.CFGetTypeID(wins_p) == self.cf.CFArrayGetTypeID():
                            for idx in range(min(4, self.cf.CFArrayGetCount(wins_p))):
                                w_el = self.cf.CFArrayGetValueAtIndex(wins_p, idx)
                                if fw and (w_el == fw or idx == 0):
                                    w_sub = ""
                                    sp = self._copy_attr(w_el, "AXSubrole")
                                    if sp:
                                        try:
                                            w_sub = self.read_cfstr(sp, 80)
                                        finally:
                                            self.cf.CFRelease(sp)
                                    if w_sub not in ("AXDialog", "AXSystemDialog", "AXFloatingWindow"):
                                        continue
                                else:
                                    w_sub = ""
                                    sp = self._copy_attr(w_el, "AXSubrole")
                                    if sp:
                                        try:
                                            w_sub = self.read_cfstr(sp, 80)
                                        finally:
                                            self.cf.CFRelease(sp)
                                if w_sub in ("AXDialog", "AXSystemDialog", "AXFloatingWindow") or not fw:
                                    self.cf.CFRetain(w_el)
                                    roots.append((w_el, w_sub in ("AXDialog", "AXSystemDialog")))
                    finally:
                        self.cf.CFRelease(wins_p)

                if not roots:
                    continue

                try:
                    snippets: list[str] = []
                    controls: list[dict[str, Any]] = []
                    inputs: list[dict[str, Any]] = []
                    urls: list[str] = []
                    budget = [max_nodes]

                    def _walk_ui(node: Any, depth: int, in_dialog: bool = False) -> None:
                        if depth > 28 or budget[0] <= 0:
                            return
                        budget[0] -= 1

                        role = ""
                        rp = self._copy_attr(node, "AXRole")
                        if rp:
                            try:
                                role = self.read_cfstr(rp, 128)
                            finally:
                                self.cf.CFRelease(rp)

                        subrole = ""
                        srp = self._copy_attr(node, "AXSubrole")
                        if srp:
                            try:
                                subrole = self.read_cfstr(srp, 128)
                            finally:
                                self.cf.CFRelease(srp)

                        role_desc = ""
                        rdp = self._copy_attr(node, "AXRoleDescription")
                        if rdp:
                            try:
                                role_desc = self.read_cfstr(rdp, 160)
                            finally:
                                self.cf.CFRelease(rdp)

                        now_in_dialog = (
                            in_dialog
                            or role in ("AXSheet", "AXDialog")
                            or subrole in ("AXDialog", "AXSystemDialog")
                            or "dialog" in subrole.lower()
                            or any(k in role_desc.lower() for k in ("dialog", "alert dialog", "sheet", "modal"))
                        )
                        if now_in_dialog:
                            result["has_dialog"] = True

                        title = ""
                        for attr in ("AXTitle", "AXDescription"):
                            ap = self._copy_attr(node, attr)
                            if ap:
                                try:
                                    s = " ".join(self.read_cfstr(ap, 400).split())
                                    if s:
                                        title = s
                                        break
                                finally:
                                    self.cf.CFRelease(ap)

                        val = ""
                        vp = self._copy_attr(node, "AXValue")
                        if vp:
                            try:
                                val = self.read_cf_scalar(vp, 2400)
                            finally:
                                self.cf.CFRelease(vp)

                        up = self._copy_attr(node, "AXURL")
                        if up:
                            try:
                                u = self.read_cfstr(up, 512)
                                if u.startswith(("http://", "https://")) and u not in urls:
                                    urls.append(u)
                            finally:
                                self.cf.CFRelease(up)

                        is_focused = False
                        fp = self._copy_attr(node, "AXFocused")
                        if fp:
                            try:
                                is_focused = bool(self.cf.CFBooleanGetValue(fp))
                            except Exception:
                                pass
                            finally:
                                self.cf.CFRelease(fp)

                        if role in ("AXButton", "AXLink", "AXTabButton", "AXMenuItem", "AXRadioButton", "AXCheckBox"):
                            btn_label = title or (val if role != "AXCheckBox" else "")
                            if not btn_label:
                                btn_label = _first_child_label(node)
                            if btn_label:
                                b = self._read_bounds(node)
                                if b and b["w"] >= 10 and b["h"] >= 10 and len(controls) < 220:
                                    ctrl_item: dict[str, Any] = {
                                        "role": role,
                                        "title": btn_label[:120],
                                        "in_dialog": now_in_dialog,
                                        **b,
                                    }
                                    if role in ("AXCheckBox", "AXRadioButton"):
                                        ctrl_item["checked"] = str(val).strip() in ("1", "true", "True")
                                    controls.append(ctrl_item)

                        is_editor = (
                            role in ("AXTextArea", "AXTextField", "AXComboBox")
                            or any(k in role_desc.lower() for k in ("editor", "text area", "text field", "code"))
                            or any(k in title.lower() for k in ("editor content", "code editor"))
                        )
                        if is_editor:
                            b = self._read_bounds(node)
                            is_named_editor = role in ("AXTextArea", "AXTextField") or "editor" in (title + " " + role_desc).lower()
                            is_large_box = bool(b and b["w"] >= 180 and b["h"] >= 80)
                            if (is_named_editor or is_large_box) and len(inputs) < 30:
                                inputs.append(
                                    {
                                        "role": role,
                                        "role_desc": role_desc[:60],
                                        "title": title[:100],
                                        "value": val[:2000],
                                        "focused": is_focused,
                                        **(b or {"x": 0, "y": 0, "w": 0, "h": 0}),
                                    }
                                )

                        text_piece = " ".join((val if role == "AXStaticText" or not title else title).split())
                        if text_piece and len(text_piece) >= 1 and text_piece not in snippets[-3:] and len(snippets) < 700:
                            snippets.append(text_piece[:260])
                        if val and role != "AXStaticText":
                            clean_v = " ".join(val.split())
                            if clean_v and len(clean_v) >= 1 and clean_v not in snippets[-3:] and len(snippets) < 700:
                                snippets.append(clean_v[:260])

                        kids = self._copy_attr(node, "AXChildren")
                        if kids:
                            try:
                                if self.cf.CFGetTypeID(kids) == self.cf.CFArrayGetTypeID():
                                    cnt = min(140, self.cf.CFArrayGetCount(kids))
                                    for idx in range(cnt):
                                        if budget[0] <= 0:
                                            break
                                        _walk_ui(self.cf.CFArrayGetValueAtIndex(kids, idx), depth + 1, now_in_dialog)
                            finally:
                                self.cf.CFRelease(kids)

                    for root_el, root_is_dlg in roots:
                        tp = self._copy_attr(root_el, "AXTitle")
                        if tp:
                            try:
                                t = self.read_cfstr(tp)
                                if t and t not in result["titles"]:
                                    result["titles"].append(t)
                            finally:
                                self.cf.CFRelease(tp)
                        _walk_ui(root_el, 0, in_dialog=root_is_dlg)

                    inputs.sort(
                        key=lambda it: (
                            1 if ("editor" in (it.get("title", "") + " " + it.get("role_desc", "")).lower() or it.get("role") == "AXTextArea") else 0,
                            int(it.get("w", 0)) * int(it.get("h", 0)),
                        ),
                        reverse=True,
                    )
                    result["controls"] = controls
                    result["inputs"] = inputs
                    result["urls"] = urls[:10]
                    result["text"] = "\n".join(snippets)[:10000]
                finally:
                    for root_el, _ in roots:
                        self.cf.CFRelease(root_el)
            except Exception:
                pass
            finally:
                self.cf.CFRelease(app_el)
            if result["controls"] or result["inputs"]:
                break
            if attempt == 0 and first_manual:
                time.sleep(0.22)
        return result

    def read_ax_app(self, pid: int, include_text_walk: bool = False) -> dict[str, Any]:
        """Inspect a running app via Accessibility (AXWindows, AXDocument, focused text)."""
        info: dict[str, Any] = {"titles": [], "document": "", "focused": "", "url": "", "text": ""}
        if not pid or not self._ensure() or not self.ax.AXIsProcessTrusted():
            return info

        app_el = self.ax.AXUIElementCreateApplication(int(pid))
        if not app_el:
            return info
        try:
            wins_ptr = self._copy_attr(app_el, "AXWindows")
            if wins_ptr:
                try:
                    cnt = min(8, self.cf.CFArrayGetCount(wins_ptr))
                    for i in range(cnt):
                        w = self.cf.CFArrayGetValueAtIndex(wins_ptr, i)
                        tp = self._copy_attr(w, "AXTitle")
                        if tp:
                            try:
                                t = self.read_cfstr(tp)
                                if t and t not in info["titles"]:
                                    info["titles"].append(t)
                            finally:
                                self.cf.CFRelease(tp)
                        if not info["document"]:
                            dp = self._copy_attr(w, "AXDocument")
                            if dp:
                                try:
                                    doc = self.read_cfstr(dp)
                                    if doc:
                                        info["document"] = doc
                                finally:
                                    self.cf.CFRelease(dp)
                finally:
                    self.cf.CFRelease(wins_ptr)

            foc_ptr = self._copy_attr(app_el, "AXFocusedUIElement")
            if foc_ptr:
                try:
                    for attr in ("AXSelectedText", "AXValue", "AXTitle", "AXDescription"):
                        ap = self._copy_attr(foc_ptr, attr)
                        if ap:
                            try:
                                txt = self.read_cfstr(ap, 1024)
                                if txt:
                                    if txt.startswith(("http://", "https://")) and not info["url"]:
                                        info["url"] = txt[:300]
                                    if not info["focused"]:
                                        info["focused"] = txt[:280]
                            finally:
                                self.cf.CFRelease(ap)
                finally:
                    self.cf.CFRelease(foc_ptr)

            if include_text_walk:
                fw = self._copy_attr(app_el, "AXFocusedWindow")
                if not fw and wins_ptr is None:
                    wins_p2 = self._copy_attr(app_el, "AXWindows")
                    if wins_p2:
                        try:
                            if self.cf.CFArrayGetCount(wins_p2) > 0:
                                fw = self.cf.CFArrayGetValueAtIndex(wins_p2, 0)
                                self.cf.CFRetain(fw)
                        finally:
                            self.cf.CFRelease(wins_p2)
                if fw:
                    try:
                        snippets: list[str] = []
                        urls: list[str] = []
                        self._walk_ax(fw, snippets, urls, depth=0, budget=[70])
                        if urls and not info["url"]:
                            info["url"] = urls[0][:300]
                        if snippets:
                            joined = " | ".join(snippets)
                            info["text"] = joined[:950]
                    finally:
                        self.cf.CFRelease(fw)
        except Exception:
            pass
        finally:
            self.cf.CFRelease(app_el)
        return info

    def _walk_ax(
        self,
        el: Any,
        snippets: list[str],
        urls: list[str],
        depth: int,
        budget: list[int],
    ) -> None:
        if depth > 7 or budget[0] <= 0 or sum(len(s) for s in snippets) >= 950:
            return
        budget[0] -= 1

        for attr in ("AXURL",):
            up = self._copy_attr(el, attr)
            if up:
                try:
                    u = self.read_cfstr(up, 512)
                    if u.startswith(("http://", "https://")) and u not in urls:
                        urls.append(u)
                finally:
                    self.cf.CFRelease(up)

        for attr in ("AXValue", "AXTitle"):
            tp = self._copy_attr(el, attr)
            if tp:
                try:
                    txt = " ".join(self.read_cfstr(tp, 512).split())
                    if txt and len(txt) >= 3:
                        if txt.startswith(("http://", "https://")) and not urls:
                            urls.append(txt)
                        elif txt not in snippets and len(snippets) < 28:
                            snippets.append(txt[:160])
                finally:
                    self.cf.CFRelease(tp)

        kids = self._copy_attr(el, "AXChildren")
        if kids:
            try:
                if self.cf.CFGetTypeID(kids) == self.cf.CFArrayGetTypeID():
                    cnt = min(14, self.cf.CFArrayGetCount(kids))
                    for i in range(cnt):
                        if budget[0] <= 0:
                            break
                        child = self.cf.CFArrayGetValueAtIndex(kids, i)
                        self._walk_ax(child, snippets, urls, depth + 1, budget)
            finally:
                self.cf.CFRelease(kids)


def _parse_lsappinfo(stdout: str) -> list[dict[str, Any]]:
    """Parse foreground GUI apps from `lsappinfo list` output."""
    apps: list[dict[str, Any]] = []
    for blk in _LSAPPINFO_BLOCK_RE.split(stdout or ""):
        if 'ApplicationType="Foreground"' not in blk and 'type="Foreground"' not in blk:
            continue
        m_name = re.search(r'^\s*\d+\)\s+"([^"]+)"', blk)
        m_bid = re.search(r'bundleID="([^"]+)"', blk)
        m_pid = re.search(r'pid\s*=\s*(\d+)', blk)
        name = (m_name.group(1) if m_name else "").strip()
        if not name or name.lower() in _NOISE_APP_NAMES or is_self_app(name):
            continue
        apps.append(
            {
                "name": name,
                "bundle_id": m_bid.group(1) if m_bid else "",
                "pid": int(m_pid.group(1)) if m_pid else 0,
            }
        )
    return apps


def _clean_doc_path(doc_val: str) -> str:
    if doc_val.startswith("file://"):
        from urllib.parse import unquote

        return unquote(doc_val[7:])
    return doc_val


@dataclass
class _CacheEntry:
    fetched_at: float
    data: Any


class AllAppsContextEngine:
    """Thread-safe cross-app macOS context aggregator with TTL caching and TCC guards."""

    def __init__(self, runner: Any = None, ax_bindings: _AXBindings | None = None) -> None:
        self._runner = runner or subprocess.run
        self._ax = ax_bindings or _AXBindings()
        self._cache: dict[str, _CacheEntry] = {}
        self._denied_until: dict[str, tuple[float, str]] = {}
        self._authorized_apps: set[str] = set()
        self._last_snapshot: dict[str, Any] | None = None

    def invalidate_cache(self, prefix: str = "") -> None:
        """Clear cached window/app context so fresh app/question switches are always read live."""
        if not prefix:
            self._cache.clear()
            return
        for k in [key for key in self._cache if key.startswith(prefix)]:
            self._cache.pop(k, None)

    def _get_cached(self, key: str, ttl: float) -> Any | None:
        ent = self._cache.get(key)
        if ent and (time.monotonic() - ent.fetched_at) < ttl:
            return ent.data
        return None

    def _set_cached(self, key: str, data: Any) -> Any:
        self._cache[key] = _CacheEntry(fetched_at=time.monotonic(), data=data)
        return data

    def _is_denied(self, app_key: str) -> str | None:
        ent = self._denied_until.get(app_key)
        if not ent:
            return None
        until, hint = ent
        if time.monotonic() < until:
            return hint
        self._denied_until.pop(app_key, None)
        return None

    def _mark_denied(self, app_key: str, hint: str, ttl: float = 120.0) -> None:
        self._denied_until[app_key] = (time.monotonic() + ttl, hint)

    def _run_osa(
        self,
        app_key: str,
        script: str,
        timeout: float = 2.5,
        lang: str = "JavaScript",
        explicit: bool = False,
    ) -> tuple[bool, str, str | None]:
        """Execute AppleScript/JXA with TCC permission caching and timeout protection."""
        if not explicit:
            denied = self._is_denied(app_key)
            if denied:
                return False, "", denied
        else:
            self._denied_until.pop(app_key, None)

        cmd = ["osascript"]
        if lang:
            cmd.extend(["-l", lang])
        cmd.extend(["-e", script])
        try:
            res = self._runner(cmd, capture_output=True, text=True, timeout=timeout)
            err = (res.stderr or "").strip()
            if res.returncode == 0:
                self._authorized_apps.add(app_key)
                self._denied_until.pop(app_key, None)
                return True, (res.stdout or "").strip(), None
            if "-1743" in err or "not authorized" in err.lower() or "not permitted" in err.lower():
                hint = f"System Settings -> Privacy & Security -> Automation -> allow {app_key}"
                self._mark_denied(app_key, hint, ttl=120.0)
                return False, "", hint
            return False, "", err or f"{app_key} query failed"
        except subprocess.TimeoutExpired:
            hint = f"Timed out waiting for {app_key} permission dialog in macOS"
            self._mark_denied(app_key, hint, ttl=90.0)
            return False, "", hint
        except Exception as e:
            return False, "", str(e)

    def get_running_apps_and_windows(self) -> dict[str, Any]:
        cached = self._get_cached("windows", ttl=4.0)
        if cached is not None:
            return cached

        if sys.platform == "win32":
            from backend.platform_win import get_foreground_app, list_visible_apps

            win_apps = list_visible_apps()
            front_ext = get_foreground_app()
            res = {"running_apps": win_apps, "front_external_app": front_ext}
            self._set_cached("windows", res)
            return res

        apps: list[dict[str, Any]] = []
        try:
            res = self._runner(["lsappinfo", "list"], capture_output=True, text=True, timeout=2.0)
            if res.returncode == 0:
                apps = _parse_lsappinfo(res.stdout)
        except Exception:
            apps = []

        cg_wins = self._ax.list_windows()
        by_pid: dict[int, list[str]] = {}
        by_app: dict[str, list[str]] = {}
        for w in cg_wins:
            t = w.get("title", "").strip()
            if not t:
                continue
            by_pid.setdefault(int(w.get("pid", 0)), [])
            if t not in by_pid[int(w.get("pid", 0))]:
                by_pid[int(w.get("pid", 0))].append(t)
            by_app.setdefault(w["app"].lower(), [])
            if t not in by_app[w["app"].lower()]:
                by_app[w["app"].lower()].append(t)

        # Attach window titles & AX document info to running GUI apps (max 10 apps)
        enriched_apps: list[dict[str, Any]] = []
        for a in apps[:14]:
            pid = int(a.get("pid") or 0)
            titles = list(by_pid.get(pid) or by_app.get(a["name"].lower()) or [])
            doc = ""
            url = ""
            if pid and (not titles or any(k in a["name"].lower() for k in ("code", "antigravity", "preview", "textedit", "chrome", "safari"))):
                ax_info = self._ax.read_ax_app(pid, include_text_walk=False)
                for t in ax_info.get("titles", []):
                    if t not in titles:
                        titles.append(t)
                doc = _clean_doc_path(ax_info.get("document", ""))
                url = ax_info.get("url", "")
            enriched_apps.append(
                {
                    "name": a["name"],
                    "bundle_id": a.get("bundle_id", ""),
                    "pid": pid,
                    "windows": titles[:6],
                    **({"document": doc} if doc else {}),
                    **({"url": url} if url else {}),
                }
            )

        # Include CGWindow apps that didn't appear in lsappinfo foreground list
        known_names = {a["name"].lower() for a in enriched_apps}
        for w in cg_wins:
            nm = w["app"]
            if nm.lower() not in known_names:
                known_names.add(nm.lower())
                enriched_apps.append(
                    {
                        "name": nm,
                        "bundle_id": "",
                        "pid": w["pid"],
                        "windows": by_app.get(nm.lower(), [])[:5],
                    }
                )

        front_ext = get_target_external_app()
        return self._set_cached(
            "windows",
            {"running_apps": enriched_apps, "front_external_app": front_ext},
        )

    def _running_app_map(self) -> dict[str, dict[str, Any]]:
        win_info = self.get_running_apps_and_windows()
        return {a["name"].lower(): a for a in win_info.get("running_apps", [])}

    def get_browser_context(self, explicit: bool = False) -> dict[str, Any]:
        ttl = 3.0 if explicit else 10.0
        if not explicit:
            cached = self._get_cached("browsers", ttl=ttl)
            if cached is not None:
                return cached

        running = self._running_app_map()
        out: dict[str, Any] = {"active_browsers": [], "tabs": [], "permissions_needed": []}

        # 1. Google Chrome / Arc / Brave (if running!)
        for cname in ("google chrome", "brave browser", "microsoft edge", "arc"):
            app_entry = running.get(cname)
            if not app_entry:
                continue
            disp = app_entry["name"]
            out["active_browsers"].append(disp)
            tabs: list[dict[str, str]] = []

            # Safe AX readout first (0 AppleScript popups)
            ax_info = self._ax.read_ax_app(int(app_entry.get("pid") or 0), include_text_walk=explicit)
            ax_url = ax_info.get("url", "")
            for wt in app_entry.get("windows", []):
                tabs.append({"browser": disp, "title": wt, "url": ax_url})

            # Deep JXA tab listing only when already authorized or explicitly requested
            if explicit or disp in self._authorized_apps:
                jxa = (
                    f'const b = Application({json.dumps(disp)});'
                    'const res = [];'
                    'for (const w of b.windows()) {'
                    '  for (const t of w.tabs()) {'
                    '    res.push({title: String(t.title()||""), url: String(t.url()||""), active: false});'
                    '    if (res.length >= 12) break;'
                    '  }'
                    '  if (res.length >= 12) break;'
                    '}'
                    'try { const at = b.windows[0].activeTab(); res.unshift({title: String(at.title()||""), url: String(at.url()||""), active: true}); } catch(e) {}'
                    'JSON.stringify(res);'
                )
                ok, raw, err = self._run_osa(disp, jxa, timeout=2.5, explicit=explicit)
                if ok and raw:
                    try:
                        parsed = json.loads(raw)
                        seen: set[tuple[str, str]] = set()
                        clean_tabs: list[dict[str, str]] = []
                        for item in parsed:
                            key = (item.get("title", ""), item.get("url", ""))
                            if key in seen or not (key[0] or key[1]):
                                continue
                            seen.add(key)
                            clean_tabs.append(
                                {
                                    "browser": disp,
                                    "title": item.get("title", "")[:140],
                                    "url": item.get("url", "")[:220],
                                    "active": bool(item.get("active", False)),
                                }
                            )
                        if clean_tabs:
                            tabs = clean_tabs[:10]
                    except Exception:
                        pass
                elif err:
                    out["permissions_needed"].append(err)

            out["tabs"].extend(tabs[:10])

        # 2. Safari (only if running!)
        if "safari" in running:
            app_entry = running["safari"]
            out["active_browsers"].append("Safari")
            if not (explicit or "Safari" in self._authorized_apps):
                sax = self._ax.read_ax_app(int(app_entry.get("pid") or 0), include_text_walk=False)
                for wt in app_entry.get("windows", []):
                    out["tabs"].append({"browser": "Safari", "title": wt, "url": sax.get("url", "")})
            else:
                jxa = (
                    'const s = Application("Safari");'
                    'const res = [];'
                    'for (const w of s.windows()) {'
                    '  for (const t of w.tabs()) {'
                    '    res.push({title: String(t.name()||""), url: String(t.url()||""), active: false});'
                    '    if (res.length >= 10) break;'
                    '  }'
                    '}'
                    'try { const ct = s.windows[0].currentTab(); res.unshift({title: String(ct.name()||""), url: String(ct.url()||""), active: true}); } catch(e) {}'
                    'JSON.stringify(res);'
                )
                ok, raw, err = self._run_osa("Safari", jxa, timeout=2.5, explicit=explicit)
                if ok and raw:
                    try:
                        for item in json.loads(raw)[:8]:
                            out["tabs"].append(
                                {
                                    "browser": "Safari",
                                    "title": item.get("title", "")[:140],
                                    "url": item.get("url", "")[:220],
                                    "active": bool(item.get("active", False)),
                                }
                            )
                    except Exception:
                        pass
                elif err:
                    for wt in app_entry.get("windows", []):
                        out["tabs"].append({"browser": "Safari", "title": wt, "url": ""})
                    out["permissions_needed"].append(err)

        return self._set_cached("browsers", out)

    def get_finder_context(self, explicit: bool = False) -> dict[str, Any]:
        if not explicit:
            cached = self._get_cached("finder", ttl=12.0)
            if cached is not None:
                return cached

        running = self._running_app_map()
        if "finder" not in running:
            return self._set_cached("finder", {"running": False, "folder": "", "selected": []})

        out: dict[str, Any] = {
            "running": True,
            "folder": "",
            "selected": [],
            "windows": running["finder"].get("windows", []),
        }
        if explicit or "Finder" in self._authorized_apps:
            osa = (
                'tell application "Finder"\n'
                '  set p to ""\n'
                '  try\n'
                '    set p to POSIX path of (insertion location as alias)\n'
                '  end try\n'
                '  set sels to {}\n'
                '  try\n'
                '    repeat with itm in (selection as list)\n'
                '      set end of sels to POSIX path of (itm as alias)\n'
                '    end repeat\n'
                '  end try\n'
                '  return p & "|||" & (sels as string)\n'
                'end tell'
            )
            ok, raw, err = self._run_osa("Finder", osa, timeout=2.0, lang="", explicit=explicit)
            if ok:
                folder, _, sels = raw.partition("|||")
                out["folder"] = folder.strip()
                if sels.strip():
                    out["selected"] = [s.strip() for s in sels.split(",") if s.strip()][:10]
            elif err:
                out["permission_needed"] = err

        return self._set_cached("finder", out)

    def get_media_context(self, explicit: bool = False) -> dict[str, Any]:
        if not explicit:
            cached = self._get_cached("media", ttl=8.0)
            if cached is not None:
                return cached

        running = self._running_app_map()
        out: dict[str, Any] = {"playing": False, "app": "", "track": "", "artist": "", "state": "idle"}

        for player in ("Spotify", "Music"):
            if player.lower() not in running:
                continue
            if not (explicit or player in self._authorized_apps):
                wins = running[player.lower()].get("windows", [])
                if wins:
                    out.update({"app": player, "state": "open", "track": wins[0]})
                continue
            jxa = (
                f'const m = Application({json.dumps(player)});'
                'const st = String(m.playerState());'
                'let tr = "", ar = "", al = "";'
                'try { const c = m.currentTrack(); tr = String(c.name()||""); ar = String(c.artist()||""); al = String(c.album()||""); } catch(e){}'
                'JSON.stringify({state: st, track: tr, artist: ar, album: al});'
            )
            ok, raw, err = self._run_osa(player, jxa, timeout=2.0, explicit=explicit)
            if ok and raw:
                try:
                    d = json.loads(raw)
                    out.update(
                        {
                            "app": player,
                            "state": d.get("state", "stopped"),
                            "playing": "play" in str(d.get("state", "")).lower(),
                            "track": d.get("track", ""),
                            "artist": d.get("artist", ""),
                            "album": d.get("album", ""),
                        }
                    )
                    return self._set_cached("media", out)
                except Exception:
                    pass
            elif err:
                out["permission_needed"] = err

        if "saavn" in running:
            wins = running["saavn"].get("windows", [])
            out["app"] = "Saavn"
            out["state"] = "open"
            out["track"] = wins[0] if wins else "JioSaavn"

        return self._set_cached("media", out)

    def get_dev_context(self) -> dict[str, Any]:
        cached = self._get_cached("dev", ttl=8.0)
        if cached is not None:
            return cached

        running = self._running_app_map()
        ides: list[dict[str, Any]] = []
        for nm, app in running.items():
            if any(k in nm for k in ("antigravity", "visual studio code", "opencode", "leetcode", "xcode")):
                ides.append(
                    {
                        "app": app["name"],
                        "windows": app.get("windows", [])[:4],
                        "document": app.get("document", ""),
                    }
                )

        services: list[str] = []
        terminals: list[dict[str, Any]] = []
        try:
            res = self._runner(["ps", "-eo", "pid,comm,args"], capture_output=True, text=True, timeout=2.0)
            if res.returncode == 0:
                term_pids: list[str] = []
                for ln in res.stdout.splitlines()[1:]:
                    low = ln.lower()
                    if "ollama serve" in low and "Ollama" not in services:
                        services.append("Ollama")
                    elif "com.docker.backend" in low and "Docker" not in services:
                        services.append("Docker")
                    elif "backend.main" in low and "Jarvis Core" not in services:
                        services.append("Jarvis Core")
                    elif any(k in low for k in ("vite", "next-server", "uvicorn")) and len(services) < 8:
                        parts = ln.strip().split(None, 2)
                        if len(parts) == 3:
                            services.append(parts[2][:70])
                    if ("-zsh" in low or "/bin/zsh" in low or "/bin/bash" in low) and len(term_pids) < 6:
                        parts = ln.strip().split(None, 2)
                        if parts:
                            term_pids.append(parts[0])
                if term_pids and "terminal" in running:
                    lsof_res = self._runner(
                        ["lsof", "-a", "-p", ",".join(term_pids), "-d", "cwd", "-Fn"],
                        capture_output=True,
                        text=True,
                        timeout=1.5,
                    )
                    if lsof_res.returncode == 0:
                        cwds = [
                            line[1:]
                            for line in lsof_res.stdout.splitlines()
                            if line.startswith("n/") and line[1:] not in ("/", "/private")
                        ]
                        for c in list(dict.fromkeys(cwds))[:4]:
                            terminals.append({"cwd": c})
        except Exception:
            pass

        return self._set_cached("dev", {"ides": ides, "terminals": terminals, "services": services})

    def get_pim_context(self, scope: str = "pim", explicit: bool = False) -> dict[str, Any]:
        """Retrieve Calendar, Reminders, Notes, and Mail context without forced hangs."""
        if not explicit:
            cached = self._get_cached(f"pim:{scope}", ttl=35.0)
            if cached is not None:
                return cached

        out: dict[str, Any] = {
            "calendar_events": [],
            "reminders": [],
            "notes": [],
            "mail_unread_count": None,
            "mail_recent": [],
            "permissions_needed": [],
        }

        # 1. Calendar + Reminders via native EventKit helper (`bin/mac_pim`)
        want_cal = scope in ("all", "pim", "calendar")
        want_rem = scope in ("all", "pim", "reminders")
        if (want_cal or want_rem) and MAC_PIM_BIN.exists():
            args = [str(MAC_PIM_BIN)]
            if explicit and scope in ("calendar", "reminders", "pim"):
                args.append("--request")
            try:
                res = self._runner(args, capture_output=True, text=True, timeout=6.0 if explicit else 2.5)
                if res.returncode == 0 and res.stdout.strip():
                    d = json.loads(res.stdout.strip())
                    if want_cal:
                        out["calendar_events"] = d.get("events", [])[:8]
                        cs = d.get("calendar_status", "")
                        if cs in ("denied", "not_determined", "restricted") and (explicit or scope == "calendar"):
                            out["permissions_needed"].append(
                                f"Calendar access ({cs}): System Settings -> Privacy & Security -> Calendars -> allow Jarvis"
                            )
                    if want_rem:
                        out["reminders"] = d.get("reminders", [])[:10]
                        rs = d.get("reminders_status", "")
                        if rs in ("denied", "not_determined", "restricted") and (explicit or scope == "reminders"):
                            out["permissions_needed"].append(
                                f"Reminders access ({rs}): System Settings -> Privacy & Security -> Reminders -> allow Jarvis"
                            )
            except Exception:
                pass

        running = self._running_app_map()

        # 2. Apple Notes (query only if already running OR explicitly requested!)
        want_notes = scope in ("all", "pim", "notes")
        notes_running = "notes" in running
        if want_notes and (notes_running or (explicit and scope == "notes")):
            jxa = (
                'const n = Application("Notes");'
                'const list = [];'
                'for (const item of n.notes()) {'
                '  if (list.length >= 8) break;'
                '  list.push({title: String(item.name()||""), body: String(item.plaintext()||"").slice(0, 140)});'
                '}'
                'JSON.stringify(list);'
            )
            ok, raw, err = self._run_osa("Notes", jxa, timeout=3.0, explicit=explicit)
            if ok and raw:
                try:
                    out["notes"] = json.loads(raw)[:8]
                except Exception:
                    pass
            elif err:
                out["permissions_needed"].append(err)

        # 3. Apple Mail (query only if already running OR explicitly requested!)
        want_mail = scope in ("all", "pim", "mail")
        mail_running = "mail" in running
        if want_mail and (mail_running or (explicit and scope == "mail")):
            jxa = (
                'const m = Application("Mail");'
                'const ib = m.inbox;'
                'const unread = ib.unreadCount();'
                'const msgs = ib.messages();'
                'const items = [];'
                'const lim = Math.min(msgs.length, 6);'
                'for (let i = 0; i < lim; i++) {'
                '  const msg = msgs[i];'
                '  items.push({subject: String(msg.subject()||""), sender: String(msg.sender()||""), read: Boolean(msg.readStatus())});'
                '}'
                'JSON.stringify({unread: unread, recent: items});'
            )
            ok, raw, err = self._run_osa("Mail", jxa, timeout=3.5, explicit=explicit)
            if ok and raw:
                try:
                    md = json.loads(raw)
                    out["mail_unread_count"] = md.get("unread")
                    out["mail_recent"] = md.get("recent", [])[:6]
                except Exception:
                    pass
            elif err:
                out["permissions_needed"].append(err)

        return self._set_cached(f"pim:{scope}", out)

    def get_front_app_detail(self, app_name: str | None = None, explicit: bool = True) -> dict[str, Any]:
        """Read rich Accessibility details (+ windows/document/URL/text) for any running app."""
        running = self._running_app_map()
        target_entry: dict[str, Any] | None = None
        if app_name:
            q = app_name.strip().lower()
            target_entry = running.get(q)
            if not target_entry:
                for k, v in running.items():
                    if q in k or k in q:
                        target_entry = v
                        break
        if not target_entry:
            ext = get_target_external_app()
            if ext:
                target_entry = running.get(ext.lower())
        if not target_entry and running:
            target_entry = next(iter(running.values()))
        if not target_entry:
            return {"app": app_name or "None", "running": False, "windows": [], "text": ""}

        pid = int(target_entry.get("pid") or 0)
        ax_info = self._ax.read_ax_app(pid, include_text_walk=explicit)
        win_match = self.get_window_for_app(target_entry["name"])
        return {
            "app": target_entry["name"],
            "running": True,
            "pid": pid,
            "window_id": win_match.get("window_id", 0) if win_match else 0,
            "bounds": win_match.get("bounds", {}) if win_match else {},
            "windows": ax_info.get("titles") or target_entry.get("windows", []),
            "document": _clean_doc_path(ax_info.get("document", "")) or target_entry.get("document", ""),
            "url": ax_info.get("url", "") or target_entry.get("url", ""),
            "focused": ax_info.get("focused", ""),
            "text": ax_info.get("text", ""),
        }

    def get_window_for_app(self, app_name: str | None) -> dict[str, Any] | None:
        """Return the largest visible window_id + bounds matching app_name."""
        if not app_name:
            return None
        q = app_name.strip().lower()
        best: dict[str, Any] | None = None
        best_area = -1
        for w in self._ax.list_windows():
            nm = w.get("app", "").lower()
            if q == nm or q in nm or nm in q:
                b = w.get("bounds") or {}
                area = int(b.get("w", 0)) * int(b.get("h", 0))
                if area > best_area and int(w.get("window_id", 0)) > 0:
                    best = w
                    best_area = area
        return best

    def inspect_app_ui(self, app_name: str | None = None) -> dict[str, Any]:
        """Return interactive AX controls, editors/inputs with screen bounds, and text for app_name."""
        running = self._running_app_map()
        target: dict[str, Any] | None = None
        if app_name:
            q = app_name.strip().lower()
            target = running.get(q) or next((v for k, v in running.items() if q in k or k in q), None)
        if not target:
            ext = get_target_external_app()
            if ext:
                target = running.get(ext.lower())
        if not target:
            return {"ok": False, "error": f"{app_name or 'Target app'} is not running."}
        pid = int(target.get("pid") or 0)
        ui = self._ax.inspect_app_ui(pid)
        win = self.get_window_for_app(target["name"])
        return {
            "ok": True,
            "app": target["name"],
            "pid": pid,
            "window_id": win.get("window_id", 0) if win else 0,
            "window_bounds": win.get("bounds", {}) if win else {},
            **ui,
        }

    def get_snapshot(
        self,
        scope: str = "all",
        app_name: str | None = None,
        explicit: bool = False,
        force: bool = False,
    ) -> dict[str, Any]:
        """Collect unified cross-app snapshot synchronously (called via to_thread in async paths)."""
        sc = (scope or "all").strip().lower()
        cache_key = f"snap:{sc}:{app_name or ''}"
        if not explicit and not force:
            cached = self._get_cached(cache_key, ttl=8.0)
            if cached is not None:
                return cached

        win_data = self.get_running_apps_and_windows()
        running_apps = win_data.get("running_apps", [])

        browsers = self.get_browser_context(explicit=explicit) if sc in ("all", "browsers") else {}
        finder = self.get_finder_context(explicit=explicit) if sc in ("all", "finder") else {}
        media = self.get_media_context(explicit=explicit) if sc in ("all", "media") else {}
        dev = self.get_dev_context() if sc in ("all", "dev") else {}
        pim = self.get_pim_context(scope=sc if sc in ("calendar", "reminders", "notes", "mail", "pim") else "pim", explicit=explicit) if sc in ("all", "pim", "calendar", "reminders", "notes", "mail") else {}
        front = self.get_front_app_detail(app_name=app_name, explicit=explicit) if sc in ("all", "front_app", "windows") or app_name else {}

        perms: list[str] = []
        for src in (browsers, finder, media, pim):
            if not isinstance(src, dict):
                continue
            if src.get("permission_needed"):
                perms.append(src["permission_needed"])
            for p in src.get("permissions_needed", []):
                if p and p not in perms:
                    perms.append(p)

        snap = {
            "ok": True,
            "scope": sc,
            "timestamp": time.time(),
            "front_external_app": win_data.get("front_external_app") or front.get("app") or "",
            "running_apps": running_apps,
            "front_app": front,
            "browsers": browsers,
            "finder": finder,
            "media": media,
            "dev": dev,
            "pim": pim,
            "permissions_needed": list(dict.fromkeys(perms)),
            "summary": {
                "open_apps_count": len(running_apps),
                "open_app_names": [a["name"] for a in running_apps[:10]],
                "browser_tabs_count": len(browsers.get("tabs", [])) if isinstance(browsers, dict) else 0,
                "active_ide_count": len(dev.get("ides", [])) if isinstance(dev, dict) else 0,
                "services": dev.get("services", []) if isinstance(dev, dict) else [],
                "media_playing": bool(media.get("playing")) if isinstance(media, dict) else False,
                "media_track": media.get("track", "") if isinstance(media, dict) else "",
                "events_count": len(pim.get("calendar_events", [])) if isinstance(pim, dict) else 0,
                "reminders_count": len(pim.get("reminders", [])) if isinstance(pim, dict) else 0,
                "notes_count": len(pim.get("notes", [])) if isinstance(pim, dict) else 0,
                "unread_mail": pim.get("mail_unread_count") if isinstance(pim, dict) else None,
            },
        }
        self._last_snapshot = snap
        return self._set_cached(cache_key, snap)

    async def get_snapshot_async(
        self,
        scope: str = "all",
        app_name: str | None = None,
        explicit: bool = False,
        force: bool = False,
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self.get_snapshot, scope, app_name, explicit, force)

    def format_for_llm(self, snap: dict[str, Any], max_chars: int = 1150) -> str:
        """Compact structured cross-app summary for system prompt or tool output."""
        if not snap:
            return ""
        lines: list[str] = []
        apps = snap.get("running_apps", [])
        if apps:
            desc = []
            for a in apps[:8]:
                wt = (a.get("windows") or [])[:1]
                doc = a.get("document", "")
                extra = wt[0][:45] if wt else (doc.rsplit("/", 1)[-1] if doc else "")
                desc.append(f"{a['name']}({extra})" if extra else a["name"])
            lines.append("OpenApps: " + ", ".join(desc))

        front = snap.get("front_app") or {}
        if front.get("app"):
            fbits = [front["app"]]
            if front.get("windows"):
                fbits.append(f"win='{front['windows'][0][:55]}'")
            if front.get("url"):
                fbits.append(f"url={front['url'][:80]}")
            if front.get("document"):
                fbits.append(f"doc={front['document'][:80]}")
            if front.get("text"):
                fbits.append(f"text='{front['text'][:200]}'")
            lines.append("ActiveApp: " + " ".join(fbits))

        tabs = (snap.get("browsers") or {}).get("tabs", [])
        if tabs:
            tstr = "; ".join(
                f"[{t.get('browser')}] {t.get('title','')[:42]} ({t.get('url','')[:55]})"
                for t in tabs[:5]
            )
            lines.append("BrowserTabs: " + tstr)

        finder = snap.get("finder") or {}
        if finder.get("folder"):
            sel = ", ".join(s.rsplit("/", 1)[-1] for s in finder.get("selected", [])[:4])
            lines.append(f"Finder: {finder['folder']}" + (f" [selected: {sel}]" if sel else ""))

        media = snap.get("media") or {}
        if media.get("track"):
            lines.append(
                f"Media({media.get('app')}, {media.get('state')}): {media.get('track')} - {media.get('artist','')}"
            )

        dev = snap.get("dev") or {}
        if dev.get("services") or dev.get("terminals"):
            terms = [t["cwd"].rsplit("/", 1)[-1] for t in dev.get("terminals", [])[:3]]
            lines.append(
                f"Dev: services={','.join(dev.get('services',[])[:5])}"
                + (f" terminal_dirs={','.join(terms)}" if terms else "")
            )

        pim = snap.get("pim") or {}
        if pim.get("calendar_events"):
            evs = "; ".join(f"{e.get('title')}@{e.get('start','')[:16]}" for e in pim["calendar_events"][:4])
            lines.append("Calendar: " + evs)
        if pim.get("reminders"):
            rems = "; ".join(r.get("title", "")[:40] for r in pim["reminders"][:5])
            lines.append("Reminders: " + rems)
        if pim.get("notes"):
            nts = "; ".join(f"{n.get('title')}: {n.get('body','')[:45]}" for n in pim["notes"][:4])
            lines.append("Notes: " + nts)
        if pim.get("mail_unread_count") is not None:
            rec = "; ".join(f"{m.get('sender','').split('<')[0].strip()}: {m.get('subject','')[:40]}" for m in pim.get("mail_recent", [])[:3])
            lines.append(f"Mail(unread={pim['mail_unread_count']}): {rec}")

        perms = snap.get("permissions_needed") or []
        if perms:
            lines.append("PermissionsNeeded: " + " | ".join(perms[:3]))

        text = "\n".join(lines)
        return text[:max_chars]

    def answer_fast(self, query: str) -> str | None:
        """Deterministic fast-path English answer for common cross-app queries."""
        q = (query or "").lower().strip()
        if not q:
            return None

        if any(p in q for p in ("what apps are open", "which apps are open", "open apps", "kya kya open", "kya kya khula", "konsa app", "kaun sa app", "active windows", "running apps", "sare apps", "connected apps")):
            snap = self.get_snapshot(scope="all", explicit=True)
            names = snap["summary"]["open_app_names"]
            if not names:
                return "No external foreground applications are currently open, sir."
            front = snap.get("front_external_app") or names[0]
            return f"You currently have {len(names)} apps open, Priyanshu: {', '.join(names[:7])}. Active focus is on {front}."

        if any(p in q for p in ("chrome me kya", "chrome tab", "browser tab", "safari tab", "kya browse", "which tab", "what tab", "open tabs")):
            snap = self.get_snapshot(scope="browsers", explicit=True)
            tabs = (snap.get("browsers") or {}).get("tabs", [])
            if tabs:
                top = "; ".join(f"{t.get('title','')[:45]}" for t in tabs[:4])
                return f"Your open browser tabs are: {top}."
            perms = snap.get("permissions_needed", [])
            if perms:
                return f"I spotted your browser open, Priyanshu, but need macOS permission: {perms[0]}."
            return "No active browser tabs detected right now, sir."

        if any(p in q for p in ("what song", "which song", "now playing", "konsa song", "kaun sa gaana", "gana chal", "spotify", "music playing")):
            snap = self.get_snapshot(scope="media", explicit=True)
            m = snap.get("media") or {}
            if m.get("track"):
                return f"{m.get('app','Media')} is {m.get('state','active')}: {m['track']} by {m.get('artist','unknown artist')}, Priyanshu."
            return "No media player is actively reporting a track at the moment, sir."

        if any(p in q for p in ("finder me kya", "finder folder", "selected in finder", "which folder")):
            snap = self.get_snapshot(scope="finder", explicit=True)
            f = snap.get("finder") or {}
            if f.get("folder"):
                sel = f.get("selected", [])
                extra = f" Selected: {', '.join(s.rsplit('/',1)[-1] for s in sel[:3])}." if sel else ""
                return f"Finder is currently at {f['folder']}.{extra}"
            if f.get("windows"):
                return f"Finder is open on: {', '.join(f['windows'][:3])}."
            return "Finder has no open window right now, sir."

        if any(p in q for p in ("my calendar", "today schedule", "upcoming events", "calendar events", "aaj ka schedule", "aaj kya event")):
            snap = self.get_snapshot(scope="calendar", explicit=True)
            evs = (snap.get("pim") or {}).get("calendar_events", [])
            if evs:
                desc = "; ".join(f"{e['title']} at {e['start'][:16]}" for e in evs[:4])
                return f"Your upcoming calendar events, Priyanshu: {desc}."
            perms = snap.get("permissions_needed", [])
            if perms:
                return f"To read your schedule, please allow {perms[0]}."
            return "Your Calendar has no upcoming events in the next 7 days, sir."

        if any(p in q for p in ("my reminders", "pending tasks", "mere reminders", "todo list", "to-do")):
            snap = self.get_snapshot(scope="reminders", explicit=True)
            rems = (snap.get("pim") or {}).get("reminders", [])
            if rems:
                desc = "; ".join(r["title"][:45] for r in rems[:5])
                return f"Your pending reminders, Priyanshu: {desc}."
            perms = snap.get("permissions_needed", [])
            if perms:
                return f"Please grant access first: {perms[0]}."
            return "You have no incomplete reminders right now, sir."

        if any(p in q for p in ("my notes", "mere notes", "recent notes", "check notes")):
            snap = self.get_snapshot(scope="notes", explicit=True)
            notes = (snap.get("pim") or {}).get("notes", [])
            if notes:
                desc = "; ".join(n["title"][:40] for n in notes[:4])
                return f"Your recent Apple Notes are: {desc}."
            perms = snap.get("permissions_needed", [])
            if perms:
                return f"Please allow Notes access in {perms[0]}."
            return "No recent notes were returned, sir."

        if any(p in q for p in ("unread email", "check email", "mere email", "mere mail", "inbox check", "any new email", "mails")):
            snap = self.get_snapshot(scope="mail", explicit=True)
            pim = snap.get("pim") or {}
            cnt = pim.get("mail_unread_count")
            if cnt is not None:
                rec = pim.get("mail_recent", [])
                desc = "; ".join(f"{m.get('sender','').split('<')[0].strip()}: {m.get('subject','')[:38]}" for m in rec[:3])
                return f"You have {cnt} unread emails, Priyanshu. Recent: {desc}." if desc else f"You have {cnt} unread emails, sir."
            perms = snap.get("permissions_needed", [])
            if perms:
                return f"To check your inbox, please enable {perms[0]}."
            return "Apple Mail has no unread information available right now, sir."

        return None
