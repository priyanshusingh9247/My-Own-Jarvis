"""On-device Speaker Verification & Biometric Voice Lock for J.A.R.V.I.S."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np

from backend.config import ROOT_DIR

VOICEPRINT_PATH = ROOT_DIR / "data" / "voiceprint_owner.npz"
SAMPLE_RATE = 16000


def _build_mel_filterbank(sr: int = SAMPLE_RATE, n_fft: int = 512, n_mels: int = 24, fmin: float = 80.0, fmax: float = 7600.0) -> np.ndarray:
    hz_to_mel = lambda f: 2595.0 * np.log10(1.0 + f / 700.0)
    mel_to_hz = lambda m: 700.0 * (10.0 ** (m / 2595.0) - 1.0)
    m_pts = np.linspace(hz_to_mel(fmin), hz_to_mel(fmax), n_mels + 2)
    f_pts = mel_to_hz(m_pts)
    bins = np.floor((n_fft + 1) * f_pts / sr).astype(int)
    fb = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for i in range(1, n_mels + 1):
        l, c, r = int(bins[i - 1]), int(bins[i]), int(bins[i + 1])
        if c > l:
            fb[i - 1, l:c] = (np.arange(l, c) - l) / float(c - l)
        if r > c:
            fb[i - 1, c:r] = (r - np.arange(c, r)) / float(r - c)
    return fb


_MEL_FB = _build_mel_filterbank()
_DCT = np.cos(np.pi * np.arange(17)[:, None] * (np.arange(24)[None, :] + 0.5) / 24.0).astype(np.float32)


def extract_voice_features(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> tuple[np.ndarray, float] | None:
    """Extract a 72-D gain-invariant spectral/formant/MFCC embedding and median F0 pitch."""
    if audio is None:
        return None
    wav = np.asarray(audio, dtype=np.float32).flatten()
    if sample_rate != SAMPLE_RATE and len(wav) > 0:
        ratio = SAMPLE_RATE / float(sample_rate)
        idx = np.linspace(0, len(wav) - 1, max(1, int(len(wav) * ratio)))
        wav = np.interp(idx, np.arange(len(wav)), wav).astype(np.float32)

    win = 400
    hop = 160
    if len(wav) < win * 3:
        return None

    n_frames = 1 + (len(wav) - win) // hop
    idx = np.arange(win)[None, :] + hop * np.arange(n_frames)[:, None]
    frames = wav[idx]
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    thresh = max(0.008, 0.35 * float(np.percentile(rms, 80)))
    frames = frames[rms >= thresh]
    if len(frames) < 12:
        return None

    hann = np.hanning(win).astype(np.float32)
    pre = np.concatenate([frames[:, :1], frames[:, 1:] - 0.97 * frames[:, :-1]], axis=1)
    spec = np.abs(np.fft.rfft(pre * hann[None, :], n=512, axis=1)) ** 2
    mel = np.log(np.dot(spec, _MEL_FB.T) + 1e-6)
    mel_zero = mel - np.mean(mel, axis=1, keepdims=True)
    mfcc = np.dot(mel, _DCT.T)[:, 1:17]
    dmfcc = np.diff(mfcc, axis=0) if len(mfcc) > 2 else np.zeros_like(mfcc)

    f0s: list[float] = []
    min_lag, max_lag = SAMPLE_RATE // 340, SAMPLE_RATE // 70
    for fr in frames[::2]:
        fr0 = fr - float(np.mean(fr))
        e0 = float(np.dot(fr0, fr0)) + 1e-8
        ac = np.correlate(fr0, fr0, mode="full")[len(fr0) - 1 :]
        seg = ac[min_lag:max_lag]
        if len(seg) > 0:
            pk = int(np.argmax(seg))
            if float(seg[pk]) / e0 > 0.35:
                f0s.append(SAMPLE_RATE / float(min_lag + pk))
    med_f0 = float(np.median(f0s)) if f0s else 140.0

    vec = np.concatenate(
        [
            np.mean(mfcc, axis=0),
            np.std(mfcc, axis=0) * 0.5,
            np.mean(mel_zero, axis=0),
            np.std(dmfcc, axis=0) * 0.4,
        ]
    ).astype(np.float32)
    return (vec, med_f0)


class VoiceVerifier:
    """Stores enrolled owner vocal prototypes and verifies live speech utterances."""

    def __init__(self, owner_name: str = "Priyanshu", path: Path = VOICEPRINT_PATH) -> None:
        self.owner_name = owner_name
        self.path = path
        self.vectors: list[np.ndarray] = []
        self.f0s: list[float] = []
        self._load()

    @property
    def sample_count(self) -> int:
        return len(self.vectors)

    @property
    def is_enrolled(self) -> bool:
        return len(self.vectors) >= 1

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            data = np.load(str(self.path), allow_pickle=False)
            vecs = data["vectors"]
            f0s = data["f0s"]
            self.vectors = [np.asarray(v, dtype=np.float32) for v in vecs]
            self.f0s = [float(f) for f in f0s]
        except Exception:
            self.vectors = []
            self.f0s = []

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.path.parent, 0o700)
        except OSError:
            pass
        np.savez(
            str(self.path),
            vectors=np.stack(self.vectors, axis=0).astype(np.float32),
            f0s=np.asarray(self.f0s, dtype=np.float32),
        )
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def clear(self) -> None:
        self.vectors = []
        self.f0s = []
        if self.path.exists():
            try:
                self.path.unlink()
            except Exception:
                pass

    def enroll_audio(self, audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> dict[str, Any]:
        extracted = extract_voice_features(audio, sample_rate=sample_rate)
        if extracted is None:
            return {
                "ok": False,
                "error": "No clear voiced speech detected. Please speak for ~2-3 seconds closer to the mic.",
                "sample_count": self.sample_count,
            }
        vec, f0 = extracted
        self.vectors.append(vec)
        self.f0s.append(f0)
        if len(self.vectors) > 12:
            self.vectors = self.vectors[-12:]
            self.f0s = self.f0s[-12:]
        self._save()
        return {
            "ok": True,
            "owner_name": self.owner_name,
            "sample_count": self.sample_count,
            "f0_hz": round(f0, 1),
            "ready": self.sample_count >= 2,
        }

    def verify(self, audio: np.ndarray, sample_rate: int = SAMPLE_RATE, threshold: float = 0.48) -> dict[str, Any]:
        if not self.is_enrolled:
            return {
                "verified": True,
                "enrolled": False,
                "score": 1.0,
                "threshold": threshold,
                "sample_count": 0,
                "reason": "unenrolled",
            }

        extracted = extract_voice_features(audio, sample_rate=sample_rate)
        if extracted is None:
            return {
                "verified": False,
                "enrolled": True,
                "score": 0.0,
                "threshold": threshold,
                "sample_count": self.sample_count,
                "reason": "insufficient_voiced_audio",
            }

        vec, f0 = extracted
        mat = np.stack(self.vectors, axis=0)
        mu = np.mean(mat, axis=0)
        raw_std = np.std(mat, axis=0) if len(self.vectors) >= 2 else np.zeros_like(mu)
        scale = np.maximum(raw_std * 2.4, np.maximum(1.15, np.abs(mu) * 0.20))

        rms_centroid = float(np.sqrt(np.mean(((vec - mu) / scale) ** 2)))
        nearest_dists = [float(np.sqrt(np.mean(((vec - v) / scale) ** 2))) for v in self.vectors]
        rms_nearest = min(nearest_dists)
        spec_dist = 0.60 * rms_centroid + 0.40 * rms_nearest

        owner_f0 = float(np.median(self.f0s))
        f0_ratio = abs(f0 - owner_f0) / max(32.0, owner_f0)
        total_dist = spec_dist + 1.35 * f0_ratio
        score = float(np.exp(-0.55 * (total_dist ** 2)))

        return {
            "verified": bool(score >= threshold),
            "enrolled": True,
            "score": round(score, 3),
            "threshold": threshold,
            "f0_hz": round(f0, 1),
            "owner_f0_hz": round(owner_f0, 1),
            "sample_count": self.sample_count,
            "reason": "verified" if score >= threshold else "speaker_mismatch",
        }

    def status(self, voice_lock_enabled: bool = True, threshold: float = 0.48) -> dict[str, Any]:
        return {
            "owner_name": self.owner_name,
            "enrolled": self.is_enrolled,
            "sample_count": self.sample_count,
            "voice_lock_enabled": bool(voice_lock_enabled),
            "active_lock": bool(self.is_enrolled and voice_lock_enabled),
            "threshold": threshold,
            "owner_f0_hz": round(float(np.median(self.f0s)), 1) if self.f0s else None,
        }
