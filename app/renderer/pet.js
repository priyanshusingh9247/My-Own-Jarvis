// J.A.R.V.I.S. Desk Robot Companion ("SPARK") — Shared Interactive Module
// Original SVG artwork + state machine + patrol physics + options menu + snow FX

const OUTFITS = [
  ['winter', 'BEANIE'],
  ['antenna', 'ANT'],
  ['headset', 'HEAD'],
  ['cap', 'CAP'],
  ['halo', 'HALO'],
];

const SIZES = [
  ['s', 'S'],
  ['m', 'M'],
  ['l', 'L'],
];

const DEFAULT_PET_STATE = {
  enabled: true,
  floating: false,
  name: 'SPARK',
  outfit: 'winter',
  size: 'm',
  roam: true,
  snow: false,
};

function createSvgRobot() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 84 96');
  svg.setAttribute('class', 'pet-svg');
  svg.setAttribute('aria-hidden', 'true');

  // Safe static SVG structure (zero user-supplied markup)
  svg.innerHTML = `
    <defs>
      <linearGradient id="petShellGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#F8FAFC" />
        <stop offset="68%" stop-color="#E2E8F0" />
        <stop offset="100%" stop-color="#CBD5E1" />
      </linearGradient>
      <linearGradient id="petEarGrad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#DCE3EE" />
        <stop offset="100%" stop-color="#94A3B8" />
      </linearGradient>
      <linearGradient id="petVisorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#17202E" />
        <stop offset="45%" stop-color="#0B0F17" />
        <stop offset="100%" stop-color="#06090F" />
      </linearGradient>
      <linearGradient id="petKnitGrad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#5EEAD4" />
        <stop offset="100%" stop-color="#2DD4BF" />
      </linearGradient>
    </defs>

    <!-- Ground contact shadow -->
    <ellipse class="pet-shadow" cx="42" cy="89.5" rx="18" ry="3.8" />

    <g class="pet-body-rig">
      <!-- Legs & capsule feet -->
      <g class="pet-leg-l">
        <rect x="30" y="75" width="9" height="11" rx="4.2" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2" />
        <ellipse cx="33.5" cy="86.5" rx="6.6" ry="3.2" fill="url(#petEarGrad)" stroke="#64748B" stroke-width="2" />
      </g>
      <g class="pet-leg-r">
        <rect x="45" y="75" width="9" height="11" rx="4.2" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2" />
        <ellipse cx="50.5" cy="86.5" rx="6.6" ry="3.2" fill="url(#petEarGrad)" stroke="#64748B" stroke-width="2" />
      </g>

      <!-- Stubby articulated arms -->
      <g class="pet-arm-l">
        <rect x="19" y="61.5" width="8.5" height="13" rx="4.2" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2" />
      </g>
      <g class="pet-arm-r">
        <rect x="56.5" y="61.5" width="8.5" height="13" rx="4.2" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2" />
      </g>

      <!-- Compact ceramic torso -->
      <rect x="26.5" y="59" width="31" height="19" rx="8.5" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2.2" />
      <rect x="31" y="61.2" width="12" height="3.2" rx="1.6" fill="rgba(255,255,255,0.68)" />
      <!-- Chest arc-core LED -->
      <circle cx="42" cy="69.5" r="4.1" fill="#0F172A" stroke="#64748B" stroke-width="1.2" />
      <circle class="pet-core-led" cx="42" cy="69.5" r="2.2" />

      <!-- Winter scarf accessory -->
      <g class="pet-outfit pet-outfit-winter">
        <rect x="26.5" y="57.5" width="31" height="6.2" rx="3.1" fill="url(#petKnitGrad)" stroke="#0F766E" stroke-width="1.6" />
        <path class="pet-scarf-tail" d="M47 62 L52.5 62 L54.5 73.5 Q51 75.2 47.2 73.5 Z" fill="url(#petKnitGrad)" stroke="#0F766E" stroke-width="1.5" stroke-linejoin="round" />
      </g>

      <!-- Head rig (tilts gently toward cursor) -->
      <g class="pet-head-rig">
        <!-- Listening pulse rings -->
        <circle class="pet-ear-ring" cx="12.5" cy="40.5" r="6" stroke-width="1.8" />
        <circle class="pet-ear-ring" cx="71.5" cy="40.5" r="6" stroke-width="1.8" />

        <!-- Metallic side ear pods -->
        <rect x="9.5" y="32" width="8.5" height="17" rx="4.2" fill="url(#petEarGrad)" stroke="#64748B" stroke-width="2.1" />
        <rect x="66" y="32" width="8.5" height="17" rx="4.2" fill="url(#petEarGrad)" stroke="#64748B" stroke-width="2.1" />

        <!-- Outer ceramic rounded head -->
        <rect x="16" y="19.5" width="52" height="41" rx="16.5" fill="url(#petShellGrad)" stroke="#64748B" stroke-width="2.4" />
        <path d="M26 23.2 Q42 20.6 58 23.2" stroke="rgba(255,255,255,0.85)" stroke-width="2.4" stroke-linecap="round" fill="none" />

        <!-- Recessed glossy dark visor -->
        <rect x="22" y="25.5" width="40" height="29" rx="11.5" fill="url(#petVisorGrad)" stroke="#334155" stroke-width="1.2" />
        <!-- Curved visor specular glint -->
        <path d="M46.5 29.2 Q54.5 29.6 57.2 36" stroke="rgba(255,255,255,0.34)" stroke-width="2.1" stroke-linecap="round" fill="none" />

        <!-- Eye pupil group (shifted by cursor tracking) -->
        <g class="pet-eyes-track">
          <!-- Idle pill eyes -->
          <g class="pet-expr pet-expr-idle">
            <rect class="pet-eye-glow" x="28.5" y="34" width="9" height="12" rx="4.2" />
            <rect class="pet-eye-glow" x="46.5" y="34" width="9" height="12" rx="4.2" />
            <rect x="30.3" y="35.6" width="2.5" height="3.2" rx="1.2" fill="rgba(255,255,255,0.72)" />
            <rect x="48.3" y="35.6" width="2.5" height="3.2" rx="1.2" fill="rgba(255,255,255,0.72)" />
          </g>
          <!-- Blink -->
          <g class="pet-expr pet-expr-blink">
            <rect class="pet-eye-glow" x="28" y="39.5" width="10" height="2.6" rx="1.3" />
            <rect class="pet-eye-glow" x="46" y="39.5" width="10" height="2.6" rx="1.3" />
          </g>
          <!-- Happy arched eyes -->
          <g class="pet-expr pet-expr-happy">
            <path class="pet-eye-stroke" d="M27.8 42.2 Q33 34.4 38.2 42.2" stroke-width="3.6" stroke-linecap="round" />
            <path class="pet-eye-stroke" d="M45.8 42.2 Q51 34.4 56.2 42.2" stroke-width="3.6" stroke-linecap="round" />
          </g>
          <!-- Love heart eyes -->
          <g class="pet-expr pet-expr-love">
            <path class="pet-eye-glow" d="M33 44.8 C27 40.5 26.8 34.2 31.4 34.2 C32.4 34.2 33 35.1 33 35.8 C33 35.1 33.6 34.2 34.6 34.2 C39.2 34.2 39 40.5 33 44.8 Z" />
            <path class="pet-eye-glow" d="M51 44.8 C45 40.5 44.8 34.2 49.4 34.2 C50.4 34.2 51 35.1 51 35.8 C51 35.1 51.6 34.2 52.6 34.2 C57.2 34.2 57 40.5 51 44.8 Z" />
          </g>
          <!-- Sleepy dashes -->
          <g class="pet-expr pet-expr-sleep">
            <path class="pet-eye-stroke" d="M28.2 40.2 Q33 43.4 37.8 40.2" stroke-width="2.6" stroke-linecap="round" />
            <path class="pet-eye-stroke" d="M46.2 40.2 Q51 43.4 55.8 40.2" stroke-width="2.6" stroke-linecap="round" />
          </g>
          <!-- Listening wide eyes + dots -->
          <g class="pet-expr pet-expr-listen">
            <circle class="pet-eye-glow" cx="33" cy="39.5" r="5.3" />
            <circle class="pet-eye-glow" cx="51" cy="39.5" r="5.3" />
            <circle cx="31.5" cy="37.8" r="1.8" fill="rgba(255,255,255,0.8)" />
            <circle cx="49.5" cy="37.8" r="1.8" fill="rgba(255,255,255,0.8)" />
          </g>
          <!-- Thinking scanning bar -->
          <g class="pet-expr pet-expr-think">
            <rect class="pet-eye-glow" x="29" y="34.5" width="8.4" height="5.5" rx="2.6" />
            <rect class="pet-eye-glow" x="46.6" y="34.5" width="8.4" height="5.5" rx="2.6" />
            <rect class="pet-scan-line pet-eye-glow" x="35" y="45.2" width="14" height="2.4" rx="1.2" />
          </g>
          <!-- Speaking eyes + waveform mouth -->
          <g class="pet-expr pet-expr-speak">
            <path class="pet-eye-stroke" d="M28.5 39.2 Q33 33.4 37.5 39.2" stroke-width="3.2" stroke-linecap="round" />
            <path class="pet-eye-stroke" d="M46.5 39.2 Q51 33.4 55.5 39.2" stroke-width="3.2" stroke-linecap="round" />
            <g class="pet-mouth-bars">
              <rect x="34.5" y="43.5" width="2.4" height="6" rx="1.2" />
              <rect x="38.8" y="42.5" width="2.4" height="7" rx="1.2" />
              <rect x="43.1" y="43" width="2.4" height="6.5" rx="1.2" />
              <rect x="47.4" y="44" width="2.4" height="5.5" rx="1.2" />
            </g>
          </g>
          <!-- Excited / dance sparkles -->
          <g class="pet-expr pet-expr-excited">
            <path class="pet-eye-glow" d="M33 32.5 L34.9 37.4 L39.8 39.3 L34.9 41.2 L33 46.1 L31.1 41.2 L26.2 39.3 L31.1 37.4 Z" />
            <path class="pet-eye-glow" d="M51 32.5 L52.9 37.4 L57.8 39.3 L52.9 41.2 L51 46.1 L49.1 41.2 L44.2 39.3 L49.1 37.4 Z" />
          </g>
          <!-- Dragged surprised eyes -->
          <g class="pet-expr pet-expr-drag">
            <circle class="pet-eye-stroke" cx="33" cy="39.5" r="4.6" stroke-width="2.6" />
            <circle class="pet-eye-stroke" cx="51" cy="39.5" r="4.6" stroke-width="2.6" />
            <circle class="pet-eye-glow" cx="33" cy="39.5" r="1.7" />
            <circle class="pet-eye-glow" cx="51" cy="39.5" r="1.7" />
          </g>
        </g>

        <!-- Headgear Outfit #1: Winter Knit Beanie + Pom-Pom (default) -->
        <g class="pet-outfit pet-outfit-winter">
          <path d="M27.5 21.5 Q42 6.8 56.5 21.5 Z" fill="url(#petKnitGrad)" stroke="#0F766E" stroke-width="1.8" stroke-linejoin="round" />
          <rect x="25.5" y="18.2" width="33" height="5.4" rx="2.7" fill="#5EEAD4" stroke="#0F766E" stroke-width="1.6" />
          <circle cx="42" cy="9.2" r="4.2" fill="#F8FAFC" stroke="#94A3B8" stroke-width="1.5" />
        </g>

        <!-- Headgear Outfit #2: Classic Antenna -->
        <g class="pet-outfit pet-outfit-antenna">
          <line x1="42" y1="19.5" x2="42" y2="9.5" stroke="#64748B" stroke-width="2.6" stroke-linecap="round" />
          <circle class="pet-antenna-orb" cx="42" cy="7.5" r="4.1" />
        </g>

        <!-- Headgear Outfit #3: Studio Headset + Mic Boom -->
        <g class="pet-outfit pet-outfit-headset">
          <path d="M13 36 Q13 11 42 11 Q71 11 71 36" fill="none" stroke="#334155" stroke-width="4.2" stroke-linecap="round" />
          <path d="M13 36 Q13 11 42 11 Q71 11 71 36" fill="none" class="pet-eye-stroke" stroke-width="1.6" stroke-linecap="round" />
          <path d="M14 44 Q18 55 32 54" fill="none" stroke="#334155" stroke-width="2.2" stroke-linecap="round" />
          <circle class="pet-antenna-orb" cx="32.5" cy="54" r="2.2" />
        </g>

        <!-- Headgear Outfit #4: Backwards Sporty Cap -->
        <g class="pet-outfit pet-outfit-cap">
          <path d="M23 22 Q42 7.5 61 22 Z" fill="#1E293B" stroke="#64748B" stroke-width="1.8" />
          <path d="M24 20.5 Q42 17 60 20.5" fill="none" class="pet-eye-stroke" stroke-width="2.2" />
          <path d="M53 19.5 L69 22 Q67 24.5 58 23.2 Z" fill="#334155" stroke="#64748B" stroke-width="1.5" stroke-linejoin="round" />
        </g>

        <!-- Headgear Outfit #5: Hologram Cyber Halo (no gold!) -->
        <g class="pet-outfit pet-outfit-halo">
          <ellipse class="pet-halo-ring pet-eye-stroke" cx="42" cy="11.5" rx="16.5" ry="4.2" stroke-width="2.6" />
        </g>
      </g>
    </g>
  `;
  return svg;
}

