"""PyTorch Hand-Landmark Neural Gesture Trainer & Pure-JSON Browser Weight Exporter."""

from __future__ import annotations

import json
import math
import os
import random
import tempfile
import threading
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn as nn

from backend.config import ROOT_DIR

DATA_DIR = ROOT_DIR / "data"
SAMPLES_PATH = DATA_DIR / "gesture_samples.jsonl"
MODEL_PATH = DATA_DIR / "gesture_model.json"
_TRAIN_LOCK = threading.Lock()

CORE_CLASSES = [
    "open_palm",
    "fist",
    "index_point",
    "peace",
    "three_fingers",
    "four_fingers",
    "thumbs_up",
    "thumbs_down",
    "horns",
    "shaka",
    "pinch_index",
    "pinch_middle",
]

FEATURE_DIM = 72


def extract_features(landmarks: list[dict[str, float]]) -> np.ndarray:
    """Convert 21 MediaPipe landmarks into a translation- & scale-invariant 72-dim vector."""
    if len(landmarks) != 21:
        raise ValueError(f"Expected 21 landmarks, got {len(landmarks)}")
    pts = np.array(
        [[float(p.get("x", 0.0)), float(p.get("y", 0.0)), float(p.get("z", 0.0))] for p in landmarks],
        dtype=np.float32,
    )
    wrist = pts[0].copy()
    centered = pts - wrist
    palm_size = float(np.linalg.norm(centered[9]))
    if palm_size < 1e-5:
        palm_size = 1.0
    norm_pts = centered / palm_size
    norm_pts[:, 2] *= 0.35

    pinch_ratios = np.array(
        [
            float(np.linalg.norm(norm_pts[4] - norm_pts[tip]))
            for tip in (8, 12, 16, 20)
        ],
        dtype=np.float32,
    )
    tip_wrist_ratios = np.array(
        [float(np.linalg.norm(norm_pts[tip])) for tip in (4, 8, 12, 16, 20)],
        dtype=np.float32,
    )
    return np.concatenate([norm_pts.reshape(-1), pinch_ratios, tip_wrist_ratios]).astype(np.float32)


