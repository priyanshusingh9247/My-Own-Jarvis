// 3D Neuro-Affective Holographic Brain, Real-Time Emotion Classifier & Eye/MRI Visualizer
import * as THREE from 'three';

export const EMOTION_ATLAS = {
  neutral: {
    label: 'Neutral',
    color: '#38e8ff',
    hex: 0x38e8ff,
    region: 'Regions: Default mode baseline (mPFC / PCC)',
    weights: { fef: 0.14, ips: 0.16, lgn: 0.22, sc: 0.18, v1: 0.38, brainstem: 0.12, cerebellum: 0.15 },
    hotLobes: ['frontal', 'parietal'],
    mriHotspot: { x: 0.50, y: 0.34, r: 0.15, color: '#38e8ff' },
  },
  disgust: {
    label: 'Disgust',
    color: '#46ff9c',
    hex: 0x46ff9c,
    region: 'Regions: R insula (gross proxy)',
    weights: { fef: 0.17, ips: 0.31, lgn: 0.20, sc: 0.31, v1: 0.60, brainstem: 0.15, cerebellum: 0.08 },
    hotLobes: ['insula', 'temporal'],
    mriHotspot: { x: 0.66, y: 0.48, r: 0.22, color: '#ff8e38' },
  },
  anger: {
    label: 'Anger',
    color: '#ff5247',
    hex: 0xff5247,
    region: 'Regions: L orbital inferior frontal gyrus',
    weights: { fef: 0.72, ips: 0.48, lgn: 0.24, sc: 0.38, v1: 0.52, brainstem: 0.44, cerebellum: 0.26 },
    hotLobes: ['frontal', 'limbic'],
    mriHotspot: { x: 0.36, y: 0.28, r: 0.24, color: '#ff4b3a' },
  },
  happiness: {
    label: 'Happiness',
    color: '#ffd24c',
    hex: 0xffd24c,
    region: 'Regions: Ventral striatum / R superior frontal',
    weights: { fef: 0.42, ips: 0.34, lgn: 0.28, sc: 0.25, v1: 0.58, brainstem: 0.16, cerebellum: 0.24 },
    hotLobes: ['frontal', 'limbic'],
    mriHotspot: { x: 0.50, y: 0.44, r: 0.22, color: '#ffbd3a' },
  },
  sadness: {
    label: 'Sadness',
    color: '#5b8cff',
    hex: 0x5b8cff,
    region: 'Regions: Subgenual cingulate / L amygdala',
    weights: { fef: 0.22, ips: 0.28, lgn: 0.18, sc: 0.19, v1: 0.41, brainstem: 0.28, cerebellum: 0.14 },
    hotLobes: ['limbic', 'temporal'],
    mriHotspot: { x: 0.42, y: 0.53, r: 0.20, color: '#5b8cff' },
  },
  fear: {
    label: 'Fear',
    color: '#b478ff',
    hex: 0xb478ff,
    region: 'Regions: Bilateral amygdala / dorsal ACC',
    weights: { fef: 0.61, ips: 0.54, lgn: 0.36, sc: 0.59, v1: 0.74, brainstem: 0.62, cerebellum: 0.33 },
    hotLobes: ['limbic', 'brainstem'],
    mriHotspot: { x: 0.38, y: 0.56, r: 0.23, color: '#d066ff' },
  },
  surprise: {
    label: 'Surprise',
    color: '#ffae38',
    hex: 0xffae38,
    region: 'Regions: R superior temporal gyrus (p)',
    weights: { fef: 0.58, ips: 0.63, lgn: 0.41, sc: 0.46, v1: 0.69, brainstem: 0.34, cerebellum: 0.29 },
    hotLobes: ['temporal', 'parietal'],
    mriHotspot: { x: 0.68, y: 0.55, r: 0.22, color: '#ff9838' },
  },
};

