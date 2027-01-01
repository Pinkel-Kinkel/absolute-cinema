// Pure source-search logic: public Torrentio URL/parsing, addon+Torrentio merge/dedupe,
// lazy Real-Debrid badge decoration, and parallel (max 3) top-candidate RD resolution.
// Zero DOM / Vite / Capacitor imports so Node unit tests run directly.
import type { Kind, StreamInfo } from '../types.ts';
import {
  hasProperSource,
  isCamRip,
  isExtra,
  isForeignHardSub,
  isKnownNotCachedRd,
  isLikelyHardVideo,
  isRdCached,
  parseStream,
} from '../lib/streams.ts';
import {
  isLazyRdUrl,
  isValidInfoHash,
  makeLazyRdUrl,
  parseLazyRdUrl,
  rdLinkCacheKey,
  type RdCache,
  type RdResolveParams,
  type RdResolveResult,
} from '../core/rdResolve.ts';

export const TORRENTIO_BASE = 'https://torrentio.strem.fun';
const IMDB_VIDEO_RE = /^tt\d+(?::\d+:\d+)?$/;
const VIDEO_EXT_RE = /\.(?:mkv|mp4|avi|mov|webm|m4v|ts|m2ts|wmv|flv|mpg|mpeg)$/i;
const EXTRA_PATH_RE = /(?:^|[\\/\r\n])extras?[\\/]/i;

export interface ExtraSourcesSettings {
  rdKey?: string;
  rdEnabled?: boolean;
  extraSources?: boolean;
}

/**
 * Settings toggle 'חיפוש מקורות נוסף' (the app's own public source search, no keys): ON by default for
 * everyone, so a brand-new account has sources without installing anything.
 */
export function isExtraSourcesEnabled(settings?: ExtraSourcesSettings | null): boolean {
  if (!settings) return true;
  if (typeof settings.extraSources === 'boolean') return settings.extraSources;
  return true;
}

/**
 * Builds the public Torrentio stream URL WITHOUT any Real-Debrid key or user config.
 * Supports IMDb ids ('tt38121182', 'tt0944947:1:2') and TMDB videoIds when imdbId is known.
 */
export function torrentioStreamUrl(type: Kind, videoId: string, imdbId?: string): string | null {
  let target = (videoId || '').trim();
  if (!IMDB_VIDEO_RE.test(target)) {
    const cleanImdb = (imdbId || '').trim();
    if (!/^tt\d+$/.test(cleanImdb)) return null;
    if (type === 'movie') {
      target = cleanImdb;
    } else {
      const m = /:(\d+):(\d+)$/.exec(target);
      if (!m) return null;
      target = `${cleanImdb}:${m[1]}:${m[2]}`;
    }
  }
  if (type === 'series' && !target.includes(':')) return null;
  return `${TORRENTIO_BASE}/stream/${type}/${target}.json`;
}

/** Parses public Torrentio stream entries using the app's existing parseStream rules. */
export function parseTorrentioStreams(
  rawStreams: any[],
  ctx: { originalLang?: string; anime?: boolean } = {},
): StreamInfo[] {
  if (!Array.isArray(rawStreams)) return [];
  const out: StreamInfo[] = [];
  for (const raw of rawStreams) {
    if (!raw || typeof raw !== 'object') continue;
    const hasHash = isValidInfoHash(raw.infoHash);
    const hasUrl = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url);
    if (!hasHash && !hasUrl) continue;
    const parsed = parseStream(raw, 'Torrentio', ctx.originalLang, !!ctx.anime);
    if (hasHash) parsed.infoHash = String(raw.infoHash).trim().toLowerCase();
    out.push(parsed);
  }
  return out;
}

export function addRdBadge(text: string, badge: string): string {
  if (!text) return badge;
  if (/^\[RD[^\]]*\]/.test(text)) return text.replace(/^\[RD[^\]]*\]/, badge);
  return `${badge} ${text}`;
}

export function decorateLazyRdStream(
  s: StreamInfo,
  ep: { season?: number; episode?: number },
  cache: RdCache,
): StreamInfo {
  if (s.url || !isValidInfoHash(s.infoHash)) return s;
  const hash = s.infoHash.trim().toLowerCase();
  const params: RdResolveParams = {
    hash,
    fileIdx: s.fileIdx,
    filename: s.filename,
    season: ep.season,
    episode: ep.episode,
  };
  const cachedLink = cache.getLink(rdLinkCacheKey(params));
  if (cachedLink) {
    return {
      ...s,
      url: cachedLink.url,
      infoHash: hash,
      filename: s.filename || cachedLink.filename || undefined,
      sizeBytes: s.sizeBytes || (cachedLink.filesize > 0 ? cachedLink.filesize : undefined),
      name: addRdBadge(s.name, '[RD⚡]'),
      title: addRdBadge(s.title, '[RD⚡]'),
    };
  }
  const status = cache.getStatus(hash);
  const badge = status === true ? '[RD⚡]' : status === false ? '[RD ✗]' : '[RD]';
  const url = makeLazyRdUrl({ ...params, uncached: status === false });
  return {
    ...s,
    url,
    infoHash: hash,
    name: addRdBadge(s.name, badge),
    title: addRdBadge(s.title, badge),
  };
}