def _synth_hand(label: str, rng: random.Random) -> list[dict[str, float]]:
    """Synthesize realistic perturbed 21-point hand poses for bootstrap training."""
    s = rng.uniform(0.65, 1.35)
    tilt_z = rng.uniform(-0.35, 0.55)
    cx = 0.5 + rng.uniform(-0.18, 0.18)
    cy = 0.68 + rng.uniform(-0.12, 0.12)
    lm = [{"x": cx, "y": cy, "z": 0.0} for _ in range(21)]

    mcps = [(cx - 0.07, cy - 0.18), (cx - 0.01, cy - 0.19), (cx + 0.05, cy - 0.18), (cx + 0.10, cy - 0.15)]
    bases = [5, 9, 13, 17]

    finger_map = {
        "open_palm": [1, 1, 1, 1, 1],
        "fist": [0, 0, 0, 0, 0],
        "index_point": [0, 1, 0, 0, 0],
        "peace": [0, 1, 1, 0, 0],
        "three_fingers": [0, 1, 1, 1, 0],
        "four_fingers": [0, 1, 1, 1, 1],
        "thumbs_up": [1, 0, 0, 0, 0],
        "thumbs_down": [1, 0, 0, 0, 0],
        "horns": [0, 1, 0, 0, 1],
        "shaka": [1, 0, 0, 0, 1],
        "pinch_index": [0, 0, 1, 1, 1],
        "pinch_middle": [0, 1, 0, 1, 1],
    }[label]

    for i, b in enumerate(bases):
        bx, by = mcps[i]
        mx = cx + (bx - cx) * s
        my = cy + (by - cy) * s
        lm[b] = {"x": mx, "y": my, "z": tilt_z * 0.02}
        dx = (bx - cx) * 0.15 * s
        dy = -0.05 * s
        if finger_map[i + 1]:
            lm[b + 1] = {"x": mx + dx, "y": my + dy, "z": tilt_z * 0.06}
            lm[b + 2] = {"x": mx + dx * 1.9, "y": my + dy * 1.85, "z": tilt_z * 0.11}
            lm[b + 3] = {"x": mx + dx * 2.7, "y": my + dy * 2.65, "z": tilt_z * 0.15}
        else:
            lm[b + 1] = {"x": mx, "y": my - 0.025 * s, "z": -0.03 * s}
            lm[b + 2] = {"x": mx, "y": my + 0.03 * s, "z": -0.06 * s}
            lm[b + 3] = {"x": mx, "y": my + 0.055 * s, "z": -0.04 * s}

    thumb_dir_y = -0.10 if label == "thumbs_up" else (0.10 if label == "thumbs_down" else -0.02)
    lm[1] = {"x": cx - 0.06 * s, "y": cy - 0.05 * s, "z": 0.0}
    lm[2] = {"x": cx - 0.10 * s, "y": cy - 0.11 * s, "z": -0.01 * s}
    if finger_map[0]:
        lm[3] = {"x": cx - 0.145 * s, "y": cy - 0.11 * s + thumb_dir_y * 0.5 * s, "z": -0.02 * s}
        lm[4] = {"x": cx - 0.185 * s, "y": cy - 0.11 * s + thumb_dir_y * s, "z": -0.03 * s}
    else:
        lm[3] = {"x": cx - 0.07 * s, "y": cy - 0.14 * s, "z": -0.03 * s}
        lm[4] = {"x": cx - 0.04 * s, "y": cy - 0.15 * s, "z": -0.04 * s}

    if label == "pinch_index":
        lm[6] = {"x": lm[5]["x"] - 0.02 * s, "y": lm[5]["y"] - 0.055 * s, "z": -0.02 * s}
        lm[7] = {"x": lm[5]["x"] - 0.035 * s, "y": lm[5]["y"] - 0.085 * s, "z": -0.03 * s}
        lm[8] = {"x": lm[5]["x"] - 0.04 * s, "y": lm[5]["y"] - 0.11 * s, "z": -0.03 * s}
        lm[4] = {"x": lm[8]["x"] + rng.uniform(-0.02, 0.02) * s, "y": lm[8]["y"] + rng.uniform(-0.01, 0.02) * s, "z": -0.03 * s}
    elif label == "pinch_middle":
        lm[10] = {"x": lm[9]["x"] - 0.015 * s, "y": lm[9]["y"] - 0.055 * s, "z": -0.02 * s}
        lm[11] = {"x": lm[9]["x"] - 0.02 * s, "y": lm[9]["y"] - 0.085 * s, "z": -0.03 * s}
        lm[12] = {"x": lm[9]["x"] - 0.02 * s, "y": lm[9]["y"] - 0.11 * s, "z": -0.03 * s}
        lm[4] = {"x": lm[12]["x"] + rng.uniform(-0.02, 0.02) * s, "y": lm[12]["y"] + rng.uniform(-0.01, 0.02) * s, "z": -0.03 * s}

    for p in lm:
        p["x"] += rng.gauss(0, 0.004 * s)
        p["y"] += rng.gauss(0, 0.004 * s)
        p["z"] += rng.gauss(0, 0.008 * s)
    return lm


