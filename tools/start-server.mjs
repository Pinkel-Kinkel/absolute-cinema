// Starts the Absolute Cinema server detached with no console window, logging to data/server.log.
// If it is already running, does nothing. Then (with --open) opens the app in the browser, (with --app) in its own window.
import { spawn, exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 7171;
const URL = `http://localhost:${PORT}`;

async function alive() {
  try {
    const r = await fetch(`${URL}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return j.app === 'absolute-cinema';
  } catch { return false; }
}

if (!(await alive())) {
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const log = fs.openSync(path.join(ROOT, 'data', 'server.log'), 'a');
  spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', log, log],
  }).unref();
  for (let i = 0; i < 40 && !(await alive()); i++) await new Promise((r) => setTimeout(r, 250));
}

if (process.argv.includes('--open')) exec(`start "" "${URL}"`, { windowsHide: true });
// --app: own window without browser bars (Chrome app mode, Edge if no Chrome), for PCs where the unsigned desktop exe is blocked
if (process.argv.includes('--app')) {
  const chrome = ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']
    .map((v) => process.env[v] && path.join(process.env[v], 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find((p) => p && fs.existsSync(p));
  // the user's normal profile: a fresh one shows first-run / "can't update" dialogs over the app
  exec(`start "" ${chrome ? `"${chrome}"` : 'msedge'} --app=${URL}`, { windowsHide: true });
}