export function applyResolvedRdToStream(s: StreamInfo, res: RdResolveResult): StreamInfo {
  if (res.cached === true) {
    return {
      ...s,
      url: res.url,
      filename: s.filename || res.filename || undefined,
      sizeBytes: s.sizeBytes || (res.filesize > 0 ? res.filesize : undefined),
      name: addRdBadge(s.name, '[RD⚡]'),
      title: addRdBadge(s.title, '[RD⚡]'),
    };
  }
  if (res.cached === false) {
    const parsed = parseLazyRdUrl(s.url);
    const nextUrl = parsed ? makeLazyRdUrl({ ...parsed, uncached: true }) : s.url;
    return {
      ...s,
      url: nextUrl,
      name: addRdBadge(s.name, '[RD ✗]'),
      title: addRdBadge(s.title, '[RD ✗]'),
    };
  }
  return s;
}

// ---------- merge & dedupe ----------

function extractNormalizedFilename(s: Pick<StreamInfo, 'filename' | 'title'>): { norm: string; explicit: boolean } {
  let raw = (s.filename || '').trim();
  let explicit = Boolean(raw);
  if (!raw) {
    const first = (s.title || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^\[RD[^\]]*\]\s*/i, '').replace(/^\s*⚡\s*/, '').trim())
      .find((l) => l && !/^[👤👥💾⚙️🌐🔊🎬]/.test(l));
    if (first) {
      raw = first;
      explicit = VIDEO_EXT_RE.test(first);
    }
  }
  if (!raw) return { norm: '', explicit: false };
  const base = raw.replace(/\\/g, '/').split('/').pop() || raw;
  const norm = base
    .toLowerCase()
    .replace(VIDEO_EXT_RE, '')
    .replace(/[._\s-]+/g, ' ')
    .trim();
  return { norm, explicit };
}

function sizesClose(a?: number, b?: number): boolean {
  if (!a || !b || a <= 0 || b <= 0) return false;
  return Math.abs(a - b) <= Math.max(a, b) * 0.01;
}

function isSameCopy(a: StreamInfo, b: StreamInfo): boolean {
  const ha = isValidInfoHash(a.infoHash) ? a.infoHash.toLowerCase() : '';
  const hb = isValidInfoHash(b.infoHash) ? b.infoHash.toLowerCase() : '';
  const fa = extractNormalizedFilename(a);
  const fb = extractNormalizedFilename(b);

  // Rule 1: infoHash + fileIdx
  if (ha && hb && ha === hb) {
    if (a.fileIdx !== undefined && b.fileIdx !== undefined) return a.fileIdx === b.fileIdx;
    // One omitted fileIdx: treat as same copy unless they clearly point to two different files in a pack
    if (fa.norm && fb.norm && fa.norm !== fb.norm) return false;
    return true;
  }

  // Rule 2: filename + size
  if (!fa.norm || !fb.norm || fa.norm !== fb.norm) return false;
  if (a.sizeBytes && b.sizeBytes) return sizesClose(a.sizeBytes, b.sizeBytes);
  // One copy lacks size metadata: dedupe only when both carry an explicit filename and don't have conflicting hashes
  if (fa.explicit && fb.explicit && (!ha || !hb || ha === hb)) return true;
  return false;
}

function readinessRank(s: StreamInfo): number {
  if (!s.url) return 0;
  if (isLazyRdUrl(s.url)) {
    if (isKnownNotCachedRd(s)) return 1;
    return isRdCached(s) ? 3 : 2;
  }
  return isRdCached(s) ? 5 : 4;
}

