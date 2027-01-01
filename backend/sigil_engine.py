"""High-Accuracy Aspect-Aware $1 + $P Hybrid Air-Drawn Sigil / Shape Recognizer."""

from __future__ import annotations

import json
import math
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

from backend.config import ROOT_DIR

DATA_DIR = ROOT_DIR / "data"
CUSTOM_SIGILS_PATH = DATA_DIR / "sigil_templates.json"
_LOCK = threading.Lock()
RESAMPLE_N = 64

SIGIL_META: dict[str, dict[str, str]] = {
    "circle": {"label": "Circle (Arc Halo)", "action": "fx:halo", "hint": "Draw a smooth closed loop"},
    "hourglass": {"label": "Hourglass (Time Freeze)", "action": "spin:toggle", "hint": "Top bar -> cross -> bottom bar"},
    "bowtie": {"label": "Bowtie (X-Ray Mirror)", "action": "scan:toggle", "hint": "Left vertical -> cross -> right vertical"},
    "triangle": {"label": "Triangle (Transformer 3D)", "action": "model:transformer", "hint": "3 sharp vertices closed"},
    "square": {"label": "Square (Spatial Cards)", "action": "spatial:toggle", "hint": "Box frame with 4 corners"},
    "star": {"label": "Star (Optics Theme)", "action": "theme:cycle", "hint": "5-point continuous star"},
    "lightning": {"label": "Lightning (Solve Screen)", "action": "solve_screen", "hint": "Sharp zig-zag bolt"},
    "spiral": {"label": "Spiral (Vortex Reset)", "action": "reset_vortex", "hint": "Inward/outward coil"},
}


def _lerp_poly(vertices: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return resample_points([{"x": x, "y": y} for x, y in vertices], RESAMPLE_N)


def resample_points(points: list[dict[str, float]] | list[tuple[float, float]], n: int = RESAMPLE_N) -> list[tuple[float, float]]:
    """Resample 2D stroke into n equidistant arc-length points."""
    pts: list[tuple[float, float]] = []
    for p in points:
        if isinstance(p, dict):
            pts.append((float(p.get("x", 0.0)), float(p.get("y", 0.0))))
        else:
            pts.append((float(p[0]), float(p[1])))
    if len(pts) < 2:
        return pts * n if pts else [(0.0, 0.0)] * n

    total_len = 0.0
    segs: list[float] = []
    for i in range(1, len(pts)):
        d = math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
        segs.append(d)
        total_len += d
    if total_len < 1e-6:
        return [pts[0]] * n

    step = total_len / max(1, n - 1)
    out = [pts[0]]
    accum = 0.0
    src = list(pts)
    i = 1
    while i < len(src):
        d = math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1])
        if accum + d >= step and d > 1e-9:
            t = (step - accum) / d
            nx = src[i - 1][0] + t * (src[i][0] - src[i - 1][0])
            ny = src[i - 1][1] + t * (src[i][1] - src[i - 1][1])
            q = (nx, ny)
            out.append(q)
            src.insert(i, q)
            accum = 0.0
            i += 1
        else:
            accum += d
            i += 1
    while len(out) < n:
        out.append(pts[-1])
    return out[:n]


def normalize_points(pts: list[tuple[float, float]]) -> tuple[list[tuple[float, float]], float, float]:
    """Translate centroid to origin and uniformly scale by max bounding dimension (aspect-preserving)."""
    n = len(pts)
    cx = sum(p[0] for p in pts) / n
    cy = sum(p[1] for p in pts) / n
    centered = [(p[0] - cx, p[1] - cy) for p in pts]
    xs = [p[0] for p in centered]
    ys = [p[1] for p in centered]
    w = max(xs) - min(xs)
    h = max(ys) - min(ys)
    scale = max(w, h, 1e-4)
    norm = [(x / scale, y / scale) for x, y in centered]
    aspect = h / max(w, 1e-4)
    closure = math.hypot(norm[0][0] - norm[-1][0], norm[0][1] - norm[-1][1])
    return norm, aspect, closure


def _rotate(pts: list[tuple[float, float]], rad: float) -> list[tuple[float, float]]:
    if abs(rad) < 1e-6:
        return pts
    c, s = math.cos(rad), math.sin(rad)
    return [(x * c - y * s, x * s + y * c) for x, y in pts]