export function classifyBlendshapesToEmotion(blendshapeMap) {
  const b = (k) => Number(blendshapeMap[k] || 0);
  const smile = (b('mouthSmileLeft') + b('mouthSmileRight')) * 0.5;
  const frown = (b('mouthFrownLeft') + b('mouthFrownRight')) * 0.5;
  const browDown = (b('browDownLeft') + b('browDownRight')) * 0.5;
  const browInner = b('browInnerUp');
  const browOuter = (b('browOuterUpLeft') + b('browOuterUpRight')) * 0.5;
  const eyeWide = (b('eyeWideLeft') + b('eyeWideRight')) * 0.5;
  const sneer = (b('noseSneerLeft') + b('noseSneerRight')) * 0.5;
  const upperUp = (b('mouthUpperUpLeft') + b('mouthUpperUpRight')) * 0.5;
  const jawOpen = b('jawOpen');

  const raw = {
    happiness: Math.max(0.02, smile * 1.45 - frown * 0.4),
    surprise: Math.max(0.02, (eyeWide * 0.85 + browOuter * 0.65 + jawOpen * 0.85) * 0.9),
    anger: Math.max(0.02, browDown * 1.35 + b('mouthPressLeft') * 0.4 + b('jawForward') * 0.3 - smile * 0.5),
    disgust: Math.max(0.02, sneer * 1.55 + upperUp * 0.85 + browDown * 0.25),
    fear: Math.max(0.02, (eyeWide * 0.9 + browInner * 0.85 + b('mouthStretchLeft') * 0.6) * 0.85),
    sadness: Math.max(0.02, frown * 1.15 + browInner * 0.95 - smile * 0.5),
    neutral: 0.24,
  };

  let bestKey = 'neutral';
  let bestVal = -1;
  let sum = 0;
  for (const [k, v] of Object.entries(raw)) {
    sum += v;
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  const scores = {};
  for (const [k, v] of Object.entries(raw)) {
    scores[k] = Number((v / Math.max(1e-5, sum)).toFixed(3));
  }
  return { emotion: bestKey, confidence: scores[bestKey], scores };
}

export class NeuroBrainSystem {
  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.emotion = 'disgust';
    this.autoMode = true;
    this.explodeRatio = 0;
    this.explodeLerp = 0;
    this._callouts = [];
    this._lobeMeta = [];
    this._leftHemi = new THREE.Group();
    this._rightHemi = new THREE.Group();
    this._subGroup = new THREE.Group();
    this._ocularGroup = new THREE.Group();
    this.group.add(this._leftHemi, this._rightHemi, this._subGroup, this._ocularGroup);
    this._buildBrain();
  }

  _classifyLobe(nx, ny, nz) {
    if (ny < -0.52 && nz < -0.15) return 'cerebellum';
    if (ny < -0.45 && Math.abs(nx) < 0.28) return 'brainstem';
    if (Math.abs(nx) < 0.36 && ny > -0.25 && ny < 0.25 && Math.abs(nz) < 0.38) {
      return Math.abs(nx) > 0.22 ? 'insula' : 'limbic';
    }
    if (nz > 0.24) return 'frontal';
    if (nz < -0.48) return 'occipital';
    if (ny < 0.08 && Math.abs(nx) > 0.42) return 'temporal';
    return 'parietal';
  }

  _buildHemisphere(side) {
    const count = 1350;
    const positions = new Float32Array(count * 3);
    const basePos = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const lobes = [];

    for (let i = 0; i < count; i++) {
      // Fibonacci sphere distribution sculpted to cerebral hemisphere anatomy
      const u = (i + 0.5) / count;
      const phi = Math.acos(1 - 2 * u);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const rShell = 0.72 + (i % 7) * 0.042;
      let sx = Math.abs(Math.sin(phi) * Math.cos(theta)) * 0.62 + 0.045;
      let sy = Math.cos(phi) * 0.74 + 0.14;
      let sz = Math.sin(phi) * Math.sin(theta) * 0.96;

      // Sulcal cortical folds wave perturbation
      const fold = 1 + 0.055 * Math.sin(sx * 16 + sz * 14) * Math.cos(sy * 15);
      sx *= rShell * fold * side;
      sy *= rShell * fold;
      sz *= rShell * fold;

      // Flatten inferior frontal / temporal profile naturally
      if (sy < -0.25 && sz > 0.15) sy *= 0.62;

      positions[i * 3] = sx;
      positions[i * 3 + 1] = sy;
      positions[i * 3 + 2] = sz;
      basePos[i * 3] = sx;
      basePos[i * 3 + 1] = sy;
      basePos[i * 3 + 2] = sz;

      colors[i * 3] = 0.25;
      colors[i * 3 + 1] = 0.85;
      colors[i * 3 + 2] = 1.0;

      lobes.push(this._classifyLobe(sx, sy, sz));
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.042,
      vertexColors: true,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const pts = new THREE.Points(geo, mat);

    const shellGeo = new THREE.IcosahedronGeometry(0.76, 2);
    shellGeo.scale(0.56, 0.74, 0.95);
    const shell = new THREE.Mesh(
      shellGeo,
      new THREE.MeshBasicMaterial({ color: 0x38d8ff, wireframe: true, transparent: true, opacity: 0.14 })
    );
    shell.position.set(side * 0.41, 0.13, 0);

    const target = side < 0 ? this._leftHemi : this._rightHemi;
    target.add(pts, shell);
    this._lobeMeta.push({ points: pts, basePos, lobes, side });
  }

  _buildBrain() {
    this._buildHemisphere(-1);
    this._buildHemisphere(1);

    // Cerebellum + Brainstem subcortical cloud
    const stemMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.09, 0.78, 12),
      new THREE.MeshBasicMaterial({ color: 0x22e3ff, wireframe: true, transparent: true, opacity: 0.34 })
    );
    stemMesh.position.set(0, -0.58, -0.18);
    stemMesh.rotation.x = 0.18;
    this._subGroup.add(stemMesh);

    const cereMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.36, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x56d8ff, wireframe: true, transparent: true, opacity: 0.25 })
    );
    cereMesh.scale.set(1.25, 0.65, 0.82);
    cereMesh.position.set(0, -0.44, -0.55);
    this._subGroup.add(cereMesh);

    // Stereo Ocular Globes + Optic Nerve Fiber Tracts -> V1 / LGN (as in 5.mp4)
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 14, 12),
        new THREE.MeshBasicMaterial({ color: 0x9cf7ff, wireframe: true, transparent: true, opacity: 0.55 })
      );
      eye.position.set(side * 0.31, -0.12, 1.06);
      const pupil = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 })
      );
      pupil.position.set(side * 0.31, -0.12, 1.19);
      this._ocularGroup.add(eye, pupil);

      const tractPts = [
        new THREE.Vector3(side * 0.31, -0.12, 0.98),
        new THREE.Vector3(side * 0.08, -0.14, 0.42),
        new THREE.Vector3(side * 0.26, -0.02, -0.12),
        new THREE.Vector3(side * 0.22, 0.08, -0.78),
      ];
      const tractGeo = new THREE.BufferGeometry().setFromPoints(tractPts);
      const tractLine = new THREE.Line(
        tractGeo,
        new THREE.LineBasicMaterial({ color: 0x6ff8ff, transparent: true, opacity: 0.65 })
      );
      this._ocularGroup.add(tractLine);
    }

    this._callouts = [
      { id: 'FEF', text: 'FEF_L frontal eye field', pos: new THREE.Vector3(-0.36, 0.44, 0.58) },
      { id: 'IPS', text: 'IPS_R parietal sulcus', pos: new THREE.Vector3(0.42, 0.62, -0.18) },
      { id: 'INSULA', text: 'R insula / limbic', pos: new THREE.Vector3(0.32, 0.04, 0.14) },
      { id: 'V1', text: 'V1_L visual cortex', pos: new THREE.Vector3(-0.22, 0.06, -0.82) },
      { id: 'STEM', text: 'brainstem relay', pos: new THREE.Vector3(0.0, -0.68, -0.18) },
    ];
    this._recolorForEmotion();
  }

  setVisible(flag) {
    this.group.visible = Boolean(flag);
  }

  setEmotion(key) {
    if (!EMOTION_ATLAS[key]) return;
    if (this.emotion !== key) {
      this.emotion = key;
      this._recolorForEmotion();
    }
  }

  setExplode(ratio) {
    this.explodeRatio = Math.max(0, Math.min(1.5, Number(ratio) || 0));
  }

  _recolorForEmotion() {
    const spec = EMOTION_ATLAS[this.emotion] || EMOTION_ATLAS.neutral;
    const hotCol = new THREE.Color(spec.hex);
    const coolCol = new THREE.Color(0x2898c8);
    const hotSet = new Set(spec.hotLobes);

    for (const meta of this._lobeMeta) {
      const colAttr = meta.points.geometry.getAttribute('color');
      for (let i = 0; i < meta.lobes.length; i++) {
        const isHot = hotSet.has(meta.lobes[i]);
        const c = isHot ? hotCol : coolCol;
        const boost = isHot ? 1.0 : 0.62;
        colAttr.setXYZ(i, c.r * boost, c.g * boost, c.b * boost);
      }
      colAttr.needsUpdate = true;
    }
  }

  update(dt = 0.016, tSec = 0) {
    if (!this.group.visible) return;
    this.explodeLerp += (this.explodeRatio - this.explodeLerp) * 0.14;
    this._leftHemi.position.x = -this.explodeLerp * 0.42;
    this._rightHemi.position.x = this.explodeLerp * 0.42;
    this._ocularGroup.position.z = this.explodeLerp * 0.35;
    this._subGroup.position.y = -this.explodeLerp * 0.25;

    const pulse = 1 + 0.025 * Math.sin(tSec * 2.4);
    this.group.scale.set(pulse, pulse, pulse);
  }

  getProjectedCallouts(camera, rootGroup, width, height) {
    if (!this.group.visible) return [];
    const spec = EMOTION_ATLAS[this.emotion] || EMOTION_ATLAS.neutral;
    const out = [];
    const worldMat = rootGroup.matrixWorld;
    for (const c of this._callouts) {
      const v = c.pos.clone();
      if (c.pos.x < -0.05) v.x += this._leftHemi.position.x;
      else if (c.pos.x > 0.05) v.x += this._rightHemi.position.x;
      v.applyMatrix4(worldMat).project(camera);
      if (v.z > 1) continue;
      const sx = (v.x * 0.5 + 0.5) * width;
      const sy = (-v.y * 0.5 + 0.5) * height;
      out.push({ id: c.id, text: c.text, x: sx, y: sy, color: spec.color });
    }
    return out;
  }
}