function combineDuplicates(a: StreamInfo, b: StreamInfo): StreamInfo {
  const ra = readinessRank(a);
  const rb = readinessRank(b);
  const preferB = rb > ra || (rb === ra && (b.seeders || 0) > (a.seeders || 0) && a.addon === b.addon);
  const primary = preferB ? b : a;
  const secondary = preferB ? a : b;

  const priText = `${primary.name}\n${primary.title}\n${primary.filename || ''}`;
  const secText = `${secondary.name}\n${secondary.title}\n${secondary.filename || ''}`;

  let filename = primary.filename || secondary.filename;
  // Preserve Extras/ folder segment if secondary had it so qualityGate/isExtra catches bonus clips
  if (secondary.filename && EXTRA_PATH_RE.test(secondary.filename) && (!filename || !EXTRA_PATH_RE.test(filename))) {
    filename = secondary.filename;
  }

  let qualityLabel = primary.qualityLabel;
  let quality = primary.quality;
  if (!quality && secondary.quality) {
    quality = secondary.quality;
    qualityLabel = secondary.qualityLabel;
  }

  let title = primary.title;
  const secLines = [
    ...secondary.title.split(/\r?\n/),
    ...secondary.name.split(/\r?\n/),
    secondary.filename || '',
  ]
    .map((l) => l.replace(/^\[RD[^\]]*\]\s*/i, '').trim())
    .filter(Boolean);
  const secFirstLine = secLines[0];
  const pickLine = (pred: (s: string) => boolean, fallback?: string) => secLines.find(pred) || fallback;
  const appendLine = (line?: string) => {
    if (!line || title.includes(line)) return;
    title = title ? `${title}\n${line}` : line;
  };

  // Never lose CAM, extra, foreign-hardsub, or proper-source/release tags when deduping an addon stream with Torrentio
  const secCam = secondary.qualityLabel === 'CAM' || isCamRip(secText);
  if (secCam) {
    qualityLabel = 'CAM';
    if (!isCamRip(priText)) appendLine(pickLine((l) => isCamRip(l), 'CAM'));
  } else if (hasProperSource(secText) && !hasProperSource(priText)) {
    appendLine(pickLine((l) => hasProperSource(l), secFirstLine));
  }
  if (isExtra(secText) && !isExtra(priText) && !EXTRA_PATH_RE.test(filename || '')) {
    appendLine(pickLine((l) => isExtra(l), secFirstLine));
  }
  if (isForeignHardSub(secText) && !isForeignHardSub(priText)) {
    appendLine(pickLine((l) => isForeignHardSub(l), secFirstLine));
  }

  const seeders = primary.seeders !== undefined && secondary.seeders !== undefined
    ? Math.max(primary.seeders, secondary.seeders)
    : (primary.seeders ?? secondary.seeders);

  return {
    ...primary,
    infoHash: primary.infoHash || secondary.infoHash,
    fileIdx: primary.fileIdx ?? secondary.fileIdx,
    filename,
    quality,
    qualityLabel,
    title,
    sizeBytes: primary.sizeBytes || secondary.sizeBytes,
    sizeLabel: primary.sizeLabel || secondary.sizeLabel,
    seeders,
    codec: primary.codec || secondary.codec,
    hdr: primary.hdr || secondary.hdr,
  };
}

/**
 * Merges installed addon streams with public Torrentio streams, deduplicating by
 * infoHash+fileIdx or filename+size while preserving readiness and CAM/extra/hardsub tags.
 */
export function mergeStreams(addonStreams: StreamInfo[], extraStreams: StreamInfo[]): StreamInfo[] {
  const out: StreamInfo[] = [];
  for (const s of [...addonStreams, ...extraStreams]) {
    const idx = out.findIndex((existing) => isSameCopy(existing, s));
    if (idx >= 0) out[idx] = combineDuplicates(out[idx], s);
    else out.push(s);
  }
  return out;
}

// ---------- lazy top-candidate Real-Debrid resolution (parallel, max 3) ----------

export interface LazyResolveBatchOpts {
  maxParallel?: number;
  maxBatches?: number;
  needSmoothCheck?: boolean;
  /** Cap wait (ms) once a lower-ranked copy is cached while a higher one is pending (default 2000). */
  earlyWinWaitMs?: number;
  skipUrls?: string[];
  signal?: AbortSignal;
  cache: RdCache;
  resolve: (params: RdResolveParams, signal?: AbortSignal) => Promise<RdResolveResult>;
}

export interface LazyResolveBatchResult {
  streams: StreamInfo[];
  uncachedUrls: string[];
  resolvedByOrigUrl: Map<string, StreamInfo>;
  attempted: number;
  rdError: boolean;
  /** the answer behind rdError: 401 / 403 / 451 the account is refused, 429 too many requests */
  rdStatus?: number;
}

// extra wait for a smooth H.264 alternative when the top copy is already ready
const SMOOTH_CHECK_CAP_MS = 2000;

