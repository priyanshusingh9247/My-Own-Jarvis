// Holographic 2-Hand Spatial Laser Harp & Pinch-String Synthesizer

const HARP_SCALE = [
  { note: 'G3', freq: 196.0, color: '#22e3ff' },
  { note: 'A3', freq: 220.0, color: '#56f0ff' },
  { note: 'C4', freq: 261.63, color: '#ffcf5c' },
  { note: 'D4', freq: 293.66, color: '#7cf7ff' },
  { note: 'E♭4', freq: 311.13, color: '#6fffe9' },
  { note: 'E4', freq: 329.63, color: '#ffd97d' },
  { note: 'G4', freq: 392.0, color: '#22e3ff' },
  { note: 'A♭4', freq: 415.3, color: '#e0fbff' },
  { note: 'A♯4', freq: 466.16, color: '#ffae38' },
  { note: 'C5', freq: 523.25, color: '#5ef6ff' },
  { note: 'D5', freq: 587.33, color: '#ffe082' },
  { note: 'E5', freq: 659.25, color: '#9cf7ff' },
  { note: 'G5', freq: 783.99, color: '#ffcf5c' },
  { note: 'A♯5', freq: 932.33, color: '#ffffff' },
  { note: 'C6', freq: 1046.5, color: '#56ff9f' },
];

export function spanToNote(pxLen) {
  const clamped = Math.max(90, Math.min(820, Number(pxLen) || 320));
  const t = 1 - (clamped - 90) / (820 - 90);
  const idx = Math.max(0, Math.min(HARP_SCALE.length - 1, Math.round(t * (HARP_SCALE.length - 1))));
  return HARP_SCALE[idx];
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

function pointToSegDist(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-6) return { dist: Math.hypot(px - x1, py - y1), t: 0.5 };
  const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2));
  const projX = x1 + t * vx;
  const projY = y1 + t * vy;
  return { dist: Math.hypot(px - projX, py - projY), t };
}

export class LaserHarpEngine {
  constructor() {
    this.strings = [];
    this.draftBeam = null;
    this.sparks = [];
    this.logs = ['> laser harp initialized', '> pinch both hands to pull a string'];
    this.audioEnabled = true;
    this._audioCtx = null;
    this._nextId = 1;
    this._wasDualPinching = false;
    this._wasSinglePinch = [false, false];
    this._prevTips = [null, null];
    this._pluckCooldowns = new Map();
    this.lastPlayedNote = '--';
  }

  _pushLog(line) {
    this.logs.push(line);
    if (this.logs.length > 10) this.logs.shift();
  }

  setAudioEnabled(flag) {
    this.audioEnabled = Boolean(flag);
  }

  clearStrings() {
    this.strings = [];
    this.draftBeam = null;
    this._pushLog('> cleared all spatial strings');
  }

  spawnPresetChord(w = 1280, h = 720) {
    this.strings = [];
    const notes = [220, 310, 410, 520];
    const x1 = w * 0.27;
    const x2 = w * 0.73;
    const yStart = h * 0.26;
    const yStep = h * 0.135;
    notes.forEach((spanRef, idx) => {
      const spec = spanToNote(spanRef);
      const y = yStart + idx * yStep;
      this.strings.push({
        id: this._nextId++,
        x1,
        y1: y,
        x2,
        y2: y,
        lenPx: Math.round(x2 - x1),
        note: spec.note,
        freq: spec.freq,
        color: spec.color,
        amp: 6,
        phase: 0,
      });
    });
    this._pushLog(`> preset chord armed (${this.strings.length} strings)`);
  }

  _ensureAudio() {
    if (!this.audioEnabled || typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!this._audioCtx) this._audioCtx = new Ctx();
    if (this._audioCtx.state === 'suspended') {
      this._audioCtx.resume().catch(() => {});
    }
    return this._audioCtx;
  }

