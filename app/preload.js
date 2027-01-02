const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisDesktop', {
  summon: () => ipcRenderer.send('jarvis:summon'),
  setFullscreen: (flag) => ipcRenderer.send('jarvis:fullscreen', flag),
  setOverlayMode: (flag) => ipcRenderer.send('jarvis:overlay', Boolean(flag)),
  setIslandMode: (flag) => ipcRenderer.send('jarvis:island', Boolean(flag)),
  setIslandExpanded: (flag) => ipcRenderer.send('jarvis:island-expand', Boolean(flag)),
  onFocusIsland: (cb) => ipcRenderer.on('jarvis:focus-island', cb),
  setPetFloating: (flag) => ipcRenderer.send('jarvis:pet-float', Boolean(flag)),
  setPetIgnoreMouse: (flag) => ipcRenderer.send('jarvis:pet-ignore-mouse', Boolean(flag)),
  movePetBy: (dx, dy) => ipcRenderer.send('jarvis:pet-move', { dx: Number(dx) || 0, dy: Number(dy) || 0 }),
  roamPetStep: (dx) => ipcRenderer.send('jarvis:pet-roam-step', Number(dx) || 0),
  onPetBounce: (cb) => ipcRenderer.on('jarvis:pet-bounce', cb),
  minimizeToTray: () => ipcRenderer.send('jarvis:minimize'),
  quitApp: () => ipcRenderer.send('jarvis:quit'),
});
