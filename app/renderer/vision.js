// High-Precision 5-Finger & Dual-Hand MediaPipe Gesture Engine (Holodesk 3D + All-Apps macOS Control)

import { computePalmOrientation, drawPalmMandala, drawTearPortal, unwrapAngleDelta } from '/arcane_fx.js';
import { LaserHarpEngine } from '/laser_harp.js';
import { classifyBlendshapesToEmotion } from '/neuro_brain.js';
import { SigilRecognizer, drawHaloCrownFX, drawSigilStroke } from '/sigils.js';

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const HOLD_DURATION_MS = 460;
const GESTURE_COOLDOWN_MS = 1100;
const PINCH_ENGAGE_RATIO = 0.42;
const PINCH_RELEASE_RATIO = 0.55;

const VISION_THEME_COLORS = {
  cyan: { primary: '#22e3ff', accent: '#ffae38' },
  cyber: { primary: '#007ba7', accent: '#ff2d95' },
  wildhouse: { primary: '#dde6da', accent: '#ff2e8a' },
  canyon: { primary: '#eadbc8', accent: '#19d3c5' },
  northfall: { primary: '#dce7f0', accent: '#ffd21f' },
  emerald: { primary: '#2aff9d', accent: '#22e3ff' },
};

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function dist2(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Monocular depth-dampened distance reduces MediaPipe Z-axis webcam jitter
function dist25(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, ((a.z || 0) - (b.z || 0)) * 0.35);
}

// Orientation- & scale-invariant bone cosine alignment (+1 = straight, <0.25 = curled)
function jointDot(a, b, c) {
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const v1z = ((b.z || 0) - (a.z || 0)) * 0.35;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const v2z = ((c.z || 0) - (b.z || 0)) * 0.35;
  const m1 = Math.hypot(v1x, v1y, v1z);
  const m2 = Math.hypot(v2x, v2y, v2z);
  if (m1 < 1e-6 || m2 < 1e-6) return 0;
  return (v1x * v2x + v1y * v2y + v1z * v2z) / (m1 * m2);
}

// Speed-adaptive One-Euro filter for rock-steady slow precision + fast zero-lag sweeps
class OneEuroFilter {
  constructor(minCutoff = 1.15, beta = 0.028, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }

  _alpha(cutoff, dt) {
    const r = 2 * Math.PI * cutoff * dt;
    return r / (r + 1);
  }

  filter(x, tMs) {
    if (this.tPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      this.tPrev = tMs;
      return x;
    }
    const dt = Math.max(1 / 120, Math.min(0.2, (tMs - this.tPrev) / 1000));
    this.tPrev = tMs;
    const dx = (x - this.xPrev) / dt;
    const edx = this._alpha(this.dCutoff, dt) * dx + (1 - this._alpha(this.dCutoff, dt)) * this.dxPrev;
    this.dxPrev = edx;
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this._alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    return xHat;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
    this.tPrev = null;
  }
}

export class HolodeskVision {
  constructor({
    videoEl,
    overlayCanvas,
    cursorEl,
    onRotate,
    onPan,
    onZoom,
    onExplodeAnalog,
    onSwipe,
    onAirTap,
    onHover,
    onParticleHand,
    onRoll,
    onReset,
    onDiscreteGesture,
    onOsInput,
    onSigilResult,
    onArmorEvent,
    onShieldAction,
    onHarpUpdate,
    onNeuroUpdate,
    onNeuroCallouts,
    onStatus,
  }) {
    this.video = videoEl;
    this.canvas = overlayCanvas;
    this.ctx = overlayCanvas.getContext('2d');
    this.cursorEl = cursorEl;

    this.onRotate = onRotate;
    this.onRoll = onRoll;
    this.onPan = onPan;
    this.onZoom = onZoom;
    this.onExplodeAnalog = onExplodeAnalog;
    this.onSwipe = onSwipe;
    this.onAirTap = onAirTap;
    this.onHover = onHover;
    this.onParticleHand = onParticleHand;
    this.onReset = onReset;
    this.onDiscreteGesture = onDiscreteGesture;
    this.onOsInput = onOsInput;
    this.onSigilResult = onSigilResult;
    this.onArmorEvent = onArmorEvent;
    this.onShieldAction = onShieldAction;
    this.onHarpUpdate = onHarpUpdate;
    this.onNeuroUpdate = onNeuroUpdate;
    this.onNeuroCallouts = onNeuroCallouts;
    this.onStatus = onStatus;

    this.landmarker = null;
    this.faceLandmarker = null;
    this._faceInitPromise = null;
    this._mpModule = null;
    this._mpVision = null;
    this.stream = null;
    this.running = false;
    this._startToken = 0;
    this.macGesturesEnabled = true;
    this.osControl = false;
    this.particleMode = false;
    this.armorMode = false;
    this.harpMode = false;
    this.neuroMode = false;
    this.neuroAutoEmotion = true;
    this.laserHarp = new LaserHarpEngine();
    this._blinkCount = 1790;
    this._wasBlinking = false;
    this._lastGaze = { x: 0.56, y: 0.58 };
    this._fixationStartMs = performance.now();
    this._saccadeTimestamps = [];
    this._armorWasPinched = [false, false];
    this._armorChargeStart = 0;
    this._armorCharged = false;
    this._armorPrevOpenX = null;
    this._neuroPrevHandPos = null;
    this._shieldStates = [
      { prevRoll: null, prevPos: null, cumRoll: 0, spinEnergy: 0, surgeUntil: 0, lastSurgeTs: 0 },
      { prevRoll: null, prevPos: null, cumRoll: 0, spinEnergy: 0, surgeUntil: 0, lastSurgeTs: 0 },
    ];
    this._prevPortalAngle = null;
    this.arcaneMode = false;
    this.palmShields = false;
    this.sigilDrawMode = false;
    this.holoTheme = 'cyan';
    this.telemetryData = null;
    this.spatialCards = null;
    this.sigilRecognizer = new SigilRecognizer();
    this.sigilStroke = [];
    this.sigilFlashStroke = [];
    this.sigilFlashUntil = 0;
    this.sigilFlashLabel = '';
    this.lastDrawnStroke = [];
    this.wasSigilPinched = false;
    this.haloUntil = 0;
    this.haloTitle = 'CIRCLE // HALO CROWN';
    this.neuralModel = null;
    this.lastLandmarks = null;
    this.lastNeuralPred = null;

    this.filterX = new OneEuroFilter(2.5, 18.0);
    this.filterY = new OneEuroFilter(2.5, 18.0);
    this.particleFilterX = new OneEuroFilter(1.6, 12.0);
    this.particleFilterY = new OneEuroFilter(1.6, 12.0);
    this.smoothCursor = null;
    this.osNormPos = { x: 0.5, y: 0.5 };
    this._cursorHistory = [];
    this._lastPrimaryWrist = null;
    this.prevRotatePos = null;
    this.prevPanPos = null;
    this.prevScrollPos = null;
    this.scrollEma = { x: 0, y: 0 };
    this.prevDualSpan = null;
    this.prevDualAngle = null;
    this.prevDualMid = null;
    this.swipeHistory = [];
    this.lastSwipeTs = 0;
    this.hoveredTarget = null;
    this._activeFingers1 = null;

    this._handStates = [this._createHandState(), this._createHandState()];
    this._fpsWindow = [];
    this._lastLatencyMs = 0;
    this._pinchStartTs = 0;
    this._pinchAnchor = null;
    this._dragging = false;
    this._lastClickTs = -10000;
    this._wasIndexPinched = false;
    this._wasMiddlePinched = false;
    this._wasRingPinched = false;
    this._wasPinkyPinched = false;
    this._wasSecIndexPinched = false;
    this._wasSecMiddlePinched = false;
    this._secPinchStartTs = 0;
    this._secDragging = false;
    this._secPrevScrollPos = null;
    this._lastOsMoveTs = 0;

    this.holdGesture = null;
    this.holdStartTs = 0;
    this.lastTriggerTs = 0;
  }

  setMacGesturesEnabled(enabled) {
    this.macGesturesEnabled = Boolean(enabled);
  }

  setParticleMode(enabled) {
    this.particleMode = Boolean(enabled);
  }

  setArmorMode(enabled) {
    this.armorMode = Boolean(enabled);
    this._armorWasPinched = [false, false];
    this._armorChargeStart = 0;
    this._armorCharged = false;
    this._armorPrevOpenX = null;
  }

  setHarpMode(enabled) {
    this.harpMode = Boolean(enabled);
  }

  setNeuroMode(enabled) {
    this.neuroMode = Boolean(enabled);
    this._neuroPrevHandPos = null;
    if (this.neuroMode) {
      this._ensureFaceLandmarker().catch(() => {});
    }
  }

  setNeuroAutoEmotion(enabled) {
    this.neuroAutoEmotion = Boolean(enabled);
  }

  setArcaneMode(enabled) {
    this.arcaneMode = Boolean(enabled);
    this._prevPortalAngle = null;
    if (!enabled && !this.palmShields) this._resetShieldStates();
  }

  setPalmShields(enabled) {
    this.palmShields = Boolean(enabled);
    if (!enabled && !this.arcaneMode) this._resetShieldStates();
  }

  _resetShieldStates() {
    this._prevPortalAngle = null;
    for (const s of this._shieldStates || []) {
      s.prevRoll = null;
      s.prevPos = null;
      s.cumRoll = 0;
      s.spinEnergy = 0;
    }
  }

  setSigilDrawMode(enabled) {
    this.sigilDrawMode = Boolean(enabled);
    this.sigilStroke = [];
    this.wasSigilPinched = false;
    this._armorWasPinched = [false, false];
    this._armorChargeStart = 0;
    this._armorCharged = false;
    this._armorPrevOpenX = null;
  }

  setSpatialCards(manager) {
    this.spatialCards = manager;
  }

  setTelemetry(t) {
    this.telemetryData = t;
  }

  setHoloTheme(theme) {
    if (theme) this.holoTheme = theme;
  }

  setCustomSigils(items) {
    this.sigilRecognizer.setCustomTemplates(items || []);
  }

  triggerHaloFX(title = 'ARC HALO ACTIVE', durationMs = 6000) {
    this.haloTitle = title;
    this.haloUntil = performance.now() + durationMs;
  }

  setNeuralModel(model) {
    this.neuralModel = model && model.layers ? model : null;
  }

  getLastLandmarks() {
    return this.lastLandmarks;
  }

