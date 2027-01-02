import { HolodeskScene, HOLODESK_MODELS } from '/holodesk.js';
import { EarthCommandCenter } from '/earth.js';
import { HolodeskVision } from '/vision.js';
import { EMOTION_ATLAS, renderEyeAndMriHUD } from '/neuro_brain.js';
import { SpatialCardManager } from '/spatial_cards.js';
import { SIGIL_CATALOG, SIGIL_ORDER } from '/sigils.js';
import { createJarvisPet } from '/pet.js';

const MODELS_ORDER = HOLODESK_MODELS;
const THEMES_ORDER = ['cyan', 'cyber', 'aurora', 'crimson', 'northfall', 'phantom'];
const VOICE_ORDER = ['bm_george', 'bm_lewis', 'bf_emma', 'Daniel'];
const VOICE_SHORT_LABELS = {
  bm_george: 'GEORGE',
  bm_lewis: 'LEWIS',
  bf_emma: 'EMMA',
  Daniel: 'DANIEL',
};
let activeVoiceId = 'bm_george';
let proactiveAlertsEnabled = true;
let streamingBubble = null;
let deskPet = null;
const UI_THEMES = {
  cyan: {
    label: 'STARK CYAN',
    primary: '#24e6ff',
    primaryRgb: '36, 230, 255',
    secondary: '#1d7fff',
    secondaryRgb: '29, 127, 255',
    accent: '#ffae38',
    accentRgb: '255, 174, 56',
    scan: 'rgba(108, 249, 170, 0.8)',
    coreDot: '#dffbff',
    speakingRgb: '120, 248, 255',
  },
  cyber: {
    label: 'CYBER ROSE',
    primary: '#007ba7',
    primaryRgb: '0, 123, 167',
    secondary: '#1cb5ea',
    secondaryRgb: '28, 181, 234',
    accent: '#ff2d95',
    accentRgb: '255, 45, 149',
    scan: 'rgba(255, 45, 149, 0.88)',
    coreDot: '#ffffff',
    speakingRgb: '255, 45, 149',
  },
  aurora: {
    label: 'AURORA',
    primary: '#00e5a3',
    primaryRgb: '0, 229, 163',
    secondary: '#0c4a6e',
    secondaryRgb: '12, 74, 110',
    accent: '#38bdf8',
    accentRgb: '56, 189, 248',
    scan: 'rgba(56, 189, 248, 0.90)',
    coreDot: '#38bdf8',
    speakingRgb: '0, 229, 163',
  },
  crimson: {
    label: 'CRIMSON APEX',
    primary: '#f1f5f9',
    primaryRgb: '241, 245, 249',
    secondary: '#4c1d24',
    secondaryRgb: '76, 29, 36',
    accent: '#ff3b4e',
    accentRgb: '255, 59, 78',
    scan: 'rgba(255, 59, 78, 0.92)',
    coreDot: '#ff3b4e',
    speakingRgb: '255, 59, 78',
  },
  northfall: {
    label: 'NORTHFALL',
    primary: '#dce7f0',
    primaryRgb: '220, 231, 240',
    secondary: '#5b6d82',
    secondaryRgb: '91, 109, 130',
    accent: '#ffd21f',
    accentRgb: '255, 210, 31',
    scan: 'rgba(255, 210, 31, 0.92)',
    coreDot: '#ffd21f',
    speakingRgb: '255, 210, 31',
  },
  phantom: {
    label: 'PHANTOM VOLT',
    primary: '#dce3ee',
    primaryRgb: '220, 227, 238',
    secondary: '#313a4d',
    secondaryRgb: '49, 58, 77',
    accent: '#a3ff12',
    accentRgb: '163, 255, 18',
    scan: 'rgba(163, 255, 18, 0.90)',
    coreDot: '#a3ff12',
    speakingRgb: '163, 255, 18',
  },
};

let activeTheme = 'cyan';

const el = (id) => document.getElementById(id);

const IS_ISLAND_VIEW = new URLSearchParams(location.search).get('view') === 'island';
document.body.dataset.view = IS_ISLAND_VIEW ? 'island' : 'main';

const standbyView = el('standby-view');
const mainView = el('main-view');
const holodeskView = el('holodesk-view');
const earthView = el('earth-view');
const islandHud = el('island-hud');
const reactorWrap = el('reactor-wrap');
const reactorCanvas = el('reactor-canvas');
const rCtx = reactorCanvas ? reactorCanvas.getContext('2d') : null;

let ws = null;
let currentMode = 'main';
let audioLevel = 0;
let smoothLevel = 0;
let speaking = false;
let micEnabled = true;
let cameraEnabled = true;
let languageMode = 'auto';
let macGesturesEnabled = true;
let isFullscreen = false;
let toastTimer = null;
let sigilTargetIdx = 0;
let palmShieldsEnabled = false;
let sigilDrawEnabled = false;
let webcamBgEnabled = true;
let docksHidden = false;
let activeNeuroEmotion = 'disgust';
let neuroAutoFace = true;
let lastNeuroTelemetry = {
  eyeMetrics: { pupilL: 5.41, pupilR: 5.44, delta: -0.04, blinks: 1790, fixationMs: 352, saccadesPerMin: 25, gazeX: 0.56, gazeY: 0.58, state: 'fixation' },
  emotionPred: null,
  faceResult: null,
  videoEl: null,
  nowMs: 0,
};
let hudFpsFrames = [];

function applyInterfaceTheme(themeId, syncBackend = false) {
  const th = UI_THEMES[themeId] ? themeId : 'cyan';
  activeTheme = th;
  document.body.dataset.theme = th;

  document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themePick === th);
  });
  const tb = el('btn-theme');
  if (tb) tb.textContent = `THEME: ${th.toUpperCase()}`;

  if (holoScene) holoScene.setTheme(th);
  if (vision) vision.setHoloTheme(th);

  if (syncBackend) {
    fetch('/api/hud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: th }),
    }).catch(() => {});
  }
}

function showHoloToast(text) {
  const t = el('holo-toast');
  if (!t) return;
  t.textContent = text;
  t.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 1800);
}

function updateFingerBar(fingers0, fingers1 = null) {
  document.querySelectorAll('#finger-bar .f-pill, #overlay-fingers .f-pill').forEach((pill) => {
    const idx = Number(pill.dataset.f);
    pill.classList.toggle('up', Boolean(fingers0 && fingers0[idx]));
  });
  document.querySelectorAll('#finger-bar-2 .f-pill').forEach((pill) => {
    const idx = Number(pill.dataset.f);
    pill.classList.toggle('up', Boolean(fingers1 && fingers1[idx]));
  });
}

function updatePartInspector(info) {
  const nameEl = el('holo-part-name');
  const specEl = el('holo-part-spec');
  const metEl = el('holo-part-metrics');
  if (!nameEl || !specEl) return;
  if (info) {
    nameEl.textContent = info.name;
    specEl.textContent = info.spec;
    if (metEl) {
      metEl.textContent = info.dims ? `DIM: ${info.dims} • ${info.coords || ''}` : '3D RAYCAST LOCKED';
    }
  } else {
    nameEl.textContent = 'POINT OR HOVER ANY PART';
    specEl.textContent = '3D RAYCAST TELEMETRY READY';
    if (metEl) metEl.textContent = 'DIM: -- • POS: --';
  }
}

function syncExplodeUI() {
  if (!holoScene) return;
  const pct = Math.round((holoScene.explodeAmount || 0) * 100);
  const slider = el('slider-explode');
  if (slider) slider.value = String(pct);
  const valEl = el('explode-val');
  if (valEl) valEl.textContent = `${pct}%`;
  const btn = el('btn-explode');
  if (btn) btn.classList.toggle('active', holoScene.explode);
}

// Three.js + MediaPipe Holodesk (disabled inside lightweight Notch window)
const holoScene = IS_ISLAND_VIEW ? null : new HolodeskScene(el('holo-canvas'));
if (holoScene) holoScene.tick();

const spatialCards = IS_ISLAND_VIEW ? null : new SpatialCardManager(el('spatial-layer'));

const earthCenter = IS_ISLAND_VIEW
  ? null
  : new EarthCommandCenter({
      glHost: el('earth-gl-host'),
      canvas: el('earth-canvas'),
      onWeather: (w) => {
        if (!w) return;
        const rn = el('earth-region-name');
        if (rn) rn.textContent = w.country && w.region && w.region !== w.country ? `${w.region}, ${w.country}` : w.region || w.country || 'Earth Sector';
        const sub = el('earth-weather-sub');
        if (sub) sub.textContent = `${w.tz_label || 'UTC'} • ${w.desc || 'Active'}`;
        const st = el('earth-weather-stats');
        if (st) st.textContent = `${w.temp_c ?? '--'}°C (${w.temp_min_c ?? '--'}~${w.temp_max_c ?? '--'}°) • Hum ${w.humidity ?? '--'}% • Wind ${w.wind_kmh ?? '--'} km/h`;
        const sun = el('earth-weather-sun');
        if (sun) sun.textContent = `Sunrise ${w.sunrise || '--:--'} • Sunset ${w.sunset || '--:--'}`;
        const tz = el('earth-clock-tz');
        if (tz) tz.textContent = w.tz_label || 'UTC';
      },
      onTelemetry: (t) => {
        const now = new Date();
        const ck = el('earth-clock-time');
        if (ck) ck.textContent = now.toTimeString().slice(0, 8);
        const dt = el('earth-date-line');
        if (dt) dt.textContent = now.toISOString().slice(0, 10);
        const cr = el('earth-coords-line');
        if (cr) cr.textContent = `${t.lat >= 0 ? '+' : ''}${t.lat.toFixed(4)}, ${t.lon >= 0 ? '+' : ''}${t.lon.toFixed(4)}`;
        const al = el('earth-alt-line');
        if (al) al.textContent = `ALT ${t.altitudeKm >= 100 ? Math.round(t.altitudeKm).toLocaleString() : t.altitudeKm.toFixed(2)} km • ${String(t.layerMode).toUpperCase()}`;
        const sq = el('earth-stat-quakes');
        if (sq) sq.textContent = `QUAKES: ${t.quakesCount}`;
        const sf = el('earth-stat-flights');
        if (sf) sf.textContent = `FLIGHTS: ${t.flightsCount}`;
        const ss = el('earth-stat-sats');
        if (ss) ss.textContent = `ORBITERS: ${t.satsCount}`;
        el('btn-earth-blueprint')?.classList.toggle('active', t.layerMode === 'blueprint');
        el('btn-earth-satellite')?.classList.toggle('active', t.layerMode === 'satellite');
      },
      onHoverInfo: (h) => {
        const hr = el('earth-hover-readout');
        if (hr) {
          hr.textContent = h ? `${h.title} — ${h.detail}` : 'Drag to spin/pan • Scroll to zoom • Say "change to satellite view" or "show earthquakes here"';
        }
      },
    });

function handleSigilRecognition(res) {
  const out = el('sigil-result');
  if (!res || !res.ok || !res.label) {
    if (out) {
      const guess = res?.bestGuess ? ` (closest: ${res.bestGuess} ${Math.round((res.confidence || 0) * 100)}%)` : '';
      out.textContent = `Unclear stroke${guess} — try again`;
    }
    return;
  }
  const pct = Math.round(res.confidence * 100);
  const name = res.meta?.name || res.label;
  const fx = res.meta?.fx || 'TRIGGERED';
  if (out) out.textContent = `Matched: ${name} (${pct}%) • ${fx}`;
  showHoloToast(`SIGIL: ${name.toUpperCase()} (${pct}%)`);

  if (res.label === 'hourglass') el('btn-spin')?.click();
  else if (res.label === 'bowtie') el('btn-scan')?.click();
  else if (res.label === 'triangle') selectModel('transformer');
  else if (res.label === 'square') el('btn-spatial')?.click();
  else if (res.label === 'star') el('btn-theme')?.click();
  else if (res.label === 'lightning') sendTextCommand('Inspect my active Mac screen and solve or answer what is shown concisely.');
  else if (res.label === 'spiral') el('btn-reset-holo')?.click();
}