class MiniSnowField {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.running = false;
    this.rafId = 0;
    this.flakes = [];
    this.onResize = () => this.resize();
  }

  resize() {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.max(1, Math.floor(w * dpr));
    this.canvas.height = Math.max(1, Math.floor(h * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = w;
    this.h = h;
  }

  setEnabled(on) {
    if (on && !this.running) {
      this.running = true;
      this.canvas.classList.remove('hidden');
      this.resize();
      window.addEventListener('resize', this.onResize);
      if (!this.flakes.length) {
        const count = Math.min(48, Math.max(22, Math.floor(this.w / 32)));
        for (let i = 0; i < count; i++) {
          this.flakes.push({
            x: Math.random() * this.w,
            y: Math.random() * this.h,
            r: 1 + Math.random() * 2.1,
            vy: 0.45 + Math.random() * 0.85,
            vx: -0.25 + Math.random() * 0.5,
            a: 0.25 + Math.random() * 0.45,
          });
        }
      }
      const tick = () => {
        if (!this.running) return;
        this.ctx.clearRect(0, 0, this.w, this.h);
        for (const f of this.flakes) {
          f.y += f.vy;
          f.x += f.vx + Math.sin(f.y * 0.015) * 0.25;
          if (f.y > this.h + 4) { f.y = -4; f.x = Math.random() * this.w; }
          if (f.x < -4) f.x = this.w + 4;
          if (f.x > this.w + 4) f.x = -4;
          this.ctx.fillStyle = `rgba(226, 240, 255, ${f.a.toFixed(2)})`;
          this.ctx.beginPath();
          this.ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          this.ctx.fill();
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } else if (!on && this.running) {
      this.running = false;
      cancelAnimationFrame(this.rafId);
      window.removeEventListener('resize', this.onResize);
      this.ctx.clearRect(0, 0, this.w || 1, this.h || 1);
      this.canvas.classList.add('hidden');
    }
  }
}

export function createJarvisPet({
  mode = 'hud', // 'hud' | 'floating'
  mountEl = document.body,
  ownerName = 'Priyanshu',
  initialState = {},
  onSaveState = async () => {},
  onQuickAsk = () => {},
  onToggleFloat = null,
  onInteractiveChange = null,
  onDragMoveWindow = null,
  onRoamStepWindow = null,
  getFloatBounds = null,
} = {}) {
  const isFloat = mode === 'floating';
  let ownerLabel = String(ownerName || 'Boss').slice(0, 24);
  const state = { ...DEFAULT_PET_STATE, ...initialState };
  let jarvisState = 'idle'; // 'idle' | 'listening' | 'thinking' | 'speaking'
  let actionState = ''; // '' | 'wave' | 'dance' | 'pat' | 'jump' | 'nap'
  let actionTimer = 0;
  let bubbleTimer = 0;
  let napLoopTimer = 0;
  let blinkTimer = 0;
  let mood = 88;
  let menuOpen = false;
  let hovering = false;
  let dragging = false;
  let dragMoved = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginLeft = 0;
  let dragOriginBottom = 6;
  let posX = 48;
  let posDir = 1;
  let roamPausedUntil = 0;
  let lastFrame = performance.now();
  let lastBlink = false;
  let lastNotifyInteractive = null;

  // Build snow canvas (HUD or standalone desktop only if enabled)
  const snowCanvas = document.createElement('canvas');
  snowCanvas.className = 'pet-snow-canvas hidden';
  if (!isFloat) mountEl.appendChild(snowCanvas);
  const snowField = !isFloat ? new MiniSnowField(snowCanvas) : null;

  // Outer transparent layer
  const layer = document.createElement('div');
  layer.className = 'jarvis-pet-layer';
  layer.id = isFloat ? 'floating-pet-layer' : 'hud-pet-layer';
  mountEl.appendChild(layer);

  // Interactive pet unit
  const unit = document.createElement('div');
  unit.className = isFloat ? 'pet-unit floating-host' : 'pet-unit';
  unit.setAttribute('role', 'button');
  unit.setAttribute('tabindex', '0');
  unit.setAttribute('data-state', 'idle');
  unit.setAttribute('data-expr', 'idle');
  unit.setAttribute('data-outfit', state.outfit);
  unit.setAttribute('data-size', state.size);
  unit.setAttribute('aria-label', `${state.name} the desk robot. Press Enter for options.`);
  layer.appendChild(unit);

  const fxLayer = document.createElement('div');
  fxLayer.className = 'pet-fx-layer';
  unit.appendChild(fxLayer);

  const bubble = document.createElement('div');
  bubble.className = 'pet-bubble';
  unit.appendChild(bubble);

  const flip = document.createElement('div');
  flip.className = 'pet-flip';
  const svg = createSvgRobot();
  flip.appendChild(svg);
  unit.appendChild(flip);

  const eyesTrack = svg.querySelector('.pet-eyes-track');
  const headRig = svg.querySelector('.pet-head-rig');

  // Options menu popover (built with safe DOM methods — zero raw HTML interpolation of state)
  const menu = document.createElement('div');
  menu.className = 'pet-menu hidden';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Desk robot options');
  unit.appendChild(menu);

  const mkEl = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const head = mkEl('div', 'pet-menu-head');
  const titleWrap = mkEl('div', 'pet-menu-title-wrap');
  const nameTitle = mkEl('div', 'pet-menu-name', state.name);
  const statusLbl = mkEl('div', 'pet-menu-status', 'IDLE • ROAMING');
  titleWrap.append(nameTitle, statusLbl);
  const closeBtn = mkEl('button', 'pet-menu-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = 'Close options';
  head.append(titleWrap, closeBtn);

  const moodRow = mkEl('div', 'pet-mood-row');
  const moodLbl = mkEl('span', 'pet-mood-label', `MOOD ${mood}%`);
  const moodTrack = mkEl('div', 'pet-mood-track');
  const moodFill = mkEl('div', 'pet-mood-fill');
  moodTrack.appendChild(moodFill);
  moodRow.append(moodLbl, moodTrack);

  const actionGrid = mkEl('div', 'pet-action-grid');
  const btnPat = mkEl('button', 'pet-btn', 'PAT');
  const btnWave = mkEl('button', 'pet-btn', 'WAVE');
  const btnDance = mkEl('button', 'pet-btn', 'DANCE');
  const btnNap = mkEl('button', 'pet-btn', 'NAP');
  const btnAsk = mkEl('button', 'pet-btn', 'ASK');
  const btnFloat = mkEl('button', 'pet-btn', isFloat ? 'DOCK' : 'FLOAT');
  for (const b of [btnPat, btnWave, btnDance, btnNap, btnAsk, btnFloat]) b.type = 'button';
  actionGrid.append(btnPat, btnWave, btnDance, btnNap, btnAsk, btnFloat);

  const walkRow = mkEl('div', 'pet-row');
  walkRow.appendChild(mkEl('span', 'pet-row-lbl', 'WALK'));
  const walkSeg = mkEl('div', 'pet-seg');
  const btnRoamOn = mkEl('button', 'pet-btn', 'ROAM');
  const btnRoamOff = mkEl('button', 'pet-btn', 'STAY');
  const btnSnow = mkEl('button', 'pet-btn', 'SNOW');
  for (const b of [btnRoamOn, btnRoamOff, btnSnow]) b.type = 'button';
  walkSeg.append(btnRoamOn, btnRoamOff, btnSnow);
  walkRow.appendChild(walkSeg);

  const outfitRow = mkEl('div', 'pet-row');
  outfitRow.appendChild(mkEl('span', 'pet-row-lbl', 'GEAR'));
  const outfitSeg = mkEl('div', 'pet-seg');
  const outfitBtns = new Map();
  for (const [key, lbl] of OUTFITS) {
    const b = mkEl('button', 'pet-btn', lbl);
    b.type = 'button';
    b.dataset.outfitKey = key;
    b.addEventListener('click', () => patchState({ outfit: key }));
    outfitSeg.appendChild(b);
    outfitBtns.set(key, b);
  }
  outfitRow.appendChild(outfitSeg);

  const sizeRow = mkEl('div', 'pet-row');
  sizeRow.appendChild(mkEl('span', 'pet-row-lbl', 'SIZE'));
  const sizeSeg = mkEl('div', 'pet-seg');
  const sizeBtns = new Map();
  for (const [key, lbl] of SIZES) {
    const b = mkEl('button', 'pet-btn', lbl);
    b.type = 'button';
    b.dataset.sizeKey = key;
    b.addEventListener('click', () => patchState({ size: key }));
    sizeSeg.appendChild(b);
    sizeBtns.set(key, b);
  }
  sizeRow.appendChild(sizeSeg);

  const nameForm = mkEl('form', 'pet-name-form');
  const nameInput = mkEl('input', 'pet-name-input');
  nameInput.type = 'text';
  nameInput.maxLength = 20;
  nameInput.placeholder = 'Rename robot...';
  nameInput.value = state.name;
  const nameSave = mkEl('button', 'pet-btn', 'SET');
  nameSave.type = 'submit';
  nameForm.append(nameInput, nameSave);

  const foot = mkEl('div', 'pet-menu-foot');
  const tipSpan = mkEl('span', '', 'Drag • Dbl-click Pat');
  const hideBtn = mkEl('button', 'pet-btn warn', 'HIDE PET');
  hideBtn.type = 'button';
  foot.append(tipSpan, hideBtn);

  menu.append(head, moodRow, actionGrid, walkRow, outfitRow, sizeRow, nameForm, foot);

  function notifyInteractive() {
    if (typeof onInteractiveChange !== 'function') return;
    const interactive = Boolean(hovering || menuOpen || dragging);
    if (interactive !== lastNotifyInteractive) {
      lastNotifyInteractive = interactive;
      onInteractiveChange(interactive);
    }
  }

  function spawnFx(glyph, count = 3) {
    for (let i = 0; i < count; i++) {
      const sp = document.createElement('span');
      sp.className = 'pet-fx-particle';
      sp.textContent = glyph;
      const dx = (Math.random() - 0.5) * 42;
      sp.style.setProperty('--fx-dx', `${dx.toFixed(1)}px`);
      sp.style.animationDelay = `${i * 110}ms`;
      fxLayer.appendChild(sp);
      setTimeout(() => sp.remove(), 1450 + i * 110);
    }
  }

  function showBubble(text, ms = 2400) {
    clearTimeout(bubbleTimer);
    bubble.textContent = String(text || '').slice(0, 60);
    bubble.classList.add('show');
    if (ms > 0) {
      bubbleTimer = setTimeout(() => bubble.classList.remove('show'), ms);
    }
  }

  function boostMood(delta) {
    mood = Math.max(20, Math.min(100, mood + delta));
    moodLbl.textContent = `MOOD ${mood}%`;
    moodFill.style.width = `${mood}%`;
  }

  function alignMenu() {
    if (isFloat) {
      menu.classList.remove('align-left', 'align-right');
      return;
    }
    const vw = window.innerWidth;
    menu.classList.toggle('align-left', posX < 132);
    menu.classList.toggle('align-right', posX > vw - 290);
  }

  function setMenuOpen(open) {
    menuOpen = Boolean(open);
    menu.classList.toggle('hidden', !menuOpen);
    if (menuOpen) {
      alignMenu();
      roamPausedUntil = performance.now() + 2500;
      nameInput.value = state.name;
    }
    notifyInteractive();
  }

  function effectiveState() {
    if (dragging) return 'drag';
    if (actionState) return actionState;
    if (jarvisState !== 'idle') return jarvisState;
    return 'idle';
  }

  function syncVisualState() {
    const eff = effectiveState();
    unit.setAttribute('data-state', eff);
    unit.setAttribute('data-outfit', state.outfit);
    unit.setAttribute('data-size', state.size);
    unit.setAttribute('aria-label', `${state.name} the desk robot. Press Enter for options.`);
    nameTitle.textContent = state.name;
    btnNap.textContent = actionState === 'nap' ? 'WAKE' : 'NAP';
    btnNap.classList.toggle('active', actionState === 'nap');
    btnRoamOn.classList.toggle('active', Boolean(state.roam));
    btnRoamOff.classList.toggle('active', !state.roam);
    btnSnow.classList.toggle('active', Boolean(state.snow));
    btnSnow.textContent = state.snow ? 'SNOW ON' : 'SNOW';
    btnFloat.textContent = isFloat ? 'DOCK' : (state.floating ? 'DOCK' : 'FLOAT');
    btnFloat.classList.toggle('active', Boolean(state.floating));
    for (const [k, b] of outfitBtns) b.classList.toggle('active', state.outfit === k);
    for (const [k, b] of sizeBtns) b.classList.toggle('active', state.size === k);

    let expr = 'idle';
    if (eff === 'drag') expr = 'drag';
    else if (eff === 'nap') expr = 'sleep';
    else if (eff === 'pat') expr = 'love';
    else if (eff === 'wave') expr = 'happy';
    else if (eff === 'dance' || eff === 'jump') expr = 'excited';
    else if (eff === 'listening') expr = 'listen';
    else if (eff === 'thinking') expr = 'think';
    else if (eff === 'speaking') expr = 'speak';
    else if (lastBlink) expr = 'blink';
    unit.setAttribute('data-expr', expr);

    const statusMap = {
      drag: 'AIRBORNE',
      nap: 'NAPPING',
      pat: 'HAPPY',
      wave: 'WAVING',
      dance: 'DANCING',
      jump: 'BOING',
      listening: 'LISTENING',
      thinking: 'THINKING',
      speaking: 'SPEAKING',
      idle: state.roam ? 'ROAMING' : 'ON DESK',
    };
    statusLbl.textContent = `${statusMap[eff] || 'READY'} • ${state.outfit.toUpperCase()}`;

    const hiddenInHud = !isFloat && (!state.enabled || state.floating);
    const hiddenInFloat = isFloat && (!state.enabled || !state.floating);
    layer.classList.toggle('hidden', hiddenInHud || hiddenInFloat);
    if (snowField) {
      snowField.setEnabled(Boolean(state.enabled && !state.floating && state.snow));
    }
  }

  async function patchState(patch) {
    Object.assign(state, patch);
    syncVisualState();
    try {
      await onSaveState(patch);
    } catch {}
  }

  function triggerAction(action) {
    clearTimeout(actionTimer);
    clearInterval(napLoopTimer);
    if (action === 'toggle_nap') action = actionState === 'nap' ? 'wake' : 'nap';

    if (action === 'nap') {
      actionState = 'nap';
      unit.classList.remove('walking');
      showBubble('Zzz...', 2600);
      spawnFx('z', 2);
      napLoopTimer = setInterval(() => {
        if (actionState === 'nap') spawnFx('z', 1);
      }, 3200);
      syncVisualState();
      return;
    }
    if (action === 'wake') {
      actionState = 'jump';
      boostMood(4);
      showBubble(`Ready, ${ownerLabel}!`, 2000);
      spawnFx('✦', 2);
      syncVisualState();
      actionTimer = setTimeout(() => { actionState = ''; syncVisualState(); }, 950);
      return;
    }
    if (action === 'pat') {
      actionState = 'pat';
      boostMood(7);
      showBubble('♥', 1600);
      spawnFx('♥', 4);
      syncVisualState();
      actionTimer = setTimeout(() => { actionState = ''; syncVisualState(); }, 1100);
      return;
    }
    if (action === 'wave') {
      actionState = 'wave';
      boostMood(3);
      showBubble(`Hey ${ownerLabel}!`, 2100);
      spawnFx('✦', 2);
      syncVisualState();
      actionTimer = setTimeout(() => { actionState = ''; syncVisualState(); }, 2100);
      return;
    }
    if (action === 'dance') {
      actionState = 'dance';
      boostMood(8);
      showBubble('♪ Vibing! ♪', 2800);
      spawnFx('♪', 4);
      syncVisualState();
      actionTimer = setTimeout(() => { actionState = ''; syncVisualState(); }, 3400);
      return;
    }
    if (action === 'jump') {
      actionState = 'jump';
      boostMood(3);
      spawnFx('↑', 1);
      syncVisualState();
      actionTimer = setTimeout(() => { actionState = ''; syncVisualState(); }, 980);
    }
  }

  // Wire options menu buttons
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenuOpen(false); });
  btnPat.addEventListener('click', (e) => { e.stopPropagation(); triggerAction('pat'); });
  btnWave.addEventListener('click', (e) => { e.stopPropagation(); triggerAction('wave'); });
  btnDance.addEventListener('click', (e) => { e.stopPropagation(); triggerAction('dance'); });
  btnNap.addEventListener('click', (e) => { e.stopPropagation(); triggerAction('toggle_nap'); });
  btnAsk.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenuOpen(false);
    onQuickAsk();
  });
  btnFloat.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextFloat = isFloat ? false : !state.floating;
    setMenuOpen(false);
    if (typeof onToggleFloat === 'function') onToggleFloat(nextFloat);
    patchState({ floating: nextFloat, enabled: true });
  });
  btnRoamOn.addEventListener('click', (e) => { e.stopPropagation(); patchState({ roam: true }); });
  btnRoamOff.addEventListener('click', (e) => { e.stopPropagation(); patchState({ roam: false }); });
  btnSnow.addEventListener('click', (e) => { e.stopPropagation(); patchState({ snow: !state.snow }); });
  hideBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenuOpen(false);
    patchState({ enabled: false, floating: false });
  });
  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const clean = nameInput.value.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 20).toUpperCase();
    if (clean) {
      patchState({ name: clean });
      showBubble(`Call me ${clean}!`, 1800);
    }
  });
  menu.addEventListener('pointerdown', (e) => e.stopPropagation());
  menu.addEventListener('click', (e) => e.stopPropagation());

  // Pointer interactions (hover, drag, click, dblclick, right-click)
  unit.addEventListener('pointerenter', () => {
    hovering = true;
    notifyInteractive();
  });
  unit.addEventListener('pointerleave', () => {
    hovering = false;
    if (!dragging && headRig) headRig.style.transform = '';
    if (!dragging && eyesTrack) eyesTrack.style.transform = '';
    notifyInteractive();
  });

  unit.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || menu.contains(e.target)) return;
    dragging = true;
    dragMoved = false;
    dragStartX = e.screenX;
    dragStartY = e.screenY;
    dragOriginLeft = posX;
    dragOriginBottom = parseFloat(unit.style.bottom || '6') || 6;
    unit.classList.add('dragging');
    unit.setPointerCapture(e.pointerId);
    syncVisualState();
    notifyInteractive();
  });

  unit.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.screenX - dragStartX;
    const dy = e.screenY - dragStartY;
    if (Math.hypot(dx, dy) > 5) dragMoved = true;
    if (!dragMoved) return;
    if (isFloat && typeof onDragMoveWindow === 'function') {
      onDragMoveWindow(dx, dy);
      dragStartX = e.screenX;
      dragStartY = e.screenY;
    } else if (!isFloat) {
      const vw = window.innerWidth;
      posX = Math.max(8, Math.min(vw - 92, dragOriginLeft + dx));
      const nextBot = Math.max(6, Math.min(window.innerHeight - 130, dragOriginBottom - dy));
      unit.style.left = `${posX.toFixed(1)}px`;
      unit.style.bottom = `${nextBot.toFixed(1)}px`;
      alignMenu();
    }
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    unit.classList.remove('dragging');
    roamPausedUntil = performance.now() + 2600;
    if (dragMoved) {
      if (!isFloat) {
        // Gentle drop settle back onto bottom rail
        unit.style.transition = 'bottom 0.36s cubic-bezier(0.34, 1.56, 0.64, 1)';
        unit.style.bottom = '6px';
        setTimeout(() => { unit.style.transition = 'filter 0.18s ease'; }, 400);
      }
      syncVisualState();
    } else {
      setMenuOpen(!menuOpen);
      syncVisualState();
    }
    notifyInteractive();
  };

  unit.addEventListener('pointerup', endDrag);
  unit.addEventListener('pointercancel', endDrag);

  unit.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    setMenuOpen(false);
    triggerAction('pat');
  });

  unit.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen(!menuOpen);
  });

  unit.addEventListener('keydown', (e) => {
    if (e.target === nameInput) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setMenuOpen(!menuOpen);
    } else if (e.key === 'Escape' && menuOpen) {
      e.preventDefault();
      setMenuOpen(false);
    }
  });

  // Close popover on outside click
  document.addEventListener('pointerdown', (e) => {
    if (menuOpen && !unit.contains(e.target)) {
      setMenuOpen(false);
    }
  });

  // Subtle cursor eye-tracking & gentle head tilt
  window.addEventListener('pointermove', (e) => {
    if (layer.classList.contains('hidden') || dragging || actionState === 'nap' || !eyesTrack || !headRig) return;
    const rect = unit.getBoundingClientRect();
    if (!rect.width) return;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height * 0.42;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy) || 1;
    const maxShift = 2.6;
    const ox = (dx / Math.max(dist, 90)) * maxShift;
    const oy = (dy / Math.max(dist, 90)) * (maxShift * 0.72);
    const flipSign = unit.classList.contains('facing-left') ? -1 : 1;
    eyesTrack.style.transform = `translate(${(ox * flipSign).toFixed(2)}px, ${oy.toFixed(2)}px)`;
    headRig.style.transform = `rotate(${((dx / Math.max(dist, 180)) * 4.5 * flipSign).toFixed(2)}deg)`;
  }, { passive: true });

  // Natural blinking loop
  const scheduleBlink = () => {
    blinkTimer = setTimeout(() => {
      if (effectiveState() === 'idle' && !layer.classList.contains('hidden')) {
        lastBlink = true;
        syncVisualState();
        setTimeout(() => {
          lastBlink = false;
          syncVisualState();
        }, 145);
      }
      scheduleBlink();
    }, 2800 + Math.random() * 2900);
  };
  scheduleBlink();

  // Gentle bottom-edge patrol loop (pauses when hovering, dragging, napping, talking, or menu open)
  const patrolTick = (now) => {
    const dt = Math.min(0.08, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    const canRoam =
      state.roam &&
      !layer.classList.contains('hidden') &&
      !dragging &&
      !hovering &&
      !menuOpen &&
      !actionState &&
      jarvisState === 'idle' &&
      now > roamPausedUntil;

    if (canRoam) {
      const speed = 28; // calm cozy px/sec
      if (isFloat && typeof onRoamStepWindow === 'function') {
        onRoamStepWindow(posDir * speed * dt);
        unit.classList.add('walking');
        unit.classList.toggle('facing-left', posDir < 0);
      } else if (!isFloat) {
        const vw = Math.max(260, window.innerWidth);
        const minX = 24;
        const maxX = Math.max(minX + 60, vw - 116);
        posX += posDir * speed * dt;
        if (posX <= minX) { posX = minX; posDir = 1; }
        if (posX >= maxX) { posX = maxX; posDir = -1; }
        unit.style.left = `${posX.toFixed(1)}px`;
        unit.classList.add('walking');
        unit.classList.toggle('facing-left', posDir < 0);
        alignMenu();
      }
    } else {
      unit.classList.remove('walking');
    }
    requestAnimationFrame(patrolTick);
  };
  requestAnimationFrame(patrolTick);

  // Apply initial state
  if (!isFloat) unit.style.left = `${posX}px`;
  syncVisualState();

  return {
    applyState(next, action) {
      if (next && typeof next === 'object') {
        Object.assign(state, next);
      }
      if (action) triggerAction(action);
      syncVisualState();
    },
    setJarvisState(nextState, bubbleText = '') {
      if (jarvisState === nextState && !bubbleText) return;
      jarvisState = nextState || 'idle';
      if (jarvisState !== 'idle' && actionState === 'nap') actionState = '';
      if (bubbleText) showBubble(bubbleText, jarvisState === 'idle' ? 1800 : 2800);
      syncVisualState();
    },
    triggerAction,
    showBubble,
    setOwnerName(nextOwner) {
      const clean = String(nextOwner || '').trim().slice(0, 24);
      if (clean) ownerLabel = clean;
    },
    bounceDirection() {
      posDir *= -1;
      unit.classList.toggle('facing-left', posDir < 0);
    },
    openMenu: () => setMenuOpen(true),
    closeMenu: () => setMenuOpen(false),
    getState: () => ({ ...state }),
    destroy() {
      clearTimeout(actionTimer);
      clearTimeout(bubbleTimer);
      clearInterval(napLoopTimer);
      clearTimeout(blinkTimer);
      if (snowField) snowField.setEnabled(false);
      layer.remove();
      snowCanvas.remove();
    },
  };
}