  extractFeatures(lm) {
    if (!lm || lm.length !== 21) return null;
    const w = lm[0];
    const centered = lm.map((p) => [p.x - w.x, p.y - w.y, (p.z || 0) - (w.z || 0)]);
    const palmSize = Math.hypot(centered[9][0], centered[9][1], centered[9][2]) || 1.0;
    const norm = centered.map((c) => [c[0] / palmSize, c[1] / palmSize, (c[2] / palmSize) * 0.35]);
    const feat = [];
    for (const n of norm) feat.push(n[0], n[1], n[2]);
    const nDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    for (const tip of [8, 12, 16, 20]) feat.push(nDist(norm[4], norm[tip]));
    for (const tip of [4, 8, 12, 16, 20]) feat.push(Math.hypot(norm[tip][0], norm[tip][1], norm[tip][2]));
    return feat;
  }

  predictNeural(lm) {
    if (!this.neuralModel) return null;
    const feat = this.extractFeatures(lm);
    if (!feat) return null;
    const { mean, std, layers, classes } = this.neuralModel;
    let act = feat.map((v, i) => (v - mean[i]) / (std[i] || 1));
    for (let li = 0; li < layers.length; li++) {
      const { w, b } = layers[li];
      const next = new Array(b.length);
      const isLast = li === layers.length - 1;
      for (let r = 0; r < b.length; r++) {
        let sum = b[r];
        const row = w[r];
        for (let c = 0; c < act.length; c++) sum += row[c] * act[c];
        next[r] = isLast ? sum : (sum > 0 ? sum : 0);
      }
      act = next;
    }
    const maxLogit = Math.max(...act);
    const exps = act.map((v) => Math.exp(v - maxLogit));
    const sumExp = exps.reduce((a, b) => a + b, 0) || 1;
    let bestIdx = 0;
    for (let i = 1; i < exps.length; i++) if (exps[i] > exps[bestIdx]) bestIdx = i;
    return {
      label: classes[bestIdx],
      confidence: exps[bestIdx] / sumExp,
    };
  }

  setOsControl(enabled) {
    this.osControl = Boolean(enabled);
    this._resetInteractionState();
  }

  _createHandState() {
    return {
      prevFingers: [0, 0, 0, 0, 0],
      fingerVotes: [],
      pinchLatch: null,
      pinchCandidate: null,
      pinchCandFrames: 0,
    };
  }

  _resetInteractionState() {
    this.smoothCursor = null;
    this.filterX.reset();
    this.filterY.reset();
    this.particleFilterX.reset();
    this.particleFilterY.reset();
    this._cursorHistory = [];
    this._lastPrimaryWrist = null;
    this.prevRotatePos = null;
    this.prevPanPos = null;
    this.prevScrollPos = null;
    this.scrollEma = { x: 0, y: 0 };
    this.prevDualSpan = null;
    this.prevDualAngle = null;
    this.prevDualMid = null;
    this.holdGesture = null;
    this.swipeHistory = [];
    this._activeFingers1 = null;
    this._handStates = [this._createHandState(), this._createHandState()];
    this._fpsWindow = [];
    this._lastLatencyMs = 0;
    this._pinchAnchor = null;
    this.sigilStroke = [];
    this.wasSigilPinched = false;
    this._armorWasPinched = [false, false];
    this._armorChargeStart = 0;
    this._armorCharged = false;
    this._armorPrevOpenX = null;
    this._wasIndexPinched = false;
    this._wasMiddlePinched = false;
    this._wasRingPinched = false;
    this._wasPinkyPinched = false;
    this._wasSecIndexPinched = false;
    this._wasSecMiddlePinched = false;
    this._secDragging = false;
    this._secPrevScrollPos = null;
    this._lastClickTs = -10000;
    if (this._dragging && this.onOsInput) {
      this.onOsInput({ kind: 'mouse_up', x: this.osNormPos.x, y: this.osNormPos.y, count: 1 });
    }
    this._dragging = false;
  }

  _emitStatus(handState, gestureState, fingers0) {
    const fps = this._fpsWindow.length > 1
      ? Math.round((1000 * (this._fpsWindow.length - 1)) / Math.max(1, this._fpsWindow[this._fpsWindow.length - 1] - this._fpsWindow[0]))
      : 0;
    this.onStatus(handState, gestureState, fingers0, this.lastNeuralPred, this._activeFingers1, {
      fps,
      latencyMs: this._lastLatencyMs,
    });
  }

  _handleDualOsLoop(h0, info0, h1, info1, w, h, now) {
    // Primary hand steers macOS cursor cleanly without click jitter; secondary hand clicks/scrolls
    const { sx, sy } = this._mapActiveZone(h0[8], now);
    const [T0, I0, M0, R0, P0] = info0.fingers;
    const [T1, I1, M1, R1, P1] = info1.fingers;
    const sum0 = T0 + I0 + M0 + R0 + P0;
    const sum1 = T1 + I1 + M1 + R1 + P1;

    // 1. Both Peace (✌️ + ✌️) -> Mission Control
    if (T0 === 0 && I0 === 1 && M0 === 1 && R0 === 0 && P0 === 0 && T1 === 0 && I1 === 1 && M1 === 1 && R1 === 0 && P1 === 0) {
      const hold = this._updateHoldGesture({ id: 'mission_control', label: '2H PEACE // MISSION CTRL' }, h0[9], w, h);
      if (hold) {
        this._emitStatus('2-HAND OS CONTROL', hold.label, info0.fingers);
        return;
      }
    }

    // 2. Both Fists -> Cursor Lock
    if (sum0 === 0 && sum1 === 0 && !info0.activePinch && !info1.activePinch) {
      this._emitStatus('2-HAND OS CONTROL', '2H FISTS // CURSOR LOCKED', info0.fingers);
      return;
    }

    // Aim pointer continuously with primary hand when Index is raised
    if (I0 === 1 || sum0 <= 2) {
      const moved = Math.hypot(sx - this.osNormPos.x, sy - this.osNormPos.y);
      if (moved > 0.001) {
        this.osNormPos = { x: sx, y: sy };
        if (this.onOsInput && now - this._lastOsMoveTs >= 11) {
          this._lastOsMoveTs = now;
          this.onOsInput({ kind: 'move', x: sx, y: sy, dragging: this._secDragging });
        }
      }
    }

    // Secondary Hand Index Pinch -> Left Click / Double-Click / Drag
    const secIndex = info1.activePinch === 'index';
    if (secIndex) {
      if (!this._wasSecIndexPinched) {
        this._wasSecIndexPinched = true;
        this._secPinchStartTs = now;
        this._secDragging = false;
      } else if (!this._secDragging && now - this._secPinchStartTs > 460) {
        this._secDragging = true;
        if (this.onOsInput) this.onOsInput({ kind: 'mouse_down', x: this.osNormPos.x, y: this.osNormPos.y, count: 1 });
      }
      this._emitStatus('2-HAND OS CONTROL', this._secDragging ? '2H DRAGGING' : '2H LEFT PINCH // CLICK', info0.fingers);
      return;
    } else if (this._wasSecIndexPinched) {
      this._wasSecIndexPinched = false;
      const elapsed = now - this._secPinchStartTs;
      if (this._secDragging) {
        this._secDragging = false;
        if (this.onOsInput) this.onOsInput({ kind: 'mouse_up', x: this.osNormPos.x, y: this.osNormPos.y, count: 1 });
      } else if (this.onOsInput && elapsed < 750) {
        const isDouble = now - this._lastClickTs < 420;
        this._lastClickTs = isDouble ? -10000 : now;
        this.onOsInput({ kind: 'click', x: this.osNormPos.x, y: this.osNormPos.y, count: isDouble ? 2 : 1 });
        this._emitStatus('2-HAND OS CONTROL', isDouble ? '2H DOUBLE CLICK!' : '2H LEFT CLICK!', info0.fingers);
        return;
      }
    }

    // Secondary Hand Middle Pinch -> Right Click
    const secMid = info1.activePinch === 'middle';
    if (secMid) {
      this._wasSecMiddlePinched = true;
      this._emitStatus('2-HAND OS CONTROL', '2H RIGHT PINCH', info0.fingers);
      return;
    } else if (this._wasSecMiddlePinched) {
      this._wasSecMiddlePinched = false;
      if (this.onOsInput) this.onOsInput({ kind: 'right_click', x: this.osNormPos.x, y: this.osNormPos.y });
      this._emitStatus('2-HAND OS CONTROL', '2H RIGHT CLICK!', info0.fingers);
      return;
    }

    // Secondary Hand Peace (✌️) -> Smooth Air Scroll while Primary aims
    if (T1 === 0 && I1 === 1 && M1 === 1 && R1 === 0 && P1 === 0 && !info1.activePinch) {
      const midX = (1 - h1[8].x + (1 - h1[12].x)) * 0.5;
      const midY = (h1[8].y + h1[12].y) * 0.5;
      if (this._secPrevScrollPos && this.onOsInput) {
        const dxRaw = midX - this._secPrevScrollPos.x;
        const dyRaw = midY - this._secPrevScrollPos.y;
        const dx = Math.abs(dxRaw) > 0.002 ? Math.round(-dxRaw * 750) : 0;
        const dy = Math.abs(dyRaw) > 0.002 ? Math.round(dyRaw * 1100) : 0;
        if (dx !== 0 || dy !== 0) this.onOsInput({ kind: 'scroll', dx, dy });
      }
      this._secPrevScrollPos = { x: midX, y: midY };
      this._emitStatus('2-HAND OS CONTROL', '2H PEACE // SCROLL', info0.fingers);
      return;
    }
    this._secPrevScrollPos = null;
    this._emitStatus('2-HAND OS CONTROL', '2H AIM + ACTION READY', info0.fingers);
  }