const vision = IS_ISLAND_VIEW
  ? null
  : new HolodeskVision({
      videoEl: el('holodesk-video'),
      overlayCanvas: el('hand-overlay'),
      cursorEl: el('air-cursor'),
      onRotate: (dx, dy) => holoScene.applyGestureDelta(dx, dy),
      onRoll: (dAng) => holoScene.applyRollDelta(dAng),
      onPan: (dx, dy) => holoScene.applyPanDelta(dx, dy),
      onZoom: (factor) => holoScene.applyScaleFactor(factor),
      onExplodeAnalog: (val) => {
        holoScene.setExplodeAmount(val);
        syncExplodeUI();
      },
      onSwipe: (dir) => {
        const idx = MODELS_ORDER.indexOf(holoScene.modelId);
        const next = MODELS_ORDER[(idx + dir + MODELS_ORDER.length) % MODELS_ORDER.length];
        selectModel(next);
        showHoloToast(`MODEL: ${next.toUpperCase()}`);
      },
      onAirTap: (btn) => btn.click(),
      onHover: (sx, sy) => updatePartInspector(holoScene.inspectAt(sx, sy)),
      onParticleHand: (mode, nx, ny) => holoScene.setParticleHand(mode, nx, ny),
      onReset: () => {
        holoScene.resetTransform();
        syncExplodeUI();
        showHoloToast('HOLOGRAM RESET');
      },
      onDiscreteGesture: async (id, label) => {
        showHoloToast(label);
        if (id === 'toggle_wireframe') {
          el('btn-wireframe')?.click();
          return;
        }
        if (id === 'toggle_explode') {
          el('btn-explode')?.click();
          return;
        }
        if (id === 'toggle_scan') {
          el('btn-scan')?.click();
          return;
        }
        if (id === 'toggle_theme') {
          el('btn-theme')?.click();
          return;
        }
        if (id === 'exit_overlay') {
          fetch('/api/hud', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'main' }),
          });
          return;
        }
        if (id === 'exit_holodesk') {
          el('btn-exit-holodesk')?.click();
          return;
        }
        if (id === 'mission_control') {
          await fetch('/api/gesture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gesture: 'mission_control' }),
          });
          return;
        }
        if (id === 'start_job') {
          await fetch('/api/gesture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gesture: 'start_job' }),
          });
          return;
        }
        if (macGesturesEnabled && ['volume_up', 'volume_down', 'play_pause', 'next_track', 'screenshot'].includes(id)) {
          await fetch('/api/gesture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ gesture: id }),
          });
        }
      },
      onOsInput: (payload) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'os_input', ...payload }));
        }
      },
      onSigilResult: handleSigilRecognition,
      onShieldAction: (ev) => {
        if (!holoScene) return;
        if (ev.kind === 'rotate_cw') {
          if (holoScene.modelId === 'armor' && holoScene.armorSystem) {
            holoScene.armorSystem.triggerBlast();
            showHoloToast('PALM SHIELD CW // ARMOR PARTICLE BLAST!');
          } else {
            const nextExp = (holoScene.explodeAmount || 0) >= 1.1 ? 0.0 : (holoScene.explodeAmount || 0) + 0.55;
            holoScene.setExplodeAmount(nextExp);
            holoScene.applyScaleFactor(nextExp > 0.1 ? 1.07 : 0.94);
            syncExplodeUI();
            showHoloToast(nextExp > 0.1 ? `PALM SHIELD CW // SURGE ${Math.round(nextExp * 100)}%` : 'PALM SHIELD CW // ASSEMBLED');
          }
          if (el('holo-transcript')) el('holo-transcript').textContent = 'Palm Shield clockwise rotation -> energy surge!';
        } else if (ev.kind === 'rotate_ccw') {
          if (holoScene.modelId === 'armor' && holoScene.armorSystem) {
            holoScene.armorSystem.resetSuit();
            showHoloToast('PALM SHIELD CCW // SUIT REASSEMBLED');
          } else {
            el('btn-scan')?.click();
            holoScene.applyScaleFactor(0.95);
            showHoloToast('PALM SHIELD CCW // X-RAY SCAN TOGGLED');
          }
          if (el('holo-transcript')) el('holo-transcript').textContent = 'Palm Shield counter-clockwise rotation -> scan/retract!';
        }
      },
      onHarpUpdate: (st) => {
        const meta = el('harp-live-meta');
        if (meta) {
          meta.textContent = `hands ${st.handsCount} | points ${st.pointsCount} | strings ${st.stringsCount} | ${st.latencyMs || 0}ms`;
        }
        const logEl = el('harp-live-log');
        if (logEl && Array.isArray(st.logs)) {
          logEl.textContent = st.logs.join('\n');
          logEl.scrollTop = logEl.scrollHeight;
        }
        const stats = el('harp-hud-stats');
        if (stats) {
          stats.textContent = `STRINGS: ${st.stringsCount} • NOTE: ${st.lastNote || '--'} • 2H PINCH SYNTH`;
        }
      },
      onNeuroUpdate: (payload) => {
        lastNeuroTelemetry = payload;
        if (neuroAutoFace && payload.emotionPred?.emotion) {
          activeNeuroEmotion = payload.emotionPred.emotion;
        }
        renderNeuroPanelState(payload);
      },
      onNeuroCallouts: () => {
        if (!holoScene?.neuroSystem || holoScene.modelId !== 'neuro') return [];
        const ov = el('hand-overlay');
        return holoScene.neuroSystem.getProjectedCallouts(
          holoScene.camera,
          holoScene.rootGroup,
          ov?.clientWidth || window.innerWidth,
          ov?.clientHeight || window.innerHeight
        );
      },
      onArmorEvent: (ev) => {
        if (!holoScene?.armorSystem) return;
        const armor = holoScene.armorSystem;
        if (ev.kind === 'grab') {
          armor.grabAt(ev.hand, ev.nx, ev.ny, holoScene.camera, holoScene.rootGroup);
        } else if (ev.kind === 'move') {
          armor.moveGrab(ev.hand, ev.nx, ev.ny, holoScene.camera, holoScene.rootGroup);
        } else if (ev.kind === 'release') {
          armor.releaseGrab(ev.hand);
        } else if (ev.kind === 'charge') {
          armor.setCharge(ev.level);
        } else if (ev.kind === 'blast') {
          armor.triggerBlast();
          showHoloToast('REPULSOR PARTICLE BLAST!!');
        }
        const st = armor.getStats();
        const badgeTxt = el('armor-hud-stats');
        if (badgeTxt) {
          const stateStr = st.charging > 0.05 ? `CHARGING ${Math.round(st.charging * 100)}%` : st.grabbedNames.length ? st.grabbedNames.join(' + ') : 'READY';
          badgeTxt.textContent = `PARTS: ${st.totalParts} • DETACHED: ${st.detachedParts} • ${stateStr}`;
        }
      },
      onStatus: (handState, gestureState, fingers, neuralPred, fingers1, perf) => {
        el('hand-state').textContent = handState;
        el('gesture-state').textContent = gestureState;
        const ns = el('neural-state');
        if (ns) {
          ns.textContent = neuralPred ? `${neuralPred.label.toUpperCase()} (${Math.round(neuralPred.confidence * 100)}%)` : '--';
        }
        const vp = el('vision-perf');
        if (vp && perf) {
          vp.textContent = perf.fps ? `${perf.fps} FPS • ${perf.latencyMs}ms` : 'STANDBY';
        }
        const og = el('overlay-gesture');
        if (og) og.textContent = gestureState;
        updateFingerBar(fingers, fingers1);
      },
    });

if (vision && spatialCards) vision.setSpatialCards(spatialCards);
if (holoScene) window.addEventListener('resize', () => holoScene.resize());

// Clock ticker (HH:MM:SS in futuristic HUD, skipped in Notch window)
function updateClock() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  el('clock-time').textContent = `${hh}:${mm}:${ss}`;
  el('clock-date').textContent = now
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    .toUpperCase();
}
if (!IS_ISLAND_VIEW) {
  updateClock();
  setInterval(updateClock, 1000);
}

// Build 28-bar Stark equalizer spectrum
const eqContainer = el('eq-bars');
const eqBars = [];
if (!IS_ISLAND_VIEW && eqContainer) {
  for (let i = 0; i < 28; i++) {
    const bar = document.createElement('div');
    bar.className = 'eq-bar';
    eqContainer.appendChild(bar);
    eqBars.push(bar);
  }
}

const miniCoreCtx = el('mini-core-canvas')?.getContext('2d');
const miniVesselCtx = el('mini-vessel-canvas')?.getContext('2d');
const miniGlobeCtx = el('mini-globe-canvas')?.getContext('2d');

function drawMiniWidgets(now) {
  const th = UI_THEMES[activeTheme] || UI_THEMES.cyan;
  const t = now * 0.0014;
  if (miniCoreCtx) {
    const w = 130;
    const h = 72;
    miniCoreCtx.clearRect(0, 0, w, h);
    miniCoreCtx.save();
    miniCoreCtx.translate(w / 2, h / 2);
    for (let r = 0; r < 3; r++) {
      miniCoreCtx.rotate(t * (r % 2 === 0 ? 1 : -1.2));
      miniCoreCtx.strokeStyle = r === 1 ? th.accent : th.primary;
      miniCoreCtx.lineWidth = 1.6;
      miniCoreCtx.beginPath();
      miniCoreCtx.ellipse(0, 0, 26 - r * 6, 12 + r * 3, r * 0.6, 0, Math.PI * 2);
      miniCoreCtx.stroke();
    }
    miniCoreCtx.fillStyle = th.coreDot;
    miniCoreCtx.beginPath();
    miniCoreCtx.arc(0, 0, 4, 0, Math.PI * 2);
    miniCoreCtx.fill();
    miniCoreCtx.restore();
  }
  if (miniVesselCtx) {
    const w = 130;
    const h = 72;
    miniVesselCtx.clearRect(0, 0, w, h);
    miniVesselCtx.save();
    miniVesselCtx.translate(w / 2, h / 2);
    miniVesselCtx.strokeStyle = th.primary;
    miniVesselCtx.lineWidth = 1.5;
    miniVesselCtx.beginPath();
    miniVesselCtx.moveTo(-42, 0);
    miniVesselCtx.lineTo(-10, -14);
    miniVesselCtx.lineTo(36, 0);
    miniVesselCtx.lineTo(-10, 14);
    miniVesselCtx.closePath();
    miniVesselCtx.stroke();
    miniVesselCtx.strokeStyle = `rgba(${th.accentRgb}, 0.85)`;
    miniVesselCtx.beginPath();
    miniVesselCtx.moveTo(-18, -22);
    miniVesselCtx.lineTo(6, -6);
    miniVesselCtx.moveTo(-18, 22);
    miniVesselCtx.lineTo(6, 6);
    miniVesselCtx.stroke();
    const scanX = Math.sin(t * 1.8) * 42;
    miniVesselCtx.strokeStyle = th.scan;
    miniVesselCtx.beginPath();
    miniVesselCtx.moveTo(scanX, -26);
    miniVesselCtx.lineTo(scanX, 26);
    miniVesselCtx.stroke();
    miniVesselCtx.restore();
  }
  if (miniGlobeCtx) {
    const w = 104;
    const h = 68;
    miniGlobeCtx.clearRect(0, 0, w, h);
    miniGlobeCtx.save();
    miniGlobeCtx.translate(w / 2, h / 2);
    miniGlobeCtx.strokeStyle = `rgba(${th.primaryRgb}, 0.78)`;
    miniGlobeCtx.lineWidth = 1.2;
    miniGlobeCtx.beginPath();
    miniGlobeCtx.arc(0, 0, 27, 0, Math.PI * 2);
    miniGlobeCtx.stroke();
    miniGlobeCtx.strokeStyle = `rgba(${th.primaryRgb}, 0.28)`;
    miniGlobeCtx.beginPath();
    miniGlobeCtx.arc(0, 0, 17, 0, Math.PI * 2);
    miniGlobeCtx.stroke();
    miniGlobeCtx.strokeStyle = `rgba(${th.primaryRgb}, 0.78)`;
    for (let i = 0; i < 3; i++) {
      const rx = Math.abs(Math.cos(t + i * 1.05)) * 27;
      miniGlobeCtx.beginPath();
      miniGlobeCtx.ellipse(0, 0, Math.max(2, rx), 27, 0, 0, Math.PI * 2);
      miniGlobeCtx.stroke();
    }
    miniGlobeCtx.beginPath();
    miniGlobeCtx.moveTo(-27, 0);
    miniGlobeCtx.lineTo(27, 0);
    miniGlobeCtx.stroke();
    // Radar sweep hand
    const sw = t * 1.6;
    miniGlobeCtx.strokeStyle = th.scan;
    miniGlobeCtx.beginPath();
    miniGlobeCtx.moveTo(0, 0);
    miniGlobeCtx.lineTo(Math.cos(sw) * 26, Math.sin(sw) * 26);
    miniGlobeCtx.stroke();
    const px = Math.cos(t * 1.3) * 14;
    const py = Math.sin(t * 0.9) * 10;
    miniGlobeCtx.fillStyle = th.accent;
    miniGlobeCtx.beginPath();
    miniGlobeCtx.arc(px, py, 2.5, 0, Math.PI * 2);
    miniGlobeCtx.fill();
    miniGlobeCtx.restore();
  }
}

