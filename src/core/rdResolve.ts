// Device-local Real-Debrid resolver, file picker, 24-hour per-hash cache, and lazy RD URL helpers.
// Pure core module (no Node-only or DOM-only dependencies): runs in Node, browser/WebView2, and Capacitor native.
// The Real-Debrid API key is sent ONLY to https://api.real-debrid.com and is never logged or cached on disk.

export const RD_ORIGIN = 'https://api.real-debrid.com';
export const RD_API = `${RD_ORIGIN}/rest/1.0`;
export const LAZY_RD_PREFIX = 'rd://resolve?';
export const RD_CACHE_KEY = 'ac-core-rd-cache';
export const RD_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for confirmed cached hashes
export const RD_UNCACHED_TTL_MS = 15 * 60 * 1000; // 15 minutes for confirmed uncached hashes
export const RD_LINK_TTL_MS = 60 * 60 * 1000; // 1 hour in-memory direct link cache

const HASH_RE = /^[0-9a-f]{40}$/i;
const VIDEO_RE = /\.(mp4|mkv|avi|mov|webm|m4v|ts|m2ts|wmv|flv|mpg|mpeg)$/i;
const SAMPLE_RE = /\b(sample|trailer|preview|bonus|extras?)\b/i;
const FATAL_STATUSES = new Set(['magnet_error', 'error', 'virus', 'dead']);

export interface RdTorrentFile {
  id: number;
  path: string;
  bytes?: number;
  selected?: number;
}

export interface RdHttpResponse {
  ok: boolean;
  status: number;
  json: any;
}