def _rms_ordered(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> float:
    s = 0.0
    for (ax, ay), (bx, by) in zip(a, b):
        dx = ax - bx
        dy = ay - by
        s += dx * dx + dy * dy
    return math.sqrt(s / len(a))


def _cloud_dist(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> float:
    """Symmetric subsampled Chamfer RMS distance ($P flavor, start-corner invariant)."""
    step = 2
    sub_a = a[::step]
    sub_b = b[::step]

    def one_way(u: list[tuple[float, float]], v: list[tuple[float, float]]) -> float:
        acc = 0.0
        for ux, uy in u:
            best = 1e9
            for vx, vy in v:
                d2 = (ux - vx) ** 2 + (uy - vy) ** 2
                if d2 < best:
                    best = d2
            acc += best
        return math.sqrt(acc / len(u))

    return 0.5 * (one_way(sub_a, sub_b) + one_way(sub_b, sub_a))


def _build_builtin_templates() -> list[dict[str, Any]]:
    raw: list[tuple[str, list[tuple[float, float]]]] = []

    # 1. Circle (CW & CCW)
    circ = [(math.cos(2 * math.pi * i / 48), math.sin(2 * math.pi * i / 48)) for i in range(49)]
    raw.append(("circle", circ))

    # 2. Hourglass (portrait top/bottom bars + X cross, full & Z-style)
    raw.append(("hourglass", [(-0.34, -0.50), (0.34, -0.50), (-0.34, 0.50), (0.34, 0.50), (-0.34, -0.50)]))
    raw.append(("hourglass", [(0.34, -0.50), (-0.34, -0.50), (0.34, 0.50), (-0.34, 0.50), (0.34, -0.50)]))
    raw.append(("hourglass", [(-0.34, -0.50), (0.34, -0.50), (-0.34, 0.50), (0.34, 0.50)]))

    # 3. Bowtie (landscape left/right bars + X cross)
    raw.append(("bowtie", [(-0.50, -0.34), (-0.50, 0.34), (0.50, -0.34), (0.50, 0.34), (-0.50, -0.34)]))
    raw.append(("bowtie", [(-0.50, 0.34), (-0.50, -0.34), (0.50, 0.34), (0.50, -0.34), (-0.50, 0.34)]))
    raw.append(("bowtie", [(-0.50, -0.34), (-0.50, 0.34), (0.50, -0.34), (0.50, 0.34)]))

    # 4. Triangle
    raw.append(("triangle", [(0.0, -0.48), (0.46, 0.42), (-0.46, 0.42), (0.0, -0.48)]))

    # 5. Square
    raw.append(("square", [(-0.44, -0.44), (0.44, -0.44), (0.44, 0.44), (-0.44, 0.44), (-0.44, -0.44)]))

    # 6. 5-point Star
    raw.append(("star", [(0.0, -0.50), (0.32, 0.46), (-0.48, -0.14), (0.48, -0.14), (-0.32, 0.46), (0.0, -0.50)]))

    # 7. Lightning bolt (open stroke)
    raw.append(("lightning", [(0.22, -0.50), (-0.22, 0.02), (0.14, 0.02), (-0.24, 0.50)]))
    raw.append(("lightning", [(-0.18, -0.50), (0.20, 0.02), (-0.14, 0.02), (0.22, 0.50)]))

    # 8. Spiral (2.1 turns)
    spiral_pts = []
    for i in range(60):
        t = i / 59.0
        ang = t * 2.1 * 2 * math.pi
        r = 0.08 + 0.44 * t
        spiral_pts.append((math.cos(ang) * r, math.sin(ang) * r))
    raw.append(("spiral", spiral_pts))

    templates = []
    for label, poly in raw:
        res = _lerp_poly(poly)
        norm, aspect, closure = normalize_points(res)
        templates.append({"label": label, "pts": norm, "aspect": aspect, "closure": closure, "custom": False})
    return templates


BUILTIN_TEMPLATES = _build_builtin_templates()


def load_custom_templates() -> list[dict[str, Any]]:
    if not CUSTOM_SIGILS_PATH.exists():
        return []
    try:
        data = json.loads(CUSTOM_SIGILS_PATH.read_text(encoding="utf-8"))
        out = []
        for item in data if isinstance(data, list) else []:
            pts = [(float(p[0]), float(p[1])) for p in item.get("pts", [])]
            if len(pts) == RESAMPLE_N:
                out.append(
                    {
                        "label": str(item["label"]),
                        "pts": pts,
                        "aspect": float(item.get("aspect", 1.0)),
                        "closure": float(item.get("closure", 0.2)),
                        "custom": True,
                    }
                )
        return out
    except Exception:
        return []


def record_custom_sigil(label: str, raw_points: list[dict[str, float]]) -> dict[str, Any]:
    clean_label = label.strip().lower()
    if clean_label not in SIGIL_META:
        return {"ok": False, "error": f"Unknown sigil '{label}'"}
    if len(raw_points) < 6:
        return {"ok": False, "error": "Stroke too short"}
    res = resample_points(raw_points, RESAMPLE_N)
    norm, aspect, closure = normalize_points(res)
    entry = {
        "label": clean_label,
        "pts": [[round(x, 5), round(y, 5)] for x, y in norm],
        "aspect": round(aspect, 4),
        "closure": round(closure, 4),
    }
    with _LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        existing = []
        if CUSTOM_SIGILS_PATH.exists():
            try:
                existing = json.loads(CUSTOM_SIGILS_PATH.read_text(encoding="utf-8"))
            except Exception:
                existing = []
        existing.append(entry)
        existing = existing[-160:]
        fd, tmp = tempfile.mkstemp(dir=str(DATA_DIR), prefix=".sigils_", suffix=".tmp")
        try:
            try:
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, 0o600)
            except OSError:
                pass
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(existing, fh)
            os.chmod(tmp, 0o600)
            os.replace(tmp, CUSTOM_SIGILS_PATH)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
    return {"ok": True, "label": clean_label, "total_custom": len(existing)}


def classify_sigil(raw_points: list[dict[str, float]] | list[tuple[float, float]]) -> dict[str, Any]:
    """Classify a 2D air-drawn stroke using aspect-preserving $1 + $P bidirectional matching."""
    if len(raw_points) < 6:
        return {"ok": False, "label": None, "confidence": 0.0, "reason": "Stroke too short"}

    res = resample_points(raw_points, RESAMPLE_N)
    norm, aspect, closure = normalize_points(res)
    norm_rev = list(reversed(norm))
    angles = (-0.30, -0.15, 0.0, 0.15, 0.30)

    best_by_label: dict[str, float] = {}
    all_templates = BUILTIN_TEMPLATES + load_custom_templates()

    for tmpl in all_templates:
        t_pts = tmpl["pts"]
        min_ord = 1e9
        min_cld = 1e9
        for rad in angles:
            rot_f = _rotate(norm, rad)
            rot_r = _rotate(norm_rev, rad)
            d_ord = min(_rms_ordered(rot_f, t_pts), _rms_ordered(rot_r, t_pts))
            if d_ord < min_ord:
                min_ord = d_ord
            d_cld = _cloud_dist(rot_f, t_pts)
            if d_cld < min_cld:
                min_cld = d_cld

        aspect_pen = 0.11 * abs(math.log(max(0.2, aspect) / max(0.2, tmpl["aspect"])))
        open_cand = closure > 0.42
        open_tmpl = tmpl["closure"] > 0.42
        closure_pen = 0.06 if open_cand != open_tmpl else 0.0
        dist = 0.52 * min_ord + 0.48 * min_cld + aspect_pen + closure_pen
        if tmpl.get("custom"):
            dist *= 0.94  # Slight priority to user's calibrated stroke style

        lbl = tmpl["label"]
        if lbl not in best_by_label or dist < best_by_label[lbl]:
            best_by_label[lbl] = dist

    ranked = sorted(best_by_label.items(), key=lambda kv: kv[1])
    best_lbl, best_dist = ranked[0]
    conf = max(0.0, min(0.99, round(1.0 - best_dist / 0.45, 3)))
    meta = SIGIL_META.get(best_lbl, {})
    return {
        "ok": conf >= 0.55,
        "label": best_lbl if conf >= 0.55 else None,
        "best_guess": best_lbl,
        "confidence": conf,
        "action": meta.get("action") if conf >= 0.55 else None,
        "display_name": meta.get("label", best_lbl),
        "top3": [{"label": k, "confidence": max(0.0, min(0.99, round(1.0 - v / 0.45, 3)))} for k, v in ranked[:3]],
    }
