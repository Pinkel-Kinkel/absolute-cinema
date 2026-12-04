// PC offline downloads server routes (/api/downloads/*) — item 72c/d.
// Downloads files into <DATA>/downloads/<safeId>/ with HTTP Range resume, saves subtitle/poster sidecars,
// and streams completed files locally with 64-bit HTTP 206 Partial Content seeking.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const UA = 'AbsoluteCinema/1.0 (personal media app)';
const MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const activeJobs = new Map(); // safeId -> { ctrl, speedBps, lastBytes, lastAt }

function sendJson(res, status, data) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function sanitizeSeg(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+/g, '.').slice(0, 120);
  if (!cleaned || cleaned === '.' || cleaned === '..') return '';
  return cleaned;
}

function safeChild(rootDir, ...segs) {
  const clean = segs.map(sanitizeSeg);
  if (clean.some((s) => !s)) return null;
  const full = path.resolve(rootDir, ...clean);
  if (!full.startsWith(path.resolve(rootDir) + path.sep)) return null;
  return full;
}

function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, filePath);
}

function dirSize(target) {
  if (!fs.existsSync(target)) return 0;
  let st;
  try { st = fs.statSync(target); } catch { return 0; }
  if (st.isFile()) return st.size;
  let total = 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    total += dirSize(path.join(target, entry.name));
  }
  return total;
}

function getStorageInfo(downloadsDir) {
  fs.mkdirSync(downloadsDir, { recursive: true });
  const usedBytes = dirSize(downloadsDir);
  let freeBytes = 0;
  let totalBytes = 0;
  try {
    if (typeof fs.statfsSync === 'function') {
      const s = fs.statfsSync(downloadsDir);
      freeBytes = Number(s.bavail) * Number(s.bsize);
      totalBytes = Number(s.blocks) * Number(s.bsize);
    }
  } catch { /* fallback 0 */ }
  return { usedBytes, freeBytes, totalBytes, dir: downloadsDir };
}

function readItemStatus(downloadsDir, safeId) {
  const itemDir = safeChild(downloadsDir, safeId);
  if (!itemDir || !fs.existsSync(itemDir)) return null;
  const statePath = path.join(itemDir, 'state.json');
  const metaPath = path.join(itemDir, 'meta.json');
  const st = readJsonSafe(statePath, null);
  const meta = readJsonSafe(metaPath, null);
  if (!st && !meta) return null;

  const filename = sanitizeSeg(st?.filename || 'video.mp4') || 'video.mp4';
  const finalFile = path.join(itemDir, filename);
  const partFile = path.join(itemDir, filename + '.part');
  const job = activeJobs.get(safeId);

  let status = st?.status || 'paused';
  let downloadedBytes = Number(st?.downloadedBytes || 0);
  let totalBytes = Number(st?.totalBytes || 0);

  if (status === 'completed' && fs.existsSync(finalFile)) {
    const len = fs.statSync(finalFile).size;
    downloadedBytes = len;
    totalBytes = Math.max(totalBytes, len);
  } else if (fs.existsSync(partFile)) {
    downloadedBytes = fs.statSync(partFile).size;
    if (status === 'downloading' && !job) {
      status = 'paused';
      writeJsonAtomic(statePath, { ...(st || {}), id: safeId, filename, status, downloadedBytes, totalBytes, updatedAt: Date.now() });
    }
  } else if (status === 'downloading' && !job) {
    status = 'paused';
  }

  const posterExists = fs.existsSync(path.join(itemDir, 'poster.jpg'));
  const backdropExists = fs.existsSync(path.join(itemDir, 'backdrop.jpg'));
  const encId = encodeURIComponent(safeId);

  return {
    id: safeId,
    status,
    filename,
    downloadedBytes,
    totalBytes,
    speedBps: job ? job.speedBps : 0,
    progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : (status === 'completed' ? 1 : 0),
    error: st?.error || '',
    updatedAt: st?.updatedAt || Date.now(),
    streamUrl: fs.existsSync(finalFile) ? `./api/downloads/file/${encId}/${encodeURIComponent(filename)}` : undefined,
    posterUrl: posterExists ? `./api/downloads/file/${encId}/poster.jpg` : undefined,
    backdropUrl: backdropExists ? `./api/downloads/file/${encId}/backdrop.jpg` : undefined,
    meta,
  };
}

