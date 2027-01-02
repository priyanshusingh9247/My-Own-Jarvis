const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerSaveBlocker,
  screen,
  session,
  systemPreferences,
} = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const LOG_PATH = path.join(DATA_DIR, 'electron_main.log');
const SESSION_TOKEN_PATH = path.join(DATA_DIR, '.jarvis_session_token');
let apiToken = '';

function logMain(level, ...parts) {
  const line = `[${new Date().toISOString()}] [${level}] ${parts.map((p) => (p && p.stack) ? p.stack : String(p)).join(' ')}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true, mode: 0o700 });
    fs.appendFileSync(LOG_PATH, line, { mode: 0o600 });
    fs.chmodSync(LOG_PATH, 0o600);
  } catch {}
  if (level === 'ERROR') console.error(line.trim());
  else console.log(line.trim());
}

function readPersistedApiToken() {
  try {
    if (fs.existsSync(SESSION_TOKEN_PATH)) {
      const tok = fs.readFileSync(SESSION_TOKEN_PATH, 'utf8').trim();
      if (tok.length >= 32) return tok;
    }
  } catch {}
  return '';
}

function initApiTokenForSpawn() {
  apiToken = crypto.randomBytes(32).toString('base64url');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(DATA_DIR, 0o700);
    fs.writeFileSync(SESSION_TOKEN_PATH, `${apiToken}\n`, { mode: 0o600 });
    fs.chmodSync(SESSION_TOKEN_PATH, 0o600);
  } catch {}
  return apiToken;
}

process.on('uncaughtException', (err) => {
  logMain('ERROR', 'uncaughtException:', err);
});

process.on('unhandledRejection', (err) => {
  logMain('ERROR', 'unhandledRejection:', err);
});
const ASSETS_DIR = path.join(__dirname, 'assets');
const BACKEND_PORT = 8765;
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const OLLAMA_URL = 'http://127.0.0.1:11434/api/tags';

let mainWindow = null;
let islandWindow = null;
let petWindow = null;
let petEnabled = true;
let petFloating = false;
let petFloatHoldUntil = 0;
let petRoamAccumX = 0;
let tray = null;
let backendProc = null;
let ollamaProc = null;
let isQuitting = false;
let currentMode = 'main';
let micEnabled = true;
let cameraEnabled = true;
let languageMode = 'auto';
let ttsVoice = 'bm_george';
let speechStyle = 'natural';
let proactiveAlerts = true;
let hudTheme = 'cyan';
let savedHudBounds = null;
let windowLayout = 'full'; // 'full' | 'overlay' | 'island'
let islandExpanded = false;
let pendingLayoutAfterFullscreen = null;
let layoutHoldUntil = 0;

// Keep Chromium vision loop unthrottled when other macOS apps have focus
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Ensure only a single Jarvis instance runs; clicking the app or running `jarvis` focuses it.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function httpGetOk(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function postBackend(endpoint, body) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body || {});
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    };
    if (apiToken) headers['X-Jarvis-Token'] = apiToken;
    const req = http.request(
      `${BACKEND_URL}${endpoint}`,
      {
        method: 'POST',
        headers,
        timeout: 2500,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.write(payload);
    req.end();
  });
}

function fetchHealth() {
  return new Promise((resolve) => {
    const headers = apiToken ? { 'X-Jarvis-Token': apiToken } : {};
    const req = http.get(`${BACKEND_URL}/api/health`, { headers, timeout: 1500 }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function ensureOllamaRunning() {
  if (await httpGetOk(OLLAMA_URL, 1000)) return;
  const ollamaBins = process.platform === 'win32'
    ? [
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
        'ollama.exe',
        'ollama',
      ]
    : ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', 'ollama'];
  for (const bin of ollamaBins) {
    try {
      ollamaProc = spawn(bin, ['serve'], { stdio: 'ignore', detached: false });
      ollamaProc.on('error', () => {});
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 300));
        if (await httpGetOk(OLLAMA_URL, 800)) return;
      }
      break;
    } catch {
      // try next
    }
  }
}

async function startBackend() {
  if (await httpGetOk(`${BACKEND_URL}/api/health`, 1000)) {
    apiToken = readPersistedApiToken();
    return;
  }

  initApiTokenForSpawn();
  const isWin = process.platform === 'win32';
  const pyPath = isWin
    ? path.join(ROOT_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(ROOT_DIR, '.venv', 'bin', 'python');
  const spawnPath = isWin
    ? (process.env.PATH || '')
    : `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`;
  backendProc = spawn(pyPath, ['-m', 'backend.main'], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PATH: spawnPath,
      PYTHONUNBUFFERED: '1',
      JARVIS_API_TOKEN: apiToken,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  backendProc.stderr.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) {
      console.error('[jarvis-backend]', text);
      logMain('ERROR', '[jarvis-backend]', text);
    }
  });

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (await httpGetOk(`${BACKEND_URL}/api/health`, 800)) return;
  }
}

async function requestMacMediaPermissions() {
  if (process.platform !== 'darwin') return;
  try {
    if (systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
      await systemPreferences.askForMediaAccess('microphone');
    }
    if (systemPreferences.getMediaAccessStatus('camera') === 'not-determined') {
      await systemPreferences.askForMediaAccess('camera');
    }
  } catch (err) {
    console.warn('[permissions]', err);
  }
}

function showHud() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (windowLayout === 'island') {
    windowLayout = 'full';
    currentMode = 'main';
    layoutHoldUntil = Date.now() + 3000;
    if (islandWindow && !islandWindow.isDestroyed()) {
      if (islandWindow.isVisibleOnAllWorkspaces()) {
        islandWindow.setVisibleOnAllWorkspaces(false);
      }
      if (islandWindow.isVisible()) islandWindow.hide();
    }
    postBackend('/api/hud', { mode: 'main' });
  }
  mainWindow.setResizable(true);
  mainWindow.setMaximizable(true);
  mainWindow.setFullScreenable(true);
  if (typeof mainWindow.setWindowButtonVisibility === 'function') {
    mainWindow.setWindowButtonVisibility(true);
  }
  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  refreshTrayMenu();
}

function hideHud() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
  mainWindow.hide();
  refreshTrayMenu();
}

function toggleHud() {
  if (!mainWindow) return;
  if (windowLayout === 'island') {
    showHud();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    hideHud();
  } else {
    showHud();
  }
}

function getIslandBounds(expanded) {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = 540;
  const h = expanded ? 248 : 56;
  return {
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + 4),
    width: w,
    height: h,
  };
}

function createIslandWindow() {
  if (islandWindow && !islandWindow.isDestroyed()) return islandWindow;
  const b = getIslandBounds(false);
  islandWindow = new BrowserWindow({
    ...b,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    show: false,
    title: 'J.A.R.V.I.S. Notch',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  });
  islandWindow.setAlwaysOnTop(true, 'screen-saver');
  islandWindow.loadURL(`${BACKEND_URL}?view=island`);
  islandWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      islandWindow.hide();
    }
  });
  return islandWindow;
}

const PET_WIN_W = 316;
const PET_WIN_H = 410;

function getPetDefaultBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(wa.x + 28),
    y: Math.round(wa.y + wa.height - PET_WIN_H + 4),
    width: PET_WIN_W,
    height: PET_WIN_H,
  };
}

function createPetWindow() {
  if (petWindow && !petWindow.isDestroyed()) return petWindow;
  const b = getPetDefaultBounds();
  petWindow = new BrowserWindow({
    ...b,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    show: false,
    title: 'J.A.R.V.I.S. Desk Pet',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  });
  petWindow.setAlwaysOnTop(true, 'floating');
  petWindow.setIgnoreMouseEvents(true, { forward: true });
  petWindow.loadURL(`${BACKEND_URL}/pet_win.html`);
  petWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      petWindow.hide();
    }
  });
  return petWindow;
}

function setPetWindowVisible(showFloat) {
  petFloating = Boolean(showFloat);
  if (petFloating && petEnabled) {
    const pw = createPetWindow();
    pw.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin' && !pw.isVisibleOnAllWorkspaces()) {
      pw.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    if (!pw.isVisible()) {
      pw.setBounds(getPetDefaultBounds());
      pw.showInactive();
    }
  } else if (petWindow && !petWindow.isDestroyed()) {
    if (process.platform === 'darwin' && petWindow.isVisibleOnAllWorkspaces()) {
      petWindow.setVisibleOnAllWorkspaces(false);
    }
    if (petWindow.isVisible()) petWindow.hide();
  }
  refreshTrayMenu();
}

function movePetWindowBy(dx, dy) {
  if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
  const cur = petWindow.getBounds();
  const disp = screen.getDisplayMatching(cur).workArea;
  const nx = Math.round(Math.max(disp.x - 96, Math.min(disp.x + disp.width - PET_WIN_W + 96, cur.x + dx)));
  const ny = Math.round(Math.max(disp.y - 210, Math.min(disp.y + disp.height - PET_WIN_H + 10, cur.y + dy)));
  petWindow.setBounds({ x: nx, y: ny, width: PET_WIN_W, height: PET_WIN_H }, false);
}

function roamPetWindowStep(dx) {
  if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
  if (!Number.isFinite(dx) || Math.abs(dx) > 40) return;
  petRoamAccumX += dx;
  if (Math.abs(petRoamAccumX) < 1) return;
  const step = Math.trunc(petRoamAccumX);
  petRoamAccumX -= step;
  const cur = petWindow.getBounds();
  const disp = screen.getDisplayMatching(cur).workArea;
  const minX = disp.x - 76;
  const maxX = disp.x + disp.width - PET_WIN_W + 76;
  let nx = cur.x + step;
  let bounced = false;
  if (nx <= minX) { nx = minX; bounced = true; }
  if (nx >= maxX) { nx = maxX; bounced = true; }
  petWindow.setBounds({ x: nx, y: cur.y, width: PET_WIN_W, height: PET_WIN_H }, false);
  if (bounced) {
    petWindow.webContents.send('jarvis:pet-bounce');
  }
}

function setWindowLayout(layout) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const prevLayout = windowLayout;
  if (layout === prevLayout) return;

  if (prevLayout === 'full' && mainWindow.isFullScreen()) {
    pendingLayoutAfterFullscreen = layout;
    if (layout !== 'full') {
      mainWindow.once('leave-full-screen', () => {
        const target = pendingLayoutAfterFullscreen;
        pendingLayoutAfterFullscreen = null;
        if (target && target !== 'full') setWindowLayout(target);
      });
      mainWindow.setFullScreen(false);
    }
    return;
  }

  if (prevLayout === 'full') {
    const b = mainWindow.getBounds();
    if (b.width >= 1080 && b.height >= 700) {
      savedHudBounds = b;
    }
  }
  windowLayout = layout;
  layoutHoldUntil = Date.now() + 3000;
  const wa = screen.getPrimaryDisplay().workArea;

  if (layout === 'island') {
    islandExpanded = false;
    if (mainWindow.isVisible()) mainWindow.hide();
    const iw = createIslandWindow();
    iw.setAlwaysOnTop(true, 'screen-saver');
    if (!iw.isVisibleOnAllWorkspaces()) {
      iw.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    iw.setBounds(getIslandBounds(false));
    if (!iw.isVisible()) iw.showInactive();
    refreshTrayMenu();
    return;
  }

  if (islandWindow && !islandWindow.isDestroyed()) {
    if (islandWindow.isVisibleOnAllWorkspaces()) {
      islandWindow.setVisibleOnAllWorkspaces(false);
    }
    if (islandWindow.isVisible()) islandWindow.hide();
  }

  // Unlock resize/maximize before applying target minimumSize & bounds across any transition
  mainWindow.setResizable(true);
  mainWindow.setMaximizable(true);

  if (layout === 'overlay') {
    mainWindow.setMinimumSize(320, 210);
    mainWindow.setFullScreenable(false);
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    if (!mainWindow.isVisibleOnAllWorkspaces()) {
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    mainWindow.setOpacity(0.94);
    mainWindow.setBounds({
      x: Math.round(wa.x + wa.width - 376),
      y: Math.round(wa.y + wa.height - 256),
      width: 360,
      height: 240,
    });
    mainWindow.setResizable(false);
    mainWindow.setMaximizable(false);
    if (typeof mainWindow.setWindowButtonVisibility === 'function') {
      mainWindow.setWindowButtonVisibility(true);
    }
    if (!mainWindow.isVisible()) mainWindow.showInactive();
  } else {
    mainWindow.setFullScreenable(true);
    if (typeof mainWindow.setWindowButtonVisibility === 'function') {
      mainWindow.setWindowButtonVisibility(true);
    }
    mainWindow.setOpacity(1.0);
    if (mainWindow.isVisibleOnAllWorkspaces()) {
      mainWindow.setVisibleOnAllWorkspaces(false);
    }
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(1080, 700);
    if (prevLayout === 'overlay') {
      const restore =
        savedHudBounds && savedHudBounds.width >= 1080 && savedHudBounds.height >= 700
          ? savedHudBounds
          : { width: 1440, height: 900 };
      mainWindow.setBounds(restore);
      if (!savedHudBounds) mainWindow.center();
    }
    showHud();
  }
  refreshTrayMenu();
}

function setIslandExpanded(expanded) {
  if (!islandWindow || islandWindow.isDestroyed() || windowLayout !== 'island') return;
  const next = Boolean(expanded);
  if (next === islandExpanded) return;
  islandExpanded = next;
  islandWindow.setBounds(getIslandBounds(next));
}

async function toggleOverlayMode() {
  const next = currentMode === 'overlay' ? 'main' : 'overlay';
  currentMode = next;
  setWindowLayout(next === 'overlay' ? 'overlay' : 'full');
  await postBackend('/api/hud', { mode: next });
  refreshTrayMenu();
}

async function toggleIslandMode() {
  const next = currentMode === 'island' ? 'main' : 'island';
  currentMode = next;
  setWindowLayout(next === 'island' ? 'island' : 'full');
  await postBackend('/api/hud', { mode: next });
  refreshTrayMenu();
}

async function quickAskNotch() {
  if (currentMode !== 'island') {
    currentMode = 'island';
    setWindowLayout('island');
    await postBackend('/api/hud', { mode: 'island' });
  }
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.show();
    islandWindow.focus();
    islandWindow.webContents.send('jarvis:focus-island');
  }
  refreshTrayMenu();
}

async function quickSolveScreen() {
  if (currentMode !== 'island') {
    currentMode = 'island';
    setWindowLayout('island');
    await postBackend('/api/hud', { mode: 'island' });
  }
  if (islandWindow && !islandWindow.isDestroyed() && !islandWindow.isVisible()) {
    islandWindow.showInactive();
  }
  await postBackend('/api/chat', {
    text: 'Inspect my active Mac screen and solve or answer the question shown concisely.',
    speak: true,
  });
}

async function toggleHolodesk() {
  setWindowLayout('full');
  showHud();
  const next = currentMode === 'holodesk' ? 'main' : 'holodesk';
  currentMode = next;
  await postBackend('/api/hud', { mode: next });
  refreshTrayMenu();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    title: 'J.A.R.V.I.S.',
    icon: path.join(ASSETS_DIR, 'jarvis.png'),
    backgroundColor: '#020912',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 14 },
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(BACKEND_URL);
  mainWindow.once('ready-to-show', () => {
    showHud();
    if (process.argv.includes('--holodesk')) {
      setTimeout(() => {
        postBackend('/api/hud', { mode: 'holodesk' });
      }, 350);
    }
  });

  mainWindow.on('show', refreshTrayMenu);
  mainWindow.on('hide', refreshTrayMenu);

  mainWindow.on('close', (event) => {
    if (!isQuitting && process.platform === 'darwin') {
      event.preventDefault();
      hideHud();
    }
  });
}

function buildAppMenu() {
  const template = [
    {
      label: 'J.A.R.V.I.S.',
      submenu: [
        { label: 'Show J.A.R.V.I.S. HUD', accelerator: 'CommandOrControl+Shift+J', click: showHud },
        { label: 'Hide to Menu Bar', accelerator: 'CommandOrControl+W', click: hideHud },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { type: 'separator' },
        {
          label: 'Quit J.A.R.V.I.S.',
          accelerator: 'CommandOrControl+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'Controls',
      submenu: [
        { label: 'Toggle Holodesk', accelerator: 'CommandOrControl+Shift+H', click: toggleHolodesk },
        { label: 'Toggle All-Apps Gesture Overlay', accelerator: 'CommandOrControl+Shift+G', click: toggleOverlayMode },
        { label: 'Toggle Top Notch Island', accelerator: 'CommandOrControl+Shift+I', click: toggleIslandMode },
        {
          label: 'Main Circular HUD',
          click: () => {
            setWindowLayout('full');
            showHud();
            currentMode = 'main';
            postBackend('/api/hud', { mode: 'main' });
          },
        },
        {
          label: 'Standby Mode',
          click: () => {
            showHud();
            currentMode = 'standby';
            postBackend('/api/hud', { mode: 'standby' });
          },
        },
        { type: 'separator' },
        {
          label: 'Toggle Fullscreen',
          accelerator: 'Control+Command+F',
          click: () => {
            if (mainWindow) {
              showHud();
              mainWindow.setFullScreen(!mainWindow.isFullScreen());
            }
          },
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const hotkeyStatus = {};

function registerHotkey(accelerator, handler) {
  try {
    const ok = globalShortcut.register(accelerator, handler);
    hotkeyStatus[accelerator] = ok;
    if (!ok) {
      console.warn('[hotkey] registration failed or already in use:', accelerator);
    }
    return ok;
  } catch (err) {
    hotkeyStatus[accelerator] = false;
    console.warn('[hotkey] error registering', accelerator, err);
    return false;
  }
}

function refreshTrayMenu() {
  if (!tray) return;
  const visible = Boolean(mainWindow && mainWindow.isVisible());
  const loginSettings = app.getLoginItemSettings();

  const menu = Menu.buildFromTemplate([
    {
      label: visible ? 'Hide J.A.R.V.I.S. Window (⌘⇧J)' : 'Open J.A.R.V.I.S. HUD (⌘⇧J)',
      click: toggleHud,
    },
    {
      label: currentMode === 'holodesk' ? 'Exit Holodesk (⌘⇧H)' : 'Activate Holodesk (⌘⇧H)',
      click: toggleHolodesk,
    },
    {
      label: currentMode === 'overlay' ? 'Exit All-Apps Gesture Overlay (⌘⇧G / ⌃⇧G)' : 'All-Apps Gesture Overlay (⌘⇧G / ⌃⇧G)',
      click: toggleOverlayMode,
    },
    {
      label: currentMode === 'island' ? 'Exit Top Notch Island (⌘⇧I / ⌃⇧I)' : 'Top Notch Dynamic Island (⌘⇧I / ⌃⇧I)',
      click: toggleIslandMode,
    },
    {
      label: 'Quick Ask Over Current App (⌃⇧Space / ⌥⇧Space)',
      click: quickAskNotch,
    },
    {
      label: 'Solve Question on Screen (⌥S / ⌃⇧S / ⌘⇧S)',
      click: quickSolveScreen,
    },
    {
      label: 'Earth Command Center',
      click: () => {
        setWindowLayout('full');
        showHud();
        currentMode = 'earth';
        postBackend('/api/hud', { mode: 'earth' });
        refreshTrayMenu();
      },
    },
    {
      label: 'Main Circular HUD',
      click: () => {
        setWindowLayout('full');
        showHud();
        currentMode = 'main';
        postBackend('/api/hud', { mode: 'main' });
        refreshTrayMenu();
      },
    },
    {
      label: 'Grant Mac Accessibility (All-Apps Cursor)',
      click: () => {
        postBackend('/api/accessibility/prompt', {});
      },
    },
    {
      label: 'Standby Mode (Clap / Wake)',
      click: () => {
        showHud();
        currentMode = 'standby';
        postBackend('/api/hud', { mode: 'standby' });
        refreshTrayMenu();
      },
    },
    {
      label: 'Stop Speaking / Active Task',
      click: () => {
        postBackend('/api/stop', {});
      },
    },
    { type: 'separator' },
    {
      label: 'Mic Listening (Voice + Clap)',
      type: 'checkbox',
      checked: micEnabled,
      click: async (item) => {
        micEnabled = item.checked;
        await postBackend('/api/mic', { enabled: micEnabled });
        refreshTrayMenu();
      },
    },
    {
      label: 'Camera (Holodesk Vision)',
      type: 'checkbox',
      checked: cameraEnabled,
      click: async (item) => {
        cameraEnabled = item.checked;
        await postBackend('/api/camera', { enabled: cameraEnabled });
        refreshTrayMenu();
      },
    },
    {
      label: 'Speech Input (EN Reply)',
      submenu: [
        {
          label: 'Auto (English + Hindi / Hinglish)',
          type: 'radio',
          checked: languageMode === 'auto',
          click: async () => {
            languageMode = 'auto';
            await postBackend('/api/language', { mode: 'auto' });
            refreshTrayMenu();
          },
        },
        {
          label: 'Hindi / Hinglish Input (English Reply)',
          type: 'radio',
          checked: languageMode === 'hi',
          click: async () => {
            languageMode = 'hi';
            await postBackend('/api/language', { mode: 'hi' });
            refreshTrayMenu();
          },
        },
        {
          label: 'English Only Input',
          type: 'radio',
          checked: languageMode === 'en',
          click: async () => {
            languageMode = 'en';
            await postBackend('/api/language', { mode: 'en' });
            refreshTrayMenu();
          },
        },
      ],
    },
    {
      label: 'Voice Persona',
      submenu: [
        ['bm_george', 'J.A.R.V.I.S. (George — British)'],
        ['bm_lewis', 'Executive (Lewis — Deep British)'],
        ['bf_emma', 'F.R.I.D.A.Y. (Emma — British)'],
        ['Daniel', 'Native macOS (Daniel)'],
      ].map(([vid, label]) => ({
        label,
        type: 'radio',
        checked: ttsVoice === vid,
        click: async () => {
          ttsVoice = vid;
          await postBackend('/api/voice/persona', { voice_id: vid });
          refreshTrayMenu();
        },
      })),
    },
    {
      label: 'Speech Style',
      submenu: [
        ['natural', 'Natural (Warm & Conversational)'],
        ['concise', 'Concise (One-Line Brief)'],
        ['detailed', 'Detailed (Full Explanations)'],
      ].map(([st, label]) => ({
        label,
        type: 'radio',
        checked: speechStyle === st,
        click: async () => {
          speechStyle = st;
          await postBackend('/api/speech/style', { style: st });
          refreshTrayMenu();
        },
      })),
    },
    {
      label: 'Proactive Companion Alerts',
      type: 'checkbox',
      checked: proactiveAlerts,
      click: async (item) => {
        proactiveAlerts = item.checked;
        await postBackend('/api/companion/toggle', { enabled: proactiveAlerts });
        refreshTrayMenu();
      },
    },
    {
      label: 'Desk Robot Pet',
      submenu: [
        {
          label: 'Show Pet',
          type: 'checkbox',
          checked: petEnabled,
          click: async (item) => {
            petEnabled = item.checked;
            petFloatHoldUntil = Date.now() + 3000;
            if (!petEnabled) setPetWindowVisible(false);
            await postBackend('/api/pet', { enabled: petEnabled, ...(petEnabled ? {} : { floating: false }) });
            refreshTrayMenu();
          },
        },
        {
          label: 'Floating Desktop Mini-Pet',
          type: 'checkbox',
          checked: petFloating,
          click: async (item) => {
            petEnabled = true;
            petFloatHoldUntil = Date.now() + 3000;
            setPetWindowVisible(item.checked);
            await postBackend('/api/pet', { enabled: true, floating: item.checked });
            refreshTrayMenu();
          },
        },
        { type: 'separator' },
        { label: 'Wave Hello', click: () => postBackend('/api/pet', { enabled: true, action: 'wave' }) },
        { label: 'Dance', click: () => postBackend('/api/pet', { enabled: true, action: 'dance' }) },
        { label: 'Pat / Love', click: () => postBackend('/api/pet', { enabled: true, action: 'pat' }) },
        { label: 'Nap / Wake', click: () => postBackend('/api/pet', { enabled: true, action: 'toggle_nap' }) },
      ],
    },
    {
      label: 'Color Palette',
      submenu: [
        ['cyber', 'Cyber Rose (#0A0A0A / #007BA7 / #FF2D95)'],
        ['aurora', 'Aurora Borealis (#071318 / #00E5A3 / #38BDF8)'],
        ['crimson', 'Crimson Apex (#0D080A / #F1F5F9 / #FF3B4E)'],
        ['northfall', 'Northfall (#2C3540 / #DCE7F0 / #FFD21F)'],
        ['cyan', 'Classic Stark Cyan'],
        ['phantom', 'Phantom Volt (#0B0D12 / #DCE3EE / #A3FF12)'],
      ].map(([id, label]) => ({
        label,
        type: 'radio',
        checked: hudTheme === id,
        click: async () => {
          hudTheme = id;
          await postBackend('/api/hud', { theme: id });
          refreshTrayMenu();
        },
      })),
    },
    {
      label: 'Toggle Fullscreen',
      click: () => {
        if (mainWindow) {
          showHud();
          mainWindow.setFullScreen(!mainWindow.isFullScreen());
        }
      },
    },
    {
      label: 'Launch at Mac Login',
      type: 'checkbox',
      checked: Boolean(loginSettings.openAtLogin),
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
        refreshTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: 'Quit J.A.R.V.I.S. Completely (⌘Q)',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function createTray() {
  const isMac = process.platform === 'darwin';
  const iconPath = path.join(ASSETS_DIR, isMac ? 'trayTemplate.png' : 'jarvis.png');
  const icon = nativeImage.createFromPath(iconPath);
  if (isMac) icon.setTemplateImage(true);

  tray = new Tray(icon);
  if (isMac) tray.setTitle(' JARVIS');
  tray.setToolTip('J.A.R.V.I.S. AI & Holodesk — Click for Menu');
  refreshTrayMenu();

  // Keep menu synced with backend state periodically
  setInterval(async () => {
    try {
      const h = await fetchHealth();
      if (!h) return;
      const nextCam = h.camera_enabled !== false;
      const nextProactive = h.proactive_alerts !== false;
      const nextVoice = h.tts_voice || ttsVoice;
      const nextStyle = h.speech_style || speechStyle;
      const nextPetEnabled = h.pet ? h.pet.enabled !== false : petEnabled;
      const nextPetFloating = h.pet ? Boolean(h.pet.floating) : petFloating;
      if (
        h.mode !== currentMode ||
        h.mic_enabled !== micEnabled ||
        nextCam !== cameraEnabled ||
        h.language_mode !== languageMode ||
        nextVoice !== ttsVoice ||
        nextStyle !== speechStyle ||
        nextProactive !== proactiveAlerts ||
        nextPetEnabled !== petEnabled ||
        nextPetFloating !== petFloating ||
        (h.hud_theme && h.hud_theme !== hudTheme)
      ) {
        currentMode = h.mode || currentMode;
        micEnabled = Boolean(h.mic_enabled);
        cameraEnabled = nextCam;
        languageMode = h.language_mode || languageMode;
        ttsVoice = nextVoice;
        speechStyle = nextStyle;
        proactiveAlerts = nextProactive;
        hudTheme = h.hud_theme || hudTheme;
        if (Date.now() >= petFloatHoldUntil) {
          petEnabled = nextPetEnabled;
          if (nextPetFloating !== petFloating || (!petEnabled && petWindow && !petWindow.isDestroyed() && petWindow.isVisible())) {
            setPetWindowVisible(petEnabled && nextPetFloating);
          }
        }
        if (Date.now() >= layoutHoldUntil) {
          setWindowLayout(currentMode === 'overlay' ? 'overlay' : currentMode === 'island' ? 'island' : 'full');
        }
        refreshTrayMenu();
      }
    } catch (err) {
      logMain('ERROR', 'traySync:', err);
    }
  }, 2500);
}

app.on('second-instance', (_event, argv) => {
  showHud();
  if (argv.includes('--holodesk')) {
    currentMode = 'holodesk';
    postBackend('/api/hud', { mode: 'holodesk' });
    refreshTrayMenu();
  }
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (e, targetUrl) => {
    if (targetUrl !== BACKEND_URL && !targetUrl.startsWith(`${BACKEND_URL}/`)) {
      logMain('WARN', 'Blocked untrusted navigation:', targetUrl);
      e.preventDefault();
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    logMain('WARN', 'Blocked window.open:', url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (e) => {
    logMain('WARN', 'Blocked webview attach');
    e.preventDefault();
  });
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  try {
    logMain('INFO', 'whenReady start');
    await session.defaultSession.clearCache().catch(() => {});
    try {
      powerSaveBlocker.start('prevent-app-suspension');
    } catch {}
    app.setName('J.A.R.V.I.S.');
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setIcon(path.join(ASSETS_DIR, 'jarvis.png'));
    }

    const isTrustedOrigin = (originUrl) => {
      if (!originUrl) return false;
      return originUrl === BACKEND_URL || originUrl.startsWith(`${BACKEND_URL}/`);
    };

    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const urlOk = isTrustedOrigin(wc?.getURL() || '');
      const reqOk = !details?.requestingUrl || isTrustedOrigin(details.requestingUrl);
      if (urlOk && reqOk && (permission === 'media' || permission === 'mediaKeySystem' || permission === 'fullscreen')) {
        callback(true);
        return;
      }
      callback(false);
    });

    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
      const urlOk = isTrustedOrigin(wc?.getURL() || '');
      const reqOk = !requestingOrigin || requestingOrigin === BACKEND_URL;
      if (urlOk && reqOk && (permission === 'media' || permission === 'mediaKeySystem' || permission === 'fullscreen')) {
        return true;
      }
      return false;
    });

    await requestMacMediaPermissions();
    logMain('INFO', 'media permissions checked');
    await ensureOllamaRunning();
    logMain('INFO', 'ollama checked');
    await startBackend();
    if (!apiToken) apiToken = readPersistedApiToken();

    session.defaultSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          `${BACKEND_URL}/*`,
          `http://localhost:${BACKEND_PORT}/*`,
          `ws://127.0.0.1:${BACKEND_PORT}/*`,
          `ws://localhost:${BACKEND_PORT}/*`,
        ],
      },
      (details, callback) => {
        const requestHeaders = { ...details.requestHeaders };
        if (apiToken) requestHeaders['X-Jarvis-Token'] = apiToken;
        callback({ requestHeaders });
      }
    );
    if (apiToken) {
      await session.defaultSession.cookies
        .set({
          url: BACKEND_URL,
          name: 'jarvis_session',
          value: apiToken,
          httpOnly: true,
          sameSite: 'strict',
          path: '/',
        })
        .catch(() => {});
    }
    logMain('INFO', 'backend started');

    const h = await fetchHealth();
    if (h) {
      currentMode = h.mode || 'main';
      micEnabled = Boolean(h.mic_enabled);
      cameraEnabled = h.camera_enabled !== false;
      languageMode = h.language_mode || 'auto';
      hudTheme = h.hud_theme || 'cyan';
      if (h.pet) {
        petEnabled = h.pet.enabled !== false;
        petFloating = Boolean(h.pet.floating);
      }
    }

    buildAppMenu();
    createWindow();
    createIslandWindow();
    if (petEnabled && petFloating) setPetWindowVisible(true);
    createTray();
    logMain('INFO', 'windows and tray created');

    registerHotkey('CommandOrControl+Shift+J', toggleHud);
    registerHotkey('CommandOrControl+Shift+H', toggleHolodesk);
    registerHotkey('CommandOrControl+Shift+G', toggleOverlayMode);
    registerHotkey('Control+Shift+G', toggleOverlayMode);
    registerHotkey('CommandOrControl+Shift+I', toggleIslandMode);
    registerHotkey('Control+Shift+I', toggleIslandMode);
    registerHotkey('Alt+Shift+I', toggleIslandMode);
    registerHotkey('CommandOrControl+Shift+Space', quickAskNotch);
    registerHotkey('Control+Shift+Space', quickAskNotch);
    registerHotkey('Alt+Shift+Space', quickAskNotch);
    registerHotkey('CommandOrControl+Shift+S', quickSolveScreen);
    registerHotkey('Control+Shift+S', quickSolveScreen);
    registerHotkey('Alt+S', quickSolveScreen);
    logMain('INFO', 'hotkeys registered');
  } catch (err) {
    logMain('ERROR', 'whenReady error:', err);
  }
});

function isTrustedIpcSender(event) {
  const frameUrl = event?.senderFrame?.url || '';
  return frameUrl === BACKEND_URL || frameUrl.startsWith(`${BACKEND_URL}/`);
}

ipcMain.on('jarvis:summon', (e) => {
  if (!isTrustedIpcSender(e)) return;
  if (windowLayout === 'island') {
    if (islandWindow && !islandWindow.isDestroyed() && !islandWindow.isVisible()) {
      islandWindow.showInactive();
    }
  } else if (windowLayout === 'overlay') {
    if (mainWindow && !mainWindow.isVisible()) mainWindow.showInactive();
  } else {
    showHud();
  }
});
ipcMain.on('jarvis:fullscreen', (e, flag) => {
  if (!isTrustedIpcSender(e) || !mainWindow) return;
  mainWindow.setFullScreen(Boolean(flag));
});
ipcMain.on('jarvis:overlay', (e, flag) => {
  if (!isTrustedIpcSender(e)) return;
  layoutHoldUntil = Date.now() + 3000;
  if (flag) {
    currentMode = 'overlay';
    setWindowLayout('overlay');
  } else if (windowLayout === 'overlay') {
    currentMode = 'main';
    setWindowLayout('full');
  }
});
ipcMain.on('jarvis:island', (e, flag) => {
  if (!isTrustedIpcSender(e)) return;
  layoutHoldUntil = Date.now() + 3000;
  if (flag) {
    currentMode = 'island';
    setWindowLayout('island');
  } else if (windowLayout === 'island') {
    currentMode = 'main';
    setWindowLayout('full');
  }
});
ipcMain.on('jarvis:island-expand', (e, flag) => {
  if (!isTrustedIpcSender(e)) return;
  setIslandExpanded(Boolean(flag));
});
ipcMain.on('jarvis:pet-float', (e, flag) => {
  if (!isTrustedIpcSender(e)) return;
  petFloatHoldUntil = Date.now() + 3000;
  if (flag) petEnabled = true;
  setPetWindowVisible(Boolean(flag));
});
ipcMain.on('jarvis:pet-ignore-mouse', (e, flag) => {
  if (!isTrustedIpcSender(e) || !petWindow || petWindow.isDestroyed()) return;
  if (flag) petWindow.setIgnoreMouseEvents(true, { forward: true });
  else petWindow.setIgnoreMouseEvents(false);
});
ipcMain.on('jarvis:pet-move', (e, payload) => {
  if (!isTrustedIpcSender(e) || !payload || typeof payload !== 'object') return;
  const dx = Number(payload.dx);
  const dy = Number(payload.dy);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  movePetWindowBy(Math.max(-240, Math.min(240, dx)), Math.max(-240, Math.min(240, dy)));
});
ipcMain.on('jarvis:pet-roam-step', (e, dx) => {
  if (!isTrustedIpcSender(e)) return;
  roamPetWindowStep(Number(dx));
});
ipcMain.on('jarvis:minimize', (e) => {
  if (!isTrustedIpcSender(e)) return;
  hideHud();
});
ipcMain.on('jarvis:quit', (e) => {
  if (!isTrustedIpcSender(e)) return;
  isQuitting = true;
  app.quit();
});

app.on('activate', () => {
  if (windowLayout === 'island' && islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.show();
    islandWindow.focus();
  } else {
    showHud();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (islandWindow && !islandWindow.isDestroyed()) {
    try {
      islandWindow.destroy();
    } catch {}
  }
  if (petWindow && !petWindow.isDestroyed()) {
    try {
      petWindow.destroy();
    } catch {}
  }
  if (backendProc && !backendProc.killed) {
    try {
      backendProc.kill('SIGTERM');
    } catch {}
  }
  if (ollamaProc && !ollamaProc.killed) {
    try {
      ollamaProc.kill('SIGTERM');
    } catch {}
  }
});
