// Real-Debrid API v1.0 proxy & torrent resolver (/api/rd/*).
// The API token arrives via the `x-rd` header (or falls back to saved settings.rdKey on /api/rd/play),
// is sent ONLY to https://api.real-debrid.com, and is never logged.
import crypto from 'node:crypto';

const RD_ORIGIN = 'https://api.real-debrid.com';
const RD_API = `${RD_ORIGIN}/rest/1.0`;
const UA = 'Marquee/1.0 (personal media app)';
const LINK_TTL = 60 * 60 * 1000; // 1 hour
const INSTANT_TTL = 5 * 60 * 1000; // 5 minutes
const POLL_TIMEOUT_MS = 25000;
const HASH_RE = /^[0-9a-f]{40}$/i;
const VIDEO_RE = /\.(mp4|mkv|avi|mov|webm|m4v|ts|m2ts|wmv|flv|mpg|mpeg)$/i;
const SAMPLE_RE = /\b(sample|trailer|preview|bonus|extras?)\b/i;

const linkCache = new Map(); // cacheKey -> { expires, data }
const inflight = new Map(); // cacheKey -> Promise<data>
const instantCache = new Map(); // `${tk}|${hash}` -> { expires, ok }
let instantDisabledUntil = 0;

function send(res, status, body) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function tokenFingerprint(token) {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function rdFetch(token, apiPath, opts = {}) {
  const url = new URL(RD_API + apiPath);
  if (url.origin !== RD_ORIGIN) throw new Error('invalid rd target');
  const ctrl = new AbortController();
  const ms = opts.timeoutMs || 15000;
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onParentAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const headers = {
      'User-Agent': UA,
      Authorization: `Bearer ${token}`,
      ...(opts.body !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    };
    const r = await fetch(url.href, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      redirect: 'error', // never forward Authorization across redirects
      signal: ctrl.signal,
    });
    const text = r.status === 204 ? '' : await r.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { /* non-JSON body */ }
    }
    return { ok: r.ok, status: r.status, json };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onParentAbort);
  }
}

function isVideoFile(f) {
  return VIDEO_RE.test(String(f?.path || ''));
}

function isSampleFile(f) {
  return SAMPLE_RE.test(String(f?.path || ''));
}

function matchEpisode(filePath, season, episode) {
  const p = String(filePath || '');
  const base = p.split('/').pop() || p;
  // S01E02, S01E02-E03, S01E02E03
  const seRe = /(?:^|[\s._\-\[\(])s0*(\d{1,3})[\s._-]*e0*(\d{1,4})(?:[\s._\-]*e?0*(\d{1,4}))?(?=$|[\s._\-\]\)])/gi;
  for (const m of p.matchAll(seRe)) {
    const s = Number(m[1]);
    const e1 = Number(m[2]);
    const e2 = m[3] ? Number(m[3]) : e1;
    if (s === season && episode >= e1 && episode <= Math.max(e1, e2)) return 3;
  }
  // 1x02, 01x02
  const xRe = /(?:^|[\s._\-\[\(])0*(\d{1,2})x0*(\d{1,4})(?=$|[\s._\-\]\)])/gi;
  for (const m of p.matchAll(xRe)) {
    if (Number(m[1]) === season && Number(m[2]) === episode) return 3;
  }
  // Season folder + episode number in filename
  const hasSeason = new RegExp(`(?:^|[\\s._\\-\\/\\[\\(])(?:season|s)[\\s._-]*0*${season}(?=$|[\\s._\\-\\/\\]\\)])`, 'i').test(p);
  const epTag = new RegExp(`(?:^|[\\s._\\-\\[\\(])(?:e|ep|episode)[\\s._-]*0*${episode}(?=$|[\\s._\\-\\]\\)])`, 'i').test(base);
  if (hasSeason && epTag) return 2;
  // Anime / single-season: E02 / EP02 / " - 02 " when no conflicting season tag exists
  const otherSeason = /(?:^|[\s._\-\/\[\(])(?:season|s)[\s._-]*0*(\d{1,2})(?=$|[\s._\-\/\]\)])/i.exec(p);
  const seasonOk = !otherSeason || Number(otherSeason[1]) === season;
  if (seasonOk && epTag) return 1;
  if (seasonOk) {
    const bare = base.replace(/\.[a-z0-9]{2,4}$/i, '');
    const dashEp = new RegExp(`(?:\\s-\\s|\\[|\\b)0*${episode}(?:v\\d)?(?:\\s|\\]|\\(|$|_)`, 'i');
    if (episode !== 720 && episode !== 1080 && episode !== 2160 && episode !== 264 && episode !== 265 && dashEp.test(bare)) {
      return hasSeason ? 2 : 1;
    }
  }
  return 0;
}