export interface RdTransportOpts {
  method: 'GET' | 'POST' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type RdTransport = (url: string, opts: RdTransportOpts) => Promise<RdHttpResponse>;

export interface RdResolveParams {
  hash: string;
  fileIdx?: number;
  filename?: string;
  season?: number;
  episode?: number;
}

export interface RdResolvedLink {
  url: string;
  filename: string;
  filesize: number;
  mimeType: string;
}

export type RdResolveResult =
  | ({ cached: true } & RdResolvedLink)
  | { cached: false; reason: 'not_cached' | 'no_file' | 'torrent_error' | 'timeout'; status?: string }
  | { cached: null; error: string; httpStatus: number; rdCode?: number };

export interface RdUserInfo {
  username: string;
  type: string;
  premium: number;
  expiration: string | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Ensures every Real-Debrid request targets ONLY https://api.real-debrid.com/rest/1.0/*. */
export function assertRdUrl(apiPath: string): string {
  const url = new URL(RD_API + apiPath);
  if (url.origin !== RD_ORIGIN || !url.pathname.startsWith('/rest/1.0/')) {
    throw new Error('invalid rd target');
  }
  return url.href;
}

export function isValidInfoHash(hash?: string | null): hash is string {
  return typeof hash === 'string' && HASH_RE.test(hash.trim());
}

export function makeLazyRdUrl(params: RdResolveParams & { uncached?: boolean }): string {
  const hash = params.hash.trim().toLowerCase();
  const q = new URLSearchParams({ hash });
  if (Number.isInteger(params.fileIdx) && (params.fileIdx as number) >= 0) q.set('file', String(params.fileIdx));
  if (params.filename && params.filename.trim()) q.set('filename', params.filename.trim().slice(0, 300));
  if (Number.isInteger(params.season) && (params.season as number) >= 0) q.set('season', String(params.season));
  if (Number.isInteger(params.episode) && (params.episode as number) > 0) q.set('episode', String(params.episode));
  if (params.uncached) q.set('uncached', '1');
  return LAZY_RD_PREFIX + q.toString();
}

export function isLazyRdUrl(url?: string | null): boolean {
  return typeof url === 'string' && url.startsWith(LAZY_RD_PREFIX);
}

export function parseLazyRdUrl(url?: string | null): (RdResolveParams & { uncached?: boolean }) | null {
  if (!isLazyRdUrl(url)) return null;
  const q = new URLSearchParams(url!.slice(LAZY_RD_PREFIX.length));
  const hash = (q.get('hash') || '').trim().toLowerCase();
  if (!HASH_RE.test(hash)) return null;
  const intOpt = (k: string, min: number): number | undefined => {
    const raw = q.get(k);
    if (raw === null || raw === '') return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= min ? n : undefined;
  };
  const filename = (q.get('filename') || '').trim().slice(0, 300) || undefined;
  return {
    hash,
    fileIdx: intOpt('file', 0),
    filename,
    season: intOpt('season', 0),
    episode: intOpt('episode', 1),
    uncached: q.get('uncached') === '1',
  };
}

export function rdLinkCacheKey(p: RdResolveParams): string {
  const hash = p.hash.trim().toLowerCase();
  const fn = (p.filename || '').trim().toLowerCase();
  return `${hash}|${p.fileIdx ?? ''}|${fn}|${p.season ?? ''}|${p.episode ?? ''}`;
}

function isVideoFile(f: RdTorrentFile | undefined | null): boolean {
  return VIDEO_RE.test(String(f?.path || ''));
}

function isSampleFile(f: RdTorrentFile | undefined | null): boolean {
  return SAMPLE_RE.test(String(f?.path || ''));
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase().trim();
}

function baseName(p: string): string {
  const n = normPath(p);
  const idx = n.lastIndexOf('/');
  return idx >= 0 ? n.slice(idx + 1) : n;
}

export function matchEpisode(filePath: string, season: number, episode: number): number {
  const p = String(filePath || '');
  const base = p.split('/').pop() || p;
  const seRe = /(?:^|[\s._\-\[\(])s0*(\d{1,3})[\s._-]*e0*(\d{1,4})(?:[\s._\-]*e?0*(\d{1,4}))?(?=$|[\s._\-\]\)])/gi;
  for (const m of p.matchAll(seRe)) {
    const s = Number(m[1]);
    const e1 = Number(m[2]);
    const e2 = m[3] ? Number(m[3]) : e1;
    if (s === season && episode >= e1 && episode <= Math.max(e1, e2)) return 3;
  }
  const xRe = /(?:^|[\s._\-\[\(])0*(\d{1,2})x0*(\d{1,4})(?=$|[\s._\-\]\)])/gi;
  for (const m of p.matchAll(xRe)) {
    if (Number(m[1]) === season && Number(m[2]) === episode) return 3;
  }
  const hasSeason = new RegExp(`(?:^|[\\s._\\-\\/\\[\\(])(?:season|s)[\\s._-]*0*${season}(?=$|[\\s._\\-\\/\\]\\)])`, 'i').test(p);
  const epTag = new RegExp(`(?:^|[\\s._\\-\\[\\(])(?:e|ep|episode)[\\s._-]*0*${episode}(?=$|[\\s._\\-\\]\\)])`, 'i').test(base);
  if (hasSeason && epTag) return 2;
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

/** Picks the file inside a torrent: explicit filename, fileIdx, matching episode, or largest video. */
export function pickTorrentFile(
  files: RdTorrentFile[],
  opts: { fileIdx?: number; filename?: string; season?: number; episode?: number } = {},
): RdTorrentFile | null {
  if (!Array.isArray(files) || !files.length) return null;
  const videos = files.filter(isVideoFile);

  if (opts.filename && opts.filename.trim() && videos.length) {
    const wantPath = normPath(opts.filename);
    const wantBase = baseName(opts.filename);
    const exactSuffix = videos.find((f) => {
      const fp = normPath(f.path);
      return fp === wantPath || fp.endsWith('/' + wantPath);
    });
    if (exactSuffix) return exactSuffix;
    if (wantBase) {
      const byBase = videos.find((f) => baseName(f.path) === wantBase);
      if (byBase) return byBase;
    }
  }

  const { fileIdx, season, episode } = opts;
  if (Number.isInteger(fileIdx) && (fileIdx as number) >= 0) {
    const idx = fileIdx as number;
    const direct = files.find((f) => f.id === idx + 1) || files[idx];
    if (direct && isVideoFile(direct)) return direct;
  }

  const mainVideos = videos.filter((f) => !isSampleFile(f));
  const pool = mainVideos.length ? mainVideos : videos;

  if (Number.isInteger(season) && (season as number) >= 0 && Number.isInteger(episode) && (episode as number) > 0 && pool.length) {
    let best: RdTorrentFile | null = null;
    let bestScore = 0;
    for (const f of pool) {
      const score = matchEpisode(f.path, season as number, episode as number);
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

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function errorStatus(r: RdHttpResponse): number {
  if (r.status === 401 || r.status === 403 || r.status === 429 || r.status === 451) return r.status;
  return 502;
}

export interface ResolveRdOptions {
  /** True (default): only use torrents RD reports as 'downloaded' within a few seconds; delete & skip uncached ones. */
  cachedOnly?: boolean;
  /** Max time to wait after selectFiles for 'downloaded' (ms). Default 3500 ms in cachedOnly mode, 25000 ms otherwise. */
  pollTimeoutMs?: number;
  /** Max time to wait for magnet_conversion (ms). Default 3500 ms in cachedOnly mode, 25000 ms otherwise. */
  convertTimeoutMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Resolves a single infoHash through Real-Debrid using the caller's transport.
 * In cachedOnly mode (default): adds magnet -> selects file -> checks if RD reports 'downloaded' within a few seconds ->
 * unrestricts link; if still downloading/queued/not ready, deletes the torrent and returns { cached: false }.
 */
export async function resolveRdHash(
  token: string,
  params: RdResolveParams,
  transport: RdTransport,
  opts: ResolveRdOptions = {},
): Promise<RdResolveResult> {
  const cleanToken = (token || '').trim();
  if (!cleanToken) return { cached: null, error: 'missing token', httpStatus: 401 };
  const hash = (params.hash || '').trim().toLowerCase();
  if (!HASH_RE.test(hash)) return { cached: false, reason: 'torrent_error', status: 'bad_hash' };

  const cachedOnly = opts.cachedOnly !== false;
  const sleep = opts.sleep || defaultSleep;
  const signal = opts.signal;
  const convertMs = opts.convertTimeoutMs ?? (cachedOnly ? 3500 : 25000);
  const pollMs = opts.pollTimeoutMs ?? (cachedOnly ? 3500 : 25000);

  const rdCall = async (apiPath: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', body?: string, timeoutMs = 12000) => {
    const url = assertRdUrl(apiPath);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cleanToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    };
    const send = () => transport(url, { method, headers, body, timeoutMs, signal });
    const r = await send();
    // asked too often in one moment: wait and ask once more before giving up on the account
    if (r.status !== 429) return r;
    await sleep(1500, signal);
    return send();
  };

  let torrentId = '';
  const dropTorrent = () => {
    if (!torrentId) return;
    const id = torrentId;
    torrentId = '';
    const url = assertRdUrl(`/torrents/delete/${encodeURIComponent(id)}`);
    const send = () => transport(url, { method: 'DELETE', headers: { Authorization: `Bearer ${cleanToken}` }, timeoutMs: 6000 });
    // one left behind counts as an active download, and enough of them fill the account's limit
    void send().then(async (r) => {
      if (r.status !== 429 && r.status < 500) return;
      await sleep(3000);
      await send();
    }).catch(() => {});
  };

  try {
    const magnet = `magnet:?xt=urn:btih:${hash}`;
    const add = await rdCall('/torrents/addMagnet', 'POST', `magnet=${encodeURIComponent(magnet)}`);
    if (!add.ok || !add.json?.id) {
      const code = errorStatus(add);
      const errText = String(add.json?.error || `rd ${add.status}`);
      if (code === 401 || code === 403 || code === 429 || code === 451 || /infringing/i.test(errText)) {
        const httpStatus = code === 502 && /infringing/i.test(errText) ? 451 : code;
        return { cached: null, error: errText, httpStatus, rdCode: add.json?.error_code };
      }
      return { cached: false, reason: 'torrent_error', status: String(add.json?.error || `http_${add.status}`) };
    }
    torrentId = String(add.json.id);

    const convertDeadline = Date.now() + convertMs;
    let info: any = null;
    while (true) {
      const r = await rdCall(`/torrents/info/${encodeURIComponent(torrentId)}`);
      if (!r.ok || !r.json) {
        const code = errorStatus(r);
        dropTorrent();
        return { cached: null, error: String(r.json?.error || `rd ${r.status}`), httpStatus: code, rdCode: r.json?.error_code };
      }
      info = r.json;
      if (info.status !== 'magnet_conversion') break;
      if (Date.now() >= convertDeadline) {
        dropTorrent();
        return { cached: false, reason: 'timeout', status: 'magnet_conversion' };
      }
      await sleep(400, signal);
    }

    if (!info || FATAL_STATUSES.has(info.status)) {
      dropTorrent();
      return { cached: false, reason: 'torrent_error', status: String(info?.status || 'error') };
    }

    const picked = pickTorrentFile(info.files || [], {
      fileIdx: params.fileIdx,
      filename: params.filename,
      season: params.season,
      episode: params.episode,
    });
    if (!picked) {
      dropTorrent();
      return { cached: false, reason: 'no_file', status: 'no_file' };
    }

    if (info.status === 'waiting_files_selection') {
      const sel = await rdCall(
        `/torrents/selectFiles/${encodeURIComponent(torrentId)}`,
        'POST',
        `files=${encodeURIComponent(String(picked.id))}`,
      );
      if (!sel.ok) {
        dropTorrent();
        const code = errorStatus(sel);
        const errText = String(sel.json?.error || `rd ${sel.status}`);
        if (code === 401 || code === 403 || code === 429 || code === 451 || /infringing/i.test(errText)) {
          const httpStatus = code === 502 && /infringing/i.test(errText) ? 451 : code;
          return { cached: null, error: errText, httpStatus, rdCode: sel.json?.error_code };
        }
        return { cached: false, reason: 'torrent_error', status: String(sel.json?.error || 'select_failed') };
      }
    }

    const pollDeadline = Date.now() + pollMs;
    const delays = cachedOnly ? [250, 500, 900, 1200] : [250, 1000];
    let step = 0;
    let activeDownloadChecks = 0;
    while (info.status !== 'downloaded' || !Array.isArray(info.links) || !info.links.length) {
      if (Date.now() >= pollDeadline) {
        if (cachedOnly) dropTorrent();
        return { cached: false, reason: 'not_cached', status: String(info.status || 'timeout') };
      }
      const waitMs = Math.min(delays[Math.min(step++, delays.length - 1)], Math.max(50, pollDeadline - Date.now()));
      await sleep(waitMs, signal);
      const r = await rdCall(`/torrents/info/${encodeURIComponent(torrentId)}`);
      if (!r.ok || !r.json) {
        const code = errorStatus(r);
        if (cachedOnly) dropTorrent();
        return { cached: null, error: String(r.json?.error || `rd ${r.status}`), httpStatus: code, rdCode: r.json?.error_code };
      }
      info = r.json;
      if (FATAL_STATUSES.has(info.status)) {
        dropTorrent();
        return { cached: false, reason: 'torrent_error', status: String(info.status) };
      }
      if (cachedOnly && (info.status === 'downloading' || info.status === 'queued') && (Number(info.progress) || 0) < 100) {
        activeDownloadChecks++;
        if (activeDownloadChecks >= 2) {
          dropTorrent();
          return { cached: false, reason: 'not_cached', status: String(info.status) };
        }
      }
    }

    const links: string[] = Array.isArray(info.links) ? info.links : [];
    if (!links.length) {
      dropTorrent();
      return { cached: false, reason: 'no_file', status: 'no_links' };
    }

    let hosterLink = links[0];
    if (links.length > 1 && Array.isArray(info.files)) {
      const selected = info.files.filter((f: RdTorrentFile) => f.selected === 1);
      const pos = selected.findIndex((f: RdTorrentFile) => f.id === picked.id);
      if (pos >= 0 && links[pos]) hosterLink = links[pos];
    }

    const un = await rdCall('/unrestrict/link', 'POST', `link=${encodeURIComponent(hosterLink)}`);
    if (!un.ok || !un.json?.download) {
      const code = errorStatus(un);
      return { cached: null, error: String(un.json?.error || 'unrestrict failed'), httpStatus: code, rdCode: un.json?.error_code };
    }
    const download = String(un.json.download);
    if (!/^https?:\/\//i.test(download)) {
      return { cached: null, error: 'bad download url', httpStatus: 502 };
    }

    // Downloaded & unrestricted: keep torrent on RD so the download URL remains valid.
    torrentId = '';
    return {
      cached: true,
      url: download,
      filename: String(un.json.filename || picked.path.split('/').pop() || ''),
      filesize: Number(un.json.filesize || picked.bytes || 0),
      mimeType: String(un.json.mimeType || ''),
    };
  } catch (e: any) {
    if (cachedOnly) dropTorrent();
    if (e?.message === 'aborted' || signal?.aborted) {
      return { cached: null, error: 'aborted', httpStatus: 499 };
    }
    return { cached: null, error: String(e?.message || 'rd network error'), httpStatus: 502 };
  }
}

/** Verifies a Real-Debrid API key directly via https://api.real-debrid.com/rest/1.0/user. */
export async function fetchRdUser(token: string, transport: RdTransport): Promise<RdUserInfo | null> {
  const cleanToken = (token || '').trim();
  if (!cleanToken) return null;
  const url = assertRdUrl('/user');
  const r = await transport(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${cleanToken}` },
    timeoutMs: 12000,
  });
  if (!r.ok || !r.json?.username) return null;
  return {
    username: String(r.json.username),
    type: String(r.json.type || 'free'),
    premium: Number(r.json.premium) || 0,
    expiration: r.json.expiration ? String(r.json.expiration) : null,
  };
}

interface PersistedEntry { c: 0 | 1; at: number }

export interface RdCache {
  getStatus(hash: string, now?: number): boolean | null;
  setStatus(hash: string, cached: boolean, now?: number): void;
  getLink(key: string, now?: number): RdResolvedLink | null;
  setLink(key: string, link: RdResolvedLink, now?: number): void;
  clearLinks(): void;
}

/**
 * Per-infoHash 'cached on RD' cache (persisted for 24h in storage; uncached cached for 15m)
 * plus a 1-hour in-memory cache for resolved unrestricted download links.
 * Never persists tokens or direct download URLs to storage.
 */
export function createRdCache(storage?: StorageLike | null, storageKey = RD_CACHE_KEY): RdCache {
  const statusMap = new Map<string, PersistedEntry>();
  const linkMap = new Map<string, { expires: number; link: RdResolvedLink }>();
  let loaded = false;

  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    if (!storage) return;
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      const now = Date.now();
      for (const [h, v] of Object.entries<any>(parsed)) {
        if (!HASH_RE.test(h) || !v || (v.c !== 0 && v.c !== 1) || !Number.isFinite(v.at)) continue;
        const ttl = v.c === 1 ? RD_CACHE_TTL_MS : RD_UNCACHED_TTL_MS;
        if (now - v.at <= ttl && v.at <= now + 60_000) statusMap.set(h.toLowerCase(), { c: v.c, at: v.at });
      }
    } catch { /* ignore corrupt cache */ }
  };

  const persist = () => {
    if (!storage) return;
    try {
      if (statusMap.size > 1000) {
        const sorted = [...statusMap.entries()].sort((a, b) => a[1].at - b[1].at);
        for (const [k] of sorted.slice(0, statusMap.size - 1000)) statusMap.delete(k);
      }
      const obj: Record<string, PersistedEntry> = {};
      statusMap.forEach((v, k) => { obj[k] = v; });
      storage.setItem(storageKey, JSON.stringify(obj));
    } catch { /* storage full/unavailable */ }
  };

  return {
    getStatus(hash: string, now = Date.now()): boolean | null {
      ensureLoaded();
      const h = (hash || '').trim().toLowerCase();
      if (!HASH_RE.test(h)) return null;
      const hit = statusMap.get(h);
      if (!hit) return null;
      const ttl = hit.c === 1 ? RD_CACHE_TTL_MS : RD_UNCACHED_TTL_MS;
      if (now - hit.at > ttl || hit.at > now + 60_000) {
        statusMap.delete(h);
        return null;
      }
      return hit.c === 1;
    },
    setStatus(hash: string, cached: boolean, now = Date.now()): void {
      ensureLoaded();
      const h = (hash || '').trim().toLowerCase();
      if (!HASH_RE.test(h)) return;
      statusMap.set(h, { c: cached ? 1 : 0, at: now });
      persist();
    },
    getLink(key: string, now = Date.now()): RdResolvedLink | null {
      const hit = linkMap.get(key);
      if (!hit) return null;
      if (hit.expires <= now) {
        linkMap.delete(key);
        return null;
      }
      return hit.link;
    },
    setLink(key: string, link: RdResolvedLink, now = Date.now()): void {
      if (linkMap.size >= 300) {
        const first = linkMap.keys().next().value;
        if (first) linkMap.delete(first);
      }
      linkMap.set(key, { expires: now + RD_LINK_TTL_MS, link });
    },
    clearLinks(): void {
      linkMap.clear();
    },
  };
}