export async function resolveTopRdCandidates(
  ranked: StreamInfo[],
  opts: LazyResolveBatchOpts,
): Promise<LazyResolveBatchResult> {
  const maxParallel = Math.max(1, Math.min(4, opts.maxParallel ?? 3));
  const maxBatches = Math.max(1, opts.maxBatches ?? 2);
  const skipSet = new Set(opts.skipUrls || []);
  const working = [...ranked];
  const uncachedUrls: string[] = [];
  const resolvedByOrigUrl = new Map<string, StreamInfo>();
  let attempted = 0;
  let rdError = false;
  let rdStatus: number | undefined;

  // Step 1: apply any warm 1-hour direct-link hits and known-uncached 15m markers synchronously
  for (let i = 0; i < working.length; i++) {
    const s = working[i];
    if (!s.url || !isLazyRdUrl(s.url)) continue;
    const parsed = parseLazyRdUrl(s.url);
    if (!parsed) continue;
    const origUrl = s.url;
    const warmLink = opts.cache.getLink(rdLinkCacheKey(parsed));
    if (warmLink) {
      const updated = applyResolvedRdToStream(s, { cached: true, ...warmLink });
      working[i] = updated;
      resolvedByOrigUrl.set(origUrl, updated);
      continue;
    }
    if (opts.cache.getStatus(parsed.hash) === false) {
      const updated = applyResolvedRdToStream(s, { cached: false, reason: 'not_cached' });
      working[i] = updated;
      resolvedByOrigUrl.set(origUrl, updated);
      uncachedUrls.push(origUrl);
      skipSet.add(origUrl);
    }
  }

  const isActive = (s: StreamInfo) => !!s.url && !skipSet.has(s.url) && !isKnownNotCachedRd(s);
  const topActive = working.find(isActive);
  if (!topActive || opts.signal?.aborted) {
    return { streams: working, uncachedUrls, resolvedByOrigUrl, attempted, rdError, rdStatus };
  }

  // Fast path: top candidate is already a direct non-lazy stream
  if (!isLazyRdUrl(topActive.url)) {
    if (!opts.needSmoothCheck) {
      return { streams: working, uncachedUrls, resolvedByOrigUrl, attempted, rdError, rdStatus };
    }
    // PC smooth check: top direct copy is HEVC/10-bit/AV1 — resolve up to 2 smooth H.264 lazy alternatives in parallel
    const smoothTargets: Array<{ idx: number; origUrl: string; params: RdResolveParams }> = [];
    for (let i = 0; i < working.length && smoothTargets.length < Math.min(2, maxParallel); i++) {
      const s = working[i];
      if (!isActive(s) || !isLazyRdUrl(s.url)) continue;
      if (isLikelyHardVideo(s)) continue;
      if (topActive.quality > 0 && s.quality > 0 && s.quality < topActive.quality) continue;
      const parsed = parseLazyRdUrl(s.url);
      if (parsed) smoothTargets.push({ idx: i, origUrl: s.url!, params: parsed });
    }
    if (!smoothTargets.length) {
      return { streams: working, uncachedUrls, resolvedByOrigUrl, attempted, rdError, rdStatus };
    }
    await runParallelBatch(smoothTargets, working, opts, resolvedByOrigUrl, uncachedUrls, skipSet, {
      onAttempt: () => { attempted++; },
      onRdError: (status) => { rdError = true; rdStatus = status; },
      earlyWin: false,
      capFromStart: true,
    });
    return { streams: working, uncachedUrls, resolvedByOrigUrl, attempted, rdError, rdStatus };
  }

  // Lazy path: top candidate is a lazy RD stream — resolve up to 3 top candidates in parallel per batch
  const triedIdx = new Set<number>();
  for (let batch = 0; batch < maxBatches; batch++) {
    if (opts.signal?.aborted || rdError) break;
    const targets: Array<{ idx: number; origUrl: string; params: RdResolveParams }> = [];
    for (let i = 0; i < working.length && targets.length < maxParallel; i++) {
      if (triedIdx.has(i)) continue;
      const s = working[i];
      if (!isActive(s) || !isLazyRdUrl(s.url)) continue;
      const parsed = parseLazyRdUrl(s.url);
      if (!parsed) continue;
      triedIdx.add(i);
      targets.push({ idx: i, origUrl: s.url!, params: parsed });
    }
    if (!targets.length) break;

    const foundCached = await runParallelBatch(targets, working, opts, resolvedByOrigUrl, uncachedUrls, skipSet, {
      onAttempt: () => { attempted++; },
      onRdError: (status) => { rdError = true; rdStatus = status; },
      earlyWin: true,
    });
    if (foundCached || rdError || opts.signal?.aborted) break;
    // If a direct non-lazy fallback already sits ahead of the remaining untested lazy streams, stop resolving
    const nextActive = working.find(isActive);
    if (nextActive && !isLazyRdUrl(nextActive.url)) break;
  }

  return { streams: working, uncachedUrls, resolvedByOrigUrl, attempted, rdError, rdStatus };
}