// Arc Reactor plasma vortex & equalizer visualizer (capped to ~24 FPS to keep GPU/CPU low)
let lastReactorFrameMs = 0;
function drawReactor() {
  requestAnimationFrame(drawReactor);
  if (!rCtx || currentMode !== 'main' || document.hidden) return;
  const now = performance.now();
  if (now - lastReactorFrameMs < 42) return;
  lastReactorFrameMs = now;
  const th = UI_THEMES[activeTheme] || UI_THEMES.cyan;
  hudFpsFrames.push(now);
  while (hudFpsFrames.length > 24) hudFpsFrames.shift();
  if (hudFpsFrames.length > 2) {
    const fpsEl = el('hud-fps');
    if (fpsEl) {
      const fps = Math.round((1000 * (hudFpsFrames.length - 1)) / Math.max(1, hudFpsFrames[hudFpsFrames.length - 1] - hudFpsFrames[0]));
      fpsEl.textContent = `${fps} FPS`;
    }
  }

  smoothLevel += (audioLevel - smoothLevel) * 0.25;
  audioLevel *= 0.92;

  const w = reactorCanvas.width;
  const h = reactorCanvas.height;
  const cx = w / 2;
  const cy = h / 2;
  rCtx.clearRect(0, 0, w, h);

  // Dual-tone Stark radial plasma aura + rotating sweep sector
  const listeningMode = reactorWrap?.classList.contains('listening');
  const plasmaGrad = rCtx.createRadialGradient(cx, cy, 42, cx, cy, 196 + smoothLevel * 44);
  plasmaGrad.addColorStop(0, listeningMode ? `rgba(${th.accentRgb}, 0.28)` : `rgba(${th.primaryRgb}, 0.28)`);
  plasmaGrad.addColorStop(0.55, `rgba(${th.secondaryRgb}, 0.16)`);
  plasmaGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  rCtx.fillStyle = plasmaGrad;
  rCtx.beginPath();
  rCtx.arc(cx, cy, 232, 0, Math.PI * 2);
  rCtx.fill();

  const sweepAngle = now * 0.0011;
  rCtx.save();
  rCtx.fillStyle = listeningMode ? `rgba(${th.accentRgb}, 0.10)` : `rgba(${th.primaryRgb}, 0.09)`;
  rCtx.beginPath();
  rCtx.moveTo(cx, cy);
  rCtx.arc(cx, cy, 154, sweepAngle, sweepAngle + 0.55);
  rCtx.closePath();
  rCtx.fill();
  rCtx.restore();

  // Outer dual-chromatic orbital rim highlight
  rCtx.save();
  rCtx.strokeStyle = `rgba(${th.accentRgb}, 0.38)`;
  rCtx.lineWidth = 1.6;
  rCtx.beginPath();
  rCtx.arc(cx, cy, 212, -sweepAngle * 0.7, -sweepAngle * 0.7 + Math.PI * 0.65);
  rCtx.stroke();
  rCtx.restore();

  // Orbital satellite tracking pips
  for (let s = 0; s < 3; s++) {
    const sa = sweepAngle * (s % 2 === 0 ? 1.3 : -0.9) + s * 2.09;
    const sr = 204;
    const sx = cx + Math.cos(sa) * sr;
    const sy = cy + Math.sin(sa) * sr;
    rCtx.fillStyle = s === 0 ? th.accent : th.primary;
    rCtx.beginPath();
    rCtx.arc(sx, sy, s === 0 ? 3.4 : 2.4, 0, Math.PI * 2);
    rCtx.fill();
  }

  const bars = 96;
  const baseR = 160;
  for (let i = 0; i < bars; i++) {
    const a = (i / bars) * Math.PI * 2 + now * 0.00045;
    const wave = Math.sin(i * 0.65 + now * 0.008) * 0.5 + 0.5;
    const amp = 7 + smoothLevel * (speaking ? 56 : listeningMode ? 42 : 30) * (0.4 + 0.6 * wave);
    const x1 = cx + Math.cos(a) * baseR;
    const y1 = cy + Math.sin(a) * baseR;
    const x2 = cx + Math.cos(a) * (baseR + amp);
    const y2 = cy + Math.sin(a) * (baseR + amp);

    rCtx.strokeStyle = listeningMode
      ? `rgba(${th.accentRgb}, ${0.55 + smoothLevel * 0.45})`
      : speaking
      ? `rgba(${th.speakingRgb}, ${0.62 + smoothLevel * 0.38})`
      : i % 4 === 0
      ? `rgba(${th.accentRgb}, ${0.42 + smoothLevel * 0.5})`
      : `rgba(${th.primaryRgb}, ${0.42 + smoothLevel * 0.5})`;
    rCtx.lineWidth = i % 3 === 0 ? 2.8 : 1.7;
    rCtx.beginPath();
    rCtx.moveTo(x1, y1);
    rCtx.lineTo(x2, y2);
    rCtx.stroke();

    if (i % 6 === 0) {
      rCtx.fillStyle = th.accent;
      rCtx.beginPath();
      rCtx.arc(cx + Math.cos(a) * (baseR + amp + 5), cy + Math.sin(a) * (baseR + amp + 5), 1.6, 0, Math.PI * 2);
      rCtx.fill();
    }
  }

  for (let i = 0; i < eqBars.length; i++) {
    const centerBias = 1 - Math.abs(i - 13.5) / 14;
    const waveA = Math.abs(Math.sin(now * 0.0065 + i * 0.45));
    const waveB = Math.abs(Math.cos(now * 0.012 + i * 0.85));
    const baseAmp = 6 + 9 * centerBias * waveA;
    const liveAmp = (smoothLevel * 22 + (speaking ? 10 : 0)) * (0.35 + 0.65 * waveB);
    eqBars[i].style.height = `${Math.max(4, Math.min(28, Math.round(baseAmp + liveAmp)))}px`;
  }

  drawMiniWidgets(now);
}
if (!IS_ISLAND_VIEW && rCtx) drawReactor();

function setCameraState(enabled) {
  cameraEnabled = Boolean(enabled);
  const btnTop = el('btn-camera');
  if (btnTop) {
    btnTop.textContent = cameraEnabled ? 'CAM: ON' : 'CAM: OFF';
    btnTop.classList.toggle('warn', !cameraEnabled);
  }
  const pillCam = el('pill-cam');
  if (pillCam) pillCam.textContent = cameraEnabled ? 'CAM: ON' : 'CAM: OFF';
  const btnHolo = el('btn-holo-cam');
  if (btnHolo) {
    btnHolo.textContent = cameraEnabled ? 'CAM: ON' : 'CAM: OFF';
    btnHolo.classList.toggle('active', cameraEnabled);
  }
  if (vision) {
    if (currentMode === 'holodesk' || currentMode === 'overlay') {
      if (cameraEnabled) {
        vision.start();
      } else {
        vision.stop('CAMERA OFF');
      }
    } else if (!cameraEnabled) {
      vision.stop('CAMERA OFF');
    }
  }
}

function setAccessibilityBanner(trusted) {
  const banner = el('ax-banner');
  if (banner) banner.classList.toggle('hidden', Boolean(trusted));
  const holoBanner = el('ax-holo-banner');
  if (holoBanner) holoBanner.classList.toggle('hidden', Boolean(trusted));
  const pillAx = el('pill-ax');
  if (pillAx) pillAx.textContent = trusted ? 'AX: TRUSTED' : 'AX: OFF';
  const subAxDot = el('sub-ax-dot');
  if (subAxDot) subAxDot.classList.toggle('on', Boolean(trusted));
}

function syncMicButtons(enabled) {
  micEnabled = Boolean(enabled);
  const topMic = el('btn-mic');
  if (topMic) {
    topMic.textContent = micEnabled ? 'MIC: ON' : 'MIC: OFF';
    topMic.classList.toggle('warn', !micEnabled);
  }
  const islMic = el('btn-island-mic');
  if (islMic) {
    islMic.textContent = micEnabled ? 'MIC' : 'MUTE';
    islMic.classList.toggle('warn', !micEnabled);
  }
}

function expandIsland(flag) {
  const drawer = el('island-drawer');
  if (drawer) drawer.classList.toggle('hidden', !flag);
  if (IS_ISLAND_VIEW && window.jarvisDesktop && window.jarvisDesktop.setIslandExpanded) {
    window.jarvisDesktop.setIslandExpanded(Boolean(flag));
  }
}

function setMode(mode) {
  currentMode = mode;
  document.body.dataset.mode = mode;

  if (IS_ISLAND_VIEW) {
    if (islandHud) islandHud.classList.remove('hidden');
    if (mode !== 'island') {
      islandHud?.classList.remove('thinking');
      expandIsland(false);
    }
    return;
  }

  const visionActive = mode === 'holodesk' || mode === 'overlay';
  const overlayHud = el('overlay-hud');
  if (overlayHud) overlayHud.classList.toggle('hidden', mode !== 'overlay');

  standbyView.classList.toggle('hidden', mode !== 'standby');
  mainView.classList.toggle('hidden', mode !== 'main');
  holodeskView.classList.toggle('hidden', !visionActive);
  earthView?.classList.toggle('hidden', mode !== 'earth');
  const mlModal = el('ml-lab-modal');
  if (mlModal && mode === 'island') mlModal.classList.add('hidden');
  const lifeModal = el('life-hub-modal');
  if (lifeModal && mode === 'island') lifeModal.classList.add('hidden');

  el('btn-holodesk').textContent = mode === 'holodesk' ? 'MAIN HUD' : 'HOLODESK';
  if (el('btn-earth')) el('btn-earth').textContent = mode === 'earth' ? 'MAIN HUD' : 'EARTH';
  el('btn-all-apps').textContent = mode === 'overlay' ? 'FULL HUD' : 'ALL APPS';

  if (window.jarvisDesktop) {
    window.jarvisDesktop.setOverlayMode(mode === 'overlay');
    if (window.jarvisDesktop.setIslandMode) {
      window.jarvisDesktop.setIslandMode(mode === 'island');
    }
  }

  if (vision) vision.setOsControl(mode === 'overlay');

  if (holoScene) {
    holoScene.setActive(mode === 'holodesk');
  }
  if (earthCenter) {
    earthCenter.setActive(mode === 'earth');
  }

  if (vision) {
    if (visionActive) {
      if (cameraEnabled) {
        vision.start();
      } else {
        vision.stop('CAMERA OFF');
      }
    } else {
      vision.stop('CAMERA STANDBY');
    }
  }
}

function renderNeuroPanelState(payload = lastNeuroTelemetry) {
  if (!holoScene?.neuroSystem || holoScene.modelId !== 'neuro') return;
  holoScene.neuroSystem.setEmotion(activeNeuroEmotion);
  const spec = EMOTION_ATLAS[activeNeuroEmotion] || EMOTION_ATLAS.neutral;

  const ename = el('neuro-emotion-name');
  if (ename) {
    ename.textContent = spec.label;
    ename.style.color = spec.color;
  }
  const ereg = el('neuro-emotion-region');
  if (ereg) ereg.textContent = spec.region;
  const econf = el('neuro-emotion-conf');
  if (econf) {
    const pct = payload?.emotionPred?.scores?.[activeNeuroEmotion]
      ? Math.round(payload.emotionPred.scores[activeNeuroEmotion] * 100)
      : 94;
    econf.textContent = neuroAutoFace && payload?.emotionPred ? `AUTO ${pct}%` : 'MANUAL';
  }
  const mcap = el('neuro-mri-caption');
  if (mcap) mcap.textContent = `Z81 AXIAL 117 • ${spec.label.toUpperCase()}`;

  document.querySelectorAll('[data-neuro-emotion]').forEach((b) => {
    b.classList.toggle('active', b.dataset.neuroEmotion === activeNeuroEmotion);
  });

  const em = payload?.eyeMetrics || lastNeuroTelemetry.eyeMetrics;
  if (em) {
    if (el('nm-pupil')) el('nm-pupil').textContent = `${em.pupilL} / ${em.pupilR}`;
    if (el('nm-blinks')) el('nm-blinks').textContent = String(em.blinks);
    if (el('nm-gaze')) el('nm-gaze').textContent = `${em.gazeX} / ${em.gazeY}`;
    if (el('nm-fix')) el('nm-fix').textContent = `${em.fixationMs}ms`;
    if (el('nm-sacc')) el('nm-sacc').textContent = `${em.saccadesPerMin}/m`;
    if (el('nm-state')) el('nm-state').textContent = em.state;
  }

  const barsEl = el('neuro-cortex-bars');
  if (barsEl) {
    const entries = [
      ['FEF_L/R', spec.weights.fef],
      ['IPS_L/R', spec.weights.ips],
      ['LGN_L/R', spec.weights.lgn],
      ['SC_L/R', spec.weights.sc],
      ['V1_L/R', spec.weights.v1],
      ['BRAINSTEM', spec.weights.brainstem],
      ['CEREBELLUM', spec.weights.cerebellum],
    ];
    barsEl.textContent = '';
    for (const [k, v] of entries) {
      const pct = Math.max(0, Math.min(100, Math.round(Number(v) * 100)));
      const row = document.createElement('div');
      row.className = 'nc-row';
      const lbl = document.createElement('span');
      lbl.textContent = String(k);
      const track = document.createElement('div');
      track.className = 'nc-track';
      const fill = document.createElement('div');
      fill.className = 'nc-fill';
      fill.style.width = `${pct}%`;
      fill.style.background = spec.color;
      track.appendChild(fill);
      const val = document.createElement('span');
      val.textContent = Number(v).toFixed(2);
      row.appendChild(lbl);
      row.appendChild(track);
      row.appendChild(val);
      barsEl.appendChild(row);
    }
  }

  renderEyeAndMriHUD(el('neuro-eye-canvas'), el('neuro-mri-canvas'), {
    videoEl: payload?.videoEl || null,
    faceResult: payload?.faceResult || null,
    emotionKey: activeNeuroEmotion,
    eyeState: em,
    nowMs: payload?.nowMs || performance.now(),
  });
}

function selectModel(modelId) {
  if (!holoScene) return;
  const prevModel = holoScene.modelId;
  holoScene.setModel(modelId);
  if (vision) {
    vision.setParticleMode(modelId === 'particles');
    vision.setArcaneMode(modelId === 'arcane');
    vision.setArmorMode(modelId === 'armor');
    vision.setHarpMode(modelId === 'harp');
    vision.setNeuroMode(modelId === 'neuro');
  }
  if (modelId === 'armor') {
    setWebcamBgMode(false);
    if (holoScene.armorSystem) {
      const st = holoScene.armorSystem.getStats();
      const badgeTxt = el('armor-hud-stats');
      if (badgeTxt) {
        badgeTxt.textContent = `PARTS: ${st.totalParts} • DETACHED: ${st.detachedParts} • STATE: READY`;
      }
    }
  } else if (prevModel === 'armor') {
    setWebcamBgMode(true);
  }
  if (modelId === 'harp' && vision?.laserHarp) {
    if (vision.laserHarp.strings.length === 0) {
      const ov = el('hand-overlay');
      vision.laserHarp.spawnPresetChord(ov?.clientWidth || window.innerWidth || 1280, ov?.clientHeight || window.innerHeight || 720);
    }
    const stats = el('harp-hud-stats');
    if (stats) stats.textContent = `STRINGS: ${vision.laserHarp.strings.length} • NOTE: C4 • 2H PINCH SYNTH`;
    const meta = el('harp-live-meta');
    if (meta) meta.textContent = `hands 0 | points 0 | strings ${vision.laserHarp.strings.length}`;
    const logEl = el('harp-live-log');
    if (logEl) logEl.textContent = vision.laserHarp.logs.join('\n');
    if (!vision.running && el('hand-overlay')) {
      const ov = el('hand-overlay');
      ov.width = ov.clientWidth || window.innerWidth;
      ov.height = ov.clientHeight || window.innerHeight;
      vision.laserHarp.render(ov.getContext('2d'), performance.now());
    }
  }
  if (modelId === 'neuro') {
    renderNeuroPanelState(lastNeuroTelemetry);
  }
  const sb = el('btn-spin');
  if (sb) {
    sb.textContent = holoScene.autoRotate ? 'SPIN: ON' : 'SPIN: OFF';
    sb.classList.toggle('active', holoScene.autoRotate);
  }
  el('armor-hud-badge')?.classList.toggle('hidden', modelId !== 'armor');
  el('harp-hud-badge')?.classList.toggle('hidden', modelId !== 'harp');
  el('harp-live-card')?.classList.toggle('hidden', modelId !== 'harp');
  el('neuro-top-strip')?.classList.toggle('hidden', modelId !== 'neuro');
  el('neuro-right-cards')?.classList.toggle('hidden', modelId !== 'neuro');
  el('cad-inspector-wrap')?.classList.toggle('hidden', modelId === 'harp' || modelId === 'neuro');
  const retMode = el('holo-reticle-mode');
  if (retMode) retMode.textContent = `SECTOR 07 // ${modelId.toUpperCase()}`;
  document.querySelectorAll('[data-model]').forEach((b) => {
    b.classList.toggle('active', b.dataset.model === modelId);
  });
}

