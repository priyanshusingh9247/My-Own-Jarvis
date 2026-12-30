"""Acoustic/Spectral Speech VAD, Clap Transient Detector, and Optional Silero VAD."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np


class NeuralVAD:
    """Combines speech-band harmonicity / spectral flatness with cached Silero VAD when available."""

    def __init__(self, sample_rate: int = 16000) -> None:
        self.sample_rate = sample_rate
        self._silero_model: Any = None
        self._silero_checked = False
        self.last_prob = 0.0

    def try_load_cached_silero(self) -> bool:
        """Load Silero VAD only if already cached locally (zero network blocking on startup)."""
        if self._silero_checked:
            return self._silero_model is not None
        self._silero_checked = True
        hub_dir = Path.home() / ".cache" / "torch" / "hub" / "snakers4_silero-vad_master"
        if not hub_dir.exists():
            return False
        try:
            import torch

            model, _ = torch.hub.load(
                repo_or_dir=str(hub_dir),
                model="silero_vad",
                source="local",
                verbose=False,
            )
            model.eval()
            self._silero_model = model
            return True
        except Exception:
            self._silero_model = None
            return False

    def speech_probability(self, frame: np.ndarray, noise_floor: float = 0.008) -> float:
        """Estimate speech probability in [0, 1] for a ~512-sample audio chunk."""
        if len(frame) == 0:
            return 0.0

        rms = float(np.sqrt(np.mean(frame * frame)))
        if rms < max(0.0045, noise_floor * 1.25):
            self.last_prob = 0.0
            return 0.0

        # Use Silero VAD directly if locally cached
        if self._silero_model is not None:
            try:
                import torch

                with torch.no_grad():
                    tensor = torch.from_numpy(frame.astype(np.float32))
                    prob = float(self._silero_model(tensor, self.sample_rate).item())
                self.last_prob = prob
                return prob
            except Exception:
                pass

        # DSP speech-band + harmonic spectral flatness heuristic (catches normal & softer laptop mic speech)
        windowed = frame * np.hanning(len(frame))
        spec = np.abs(np.fft.rfft(windowed)) + 1e-8
        freqs = np.fft.rfftfreq(len(frame), d=1.0 / self.sample_rate)

        power = spec * spec
        total_power = float(np.sum(power)) + 1e-12
        speech_mask = (freqs >= 160.0) & (freqs <= 4000.0)
        rumble_mask = freqs < 110.0

        speech_ratio = float(np.sum(power[speech_mask])) / total_power
        rumble_ratio = float(np.sum(power[rumble_mask])) / total_power

        # Spectral flatness inside speech band (vowels/voiced consonants have low flatness)
        sp_band = spec[speech_mask]
        flatness = float(np.exp(np.mean(np.log(sp_band))) / (np.mean(sp_band) + 1e-8))

        # Zero-crossing rate in voiced/consonant speech band
        zcr = float(np.mean(np.abs(np.diff(np.signbit(frame)))))

        snr = min(1.0, max(0.0, (rms / (noise_floor + 1e-4) - 1.15) / 3.8))
        harmonicity = max(0.0, min(1.0, (0.72 - flatness) / 0.48))
        zcr_score = 1.0 if 0.02 <= zcr <= 0.34 else 0.45
        band_score = max(0.0, min(1.0, speech_ratio * 1.55 - rumble_ratio * 0.5))

        prob = max(0.0, min(1.0, 0.38 * snr + 0.34 * band_score + 0.18 * harmonicity + 0.10 * zcr_score))
        self.last_prob = round(prob, 3)
        return self.last_prob

    def is_clap_transient(self, frame: np.ndarray, noise_floor: float, peak_thresh: float, ratio_thresh: float) -> bool:
        """Detect crisp clap impulses using peak-to-RMS crest factor + high-frequency energy."""
        peak = float(np.max(np.abs(frame)))
        if peak < peak_thresh or (peak / (noise_floor + 1e-4)) < ratio_thresh:
            return False
        rms = float(np.sqrt(np.mean(frame * frame))) + 1e-6
        crest = peak / rms
        hf = float(np.mean(np.abs(np.diff(frame))))
        return crest >= 3.2 and hf > 0.025