class GestureMLP(nn.Module):
    """Compact 3-layer Neural Network exportable straight to browser matrix math."""

    def __init__(self, in_dim: int, num_classes: int) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, 96),
            nn.ReLU(),
            nn.Dropout(0.12),
            nn.Linear(96, 48),
            nn.ReLU(),
            nn.Linear(48, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


def record_sample(label: str, landmarks: list[dict[str, float]]) -> dict[str, Any]:
    clean_label = label.strip().lower().replace(" ", "_")
    if not clean_label:
        return {"ok": False, "error": "Empty gesture label"}
    feats = extract_features(landmarks)
    SAMPLES_PATH.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(SAMPLES_PATH.parent, 0o700)
    except OSError:
        pass
    rec = {"label": clean_label, "landmarks": landmarks, "features": feats.tolist()}
    with SAMPLES_PATH.open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")
    try:
        os.chmod(SAMPLES_PATH, 0o600)
    except OSError:
        pass
    counts = get_sample_counts()
    return {"ok": True, "label": clean_label, "total_recorded": sum(counts.values()), "counts": counts}


def get_sample_counts() -> dict[str, int]:
    counts: dict[str, int] = {}
    if not SAMPLES_PATH.exists():
        return counts
    for line in SAMPLES_PATH.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            lbl = json.loads(line)["label"]
            counts[lbl] = counts.get(lbl, 0) + 1
        except Exception:
            continue
    return counts


def train_gesture_model(epochs: int = 45, bootstrap_per_class: int = 40) -> dict[str, Any]:
    """Train PyTorch GestureMLP on user-recorded + synthetic bootstrap dataset and export JSON weights."""
    rng = random.Random(42)
    X_list: list[np.ndarray] = []
    y_labels: list[str] = []

    if SAMPLES_PATH.exists():
        for line in SAMPLES_PATH.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                feat = np.asarray(obj.get("features") or extract_features(obj["landmarks"]), dtype=np.float32)
                if len(feat) == FEATURE_DIM:
                    X_list.append(feat)
                    y_labels.append(obj["label"])
            except Exception:
                continue

    recorded_count = len(X_list)
    for cls in CORE_CLASSES:
        for _ in range(bootstrap_per_class):
            X_list.append(extract_features(_synth_hand(cls, rng)))
            y_labels.append(cls)

    classes = sorted(set(y_labels))
    cls_to_idx = {c: i for i, c in enumerate(classes)}
    X = np.stack(X_list).astype(np.float32)
    y = np.array([cls_to_idx[c] for c in y_labels], dtype=np.int64)

    # Shuffle & 80/20 split
    perm = rng.sample(range(len(X)), len(X))
    split = max(len(classes), int(len(X) * 0.8))
    tr_idx, va_idx = perm[:split], perm[split:]

    mean = X[tr_idx].mean(axis=0)
    std = np.where(X[tr_idx].std(axis=0) < 1e-5, 1.0, X[tr_idx].std(axis=0))
    X_tr = (X[tr_idx] - mean) / std
    X_va = (X[va_idx] - mean) / std

    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    model = GestureMLP(FEATURE_DIM, len(classes)).to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=4e-3, weight_decay=1e-4)
    loss_fn = nn.CrossEntropyLoss()

    x_tr_t = torch.from_numpy(X_tr).to(device)
    y_tr_t = torch.from_numpy(y[tr_idx]).to(device)
    x_va_t = torch.from_numpy(X_va).to(device)
    y_va_np = y[va_idx]

    losses: list[float] = []
    model.train()
    for _ in range(epochs):
        opt.zero_grad()
        logits = model(x_tr_t)
        loss = loss_fn(logits, y_tr_t)
        loss.backward()
        opt.step()
        losses.append(round(float(loss.item()), 4))

    model.eval()
    with torch.no_grad():
        preds = model(x_va_t).argmax(dim=1).cpu().numpy()

    val_acc = float(np.mean(preds == y_va_np)) if len(y_va_np) else 1.0
    f1s: list[float] = []
    for ci in range(len(classes)):
        tp = int(np.sum((preds == ci) & (y_va_np == ci)))
        fp = int(np.sum((preds == ci) & (y_va_np != ci)))
        fn = int(np.sum((preds != ci) & (y_va_np == ci)))
        prec = tp / max(1, tp + fp)
        rec = tp / max(1, tp + fn)
        f1s.append((2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0)
    macro_f1 = float(np.mean(f1s))

    # Export clean Linear layer matrices to JSON for <0.2ms JS inference in Electron
    layers = [m for m in model.net if isinstance(m, nn.Linear)]
    payload = {
        "classes": classes,
        "feature_dim": FEATURE_DIM,
        "mean": [round(float(v), 6) for v in mean],
        "std": [round(float(v), 6) for v in std],
        "layers": [
            {
                "w": [[round(float(x), 6) for x in row] for row in lyr.weight.detach().cpu().numpy()],
                "b": [round(float(x), 6) for x in lyr.bias.detach().cpu().numpy()],
            }
            for lyr in layers
        ],
        "metrics": {
            "device": str(device),
            "epochs": epochs,
            "train_samples": len(tr_idx),
            "val_samples": len(va_idx),
            "recorded_user_samples": recorded_count,
            "val_accuracy": round(val_acc, 4),
            "macro_f1": round(macro_f1, 4),
            "final_loss": losses[-1] if losses else 0.0,
        },
    }
    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    with _TRAIN_LOCK:
        try:
            os.chmod(MODEL_PATH.parent, 0o700)
        except OSError:
            pass
        fd, tmp_name = tempfile.mkstemp(prefix="gesture_", suffix=".tmp", dir=str(MODEL_PATH.parent))
        try:
            try:
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, 0o600)
            except OSError:
                pass
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(json.dumps(payload))
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, MODEL_PATH)
        finally:
            if os.path.exists(tmp_name):
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
    return payload


def load_gesture_model() -> dict[str, Any] | None:
    if not MODEL_PATH.exists():
        return train_gesture_model()
    try:
        return json.loads(MODEL_PATH.read_text(encoding="utf-8"))
    except Exception:
        return train_gesture_model()
