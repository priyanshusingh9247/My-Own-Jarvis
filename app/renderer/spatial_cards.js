// Spatial Floating Holographic Cards (Pinch to Move, Two-Hand Zoom, Double-Pinch Focus)

export class SpatialCardManager {
  constructor(layerEl) {
    this.layer = layerEl;
    this.active = false;
    this.cards = [
      { id: 'msg', title: 'INCOMING.MSG', body: 'Ready, sir. Hand-link telemetry active.', x: 0.34, y: 0.16, scale: 1.0, focused: false },
      { id: 'sys', title: 'SYS.TELEMETRY', body: 'CPU: --%\nRAM: -- GB\nDISK: --%', x: 0.66, y: 0.22, scale: 1.0, focused: false },
      { id: 'ml', title: 'AI // ML STACK', body: 'GestureMLP: 12 Classes\nSigil Engine: $1+$P Hybrid\nHybrid RAG: BM25+Cosine', x: 0.36, y: 0.62, scale: 1.0, focused: false },
      { id: 'log', title: 'VOICE.COMMAND', body: 'Say "Solve screen", "Show Transformer", or pinch to drag cards.', x: 0.68, y: 0.64, scale: 1.0, focused: false },
    ];
    this.domMap = new Map();
    this.grabs = [null, null]; // { cardId, offsetX, offsetY }
    this.prevWasPinched = [false, false];
    this.lastPinchEndTs = [0, 0];
    this.lastPinchCard = [null, null];
    this.prevDualSpan = null;
    this.prevDualScale = 1.0;
    this.dualCardId = null;
    this._buildDom();
  }

  _buildDom() {
    if (!this.layer) return;
    this.layer.textContent = '';
    for (const c of this.cards) {
      const cardEl = document.createElement('div');
      cardEl.className = 'spatial-card';
      cardEl.dataset.cardId = c.id;

      const headEl = document.createElement('div');
      headEl.className = 'spatial-card-head';
      const titleEl = document.createElement('span');
      titleEl.textContent = String(c.title || '');
      const tagEl = document.createElement('span');
      tagEl.className = 'spatial-tag';
      tagEl.textContent = 'PINCH // DRAG';
      headEl.appendChild(titleEl);
      headEl.appendChild(tagEl);

      const bodyEl = document.createElement('div');
      bodyEl.className = 'spatial-card-body';

      cardEl.appendChild(headEl);
      cardEl.appendChild(bodyEl);
      this.layer.appendChild(cardEl);
      this.domMap.set(c.id, cardEl);
    }
    this.render();
  }

  setActive(flag) {
    this.active = Boolean(flag);
    if (this.layer) {
      this.layer.classList.toggle('hidden', !this.active);
    }
    if (!this.active) {
      this.grabs = [null, null];
      this.prevDualSpan = null;
    } else {
      this.render();
    }
  }

  updateCardContent(id, bodyText, title = null) {
    const c = this.cards.find((x) => x.id === id);
    if (!c) return;
    c.body = bodyText;
    if (title) c.title = title;
    this.render();
  }

