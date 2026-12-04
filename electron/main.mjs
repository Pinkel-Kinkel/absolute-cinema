// Absolute Cinema Windows desktop wrapper (Electron 33).
// Runs the existing Node server in-process (or reuses one already answering /api/ping) and opens
// a secure, dark-themed BrowserWindow with AudioVideoTracks enabled for multi-audio playback.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu, shell, screen, dialog } from 'electron';

// Must run before app 'ready' so HTMLMediaElement.audioTracks works for dual-audio files.
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
// On a laptop/desktop with two GPUs, decode and draw video on the strong one: 10-bit HEVC on the integrated GPU
// dropped about one frame in five (measured with getVideoPlaybackQuality).
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PORT = Number(process.env.PORT || 7171);
const DEFAULT_BOUNDS = { width: 1360, height: 860 };

let mainWindow = null;
let ownedServer = null;
let serverUrl = '';

function getDataDir() {
  return app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(ROOT, 'data');
}

function resolveIconPath() {
  if (app.isPackaged) {
    const unpacked = path.join(ROOT.replace(/app\.asar$/i, 'app.asar.unpacked'), 'tools', 'absolute-cinema.ico');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  const local = path.join(ROOT, 'tools', 'absolute-cinema.ico');
  return fs.existsSync(local) ? local : undefined;
}

function readBrandTitle(dataDir) {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    const name = typeof st?.settings?.appName === 'string' ? st.settings.appName.trim() : '';
    if (name) return name;
  } catch { /* ignore */ }
  return 'Absolute Cinema';
}

function isLocalUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:')
      && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

function isExternalHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !isLocalUrl(rawUrl);
  } catch {
    return false;
  }
}

function loadWindowState(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const width = Number(raw?.width);
    const height = Number(raw?.height);
    const x = raw?.x === undefined ? undefined : Number(raw.x);
    const y = raw?.y === undefined ? undefined : Number(raw.y);
    const state = {
      width: Number.isFinite(width) && width >= 400 ? Math.round(width) : DEFAULT_BOUNDS.width,
      height: Number.isFinite(height) && height >= 300 ? Math.round(height) : DEFAULT_BOUNDS.height,
      maximized: Boolean(raw?.maximized),
    };
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const visible = screen.getAllDisplays().some(({ workArea: a }) => {
        const overlapX = Math.min(x + state.width, a.x + a.width) - Math.max(x, a.x);
        const overlapY = Math.min(y + state.height, a.y + a.height) - Math.max(y, a.y);
        return overlapX >= 100 && overlapY >= 100;
      });
      if (visible) {
        state.x = Math.round(x);
        state.y = Math.round(y);
      }
    }
    return state;
  } catch {
    return { ...DEFAULT_BOUNDS, maximized: false };
  }
}

function saveWindowState(filePath, state) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(state), 'utf8');
  } catch { /* ignore */ }
}

async function isAppRunning(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const j = await r.json();
    return j?.app === 'absolute-cinema';
  } catch {
    return false;
  }
}

function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    const onErr = (err) => { server.off('listening', onOk); reject(err); };
    const onOk = () => { server.off('error', onErr); resolve(server.address().port); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, '127.0.0.1');
  });
}

async function ensureServer(dataDir) {
  if (await isAppRunning(DEFAULT_PORT)) {
    return { url: `http://127.0.0.1:${DEFAULT_PORT}`, server: null };
  }

  // Electron 33 ships Node 20 without native .ts imports; ensure pre-transpiled core exists in dev.
  if (!app.isPackaged) {
    const { buildCore } = await import('./build-core.mjs');
    await buildCore({ onlyIfStale: true });
  }

  fs.mkdirSync(dataDir, { recursive: true });
  process.env.AC_DATA = dataDir;
  const { handler } = await import('../server/server.mjs');
  const server = http.createServer(handler);

  try {
    const port = await listenOn(server, DEFAULT_PORT);
    return { url: `http://127.0.0.1:${port}`, server };
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      if (await isAppRunning(DEFAULT_PORT)) {
        return { url: `http://127.0.0.1:${DEFAULT_PORT}`, server: null };
      }
      const port = await listenOn(server, 0);
      return { url: `http://127.0.0.1:${port}`, server };
    }
    throw err;
  }
}

function createWindow(url, dataDir) {
  const stateFile = path.join(app.getPath('userData'), 'window.json');
  const saved = loadWindowState(stateFile);

  const win = new BrowserWindow({
    title: readBrandTitle(dataDir),
    icon: resolveIconPath(),
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#07070b',
    autoHideMenuBar: true,
    fullscreenable: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: [`--ac-version=${app.getVersion()}`],
    },
  });

  win.setMenuBarVisibility(false);
  // Run from the project folder, electron.exe needs the folder as its argument. Tell Windows so a taskbar pin
  // (or "reopen" from the jump list) relaunches the app itself, not Electron's empty welcome window.
  if (process.platform === 'win32' && !app.isPackaged) {
    win.setAppDetails({
      appId: 'app.cinema.desktop',
      relaunchCommand: `"${process.execPath}" "${ROOT}"`,
      relaunchDisplayName: readBrandTitle(dataDir),
      appIconPath: resolveIconPath() || '',
    });
  }

  // Persist normal window bounds and maximized state in userData/window.json
  let normalBounds = {
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
  };
  let saveTimer = null;
  const snapshot = () => ({ ...normalBounds, maximized: win.isMaximized() });
  const scheduleSave = () => {
    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      normalBounds = win.getBounds();
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(stateFile, snapshot()), 250);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('maximize', scheduleSave);
  win.on('unmaximize', scheduleSave);
  win.on('close', () => {
    clearTimeout(saveTimer);
    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      normalBounds = win.getBounds();
    }
    saveWindowState(stateFile, snapshot());
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.once('ready-to-show', () => {
    if (saved.maximized) win.maximize();
    win.show();
  });

  // External links open in the default browser; all new windows are denied.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isExternalHttpUrl(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, target) => {
    if (target === 'about:blank' || isLocalUrl(target)) return;
    event.preventDefault();
    if (isExternalHttpUrl(target)) shell.openExternal(target);
  });

  // Allow page fullscreen requests (e.g. video player fullscreen button).
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'fullscreen' || permission === 'clipboard-sanitized-write');
  });

  // Desktop shortcuts: F11 fullscreen, Ctrl+R reload, F12 DevTools (unpackaged only).
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const noMod = !input.control && !input.alt && !input.meta && !input.shift;
    if (noMod && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    } else if ((input.control || input.meta) && !input.alt && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      if (input.shift) win.webContents.reloadIgnoringCache();
      else win.webContents.reload();
    } else if (!app.isPackaged && noMod && input.key === 'F12') {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });

  win.loadURL(url);
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId('app.cinema.desktop');

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('before-quit', () => {
    if (ownedServer) {
      try { ownedServer.close(); } catch { /* ignore */ }
      ownedServer = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) {
      mainWindow = createWindow(serverUrl, getDataDir());
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    const dataDir = getDataDir();
    try {
      const started = await ensureServer(dataDir);
      serverUrl = started.url;
      ownedServer = started.server;
      mainWindow = createWindow(serverUrl, dataDir);
    } catch (err) {
      dialog.showErrorBox('Absolute Cinema', `Failed to start Absolute Cinema server:\n${err?.message || err}`);
      app.quit();
    }
  });
}
