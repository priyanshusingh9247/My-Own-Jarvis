import { createJarvisPet } from '/pet.js';

const THEMES = new Set(['cyan', 'cyber', 'aurora', 'crimson', 'northfall', 'phantom']);

function applyTheme(theme) {
  if (typeof theme === 'string' && THEMES.has(theme)) {
    document.body.setAttribute('data-theme', theme);
  }
}

let petX = 0;
let petY = 0;

const pet = createJarvisPet({
  mode: 'floating',
  mountEl: document.body,
  onSaveState: async (patch) => {
    try {
      await fetch('/api/pet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    } catch {}
    if (window.jarvisDesktop?.setPetFloating && typeof patch.floating === 'boolean') {
      window.jarvisDesktop.setPetFloating(patch.floating && patch.enabled !== false);
    }
    if (window.jarvisDesktop?.setPetFloating && patch.enabled === false) {
      window.jarvisDesktop.setPetFloating(false);
    }
  },
  onQuickAsk: () => {
    if (window.jarvisDesktop?.summon) window.jarvisDesktop.summon();
  },
  onToggleFloat: (nextFloat) => {
    if (window.jarvisDesktop?.setPetFloating) window.jarvisDesktop.setPetFloating(Boolean(nextFloat));
  },
  onInteractiveChange: (interactive) => {
    if (window.jarvisDesktop?.setPetIgnoreMouse) {
      window.jarvisDesktop.setPetIgnoreMouse(!interactive);
    }
  },
  onDragMoveWindow: (dx, dy) => {
    if (window.jarvisDesktop?.movePetBy) {
      window.jarvisDesktop.movePetBy(dx, dy);
    }
  },
  onRoamStepWindow: (dx) => {
    if (window.jarvisDesktop?.roamPetStep) {
      window.jarvisDesktop.roamPetStep(dx);
    }
  },
  getFloatBounds: () => ({ x: petX, y: petY }),
});

if (window.jarvisDesktop?.onPetBounce) {
  window.jarvisDesktop.onPetBounce(() => pet.bounceDirection());
}

if (window.jarvisDesktop?.setPetIgnoreMouse) {
  window.jarvisDesktop.setPetIgnoreMouse(true);
}

let wsRetry = 0;
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onmessage = (evt) => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch { return; }
    if (msg.type === 'init' && msg.settings) {
      if (msg.settings.hud_theme) applyTheme(msg.settings.hud_theme);
      if (msg.settings.owner_name) pet.setOwnerName(msg.settings.owner_name);
      if (msg.settings.pet) pet.applyState(msg.settings.pet);
    } else if (msg.type === 'hud_command') {
      if (msg.theme) applyTheme(msg.theme);
      if (msg.thinking === true) pet.setJarvisState('thinking', 'Thinking...');
      else if (msg.thinking === false) pet.setJarvisState('idle');
    } else if (msg.type === 'pet_update') {
      if (msg.pet) pet.applyState(msg.pet, msg.action);
      if (window.jarvisDesktop?.setPetFloating && msg.pet) {
        window.jarvisDesktop.setPetFloating(Boolean(msg.pet.enabled && msg.pet.floating));
      }
    } else if (msg.type === 'listening') {
      pet.setJarvisState(msg.active ? 'listening' : 'idle', msg.active ? 'Listening...' : '');
    } else if (msg.type === 'tts_state') {
      pet.setJarvisState(msg.speaking ? 'speaking' : 'idle');
    } else if (msg.type === 'timer_alert') {
      pet.triggerAction('jump');
      pet.showBubble('Timer done!', 2800);
    } else if (msg.type === 'clap_detected') {
      pet.triggerAction('wave');
    }
  };
  ws.onclose = () => {
    wsRetry = Math.min(wsRetry + 1, 6);
    setTimeout(connectWs, 600 * wsRetry);
  };
}
connectWs();
