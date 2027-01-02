// Own source search via public Torrentio (no RD key ever sent) + device-local Real-Debrid resolution
// on both PC (/api/rd/resolve via server/realdebrid.mjs) and Android phone/TV (CapacitorHttp -> api.real-debrid.com).
import { CapacitorHttp } from '@capacitor/core';
import { getJson, withTimeout } from './http';
import { runMode } from './backendClient';
import { isTizenApp } from '../lib/tizen.ts';
import type { Kind, StreamInfo } from '../types';
import {
  createRdCache,
  fetchRdUser,
  isLazyRdUrl,
  parseLazyRdUrl,
  RD_ORIGIN,
  rdLinkCacheKey,
  resolveRdHash,
  type RdResolveParams,
  type RdResolveResult,
  type RdTransport,
  type RdUserInfo,
} from '../core/rdResolve';
import {
  addRdBadge,
  applyResolvedRdToStream,
  decorateLazyRdStream,
  isExtraSourcesEnabled,
  mergeStreams,
  parseTorrentioStreams,
  resolveTopRdCandidates,
  torrentioStreamUrl,
  type ExtraSourcesSettings,
  type LazyResolveBatchResult,
} from './sourcesCore';

export {
  addRdBadge,
  applyResolvedRdToStream,
  decorateLazyRdStream,
  isExtraSourcesEnabled,
  isLazyRdUrl,
  mergeStreams,
  parseLazyRdUrl,
  parseTorrentioStreams,
  resolveTopRdCandidates,
  torrentioStreamUrl,
  type ExtraSourcesSettings,
};

const storage = typeof localStorage !== 'undefined' ? localStorage : null;
export const rdCache = createRdCache(storage);

let lastTokenTag = '';
function syncTokenCache(token: string) {
  // Keep only a non-reversible length+edge tag in memory to drop 1-hour direct links if the user swaps RD keys.
  const tag = token ? `${token.length}:${token.charCodeAt(0)}:${token.charCodeAt(token.length - 1)}` : '';
  if (tag !== lastTokenTag) {
    lastTokenTag = tag;
    rdCache.clearLinks();
  }
}

/** Fetches the public Torrentio torrent list WITHOUT any Real-Debrid key or user token. */
export async function fetchTorrentioStreams(
  type: Kind,
  videoId: string,
  ctx: { originalLang?: string; anime?: boolean; imdbId?: string } = {},
): Promise<StreamInfo[]> {
  const url = torrentioStreamUrl(type, videoId, ctx.imdbId);
  if (!url) return [];
  // Never pass auth headers or any RD token to Torrentio.
  const ask = (ms: number) => withTimeout(getJson<{ streams?: any[] }>(url, { ttl: 1800 }), ms);
  // It refuses now and then under load. A new user has no other source, so a refusal is asked once more, and then
  // told as a failure: an empty list read as "no add-on installed" and, for a new film, as "only in cinemas".
  const j = await ask(8000).catch(async () => {
    await new Promise((r) => setTimeout(r, 1200));
    return ask(6000);
  });
  return parseTorrentioStreams(j?.streams || [], ctx);
}

/** Samsung TV app: plain fetch. Redirects are refused, so the key never follows one to another site. */
const tizenRdTransport: RdTransport = async (url, opts) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  const onAbort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await fetch(url, { method: opts.method, headers: opts.headers, body: opts.body, credentials: 'omit', redirect: 'error', signal: ctrl.signal });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
};

