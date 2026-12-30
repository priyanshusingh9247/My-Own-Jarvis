// Doctor Strange Eldritch Dual-Palm Mandalas & 2-Hand Tear-Open Holographic Portal FX

const PALETTES = {
  arcane: { primary: '#56ff8f', secondary: '#ffd56b', glow: '#3dff9b', bg: 'rgba(6, 36, 22, 0.88)' },
  cyber: { primary: '#007ba7', secondary: '#ff2d95', glow: '#ff2d95', bg: 'rgba(10, 10, 10, 0.90)' },
  wildhouse: { primary: '#dde6da', secondary: '#ff2e8a', glow: '#ff2e8a', bg: 'rgba(18, 48, 42, 0.90)' },
  canyon: { primary: '#eadbc8', secondary: '#19d3c5', glow: '#19d3c5', bg: 'rgba(43, 23, 16, 0.90)' },
  northfall: { primary: '#dce7f0', secondary: '#ffd21f', glow: '#ffd21f', bg: 'rgba(44, 53, 64, 0.90)' },
  emerald: { primary: '#2aff9d', secondary: '#22e3ff', glow: '#4dffad', bg: 'rgba(4, 30, 22, 0.88)' },
  cyan: { primary: '#22e3ff', secondary: '#ffae38', glow: '#5ef6ff', bg: 'rgba(4, 18, 34, 0.88)' },
};

export function unwrapAngleDelta(cur, prev) {
  if (prev == null || !Number.isFinite(prev)) return 0;
  return Math.atan2(Math.sin(cur - prev), Math.cos(cur - prev));
}

export function computePalmOrientation(lm) {
  const dx = (1 - lm[17].x) - (1 - lm[5].x);
  const dy = lm[17].y - lm[5].y;
  const rollAngle = Math.atan2(dy, dx);
  const palmSpan = Math.hypot(lm[9].x - lm[0].x, lm[9].y - lm[0].y);
  const knuckleSpan = Math.hypot(lm[17].x - lm[5].x, lm[17].y - lm[5].y);
  const tiltScale = Math.max(0.42, Math.min(1.0, knuckleSpan / Math.max(0.04, palmSpan * 0.85)));
  return { rollAngle, tiltScale };
}

export function drawPalmMandala(ctx, lm, w, h, nowMs, themeKey = 'arcane', motion = null) {
  const pal = PALETTES[themeKey] || PALETTES.arcane;
  const cx = (1 - (lm[0].x + lm[9].x) * 0.5) * w;
  const cy = ((lm[0].y + lm[9].y) * 0.5) * h;
  const palmSpan = Math.hypot((lm[9].x - lm[0].x) * w, (lm[9].y - lm[0].y) * h);
  const spinEnergy = Math.max(0, Math.min(2, Number(motion?.spinEnergy || 0)));
  const surgeFlash = Math.max(0, Math.min(1, Number(motion?.surgeFlash || 0)));
  const handRoll = Number(motion?.rollAngle || 0);
  const tiltScale = Number(motion?.tiltScale || 1);
  const r = Math.max(48, Math.min(225, palmSpan * (1.15 + spinEnergy * 0.14 + surgeFlash * 0.22)));

  const t = nowMs * 0.0014 + handRoll * 1.4;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, 0.72 + 0.28 * tiltScale);
  ctx.shadowBlur = 22 + spinEnergy * 14 + surgeFlash * 18;
  ctx.shadowColor = surgeFlash > 0.2 ? pal.secondary : pal.glow;

  // Surge shockwave ring on wrist-rotation action
  if (surgeFlash > 0.05) {
    ctx.save();
    ctx.strokeStyle = pal.secondary;
    ctx.globalAlpha = surgeFlash * 0.85;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(0, 0, r * (1.12 + (1 - surgeFlash) * 0.45), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Outer dashed circle synced with real hand twist
  ctx.save();
  ctx.rotate(t);
  ctx.strokeStyle = pal.primary;
  ctx.lineWidth = 3 + spinEnergy * 0.9;
  ctx.setLineDash([16, 9]);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  // Radial rune ticks around rim
  ctx.setLineDash([]);
  ctx.lineWidth = 2;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.84, Math.sin(a) * r * 0.84);
    ctx.lineTo(Math.cos(a) * r * 0.96, Math.sin(a) * r * 0.96);
    ctx.stroke();
  }
  ctx.restore();

  // Dual counter-rotating octagram squares reactive to wrist angle
  for (let sq = 0; sq < 2; sq++) {
    ctx.save();
    ctx.rotate(-t * 1.35 - handRoll * 0.8 + (sq * Math.PI) / 4);
    ctx.strokeStyle = sq === 0 ? pal.secondary : pal.primary;
    ctx.lineWidth = 2.4;
    const s = r * 0.62;
    ctx.strokeRect(-s, -s, s * 2, s * 2);
    ctx.restore();
  }

  // Inner hexagon + core glow
  ctx.save();
  ctx.rotate(t * 2.1 + handRoll);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const x = Math.cos(a) * r * 0.44;
    const y = Math.sin(a) * r * 0.44;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 0.42);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
  grad.addColorStop(0.35, `${pal.primary}55`);
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

