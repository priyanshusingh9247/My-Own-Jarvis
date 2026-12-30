// High-Accuracy Aspect-Aware $1 + $P Hybrid Air-Drawn Sigil Recognizer + Neon Renderer

export const RESAMPLE_N = 64;

export const SIGIL_ORDER = [
  'circle',
  'hourglass',
  'bowtie',
  'triangle',
  'square',
  'star',
  'lightning',
  'spiral',
];

export const SIGIL_CATALOG = {
  circle: {
    name: 'Circle',
    fx: 'ARC HALO CROWN',
    hint: 'Draw a smooth closed loop in the air',
    svgPath: 'M 50 12 A 38 38 0 1 1 49.9 12 Z',
  },
  hourglass: {
    name: 'Hourglass',
    fx: 'TIME FREEZE (SPIN)',
    hint: 'Top horizontal bar -> cross -> bottom bar -> close',
    svgPath: 'M 22 14 L 78 14 L 22 86 L 78 86 Z',
  },
  bowtie: {
    name: 'Bowtie',
    fx: 'X-RAY SCAN BEAM',
    hint: 'Left vertical bar -> cross -> right vertical -> close',
    svgPath: 'M 14 22 L 14 78 L 86 22 L 86 78 Z',
  },
  triangle: {
    name: 'Triangle',
    fx: 'TRANSFORMER AI 3D',
    hint: 'Three crisp corners closed at top',
    svgPath: 'M 50 14 L 84 82 L 16 82 Z',
  },
  square: {
    name: 'Square',
    fx: 'SPATIAL HUD CARDS',
    hint: 'Four corners around a crisp box',
    svgPath: 'M 18 18 L 82 18 L 82 82 L 18 82 Z',
  },
  star: {
    name: 'Star',
    fx: 'CYCLE OPTICS THEME',
    hint: 'Five-pointed star in one continuous stroke',
    svgPath: 'M 50 10 L 76 86 L 12 38 L 88 38 L 24 86 Z',
  },
  lightning: {
    name: 'Lightning',
    fx: 'SOLVE ACTIVE SCREEN',
    hint: 'Sharp zig-zag bolt down-left-right-down',
    svgPath: 'M 64 12 L 28 52 L 58 52 L 32 88',
  },
  spiral: {
    name: 'Spiral',
    fx: 'VORTEX RESET',
    hint: 'Coil outward or inward 2 turns',
    svgPath: 'M 50 50 m -4 0 a 4 4 0 1 0 8 0 a 10 10 0 1 0 -20 0 a 18 18 0 1 0 36 0 a 26 26 0 1 0 -52 0',
  },
};

export function resamplePoints(points, n = RESAMPLE_N) {
  if (!points || points.length === 0) return [];
  const src = points.map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (src.length < 2) return Array.from({ length: n }, () => ({ ...src[0] }));

  let totalLen = 0;
  for (let i = 1; i < src.length; i++) {
    totalLen += Math.hypot(src[i].x - src[i - 1].x, src[i].y - src[i - 1].y);
  }
  if (totalLen < 1e-5) return Array.from({ length: n }, () => ({ ...src[0] }));

  const step = totalLen / Math.max(1, n - 1);
  const out = [{ ...src[0] }];
  let accum = 0;
  for (let i = 1; i < src.length; i++) {
    const d = Math.hypot(src[i].x - src[i - 1].x, src[i].y - src[i - 1].y);
    if (accum + d >= step && d > 1e-6) {
      const t = (step - accum) / d;
      const q = {
        x: src[i - 1].x + t * (src[i].x - src[i - 1].x),
        y: src[i - 1].y + t * (src[i].y - src[i - 1].y),
      };
      out.push(q);
      src.splice(i, 0, q);
      accum = 0;
    } else {
      accum += d;
    }
  }
  while (out.length < n) out.push({ ...src[src.length - 1] });
  return out.slice(0, n);
}

export function normalizePoints(pts) {
  const n = pts.length;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  const centered = pts.map((p) => ({ x: p.x - cx, y: p.y - cy }));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of centered) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const scale = Math.max(w, h, 1e-4);
  const norm = centered.map((p) => ({ x: p.x / scale, y: p.y / scale }));
  const aspect = h / Math.max(w, 1e-4);
  const closure = Math.hypot(norm[0].x - norm[n - 1].x, norm[0].y - norm[n - 1].y);
  return { norm, aspect, closure };
}

