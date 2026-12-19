// TheIntroDB v4 client: intro, recap, and credits timestamps for live-action series and movies.
// Defensive against malformed responses, rate limits (429), and copy-length mismatches.
import type { SkipTimes } from '../lib/skipTimes.ts';

export const INTRODB_API_BASE = 'https://api.theintrodb.org/v4/media';
export const INTRODB_HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INTRODB_NONE_TTL_MS = 24 * 60 * 60 * 1000;

const MIN_RATE_COOLDOWN_MS = 30 * 1000;
const DEFAULT_RATE_COOLDOWN_MS = 60 * 1000;
const MAX_RATE_COOLDOWN_MS = 15 * 60 * 1000;

export interface IntroDbSegment {
  start_ms: number | null;
  end_ms: number | null;
}

export interface IntroDbResponse {
  intro?: IntroDbSegment[];
  recap?: IntroDbSegment[];
  credits?: IntroDbSegment[];
}

export interface IntroDbQuery {
  type?: 'movie' | 'series';
  imdbId?: string;
  tmdbId?: number;
  season?: number;
  episode?: number;
  /** Playing copy duration in seconds; required to validate segments fit inside the copy. */
  duration?: number;
}

export interface IntroDbOptions {
  fetch?: typeof globalThis.fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
  timeoutMs?: number;
}

interface CacheEntry {
  at: number;
  data: IntroDbResponse | null;
}

const inflight = new Map<string, Promise<IntroDbResponse | null>>();
let rateLimitedUntil = 0;

/** Clears module-level in-flight deduplication and 429 cooldown (for tests). */
export function resetIntroDbState(): void {
  inflight.clear();
  rateLimitedUntil = 0;
}

function normalizeQuery(q: IntroDbQuery): {
  imdbId?: string;
  tmdbId?: number;
  isSeries: boolean;
  season?: number;
  episode?: number;
} | null {
  const rawImdb = typeof q.imdbId === 'string' ? q.imdbId.trim() : '';
  const imdbId = /^tt\d+$/.test(rawImdb) ? rawImdb : undefined;
  const tmdbId = typeof q.tmdbId === 'number' && Number.isInteger(q.tmdbId) && q.tmdbId > 0 ? q.tmdbId : undefined;
  if (!imdbId && !tmdbId) return null;

  const isSeries = q.type === 'series' || (q.type === undefined && (q.season !== undefined || q.episode !== undefined));
  if (isSeries) {
    const season = q.season;
    const episode = q.episode;
    if (
      typeof season !== 'number' || !Number.isInteger(season) || season < 0
      || typeof episode !== 'number' || !Number.isInteger(episode) || episode <= 0
    ) {
      return null;
    }
    return { imdbId, tmdbId, isSeries: true, season, episode };
  }
  return { imdbId, tmdbId, isSeries: false };
}

/** Per-episode (or per-movie) localStorage cache key. */
export function introDbCacheKey(q: IntroDbQuery): string | null {
  const n = normalizeQuery(q);
  if (!n) return null;
  const idPart = n.imdbId ? `imdb-${n.imdbId}` : `tmdb-${n.tmdbId}`;
  return n.isSeries ? `ac-introdb-${idPart}-s${n.season}e${n.episode}` : `ac-introdb-${idPart}`;
}

/** Builds a valid TheIntroDB v4 request URL, including duration_ms when available. */
export function buildIntroDbUrl(q: IntroDbQuery): string | null {
  const n = normalizeQuery(q);
  if (!n) return null;
  const u = new URL(INTRODB_API_BASE);
  if (n.imdbId) u.searchParams.set('imdb_id', n.imdbId);
  else u.searchParams.set('tmdb_id', String(n.tmdbId));
  if (n.isSeries) {
    u.searchParams.set('season', String(n.season));
    u.searchParams.set('episode', String(n.episode));
  }
  if (typeof q.duration === 'number' && Number.isFinite(q.duration) && q.duration > 0) {
    u.searchParams.set('duration_ms', String(Math.round(q.duration * 1000)));
  }
  return u.toString();
}

function sanitizeSegments(raw: unknown): IntroDbSegment[] {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : []);
  const out: IntroDbSegment[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawStart = rec.start_ms;
    const rawEnd = rec.end_ms;
    const startMs = rawStart === null ? null
      : (typeof rawStart === 'number' && Number.isFinite(rawStart) && rawStart >= 0 ? rawStart : undefined);
    const endMs = rawEnd === null || rawEnd === undefined ? null
      : (typeof rawEnd === 'number' && Number.isFinite(rawEnd) && rawEnd >= 0 ? rawEnd : undefined);
    if (startMs === undefined || endMs === undefined) continue;
    if (startMs === null && endMs === null) continue;
    if (startMs !== null && endMs !== null && endMs <= startMs) continue;
    out.push({ start_ms: startMs, end_ms: endMs });
  }
  return out;
}

/** Defensively parses a raw TheIntroDB JSON body; returns null when empty or malformed. */
export function parseIntroDbPayload(raw: unknown): IntroDbResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const intro = sanitizeSegments(rec.intro);
  const recap = sanitizeSegments(rec.recap);
  const credits = sanitizeSegments(rec.credits);
  if (!intro.length && !recap.length && !credits.length) return null;
  const out: IntroDbResponse = {};
  if (intro.length) out.intro = intro;
  if (recap.length) out.recap = recap;
  if (credits.length) out.credits = credits;
  return out;
}

