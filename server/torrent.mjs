// BitTorrent streaming engine (like Stremio's streaming server), built on WebTorrent.
// Plays: the built-in free-films library, and any magnet link or .torrent file the user opens on the
// Torrent Player screen. The player asks for byte ranges over HTTP and WebTorrent fetches the pieces
// covering that range first, so a video starts while the rest is still downloading.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebTorrent from 'webtorrent';
import parseTorrent from 'parse-torrent';
import { dropList, pickStore } from './torrentStore.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const FILMS = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'freeFilms.json'), 'utf8'));
const LIBRARY = new Map(FILMS.map((f) => [f.ia, f]));
// the system temp folder, or the app's own data folder when that drive has more room
const STORES = [path.join(os.tmpdir(), 'ac-torrents'), path.join(process.env.AC_DATA || process.env.DATA_DIR || path.join(ROOT, 'data'), 'ac-torrents')];
const STORE = pickStore(STORES);
const IDLE_MS = 10 * 60 * 1000;
const SWITCH_MS = 2 * 60 * 1000;

// Files of a torrent are removed when it goes idle, but only while the server runs: closing the app mid-film
// left whole seasons behind in the temp folder (gigabytes on a small system drive). On start, anything there
// untouched for two hours is a leftover (another running copy of the server keeps its files fresh).
function sweepLeftovers(maxAgeMs = 2 * 60 * 60 * 1000) {
  for (const store of STORES) {
    let names = [];
    try { names = fs.readdirSync(store); } catch { continue; }
    for (const name of names) {
      const p = path.join(store, name);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > maxAgeMs) fs.rmSync(p, { recursive: true, force: true, maxRetries: 2 });
      } catch (e) { console.error('torrent sweep:', e && e.message); }
    }
  }
}
sweepLeftovers();
const VIDEO = /\.(mp4|m4v|webm|mkv|mov|avi|ts|m2ts)$/i;
const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo', ts: 'video/mp2t', m2ts: 'video/mp2t' };

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce', 'udp://open.demonii.com:1337/announce', 'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce', 'udp://exodus.desync.com:6969/announce', 'wss://tracker.openwebtorrent.com',
];

let client = null;
const sources = new Map(); // id -> parsed torrent the user opened
const active = new Map(); // id -> { torrent, lastUse, ready, current, streams }

function getClient() {
  if (!client) {
    client = new WebTorrent({ maxConns: 80 });
    client.on('error', (e) => console.error('torrent client:', e && e.message));
  }
  return client;
}

async function sourceFor(id) {
  const film = LIBRARY.get(id);
  if (film) {
    const src = film.torrent || `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(id)}_archive.torrent`;
    const r = await fetch(src, { headers: { 'User-Agent': 'AbsoluteCinema/1.0' } });
    if (!r.ok) throw new Error('torrent file ' + r.status);
    return parseTorrent(new Uint8Array(await r.arrayBuffer()));
  }
  const s = sources.get(id);
  if (s) return s;
  // a bare info hash (e.g. resuming after a restart): find it through public trackers and the DHT
  if (/^[0-9a-f]{40}$/i.test(id)) return parseTorrent(`magnet:?xt=urn:btih:${id}${PUBLIC_TRACKERS.map((t) => '&tr=' + encodeURIComponent(t)).join('')}`);
  throw Object.assign(new Error('unknown torrent'), { status: 404 });
}

async function open(id) {
  const hit = active.get(id);
  if (hit) { hit.lastUse = Date.now(); return hit.ready; }
  const entry = { torrent: null, lastUse: Date.now(), ready: null, current: null, streams: 0 };
  entry.ready = (async () => {
    const parsed = await sourceFor(id);
    const torrent = await new Promise((resolve, reject) => {
      let added = null;
      const timer = setTimeout(() => {
        added?.destroy({ destroyStore: true }); // or it keeps looking for peers for as long as the app is open
        reject(new Error('no peers answered (metadata timeout)'));
      }, 60000);
      const done = (t) => { clearTimeout(timer); resolve(t); };
      const existing = getClient().torrents.find((t) => t.infoHash === parsed.infoHash);
      if (existing) return existing.ready ? done(existing) : existing.once('ready', () => done(existing));
      const t = getClient().add(parsed, { path: STORE, deselect: true }, done);
      added = t;
      // a torrent that broke (disk full, bad data) is forgotten, so asking again starts it afresh
      t.on('error', (e) => { clearTimeout(timer); if (active.get(id) === entry) active.delete(id); reject(e); });
    });
    torrent.files.forEach((f) => f.deselect());
    entry.torrent = torrent;
    return entry;
  })();
  active.set(id, entry);
  entry.ready.catch(() => active.delete(id));
  return entry.ready;
}