  _hitCard(px, py) {
    // Check front-most (focused first, then reverse visual order)
    const ordered = [...this.cards].sort((a, b) => (a.focused ? 1 : 0) - (b.focused ? 1 : 0));
    for (let i = ordered.length - 1; i >= 0; i--) {
      const c = ordered[i];
      const el = this.domMap.get(c.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (px >= r.left - 18 && px <= r.right + 18 && py >= r.top - 18 && py <= r.bottom + 18) {
        return c;
      }
    }
    return null;
  }

  updateHands(hands, analyses, w, h, topOffsetPx = 48, nowMs = performance.now(), ctx = null) {
    if (!this.active) return null;
    const activeGrabPositions = [];

    for (let hi = 0; hi < 2; hi++) {
      const lm = hands[hi];
      const info = analyses[hi];
      const pinched = Boolean(lm && info && info.activePinch === 'index');
      if (!pinched) {
        if (this.prevWasPinched[hi]) {
          this.prevWasPinched[hi] = false;
          this.lastPinchEndTs[hi] = nowMs;
        }
        this.grabs[hi] = null;
        continue;
      }

      const rect = ctx?.canvas?.getBoundingClientRect() || { left: 0, top: topOffsetPx, width: w, height: h };
      const mx = 1 - (lm[4].x + lm[8].x) * 0.5;
      const my = (lm[4].y + lm[8].y) * 0.5;
      const px = rect.left + mx * rect.width;
      const py = rect.top + my * rect.height;
      const nx = mx;
      const ny = my;
      activeGrabPositions.push({ hi, px, py, nx, ny });

      if (!this.prevWasPinched[hi]) {
        this.prevWasPinched[hi] = true;
        const hit = this._hitCard(px, py);
        if (hit) {
          const isDouble =
            this.lastPinchCard[hi] === hit.id && nowMs - this.lastPinchEndTs[hi] < 460;
          this.lastPinchCard[hi] = hit.id;
          if (isDouble) {
            hit.focused = !hit.focused;
            if (hit.focused) {
              for (const other of this.cards) if (other.id !== hit.id) other.focused = false;
            }
            this.grabs[hi] = null;
            this.render();
          } else {
            this.grabs[hi] = {
              cardId: hit.id,
              offX: hit.x - nx,
              offY: hit.y - ny,
            };
          }
        }
      }
    }

    // Two Hands = Zoom Card when both hands pinch
    if (
      activeGrabPositions.length === 2 &&
      this.grabs[0] &&
      this.grabs[1] &&
      this.grabs[0].cardId === this.grabs[1].cardId
    ) {
      const target = this.cards.find((c) => c.id === this.grabs[0].cardId);
      const span = Math.hypot(
        activeGrabPositions[0].px - activeGrabPositions[1].px,
        activeGrabPositions[0].py - activeGrabPositions[1].py
      );
      if (target && span > 28) {
        if (this.prevDualSpan && this.dualCardId === target.id) {
          const ratio = span / this.prevDualSpan;
          target.scale = Math.max(0.75, Math.min(1.85, this.prevDualScale * ratio));
        } else {
          this.prevDualSpan = span;
          this.prevDualScale = target.scale;
          this.dualCardId = target.id;
        }
      }
      this.render();
      if (ctx) this._drawReticles(ctx, activeGrabPositions, h, w, topOffsetPx);
      return 'SPATIAL // 2H ZOOM CARD';
    }
    this.prevDualSpan = null;
    this.dualCardId = null;

    // Single or Independent Dual-Hand Dragging
    let movedAny = false;
    for (const gp of activeGrabPositions) {
      const g = this.grabs[gp.hi];
      if (!g) continue;
      const card = this.cards.find((c) => c.id === g.cardId);
      if (card) {
        card.x = Math.max(0.14, Math.min(0.86, gp.nx + g.offX));
        card.y = Math.max(0.14, Math.min(0.86, gp.ny + g.offY));
        movedAny = true;
      }
    }
    if (movedAny) {
      this.render();
      if (ctx) this._drawReticles(ctx, activeGrabPositions, h, w, topOffsetPx);
      return activeGrabPositions.length >= 2 ? 'SPATIAL // DUAL CARD DRAG' : 'SPATIAL // PINCH DRAG';
    }
    return null;
  }

  _drawReticles(ctx, grabs, h, w, topOffsetPx) {
    ctx.save();
    for (const g of grabs) {
      const cy = g.ny * ctx.canvas.height;
      const cx = g.nx * ctx.canvas.width;
      ctx.strokeStyle = '#6cf8ff';
      ctx.lineWidth = 2.5;
      ctx.shadowBlur = 14;
      ctx.shadowColor = '#22e3ff';
      ctx.beginPath();
      ctx.arc(cx, cy, 18, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  render() {
    for (const c of this.cards) {
      const el = this.domMap.get(c.id);
      if (!el) continue;
      el.classList.toggle('focused', c.focused);
      const isGrabbed = this.grabs.some((g) => g && g.cardId === c.id);
      el.classList.toggle('grabbed', isGrabbed);
      el.style.left = c.focused ? '50%' : `${c.x * 100}%`;
      el.style.top = c.focused ? '48%' : `${c.y * 100}%`;
      const sc = c.focused ? 1.32 : c.scale;
      el.style.transform = `translate(-50%, -50%) scale(${sc.toFixed(3)})`;
      const bodyEl = el.querySelector('.spatial-card-body');
      if (bodyEl) bodyEl.textContent = c.body;
    }
  }
}
