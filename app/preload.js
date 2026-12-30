const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisDesktop', {
  summon: () => ipcRenderer.send('jarvis:summon'),
  setFullscreen: (flag) => ipcRenderer.send('jarvis:fullscreen', flag),
  setOverlayMode: (flag) => ipcRenderer.send('jarvis:overlay', Boolean(flag)),
  setIslandMode: (flag) => ipcRenderer.send('jarvis:island', Boolean(flag)),
  setIslandExpanded: (flag) => ipcRenderer.send('jarvis:island-expand', Boolean(flag)),
  onFocusIsland: (cb) => ipcRenderer.on('jarvis:focus-island', cb),
  minimizeToTray: () => ipcRenderer.send('jarvis:minimize'),
  quitApp: () => ipcRenderer.send('jarvis:quit'),
});
