// Absolute Cinema on the computer: serves the built app and answers /api/* with the shared core
// (src/core/backend.ts), the same code the Android app runs inside itself.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ffmpegRoute } from './ffmpeg.mjs';
import { rdRoute } from './realdebrid.mjs';
import { startAutoUpdate, updateRoute } from './update.mjs';
import { downloadsRoute } from './downloads.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const DATA = process.env.AC_DATA || process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 7171);
const UA = 'AbsoluteCinema/1.0 (personal media app)';

// Node 22+ imports .ts directly; Electron 33 (Node 20) falls back to pre-transpiled electron/core/backend.mjs.
async function loadCreateBackend() {
  try {
    return (await import('../src/core/backend.ts')).createBackend;
  } catch (err) {
    if (fs.existsSync(path.join(ROOT, 'electron', 'core', 'backend.mjs'))) {
      return (await import('../electron/core/backend.mjs')).createBackend;
    }
    throw err;
  }
}
const createBackend = await loadCreateBackend();

fs.mkdirSync(DATA, { recursive: true });
startAutoUpdate({ rootDir: ROOT, distDir: DIST });

async function nodeFetch(url, init = {}, ms = 20000) {
  const ctrl = new AbortController();
  let t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { method: init.method || 'GET', body: init.body, redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': UA, ...(init.headers || {}) } });
    // the answer's body gets its own limit: a site that stops halfway must not hold the request open forever
    clearTimeout(t);
    t = setTimeout(() => ctrl.abort(), Math.max(ms, 60000));
    t.unref?.();
    let bytes = null;
    const read = async () => {
      if (bytes) return bytes;
      try { return (bytes = new Uint8Array(await r.arrayBuffer())); } finally { clearTimeout(t); }
    };
    return {
      ok: r.ok,
      status: r.status,
      contentType: r.headers.get('content-type') || '',
      header: (n) => r.headers.get(n),
      bytes: read,
      json: async () => JSON.parse(new TextDecoder().decode(await read())),
    };
  } catch (e) {
    clearTimeout(t);
    throw e;
  }
}

const file = (name) => path.join(DATA, name + '.json');
// One write at a time per file, always ending with the newest value: two saves at once shared the same .tmp file.
const writing = new Map(); // name -> the newest value still waiting, or null
export function saveJson(target, value) {
  if (writing.has(target)) { writing.set(target, { value }); return; }
  writing.set(target, null);
  const tmp = target + '.tmp';
  const done = () => {
    const next = writing.get(target);
    writing.delete(target);
    if (next) saveJson(target, next.value);
  };
  fs.writeFile(tmp, JSON.stringify(value), (err) => {
    if (err) { console.error('save failed:', path.basename(target), err.code); return done(); }
    // Windows refuses to replace a file another program (an antivirus scan, a backup) holds open for a moment:
    // try again, or the newest save is lost without a word
    const swap = (tries) => fs.rename(tmp, target, (e) => {
      if (!e) return done();
      if (tries >= 20) { console.error('save failed:', path.basename(target), e.code); return done(); }
      setTimeout(() => swap(tries + 1), 25 * (tries + 1));
    });
    swap(0);
  });
}
let cachedRdKey = null;
const getRdKey = () => {
  if (cachedRdKey !== null) return cachedRdKey;
  try {
    const st = JSON.parse(fs.readFileSync(file('state'), 'utf8'));
    cachedRdKey = typeof st?.settings?.rdKey === 'string' ? st.settings.rdKey.trim() : '';
  } catch { cachedRdKey = ''; }
  return cachedRdKey;
};
const backend = createBackend({
  fetch: nodeFetch,
  load: async (name) => { try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; } },
  save: (name, value) => {
    if (name === 'state') cachedRdKey = typeof value?.settings?.rdKey === 'string' ? value.settings.rdKey.trim() : '';
    saveJson(file(name), value);
  },
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 20 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};
function serveStatic(res, pathname) {
  let f = path.join(DIST, decodeURIComponent(pathname));
  if (f !== DIST && !f.startsWith(DIST + path.sep)) { res.writeHead(403); return res.end('forbidden'); }
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  if (!fs.existsSync(f)) { res.writeHead(503, { 'Content-Type': 'text/plain' }); return res.end('The app is not built yet. Run: npm run build'); }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  fs.createReadStream(f).pipe(res);
}

/** A request that goes wrong (such as a malformed address) gets an error; it never takes the server down with it. */
export async function handler(req, res) {
  try {
    await route(req, res);
  } catch (e) {
    console.error('request failed:', e && e.message);
    if (!res.headersSent) res.writeHead(e instanceof URIError || e?.code === 'ERR_INVALID_URL' ? 400 : 500, { 'Content-Type': 'application/json' });
    res.end('{"error":"bad request"}');
  }
}

async function route(req, res) {
  const u = new URL(req.url, 'http://localhost');
  if (!u.pathname.startsWith('/api/')) return serveStatic(res, u.pathname);
  if (ffmpegRoute(req, res, u)) return; // /api/probe, /api/remux, /api/ffmpeg, /api/subextract
  if (rdRoute(req, res, u, { getRdKey, readBody })) return; // /api/rd/*
  if (updateRoute(req, res, u)) return; // /api/updated
  if (downloadsRoute(req, res, u, { dataDir: DATA, readBody })) return; // /api/downloads/*
  // the BitTorrent streaming engine (free-films library only); loaded the first time it is used
  if (u.pathname === '/api/torrent/add' && req.method === 'POST') {
    const engine = await import('./torrent.mjs');
    return engine.addHandler(res, await readBody(req));
  }
  const ts = /^\/api\/torrent\/subs\/([^/]+)$/.exec(u.pathname);
  if (ts) return (await import('./torrent.mjs')).subsHandler(res, decodeURIComponent(ts[1]));
  const tm = /^\/api\/torrent\/(stream|stats)\/([^/]+)$/.exec(u.pathname);
  if (tm) {
    const engine = await import('./torrent.mjs');
    const id = decodeURIComponent(tm[2]);
    const f = u.searchParams.get('f');
    return tm[1] === 'stream' ? engine.streamHandler(req, res, id, f === null ? undefined : Number(f)) : engine.statsHandler(res, id);
  }
  try {
    const body = req.method === 'POST' || req.method === 'PUT' ? await readBody(req) : undefined;
    const headers = {};
    for (const k of ['x-auth', 'x-mdblist', 'x-omdb', 'x-tmdb', 'x-rd']) if (req.headers[k]) headers[k] = String(req.headers[k]);
    const out = await backend.handle(u.pathname, u.searchParams, { method: req.method, headers, body });
    if (!out) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"not found"}'); }
    res.writeHead(out.status, { 'Content-Type': out.type, 'Cache-Control': 'no-store' });
    res.end(typeof out.body === 'string' ? out.body : Buffer.from(out.body));
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http.createServer(handler).listen(PORT, '127.0.0.1', () => console.log(`Absolute Cinema running on http://localhost:${PORT}`));
}