function setWebcamBgMode(flag) {
  webcamBgEnabled = Boolean(flag);
  const vid = el('holodesk-video');
  if (vid) vid.classList.toggle('no-webcam', !webcamBgEnabled);
  const btn = el('btn-webcam-bg');
  if (btn) {
    btn.textContent = webcamBgEnabled ? 'WEBCAM BG: ON' : 'WEBCAM BG: OFF';
    btn.classList.toggle('active', webcamBgEnabled);
  }
}

function setSpatialMode(flag) {
  if (!spatialCards) return;
  spatialCards.setActive(flag);
  el('btn-spatial')?.classList.toggle('active', Boolean(flag));
}

function setPalmShieldsMode(flag) {
  palmShieldsEnabled = Boolean(flag);
  if (vision) vision.setPalmShields(palmShieldsEnabled);
  el('btn-palm-shields')?.classList.toggle('active', palmShieldsEnabled);
}

function setSigilDrawMode(flag) {
  sigilDrawEnabled = Boolean(flag);
  if (vision) vision.setSigilDrawMode(sigilDrawEnabled);
  el('btn-sigil-draw')?.classList.toggle('active', sigilDrawEnabled);
  el('sigil-lab-card')?.classList.toggle('hidden', !sigilDrawEnabled);
  if (sigilDrawEnabled) updateSigilPreview();
}

function updateSigilPreview() {
  const key = SIGIL_ORDER[sigilTargetIdx % SIGIL_ORDER.length];
  const info = SIGIL_CATALOG[key];
  if (!info) return;
  const pathEl = el('sigil-guide-path');
  if (pathEl) pathEl.setAttribute('d', info.svgPath);
  const nameEl = el('sigil-target-name');
  if (nameEl) nameEl.textContent = info.name.toUpperCase();
  const fxEl = el('sigil-target-fx');
  if (fxEl) fxEl.textContent = `FX: ${info.fx}`;
  const hintEl = el('sigil-hint');
  if (hintEl) hintEl.textContent = info.hint;
}

function appendMessage(role, text, meta = '') {
  const log = el('chat-log');
  if (!log) return;
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  if (meta || role === 'jarvis') {
    const head = document.createElement('div');
    head.className = 'msg-head-row';
    const m = document.createElement('div');
    m.className = 'meta';
    m.textContent = meta;
    head.appendChild(m);
    if (role === 'jarvis') {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'msg-copy';
      copyBtn.textContent = 'COPY';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(text);
          copyBtn.textContent = 'COPIED';
          setTimeout(() => (copyBtn.textContent = 'COPY'), 1200);
        } catch {}
      });
      head.appendChild(copyBtn);
    }
    div.appendChild(head);
  }
  const body = document.createElement('div');
  body.textContent = text;
  div.appendChild(body);
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function updateStreamingBubble(text) {
  if (IS_ISLAND_VIEW) return;
  const log = el('chat-log');
  if (!log) return;
  if (!streamingBubble) {
    const div = document.createElement('div');
    div.className = 'msg jarvis';
    const head = document.createElement('div');
    head.className = 'msg-head-row';
    const metaEl = document.createElement('div');
    metaEl.className = 'meta';
    metaEl.textContent = 'J.A.R.V.I.S. • STREAMING';
    const copyBtn = document.createElement('button');
    copyBtn.className = 'msg-copy';
    copyBtn.textContent = 'COPY';
    const state = { div, metaEl, body: null, text: '' };
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(state.text);
        copyBtn.textContent = 'COPIED';
        setTimeout(() => (copyBtn.textContent = 'COPY'), 1200);
      } catch {}
    });
    head.appendChild(metaEl);
    head.appendChild(copyBtn);
    div.appendChild(head);
    const body = document.createElement('div');
    div.appendChild(body);
    state.body = body;
    log.appendChild(div);
    streamingBubble = state;
  }
  streamingBubble.text = text;
  streamingBubble.body.textContent = text;
  log.scrollTop = log.scrollHeight;
}

function syncVoicePill(vid) {
  if (!vid) return;
  activeVoiceId = VOICE_ORDER.includes(vid) ? vid : 'bm_george';
  const pt = el('pill-tts');
  if (pt) pt.textContent = `TTS: ${VOICE_SHORT_LABELS[activeVoiceId] || String(vid).toUpperCase()}`;
}

function syncPulsePill(enabled) {
  proactiveAlertsEnabled = enabled !== false;
  const pp = el('pill-pulse');
  if (pp) {
    pp.textContent = proactiveAlertsEnabled ? 'PULSE: ON' : 'PULSE: PAUSED';
    pp.classList.toggle('ok', proactiveAlertsEnabled);
    pp.classList.toggle('warn', !proactiveAlertsEnabled);
  }
}

function syncDockerPill(dk) {
  const pd = el('pill-docker');
  if (!pd || !dk) return;
  const ready = Boolean(dk.daemon_up && dk.sandbox_ready);
  pd.textContent = ready ? `SBX: DOCKER (${dk.containers_running || 0})` : dk.daemon_up ? 'SBX: LOCAL' : 'SBX: AST';
  pd.classList.toggle('ok', ready);
  pd.classList.toggle('warn', !ready);
}

function renderTelemetry(t) {
  if (!t) return;
  el('cpu-val').textContent = `${t.cpu_percent}%`;
  el('cpu-bar').style.width = `${Math.min(100, t.cpu_percent)}%`;
  el('cpu-brand').textContent = `${t.cpu_brand} (${t.cpu_cores} cores)`;

  const coreStrip = el('cpu-cores-strip');
  if (coreStrip && Array.isArray(t.per_core) && t.per_core.length > 0) {
    if (coreStrip.children.length !== t.per_core.length) {
      coreStrip.innerHTML = '';
      for (let i = 0; i < t.per_core.length; i++) {
        const b = document.createElement('div');
        b.className = 'core-bar';
        coreStrip.appendChild(b);
      }
    }
    for (let i = 0; i < t.per_core.length; i++) {
      const pct = Math.max(8, Math.min(100, Number(t.per_core[i] || 0)));
      const bar = coreStrip.children[i];
      bar.style.height = `${Math.round((pct / 100) * 10)}px`;
      bar.classList.toggle('hot', pct >= 75);
    }
  }

  el('ram-val').textContent = `${t.ram_used_gb} / ${t.ram_total_gb} GB`;
  el('ram-bar').style.width = `${Math.min(100, t.ram_percent)}%`;
  el('ram-sub').textContent = `${t.ram_percent}% allocated`;

  el('disk-val').textContent = `${t.disk_percent}%`;
  el('disk-bar').style.width = `${Math.min(100, t.disk_percent)}%`;
  el('disk-sub').textContent = `${t.disk_used_gb} / ${t.disk_total_gb} GB`;

  el('batt-val').textContent =
    t.battery_percent !== null ? `${t.battery_percent}%${t.power_plugged ? ' ⚡' : ''}` : 'AC POWER';
  el('net-val').textContent = `↑${t.net_up_kbps} ↓${t.net_down_kbps}`;
  el('app-val').textContent = t.active_app || 'Jarvis';

  const setRing = (arcId, txtId, pctVal, labelStr = null) => {
    const arc = el(arcId);
    const txt = el(txtId);
    const pct = Math.max(0, Math.min(100, Number(pctVal || 0)));
    if (arc) arc.style.strokeDashoffset = String(157 - (157 * pct) / 100);
    if (txt) txt.textContent = labelStr ?? `${Math.round(pct)}%`;
  };
  setRing('ring-cpu', 'ring-cpu-txt', t.cpu_percent);
  setRing('ring-ram', 'ring-ram-txt', t.ram_percent);
  setRing(
    'ring-batt',
    'ring-batt-txt',
    t.battery_percent !== null ? t.battery_percent : 100,
    t.battery_percent !== null ? `${Math.round(t.battery_percent)}%` : 'AC'
  );

  if (t.weather) {
    el('weather-line').textContent = `${t.weather.city.toUpperCase()} • ${t.weather.temp_c}°C • ${t.weather.desc.toUpperCase()}`;
  }
  if (vision) vision.setTelemetry(t);
  if (spatialCards) {
    const batt = t.battery_percent !== null ? `${t.battery_percent}%` : 'AC';
    spatialCards.updateCardContent(
      'sys',
      `CPU: ${t.cpu_percent}% (${t.cpu_cores}C)\nRAM: ${t.ram_used_gb} / ${t.ram_total_gb} GB (${t.ram_percent}%)\nDISK: ${t.disk_percent}% • BATT: ${batt}\nAPP: ${t.active_app || 'Jarvis'}`
    );
  }
}