/** Pick the torrent file to select: explicit fileIdx, matching episode, or largest video. */
export function pickFile(files, opts = {}) {
  if (!Array.isArray(files) || !files.length) return null;
  const { fileIdx, season, episode } = opts;
  if (Number.isInteger(fileIdx) && fileIdx >= 0) {
    const direct = files.find((f) => f.id === fileIdx + 1) || files[fileIdx];
    if (direct && isVideoFile(direct)) return direct;
  }
  const videos = files.filter(isVideoFile);
  const mainVideos = videos.filter((f) => !isSampleFile(f));
  const pool = mainVideos.length ? mainVideos : videos;

  if (Number.isInteger(season) && season >= 0 && Number.isInteger(episode) && episode > 0 && pool.length) {
    let best = null;
    let bestScore = 0;
    for (const f of pool) {
      const score = matchEpisode(f.path, season, episode);
      if (score > bestScore || (score > 0 && score === bestScore && (f.bytes || 0) > (best?.bytes || 0))) {
        best = f;
        bestScore = score;
      }
    }
    if (best) return best;
  }

  const candidates = pool.length ? pool : files;
  return candidates.reduce((a, b) => ((b.bytes || 0) > (a.bytes || 0) ? b : a), candidates[0]);
}

function rdError(r, fallback) {
  const code = r.status === 401 ? 401 : r.status === 403 ? 403 : r.status === 429 ? 429 : 502;
  const msg = r.json?.error || fallback || `rd ${r.status}`;
  return Object.assign(new Error(String(msg)), { httpStatus: code, rdCode: r.json?.error_code });
}