function rotatePts(pts, rad) {
  if (Math.abs(rad) < 1e-6) return pts;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return pts.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

function rmsOrdered(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const dx = a[i].x - b[i].x;
    const dy = a[i].y - b[i].y;
    s += dx * dx + dy * dy;
  }
  return Math.sqrt(s / a.length);
}

function cloudDist(a, b) {
  const step = 2;
  const oneWay = (u, v) => {
    let acc = 0;
    let cnt = 0;
    for (let i = 0; i < u.length; i += step) {
      let best = 1e9;
      for (let j = 0; j < v.length; j += step) {
        const dx = u[i].x - v[j].x;
        const dy = u[i].y - v[j].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) best = d2;
      }
      acc += best;
      cnt += 1;
    }
    return Math.sqrt(acc / Math.max(1, cnt));
  };
  return 0.5 * (oneWay(a, b) + oneWay(b, a));
}

function buildTemplates() {
  const raw = [];
  const circ = Array.from({ length: 49 }, (_, i) => ({
    x: Math.cos((2 * Math.PI * i) / 48),
    y: Math.sin((2 * Math.PI * i) / 48),
  }));
  raw.push(['circle', circ]);
  raw.push(['hourglass', [{ x: -0.34, y: -0.5 }, { x: 0.34, y: -0.5 }, { x: -0.34, y: 0.5 }, { x: 0.34, y: 0.5 }, { x: -0.34, y: -0.5 }]]);
  raw.push(['hourglass', [{ x: 0.34, y: -0.5 }, { x: -0.34, y: -0.5 }, { x: 0.34, y: 0.5 }, { x: -0.34, y: 0.5 }, { x: 0.34, y: -0.5 }]]);
  raw.push(['hourglass', [{ x: -0.34, y: -0.5 }, { x: 0.34, y: -0.5 }, { x: -0.34, y: 0.5 }, { x: 0.34, y: 0.5 }]]);
  raw.push(['bowtie', [{ x: -0.5, y: -0.34 }, { x: -0.5, y: 0.34 }, { x: 0.5, y: -0.34 }, { x: 0.5, y: 0.34 }, { x: -0.5, y: -0.34 }]]);
  raw.push(['bowtie', [{ x: -0.5, y: 0.34 }, { x: -0.5, y: -0.34 }, { x: 0.5, y: 0.34 }, { x: 0.5, y: -0.34 }, { x: -0.5, y: 0.34 }]]);
  raw.push(['bowtie', [{ x: -0.5, y: -0.34 }, { x: -0.5, y: 0.34 }, { x: 0.5, y: -0.34 }, { x: 0.5, y: 0.34 }]]);
  raw.push(['triangle', [{ x: 0, y: -0.48 }, { x: 0.46, y: 0.42 }, { x: -0.46, y: 0.42 }, { x: 0, y: -0.48 }]]);
  raw.push(['square', [{ x: -0.44, y: -0.44 }, { x: 0.44, y: -0.44 }, { x: 0.44, y: 0.44 }, { x: -0.44, y: 0.44 }, { x: -0.44, y: -0.44 }]]);
  raw.push(['star', [{ x: 0, y: -0.5 }, { x: 0.32, y: 0.46 }, { x: -0.48, y: -0.14 }, { x: 0.48, y: -0.14 }, { x: -0.32, y: 0.46 }, { x: 0, y: -0.5 }]]);
  raw.push(['lightning', [{ x: 0.22, y: -0.5 }, { x: -0.22, y: 0.02 }, { x: 0.14, y: 0.02 }, { x: -0.24, y: 0.5 }]]);
  raw.push(['lightning', [{ x: -0.18, y: -0.5 }, { x: 0.2, y: 0.02 }, { x: -0.14, y: 0.02 }, { x: 0.22, y: 0.5 }]]);
  const spiral = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 59;
    const ang = t * 2.1 * 2 * Math.PI;
    const r = 0.08 + 0.44 * t;
    spiral.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
  }
  raw.push(['spiral', spiral]);

  return raw.map(([label, poly]) => {
    const res = resamplePoints(poly, RESAMPLE_N);
    const { norm, aspect, closure } = normalizePoints(res);
    return { label, pts: norm, aspect, closure, custom: false };
  });
}