export function renderEyeAndMriHUD(eyeCanvas, mriCanvas, { videoEl, faceResult, emotionKey, eyeState, nowMs }) {
  const spec = EMOTION_ATLAS[emotionKey] || EMOTION_ATLAS.neutral;

  // 1. Dual Eye Monochrome Tracking Viewport
  if (eyeCanvas) {
    const ctx = eyeCanvas.getContext('2d');
    const ew = eyeCanvas.width;
    const eh = eyeCanvas.height;
    ctx.fillStyle = '#070b10';
    ctx.fillRect(0, 0, ew, eh);
    const half = ew / 2;

    let cropped = false;
    if (videoEl && videoEl.videoWidth > 0 && faceResult?.faceLandmarks?.length) {
      const flm = faceResult.faceLandmarks[0];
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const drawEye = (idxs, destX, gx, gy) => {
        let minX = 1, maxX = 0, minY = 1, maxY = 0;
        for (const k of idxs) {
          if (!flm[k]) continue;
          minX = Math.min(minX, flm[k].x);
          maxX = Math.max(maxX, flm[k].x);
          minY = Math.min(minY, flm[k].y);
          maxY = Math.max(maxY, flm[k].y);
        }
        const padX = Math.max(0.035, (maxX - minX) * 0.55);
        const padY = Math.max(0.028, (maxY - minY) * 1.1);
        const sx = Math.max(0, (minX - padX) * vw);
        const sy = Math.max(0, (minY - padY) * vh);
        const sw = Math.min(vw - sx, (maxX - minX + padX * 2) * vw);
        const sh = Math.min(vh - sy, (maxY - minY + padY * 2) * vh);
        ctx.save();
        ctx.filter = 'grayscale(1) contrast(1.45) brightness(1.08)';
        ctx.translate(destX + half, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, half - 1, eh);
        ctx.restore();
        // Pupil lock crosshair
        const px = destX + half * (0.5 + (gx - 0.5) * 0.35);
        const py = eh * (0.5 + (gy - 0.5) * 0.25);
        ctx.strokeStyle = spec.color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.stroke();
      };
      drawEye([33, 133, 159, 145], 0, eyeState.gazeX, eyeState.gazeY);
      drawEye([362, 263, 386, 374], half, eyeState.gazeX, eyeState.gazeY);
      cropped = true;
    }

    if (!cropped) {
      // Crisp procedural IR ocular simulation when camera off / idle
      const t = nowMs * 0.002;
      for (let side = 0; side < 2; side++) {
        const cx = side * half + half * 0.5;
        const cy = eh * 0.5;
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, half * 0.48);
        grad.addColorStop(0, '#5a6b78');
        grad.addColorStop(0.55, '#252f38');
        grad.addColorStop(1, '#080c10');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(cx, cy, half * 0.4, eh * 0.28, 0, 0, Math.PI * 2);
        ctx.fill();

        const px = cx + Math.sin(t * 0.9) * 6;
        const py = cy + Math.cos(t * 0.7) * 3;
        ctx.fillStyle = '#05080c';
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(px - 2.5, py - 2.5, 2, 2);
        ctx.strokeStyle = spec.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, 10, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = 'rgba(36, 230, 255, 0.35)';
    ctx.beginPath();
    ctx.moveTo(half, 0);
    ctx.lineTo(half, eh);
    ctx.stroke();
  }

  // 2. MNI-ICBM2009c Multi-Slice Axial MRI Archive Strip
  if (mriCanvas) {
    const ctx = mriCanvas.getContext('2d');
    const mw = mriCanvas.width;
    const mh = mriCanvas.height;
    ctx.fillStyle = '#040912';
    ctx.fillRect(0, 0, mw, mh);

    const slices = 4;
    const cellW = mw / slices;
    for (let i = 0; i < slices; i++) {
      const cx = i * cellW + cellW * 0.5;
      const cy = mh * 0.52;
      const rx = cellW * (0.31 + (i === 1 || i === 2 ? 0.07 : 0.0));
      const ry = mh * (0.36 + (i === 1 || i === 2 ? 0.06 : 0.0));

      // Skull & CSF rim + cortical gray/white contrast + butterfly ventricles
      ctx.strokeStyle = 'rgba(180, 210, 228, 0.58)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = 'rgba(104, 126, 146, 0.42)';
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 0.86, ry * 0.86, 0, 0, Math.PI * 2);
      ctx.fill();

      // Gyri/sulci inner ring & butterfly lateral ventricles
      ctx.strokeStyle = 'rgba(22, 34, 48, 0.72)';
      ctx.lineWidth = 1.1;
      for (let s = 0; s < 5; s++) {
        const a = (s / 5) * Math.PI * 2 + i * 0.4;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * rx * 0.45, cy + Math.sin(a) * ry * 0.45);
        ctx.quadraticCurveTo(cx + Math.cos(a + 0.35) * rx * 0.72, cy + Math.sin(a + 0.25) * ry * 0.72, cx + Math.cos(a + 0.1) * rx * 0.82, cy + Math.sin(a + 0.1) * ry * 0.82);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(7, 13, 21, 0.88)';
      ctx.beginPath();
      ctx.ellipse(cx - rx * 0.16, cy - ry * 0.06, rx * 0.09, ry * 0.26, 0.25, 0, Math.PI * 2);
      ctx.ellipse(cx + rx * 0.16, cy - ry * 0.06, rx * 0.09, ry * 0.26, -0.25, 0, Math.PI * 2);
      ctx.fill();

      // Longitudinal fissure
      ctx.strokeStyle = 'rgba(10, 16, 24, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy - ry * 0.82);
      ctx.lineTo(cx, cy + ry * 0.82);
      ctx.stroke();

      // Emotion regional fMRI activation hotspot
      const hs = spec.mriHotspot;
      const hx = cx + (hs.x - 0.5) * rx * 1.45 + (i - 1.5) * 1.8;
      const hy = cy + (hs.y - 0.5) * ry * 1.45;
      const hr = Math.max(4, rx * hs.r * 1.45);
      const hg = ctx.createRadialGradient(hx, hy, 1, hx, hy, hr);
      hg.addColorStop(0, hs.color);
      hg.addColorStop(0.55, `${hs.color}88`);
      hg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.arc(hx, hy, hr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
