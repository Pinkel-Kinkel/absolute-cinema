// Background self-updater for the PC server:
// Checks GitHub Pages version.json at startup, downloads verified files into dist.new/,
// swaps dist.new -> dist atomically, and exposes /api/updated so open pages reload once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_ORIGIN = 'https://pinkel-kinkel.github.io';
const ALLOWED_PREFIX = '/absolute-cinema/';
const BASE_URL = ALLOWED_ORIGIN + ALLOWED_PREFIX;
const UA = 'AbsoluteCinema-Updater/1.0';
const MAX_FILES = 500;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const CONCURRENCY = 6;

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIST = path.join(DEFAULT_ROOT, 'dist');

let started = false;
let updateState = { updated: false, build: null, version: null };

function assertAllowedUrl(rawUrl) {
  const u = new URL(rawUrl, BASE_URL);
  if (u.origin !== ALLOWED_ORIGIN || !u.pathname.startsWith(ALLOWED_PREFIX)) {
    throw new Error(`Disallowed update URL: ${u.href}`);
  }
  return u;
}

async function safeFetch(relOrUrl, timeoutMs = 15000, redirectsLeft = 3) {
  const u = assertAllowedUrl(relOrUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(u.href, {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Cache-Control': 'no-cache' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || redirectsLeft <= 0) throw new Error(`Too many redirects for ${u.href}`);
      const next = new URL(loc, u.href);
      assertAllowedUrl(next.href);
      return safeFetch(next.href, timeoutMs, redirectsLeft - 1);
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function parseBuildTime(build) {
  if (typeof build !== 'string' || !build) return NaN;
  return Date.parse(build);
}

function readLocalVersion(distDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(distDir, 'version.json'), 'utf8'));
  } catch {
    return null;
  }
}

function sanitizeRelPath(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  if (rel.startsWith('/') || rel.startsWith('\\') || rel.includes('\\') || rel.includes('\0') || rel.includes(':')) {
    return null;
  }
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return null;
  return parts.join('/');
}

async function downloadAndVerify(files, distNew) {
  let idx = 0;
  const worker = async () => {
    while (idx < files.length) {
      const item = files[idx++];
      const rel = sanitizeRelPath(item?.path);
      const expected = typeof item?.sha256 === 'string' ? item.sha256.toLowerCase() : '';
      if (!rel || !/^[0-9a-f]{64}$/.test(expected)) {
        throw new Error(`Invalid manifest entry: ${String(item?.path)}`);
      }
      const dest = path.resolve(distNew, rel);
      if (!dest.startsWith(distNew + path.sep)) {
        throw new Error(`Path escapes staging dir: ${rel}`);
      }
      const res = await safeFetch(rel, 25000);
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${rel}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE_BYTES) throw new Error(`File too large: ${rel}`);
      const actual = crypto.createHash('sha256').update(buf).digest('hex');
      if (actual !== expected) {
        throw new Error(`SHA-256 mismatch for ${rel}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, () => worker()));
}

async function renameWithRetry(from, to, attempts = 6, delayMs = 150) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && i < attempts - 1) {
        await new Promise((r) => { const t = setTimeout(r, delayMs); t.unref?.(); });
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function swapDistAtomically(rootDir, distDir, distNew) {
  const distOld = path.join(rootDir, 'dist.old');
  fs.rmSync(distOld, { recursive: true, force: true });

  const hadDist = fs.existsSync(distDir);
  if (hadDist) {
    await renameWithRetry(distDir, distOld);
  }
  try {
    await renameWithRetry(distNew, distDir);
  } catch (err) {
    // Windows can refuse the rename while another program watches the folder; copying still works.
    try {
      fs.cpSync(distNew, distDir, { recursive: true });
      fs.rmSync(distNew, { recursive: true, force: true });
    } catch {
      fs.rmSync(distDir, { recursive: true, force: true });
      if (hadDist && fs.existsSync(distOld)) fs.cpSync(distOld, distDir, { recursive: true });
      throw err;
    }
  }
  try {
    fs.rmSync(distOld, { recursive: true, force: true });
  } catch { /* cleaned up on next update */ }
}

/** A swap cut short (crash, locked folder) can leave only dist.old behind: put it back before serving. */
export function restoreInterruptedSwap(rootDir = DEFAULT_ROOT, distDir = DEFAULT_DIST) {
  const distOld = path.join(rootDir, 'dist.old');
  if (!fs.existsSync(path.join(distDir, 'index.html')) && fs.existsSync(path.join(distOld, 'index.html'))) {
    fs.cpSync(distOld, distDir, { recursive: true });
  }
}

export async function checkForUpdates({ rootDir = DEFAULT_ROOT, distDir = DEFAULT_DIST } = {}) {
  if (process.env.AC_NO_UPDATE === '1') return false;
  const distNew = path.join(rootDir, 'dist.new');
  try {
    const verRes = await safeFetch('version.json', 10000);
    if (!verRes.ok) return false;
    const remote = await verRes.json();
    const remoteTs = parseBuildTime(remote?.build);
    if (!Number.isFinite(remoteTs)) return false;

    const local = readLocalVersion(distDir);
    const localTs = parseBuildTime(local?.build);
    if (Number.isFinite(localTs) && remoteTs <= localTs) return false;

    const manRes = await safeFetch('files.json', 15000);
    if (!manRes.ok) return false;
    const manifest = await manRes.json();
    if (!manifest || manifest.build !== remote.build || !Array.isArray(manifest.files)) return false;
    if (manifest.files.length === 0 || manifest.files.length > MAX_FILES) return false;

    const paths = new Set(manifest.files.map((f) => f?.path));
    if (!paths.has('index.html') || !paths.has('version.json')) return false;

    fs.rmSync(distNew, { recursive: true, force: true });
    fs.mkdirSync(distNew, { recursive: true });

    await downloadAndVerify(manifest.files, distNew);
    fs.writeFileSync(path.join(distNew, 'files.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    await swapDistAtomically(rootDir, distDir, distNew);
    updateState = {
      updated: true,
      build: remote.build,
      version: typeof remote.version === 'string' ? remote.version : null,
    };
    console.log(`[update] UI updated to ${remote.version || 'latest'} (${remote.build})`);
    return true;
  } catch {
    try { fs.rmSync(distNew, { recursive: true, force: true }); } catch { /* ignore */ }
    return false;
  }
}

export function startAutoUpdate(opts) {
  try { restoreInterruptedSwap(opts?.rootDir, opts?.distDir); } catch { /* serve whatever exists */ }
  if (started || process.env.AC_NO_UPDATE === '1') return;
  started = true;
  void checkForUpdates(opts);
  // the app often stays open for days: look again every 20 minutes (open pages reload when idle)
  const again = setInterval(() => { void checkForUpdates(opts); }, 20 * 60 * 1000);
  again.unref?.();
}

export function getUpdateState() {
  return updateState;
}

export function updateRoute(req, res, u) {
  if (u.pathname !== '/api/updated' || req.method !== 'GET') return false;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(updateState));
  return true;
}