  async _ensureLandmarker() {
    if (this.landmarker) return this.landmarker;
    this.onStatus('LOADING VISION...', 'INIT', [0, 0, 0, 0, 0]);
    const mp = await import('/vendor/mediapipe/vision_bundle.mjs');
    const vision = await mp.FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    this._mpModule = mp;
    this._mpVision = vision;
    this.landmarker = await mp.HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: '/models/hand_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.52,
      minHandPresenceConfidence: 0.52,
      minTrackingConfidence: 0.50,
    });
    return this.landmarker;
  }

  async _ensureFaceLandmarker() {
    if (this.faceLandmarker) return this.faceLandmarker;
    if (this._faceInitPromise) return this._faceInitPromise;
    this._faceInitPromise = (async () => {
      try {
        const mp = this._mpModule || (await import('/vendor/mediapipe/vision_bundle.mjs'));
        const vision = this._mpVision || (await mp.FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm'));
        this._mpModule = mp;
        this._mpVision = vision;
        this.faceLandmarker = await mp.FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/models/face_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
        });
      } catch {
        this.faceLandmarker = null;
      }
      return this.faceLandmarker;
    })();
    return this._faceInitPromise;
  }

  _processNeuroFrame(now) {
    if (!this.neuroMode) return;
    let faceRes = null;
    if (this.faceLandmarker) {
      try {
        faceRes = this.faceLandmarker.detectForVideo(this.video, now);
      } catch {
        faceRes = null;
      }
    }
    const bsList = faceRes?.faceBlendshapes?.[0]?.categories || [];
    const bsMap = {};
    for (const c of bsList) bsMap[c.categoryName] = c.score;
    const emotionPred = bsList.length ? classifyBlendshapesToEmotion(bsMap) : null;

    const blinkScore = ((bsMap.eyeBlinkLeft || 0) + (bsMap.eyeBlinkRight || 0)) * 0.5;
    const isBlinking = blinkScore > 0.52;
    if (isBlinking && !this._wasBlinking) this._blinkCount += 1;
    this._wasBlinking = isBlinking;

    const lookOutL = (bsMap.eyeLookOutLeft || 0) - (bsMap.eyeLookInLeft || 0);
    const lookUp = (bsMap.eyeLookUpLeft || 0) - (bsMap.eyeLookDownLeft || 0);
    const gazeX = bsList.length ? clamp01(0.54 + lookOutL * 0.25) : 0.55 + Math.sin(now * 0.0012) * 0.06;
    const gazeY = bsList.length ? clamp01(0.58 - lookUp * 0.25) : 0.58 + Math.cos(now * 0.0009) * 0.04;
    const vel = Math.hypot(gazeX - this._lastGaze.x, gazeY - this._lastGaze.y);
    if (vel > 0.04) {
      this._saccadeTimestamps.push(now);
      this._fixationStartMs = now;
    }
    this._saccadeTimestamps = this._saccadeTimestamps.filter((t) => now - t < 60000);
    this._lastGaze = { x: gazeX, y: gazeY };

    const eyeMetrics = {
      pupilL: Number((5.38 + (bsMap.eyeWideLeft || 0) * 0.45 + Math.sin(now * 0.002) * 0.05).toFixed(2)),
      pupilR: Number((5.41 + (bsMap.eyeWideRight || 0) * 0.45 + Math.cos(now * 0.002) * 0.05).toFixed(2)),
      delta: Number((((bsMap.eyeWideLeft || 0) - 0.15) * 0.12).toFixed(2)),
      blinks: this._blinkCount,
      fixationMs: Math.round(now - this._fixationStartMs),
      saccadesPerMin: Math.max(8, this._saccadeTimestamps.length),
      gazeX: Number(gazeX.toFixed(2)),
      gazeY: Number(gazeY.toFixed(2)),
      state: isBlinking ? 'blink' : vel > 0.04 ? 'saccade' : 'fixation',
    };

    if (this.onNeuroUpdate) {
      this.onNeuroUpdate({
        faceResult: faceRes,
        videoEl: this.video,
        emotionPred,
        eyeMetrics,
        nowMs: now,
      });
    }
    if (this.onNeuroCallouts) {
      this._drawNeuroCallouts(this.onNeuroCallouts());
    }
  }

  _drawNeuroCallouts(callouts) {
    if (!callouts || !callouts.length) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '600 10.5px Menlo, monospace';
    for (const c of callouts) {
      ctx.strokeStyle = `${c.color}88`;
      ctx.fillStyle = c.color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(c.x + 22, c.y - 14);
      ctx.lineTo(c.x + 28, c.y - 14);
      ctx.stroke();
      ctx.fillStyle = 'rgba(3, 12, 24, 0.78)';
      const tw = ctx.measureText(c.text).width + 10;
      ctx.fillRect(c.x + 28, c.y - 22, tw, 16);
      ctx.fillStyle = '#e6fbff';
      ctx.fillText(c.text, c.x + 33, c.y - 10);
    }
    ctx.restore();
  }

  async start() {
    if (this.running) return;
    const token = ++this._startToken;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 540 }, facingMode: 'user' },
        audio: false,
      });
      if (token !== this._startToken) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      await this._ensureLandmarker();
      if (token !== this._startToken) {
        this.stop('CAMERA OFF');
        return;
      }
      this.running = true;
      this.onStatus(this.osControl ? 'ALL-APPS VISION' : 'TRACKING ACTIVE', 'READY', [0, 0, 0, 0, 0]);
      this._scheduleNext();
    } catch (err) {
      this.onStatus(`CAMERA ERROR: ${err.message || err}`, 'OFFLINE', [0, 0, 0, 0, 0]);
    }
  }

  stop(reason = 'CAMERA OFF') {
    this._startToken += 1;
    this.running = false;
    this._resetInteractionState();
    this.cursorEl.classList.add('hidden');
    this._clearHover();
    if (this.video) {
      try {
        this.video.pause();
      } catch {}
      this.video.srcObject = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.onStatus(reason, 'OFFLINE', [0, 0, 0, 0, 0]);
  }

  _clearHover() {
    if (this.hoveredTarget) {
      this.hoveredTarget.classList.remove('air-hover');
      this.hoveredTarget = null;
    }
  }

  _scheduleNext(delayMs = 48) {
    if (!this.running) return;
    if (this.osControl && (document.hidden || !document.hasFocus())) {
      setTimeout(() => this._loop(), Math.max(48, delayMs));
    } else if (delayMs >= 45) {
      setTimeout(() => {
        if (this.running) requestAnimationFrame(() => this._loop());
      }, delayMs);
    } else {
      requestAnimationFrame(() => this._loop());
    }
  }

  // Order hands stably so primary hand never flips unexpectedly when 2 hands are in frame
  _orderHands(hands) {
    if (hands.length <= 1 || !this._lastPrimaryWrist) {
      if (hands[0]) this._lastPrimaryWrist = { x: hands[0][0].x, y: hands[0][0].y };
      return hands;
    }
    const d0 = dist2(hands[0][0], this._lastPrimaryWrist);
    const d1 = dist2(hands[1][0], this._lastPrimaryWrist);
    const ordered = d1 < d0 ? [hands[1], hands[0]] : hands;
    this._lastPrimaryWrist = { x: ordered[0][0].x, y: ordered[0][0].y };
    return ordered;
  }

  // Tilt- & distance-invariant finger & hysteresis pinch analyzer with per-hand temporal smoothing
  _analyzeHand(lm, handIdx = 0) {
    const palmSize = Math.max(0.05, dist25(lm[0], lm[9]));
    const st = this._handStates[handIdx] || null;
    const prev = st ? st.prevFingers : [0, 0, 0, 0, 0];

    const fingerSpecs = [
      [5, 6, 7, 8, false],
      [9, 10, 11, 12, false],
      [13, 14, 15, 16, true],
      [17, 18, 19, 20, true],
    ];

    const fingerUp = (idx, [mcp, pip, dip, tip, soft]) => {
      const d1 = jointDot(lm[mcp], lm[pip], lm[dip]);
      const d2 = jointDot(lm[mcp], lm[pip], lm[tip]);
      const ratioWrist = dist25(lm[tip], lm[0]) / (dist25(lm[pip], lm[0]) + 1e-5);
      const reachRatio = dist25(lm[tip], lm[mcp]) / (dist25(lm[pip], lm[mcp]) + 1e-5);
      const wasUp = prev[idx] === 1;
      if (wasUp) {
        return soft
          ? d1 > 0.22 && d2 > 0.18 && ratioWrist > 0.94 && reachRatio > 1.15
          : d1 > 0.28 && d2 > 0.24 && ratioWrist > 0.96 && reachRatio > 1.24;
      }
      return soft
        ? d1 > 0.40 && d2 > 0.35 && ratioWrist > 1.03 && reachRatio > 1.32
        : d1 > 0.48 && d2 > 0.42 && ratioWrist > 1.05 && reachRatio > 1.42;
    };

    const f1 = fingerUp(1, fingerSpecs[0]) ? 1 : 0;
    const f2 = fingerUp(2, fingerSpecs[1]) ? 1 : 0;
    const f3 = fingerUp(3, fingerSpecs[2]) ? 1 : 0;
    const f4 = fingerUp(4, fingerSpecs[3]) ? 1 : 0;

    const pinches = {
      index: dist2(lm[4], lm[8]) / palmSize,
      middle: dist2(lm[4], lm[12]) / palmSize,
      ring: dist2(lm[4], lm[16]) / palmSize,
      pinky: dist2(lm[4], lm[20]) / palmSize,
    };

    const jointMap = {
      index: [5, 6, 8],
      middle: [9, 10, 12],
      ring: [13, 14, 16],
      pinky: [17, 18, 20],
    };

    const isPinchGeometryValid = (name) => {
      const [mcp, pip, tipIdx] = jointMap[name];
      const wristDist = dist25(lm[tipIdx], lm[0]) / palmSize;
      const arcDot = jointDot(lm[mcp], lm[pip], lm[tipIdx]);
      // Prevent closed fist from firing pinch while allowing corner reaches & angled OK pinches
      return wristDist > 0.68 && arcDot > -0.32;
    };

    let activePinch = null;
    const engageFor = (name) => (name === 'ring' || name === 'pinky' ? 0.275 : PINCH_ENGAGE_RATIO);
    const releaseFor = (name) => (name === 'ring' || name === 'pinky' ? 0.375 : PINCH_RELEASE_RATIO);
    if (st) {
      if (st.pinchLatch) {
        if (pinches[st.pinchLatch] < releaseFor(st.pinchLatch) && isPinchGeometryValid(st.pinchLatch)) {
          activePinch = st.pinchLatch;
        } else {
          st.pinchLatch = null;
        }
      }
      if (!st.pinchLatch) {
        const candidates = ['index', 'middle', 'ring', 'pinky'];
        let bestName = null;
        let bestDist = 1.0;
        for (const name of candidates) {
          if (this.osControl && (name === 'ring' || name === 'pinky') && (pinches.index < 0.46 || pinches.middle < 0.46)) {
            continue;
          }
          const thresh = engageFor(name);
          if (isPinchGeometryValid(name) && pinches[name] < thresh && pinches[name] < bestDist) {
            bestDist = pinches[name];
            bestName = name;
          }
        }
        if (bestName && bestName === st.pinchCandidate) {
          st.pinchCandFrames += 1;
        } else {
          st.pinchCandidate = bestName;
          st.pinchCandFrames = bestName ? 1 : 0;
        }
        const neededFrames = bestName && bestDist < 0.34 ? 1 : 2;
        if (bestName && st.pinchCandFrames >= neededFrames) {
          st.pinchLatch = bestName;
          activePinch = bestName;
          st.pinchCandFrames = 0;
        }
      }
    } else {
      let bestDist = 1.0;
      for (const name of ['index', 'middle', 'ring', 'pinky']) {
        const thresh = engageFor(name);
        if (isPinchGeometryValid(name) && pinches[name] < thresh && pinches[name] < bestDist) {
          bestDist = pinches[name];
          activePinch = name;
        }
      }
    }

    // Thumb check via IP straightness + abduction away from palm bases
    const thumbIpStraight = jointDot(lm[2], lm[3], lm[4]) > (prev[0] ? 0.44 : 0.58);
    const thumbAbductPinky = dist25(lm[4], lm[17]) / (dist25(lm[2], lm[17]) + 1e-5);
    const thumbAbductIndex = dist25(lm[4], lm[5]) / palmSize;
    const thumbAbductMid = dist25(lm[4], lm[9]) / palmSize;
    const thumbScore =
      thumbIpStraight &&
      thumbAbductPinky > (prev[0] ? 1.04 : 1.12) &&
      thumbAbductIndex > (prev[0] ? 0.36 : 0.42) &&
      thumbAbductMid > (prev[0] ? 0.40 : 0.46)
        ? 1
        : 0;
    const f0 = activePinch ? 0 : thumbScore;

    let fingers = [f0, f1, f2, f3, f4];
    if (st) {
      st.fingerVotes.push(fingers);
      if (st.fingerVotes.length > 3) st.fingerVotes.shift();
      fingers = [0, 1, 2, 3, 4].map((i) => {
        const sum = st.fingerVotes.reduce((acc, v) => acc + v[i], 0);
        return sum >= Math.ceil(st.fingerVotes.length / 2) ? 1 : 0;
      });
      st.prevFingers = fingers;
    }

    const thumbDeltaY = (lm[4].y - lm[2].y) / palmSize;
    return { palmSize, fingers, pinches, activePinch, thumbDeltaY };
  }

  _classifyHoldGesture(info) {
    const [T, I, M, R, P] = info.fingers;
    if (info.activePinch === 'index' || info.activePinch === 'middle') return null;

    if (T === 1 && I === 0 && M === 0 && R === 0 && P === 0) {
      if (info.thumbDeltaY < -0.22) return { id: 'volume_up', label: 'THUMBS UP // VOLUME +' };
      if (info.thumbDeltaY > 0.20) return { id: 'volume_down', label: 'THUMBS DOWN // VOLUME -' };
    }
    if (T === 0 && I === 1 && M === 0 && R === 0 && P === 1) {
      return { id: 'play_pause', label: 'HORNS // PLAY-PAUSE' };
    }
    if (T === 1 && I === 1 && M === 0 && R === 0 && P === 1) {
      return this.osControl
        ? { id: 'next_track', label: 'ILY 🤟 // NEXT TRACK' }
        : { id: 'toggle_theme', label: 'ILY 🤟 // CYCLE THEME' };
    }
    if (T === 1 && I === 0 && M === 0 && R === 0 && P === 1) {
      return {
        id: this.osControl ? 'exit_overlay' : 'exit_holodesk',
        label: this.osControl ? 'SHAKA // FULL HUD' : 'SHAKA // EXIT HOLODESK',
      };
    }
    if (T === 0 && I === 1 && M === 1 && R === 1 && P === 1) {
      return { id: 'screenshot', label: '4 FINGERS // SCREENSHOT' };
    }
    if (T === 0 && I === 1 && M === 1 && R === 1 && P === 0) {
      return this.osControl
        ? { id: 'mission_control', label: '3 FINGERS // MISSION CONTROL' }
        : { id: 'toggle_explode', label: '3 FINGERS // EXPLODE' };
    }
    if (!this.osControl) {
      if (T === 0 && I === 1 && M === 1 && R === 0 && P === 0) {
        return { id: 'toggle_wireframe', label: 'PEACE // WIREFRAME' };
      }
      if (T === 0 && I === 0 && M === 0 && R === 0 && P === 0) {
        return { id: 'reset_view', label: 'FIST // RESET VIEW' };
      }
      if (info.activePinch === 'ring' && I === 0) return { id: 'toggle_explode', label: 'RING PINCH // EXPLODE' };
      if (info.activePinch === 'pinky' && I === 0) return { id: 'start_job', label: 'PINKY PINCH // SEND JOB' };
    }
    return null;
  }

  _updateHoldGesture(candidate, palmPos, w, h) {
    const now = performance.now();
    if (!candidate || now - this.lastTriggerTs < GESTURE_COOLDOWN_MS) {
      this.holdGesture = null;
      return null;
    }

    if (!this.holdGesture || this.holdGesture.id !== candidate.id) {
      this.holdGesture = candidate;
      this.holdStartTs = now;
      return { ...candidate, progress: 0.05 };
    }

    const elapsed = now - this.holdStartTs;
    const progress = Math.min(1, elapsed / HOLD_DURATION_MS);
    this._drawHoldRing((1 - palmPos.x) * w, palmPos.y * h, progress, candidate.label);

    if (progress >= 1) {
      this.lastTriggerTs = now;
      this.holdGesture = null;
      if (candidate.id === 'reset_view') {
        this.onReset();
      } else {
        this.onDiscreteGesture(candidate.id, candidate.label);
      }
      return { ...candidate, progress: 1, fired: true };
    }
    return { ...candidate, progress };
  }

  _mapActiveZone(lmTip, nowMs) {
    const rawNormX = clamp01(((1 - lmTip.x) - 0.17) / 0.66);
    const rawNormY = clamp01((lmTip.y - 0.20) / 0.60);
    const sx = clamp01(this.filterX.filter(rawNormX, nowMs));
    const sy = clamp01(this.filterY.filter(rawNormY, nowMs));
    this._cursorHistory.push({ x: sx, y: sy, t: nowMs });
    while (this._cursorHistory.length > 0 && nowMs - this._cursorHistory[0].t > 240) {
      this._cursorHistory.shift();
    }
    return { sx, sy };
  }

  _getPrePinchAnchor(nowMs) {
    return { x: this.osNormPos.x, y: this.osNormPos.y };
  }

  _handleOsLoop(h0, info0, w, h, now) {
    const { sx, sy } = this._mapActiveZone(h0[8], now);
    const [T, I, M, R, P] = info0.fingers;
    const sumFingers = T + I + M + R + P;

    // 1. Fist locks pointer so dropping hand rests cleanly
    if (sumFingers === 0 && !info0.activePinch) {
      if (this._dragging && this.onOsInput) {
        this.onOsInput({ kind: 'mouse_up', x: this.osNormPos.x, y: this.osNormPos.y, count: 1 });
        this._dragging = false;
      }
      this._wasIndexPinched = false;
      this._wasMiddlePinched = false;
      this._wasRingPinched = false;
      this._wasPinkyPinched = false;
      this.prevScrollPos = null;
      this.onStatus('ALL-APPS VISION', 'FIST // CURSOR LOCKED', info0.fingers);
      return;
    }

    // 2. Peace Sign (Index + Middle up) -> Smooth Trackpad Scroll
    if (T === 0 && I === 1 && M === 1 && R === 0 && P === 0 && !info0.activePinch) {
      this._wasIndexPinched = false;
      this._wasMiddlePinched = false;
      this._wasRingPinched = false;
      this._wasPinkyPinched = false;
      if (this._dragging && this.onOsInput) {
        this.onOsInput({ kind: 'mouse_up', x: this.osNormPos.x, y: this.osNormPos.y, count: 1 });
        this._dragging = false;
      }
      const midX = (1 - h0[8].x + (1 - h0[12].x)) * 0.5;
      const midY = (h0[8].y + h0[12].y) * 0.5;
      if (this.prevScrollPos && this.onOsInput) {
        const dxRaw = midX - this.prevScrollPos.x;
        const dyRaw = midY - this.prevScrollPos.y;
        this.scrollEma.x = this.scrollEma.x * 0.45 + dxRaw * 0.55;
        this.scrollEma.y = this.scrollEma.y * 0.45 + dyRaw * 0.55;
        const dx = Math.abs(this.scrollEma.x) > 0.0018 ? Math.round(-this.scrollEma.x * 750) : 0;
        const dy = Math.abs(this.scrollEma.y) > 0.0018 ? Math.round(this.scrollEma.y * 1100) : 0;
        if (dx !== 0 || dy !== 0) {
          this.onOsInput({ kind: 'scroll', dx, dy });
        }
      }
      this.prevScrollPos = { x: midX, y: midY };
      this.onStatus('ALL-APPS VISION', 'PEACE // AIR SCROLL', info0.fingers);
      return;
    }
    this.prevScrollPos = null;
    this.scrollEma = { x: 0, y: 0 };

    // 3. Index Pinch -> Aim-Anchored Left Click / Double-Click / Move-to-Drag
    const indexPinched = info0.activePinch === 'index';
    if (indexPinched) {
      this._wasRingPinched = false;
      this._wasPinkyPinched = false;
      if (!this._wasIndexPinched) {
        this._wasIndexPinched = true;
        this._pinchStartTs = now;
        this._pinchAnchor = { x: this.osNormPos.x, y: this.osNormPos.y };
        this._dragging = false;
      } else {
        const elapsed = now - this._pinchStartTs;
        const moved = Math.hypot(sx - this._pinchAnchor.x, sy - this._pinchAnchor.y);
        if (!this._dragging && moved > 0.028 && elapsed > 140) {
          this._dragging = true;
          if (this.onOsInput) {
            this.onOsInput({ kind: 'mouse_down', x: this._pinchAnchor.x, y: this._pinchAnchor.y, count: 1 });
          }
        }
        if (this._dragging && this.onOsInput && now - this._lastOsMoveTs >= 11) {
          this._lastOsMoveTs = now;
          this.osNormPos = { x: sx, y: sy };
          this.onOsInput({ kind: 'move', x: sx, y: sy, dragging: true });
        }
      }
      this.onStatus('ALL-APPS VISION', this._dragging ? 'INDEX PINCH // DRAGGING' : 'INDEX PINCH // CLICK HOLD', info0.fingers);
      return;
    } else if (this._wasIndexPinched) {
      this._wasIndexPinched = false;
      const elapsed = now - this._pinchStartTs;
      const anchor = this._pinchAnchor || this.osNormPos;
      if (this._dragging && this.onOsInput) {
        this.onOsInput({ kind: 'mouse_up', x: sx, y: sy, count: 1 });
        this._dragging = false;
      } else if (this.onOsInput && elapsed < 750) {
        const isDouble = now - this._lastClickTs < 420;
        this._lastClickTs = isDouble ? -10000 : now;
        this.onOsInput({ kind: 'click', x: anchor.x, y: anchor.y, count: isDouble ? 2 : 1 });
        this.onStatus('ALL-APPS VISION', isDouble ? 'DOUBLE CLICK!' : 'LEFT CLICK!', info0.fingers);
      }
    }

    // 4. Middle Pinch -> Real macOS Right Click
    const middlePinched = info0.activePinch === 'middle';
    if (middlePinched) {
      this._wasMiddlePinched = true;
      this.onStatus('ALL-APPS VISION', 'MIDDLE PINCH // RIGHT CLICK', info0.fingers);
      return;
    } else if (this._wasMiddlePinched) {
      this._wasMiddlePinched = false;
      if (this.onOsInput) {
        this.onOsInput({ kind: 'right_click', x: this.osNormPos.x, y: this.osNormPos.y });
      }
      this.onStatus('ALL-APPS VISION', 'RIGHT CLICK!', info0.fingers);
      return;
    }

    // 4b. Ring Pinch -> App/Browser Back (⌘[) | Pinky Pinch -> Forward (⌘])
    const ringPinched = info0.activePinch === 'ring';
    if (ringPinched) {
      this._wasRingPinched = true;
      this.onStatus('ALL-APPS VISION', 'RING PINCH // BACK', info0.fingers);
      return;
    } else if (this._wasRingPinched) {
      this._wasRingPinched = false;
      if (this.onOsInput) {
        this.onOsInput({ kind: 'action', action: 'browser_back' });
      }
      this.onStatus('ALL-APPS VISION', 'NAVIGATE BACK!', info0.fingers);
      return;
    }

    const pinkyPinched = info0.activePinch === 'pinky';
    if (pinkyPinched) {
      this._wasPinkyPinched = true;
      this.onStatus('ALL-APPS VISION', 'PINKY PINCH // FORWARD', info0.fingers);
      return;
    } else if (this._wasPinkyPinched) {
      this._wasPinkyPinched = false;
      if (this.onOsInput) {
        this.onOsInput({ kind: 'action', action: 'browser_forward' });
      }
      this.onStatus('ALL-APPS VISION', 'NAVIGATE FORWARD!', info0.fingers);
      return;
    }

    // 5. Open-palm 5-finger horizontal swipe -> Switch Mac Space Left / Right
    if (sumFingers === 5 && now - this.lastSwipeTs > 1200) {
      this.swipeHistory.push({ x: 1 - h0[9].x, t: now });
      this.swipeHistory = this.swipeHistory.filter((p) => now - p.t < 420);
      if (this.swipeHistory.length >= 4) {
        const deltaX = this.swipeHistory[this.swipeHistory.length - 1].x - this.swipeHistory[0].x;
        if (Math.abs(deltaX) > 0.21) {
          this.lastSwipeTs = now;
          this.swipeHistory = [];
          this.holdGesture = null;
          const act = deltaX > 0 ? 'space_right' : 'space_left';
          if (this.onOsInput) this.onOsInput({ kind: 'action', action: act });
          this.onStatus('ALL-APPS VISION', deltaX > 0 ? 'PALM SWIPE // SPACE RIGHT' : 'PALM SWIPE // SPACE LEFT', info0.fingers);
          return;
        }
      }
    } else {
      this.swipeHistory = [];
    }

    // 6. Discrete Hold Poses (Volume, Play/Pause, Mission Control, Screenshot, Return HUD)
    const candidate = this._classifyHoldGesture(info0);
    const holdState = this._updateHoldGesture(candidate, h0[9], w, h);
    if (holdState) {
      this.onStatus('ALL-APPS VISION', holdState.label, info0.fingers);
      return;
    }

    // 7. Pointer Tracking (~90Hz) with freeze only during tight index pinch approach
    const approachingPinch = info0.pinches && info0.pinches.index < 0.49;
    if (!approachingPinch && (I === 1 || sumFingers <= 2)) {
      const moved = Math.hypot(sx - this.osNormPos.x, sy - this.osNormPos.y);
      if (moved > 0.001) {
        this.osNormPos = { x: sx, y: sy };
        if (this.onOsInput && now - this._lastOsMoveTs >= 11) {
          this._lastOsMoveTs = now;
          this.onOsInput({ kind: 'move', x: sx, y: sy, dragging: false });
        }
      }
    }

    const modeLabel = I === 1 && sumFingers === 1 ? 'INDEX // OS CURSOR' : `${sumFingers} FINGERS // OS READY`;
    this.onStatus('ALL-APPS VISION', modeLabel, info0.fingers);
  }

  _loop() {
    if (!this.running) return;

    if (this.video.readyState < 2 || !this.landmarker || !this.video.videoWidth || !this.video.videoHeight) {
      this._scheduleNext(90);
      return;
    }
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    const now = performance.now();
    let res = null;
    try {
      res = this.landmarker.detectForVideo(this.video, now);
    } catch {
      this._scheduleNext(90);
      return;
    }
    this._lastLatencyMs = Math.round((performance.now() - now) * 10) / 10;
    this._fpsWindow.push(now);
    while (this._fpsWindow.length > 20) this._fpsWindow.shift();
    this.ctx.clearRect(0, 0, w, h);

    if (this.neuroMode) {
      this._processNeuroFrame(now);
    }

    const rawHands = res?.landmarks || [];
    // Throttle cleanly: ~20 FPS active tracking, ~8 FPS idle when no hands in frame (slashes CPU/GPU)
    this._scheduleNext(rawHands.length > 0 ? 48 : 120);
    if (rawHands.length === 0) {
      if (this.harpMode) {
        const hStat = this.laserHarp.updateHands([], [], w, h, now, this.ctx);
        if (this.onHarpUpdate) this.onHarpUpdate({ ...hStat, handsCount: 0, pointsCount: 0, latencyMs: this._lastLatencyMs });
      }
      this.smoothCursor = null;
      this.prevRotatePos = null;
      this.prevPanPos = null;
      this.prevScrollPos = null;
      this.prevDualSpan = null;
      this.prevDualAngle = null;
      this.prevDualMid = null;
      this._wasIndexPinched = false;
      this._wasMiddlePinched = false;
      this._wasRingPinched = false;
      this._wasPinkyPinched = false;
      this._wasSecIndexPinched = false;
      this._wasSecMiddlePinched = false;
      this.holdGesture = null;
      this.swipeHistory = [];
      this.lastLandmarks = null;
      this.lastNeuralPred = null;
      this._activeFingers1 = null;
      this._neuroPrevHandPos = null;
      this._resetShieldStates();
      this.cursorEl.classList.add('hidden');
      this._clearHover();
      if (this.onHover) this.onHover(null, null);
      this._emitStatus(this.osControl ? 'ALL-APPS VISION' : this.harpMode ? 'LASER HARP' : this.neuroMode ? 'NEURO BRAIN' : 'TRACKING ACTIVE', 'NO HANDS', [0, 0, 0, 0, 0]);
      return;
    }

    const hands = this._orderHands(rawHands);
    this.lastLandmarks = hands[0];
    this.lastNeuralPred = this.predictNeural(hands[0]);
    const analyses = hands.map((lm, idx) => this._analyzeHand(lm, idx));
    this._activeFingers1 = analyses[1] ? analyses[1].fingers : null;
    for (let i = 0; i < hands.length; i++) {
      this._drawHand(hands[i], analyses[i], w, h);
    }

    const h0 = hands[0];
    const info0 = analyses[0];

    if (this.osControl) {
      this.cursorEl.classList.add('hidden');
      if (hands.length >= 2) {
        this._handleDualOsLoop(h0, info0, hands[1], analyses[1], w, h, now);
      } else {
        this._handleOsLoop(h0, info0, w, h, now);
      }
      return;
    }

    // 1. Eldritch / Stark Dual-Palm Mandalas, Wrist-Rotate Actions & 2-Hand Tear-Open Holographic Portal
    const shieldsActive = this.arcaneMode || this.palmShields;
    let portalOpened = false;
    let shieldActionTag = null;
    let shieldSteered = false;
    if (shieldsActive) {
      const themeKey = this.arcaneMode ? 'arcane' : this.holoTheme;
      for (let i = 0; i < hands.length; i++) {
        const sumI = analyses[i].fingers.reduce((a, b) => a + b, 0);
        const st = this._shieldStates[i];
        if (sumI >= 4 && !analyses[i].activePinch) {
          const { rollAngle, tiltScale } = computePalmOrientation(hands[i]);
          const dRoll = st.prevRoll !== null ? unwrapAngleDelta(rollAngle, st.prevRoll) : 0;
          const pos = { x: 1 - hands[i][9].x, y: hands[i][9].y };
          const dx = st.prevPos ? pos.x - st.prevPos.x : 0;
          const dy = st.prevPos ? pos.y - st.prevPos.y : 0;
          st.prevRoll = rollAngle;
          st.prevPos = pos;

          st.spinEnergy = Math.max(0, Math.min(2.0, st.spinEnergy * 0.85 + Math.abs(dRoll) * 4.5));
          if (Math.abs(dRoll) > 0.012) {
            if (Math.sign(dRoll) === Math.sign(st.cumRoll) || Math.abs(st.cumRoll) < 0.08) {
              st.cumRoll += dRoll;
            } else {
              st.cumRoll *= 0.4;
            }
          } else {
            st.cumRoll *= 0.90;
          }

          // Continuous Hologram Orbit + Z-Roll when rotating open hand with Palm Shields ON
          if (i === 0 && !this.armorMode && !this.harpMode) {
            if (Math.abs(dRoll) > 0.005 && this.onRoll) {
              this.onRoll(dRoll * 1.45);
              shieldSteered = true;
            }
            if (Math.hypot(dx, dy) > 0.0022 && this.onRotate) {
              this.onRotate(dx * 1.25, dy * 1.05);
              shieldSteered = true;
            }
          }

          // Discrete Wrist Twist >= ~32 deg -> Fire Shield Surge / Scan Action
          if (Math.abs(st.cumRoll) >= 0.56 && now - st.lastSurgeTs > 1000) {
            const cw = st.cumRoll > 0;
            st.lastSurgeTs = now;
            st.surgeUntil = now + 720;
            st.cumRoll = 0;
            if (this.onShieldAction) {
              this.onShieldAction({ kind: cw ? 'rotate_cw' : 'rotate_ccw', hand: i });
            }
            shieldActionTag = cw ? 'PALM SHIELD // ROTATE CW → SURGE' : 'PALM SHIELD // ROTATE CCW → SCAN';
          }

          drawPalmMandala(this.ctx, hands[i], w, h, now, themeKey, {
            rollAngle,
            tiltScale,
            spinEnergy: st.spinEnergy,
            surgeFlash: now < st.surgeUntil ? (st.surgeUntil - now) / 720 : 0,
          });
        } else {
          st.prevRoll = null;
          st.prevPos = null;
          st.cumRoll = 0;
          st.spinEnergy *= 0.7;
        }
      }
      if (hands.length < 2) {
        this._shieldStates[1].prevRoll = null;
        this._shieldStates[1].prevPos = null;
        this._shieldStates[1].cumRoll = 0;
        this._prevPortalAngle = null;
      }

      if (hands.length >= 2) {
        const p0 = analyses[0].activePinch || analyses[0].pinches.index < PINCH_RELEASE_RATIO;
        const p1 = analyses[1].activePinch || analyses[1].pinches.index < PINCH_RELEASE_RATIO;
        const s0 = analyses[0].fingers.reduce((a, b) => a + b, 0);
        const s1 = analyses[1].fingers.reduce((a, b) => a + b, 0);
        const pt0 = { x: (1 - (hands[0][4].x + hands[0][8].x) * 0.5) * w, y: ((hands[0][4].y + hands[0][8].y) * 0.5) * h };
        const pt1 = { x: (1 - (hands[1][4].x + hands[1][8].x) * 0.5) * w, y: ((hands[1][4].y + hands[1][8].y) * 0.5) * h };
        const span = Math.hypot(pt0.x - pt1.x, pt0.y - pt1.y);
        if ((p0 && p1 && span >= 90) || (this.arcaneMode && s0 <= 2 && s1 <= 2 && span >= 130)) {
          drawTearPortal(this.ctx, pt0, pt1, w, h, now, this.telemetryData, themeKey);
          const pAng = Math.atan2(pt1.y - pt0.y, pt1.x - pt0.x);
          const dPortalAng = this._prevPortalAngle !== null ? unwrapAngleDelta(pAng, this._prevPortalAngle) : 0;
          this._prevPortalAngle = pAng;
          if (Math.abs(dPortalAng) > 0.004 && this.onRoll) {
            this.onRoll(-dPortalAng * 1.5);
          }
          portalOpened = true;
        } else {
          this._prevPortalAngle = null;
        }
      }
    }

    if (now < this.haloUntil) {
      drawHaloCrownFX(this.ctx, w * 0.5, Math.max(76, h * 0.18), 96, now, this.haloTitle);
    }

    if (shieldActionTag) {
      this._emitStatus('PALM SHIELDS', shieldActionTag, info0.fingers);
      if (!this.armorMode && !this.harpMode) return;
    }

    if (this.arcaneMode && hands.length >= 2 && portalOpened) {
      this._emitStatus('ARCANE PORTAL', '2H PORTAL // ROTATE & STRETCH', info0.fingers);
      return;
    }

    if (shieldsActive && shieldSteered && hands.length === 1 && !this.armorMode && !this.harpMode && !(this.spatialCards && this.spatialCards.active) && !this.sigilDrawMode) {
      this._emitStatus('PALM SHIELDS', 'PALM ROTATE // ORBIT + TWIST', info0.fingers);
      return;
    }

    // 2. Spatial Floating Cards Mode (Pinch Drag, 2H Zoom, Double-Pinch Focus; Dock air-clicks always active)
    if (this.spatialCards && this.spatialCards.active) {
      const rect = this.canvas.getBoundingClientRect();
      const { sx, sy } = this._mapActiveZone(h0[8], now);
      const approachingPinch = info0.pinches && info0.pinches.index < PINCH_RELEASE_RATIO;
      const curPx = rect.left + sx * rect.width;
      const curPy = rect.top + sy * rect.height;
      const indexPinched = info0.activePinch === 'index';
      if (!approachingPinch || !this.smoothCursor) {
        this.smoothCursor = { x: curPx, y: curPy };
      }
      this.cursorEl.classList.remove('hidden');
      this.cursorEl.classList.toggle('pinched', indexPinched);
      this.cursorEl.style.left = `${this.smoothCursor.x}px`;
      this.cursorEl.style.top = `${this.smoothCursor.y}px`;

      const hitEl = !this.spatialCards.grabs[0]
        ? (document.elementFromPoint(this.smoothCursor.x, this.smoothCursor.y)?.closest('[data-air-target]') || null)
        : null;
      if (hitEl !== this.hoveredTarget) {
        this._clearHover();
        if (hitEl) {
          this.hoveredTarget = hitEl;
          hitEl.classList.add('air-hover');
        }
      }
      if (indexPinched && !this._wasIndexPinched && hitEl) {
        this.onAirTap(hitEl);
        this._wasIndexPinched = true;
        this._emitStatus('SPATIAL UI', `AIR CLICK // ${hitEl.textContent.trim()}`, info0.fingers);
        return;
      }
      if (!indexPinched) this._wasIndexPinched = false;

      const spStatus = hitEl ? null : this.spatialCards.updateHands(hands, analyses, w, h, 48, now, this.ctx);
      if (spStatus) {
        this._emitStatus('SPATIAL UI', spStatus, info0.fingers);
        return;
      }
      if (hitEl) {
        this._emitStatus('SPATIAL UI', `AIR HOVER // ${hitEl.textContent.trim()}`, info0.fingers);
        return;
      }
    }

    // 3. Air-Drawn Sigil / Shape Recognizer Mode (Pinch -> Neon Trail -> Release Classify)
    if (this.sigilDrawMode) {
      const { sx, sy } = this._mapActiveZone(h0[8], now);
      const rect = this.canvas.getBoundingClientRect();
      const approachingPinch = info0.pinches && info0.pinches.index < PINCH_RELEASE_RATIO;
      const curPx = rect.left + sx * rect.width;
      const curPy = rect.top + sy * rect.height;
      const indexPinched = info0.activePinch === 'index';
      if (!approachingPinch || !this.smoothCursor) {
        this.smoothCursor = { x: curPx, y: curPy };
      }
      this.cursorEl.classList.remove('hidden');
      this.cursorEl.classList.toggle('pinched', indexPinched);
      this.cursorEl.style.left = `${this.smoothCursor.x}px`;
      this.cursorEl.style.top = `${this.smoothCursor.y}px`;

      const hitEl = document.elementFromPoint(this.smoothCursor.x, this.smoothCursor.y)?.closest('[data-air-target]') || null;
      if (hitEl !== this.hoveredTarget) {
        this._clearHover();
        if (hitEl) {
          this.hoveredTarget = hitEl;
          hitEl.classList.add('air-hover');
        }
      }

      if (indexPinched && !this.wasSigilPinched && hitEl) {
        this.onAirTap(hitEl);
        this.wasSigilPinched = true;
        this.sigilStroke = [];
        return;
      }

      if (indexPinched && !hitEl) {
        this.wasSigilPinched = true;
        const pt = {
          x: (1 - (h0[4].x + h0[8].x) * 0.5) * w,
          y: ((h0[4].y + h0[8].y) * 0.5) * h,
        };
        const prevPt = this.sigilStroke[this.sigilStroke.length - 1];
        if (!prevPt || Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) >= 4.0) {
          this.sigilStroke.push(pt);
        }
        drawSigilStroke(this.ctx, this.sigilStroke, (VISION_THEME_COLORS[this.holoTheme] || VISION_THEME_COLORS.cyan).primary);
        this._emitStatus('SIGIL DRAW', `SKETCHING (${this.sigilStroke.length} PTS)`, info0.fingers);
        return;
      }

      if (!indexPinched && this.wasSigilPinched) {
        this.wasSigilPinched = false;
        const stroke = this.sigilStroke.length > 10 ? this.sigilStroke.slice(0, -1) : [...this.sigilStroke];
        this.sigilStroke = [];
        if (stroke.length >= 8) {
          this.lastDrawnStroke = stroke;
          const resSigil = this.sigilRecognizer.classify(stroke);
          this.sigilFlashStroke = stroke;
          this.sigilFlashUntil = now + 1250;
          this.sigilFlashLabel = resSigil.ok
            ? `${resSigil.label.toUpperCase()} (${Math.round(resSigil.confidence * 100)}%)`
            : `UNCLEAR (${Math.round((resSigil.confidence || 0) * 100)}%)`;
          if (resSigil.ok && resSigil.label === 'circle') {
            this.triggerHaloFX(`CIRCLE (${Math.round(resSigil.confidence * 100)}%)`);
          }
          if (this.onSigilResult) this.onSigilResult(resSigil, stroke);
        }
      }
      if (!indexPinched && !hitEl) {
        const candidate = this._classifyHoldGesture(info0);
        const holdState = this._updateHoldGesture(candidate, h0[9], w, h);
        if (holdState) {
          this._emitStatus('SIGIL DRAW', holdState.label, info0.fingers);
          return;
        }
      }
      if (now < this.sigilFlashUntil && this.sigilFlashStroke.length > 2) {
        drawSigilStroke(this.ctx, this.sigilFlashStroke, '#6cf8ff');
        const cx = this.sigilFlashStroke.reduce((a, p) => a + p.x, 0) / this.sigilFlashStroke.length;
        const cy = this.sigilFlashStroke.reduce((a, p) => a + p.y, 0) / this.sigilFlashStroke.length;
        this.ctx.save();
        this.ctx.font = '700 13px Menlo, monospace';
        this.ctx.fillStyle = '#ffae38';
        this.ctx.textAlign = 'center';
        this.ctx.fillText(this.sigilFlashLabel, cx, cy - 12);
        this.ctx.restore();
      }
      this._emitStatus('SIGIL DRAW', hitEl ? `AIR HOVER // ${hitEl.textContent.trim()}` : 'PINCH & DRAW SHAPE', info0.fingers);
      return;
    }

    // 4. Interactive Point-Cloud Iron Man Armor Mode (Pinch Pull Parts, Fist Charge -> Blast, Open Hand Rotate)
    if (this.armorMode && this.onArmorEvent) {
      const rect = this.canvas.getBoundingClientRect();
      const { sx, sy } = this._mapActiveZone(h0[8], now);
      const approachingPinch = info0.pinches && info0.pinches.index < PINCH_RELEASE_RATIO;
      const curPx = rect.left + sx * rect.width;
      const curPy = rect.top + sy * rect.height;
      const h0Pinched = info0.activePinch === 'index';
      if (!approachingPinch || !this.smoothCursor) {
        this.smoothCursor = { x: curPx, y: curPy };
      }
      this.cursorEl.classList.remove('hidden');
      this.cursorEl.classList.toggle('pinched', h0Pinched);
      this.cursorEl.style.left = `${this.smoothCursor.x}px`;
      this.cursorEl.style.top = `${this.smoothCursor.y}px`;

      const hitEl = document.elementFromPoint(this.smoothCursor.x, this.smoothCursor.y)?.closest('[data-air-target]') || null;
      if (hitEl !== this.hoveredTarget) {
        this._clearHover();
        if (hitEl) {
          this.hoveredTarget = hitEl;
          hitEl.classList.add('air-hover');
        }
      }

      if (h0Pinched && !this._armorWasPinched[0] && hitEl) {
        this.onAirTap(hitEl);
        this._armorWasPinched[0] = true;
        this._emitStatus('ARMOR SUIT', `AIR CLICK // ${hitEl.textContent.trim()}`, info0.fingers);
        return;
      }

      let anyGrabbing = false;
      for (let hi = 0; hi < 2; hi++) {
        const lm = hands[hi];
        const inf = analyses[hi];
        const isPinched = Boolean(lm && inf && inf.activePinch === 'index');
        if (isPinched && !(hi === 0 && hitEl)) {
          anyGrabbing = true;
          const mx = 1 - (lm[4].x + lm[8].x) * 0.5;
          const my = (lm[4].y + lm[8].y) * 0.5;
          const nx = clamp01((mx - 0.10) / 0.80);
          const ny = clamp01((my - 0.08) / 0.84);
          if (!this._armorWasPinched[hi]) {
            this._armorWasPinched[hi] = true;
            this.onArmorEvent({ kind: 'grab', hand: hi, nx, ny });
          } else {
            this.onArmorEvent({ kind: 'move', hand: hi, nx, ny });
          }
        } else if (this._armorWasPinched[hi]) {
          this._armorWasPinched[hi] = false;
          this.onArmorEvent({ kind: 'release', hand: hi });
        }
      }

      if (anyGrabbing) {
        this._armorChargeStart = 0;
        this._armorCharged = false;
        this._armorPrevOpenX = null;
        this.onArmorEvent({ kind: 'charge', level: 0, hands: hands.length, pinches: analyses.filter((a) => a.activePinch === 'index').length });
        this._emitStatus('ARMOR SUIT', 'PINCH // DETACHING ARMOR PART', info0.fingers);
        return;
      }

      const sum0 = info0.fingers.reduce((a, b) => a + b, 0);
      // Fist & hold -> Charge Repulsor
      if (sum0 === 0 && !info0.activePinch) {
        if (!this._armorChargeStart) this._armorChargeStart = now;
        const level = clamp01((now - this._armorChargeStart) / 850);
        this._armorCharged = level >= 0.35;
        this._armorPrevOpenX = null;
        this._drawHoldRing((1 - h0[9].x) * w, h0[9].y * h, level, level > 0.35 ? 'CHARGED // OPEN PALM!' : 'CHARGING...');
        this.onArmorEvent({ kind: 'charge', level, hands: hands.length, pinches: 0 });
        this._emitStatus('ARMOR SUIT', `CHARGING REPULSOR ${Math.round(level * 100)}%`, info0.fingers);
        return;
      }

      // Snap Open Palm after Fist -> Explosive Blast!
      if (this._armorCharged && sum0 >= 4) {
        this._armorCharged = false;
        this._armorChargeStart = 0;
        this._armorPrevOpenX = 1 - h0[9].x;
        this.onArmorEvent({ kind: 'blast', hands: hands.length, pinches: 0 });
        this._emitStatus('ARMOR SUIT', 'REPULSOR BLAST!!', info0.fingers);
        return;
      }
      this._armorChargeStart = 0;
      this._armorCharged = false;
      this.onArmorEvent({ kind: 'charge', level: 0, hands: hands.length, pinches: 0 });

      // Discrete Mac/Holodesk Hold Gestures (Theme, Vol, Play, Exit, Screenshot) when not charging/pinching
      if (!hitEl && !h0Pinched) {
        const candidate = this._classifyHoldGesture(info0);
        if (candidate && candidate.id !== 'reset_view') {
          const holdState = this._updateHoldGesture(candidate, h0[9], w, h);
          if (holdState) {
            this._emitStatus('ARMOR SUIT', holdState.label, info0.fingers);
            return;
          }
        }
      }

      // One Open Hand Sideways -> Rotate Armor Suit
      if (sum0 >= 3 && !info0.activePinch && !hitEl) {
        const curX = 1 - h0[9].x;
        if (this._armorPrevOpenX !== null) {
          const dx = curX - this._armorPrevOpenX;
          if (Math.abs(dx) > 0.002) this.onRotate(dx * 1.4, 0);
        }
        this._armorPrevOpenX = curX;
        this._emitStatus('ARMOR SUIT', 'OPEN HAND // ROTATE ARMOR', info0.fingers);
        return;
      }
      this._armorPrevOpenX = null;
      this._emitStatus('ARMOR SUIT', 'PINCH PART / FIST CHARGE', info0.fingers);
      return;
    }

    // 4B. Holographic 2-Hand Laser Harp Mode (4.mp4: Pinch Both Hands -> Stretch String, Flick Tip -> Play Note)
    if (this.harpMode) {
      const rect = this.canvas.getBoundingClientRect();
      const { sx, sy } = this._mapActiveZone(h0[8], now);
      const curPx = rect.left + sx * rect.width;
      const curPy = rect.top + sy * rect.height;
      this.cursorEl.classList.remove('hidden');
      this.cursorEl.classList.toggle('pinched', info0.activePinch === 'index');
      this.cursorEl.style.left = `${curPx}px`;
      this.cursorEl.style.top = `${curPy}px`;

      const hitEl = document.elementFromPoint(curPx, curPy)?.closest('[data-air-target]') || null;
      if (hitEl !== this.hoveredTarget) {
        this._clearHover();
        if (hitEl) {
          this.hoveredTarget = hitEl;
          hitEl.classList.add('air-hover');
        }
      }
      if (info0.activePinch === 'index' && !this._wasIndexPinched && hitEl && hands.length === 1) {
        this.onAirTap(hitEl);
        this._wasIndexPinched = true;
        this._emitStatus('LASER HARP', `AIR CLICK // ${hitEl.textContent.trim()}`, info0.fingers);
        return;
      }
      this._wasIndexPinched = info0.activePinch === 'index';

      const harpState = this.laserHarp.updateHands(hands, analyses, w, h, now, this.ctx);
      if (this.onHarpUpdate) {
        this.onHarpUpdate({
          ...harpState,
          handsCount: hands.length,
          pointsCount: hands.length * 21,
          latencyMs: this._lastLatencyMs,
        });
      }
      const modeTag = harpState.drafting
        ? '2H PINCH // STRETCH STRING'
        : harpState.stringsCount > 0
        ? `HARP (${harpState.stringsCount} STRINGS) // ${harpState.lastNote}`
        : 'PINCH BOTH HANDS TO PULL STRING';
      this._emitStatus('LASER HARP', modeTag, info0.fingers);
      return;
    }

    // 4C. Neuro-Affective 3D Brain Gesture Control (5.mp4: 1-Hand Rotate, 2-Hand Split Hemispheres)
    if (this.neuroMode && hands.length === 1 && !info0.activePinch) {
      const sum0 = info0.fingers.reduce((a, b) => a + b, 0);
      const hitEl = this.smoothCursor
        ? document.elementFromPoint(this.smoothCursor.x, this.smoothCursor.y)?.closest('[data-air-target]')
        : null;
      if (sum0 >= 4 && !hitEl) {
        const cur = { x: 1 - h0[9].x, y: h0[9].y };
        if (this._neuroPrevHandPos) {
          const dx = cur.x - this._neuroPrevHandPos.x;
          const dy = cur.y - this._neuroPrevHandPos.y;
          if (Math.hypot(dx, dy) > 0.0025) this.onRotate(dx * 1.35, dy * 1.15);
        }
        this._neuroPrevHandPos = cur;
        this._emitStatus('NEURO BRAIN', 'OPEN PALM // ORBIT CORTEX', info0.fingers);
        return;
      }
      this._neuroPrevHandPos = null;
    } else {
      this._neuroPrevHandPos = null;
    }

    if (this.particleMode && this.onParticleHand) {
      const pRawX = clamp01(((1 - h0[9].x) - 0.16) / 0.68);
      const pRawY = clamp01((h0[9].y - 0.16) / 0.66);
      const px = clamp01(this.particleFilterX.filter(pRawX, now));
      const py = clamp01(this.particleFilterY.filter(pRawY, now));
      const [T, I, M, R, P] = info0.fingers;
      const sum = T + I + M + R + P;
      let pMode = 'burst';
      if (hands.length >= 2 && sum >= 4 && analyses[1].fingers.reduce((a, b) => a + b, 0) >= 4) {
        pMode = 'explode';
      } else if (hands.length >= 2 && sum === 0 && analyses[1].fingers.reduce((a, b) => a + b, 0) === 0) {
        pMode = 'vortex';
      } else if (sum === 0) pMode = 'vortex';
      else if (sum === 5) pMode = 'explode';
      else if ((I === 1 && P === 1 && M === 0 && R === 0) || (T === 0 && I === 1 && M === 1 && R === 1 && P === 0)) pMode = 'swords';
      else if (I === 1 && M === 1 && R === 0 && P === 0) pMode = 'stream';
      else if (I === 1 && sum <= 2) pMode = 'stream';
      this.onParticleHand(pMode, px, py);
    }

    // --- Interactive 2-Hand Holodesk Gestures ---
    if (hands.length >= 2) {
      const h1 = hands[1];
      const info1 = analyses[1];
      const f0 = info0.fingers;
      const f1 = info1.fingers;
      const sum0 = f0.reduce((a, b) => a + b, 0);
      const sum1 = f1.reduce((a, b) => a + b, 0);
      const bothIndexPinched = info0.activePinch === 'index' && info1.activePinch === 'index';
      const bothOpenPalms = sum0 >= 4 && sum1 >= 4;
      const bothPeace =
        f0[0] === 0 && f0[1] === 1 && f0[2] === 1 && f0[3] === 0 && f0[4] === 0 &&
        f1[0] === 0 && f1[1] === 1 && f1[2] === 1 && f1[3] === 0 && f1[4] === 0;
      const bothFists = sum0 === 0 && sum1 === 0 && !info0.activePinch && !info1.activePinch;

      // 2-Hand Pinch Grab -> Simultaneous Zoom + Wheel Roll + Pan
      if (bothIndexPinched && !this.arcaneMode) {
        const span = dist2(h0[8], h1[8]);
        const angle = Math.atan2(h1[8].y - h0[8].y, (1 - h1[8].x) - (1 - h0[8].x));
        const mid = { x: ((1 - h0[8].x) + (1 - h1[8].x)) * 0.5, y: (h0[8].y + h1[8].y) * 0.5 };
        if (this.prevDualSpan !== null && span > 0.02) {
          const factor = span / this.prevDualSpan;
          if (Math.abs(factor - 1) > 0.004) this.onZoom(factor);
        }
        if (this.prevDualAngle !== null && this.onRoll) {
          const dAng = Math.atan2(Math.sin(angle - this.prevDualAngle), Math.cos(angle - this.prevDualAngle));
          if (Math.abs(dAng) > 0.004) this.onRoll(-dAng * 1.4);
        }
        if (this.prevDualMid !== null && this.onPan) {
          this.onPan((mid.x - this.prevDualMid.x) * 0.7, (mid.y - this.prevDualMid.y) * 0.7);
        }
        this.prevDualSpan = span;
        this.prevDualAngle = angle;
        this.prevDualMid = mid;
        this.prevRotatePos = null;
        this.prevPanPos = null;
        this.holdGesture = null;
        this._emitStatus('2 HANDS LOCKED', '2H GRAB // ZOOM + STEER + PAN', info0.fingers);
        return;
      }

      if (bothOpenPalms && !this.arcaneMode) {
        const palmSpan = Math.abs(h0[9].x - h1[9].x);
        const explodeVal = Math.max(0, Math.min(1.5, (palmSpan - 0.20) * 2.8));
        this.onExplodeAnalog(explodeVal);
        this.prevDualSpan = null;
        this.prevDualAngle = null;
        this.prevDualMid = null;
        this.prevRotatePos = null;
        this.prevPanPos = null;
        this.holdGesture = null;
        this._emitStatus('2 HANDS LOCKED', `2H PALMS // EXPLODE ${Math.round(explodeVal * 100)}%`, info0.fingers);
        return;
      }

      if (bothPeace) {
        const hold = this._updateHoldGesture({ id: 'toggle_scan', label: '2H PEACE // X-RAY SCAN' }, h0[9], w, h);
        if (hold) {
          this._emitStatus('2 HANDS LOCKED', hold.label, info0.fingers);
          return;
        }
      }

      if (bothFists) {
        const hold = this._updateHoldGesture({ id: 'reset_view', label: '2H FISTS // ASSEMBLE + RESET' }, h0[9], w, h);
        if (hold) {
          this._emitStatus('2 HANDS LOCKED', hold.label, info0.fingers);
          return;
        }
      }
    }
    this.prevDualSpan = null;
    this.prevDualAngle = null;
    this.prevDualMid = null;

    const approachingPinch = info0.pinches && info0.pinches.index < PINCH_RELEASE_RATIO;
    const { sx, sy } = this._mapActiveZone(h0[8], now);
    const indexPinched = info0.activePinch === 'index';
    const curPx = sx * window.innerWidth;
    const curPy = 48 + sy * (window.innerHeight - 48);
    if (!approachingPinch || !this.smoothCursor) {
      this.smoothCursor = { x: curPx, y: curPy };
    }

    this.cursorEl.classList.remove('hidden');
    this.cursorEl.classList.toggle('pinched', indexPinched);
    this.cursorEl.style.left = `${this.smoothCursor.x}px`;
    this.cursorEl.style.top = `${this.smoothCursor.y}px`;

    const hitEl =
      document.elementFromPoint(this.smoothCursor.x, this.smoothCursor.y)?.closest('[data-air-target]') ||
      null;
    if (hitEl !== this.hoveredTarget) {
      this._clearHover();
      if (hitEl) {
        this.hoveredTarget = hitEl;
        hitEl.classList.add('air-hover');
      }
    }

    if (this.onHover && !hitEl && !indexPinched) {
      this.onHover(sx, sy);
    } else if (this.onHover && hitEl) {
      this.onHover(null, null);
    }

    if (indexPinched && !this._wasIndexPinched && hitEl) {
      this.onAirTap(hitEl);
      this._emitStatus('TRACKING ACTIVE', `AIR CLICK // ${hitEl.textContent.trim()}`, info0.fingers);
      this._wasIndexPinched = true;
      this.holdGesture = null;
      return;
    }

    if (indexPinched && !hitEl) {
      const curX = 1 - h0[8].x;
      const curY = h0[8].y;
      if (this.prevRotatePos) {
        this.onRotate(curX - this.prevRotatePos.x, curY - this.prevRotatePos.y);
      }
      this.prevRotatePos = { x: curX, y: curY };
      this.prevPanPos = null;
      this._wasIndexPinched = true;
      this.holdGesture = null;
      this._emitStatus('TRACKING ACTIVE', 'INDEX PINCH // ROTATE 3D', info0.fingers);
      return;
    }
    this.prevRotatePos = null;
    this._wasIndexPinched = indexPinched;

    if (info0.activePinch === 'middle') {
      const curX = 1 - h0[12].x;
      const curY = h0[12].y;
      if (this.prevPanPos) {
        this.onPan(curX - this.prevPanPos.x, curY - this.prevPanPos.y);
      }
      this.prevPanPos = { x: curX, y: curY };
      this.holdGesture = null;
      this._emitStatus('TRACKING ACTIVE', 'MIDDLE PINCH // PAN 3D', info0.fingers);
      return;
    }
    this.prevPanPos = null;

    const sumFingers = info0.fingers.reduce((a, b) => a + b, 0);
    if (sumFingers === 5 && !info0.activePinch && now - this.lastSwipeTs > 1200) {
      this.swipeHistory.push({ x: 1 - h0[9].x, t: now });
      this.swipeHistory = this.swipeHistory.filter((p) => now - p.t < 420);
      if (this.swipeHistory.length >= 4) {
        const deltaX = this.swipeHistory[this.swipeHistory.length - 1].x - this.swipeHistory[0].x;
        if (Math.abs(deltaX) > 0.21) {
          this.lastSwipeTs = now;
          this.swipeHistory = [];
          this.holdGesture = null;
          this.onSwipe(deltaX > 0 ? 1 : -1);
          this._emitStatus('TRACKING ACTIVE', deltaX > 0 ? 'PALM SWIPE // NEXT MODEL' : 'PALM SWIPE // PREV MODEL', info0.fingers);
          return;
        }
      }
    } else {
      this.swipeHistory = [];
    }

    const candidate = this._classifyHoldGesture(info0);
    const holdState = this._updateHoldGesture(candidate, h0[9], w, h);
    if (holdState) {
      this._emitStatus('TRACKING ACTIVE', holdState.label, info0.fingers);
      return;
    }

    const modeTag = hitEl
      ? 'AIR TARGET LOCKED'
      : this.particleMode
      ? 'ENERGY MATRIX // BARE HAND'
      : sumFingers === 1 && info0.fingers[1] === 1
      ? 'INDEX POINTER'
      : sumFingers === 5
      ? 'OPEN PALM // SWIPE OR 2-HAND'
      : `${sumFingers} FINGERS ACTIVE`;
    this._emitStatus('TRACKING ACTIVE', modeTag, info0.fingers);
  }

  _drawHoldRing(x, y, progress, label) {
    const pal = VISION_THEME_COLORS[this.holoTheme] || VISION_THEME_COLORS.cyan;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = pal.accent;
    ctx.shadowBlur = 14;
    ctx.shadowColor = pal.accent;
    ctx.beginPath();
    ctx.arc(x, y, 42, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    ctx.stroke();
    ctx.font = '600 11px Menlo, monospace';
    ctx.fillStyle = pal.accent;
    ctx.textAlign = 'center';
    ctx.fillText(label, x, y - 52);
    ctx.restore();
  }

  _drawHand(lm, info, w, h) {
    const pal = VISION_THEME_COLORS[this.holoTheme] || VISION_THEME_COLORS.cyan;
    const ctx = this.ctx;
    const pt = (p) => ({ x: (1 - p.x) * w, y: p.y * h });

    if (this.harpMode) {
      // Exact 4.mp4 red bone wireframe + triangular palm mesh + yellow-green landmarks
      ctx.save();
      const palmTri = [0, 5, 17].map((i) => pt(lm[i]));
      ctx.fillStyle = 'rgba(255, 52, 48, 0.14)';
      ctx.beginPath();
      ctx.moveTo(palmTri[0].x, palmTri[0].y);
      ctx.lineTo(palmTri[1].x, palmTri[1].y);
      ctx.lineTo(palmTri[2].x, palmTri[2].y);
      ctx.closePath();
      ctx.fill();

      ctx.lineWidth = 2.2;
      ctx.strokeStyle = info.activePinch ? '#ffd95a' : '#ff3c38';
      ctx.shadowBlur = 8;
      ctx.shadowColor = '#ff3c38';
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = pt(lm[a]);
        const pb = pt(lm[b]);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      for (let i = 0; i < lm.length; i++) {
        const p = pt(lm[i]);
        ctx.fillStyle = i === 4 || i === 8 ? '#e6ff4b' : '#c8ff3d';
        ctx.beginPath();
        ctx.arc(p.x, p.y, i === 4 || i === 8 ? 4.4 : 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    ctx.lineWidth = 2;
    ctx.strokeStyle = info.activePinch ? pal.accent : pal.primary;
    ctx.shadowBlur = 10;
    ctx.shadowColor = info.activePinch ? pal.accent : pal.primary;

    for (const [a, b] of HAND_CONNECTIONS) {
      const pa = pt(lm[a]);
      const pb = pt(lm[b]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    const pinchTipMap = { index: 8, middle: 12, ring: 16, pinky: 20 };
    if (info.activePinch) {
      const thumb = pt(lm[4]);
      const target = pt(lm[pinchTipMap[info.activePinch]]);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(thumb.x, thumb.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc((thumb.x + target.x) * 0.5, (thumb.y + target.y) * 0.5, 14, 0, Math.PI * 2);
      ctx.stroke();
    }

    const tipToFingerIdx = { 4: 0, 8: 1, 12: 2, 16: 3, 20: 4 };
    for (let i = 0; i < lm.length; i++) {
      const p = pt(lm[i]);
      const fIdx = tipToFingerIdx[i];
      if (fIdx !== undefined) {
        const up = info.fingers[fIdx] === 1;
        ctx.fillStyle = up ? '#ffffff' : pal.accent;
        ctx.beginPath();
        ctx.arc(p.x, p.y, up ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = pal.primary;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.shadowBlur = 0;
  }
}