function pickFile(id, torrent, index) {
  if (index !== undefined && torrent.files[index]) return torrent.files[index];
  const film = LIBRARY.get(id);
  const videos = torrent.files.filter((f) => VIDEO.test(f.name)).sort((a, b) => (/\.mp4$/i.test(b.name) ? 1 : 0) - (/\.mp4$/i.test(a.name) ? 1 : 0) || b.length - a.length);
  return (film && torrent.files.find((f) => f.name === film.mp4)) || videos[0] || torrent.files[0];
}

// free the disk and the peers of torrents nobody is watching
setInterval(() => {
  const opened = [...active].filter(([, e]) => e.torrent);
  const drop = new Set(dropList(opened.map(([, e]) => e), Date.now(), IDLE_MS, SWITCH_MS));
  for (const [id, e] of opened) {
    if (!drop.has(e)) continue;
    e.torrent.destroy({ destroyStore: true });
    active.delete(id);
  }
}, 60 * 1000).unref();

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Opens a magnet link or a .torrent file and lists what is inside. */
export async function addHandler(res, body) {
  try {
    const { magnet, torrentB64 } = JSON.parse(body || '{}');
    const parsed = magnet ? await parseTorrent(String(magnet).trim()) : await parseTorrent(new Uint8Array(Buffer.from(String(torrentB64 || ''), 'base64')));
    if (!parsed || !parsed.infoHash) throw new Error('not a magnet link or torrent file');
    const id = parsed.infoHash;
    if (!sources.has(id)) sources.set(id, parsed);
    const e = await open(id);
    const files = e.torrent.files.map((f, i) => ({ i, name: f.name, path: f.path, size: f.length, video: VIDEO.test(f.name), browser: /\.(mp4|m4v|webm)$/i.test(f.name) }));
    json(res, 200, { id, name: e.torrent.name, size: e.torrent.length, files });
  } catch (err) {
    json(res, err.status || 400, { error: String(err.message || err) });
  }
}

export async function streamHandler(req, res, id, index) {
  try {
    const e = await open(id);
    const file = pickFile(id, e.torrent, index);
    if (VIDEO.test(file.name)) e.current = file; // the stats follow the video, not a subtitle file read on the side
    e.lastUse = Date.now();
    file.select();
    const size = file.length;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    let start = 0, end = size - 1;
    if (m) {
      start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    }
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    res.writeHead(m ? 206 : 200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    // a piece shared with a neighbouring (deselected) file is never fetched on its own: ask for the
    // pieces under the start of this read explicitly (an episode's first piece usually is one)
    try {
      const pl = e.torrent.pieceLength;
      const p0 = Math.floor((file.offset + start) / pl);
      const p1 = Math.floor((file.offset + Math.min(end, start + 4 * pl)) / pl);
      e.torrent.select(p0, p1, 1);
      e.torrent.critical(p0, p1);
    } catch { /* older engine */ }
    const stream = file.createReadStream({ start, end });
    stream.on('error', () => res.destroy());
    e.streams++; // one long read can last a whole film: it counts as use until it ends
    res.on('close', () => { e.streams--; e.lastUse = Date.now(); stream.destroy(); });
    stream.pipe(res);
  } catch (err) {
    json(res, err.status || 502, { error: String(err.message || err) });
  }
}

/** What the engine is doing right now, for the player's stats panel. */
export function statsHandler(res, id) {
  const e = active.get(id);
  const t = e && e.torrent;
  const f = e && (e.current || (t && pickFile(id, t)));
  if (!t || !f) return json(res, 200, { state: e ? 'connecting' : 'idle' });
  e.lastUse = Date.now();
  const first = f._startPiece, last = f._endPiece;
  const slices = 120;
  const have = [];
  for (let i = 0; i < slices; i++) {
    const a = first + Math.floor((i * (last - first + 1)) / slices);
    const b = first + Math.floor(((i + 1) * (last - first + 1)) / slices);
    let got = 0, n = 0;
    for (let p = a; p < Math.max(b, a + 1); p++) { n++; if (t.bitfield.get(p)) got++; }
    have.push(Math.round((got / n) * 100));
  }
  const web = t.wires.filter((w) => w.type === 'webSeed').length;
  json(res, 200, {
    state: 'streaming', name: f.name, size: f.length, progress: f.progress,
    peers: t.numPeers - web, webSeeds: web, down: t.downloadSpeed, up: t.uploadSpeed,
    pieces: last - first + 1, pieceLength: t.pieceLength, have,
  });
}

/** Subtitle files that come inside the torrent (like Stremio offers them). */
export async function subsHandler(res, id) {
  try {
    const e = await open(id);
    const subs = e.torrent.files
      .map((f, i) => ({ i, name: f.name, size: f.length }))
      .filter((f) => /\.(srt|vtt|ass|ssa)$/i.test(f.name) && f.size < 5 * 1024 * 1024);
    json(res, 200, subs);
  } catch (err) {
    json(res, err.status || 502, { error: String(err.message || err) });
  }
}