function listAllItems(downloadsDir) {
  fs.mkdirSync(downloadsDir, { recursive: true });
  const items = [];
  for (const entry of fs.readdirSync(downloadsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const info = readItemStatus(downloadsDir, entry.name);
    if (info) items.push(info);
  }
  items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return items;
}

function parseContentRangeTotal(headerVal) {
  const m = /\/(\d+)\s*$/.exec(String(headerVal || ''));
  return m ? Number(m[1]) : 0;
}

function startDownloadWorker(downloadsDir, safeId, url, filename, resume) {
  const prev = activeJobs.get(safeId);
  if (prev) prev.ctrl.abort();

  const itemDir = safeChild(downloadsDir, safeId);
  fs.mkdirSync(itemDir, { recursive: true });
  const statePath = path.join(itemDir, 'state.json');
  const finalFile = path.join(itemDir, filename);
  const partFile = path.join(itemDir, filename + '.part');

  if (!resume) {
    try { fs.rmSync(partFile, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(finalFile, { force: true }); } catch { /* ignore */ }
  }

  let existingBytes = resume && fs.existsSync(partFile) ? fs.statSync(partFile).size : 0;
  const prevState = readJsonSafe(statePath, {}) || {};
  let totalBytes = Number(prevState.totalBytes || 0);

  const ctrl = new AbortController();
  const job = { ctrl, speedBps: 0, lastBytes: existingBytes, lastAt: Date.now() };
  activeJobs.set(safeId, job);

  const saveState = (patch) => {
    try {
      const cur = readJsonSafe(statePath, {}) || {};
      writeJsonAtomic(statePath, {
        ...cur,
        id: safeId,
        filename,
        downloadedBytes: existingBytes,
        totalBytes,
        updatedAt: Date.now(),
        ...patch,
      });
    } catch { /* ignore */ }
  };

  saveState({ status: 'downloading', error: '' });

  (async () => {
    let ws = null;
    try {
      const headers = { 'User-Agent': UA };
      if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;

      const r = await fetch(url, { method: 'GET', headers, redirect: 'follow', signal: ctrl.signal });

      // If Range was past EOF (416) and file matches expected size, treat as complete.
      if (r.status === 416 && existingBytes > 0 && totalBytes > 0 && existingBytes >= totalBytes) {
        fs.renameSync(partFile, finalFile);
        saveState({ status: 'completed', downloadedBytes: existingBytes, totalBytes: existingBytes, error: '' });
        return;
      }

      if (!r.ok && r.status !== 206) {
        throw new Error(`HTTP ${r.status}`);
      }

      const append = r.status === 206 && existingBytes > 0;
      if (append) {
        const rangeTotal = parseContentRangeTotal(r.headers.get('content-range'));
        const cl = Number(r.headers.get('content-length') || 0);
        if (rangeTotal > 0) totalBytes = rangeTotal;
        else if (cl > 0) totalBytes = existingBytes + cl;
      } else {
        existingBytes = 0;
        const cl = Number(r.headers.get('content-length') || 0);
        if (cl > 0) totalBytes = cl;
      }
      saveState({ status: 'downloading', downloadedBytes: existingBytes, totalBytes, error: '' });

      if (!r.body) throw new Error('empty body');
      ws = fs.createWriteStream(partFile, { flags: append ? 'a' : 'w' });

      const nodeStream = Readable.fromWeb(r.body);
      let lastPersist = Date.now();

      for await (const chunk of nodeStream) {
        if (ctrl.signal.aborted) break;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!ws.write(buf)) {
          await new Promise((resolve, reject) => {
            ws.once('drain', resolve);
            ws.once('error', reject);
          });
        }
        existingBytes += buf.length;
        const now = Date.now();
        const dt = now - job.lastAt;
        if (dt >= 500) {
          job.speedBps = Math.round(((existingBytes - job.lastBytes) * 1000) / dt);
          job.lastBytes = existingBytes;
          job.lastAt = now;
        }
        if (now - lastPersist >= 1000) {
          lastPersist = now;
          saveState({ status: 'downloading', downloadedBytes: existingBytes, totalBytes });
        }
      }

      await new Promise((resolve, reject) => {
        ws.end(() => resolve());
        ws.once('error', reject);
      });
      ws = null;

      if (ctrl.signal.aborted) {
        // Paused or deleted
        if (fs.existsSync(itemDir)) {
          saveState({ status: 'paused', downloadedBytes: existingBytes, totalBytes });
        }
        return;
      }

      if (totalBytes > 0 && existingBytes < totalBytes) {
        saveState({ status: 'paused', downloadedBytes: existingBytes, totalBytes, error: 'interrupted' });
        return;
      }

      totalBytes = Math.max(totalBytes, existingBytes);
      if (fs.existsSync(finalFile)) fs.rmSync(finalFile, { force: true });
      fs.renameSync(partFile, finalFile);
      saveState({ status: 'completed', downloadedBytes: existingBytes, totalBytes, error: '' });
    } catch (err) {
      if (ws) {
        try { ws.destroy(); } catch { /* ignore */ }
      }
      if (ctrl.signal.aborted) {
        if (fs.existsSync(itemDir)) {
          const curLen = fs.existsSync(partFile) ? fs.statSync(partFile).size : existingBytes;
          saveState({ status: 'paused', downloadedBytes: curLen, totalBytes });
        }
      } else if (fs.existsSync(itemDir)) {
        const curLen = fs.existsSync(partFile) ? fs.statSync(partFile).size : existingBytes;
        saveState({ status: 'failed', downloadedBytes: curLen, totalBytes, error: String(err?.message || err) });
      }
    } finally {
      if (activeJobs.get(safeId) === job) activeJobs.delete(safeId);
    }
  })();
}

function serveDownloadFile(req, res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    return res.end('{"error":"not found"}');
  }
  const total = fs.statSync(filePath).size;
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range && /^bytes=/i.test(range)) {
    const spec = range.slice(6).split(',')[0].trim();
    const [sRaw, eRaw] = spec.split('-');
    let start = 0;
    let end = total > 0 ? total - 1 : 0;
    if (sRaw === '' && eRaw !== '') {
      const suffix = Number(eRaw);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      start = Math.max(0, total - suffix);
    } else {
      start = Number(sRaw);
      end = eRaw ? Math.min(total - 1, Number(eRaw)) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    const len = end - start + 1;
    res.writeHead(206, {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': len,
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    const rs = fs.createReadStream(filePath, { start, end });
    rs.on('error', () => { if (!res.writableEnded) res.end(); });
    return rs.pipe(res);
  }

  res.writeHead(200, {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Cache-Control': ext === '.jpg' || ext === '.png' || ext === '.webp' ? 'public, max-age=86400' : 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  const rs = fs.createReadStream(filePath);
  rs.on('error', () => { if (!res.writableEnded) res.end(); });
  return rs.pipe(res);
}

/** Handles /api/downloads* routes on the PC local server. Returns false for other paths. */
export function downloadsRoute(req, res, u, { dataDir, readBody } = {}) {
  const p = u.pathname;
  if (p !== '/api/downloads' && !p.startsWith('/api/downloads/')) return false;

  const downloadsDir = path.join(dataDir || path.resolve('data'), 'downloads');

  const done = (async () => {
    if (p === '/api/downloads' && req.method === 'GET') {
      return sendJson(res, 200, {
        items: listAllItems(downloadsDir),
        storage: getStorageInfo(downloadsDir),
      });
    }

    if (p === '/api/downloads/start' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const safeId = sanitizeSeg(body.id);
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      const filename = sanitizeSeg(body.filename || 'video.mp4') || 'video.mp4';
      if (!safeId || !/^https?:\/\//i.test(url)) {
        return sendJson(res, 400, { error: 'invalid download request' });
      }
      const itemDir = safeChild(downloadsDir, safeId);
      fs.mkdirSync(itemDir, { recursive: true });
      if (body.meta && typeof body.meta === 'object') {
        writeJsonAtomic(path.join(itemDir, 'meta.json'), body.meta);
      }
      startDownloadWorker(downloadsDir, safeId, url, filename, !!body.resume);
      return sendJson(res, 200, readItemStatus(downloadsDir, safeId));
    }

    if (p === '/api/downloads/pause' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const safeId = sanitizeSeg(body.id);
      if (!safeId) return sendJson(res, 400, { error: 'invalid id' });
      const job = activeJobs.get(safeId);
      if (job) {
        job.ctrl.abort();
        activeJobs.delete(safeId);
      }
      const itemDir = safeChild(downloadsDir, safeId);
      if (itemDir && fs.existsSync(itemDir)) {
        const statePath = path.join(itemDir, 'state.json');
        const st = readJsonSafe(statePath, {}) || {};
        writeJsonAtomic(statePath, { ...st, id: safeId, status: 'paused', updatedAt: Date.now() });
      }
      return sendJson(res, 200, readItemStatus(downloadsDir, safeId) || { id: safeId, status: 'paused' });
    }

    if (p === '/api/downloads/sidecar' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const safeId = sanitizeSeg(body.id);
      const safeName = sanitizeSeg(body.name);
      if (!safeId || !safeName || typeof body.content !== 'string') {
        return sendJson(res, 400, { error: 'invalid sidecar' });
      }
      const target = safeChild(downloadsDir, safeId, safeName);
      if (!target) return sendJson(res, 400, { error: 'bad path' });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = target + '.tmp';
      fs.writeFileSync(tmp, body.content, 'utf8');
      fs.renameSync(tmp, target);
      return sendJson(res, 200, { ok: true, url: `./api/downloads/file/${encodeURIComponent(safeId)}/${encodeURIComponent(safeName)}` });
    }

    if (p === '/api/downloads/image' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      const safeId = sanitizeSeg(body.id);
      const safeName = sanitizeSeg(body.name || 'poster.jpg');
      const imgUrl = typeof body.url === 'string' ? body.url.trim() : '';
      if (!safeId || !safeName || !/^https?:\/\//i.test(imgUrl)) {
        return sendJson(res, 400, { error: 'invalid image request' });
      }
      const target = safeChild(downloadsDir, safeId, safeName);
      if (!target) return sendJson(res, 400, { error: 'bad path' });
      const r = await fetch(imgUrl, { headers: { 'User-Agent': UA }, redirect: 'follow' });
      if (!r.ok) return sendJson(res, 502, { error: `image ${r.status}` });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > 10 * 1024 * 1024) return sendJson(res, 413, { error: 'image too large' });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buf);
      return sendJson(res, 200, { ok: true, url: `./api/downloads/file/${encodeURIComponent(safeId)}/${encodeURIComponent(safeName)}` });
    }

    const fileMatch = /^\/api\/downloads\/file\/([^/]+)\/([^/]+)$/.exec(p);
    if (fileMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const safeId = sanitizeSeg(decodeURIComponent(fileMatch[1]));
      const safeName = sanitizeSeg(decodeURIComponent(fileMatch[2]));
      const target = safeChild(downloadsDir, safeId, safeName);
      if (!target) return sendJson(res, 400, { error: 'bad path' });
      return serveDownloadFile(req, res, target);
    }

    const delMatch = /^\/api\/downloads\/([^/]+)$/.exec(p);
    if (delMatch && req.method === 'DELETE') {
      const safeId = sanitizeSeg(decodeURIComponent(delMatch[1]));
      if (!safeId) return sendJson(res, 400, { error: 'invalid id' });
      const job = activeJobs.get(safeId);
      if (job) {
        job.ctrl.abort();
        activeJobs.delete(safeId);
      }
      const itemDir = safeChild(downloadsDir, safeId);
      if (itemDir && fs.existsSync(itemDir)) {
        fs.rmSync(itemDir, { recursive: true, force: true });
      }
      return sendJson(res, 200, { ok: true, id: safeId });
    }

    return sendJson(res, 404, { error: 'not found' });
  })();

  done.catch((err) => {
    if (res.headersSent || res.destroyed) return;
    sendJson(res, 500, { error: String(err?.message || err) });
  });
  return true;
}