/** Direct native HTTP transport for Android phone/TV: sends the RD key ONLY to https://api.real-debrid.com. */
const nativeRdTransport: RdTransport = async (url, opts) => {
  if (new URL(url).origin !== RD_ORIGIN) throw new Error('invalid rd target');
  if (opts.signal?.aborted) throw new Error('aborted');
  if (isTizenApp()) return tizenRdTransport(url, opts);
  const r = await CapacitorHttp.request({
    url,
    method: opts.method,
    headers: { 'User-Agent': 'AbsoluteCinema/1.0', ...opts.headers },
    data: opts.body,
    responseType: 'text',
    disableRedirects: true,
    connectTimeout: opts.timeoutMs,
    readTimeout: opts.timeoutMs,
  });
  let json: any = null;
  if (r.status !== 204 && r.data !== undefined && r.data !== null) {
    if (typeof r.data === 'object') json = r.data;
    else if (typeof r.data === 'string' && r.data.trim()) {
      try { json = JSON.parse(r.data); } catch { /* non-JSON body */ }
    }
  }
  return { ok: r.status >= 200 && r.status < 300, status: r.status, json };
};

/** Resolves a single hash on PC via /api/rd/resolve (server/realdebrid.mjs) with cachedOnly=1. */
async function resolveViaLocalServer(
  rdKey: string,
  params: RdResolveParams,
  signal?: AbortSignal,
): Promise<RdResolveResult> {
  const q = new URLSearchParams({ hash: params.hash.toLowerCase(), cachedOnly: '1' });
  if (params.fileIdx !== undefined) q.set('file', String(params.fileIdx));
  if (params.filename) q.set('filename', params.filename.slice(0, 300));
  if (params.season !== undefined) q.set('season', String(params.season));
  if (params.episode !== undefined) q.set('episode', String(params.episode));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await fetch(`./api/rd/resolve?${q.toString()}`, {
      headers: { 'x-rd': rdKey },
      signal: ctrl.signal,
    });
    const j = await r.json().catch(() => null);
    if (r.ok && j) {
      if (j.cached === false) {
        return { cached: false, reason: 'not_cached', status: String(j.status || 'not_cached') };
      }
      if (typeof j.url === 'string' && /^https?:\/\//i.test(j.url)) {
        return {
          cached: true,
          url: j.url,
          filename: String(j.filename || ''),
          filesize: Number(j.filesize) || 0,
          mimeType: String(j.mimeType || ''),
        };
      }
    }
    if (r.status === 404) {
      return { cached: false, reason: 'no_file', status: String(j?.error || '404') };
    }
    return {
      cached: null,
      error: String(j?.error || `rd ${r.status}`),
      httpStatus: r.status || 502,
    };
  } catch (e: any) {
    if (signal?.aborted) return { cached: null, error: 'aborted', httpStatus: 499 };
    return { cached: null, error: String(e?.message || 'rd error'), httpStatus: 502 };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// Real-Debrid answers 451 "infringing_file" (error 35) to every torrent when it refuses this account or
// network (seen 2026-12-05 even for Big Buck Bunny). After torrents of two different titles get that answer, stop
// asking for 30 minutes: the app's own engine plays at once instead of waiting on Real-Debrid each time.
// One title refused says nothing about the account, and a phone or TV has no engine to play with instead.
const RD_BLOCK_KEY = 'ac-rd-blocked-until';
const refusedTitles = new Set<string>();
const titleOfHash = new Map<string, string>();
/** Which title each torrent belongs to, so refusals can be told apart by title. */
export function noteTitleHashes(videoId: string, streams: { infoHash?: string }[]) {
  if (titleOfHash.size > 5000) titleOfHash.clear();
  const title = /^(?:tt\d+|[a-z]+:[^:]+)/.exec(videoId)?.[0] || videoId;
  for (const s of streams) if (s.infoHash) titleOfHash.set(s.infoHash.toLowerCase(), title);
}
export function rdBlocked(): boolean {
  if (runMode !== 'server') return false;
  try { return Number(localStorage.getItem(RD_BLOCK_KEY) || 0) > Date.now(); } catch { return false; }
}
function noteRdResult(hash: string, res: RdResolveResult) {
  const r = res as { error?: string; httpStatus?: number };
  if (res.cached !== null) { refusedTitles.clear(); return; } // it does serve this account
  if (!/infringing/i.test(r.error || '') && r.httpStatus !== 451) return;
  const title = titleOfHash.get(hash.toLowerCase());
  if (title) refusedTitles.add(title);
  if (runMode === 'server' && refusedTitles.size >= 2) {
    try { localStorage.setItem(RD_BLOCK_KEY, String(Date.now() + 30 * 60 * 1000)); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('rd-blocked'));
  }
}

/** Resolves one torrent candidate using device-local Real-Debrid (server on PC, CapacitorHttp on Android). */
export async function resolveRdCandidate(
  params: RdResolveParams,
  rdKey: string,
  signal?: AbortSignal,
): Promise<RdResolveResult> {
  const res = await resolveRdCandidateOnce(params, rdKey, signal);
  noteRdResult(params.hash, res);
  return res;
}

async function resolveRdCandidateOnce(
  params: RdResolveParams,
  rdKey: string,
  signal?: AbortSignal,
): Promise<RdResolveResult> {
  const key = (rdKey || '').trim();
  if (!key) return { cached: null, error: 'missing token', httpStatus: 401 };
  syncTokenCache(key);

  const linkKey = rdLinkCacheKey(params);
  const warm = rdCache.getLink(linkKey);
  if (warm) return { cached: true, ...warm };

  if (runMode === 'server') return resolveViaLocalServer(key, params, signal);
  if (runMode === 'native') return resolveRdHash(key, params, nativeRdTransport, { cachedOnly: true, signal });
  return { cached: null, error: 'device-only', httpStatus: 501 };
}

/** Lazily resolves only the top ranked candidates (in parallel, max 3) and updates the 24h RD cache. */
export function resolveTopCandidates(
  ranked: StreamInfo[],
  opts: {
    rdKey: string;
    maxParallel?: number;
    maxBatches?: number;
    needSmoothCheck?: boolean;
    skipUrls?: string[];
    signal?: AbortSignal;
  },
): Promise<LazyResolveBatchResult> {
  syncTokenCache(opts.rdKey);
  return resolveTopRdCandidates(ranked, {
    maxParallel: opts.maxParallel ?? 3,
    maxBatches: opts.maxBatches ?? 2,
    needSmoothCheck: opts.needSmoothCheck,
    skipUrls: opts.skipUrls,
    signal: opts.signal,
    cache: rdCache,
    resolve: (params, sig) => resolveRdCandidate(params, opts.rdKey, sig),
  });
}

/** Resolves a single lazy RD stream on demand (e.g. manual pick, failover, or Quality Gate override). */
export async function resolveSingleLazyStream(
  stream: StreamInfo,
  rdKey: string,
  signal?: AbortSignal,
): Promise<{ cached: boolean | null; stream: StreamInfo }> {
  const parsed = parseLazyRdUrl(stream.url);
  if (!parsed) return { cached: true, stream };
  const res = await resolveRdCandidate(parsed, rdKey, signal);
  if (res.cached === true) {
    rdCache.setStatus(parsed.hash, true);
    rdCache.setLink(rdLinkCacheKey(parsed), res);
  } else if (res.cached === false) {
    rdCache.setStatus(parsed.hash, false);
  }
  return { cached: res.cached, stream: applyResolvedRdToStream(stream, res) };
}

/** Device-local Real-Debrid token verification usable on both PC (server) and phone/TV (native). */
export async function checkRdUserDevice(rdKey: string): Promise<RdUserInfo | null> {
  const key = (rdKey || '').trim();
  if (!key) return null;
  if (runMode === 'native') return fetchRdUser(key, nativeRdTransport);
  if (runMode === 'server') {
    try {
      const r = await fetch('./api/rd/user', { headers: { 'x-rd': key } });
      if (!r.ok) return null;
      const j = await r.json();
      return j?.username ? (j as RdUserInfo) : null;
    } catch {
      return null;
    }
  }
  return null;
}