function renderJobs(jobs) {
  const list = el('holo-jobs-list');
  list.innerHTML = '';
  const lead = (jobs || [])[0];
  if (lead) {
    if (el('main-job-name')) el('main-job-name').textContent = lead.name;
    if (el('main-job-status')) el('main-job-status').textContent = String(lead.status || 'STANDBY').toUpperCase();
    if (el('main-job-bar')) el('main-job-bar').style.width = `${Math.max(2, Math.min(100, Number(lead.progress || 0)))}%`;
  }
  for (const job of jobs || []) {
    const pct = Math.max(0, Math.min(100, Number(job.progress || 0)));
    const st = String(job.status || 'standby').replace(/[^a-zA-Z0-9_-]/g, '');
    const card = document.createElement('div');
    card.className = 'job-card';

    const top = document.createElement('div');
    top.className = 'job-top';
    const nameEl = document.createElement('span');
    nameEl.textContent = String(job.name || 'Job');
    const stEl = document.createElement('span');
    stEl.className = `job-status ${st}`;
    stEl.textContent = String(job.status || 'standby');
    top.appendChild(nameEl);
    top.appendChild(stEl);

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const foot = document.createElement('div');
    foot.className = 'metric-foot';
    foot.textContent = `Progress: ${pct}% • ETA ${String(job.eta_text || '')}`;

    card.appendChild(top);
    card.appendChild(track);
    card.appendChild(foot);
    list.appendChild(card);
  }
}

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);

    if (msg.type === 'init') {
      setCameraState(msg.camera_enabled !== false);
      setMode(msg.mode || 'main');
      if (!IS_ISLAND_VIEW) {
        renderTelemetry(msg.telemetry);
        renderJobs(msg.jobs);
        if (msg.apps) syncAppsContextUI(msg.apps);
      }
      syncMicButtons(msg.mic_enabled !== false);
      if (msg.settings) {
        el('model-badge').textContent = `${(msg.settings.ollama_model || 'OLLAMA').toUpperCase()} • HOLOGRAM 3.0`;
        const pStt = el('pill-stt');
        if (pStt && msg.settings.stt_model) {
          pStt.textContent = `STT: ${String(msg.settings.stt_model).toUpperCase()}`;
        }
        if (msg.settings.language_mode) setLanguageBadge(msg.settings.language_mode);
        if (typeof msg.settings.camera_enabled === 'boolean') setCameraState(msg.settings.camera_enabled);
        if (typeof msg.settings.accessibility_trusted === 'boolean') {
          setAccessibilityBanner(msg.settings.accessibility_trusted);
        }
        const ps = el('pill-screen');
        if (ps && typeof msg.settings.screen_capture_trusted === 'boolean') {
          ps.textContent = msg.settings.screen_capture_trusted ? 'SCR: READY' : 'SCR: OFF';
        }
        if (msg.settings.hud_theme) applyInterfaceTheme(msg.settings.hud_theme, false);
        if (msg.settings.owner_name && deskPet) deskPet.setOwnerName(msg.settings.owner_name);
        if (msg.settings.pet && deskPet) {
          deskPet.applyState(msg.settings.pet);
          syncPetRestorePill(msg.settings.pet);
        }
        if (msg.settings.tts_voice) syncVoicePill(msg.settings.tts_voice);
        if (typeof msg.settings.proactive_alerts === 'boolean') syncPulsePill(msg.settings.proactive_alerts);
        if (msg.settings.docker) syncDockerPill(msg.settings.docker);
        if (msg.settings.timers) renderTimersUI(msg.settings.timers);
        if (msg.settings.earth_viewport && earthCenter) {
          const vp = msg.settings.earth_viewport;
          if (typeof vp.lat === 'number' && typeof vp.lon === 'number') {
            earthCenter.lat = vp.lat;
            earthCenter.lon = vp.lon;
            if (vp.layer_mode) earthCenter.setLayerMode(vp.layer_mode);
          }
        }
        if (msg.settings.voice_id) syncVoiceIdUI(msg.settings.voice_id);
      }
    } else if (msg.type === 'timers_update') {
      renderTimersUI(msg.timers || []);
    } else if (msg.type === 'life_update') {
      renderLifeOS(msg);
    } else if (msg.type === 'pet_update') {
      if (deskPet && msg.pet) deskPet.applyState(msg.pet, msg.action);
      if (msg.pet) syncPetRestorePill(msg.pet);
      if (window.jarvisDesktop?.setPetFloating && msg.pet) {
        window.jarvisDesktop.setPetFloating(Boolean(msg.pet.enabled && msg.pet.floating));
      }
    } else if (msg.type === 'timer_alert') {
      if (deskPet) {
        deskPet.triggerAction('jump');
        deskPet.showBubble('Timer done!', 2800);
      }
      renderTimersUI(msg.timers || []);
      if (!IS_ISLAND_VIEW && msg.text) {
        appendMessage('jarvis', msg.text, 'TIMER ALERT');
        if (el('spoken-banner')) el('spoken-banner').textContent = msg.text;
      }
    } else if (msg.type === 'voice_id_status') {
      syncVoiceIdUI(msg);
    } else if (msg.type === 'voice_auth') {
      const pv = el('pill-voice-id');
      const vout = el('voice-id-output');
      const ownerUpper = String(msg.owner || 'PRIYANSHU').toUpperCase();
      if (pv) {
        pv.textContent = msg.verified ? `VOICE: ${ownerUpper} (${msg.score})` : `VOICE DENIED (${msg.score})`;
        pv.classList.toggle('ok', Boolean(msg.verified));
        pv.classList.toggle('warn', !msg.verified);
      }
      if (vout) {
        vout.textContent = msg.verified
          ? `Verified ${msg.owner || 'Priyanshu'} (confidence ${msg.score})`
          : `Ignored unauthorized speaker (confidence ${msg.score})`;
      }
    } else if (msg.type === 'apps_context') {
      syncAppsContextUI(msg.summary, msg.permissions_needed);
    } else if (msg.type === 'telemetry') {
      if (!IS_ISLAND_VIEW) {
        renderTelemetry(msg.data);
        if (msg.jobs) renderJobs(msg.jobs);
        if (msg.apps) syncAppsContextUI(msg.apps);
      }
    } else if (msg.type === 'jobs_update') {
      if (!IS_ISLAND_VIEW) renderJobs(msg.jobs);
    } else if (msg.type === 'gesture_model_updated') {
      if (!IS_ISLAND_VIEW) loadNeuralGestureModel();
    } else if (msg.type === 'sigil_templates_updated') {
      if (vision) vision.setCustomSigils(msg.custom || []);
    } else if (msg.type === 'audio_level') {
      if (!IS_ISLAND_VIEW) audioLevel = Math.max(audioLevel, msg.level || 0);
    } else if (msg.type === 'listening') {
      if (!IS_ISLAND_VIEW) {
        reactorWrap?.classList.toggle('listening', Boolean(msg.active));
        el('core-state').textContent = msg.active ? 'LISTENING...' : 'ONLINE';
        if (deskPet) deskPet.setJarvisState(msg.active ? 'listening' : 'idle', msg.active ? 'Listening...' : '');
      }
    } else if (msg.type === 'tts_state') {
      speaking = Boolean(msg.speaking);
      if (!IS_ISLAND_VIEW) {
        reactorWrap?.classList.toggle('speaking', speaking);
        if (!speaking) audioLevel = 0;
        el('core-state').textContent = speaking ? 'SPEAKING' : 'ONLINE';
        if (deskPet) deskPet.setJarvisState(speaking ? 'speaking' : 'idle');
      }
    } else if (msg.type === 'clap_detected') {
      audioLevel = 1.0;
      if (deskPet) deskPet.triggerAction('wave');
      if (!IS_ISLAND_VIEW && window.jarvisDesktop) window.jarvisDesktop.summon();
    } else if (msg.type === 'stt_translated') {
      if (!IS_ISLAND_VIEW && msg.to) {
        if (el('holo-transcript')) el('holo-transcript').textContent = `HI → EN: "${msg.to}"`;
        showHoloToast('HI → EN TRANSLATED');
      }
    } else if (msg.type === 'barge_in') {
      if (!IS_ISLAND_VIEW) {
        const isListen = msg.mode === 'listen';
        if (el('spoken-banner')) {
          el('spoken-banner').textContent = isListen
            ? 'Listening — go ahead, sir...'
            : `Interrupted → "${msg.text || ''}"`;
        }
        if (isListen && el('core-state')) el('core-state').textContent = 'LISTENING...';
        showHoloToast(isListen ? 'PAUSED • LISTENING' : 'BARGE-IN ACTIVE');
      }
      streamingBubble = null;
    } else if (msg.type === 'companion_pulse') {
      if (!IS_ISLAND_VIEW && msg.message) {
        appendMessage('jarvis', msg.message, `COMPANION • ${String(msg.category || 'PULSE').toUpperCase()}`);
        if (el('spoken-banner')) el('spoken-banner').textContent = msg.message;
        showHoloToast(String(msg.category || 'AMBIENT').toUpperCase());
      }
    } else if (msg.type === 'reply_delta') {
      const partial = String(msg.text || '');
      if (!IS_ISLAND_VIEW && partial) {
        updateStreamingBubble(partial);
        if (el('spoken-banner')) el('spoken-banner').textContent = partial;
        if (el('holo-transcript')) el('holo-transcript').textContent = partial;
      }
      const ir = el('island-reply');
      if (ir && IS_ISLAND_VIEW && partial) {
        ir.textContent = partial;
      }
    } else if (msg.type === 'transcript') {
      streamingBubble = null;
      if (!IS_ISLAND_VIEW) {
        appendMessage('user', msg.text, 'YOU');
        el('holo-transcript').textContent = `You: "${msg.text}"`;
        if (spatialCards) spatialCards.updateCardContent('log', `> YOU: ${msg.text}`);
      }
    } else if (msg.type === 'agent_reply') {
      const toolTag = msg.tools?.length ? `JARVIS • ${msg.tools.join(', ')}` : 'J.A.R.V.I.S.';
      if (!IS_ISLAND_VIEW) {
        if (streamingBubble && !msg.stopped) {
          streamingBubble.metaEl.textContent = toolTag;
          streamingBubble.text = msg.text;
          streamingBubble.body.textContent = msg.text;
          streamingBubble = null;
        } else {
          streamingBubble = null;
          appendMessage('jarvis', msg.text, toolTag);
        }
        el('spoken-banner').textContent = msg.text;
        el('holo-transcript').textContent = msg.text;
        if (spatialCards) spatialCards.updateCardContent('msg', msg.text);
      }
      const ir = el('island-reply');
      if (ir && IS_ISLAND_VIEW) {
        ir.textContent = msg.text;
        if (currentMode === 'island') expandIsland(true);
      }
      if (msg.stopped) {
        speaking = false;
        audioLevel = 0;
        if (!IS_ISLAND_VIEW) {
          reactorWrap?.classList.remove('speaking');
          el('core-state').textContent = 'ONLINE';
        }
      }
    } else if (msg.type === 'status') {
      if (msg.stt) el('pill-stt').textContent = `STT: ${msg.stt.toUpperCase()}`;
      if (msg.tts_voice || msg.tts) syncVoicePill(msg.tts_voice || msg.tts);
      if (typeof msg.proactive_alerts === 'boolean') syncPulsePill(msg.proactive_alerts);
      if (msg.language_mode) setLanguageBadge(msg.language_mode);
      if (typeof msg.mic_enabled === 'boolean') {
        syncMicButtons(msg.mic_enabled);
      }
      if (typeof msg.camera_enabled === 'boolean') {
        setCameraState(msg.camera_enabled);
      }
      if (typeof msg.accessibility_trusted === 'boolean') {
        setAccessibilityBanner(msg.accessibility_trusted);
      }
    } else if (msg.type === 'hud_command') {
      if (msg.bring_to_front && !IS_ISLAND_VIEW && window.jarvisDesktop) window.jarvisDesktop.summon();
      if (deskPet && typeof msg.thinking === 'boolean') {
        deskPet.setJarvisState(msg.thinking ? 'thinking' : 'idle', msg.thinking ? 'Thinking...' : '');
      }
      if (msg.mode) setMode(msg.mode);
      if (msg.theme && THEMES_ORDER.includes(msg.theme)) {
        applyInterfaceTheme(msg.theme, false);
      }
      if (earthCenter) {
        if (msg.earth_layer) earthCenter.setLayerMode(msg.earth_layer);
        if (msg.earth_focus && typeof msg.earth_focus.lat === 'number') {
          earthCenter.flyTo(msg.earth_focus.lat, msg.earth_focus.lon, msg.earth_focus.alt || 1600, msg.earth_focus.name || '');
        }
        if (typeof msg.earth_quakes === 'boolean') {
          earthCenter.setToggle('quakes', msg.earth_quakes);
          el('btn-earth-quakes')?.classList.toggle('active', msg.earth_quakes);
        }
        if (typeof msg.earth_flights === 'boolean') {
          earthCenter.setToggle('flights', msg.earth_flights);
          el('btn-earth-flights')?.classList.toggle('active', msg.earth_flights);
        }
        if (typeof msg.earth_sats === 'boolean') {
          earthCenter.setToggle('sats', msg.earth_sats);
          el('btn-earth-sats')?.classList.toggle('active', msg.earth_sats);
        }
        if (typeof msg.earth_zoom === 'number') earthCenter.zoomBy(msg.earth_zoom);
      }
      if (holoScene) {
        if (msg.model_id) selectModel(msg.model_id);
        if (msg.camera_preset) {
          holoScene.setViewPreset(msg.camera_preset);
          document.querySelectorAll('[data-cam-preset]').forEach((b) => {
            b.classList.toggle('active', b.dataset.camPreset === msg.camera_preset);
          });
        }
        if (typeof msg.wireframe === 'boolean') {
          holoScene.setWireframe(msg.wireframe);
          el('btn-wireframe')?.classList.toggle('active', msg.wireframe);
        }
        if (typeof msg.explode === 'boolean') {
          holoScene.setExplode(msg.explode);
          syncExplodeUI();
        }
        if (typeof msg.scan === 'boolean') {
          holoScene.setScanMode(msg.scan);
          el('btn-scan')?.classList.toggle('active', msg.scan);
        }
        if (typeof msg.axes === 'boolean') {
          holoScene.setAxesVisible(msg.axes);
          el('btn-axes')?.classList.toggle('active', msg.axes);
        }
        if (typeof msg.auto_rotate === 'boolean') {
          holoScene.setAutoRotate(msg.auto_rotate);
          const sb = el('btn-spin');
          if (sb) {
            sb.textContent = msg.auto_rotate ? 'SPIN: ON' : 'SPIN: OFF';
            sb.classList.toggle('active', msg.auto_rotate);
          }
        }
        if (msg.theme && THEMES_ORDER.includes(msg.theme)) {
          applyInterfaceTheme(msg.theme, false);
        }
        if (typeof msg.spatial === 'boolean') setSpatialMode(msg.spatial);
        if (typeof msg.sigil_draw === 'boolean') setSigilDrawMode(msg.sigil_draw);
        if (typeof msg.palm_shields === 'boolean') setPalmShieldsMode(msg.palm_shields);
        if (typeof msg.webcam_bg === 'boolean') setWebcamBgMode(msg.webcam_bg);
        if (msg.reset) {
          holoScene.resetTransform();
          if (holoScene.armorSystem) {
            holoScene.armorSystem.resetSuit();
            const st = holoScene.armorSystem.getStats();
            const badgeTxt = el('armor-hud-stats');
            if (badgeTxt) badgeTxt.textContent = `PARTS: ${st.totalParts} • DETACHED: ${st.detachedParts} • STATE: READY`;
          }
          syncExplodeUI();
          showHoloToast('HOLOGRAM RESET');
        }
      }
      if (typeof msg.thinking === 'boolean') {
        if (!IS_ISLAND_VIEW) {
          el('core-state').textContent = msg.thinking ? 'THINKING...' : 'ONLINE';
          if (msg.thinking && currentMode === 'holodesk' && el('holo-transcript')) {
            el('holo-transcript').textContent = 'Executing command...';
          }
        }
        if (IS_ISLAND_VIEW && currentMode === 'island') {
          if (islandHud) islandHud.classList.toggle('thinking', msg.thinking);
          const solveBtn = el('btn-island-solve');
          if (solveBtn) {
            solveBtn.textContent = msg.thinking ? '...' : 'SOLVE';
            solveBtn.disabled = msg.thinking;
          }
          const inp = el('island-input');
          if (inp) {
            inp.placeholder = msg.thinking
              ? 'Analyzing screen & question...'
              : 'Ask Jarvis, solve screen, or draft email...';
          }
        }
      }
    }
  };

  ws.onclose = () => {
    setTimeout(connectWS, 1500);
  };
}
connectWS();

async function sendTextCommand(text) {
  if (!text.trim()) return;
  await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text.trim(), speak: true }),
  });
}

// Button bindings
el('cmd-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = el('cmd-input');
  const val = input.value;
  input.value = '';
  sendTextCommand(val);
});

el('holo-cmd-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = el('holo-cmd-input');
  if (!input || !input.value.trim()) return;
  const val = input.value.trim();
  input.value = '';
  sendTextCommand(val);
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => sendTextCommand(chip.dataset.cmd));
});

el('btn-holodesk').addEventListener('click', () => {
  const next = currentMode === 'holodesk' ? 'main' : 'holodesk';
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: next }),
  });
});

function toggleAllAppsOverlay() {
  const next = currentMode === 'overlay' ? 'main' : 'overlay';
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: next }),
  });
}

el('btn-all-apps').addEventListener('click', toggleAllAppsOverlay);
el('btn-holo-overlay').addEventListener('click', toggleAllAppsOverlay);

document.querySelectorAll('[data-launch-holo]').forEach((btn) => {
  btn.addEventListener('click', () => {
    fetch('/api/hud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'holodesk', model_id: btn.dataset.launchHolo }),
    });
  });
});

el('btn-deck-arcane')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'holodesk', model_id: 'arcane', palm_shields: true }),
  });
});

el('btn-deck-spatial')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'holodesk', spatial: true }),
  });
});

el('btn-deck-sigil')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'holodesk', sigil_draw: true }),
  });
});

document.querySelectorAll('[data-sub-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const act = btn.dataset.subAction;
    if (act === 'holodesk') el('btn-holodesk')?.click();
    else if (act === 'overlay') toggleAllAppsOverlay();
    else el('btn-ml-lab')?.click();
  });
});

if (window.jarvisDesktop && window.jarvisDesktop.onFocusIsland) {
  window.jarvisDesktop.onFocusIsland(() => {
    const inp = el('island-input');
    if (inp) {
      inp.focus();
      inp.select();
    }
  });
}

el('btn-island')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: currentMode === 'island' ? 'main' : 'island' }),
  });
});

el('btn-island-full')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'main' }),
  });
  if (window.jarvisDesktop?.setIslandMode) {
    window.jarvisDesktop.setIslandMode(false);
  }
});

el('btn-island-collapse')?.addEventListener('click', () => expandIsland(false));