export class SigilRecognizer {
  constructor() {
    this.builtins = buildTemplates();
    this.customTemplates = [];
  }

  setCustomTemplates(items) {
    this.customTemplates = (items || [])
      .filter((t) => Array.isArray(t.pts) && t.pts.length === RESAMPLE_N)
      .map((t) => ({
        label: String(t.label),
        pts: t.pts.map(([x, y]) => ({ x: Number(x), y: Number(y) })),
        aspect: Number(t.aspect || 1),
        closure: Number(t.closure || 0.2),
        custom: true,
      }));
  }

  classify(rawPoints) {
    if (!rawPoints || rawPoints.length < 8) {
      return { ok: false, label: null, confidence: 0, reason: 'Stroke too short' };
    }
    const res = resamplePoints(rawPoints, RESAMPLE_N);
    const { norm, aspect, closure } = normalizePoints(res);
    const normRev = [...norm].reverse();
    const angles = [-0.30, -0.15, 0, 0.15, 0.30];

    const bestByLabel = {};
    const all = [...this.builtins, ...this.customTemplates];
    for (const tmpl of all) {
      let minOrd = 1e9;
      let minCld = 1e9;
      for (const rad of angles) {
        const rotF = rotatePts(norm, rad);
        const rotR = rotatePts(normRev, rad);
        const dOrd = Math.min(rmsOrdered(rotF, tmpl.pts), rmsOrdered(rotR, tmpl.pts));
        if (dOrd < minOrd) minOrd = dOrd;
        const dCld = cloudDist(rotF, tmpl.pts);
        if (dCld < minCld) minCld = dCld;
      }
      const aspectPen = 0.11 * Math.abs(Math.log(Math.max(0.2, aspect) / Math.max(0.2, tmpl.aspect)));
      const openCand = closure > 0.42;
      const openTmpl = tmpl.closure > 0.42;
      const closurePen = openCand !== openTmpl ? 0.06 : 0;
      let dist = 0.52 * minOrd + 0.48 * minCld + aspectPen + closurePen;
      if (tmpl.custom) dist *= 0.94;
      if (!(tmpl.label in bestByLabel) || dist < bestByLabel[tmpl.label]) {
        bestByLabel[tmpl.label] = dist;
      }
    }

    const ranked = Object.entries(bestByLabel).sort((a, b) => a[1] - b[1]);
    const [bestLabel, bestDist] = ranked[0];
    const conf = Math.max(0, Math.min(0.99, Math.round((1 - bestDist / 0.45) * 1000) / 1000));
    return {
      ok: conf >= 0.55,
      label: conf >= 0.55 ? bestLabel : null,
      bestGuess: bestLabel,
      confidence: conf,
      meta: SIGIL_CATALOG[bestLabel] || null,
    };
  }
}

export function drawSigilStroke(ctx, pts, color = '#22e3ff') {
  if (!pts || pts.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.strokeStyle = 'rgba(34, 227, 255, 0.25)';
  ctx.lineWidth = 14;
  ctx.shadowBlur = 24;
  ctx.shadowColor = color;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4.2;
  ctx.shadowBlur = 12;
  ctx.shadowColor = color;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  const last = pts[pts.length - 1];
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(last.x, last.y, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawHaloCrownFX(ctx, x, y, radius, nowMs, title = 'HALO ONLINE') {
  ctx.save();
  ctx.translate(x, y);
  const pulse = 1 + 0.05 * Math.sin(nowMs * 0.006);
  ctx.scale(pulse, 0.34 * pulse);

  ctx.strokeStyle = 'rgba(34, 227, 255, 0.92)';
  ctx.lineWidth = 6;
  ctx.shadowBlur = 28;
  ctx.shadowColor = '#22e3ff';
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([12, 8]);
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.84, nowMs * 0.002, nowMs * 0.002 + Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.font = '700 11px Menlo, monospace';
  ctx.fillStyle = '#8ef5ff';
  ctx.textAlign = 'center';
  ctx.fillText(title, x, y - radius * 0.42 - 12);
  ctx.restore();
}