/**
 * Converts a TheIntroDB response into SkipTimes (seconds), validating every segment against
 * the playing copy's duration and ignoring any segment that does not fit inside it.
 */
export function introDbToSkips(raw: unknown, duration: number): SkipTimes {
  const out: SkipTimes = {};
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return out;
  const data = parseIntroDbPayload(raw);
  if (!data) return out;

  const pickRange = (segs: IntroDbSegment[] | undefined, maxLenSec: number): { start: number; end: number } | undefined => {
    if (!segs?.length) return undefined;
    for (const seg of segs) {
      if (seg.end_ms === null) continue;
      const start = (seg.start_ms ?? 0) / 1000;
      const end = seg.end_ms / 1000;
      const len = end - start;
      if (start < 0 || end <= start || end > duration) continue;
      if (len < 5 || len > maxLenSec || len >= duration * 0.5 || start >= duration * 0.5) continue;
      return { start, end };
    }
    return undefined;
  };

  const intro = pickRange(data.intro, 300);
  if (intro) out.intro = intro;

  const recap = pickRange(data.recap, 360);
  if (recap) out.recap = recap;

  if (data.credits?.length) {
    for (const seg of data.credits) {
      if (seg.start_ms === null) continue;
      const start = seg.start_ms / 1000;
      if (start <= duration * 0.6 || start >= duration) continue;
      if (seg.end_ms !== null) {
        const end = seg.end_ms / 1000;
        if (end <= start || end > duration) continue;
        out.credits = start;
        out.creditsEnd = end;
      } else {
        out.credits = start;
      }
      break;
    }
  }

  if (out.intro || out.recap || out.credits !== undefined) out.source = 'introdb';
  return out;
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function' && typeof localStorage.setItem === 'function') {
      return localStorage;
    }
  } catch { /* unavailable */ }
  return null;
}

function readCache(storage: Pick<Storage, 'getItem' | 'setItem'> | null, key: string, nowMs: number): { hit: boolean; data: IntroDbResponse | null } {
  if (!storage) return { hit: false, data: null };
  try {
    const raw = storage.getItem(key);
    if (!raw) return { hit: false, data: null };
    const parsed = JSON.parse(raw) as Partial<CacheEntry>;
    if (!parsed || typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return { hit: false, data: null };
    const age = nowMs - parsed.at;
    if (age < 0) return { hit: false, data: null };
    if (parsed.data === null) {
      return age < INTRODB_NONE_TTL_MS ? { hit: true, data: null } : { hit: false, data: null };
    }
    if (parsed.data && typeof parsed.data === 'object') {
      return age < INTRODB_HIT_TTL_MS ? { hit: true, data: parseIntroDbPayload(parsed.data) } : { hit: false, data: null };
    }
  } catch { /* corrupted or unavailable storage */ }
  return { hit: false, data: null };
}

function writeCache(storage: Pick<Storage, 'getItem' | 'setItem'> | null, key: string, data: IntroDbResponse | null, nowMs: number): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ at: nowMs, data } satisfies CacheEntry));
  } catch { /* storage full or blocked */ }
}

function rateLimitCooldownMs(headers: Headers | undefined, nowMs: number): number {
  const retryAfter = headers?.get?.('retry-after');
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(MAX_RATE_COOLDOWN_MS, Math.max(MIN_RATE_COOLDOWN_MS, Math.round(sec * 1000)));
    }
  }
  const reset = headers?.get?.('x-ratelimit-reset');
  if (reset) {
    const n = Number(reset);
    if (Number.isFinite(n) && n > 0) {
      const ms = n > 1e9 ? n * 1000 - nowMs : n * 1000;
      if (ms > 0) return Math.min(MAX_RATE_COOLDOWN_MS, Math.max(MIN_RATE_COOLDOWN_MS, Math.round(ms)));
    }
  }
  return DEFAULT_RATE_COOLDOWN_MS;
}

/**
 * Fetches skip times from TheIntroDB with localStorage caching (including 1-day negative caching
 * for 204/404/empty), single-flight deduplication, and 429 cooldown without retry loops.
 */
export async function fetchIntroDb(q: IntroDbQuery, opts: IntroDbOptions = {}): Promise<SkipTimes> {
  const duration = q.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return {};
  const key = introDbCacheKey(q);
  const url = buildIntroDbUrl(q);
  if (!key || !url) return {};

  const now = opts.now ?? Date.now;
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage();

  const cached = readCache(storage, key, now());
  if (cached.hit) return cached.data ? introDbToSkips(cached.data, duration) : {};

  if (now() < rateLimitedUntil) return {};

  const existing = inflight.get(key);
  if (existing) {
    const res = await existing;
    return res ? introDbToSkips(res, duration) : {};
  }

  const fetchFn = opts.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return {};

  const timeoutMs = opts.timeoutMs ?? 8000;
  const req = (async (): Promise<IntroDbResponse | null> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetchFn(url, { signal: ctrl.signal });
      const ts = now();
      if (r.status === 204 || r.status === 404) {
        writeCache(storage, key, null, ts);
        return null;
      }
      if (r.status === 429) {
        rateLimitedUntil = Math.max(rateLimitedUntil, ts + rateLimitCooldownMs(r.headers, ts));
        return null;
      }
      if (!r.ok) return null;
      let body: unknown;
      try {
        body = await r.json();
      } catch {
        return null;
      }
      const parsed = parseIntroDbPayload(body);
      writeCache(storage, key, parsed, ts);
      return parsed;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, req);
  const result = await req;
  return result ? introDbToSkips(result, duration) : {};
}