el('btn-island-copy')?.addEventListener('click', async () => {
  const txt = el('island-reply')?.textContent || '';
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    const btn = el('btn-island-copy');
    if (btn) {
      btn.textContent = 'OK!';
      setTimeout(() => (btn.textContent = 'COPY'), 1200);
    }
  } catch {}
});

el('btn-island-mic')?.addEventListener('click', () => {
  fetch('/api/mic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !micEnabled }),
  });
});

el('btn-island-stop')?.addEventListener('click', () => {
  fetch('/api/stop', { method: 'POST' });
});

el('btn-island-solve')?.addEventListener('click', () => {
  sendTextCommand('Inspect my active Mac screen and solve or answer what is shown concisely.');
});

el('btn-island-email')?.addEventListener('click', () => {
  const inp = el('island-input');
  if (inp) {
    inp.value = 'Draft an email to ';
    inp.focus();
  }
});

el('island-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = el('island-input');
  if (!inp || !inp.value.trim()) return;
  const q = inp.value.trim();
  inp.value = '';
  sendTextCommand(q);
});

el('btn-clear-chat')?.addEventListener('click', () => {
  const log = el('chat-log');
  if (log) log.innerHTML = '';
});
el('btn-ax-grant').addEventListener('click', () => {
  fetch('/api/accessibility/prompt', { method: 'POST' });
});

el('btn-ax-holo-grant')?.addEventListener('click', () => {
  fetch('/api/accessibility/prompt', { method: 'POST' });
});

el('btn-scan')?.addEventListener('click', () => {
  if (!holoScene) return;
  const next = !holoScene.scanEnabled;
  holoScene.setScanMode(next);
  el('btn-scan').classList.toggle('active', next);
  showHoloToast(next ? 'X-RAY SCAN ONLINE' : 'SCAN DISABLED');
});

el('btn-spin')?.addEventListener('click', () => {
  if (!holoScene) return;
  const next = !holoScene.autoRotate;
  holoScene.setAutoRotate(next);
  el('btn-spin').textContent = next ? 'SPIN: ON' : 'SPIN: OFF';
  el('btn-spin').classList.toggle('active', next);
});

el('btn-theme')?.addEventListener('click', () => {
  const cur = holoScene ? holoScene.themeId : activeTheme;
  const next = THEMES_ORDER[(THEMES_ORDER.indexOf(cur) + 1) % THEMES_ORDER.length];
  applyInterfaceTheme(next, true);
  showHoloToast(`THEME: ${(UI_THEMES[next]?.label || next).toUpperCase()}`);
});

document.querySelectorAll('[data-theme-pick]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const th = btn.dataset.themePick;
    if (!th || !UI_THEMES[th]) return;
    applyInterfaceTheme(th, true);
    showHoloToast(`PALETTE: ${UI_THEMES[th].label}`);
  });
});

el('btn-palm-shields')?.addEventListener('click', () => {
  setPalmShieldsMode(!palmShieldsEnabled);
  showHoloToast(palmShieldsEnabled ? 'ELDRITCH PALM SHIELDS: ON' : 'PALM SHIELDS: OFF');
});

el('btn-spatial')?.addEventListener('click', () => {
  if (!spatialCards) return;
  const next = !spatialCards.active;
  setSpatialMode(next);
  showHoloToast(next ? 'SPATIAL CARDS: ON (PINCH TO MOVE)' : 'SPATIAL CARDS: OFF');
});

el('btn-sigil-draw')?.addEventListener('click', () => {
  setSigilDrawMode(!sigilDrawEnabled);
  showHoloToast(sigilDrawEnabled ? 'SIGIL AIR DRAW: ON' : 'SIGIL AIR DRAW: OFF');
});

el('btn-webcam-bg')?.addEventListener('click', () => {
  setWebcamBgMode(!webcamBgEnabled);
  showHoloToast(webcamBgEnabled ? 'WEBCAM AR: ON' : 'OBSIDIAN HOLOGRAM: ON');
});

el('btn-armor-reset')?.addEventListener('click', () => {
  if (!holoScene?.armorSystem) return;
  holoScene.armorSystem.resetSuit();
  const st = holoScene.armorSystem.getStats();
  const badgeTxt = el('armor-hud-stats');
  if (badgeTxt) badgeTxt.textContent = `PARTS: ${st.totalParts} • DETACHED: ${st.detachedParts} • STATE: READY`;
  showHoloToast('ARMOR SUIT REASSEMBLED');
});

el('btn-harp-chord')?.addEventListener('click', () => {
  if (!vision?.laserHarp) return;
  const ov = el('hand-overlay');
  vision.laserHarp.spawnPresetChord(ov?.clientWidth || window.innerWidth || 1280, ov?.clientHeight || window.innerHeight || 720);
  if (ov) {
    ov.width = ov.clientWidth || window.innerWidth;
    ov.height = ov.clientHeight || window.innerHeight;
    vision.laserHarp.render(ov.getContext('2d'), performance.now());
  }
  const stats = el('harp-hud-stats');
  if (stats) stats.textContent = `STRINGS: ${vision.laserHarp.strings.length} • NOTE: C4 • 2H PINCH SYNTH`;
  const logEl = el('harp-live-log');
  if (logEl) logEl.textContent = vision.laserHarp.logs.join('\n');
  showHoloToast('HARP CHORD ARMED');
});

el('btn-harp-clear')?.addEventListener('click', () => {
  if (!vision?.laserHarp) return;
  vision.laserHarp.clearStrings();
  const ov = el('hand-overlay');
  if (ov) ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
  const stats = el('harp-hud-stats');
  if (stats) stats.textContent = 'STRINGS: 0 • PINCH BOTH HANDS TO PULL STRING';
  const logEl = el('harp-live-log');
  if (logEl) logEl.textContent = vision.laserHarp.logs.join('\n');
});

el('btn-harp-audio')?.addEventListener('click', () => {
  if (!vision?.laserHarp) return;
  const next = !vision.laserHarp.audioEnabled;
  vision.laserHarp.setAudioEnabled(next);
  const b = el('btn-harp-audio');
  if (b) {
    b.textContent = next ? 'AUDIO: ON' : 'AUDIO: OFF';
    b.classList.toggle('active', next);
  }
});

document.querySelectorAll('[data-neuro-emotion]').forEach((btn) => {
  btn.addEventListener('click', () => {
    neuroAutoFace = false;
    activeNeuroEmotion = btn.dataset.neuroEmotion;
    if (vision) vision.setNeuroAutoEmotion(false);
    const ab = el('btn-neuro-auto');
    if (ab) {
      ab.textContent = 'AUTO FACE: OFF';
      ab.classList.remove('active');
    }
    renderNeuroPanelState(lastNeuroTelemetry);
  });
});

el('btn-neuro-auto')?.addEventListener('click', () => {
  neuroAutoFace = !neuroAutoFace;
  if (vision) vision.setNeuroAutoEmotion(neuroAutoFace);
  const ab = el('btn-neuro-auto');
  if (ab) {
    ab.textContent = neuroAutoFace ? 'AUTO FACE: ON' : 'AUTO FACE: OFF';
    ab.classList.toggle('active', neuroAutoFace);
  }
  renderNeuroPanelState(lastNeuroTelemetry);
});

function setDocksHidden(flag) {
  docksHidden = Boolean(flag);
  holodeskView?.classList.toggle('docks-hidden', docksHidden);
  el('btn-show-docks')?.classList.toggle('hidden', !docksHidden);
}

el('btn-toggle-docks')?.addEventListener('click', () => setDocksHidden(true));
el('btn-show-docks')?.addEventListener('click', () => setDocksHidden(false));

window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && currentMode === 'holodesk' && document.activeElement?.tagName !== 'INPUT') {
    e.preventDefault();
    setDocksHidden(!docksHidden);
  }
});

el('btn-sigil-prev')?.addEventListener('click', () => {
  sigilTargetIdx = (sigilTargetIdx - 1 + SIGIL_ORDER.length) % SIGIL_ORDER.length;
  updateSigilPreview();
});

el('btn-sigil-next')?.addEventListener('click', () => {
  sigilTargetIdx = (sigilTargetIdx + 1) % SIGIL_ORDER.length;
  updateSigilPreview();
});

el('btn-sigil-save')?.addEventListener('click', async () => {
  const stroke = vision?.lastDrawnStroke;
  if (!stroke || stroke.length < 8) {
    const out = el('sigil-result');
    if (out) out.textContent = 'Draw a shape with pinch first before saving.';
    return;
  }
  const label = SIGIL_ORDER[sigilTargetIdx % SIGIL_ORDER.length];
  const r = await fetch('/api/ml/sigil/record', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, points: stroke }),
  });
  const data = await r.json();
  const out = el('sigil-result');
  if (out) out.textContent = data.ok ? `Saved custom '${label}' template (${data.total_custom} total).` : (data.error || 'Error saving');
});

el('btn-holo-snap')?.addEventListener('click', () => {
  fetch('/api/gesture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gesture: 'screenshot' }),
  });
  showHoloToast('SNAPSHOT SAVED');
});

el('holo-canvas')?.addEventListener('mousemove', (e) => {
  if (!holoScene || currentMode !== 'holodesk' || holoScene.dragging) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
  const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
  updatePartInspector(holoScene.inspectAt(nx, ny));
});

el('btn-exit-holodesk').addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'main' }),
  });
});

el('btn-standby').addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'standby' }),
  });
});

el('btn-wake').addEventListener('click', () => {
  fetch('/api/clap-test', { method: 'POST' });
});

el('btn-clap-sim').addEventListener('click', () => {
  fetch('/api/clap-test', { method: 'POST' });
});

el('btn-stop').addEventListener('click', () => {
  fetch('/api/stop', { method: 'POST' });
});

function setLanguageBadge(mode) {
  languageMode = mode;
  const labels = { auto: 'AUTO (EN/HI)', hi: 'HINDI / HINGLISH', en: 'ENGLISH ONLY' };
  const shortLabels = { auto: 'HEAR: AUTO', hi: 'HEAR: HI/EN', en: 'HEAR: EN' };
  el('btn-lang').textContent = shortLabels[mode] || 'HEAR: AUTO';
  el('pill-lang').textContent = `HEAR: ${labels[mode] || 'AUTO (EN/HI)'}`;
}

el('btn-lang').addEventListener('click', () => {
  const order = ['auto', 'hi', 'en'];
  const next = order[(order.indexOf(languageMode) + 1) % order.length];
  fetch('/api/language', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: next }),
  });
});

el('btn-mic').addEventListener('click', () => {
  fetch('/api/mic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !micEnabled }),
  });
});

function toggleCamera() {
  fetch('/api/camera', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !cameraEnabled }),
  });
}

el('btn-camera').addEventListener('click', toggleCamera);
el('btn-holo-cam').addEventListener('click', toggleCamera);

el('btn-fullscreen').addEventListener('click', () => {
  isFullscreen = !isFullscreen;
  if (window.jarvisDesktop) window.jarvisDesktop.setFullscreen(isFullscreen);
});

el('btn-hide').addEventListener('click', () => {
  if (window.jarvisDesktop) window.jarvisDesktop.minimizeToTray();
});

el('btn-quit').addEventListener('click', () => {
  if (window.jarvisDesktop) window.jarvisDesktop.quitApp();
});

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (currentMode === 'holodesk') {
    el('btn-exit-holodesk').click();
  } else if (currentMode === 'overlay') {
    toggleAllAppsOverlay();
  } else if (currentMode === 'island') {
    expandIsland(false);
  } else if (isFullscreen) {
    isFullscreen = false;
    if (window.jarvisDesktop) window.jarvisDesktop.setFullscreen(false);
  } else if (window.jarvisDesktop) {
    window.jarvisDesktop.minimizeToTray();
  }
});

document.querySelectorAll('[data-model]').forEach((btn) => {
  btn.addEventListener('click', () => {
    selectModel(btn.dataset.model);
  });
});

el('btn-explode').addEventListener('click', () => {
  if (!holoScene) return;
  const next = !holoScene.explode;
  holoScene.setExplode(next);
  syncExplodeUI();
});

el('slider-explode')?.addEventListener('input', (e) => {
  if (!holoScene) return;
  holoScene.setExplodeAmount(Number(e.target.value) / 100);
  syncExplodeUI();
});

document.querySelectorAll('[data-cam-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!holoScene) return;
    const preset = btn.dataset.camPreset;
    holoScene.setViewPreset(preset);
    document.querySelectorAll('[data-cam-preset]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    const sb = el('btn-spin');
    if (sb) {
      sb.textContent = holoScene.autoRotate ? 'SPIN: ON' : 'SPIN: OFF';
      sb.classList.toggle('active', holoScene.autoRotate);
    }
    showHoloToast(`CAD VIEW: ${preset.toUpperCase()}`);
  });
});

el('btn-axes')?.addEventListener('click', () => {
  if (!holoScene || !holoScene.axesHelper) return;
  const next = !holoScene.axesHelper.visible;
  holoScene.setAxesVisible(next);
  el('btn-axes')?.classList.toggle('active', next);
  showHoloToast(next ? 'CAD AXES: ON' : 'CAD AXES: OFF');
});

el('btn-wireframe').addEventListener('click', () => {
  if (!holoScene) return;
  const next = !holoScene.wireframe;
  holoScene.setWireframe(next);
  el('btn-wireframe').classList.toggle('active', next);
});

el('btn-reset-holo').addEventListener('click', () => {
  if (!holoScene) return;
  holoScene.resetTransform();
  syncExplodeUI();
  document.querySelectorAll('[data-cam-preset]').forEach((b) => b.classList.remove('active'));
  showHoloToast('HOLOGRAM RESET');
});

el('btn-mac-gestures').addEventListener('click', () => {
  macGesturesEnabled = !macGesturesEnabled;
  if (vision) vision.setMacGesturesEnabled(macGesturesEnabled);
  el('btn-mac-gestures').textContent = macGesturesEnabled ? 'MAC GEST: ON' : 'MAC GEST: OFF';
  el('btn-mac-gestures').classList.toggle('active', macGesturesEnabled);
});

el('btn-start-job').addEventListener('click', () => {
  sendTextCommand('Start that print job');
});