export function drawTearPortal(ctx, p1, p2, w, h, nowMs, telemetry = null, themeKey = 'arcane') {
  const pal = PALETTES[themeKey] || PALETTES.arcane;
  const left = p1.x <= p2.x ? p1 : p2;
  const right = p1.x <= p2.x ? p2 : p1;
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const span = Math.hypot(dx, dy);
  if (span < 90) return;

  const angle = Math.atan2(dy, dx);
  const cx = (left.x + right.x) * 0.5;
  const cy = (left.y + right.y) * 0.5;
  const pw = Math.min(w * 0.88, span * 1.02);
  const ph = Math.max(120, Math.min(h * 0.58, pw * 0.46));
  const t = nowMs * 0.002;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  // Clipped illuminated holographic portal viewport
  ctx.save();
  ctx.beginPath();
  ctx.rect(-pw / 2, -ph / 2, pw, ph);
  ctx.clip();

  const radGrad = ctx.createRadialGradient(0, 0, ph * 0.1, 0, 0, pw * 0.6);
  radGrad.addColorStop(0, 'rgba(18, 92, 62, 0.94)');
  radGrad.addColorStop(0.55, pal.bg);
  radGrad.addColorStop(1, 'rgba(2, 10, 14, 0.94)');
  ctx.fillStyle = radGrad;
  ctx.fillRect(-pw / 2, -ph / 2, pw, ph);

  // Dimensional energy vortex rings inside portal
  ctx.strokeStyle = `${pal.primary}88`;
  ctx.lineWidth = 1.6;
  for (let i = 1; i <= 4; i++) {
    const rr = ((i * 38 + (t * 40) % 38) / 160) * Math.min(pw, ph) * 0.65;
    ctx.beginPath();
    ctx.arc(0, 0, rr, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Sweeping dimensional scan lines + stars
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 18; i++) {
    const sx = Math.sin(i * 12.7 + t * 0.4) * pw * 0.46;
    const sy = Math.cos(i * 7.3 + t * 0.3) * ph * 0.42;
    ctx.globalAlpha = 0.45 + 0.45 * Math.sin(t * 2 + i);
    ctx.fillRect(sx, sy, 2.2, 2.2);
  }
  ctx.globalAlpha = 1;

  // Live Jarvis Telemetry overlay inside the torn-open portal
  ctx.textAlign = 'center';
  ctx.font = '700 13px Menlo, monospace';
  ctx.fillStyle = pal.secondary;
  ctx.fillText('DIMENSIONAL VIEWPORT // J.A.R.V.I.S.', 0, -ph * 0.14);

  ctx.font = '600 11px Menlo, monospace';
  ctx.fillStyle = '#dffcf0';
  if (telemetry) {
    ctx.fillText(
      `CPU ${telemetry.cpu_percent}%  |  RAM ${telemetry.ram_used_gb}/${telemetry.ram_total_gb} GB  |  DISK ${telemetry.disk_percent}%`,
      0,
      ph * 0.06
    );
    ctx.fillStyle = pal.primary;
    ctx.fillText(
      `ACTIVE: ${telemetry.active_app || 'JARVIS'}  •  SPAN ${Math.round(pw)}×${Math.round(ph)}`,
      0,
      ph * 0.25
    );
  } else {
    ctx.fillText(`PORTAL SPAN ${Math.round(pw)}×${Math.round(ph)} • MOVE HANDS TO TILT & SCALE`, 0, ph * 0.1);
  }
  ctx.restore();

  // Outer glowing border + energy corner brackets
  ctx.shadowBlur = 24;
  ctx.shadowColor = pal.glow;
  ctx.strokeStyle = pal.primary;
  ctx.lineWidth = 3;
  ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);

  ctx.strokeStyle = pal.secondary;
  ctx.lineWidth = 2;
  const br = 16;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const x = sx * (pw / 2);
    const y = sy * (ph / 2);
    ctx.beginPath();
    ctx.moveTo(x - sx * br, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y - sy * br);
    ctx.stroke();
  }

  ctx.restore();
}