function waitWithSignal(promise, signal, onDetach) {
  if (!signal) return promise;
  if (signal.aborted) {
    onDetach();
    return Promise.reject(new Error('aborted'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      onDetach();
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

async function resolveLink(token, { hash, fileIdx, season, episode }, signal) {
  const key = `${tokenFingerprint(token)}|${hash}|${fileIdx ?? ''}|${season ?? ''}|${episode ?? ''}`;
  const now = Date.now();
  const cached = linkCache.get(key);
  if (cached && cached.expires > now) return cached.data;

  let entry = inflight.get(key);
  if (!entry) {
    const jobCtrl = new AbortController();
    const jobSignal = jobCtrl.signal;
    const promise = (async () => {
      const magnet = `magnet:?xt=urn:btih:${hash}`;
      const add = await rdFetch(token, '/torrents/addMagnet', {
        method: 'POST',
        body: `magnet=${encodeURIComponent(magnet)}`,
        signal: jobSignal,
      });
      if (!add.ok || !add.json?.id) throw rdError(add, 'addMagnet failed');
      const id = String(add.json.id);

      const dropTorrent = () => rdFetch(token, `/torrents/delete/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: 6000 }).catch(() => {});

      const deadline = Date.now() + POLL_TIMEOUT_MS;
      let info = null;
      // Wait for magnet metadata if still converting
      while (Date.now() < deadline) {
        const r = await rdFetch(token, `/torrents/info/${encodeURIComponent(id)}`, { signal: jobSignal });
        if (!r.ok || !r.json) throw rdError(r, 'torrents/info failed');
        info = r.json;
        if (info.status !== 'magnet_conversion') break;
        await sleep(500, jobSignal);
      }
      if (!info) {
        dropTorrent();
        throw Object.assign(new Error('magnet conversion timeout'), { httpStatus: 504 });
      }
      if (info.status === 'magnet_error' || info.status === 'error' || info.status === 'virus' || info.status === 'dead') {
        dropTorrent();
        throw Object.assign(new Error(`torrent ${info.status}`), { httpStatus: 502 });
      }

      const picked = pickFile(info.files, { fileIdx, season, episode });
      if (!picked) {
        dropTorrent();
        throw Object.assign(new Error('no playable file in torrent'), { httpStatus: 404 });
      }

      if (info.status === 'waiting_files_selection') {
        const sel = await rdFetch(token, `/torrents/selectFiles/${encodeURIComponent(id)}`, {
          method: 'POST',
          body: `files=${encodeURIComponent(String(picked.id))}`,
          signal: jobSignal,
        });
        if (!sel.ok) {
          dropTorrent();
          throw rdError(sel, 'selectFiles failed');
        }
      }

      // Poll until downloaded (cached torrents finish immediately)
      let waitMs = 250;
      while (info.status !== 'downloaded') {
        if (Date.now() >= deadline) {
          throw Object.assign(new Error('torrent not ready yet'), { httpStatus: 504 });
        }
        await sleep(waitMs, jobSignal);
        waitMs = 1000;
        const r = await rdFetch(token, `/torrents/info/${encodeURIComponent(id)}`, { signal: jobSignal });
        if (!r.ok || !r.json) throw rdError(r, 'torrents/info failed');
        info = r.json;
        if (info.status === 'magnet_error' || info.status === 'error' || info.status === 'virus' || info.status === 'dead') {
          dropTorrent();
          throw Object.assign(new Error(`torrent ${info.status}`), { httpStatus: 502 });
        }
      }

      const links = Array.isArray(info.links) ? info.links : [];
      if (!links.length) throw Object.assign(new Error('no download links'), { httpStatus: 502 });

      let hosterLink = links[0];
      if (links.length > 1 && Array.isArray(info.files)) {
        const selected = info.files.filter((f) => f.selected === 1);
        const pos = selected.findIndex((f) => f.id === picked.id);
        if (pos >= 0 && links[pos]) hosterLink = links[pos];
      }

      const un = await rdFetch(token, '/unrestrict/link', {
        method: 'POST',
        body: `link=${encodeURIComponent(hosterLink)}`,
        signal: jobSignal,
      });
      if (!un.ok || !un.json?.download) throw rdError(un, 'unrestrict failed');
      const download = String(un.json.download);
      if (!/^https?:\/\//i.test(download)) throw Object.assign(new Error('bad download url'), { httpStatus: 502 });

      const data = {
        url: download,
        filename: un.json.filename || picked.path?.split('/').pop() || '',
        filesize: un.json.filesize || picked.bytes || 0,
        mimeType: un.json.mimeType || '',
      };
      if (linkCache.size >= 500) linkCache.delete(linkCache.keys().next().value);
      linkCache.set(key, { expires: Date.now() + LINK_TTL, data });
      return data;
    })().finally(() => {
      inflight.delete(key);
    });
    // Prevent unhandled rejection if all waiters detach before the job settles
    promise.catch(() => {});
    entry = { promise, ctrl: jobCtrl, waiters: 0 };
    inflight.set(key, entry);
  }

  entry.waiters++;
  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    entry.waiters--;
    if (entry.waiters <= 0) entry.ctrl.abort();
  };
  try {
    return await waitWithSignal(entry.promise, signal, detach);
  } finally {
    if (!detached) {
      detached = true;
      entry.waiters--;
    }
  }
}

async function handleUser(res, token) {
  if (!token) return send(res, 401, { error: 'missing token' });
  const r = await rdFetch(token, '/user');
  if (!r.ok || !r.json) {
    const err = rdError(r, 'user check failed');
    return send(res, err.httpStatus || 502, { error: err.message });
  }
  const u = r.json;
  return send(res, 200, {
    username: u.username || '',
    type: u.type || 'free',
    premium: Number(u.premium) || 0,
    expiration: u.expiration || null,
  });
}

async function handleInstant(res, token, hashes) {
  if (!token) return send(res, 401, { error: 'missing token' });
  const clean = [...new Set(hashes.map((h) => String(h || '').toLowerCase()).filter((h) => HASH_RE.test(h)))].slice(0, 50);
  if (!clean.length) return send(res, 200, { available: {}, supported: true });
  if (Date.now() < instantDisabledUntil) return send(res, 200, { available: {}, supported: false });

  const tk = tokenFingerprint(token);
  const now = Date.now();
  const available = {};
  const missing = [];
  for (const h of clean) {
    const hit = instantCache.get(`${tk}|${h}`);
    if (hit && hit.expires > now) available[h] = hit.ok;
    else missing.push(h);
  }

  for (let i = 0; i < missing.length; i += 25) {
    const chunk = missing.slice(i, i + 25);
    const r = await rdFetch(token, `/torrents/instantAvailability/${chunk.join('/')}`, { timeoutMs: 8000 });
    if (r.status === 403 || r.status === 451 || r.json?.error_code === 37) {
      // Real-Debrid disabled instantAvailability (error_code 37) on most accounts; degrade gracefully.
      if (r.json?.error_code === 37) instantDisabledUntil = Date.now() + 6 * 60 * 60 * 1000;
      return send(res, 200, { available: {}, supported: false });
    }
    if (!r.ok || !r.json || typeof r.json !== 'object') {
      return send(res, 200, { available, supported: Object.keys(available).length > 0 });
    }
    for (const h of chunk) {
      const entry = r.json[h] || r.json[h.toUpperCase()];
      const ok = !!(entry && Array.isArray(entry.rd) && entry.rd.length > 0);
      available[h] = ok;
      if (instantCache.size >= 2000) instantCache.delete(instantCache.keys().next().value);
      instantCache.set(`${tk}|${h}`, { expires: Date.now() + INSTANT_TTL, ok });
    }
  }
  return send(res, 200, { available, supported: true });
}

function parseResolveParams(q) {
  const hash = (q.get('hash') || '').trim().toLowerCase();
  if (!HASH_RE.test(hash)) return null;
  const parseIntOpt = (k, min) => {
    const v = q.get(k);
    if (v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isInteger(n) && n >= min ? n : undefined;
  };
  return {
    hash,
    fileIdx: parseIntOpt('file', 0),
    season: parseIntOpt('season', 0),
    episode: parseIntOpt('episode', 1),
  };
}

/** Handles /api/rd/* routes. Returns false for other paths. */
export function rdRoute(req, res, u, { getRdKey, readBody } = {}) {
  const p = u.pathname;
  if (!p.startsWith('/api/rd/')) return false;

  const headerToken = String(req.headers['x-rd'] || '').trim();
  const resolveToken = () => headerToken || (typeof getRdKey === 'function' ? String(getRdKey() || '').trim() : '');

  const done = (async () => {
    if (p === '/api/rd/user') {
      if (req.method !== 'GET') return send(res, 405, { error: 'method' });
      return handleUser(res, headerToken);
    }

    if (p === '/api/rd/instant') {
      if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'method' });
      let hashes = [];
      if (req.method === 'POST' && typeof readBody === 'function') {
        try {
          const j = JSON.parse(await readBody(req) || '{}');
          if (Array.isArray(j.hashes)) hashes = j.hashes;
        } catch { return send(res, 400, { error: 'bad body' }); }
      } else {
        hashes = (u.searchParams.get('hashes') || '').split(',').filter(Boolean);
      }
      return handleInstant(res, resolveToken(), hashes);
    }

    if (p === '/api/rd/resolve' || p === '/api/rd/play') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' });
      const token = resolveToken();
      if (!token) return send(res, 401, { error: 'missing token' });
      const params = parseResolveParams(u.searchParams);
      if (!params) return send(res, 400, { error: 'bad hash' });

      const ctrl = new AbortController();
      req.on('aborted', () => ctrl.abort());
      res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });

      const data = await resolveLink(token, params, ctrl.signal);
      if (res.destroyed || res.headersSent) return;
      if (p === '/api/rd/play') {
        res.writeHead(302, { Location: data.url, 'Cache-Control': 'no-store' });
        return res.end();
      }
      return send(res, 200, data);
    }

    return send(res, 404, { error: 'not found' });
  })();

  done.catch((e) => {
    if (res.destroyed || res.headersSent) return;
    if (e?.message === 'aborted') return res.end();
    const status = e?.httpStatus || 502;
    send(res, status, { error: String(e?.message || 'rd error') });
  });
  return true;
}