// Draggable Holodesk floating windows
function makeDockDraggable(dock) {
  if (!dock) return;
  const handle = dock.querySelector('.holo-panel-title');
  if (!handle) return;
  handle.style.cursor = 'grab';
  let dragging = false;
  let offset = { x: 0, y: 0 };
  handle.addEventListener('pointerdown', (e) => {
    dragging = true;
    handle.style.cursor = 'grabbing';
    const rect = dock.getBoundingClientRect();
    offset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    dock.style.right = 'auto';
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    dock.style.left = `${Math.max(8, Math.min(window.innerWidth - dock.offsetWidth - 8, e.clientX - offset.x))}px`;
    dock.style.top = `${Math.max(8, Math.min(window.innerHeight - 100, e.clientY - 48 - offset.y))}px`;
  });
  window.addEventListener('pointerup', () => {
    if (dragging) {
      dragging = false;
      handle.style.cursor = 'grab';
    }
  });
}
// AI / ML Engineering Lab integration
async function loadNeuralGestureModel() {
  try {
    const res = await fetch('/api/ml/gesture/model');
    const data = await res.json();
    if (data?.model) {
      if (vision) vision.setNeuralModel(data.model);
      const out = el('gesture-ml-output');
      if (out) {
        out.textContent = JSON.stringify({ metrics: data.model.metrics, recorded_counts: data.recorded_counts }, null, 2);
      }
    }
  } catch {}
}

async function refreshRagStats() {
  try {
    const res = await fetch('/api/memory/stats');
    const st = await res.json();
    const m = el('rag-stats');
    if (m) {
      m.textContent = `Episodes: ${st.episodes} | Doc Chunks: ${st.doc_chunks} (${st.indexed_files} files) | Embedder: ${st.embedding_backend}`;
    }
  } catch {}
}

async function loadCustomSigils() {
  try {
    const res = await fetch('/api/ml/sigil/templates');
    const data = await res.json();
    if (vision && data?.custom) vision.setCustomSigils(data.custom);
  } catch {}
}

let voiceIdState = { owner_name: 'Priyanshu', enrolled: false, sample_count: 0, voice_lock_enabled: true };

function syncVoiceIdUI(st) {
  if (!st) return;
  voiceIdState = { ...voiceIdState, ...st };
  const owner = String(voiceIdState.owner_name || 'Priyanshu').toUpperCase();
  const pv = el('pill-voice-id');
  if (pv) {
    if (voiceIdState.active_lock) {
      pv.textContent = `VOICE ID: ${owner} (LOCKED)`;
      pv.classList.add('ok');
      pv.classList.remove('warn');
    } else if (!voiceIdState.enrolled) {
      pv.textContent = `VOICE ID: ENROLL ${owner}`;
      pv.classList.remove('ok');
      pv.classList.add('warn');
    } else {
      pv.textContent = `VOICE LOCK: OFF`;
      pv.classList.remove('ok');
      pv.classList.remove('warn');
    }
  }
  const vs = el('voice-id-status');
  if (vs) {
    const pitchInfo = voiceIdState.owner_f0_hz ? ` • Baseline Pitch: ${voiceIdState.owner_f0_hz} Hz` : '';
    vs.textContent = `Owner: ${voiceIdState.owner_name || 'Priyanshu'} | Samples: ${voiceIdState.sample_count || 0} | Lock: ${voiceIdState.active_lock ? 'ARMED (OWNER ONLY)' : voiceIdState.enrolled ? 'PAUSED' : 'NEEDS >= 2 SAMPLES'}${pitchInfo}`;
  }
  const tb = el('btn-voice-toggle');
  if (tb) {
    tb.textContent = voiceIdState.voice_lock_enabled ? 'LOCK: ON' : 'LOCK: OFF';
    tb.classList.toggle('active', Boolean(voiceIdState.voice_lock_enabled));
  }
}

async function refreshVoiceIdStatus() {
  try {
    const res = await fetch('/api/ml/voice/status');
    syncVoiceIdUI(await res.json());
  } catch {}
}

if (!IS_ISLAND_VIEW) {
  document.querySelectorAll('.holo-dock').forEach(makeDockDraggable);
  loadNeuralGestureModel();
  loadCustomSigils();
  refreshRagStats();
  refreshVoiceIdStatus();
  updateSigilPreview();
}

function syncAppsContextUI(summary, permissions = []) {
  const pill = el('pill-apps');
  if (!pill || !summary || typeof summary !== 'object') return;
  const cnt = Number(summary.open_apps_count || 0);
  const tabs = Number(summary.browser_tabs_count || 0);
  const label = tabs > 0 ? `APPS: ${cnt} (${tabs}T)` : `APPS: ${cnt} LINKED`;
  pill.textContent = label;
  pill.classList.toggle('ok', cnt > 0);
  const names = Array.isArray(summary.open_app_names) ? summary.open_app_names.join(', ') : '';
  const permsStr = Array.isArray(permissions) && permissions.length ? ` | Needs: ${permissions[0]}` : '';
  pill.title = `Connected Mac Apps: ${names || 'Scanning...'}${permsStr} (Click to deep-sync)`;
  const foot = el('center-foot-telemetry');
  const activeExt = summary.front_external_app || el('app-val')?.textContent || 'Workspace';
  if (foot) {
    foot.textContent = `UPLINK: NOMINAL • APPS: ${cnt} (${activeExt}) • HARP + NEURO BRAIN + AUTONOMOUS SOLVE`;
  }
}

function syncPetRestorePill(petState) {
  const pill = el('btn-pet-restore');
  if (!pill || !petState) return;
  const shouldShow = !petState.enabled || Boolean(petState.floating);
  pill.classList.toggle('hidden', !shouldShow);
  pill.textContent = !petState.enabled
    ? `SHOW ${petState.name || 'SPARK'}`
    : `DOCK ${petState.name || 'SPARK'}`;
}

if (!IS_ISLAND_VIEW) {
  deskPet = createJarvisPet({
    mode: 'hud',
    mountEl: document.body,
    onSaveState: async (patch) => {
      try {
        const res = await fetch('/api/pet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.pet) syncPetRestorePill(data.pet);
        }
      } catch {}
    },
    onQuickAsk: () => {
      setMode('main');
      const inp = el('cmd-input');
      if (inp) {
        inp.focus();
        inp.select();
      }
    },
    onToggleFloat: (nextFloat) => {
      if (window.jarvisDesktop?.setPetFloating) {
        window.jarvisDesktop.setPetFloating(Boolean(nextFloat));
      }
    },
  });
  const restoreBtn = el('btn-pet-restore');
  if (restoreBtn) {
    restoreBtn.addEventListener('click', async () => {
      try {
        await fetch('/api/pet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, floating: false, action: 'wave' }),
        });
      } catch {}
      if (window.jarvisDesktop?.setPetFloating) window.jarvisDesktop.setPetFloating(false);
    });
  }
}

if (!IS_ISLAND_VIEW) {
  setInterval(() => {
    if (currentMode !== 'holodesk' || !holoScene) return;
    const poseEl = el('holo-reticle-pose');
    if (poseEl) {
      const yaw = (((holoScene.rootGroup.rotation.y * 180) / Math.PI) % 360).toFixed(1);
      const pitch = (((holoScene.rootGroup.rotation.x * 180) / Math.PI) % 360).toFixed(1);
      const scale = (holoScene.rootGroup.scale.x || 1).toFixed(2);
      poseEl.textContent = `YAW: ${yaw}° • PITCH: ${pitch}° • SCALE: ${scale}x`;
    }
    if (holoScene.modelId === 'neuro' && !vision?.running) {
      const t = performance.now();
      lastNeuroTelemetry = {
        ...lastNeuroTelemetry,
        eyeMetrics: {
          ...lastNeuroTelemetry.eyeMetrics,
          pupilL: Number((5.38 + Math.sin(t * 0.002) * 0.06).toFixed(2)),
          pupilR: Number((5.41 + Math.cos(t * 0.002) * 0.06).toFixed(2)),
          gazeX: Number((0.55 + Math.sin(t * 0.0011) * 0.05).toFixed(2)),
          gazeY: Number((0.58 + Math.cos(t * 0.0008) * 0.04).toFixed(2)),
        },
        nowMs: t,
      };
      renderNeuroPanelState(lastNeuroTelemetry);
    }
  }, 160);
}

async function connectAllAppsInteractive() {
  const pill = el('pill-apps');
  if (pill) pill.textContent = 'APPS: SYNCING...';
  try {
    const res = await fetch('/api/apps/connect', { method: 'POST' });
    const data = await res.json();
    if (data.summary) syncAppsContextUI(data.summary, data.permissions_needed);
    const names = (data.summary?.open_app_names || []).slice(0, 7).join(', ') || 'None';
    const perms = data.permissions_needed || [];
    const extra = perms.length ? ` Permission hint: ${perms[0]}` : '';
    appendMessage('jarvis', `Connected to ${data.summary?.open_apps_count || 0} open apps (${names}). Active: ${data.front_external_app || 'Mac'}.${extra}`, 'APPS BRIDGE');
  } catch (err) {
    if (pill) pill.textContent = 'APPS: ERR';
  }
}

el('pill-apps')?.addEventListener('click', connectAllAppsInteractive);

el('pill-voice-id')?.addEventListener('click', () => {
  activateModalTab('ml', 'ml-voice');
  el('ml-lab-modal')?.classList.remove('hidden');
  refreshRagStats();
  refreshVoiceIdStatus();
  loadNeuralGestureModel();
});

el('btn-ml-lab')?.addEventListener('click', () => {
  el('ml-lab-modal')?.classList.remove('hidden');
  refreshRagStats();
  refreshVoiceIdStatus();
  loadNeuralGestureModel();
});

el('btn-voice-enroll')?.addEventListener('click', async () => {
  const out = el('voice-id-output');
  const btn = el('btn-voice-enroll');
  if (out) out.textContent = 'Listening for 3.2s... Speak naturally now, Priyanshu!';
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/ml/voice/enroll', { method: 'POST' });
    const data = await r.json();
    if (data.status) syncVoiceIdUI(data.status);
    if (out) out.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    if (out) out.textContent = `Enrollment error: ${err}`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

el('btn-voice-test')?.addEventListener('click', async () => {
  const out = el('voice-id-output');
  if (out) out.textContent = 'Listening 2.6s to verify speaker... Speak now!';
  try {
    const r = await fetch('/api/ml/voice/verify', { method: 'POST' });
    const data = await r.json();
    if (out) out.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    if (out) out.textContent = `Verify error: ${err}`;
  }
});

el('btn-voice-toggle')?.addEventListener('click', async () => {
  const r = await fetch('/api/ml/voice/toggle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !voiceIdState.voice_lock_enabled }),
  });
  syncVoiceIdUI(await r.json());
});

el('btn-voice-reset')?.addEventListener('click', async () => {
  const r = await fetch('/api/ml/voice/reset', { method: 'POST' });
  const data = await r.json();
  syncVoiceIdUI(data);
  const out = el('voice-id-output');
  if (out) out.textContent = 'Voiceprint cleared. Capture 2-3 new samples to re-lock.';
});

el('btn-ml-close')?.addEventListener('click', () => {
  el('ml-lab-modal')?.classList.add('hidden');
});

el('btn-rag-index')?.addEventListener('click', async () => {
  const pathVal = el('input-rag-path')?.value?.trim() || '.';
  el('rag-output').textContent = 'Indexing...';
  const r = await fetch('/api/memory/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: pathVal }),
  });
  el('rag-output').textContent = JSON.stringify(await r.json(), null, 2);
  refreshRagStats();
});

el('btn-mem-save')?.addEventListener('click', async () => {
  const txt = el('input-mem-fact')?.value?.trim();
  if (!txt) return;
  const r = await fetch('/api/memory/remember', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: txt, kind: 'fact' }),
  });
  el('input-mem-fact').value = '';
  el('rag-output').textContent = JSON.stringify(await r.json(), null, 2);
  refreshRagStats();
});

el('btn-mem-search')?.addEventListener('click', async () => {
  const q = el('input-mem-search')?.value?.trim();
  if (!q) return;
  const r = await fetch('/api/memory/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, top_k: 4, scope: 'all' }),
  });
  el('rag-output').textContent = JSON.stringify(await r.json(), null, 2);
});

el('btn-record-sample')?.addEventListener('click', async () => {
  const lm = vision?.getLastLandmarks();
  if (!lm) {
    el('gesture-ml-output').textContent = 'No live hand detected. Enable Holodesk camera and show your hand.';
    return;
  }
  const label = el('select-gesture-label')?.value || 'open_palm';
  const r = await fetch('/api/ml/gesture/record', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, landmarks: lm }),
  });
  el('gesture-ml-output').textContent = JSON.stringify(await r.json(), null, 2);
});

el('btn-train-gesture')?.addEventListener('click', async () => {
  el('gesture-ml-output').textContent = 'Training PyTorch GestureMLP...';
  const r = await fetch('/api/ml/gesture/train', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ epochs: 45, bootstrap_per_class: 40 }),
  });
  el('gesture-ml-output').textContent = JSON.stringify(await r.json(), null, 2);
  loadNeuralGestureModel();
});

el('btn-run-evals')?.addEventListener('click', async () => {
  el('evals-output').textContent = 'Running AI/ML Evaluation Suite...';
  const r = await fetch('/api/evals', { method: 'POST' });
  el('evals-output').textContent = JSON.stringify(await r.json(), null, 2);
});

// Earth Command Center & Real-Life Productivity Hub Controls
function renderTimersUI(timers) {
  const pill = el('hud-timer-pill');
  const out = el('life-timers-out');
  const list = Array.isArray(timers) ? timers : [];
  if (pill) {
    if (list.length > 0) {
      const lead = list[0];
      pill.textContent = `⏱ ${lead.remaining_text} ${lead.label.slice(0, 12)}`;
      pill.classList.remove('hidden');
      pill.classList.add('ok');
    } else {
      pill.classList.add('hidden');
    }
  }
  if (out) {
    out.textContent = list.length
      ? list.map((t) => `[${t.kind.toUpperCase()}] ${t.label} — ${t.remaining_text} (${t.progress}%)`).join('\n')
      : 'No active timers.';
  }
}