async function runParallelBatch(
  targets: Array<{ idx: number; origUrl: string; params: RdResolveParams }>,
  working: StreamInfo[],
  opts: LazyResolveBatchOpts,
  resolvedByOrigUrl: Map<string, StreamInfo>,
  uncachedUrls: string[],
  skipSet: Set<string>,
  hooks: { onAttempt: () => void; onRdError: (status: number) => void; earlyWin: boolean; capFromStart?: boolean },
): Promise<boolean> {
  const ctrls = targets.map(() => new AbortController());
  const abortAll = () => ctrls.forEach((c) => c.abort());

  const state: Array<'pending' | 'cached' | 'uncached' | 'error'> = targets.map(() => 'pending');
  let finished = false;
  let foundAnyCached = false;
  let refused = 0;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let onOuterAbort: (() => void) | undefined;
  const earlyWaitMs = opts.earlyWinWaitMs ?? SMOOTH_CHECK_CAP_MS;

  try {
    await new Promise<void>((resolveAll) => {
      let remaining = targets.length;
      const done = () => {
        if (finished) return;
        finished = true;
        abortAll();
        resolveAll();
      };
      onOuterAbort = done;
      if (opts.signal?.aborted) { done(); return; }
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });

      const checkEarlyWin = () => {
        if (!hooks.earlyWin || finished) return;
        // Walk from highest-ranked target in this batch; as soon as all higher targets failed/uncached
        // and the first surviving target is cached (and smooth if needSmoothCheck), start immediately.
        for (let k = 0; k < targets.length; k++) {
          if (state[k] === 'pending') {
            // Once a lower-ranked candidate is cached while #0/higher is still pending, wait only 2 s more.
            if (state.slice(k + 1).includes('cached') && !capTimer) {
              capTimer = setTimeout(done, earlyWaitMs);
            }
            return;
          }
          if (state[k] === 'cached') {
            if (!opts.needSmoothCheck || !isLikelyHardVideo(working[targets[k].idx])) {
              for (let j = k + 1; j < targets.length; j++) ctrls[j].abort();
              done();
              return;
            }
            // Top cached copy is HEVC/10-bit on PC: wait for a smooth alternative in this batch if one is still pending,
            // but only a couple of seconds: a ready copy beats a slow alternative
            if (!capTimer) capTimer = setTimeout(done, earlyWaitMs);
          }
        }
      };

      // the top copy is already playable (direct link): the smooth-copy check gets a short window only
      if (hooks.capFromStart) capTimer = setTimeout(done, earlyWaitMs);
      targets.forEach((t, k) => {
        hooks.onAttempt();
        Promise.resolve()
          .then(() => opts.resolve(t.params, ctrls[k].signal))
          .catch((e): RdResolveResult => ({ cached: null, error: String(e?.message || 'rd error'), httpStatus: 502 }))
          .then((res) => {
            if (finished) return;
            if (res.cached === true) {
              opts.cache.setStatus(t.params.hash, true);
              opts.cache.setLink(rdLinkCacheKey(t.params), res);
              const updated = applyResolvedRdToStream(working[t.idx], res);
              working[t.idx] = updated;
              resolvedByOrigUrl.set(t.origUrl, updated);
              state[k] = 'cached';
              foundAnyCached = true;
            } else if (res.cached === false) {
              opts.cache.setStatus(t.params.hash, false);
              const updated = applyResolvedRdToStream(working[t.idx], res);
              working[t.idx] = updated;
              resolvedByOrigUrl.set(t.origUrl, updated);
              uncachedUrls.push(t.origUrl);
              skipSet.add(t.origUrl);
              state[k] = 'uncached';
            } else {
              state[k] = 'error';
              // 451 blocks this one file, the others may still play; only when every copy is refused is it the account
              if (res.httpStatus === 451 || /infringing/i.test(res.error || '')) {
                refused++;
                if (refused >= 2 && refused === targets.length) hooks.onRdError(451);
              }
              if (res.httpStatus === 401 || res.httpStatus === 403 || res.httpStatus === 429) {
                hooks.onRdError(res.httpStatus);
                done();
                return;
              }
            }
            checkEarlyWin();
            if (--remaining <= 0) done();
          });
      });
    });
  } finally {
    clearTimeout(capTimer);
    if (onOuterAbort) opts.signal?.removeEventListener('abort', onOuterAbort);
  }
  return foundAnyCached;
}