  _playTone(freq, velocityNorm = 0.75) {
    const ctx = this._ensureAudio();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(5400, freq * 6.5), t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.4), t0 + 0.65);

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, t0);
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2.0, t0);

      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.28, t0);

      const ampPeak = Math.max(0.05, Math.min(0.22, 0.08 + velocityNorm * 0.14));
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(ampPeak, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.05);

      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc1.start(t0);
      osc2.start(t0);
      osc1.stop(t0 + 1.1);
      osc2.stop(t0 + 1.1);
    } catch {
      // ignore headless/blocked audio environments
    }
  }

  _spawnSparks(x, y, color, count = 14) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = 65 + Math.random() * 190;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.42 + Math.random() * 0.25,
        maxLife: 0.65,
        color,
        size: 1.8 + Math.random() * 2.0,
      });
    }
    if (this.sparks.length > 180) this.sparks.splice(0, this.sparks.length - 180);
  }

  updateHands(hands, analyses, w, h, nowMs, ctx = null) {
    for (let i = 0; i < 2; i++) {
      const lm = hands[i];
      const inf = analyses[i];
      const pinched = Boolean(lm && inf && inf.activePinch === 'index');
      if (pinched && !this._wasSinglePinch[i]) {
        const gap = inf.pinches ? inf.pinches.index.toFixed(2) : '0.20';
        this._pushLog(`> fingers touch, gap ${gap} -> pinch`);
      }
      this._wasSinglePinch[i] = pinched;
    }

    const dualPinch = hands.length >= 2 && analyses[0]?.activePinch === 'index' && analyses[1]?.activePinch === 'index';
    if (dualPinch) {
      const p0 = {
        x: (1 - (hands[0][4].x + hands[0][8].x) * 0.5) * w,
        y: ((hands[0][4].y + hands[0][8].y) * 0.5) * h,
      };
      const p1 = {
        x: (1 - (hands[1][4].x + hands[1][8].x) * 0.5) * w,
        y: ((hands[1][4].y + hands[1][8].y) * 0.5) * h,
      };
      const lenPx = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const spec = spanToNote(lenPx);
      if (!this._wasDualPinching) {
        this._pushLog('> both hands pinch -> pull a string');
      }
      this.draftBeam = {
        x1: p0.x,
        y1: p0.y,
        x2: p1.x,
        y2: p1.y,
        lenPx: Math.round(lenPx),
        note: spec.note,
        freq: spec.freq,
        color: spec.color,
      };
      this._wasDualPinching = true;
    } else if (this._wasDualPinching) {
      this._wasDualPinching = false;
      if (this.draftBeam && this.draftBeam.lenPx >= 85) {
        const s = { id: this._nextId++, ...this.draftBeam, amp: 12, phase: 0 };
        this.strings.push(s);
        if (this.strings.length > 8) this.strings.shift();
        this.lastPlayedNote = s.note;
        this._playTone(s.freq, 0.55);
        this._spawnSparks((s.x1 + s.x2) * 0.5, (s.y1 + s.y2) * 0.5, s.color, 18);
        this._pushLog(`> let go, ${s.lenPx} px -> string ${s.id} is ${s.note}`);
      }
      this.draftBeam = null;
    }

    // Pluck detection using index (8) and middle (12) fingertips when not holding a dual stretch
    if (!dualPinch) {
      for (let hi = 0; hi < hands.length; hi++) {
        const lm = hands[hi];
        const inf = analyses[hi];
        const curTip = {
          x: (1 - lm[8].x) * w,
          y: lm[8].y * h,
          t: nowMs,
        };
        const prev = this._prevTips[hi];
        if (prev && inf?.activePinch !== 'index') {
          const dtSec = Math.max(0.008, (nowMs - prev.t) / 1000);
          const speed = Math.hypot(curTip.x - prev.x, curTip.y - prev.y) / dtSec;
          if (speed >= 260) {
            for (const s of this.strings) {
              const key = `${hi}:${s.id}`;
              const lastHit = this._pluckCooldowns.get(key) || 0;
              if (nowMs - lastHit < 135) continue;
              const hitSeg = segmentsIntersect(prev.x, prev.y, curTip.x, curTip.y, s.x1, s.y1, s.x2, s.y2);
              const { dist, t } = pointToSegDist(curTip.x, curTip.y, s.x1, s.y1, s.x2, s.y2);
              if (hitSeg || dist <= 16) {
                this._pluckCooldowns.set(key, nowMs);
                s.amp = Math.min(28, 9 + speed / 220);
                s.phase = 0;
                this.lastPlayedNote = s.note;
                const ix = s.x1 + (s.x2 - s.x1) * t;
                const iy = s.y1 + (s.y2 - s.y1) * t;
                this._spawnSparks(ix, iy, s.color, 16);
                this._playTone(s.freq, Math.min(1, speed / 2800));
                this._pushLog(`> flick ${Math.round(speed)} px/s -> play ${s.note}`);
              }
            }
          }
        }
        this._prevTips[hi] = curTip;
      }
      if (hands.length < 2) this._prevTips[1] = null;
      if (hands.length < 1) this._prevTips[0] = null;
    }

    this._stepPhysics(0.016);
    if (ctx) this.render(ctx, nowMs);

    return {
      stringsCount: this.strings.length,
      drafting: Boolean(this.draftBeam),
      lastNote: this.lastPlayedNote,
      logs: [...this.logs],
    };
  }

  _stepPhysics(dt) {
    for (const s of this.strings) {
      if (s.amp > 0.15) {
        s.phase += 0.62;
        s.amp *= 0.91;
      } else {
        s.amp = 0;
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.95;
      p.vy *= 0.95;
      p.life -= dt;
      if (p.life <= 0) this.sparks.splice(i, 1);
    }
  }

  _drawBeam(ctx, x1, y1, x2, y2, color, amp, phase, note, isDraft = false) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    const segs = 28;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.shadowBlur = isDraft ? 24 : 20 + amp;
    ctx.shadowColor = color;

    // Outer plasma glow
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const env = Math.sin(u * Math.PI);
      const disp = amp > 0.1 ? Math.sin(phase) * amp * env * Math.sin(u * Math.PI * 2) : 0;
      const px = x1 + dx * u + nx * disp;
      const py = y1 + dy * u + ny * disp;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = isDraft ? 5 : 4.5 + Math.min(3, amp * 0.12);
    ctx.stroke();

    // Inner bright white filament
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Endpoint rings
    for (const [ex, ey] of [[x1, y1], [x2, y2]]) {
      ctx.beginPath();
      ctx.arc(ex, ey, isDraft ? 7 : 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex, ey, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center note tag
    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5 - 12;
    ctx.font = '700 11px Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(note, mx, my);
    ctx.restore();
  }

  render(ctx, _nowMs = 0) {
    for (const s of this.strings) {
      this._drawBeam(ctx, s.x1, s.y1, s.x2, s.y2, s.color, s.amp, s.phase, s.note, false);
    }
    if (this.draftBeam) {
      const d = this.draftBeam;
      this._drawBeam(ctx, d.x1, d.y1, d.x2, d.y2, d.color, 3.5, _nowMs * 0.02, `${d.note} • ${d.lenPx}px`, true);
    }
    if (this.sparks.length) {
      ctx.save();
      for (const p of this.sparks) {
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.maxLife));
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