function renderLifeOS(data) {
  if (!data || IS_ISLAND_VIEW) return;
  const stats = data.stats || {};
  const sBar = el('life-stats-bar');
  if (sBar) {
    sBar.textContent = `Focus today: ${stats.focus_minutes_today || 0}m • Done: ${stats.done_tasks_today || 0} • Pending: ${stats.pending_tasks || 0} • Habits: ${stats.habits_done_today || 0}/${stats.habits_total || 0}`;
  }
  const tList = el('life-tasks-list');
  if (tList) {
    tList.innerHTML = '';
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];
    if (!tasks.length) {
      tList.textContent = 'No pending tasks yet.';
    } else {
      tasks.slice(0, 8).forEach((t) => {
        const row = document.createElement('div');
        row.className = `life-row${t.priority === 'high' ? ' high' : ''}`;
        const title = document.createElement('span');
        title.className = 'life-row-title';
        title.textContent = `${t.priority === 'high' ? '★ ' : ''}${t.title}`;
        const btn = document.createElement('button');
        btn.className = 'hud-btn mini accent';
        btn.textContent = 'DONE';
        btn.addEventListener('click', async () => {
          const r = await fetch('/api/life/tasks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'complete', task_id: t.id }),
          });
          const d = await r.json();
          if (d.overview) renderLifeOS(d.overview);
        });
        row.appendChild(title);
        row.appendChild(btn);
        tList.appendChild(row);
      });
    }
  }
  const hList = el('life-habits-list');
  if (hList) {
    hList.innerHTML = '';
    const habits = Array.isArray(data.habits) ? data.habits : [];
    if (!habits.length) {
      hList.textContent = 'No daily habits tracked yet.';
    } else {
      habits.forEach((h) => {
        const chip = document.createElement('button');
        chip.className = `life-habit-chip${h.done_today ? ' done' : ''}`;
        chip.textContent = `${h.done_today ? '✓ ' : ''}${h.name} (${h.streak || 0}d)`;
        chip.addEventListener('click', async () => {
          const r = await fetch('/api/life/habits', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'checkin', habit_id: h.id }),
          });
          const d = await r.json();
          if (d.overview) renderLifeOS(d.overview);
        });
        hList.appendChild(chip);
      });
    }
  }
  const jOut = el('life-journal-out');
  if (jOut) {
    const entries = Array.isArray(data.journal) ? data.journal : [];
    jOut.textContent = entries.length
      ? entries.slice(0, 5).map((e) => `[${String(e.kind || 'note').toUpperCase()}] ${e.text}`).join('\n')
      : 'No journal entries yet.';
  }
}

async function refreshProductivityHub() {
  try {
    const [res, lRes] = await Promise.all([
      fetch('/api/productivity/overview'),
      fetch('/api/life/overview'),
    ]);
    const data = await res.json();
    renderTimersUI(data.timers || []);
    const clipOut = el('clipboard-output');
    if (clipOut) {
      const clips = data.clipboard || [];
      clipOut.textContent = clips.length
        ? clips.map((c, idx) => `${idx + 1}. [${c.ts}] ${c.preview} (${c.chars} chars)`).join('\n')
        : 'Clipboard ring empty (secrets are automatically skipped).';
    }
    if (lRes.ok) renderLifeOS(await lRes.json());
  } catch {}
}

el('btn-earth')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: currentMode === 'earth' ? 'main' : 'earth' }),
  });
});

el('btn-earth-exit')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'main' }),
  });
});

el('global-monitor-card')?.addEventListener('click', () => {
  fetch('/api/hud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'earth' }),
  });
});

el('btn-earth-blueprint')?.addEventListener('click', () => earthCenter?.setLayerMode('blueprint'));
el('btn-earth-satellite')?.addEventListener('click', () => earthCenter?.setLayerMode('satellite'));
el('btn-earth-quakes')?.addEventListener('click', () => {
  if (!earthCenter) return;
  const next = !earthCenter.showQuakes;
  earthCenter.setToggle('quakes', next);
  el('btn-earth-quakes')?.classList.toggle('active', next);
});
el('btn-earth-flights')?.addEventListener('click', () => {
  if (!earthCenter) return;
  const next = !earthCenter.showFlights;
  earthCenter.setToggle('flights', next);
  el('btn-earth-flights')?.classList.toggle('active', next);
  if (next) earthCenter.refreshFeeds(true);
});
el('btn-earth-sats')?.addEventListener('click', () => {
  if (!earthCenter) return;
  const next = !earthCenter.showSats;
  earthCenter.setToggle('sats', next);
  el('btn-earth-sats')?.classList.toggle('active', next);
});
el('btn-earth-zoom-in')?.addEventListener('click', () => earthCenter?.zoomBy(0.55));
el('btn-earth-zoom-out')?.addEventListener('click', () => earthCenter?.zoomBy(1.75));
el('btn-earth-reset')?.addEventListener('click', () => earthCenter?.resetView());

document.querySelectorAll('[data-fly]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const q = btn.dataset.fly;
    if (!q || !earthCenter) return;
    const res = await fetch(`/api/earth/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => null);
    if (res?.place) earthCenter.flyTo(res.place.lat, res.place.lon, res.place.alt || 1600, res.place.name);
  });
});

el('earth-search-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = el('earth-search-input');
  const q = inp?.value?.trim();
  if (!q || !earthCenter) return;
  const res = await fetch(`/api/earth/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => null);
  if (res?.place) {
    earthCenter.flyTo(res.place.lat, res.place.lon, res.place.alt || 1600, res.place.name);
    if (inp) inp.value = '';
  } else if (el('earth-hover-readout')) {
    el('earth-hover-readout').textContent = `Could not resolve location "${q}".`;
  }
});

function activateModalTab(group, targetId) {
  const tabBar = document.querySelector(`.ml-tabs[data-tab-group="${group}"]`);
  if (!tabBar) return;
  const modal = tabBar.closest('.ml-dialog');
  tabBar.querySelectorAll('.ml-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tabTarget === targetId);
  });
  modal?.querySelectorAll('.ml-tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === targetId);
  });
}

document.querySelectorAll('.ml-tabs .ml-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const group = btn.closest('.ml-tabs')?.dataset.tabGroup;
    if (group && btn.dataset.tabTarget) activateModalTab(group, btn.dataset.tabTarget);
  });
});

const openLifeHub = () => {
  el('life-hub-modal')?.classList.remove('hidden');
  refreshProductivityHub();
};
el('btn-life-hub')?.addEventListener('click', openLifeHub);
el('hud-timer-pill')?.addEventListener('click', openLifeHub);
el('btn-life-close')?.addEventListener('click', () => el('life-hub-modal')?.classList.add('hidden'));

document.querySelectorAll('[data-quick-timer]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const mins = Number(btn.dataset.quickTimer || 5);
    const label = btn.dataset.timerLabel || 'Focus Timer';
    const r = await fetch('/api/productivity/timer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start', seconds: mins * 60, label, kind: mins >= 20 ? 'pomodoro' : 'timer' }),
    });
    const d = await r.json();
    renderTimersUI(d.timers || []);
  });
});

el('btn-timer-start')?.addEventListener('click', async () => {
  const mins = Math.max(1, Number(el('input-timer-mins')?.value || 15));
  const label = el('input-timer-label')?.value?.trim() || `${mins}m Focus Timer`;
  const r = await fetch('/api/productivity/timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start', seconds: mins * 60, label, kind: mins >= 20 ? 'pomodoro' : 'timer' }),
  });
  const d = await r.json();
  renderTimersUI(d.timers || []);
});

el('btn-timer-cancel-all')?.addEventListener('click', async () => {
  const r = await fetch('/api/productivity/timer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'cancel', target: 'all' }),
  });
  const d = await r.json();
  renderTimersUI(d.timers || []);
});

document.querySelectorAll('[data-routine]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const routine = btn.dataset.routine;
    if (!routine) return;
    el('life-timers-out').textContent = `Running ${routine}...`;
    const r = await fetch('/api/productivity/routine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routine }),
    });
    const d = await r.json();
    if (d.reply) appendMessage('jarvis', d.reply, `ROUTINE • ${routine.toUpperCase()}`);
    if (routine === 'earth_watch') el('life-hub-modal')?.classList.add('hidden');
    refreshProductivityHub();
  });
});

el('btn-pim-save')?.addEventListener('click', async () => {
  const kind = el('select-pim-kind')?.value || 'reminder';
  const title = el('input-pim-title')?.value?.trim();
  const mins = Number(el('input-pim-mins')?.value || 60);
  const body = el('input-pim-body')?.value?.trim() || '';
  if (!title) return;
  el('pim-output').textContent = 'Writing to macOS app...';
  const r = await fetch('/api/productivity/pim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, title, body, minutes_from_now: mins > 0 ? mins : undefined }),
  });
  el('pim-output').textContent = JSON.stringify(await r.json(), null, 2);
});

el('btn-arxiv-search')?.addEventListener('click', async () => {
  const q = el('input-arxiv-query')?.value?.trim() || 'multimodal agents';
  el('arxiv-output').textContent = `Searching ArXiv for "${q}"...`;
  const r = await fetch(`/api/productivity/arxiv?q=${encodeURIComponent(q)}&max_results=4`);
  const d = await r.json();
  if (d.ok && Array.isArray(d.papers) && d.papers.length) {
    el('arxiv-output').textContent = d.papers.map((p, i) => `${i + 1}. ${p.title} (${p.published})\n   ${p.url}`).join('\n\n');
  } else {
    el('arxiv-output').textContent = JSON.stringify(d, null, 2);
  }
});

el('btn-clip-refresh')?.addEventListener('click', refreshProductivityHub);
el('btn-clip-summarize')?.addEventListener('click', () => {
  el('life-hub-modal')?.classList.add('hidden');
  sendTextCommand('Read and summarize the key point of my current clipboard concisely.');
});
el('btn-fx-quick')?.addEventListener('click', () => {
  el('life-hub-modal')?.classList.add('hidden');
  sendTextCommand('Convert 1 USD to INR');
});

el('btn-news-quick')?.addEventListener('click', async () => {
  activateModalTab('life', 'life-explore');
  const out = el('arxiv-output');
  if (out) out.textContent = 'Pulling latest global tech & AI headlines...';
  try {
    const r = await fetch('/api/productivity/news?limit=5');
    const d = await r.json();
    if (d.ok && Array.isArray(d.stories) && d.stories.length) {
      if (out) {
        out.textContent = d.stories
          .map((s, i) => `${i + 1}. ${s.title} (${s.points} pts, ${s.comments} comments)\n   ${s.url}`)
          .join('\n\n');
      }
    } else if (out) {
      out.textContent = JSON.stringify(d, null, 2);
    }
  } catch (err) {
    if (out) out.textContent = `News lookup error: ${err}`;
  }
});

el('pill-tts')?.addEventListener('click', async () => {
  const idx = VOICE_ORDER.indexOf(activeVoiceId);
  const next = VOICE_ORDER[(idx + 1) % VOICE_ORDER.length];
  const r = await fetch('/api/voice/persona', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice_id: next }),
  });
  const d = await r.json();
  if (d.ok) {
    syncVoicePill(d.tts_voice);
    showHoloToast(`VOICE: ${VOICE_SHORT_LABELS[d.tts_voice] || d.label}`);
  }
});

el('pill-pulse')?.addEventListener('click', async () => {
  const r = await fetch('/api/companion/toggle', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !proactiveAlertsEnabled }),
  });
  const d = await r.json();
  if (d.ok) {
    syncPulsePill(d.proactive_alerts);
    showHoloToast(d.proactive_alerts ? 'AMBIENT PULSE ON' : 'AMBIENT PULSE PAUSED');
  }
});

el('pill-docker')?.addEventListener('click', async () => {
  const pd = el('pill-docker');
  if (pd) pd.textContent = 'SBX: TESTING...';
  try {
    const [stRes, tstRes] = await Promise.all([
      fetch('/api/docker/status?refresh=true'),
      fetch('/api/docker/sandbox/test', { method: 'POST' }),
    ]);
    const st = await stRes.json();
    const tst = await tstRes.json();
    syncDockerPill(st);
    const names = (st.containers || []).map((c) => c.name).slice(0, 5).join(', ') || 'none';
    const msg = tst.ok
      ? `Docker Sandbox verified (UID 65534, read-only root, network=none; Python ${tst.python_ms}ms, Node ${tst.node_ms}ms). Running containers (${st.containers_running || 0}): ${names}.`
      : `Docker Sandbox probe unavailable (${tst.error || 'failed'}). Active fallback: AST local sandbox.`;
    appendMessage('jarvis', msg, 'DOCKER SANDBOX');
    showHoloToast(tst.ok ? 'DOCKER SANDBOX OK' : 'FALLBACK: AST');
  } catch (err) {
    if (pd) pd.textContent = 'SBX: ERR';
  }
});

el('btn-task-add')?.addEventListener('click', async () => {
  const inp = el('input-task-title');
  const title = inp?.value?.trim();
  if (!title) return;
  const priority = el('select-task-prio')?.value || 'normal';
  const r = await fetch('/api/life/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', title, priority }),
  });
  const d = await r.json();
  if (inp) inp.value = '';
  if (d.overview) renderLifeOS(d.overview);
});

el('btn-habit-add')?.addEventListener('click', async () => {
  const inp = el('input-habit-name');
  const name = inp?.value?.trim();
  if (!name) return;
  const r = await fetch('/api/life/habits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'add', name }),
  });
  const d = await r.json();
  if (inp) inp.value = '';
  if (d.overview) renderLifeOS(d.overview);
});

el('btn-journal-add')?.addEventListener('click', async () => {
  const inp = el('input-journal-text');
  const text = inp?.value?.trim();
  if (!text) return;
  const kind = el('select-journal-kind')?.value || 'win';
  const r = await fetch('/api/life/journal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, text }),
  });
  const d = await r.json();
  if (inp) inp.value = '';
  if (d.overview) renderLifeOS(d.overview);
});
