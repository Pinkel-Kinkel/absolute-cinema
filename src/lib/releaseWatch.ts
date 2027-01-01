// Release & new-episode alert watcher for My List titles.
// Watches saved unreleased / in-cinema / CAM-only movies and saved series, periodically checks
// addon sources for a reliable copy (passes quality gate, WEB-DL/BluRay/WEBRip, >=20 seeders or
// Real-Debrid cached), posts alerts to the notifications board (+ Android/Web notification when
// available), and syncs alerts across devices via the account's Firestore state collection.
import type { HistoryEntry, Item, Kind, Lang, StreamInfo } from '../types.ts';
import {
  hasProperSource,
  hasUnwantedAudio,
  isDebridPlaceholderUrl,
  isKnownNotCachedRd,
  isRdCached,
  rankStreams,
  streamScore,
} from './streams.ts';
import {
  cacheQualityGate,
  isQualityGateFresh,
  qualityGateDecision,
  qualityGateReason,
  readQualityGate,
  SCARCE_DAYS,
  tooEarlyForDigital,
  type QualityGateCache,
} from './qualityGate.ts';
import {
  checkNewEpisode,
  episodeVideoId,
  findHistoryForItem,
  normalizeAirDate,
  pickLatestAiredEpisode,
  toDateKey,
  type SeriesAirInfo,
} from './newEpisode.ts';

// ---------- constants ----------

export const RELEASE_ALERTS_STORAGE_KEY = 'ac-release-alerts-v1';
export const RELEASE_ALERTS_DOC_KEY = 'releaseAlerts';

/** Minimum seeders/peers when a copy is not confirmed cached on Real-Debrid. */
export const MIN_RELIABLE_SEEDERS = 20;
/** Movies released within this window are treated as potentially still in cinemas. */
export const MOVIE_CINEMA_WINDOW_DAYS = 120;
/** Periodic background sweep cadence while the app stays open (3 hours). */
export const CHECK_INTERVAL_MS = 3 * 60 * 60 * 1000;
/** Per-item cooldown between automatic background checks (2 hours). */
export const AUTO_ITEM_COOLDOWN_MS = 2 * 60 * 60 * 1000;
/** Per-item cooldown when the user opens the notifications board (2 minutes). */
export const BOARD_OPEN_COOLDOWN_MS = 2 * 60 * 1000;
/** Minimum gap between manual refresh clicks (5 seconds). */
export const MANUAL_REFRESH_COOLDOWN_MS = 5 * 1000;
/** Maximum titles checked in a single sweep to keep addon traffic polite. */
export const MAX_ITEMS_PER_SWEEP = 12;
const SWEEP_CONCURRENCY = 2;
const STARTUP_DELAY_MS = 4000;
const SYNC_DEBOUNCE_MS = 1500;
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_STORED_ALERTS = 100;

// ---------- types ----------

export type ReleaseAlertKind = 'movie_release' | 'new_episode';
export type WatchReason = 'unreleased' | 'cinema' | 'cam_only' | 'series';

export interface ReleaseAlert {
  /** Deterministic id: `movie:${itemId}` or `ep:${itemId}:${season}:${episode}`. */
  id: string;
  kind: ReleaseAlertKind;
  itemId: string;
  imdbId?: string;
  type: Kind;
  title: string;
  poster?: string;
  background?: string;
  videoId?: string;
  season?: number;
  episode?: number;
  qualityLabel: string;
  rdCached?: boolean;
  seeders?: number;
  createdAt: number;
  readAt?: number;
  deleted?: boolean;
  updatedAt: number;
}

export interface WatchedReleaseEntry {
  itemId: string;
  imdbId?: string;
  type: Kind;
  title: string;
  poster?: string;
  releaseDate?: string;
  digitalDate?: string;
  reason: WatchReason;
  /** True once we confirmed the title was unreleased or had no reliable copy (prevents false alerts on already-out movies). */
  confirmedUnavailable?: boolean;
  addedAt: number;
  lastCheckedAt: number;
  notifiedKey?: string;
  resolved?: boolean;
  deleted?: boolean;
  updatedAt: number;
}

export interface ReleaseAlertsState {
  alerts: Record<string, ReleaseAlert>;
  watches: Record<string, WatchedReleaseEntry>;
  lastSweepAt: number;
}

export interface ReleaseWatchSnapshot {
  alerts: ReleaseAlert[];
  unreadCount: number;
  watches: WatchedReleaseEntry[];
  checking: boolean;
  lastSweepAt: number;
}

export interface ReliableCopyResult {
  stream: StreamInfo;
  qualityLabel: string;
  rdCached: boolean;
  seeders?: number;
}

// ---------- reliable source detection (pure) ----------

const ANIME_SERIES_GROUPS_RE =
  /\b(subsplease|erai[\s._-]?raws|judas|ember|asw|dkb|yameii|toonshub|varyg|golumpa|horriblesubs|kawaiika)\b/i;

/** True when a stream's name/title/filename indicates a legitimate digital/disc rip (not a cinema leak). */
export function hasReliableSourceTag(text: string, type: Kind, anime = false): boolean {
  if (hasProperSource(text)) return true;
  if (type === 'series' || anime) return ANIME_SERIES_GROUPS_RE.test(text);
  return false;
}

/**
 * True when a stream qualifies as a RELIABLE release copy:
 * 1. Playable (URL or infoHash), not a debrid placeholder, not known uncached on RD.
 * 2. Passes the Quality Gate (not CAM/TS/TC/SCR, not Extra/Stage Greeting/Sample, not foreign hardsub, not same-size CAM reupload).
 * 3. Acceptable audio (original or English; not an unwanted foreign dub).
 * 4. Proper source tag (WEB-DL / WEBRip / BluRay / Remux / streaming tags; + HDTV/reputable anime WEB groups for series).
 * 5. Resolution >= 720p.
 * 6. Real-Debrid cached OR >= MIN_RELIABLE_SEEDERS (20) seeders/peers.
 */
export function isReliableReleaseCopy(
  stream: StreamInfo,
  opts: {
    type: Kind;
    title?: string;
    anime?: boolean;
    siblings?: StreamInfo[];
    minSeeders?: number;
  },
): boolean {
  if (!stream) return false;
  if (!stream.url && !stream.infoHash) return false;
  if (isKnownNotCachedRd(stream)) return false;
  if (isDebridPlaceholderUrl(stream.url)) return false;
  if (hasUnwantedAudio(stream)) return false;

  const siblings = opts.siblings ?? [stream];
  if (qualityGateReason(stream, opts.title || '', siblings) !== null) return false;

  const label = `${stream.name}\n${stream.title}\n${stream.filename || ''}`;
  if (!hasReliableSourceTag(label, opts.type, opts.anime)) return false;

  if (stream.quality < 720) return false;

  const minSeeders = opts.minSeeders ?? MIN_RELIABLE_SEEDERS;
  const cached = isRdCached(stream);
  const enoughPeers = typeof stream.seeders === 'number' && Number.isFinite(stream.seeders) && stream.seeders >= minSeeders;
  return cached || enoughPeers;
}

/** Pick the best reliable release copy from a title's streams, or null if none meets the bar. */
export function pickReliableCopy(
  streams: StreamInfo[],
  opts: {
    type: Kind;
    title?: string;
    anime?: boolean;
    minSeeders?: number;
  },
): ReliableCopyResult | null {
  if (!Array.isArray(streams) || !streams.length) return null;
  const reliable = streams.filter((s) =>
    isReliableReleaseCopy(s, {
      type: opts.type,
      title: opts.title,
      anime: opts.anime,
      siblings: streams,
      minSeeders: opts.minSeeders,
    }),
  );
  if (!reliable.length) return null;

  // Score using the app's standard ranking (preferring 1080p, RD cached, H.264, healthy peers).
  // Supply a dummy URL for infoHash-only streams so streamScore doesn't assign -1e9.
  const scored = [...reliable].sort((a, b) => {
    const sa = streamScore(
      { ...a, url: a.url || 'https://reliable.local/video.mp4' },
      { quality: 1080, title: opts.title, anime: opts.anime },
    );
    const sb = streamScore(
      { ...b, url: b.url || 'https://reliable.local/video.mp4' },
      { quality: 1080, title: opts.title, anime: opts.anime },
    );
    return sb - sa;
  });

  const best = scored[0];
  const qualityLabel =
    (best.qualityLabel && best.qualityLabel !== 'CAM' ? best.qualityLabel : '') ||
    (best.quality >= 2160 ? '4K' : best.quality >= 1440 ? '1440p' : best.quality >= 1080 ? '1080p' : '720p');

  return {
    stream: best,
    qualityLabel,
    rdCached: isRdCached(best),
    seeders: best.seeders,
  };
}

// ---------- watch eligibility & series candidate rules (pure) ----------

export function extractImdbId(item: Pick<Item, 'id' | 'imdbId'>): string | undefined {
  if (item.imdbId && /^tt\d+$/.test(item.imdbId)) return item.imdbId;
  if (/^tt\d+$/.test(item.id)) return item.id;
  return undefined;
}

/**
 * Decide whether a saved movie should be watched for a reliable release.
 * Returns null for already-watched or older already-available movies.
 */
export function classifyMovieWatch(opts: {
  item: Item;
  history?: HistoryEntry;
  releaseDate?: string;
  qualityGate?: Pick<QualityGateCache, 'blocked' | 'reason'> | null;
  existingWatch?: WatchedReleaseEntry;
  now?: Date;
}): { reason: Exclude<WatchReason, 'series'>; confirmedUnavailable: boolean; releaseDate?: string } | null {
  const { item, history, qualityGate, existingWatch, now = new Date() } = opts;
  if (item.type !== 'movie') return null;
  if (history?.finished) return null;

  const today = toDateKey(now);
  const rel = normalizeAirDate(opts.releaseDate || item.released || existingWatch?.releaseDate);

  // 1. Explicitly unreleased by exact date or future year
  if (rel && rel > today) {
    return { reason: 'unreleased', confirmedUnavailable: true, releaseDate: rel };
  }
  const yearNum = item.year ? Number(item.year.slice(0, 4)) : NaN;
  if (!rel && Number.isFinite(yearNum) && yearNum > now.getFullYear()) {
    return { reason: 'unreleased', confirmedUnavailable: true };
  }

  // 2. Quality gate already observed only CAM/TS/extra/hardsub copies
  if (qualityGate?.blocked) {
    return { reason: 'cam_only', confirmedUnavailable: true, releaseDate: rel };
  }

  // 3. Recently released (potential theatrical / cinema window)
  if (rel) {
    const daysSince = (now.getTime() - Date.parse(rel + 'T12:00:00Z')) / 86_400_000;
    if (daysSince >= 0 && daysSince <= MOVIE_CINEMA_WINDOW_DAYS) {
      return {
        reason: existingWatch?.reason === 'cam_only' ? 'cam_only' : 'cinema',
        confirmedUnavailable: Boolean(existingWatch?.confirmedUnavailable),
        releaseDate: rel,
      };
    }
  } else if (Number.isFinite(yearNum)) {
    // store.ts snapshot() omits `released`, so current-year (or late-prior-year in Q1) movies
    // are checked once via fetchMovieMeta to learn their exact releaseDate.
    const recentYear = yearNum === now.getFullYear() || (yearNum === now.getFullYear() - 1 && now.getMonth() < 4);
    if (recentYear && !(existingWatch && existingWatch.resolved)) {
      return {
        reason: existingWatch?.reason === 'cam_only' ? 'cam_only' : 'cinema',
        confirmedUnavailable: Boolean(existingWatch?.confirmedUnavailable),
      };
    }
  }

  // 4. Previously confirmed unavailable (e.g. anime theatrical film waiting 6+ months for Blu-ray)
  if (existingWatch && !existingWatch.deleted && !existingWatch.resolved && existingWatch.confirmedUnavailable) {
    return {
      reason: existingWatch.reason === 'series' ? 'cam_only' : existingWatch.reason,
      confirmedUnavailable: true,
      releaseDate: rel,
    };
  }

  return null;
}

export interface SeriesEpisodeTarget {
  season: number;
  episode: number;
  airDate?: string;
}

/**
 * Determine whether a saved series has a newly aired episode that has not yet been alerted.
 * - With watch history: reuses `checkNewEpisode` (new aired episode after last watched).
 * - Without watch history: only triggers if the latest aired episode aired on or after the day
 *   the user saved the series to My List (so old finished shows never false-alert).
 */
export function evaluateSeriesAlertCandidate(opts: {
  item: Item;
  history?: HistoryEntry;
  airInfo?: SeriesAirInfo | null;
  watch?: WatchedReleaseEntry;
  alerts: Record<string, ReleaseAlert>;
  now?: Date;
}): SeriesEpisodeTarget | null {
  const { item, history, airInfo, watch, alerts, now = new Date() } = opts;
  if (item.type !== 'series' || !airInfo) return null;

  const today = toDateKey(now);
  let target: SeriesEpisodeTarget | null = null;

  if (history) {
    const res = checkNewEpisode({ type: 'series', history, airInfo, now });
    if (res.hasNew && res.latest) {
      target = { season: res.latest.season, episode: res.latest.episode, airDate: res.latest.airDate };
    }
  } else {
    const latest = pickLatestAiredEpisode(airInfo, today);
    if (latest?.airDate && watch?.addedAt) {
      const addedDate = toDateKey(watch.addedAt);
      if (latest.airDate >= addedDate) {
        target = { season: latest.season, episode: latest.episode, airDate: latest.airDate };
      }
    }
  }

  if (!target) return null;

  const alertId = episodeAlertId(item.id, target.season, target.episode);
  // Never re-alert an episode that already has an alert (even if user dismissed it).
  if (alerts[alertId]) return null;
  const epKey = `S${target.season}E${target.episode}`;
  if (watch?.notifiedKey === epKey) return null;

  return target;
}

export function movieAlertId(itemId: string): string {
  return `movie:${itemId}`;
}

export function episodeAlertId(itemId: string, season: number, episode: number): string {
  return `ep:${itemId}:${season}:${episode}`;
}

// ---------- formatting (pure, Hebrew-first RTL + English) ----------

/** Formats the alert body text in the active UI language. */
export function formatAlertMessage(
  alert: Pick<ReleaseAlert, 'kind' | 'title' | 'qualityLabel' | 'season' | 'episode'>,
  lang: Lang,
): string {
  const q = alert.qualityLabel || '1080p';
  if (alert.kind === 'new_episode' && alert.season && alert.episode) {
    if (lang === 'he') {
      return `פרק חדש! ${alert.title} · עונה ${alert.season} פרק ${alert.episode} זמין עכשיו באיכות ${q}`;
    }
    return `New episode! ${alert.title} S${alert.season}E${alert.episode} is now available in ${q}`;
  }
  if (lang === 'he') {
    return `יצא! ${alert.title} זמין עכשיו באיכות ${q}`;
  }
  return `Out now! ${alert.title} is now available in ${q}`;
}

/** Formats an alert timestamp concisely for the board list. */
export function formatAlertDate(ts: number, lang: Lang, now = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = now - ts;
  if (diff >= 0 && diff < 2 * 60 * 1000) {
    return lang === 'he' ? 'ממש עכשיו' : 'Just now';
  }
  const d = new Date(ts);
  const n = new Date(now);
  const time = d.toLocaleTimeString(lang === 'he' ? 'he-IL' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  const dayKey = toDateKey(d);
  const todayKey = toDateKey(n);
  if (dayKey === todayKey) {
    return lang === 'he' ? `היום · ${time}` : `Today · ${time}`;
  }
  const yest = new Date(n);
  yest.setDate(yest.getDate() - 1);
  if (dayKey === toDateKey(yest)) {
    return lang === 'he' ? `אתמול · ${time}` : `Yesterday · ${time}`;
  }
  const sameYear = d.getFullYear() === n.getFullYear();
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

// ---------- conflict-free sync merge & sanitization (pure) ----------

export function emptyReleaseAlertsState(): ReleaseAlertsState {
  return { alerts: {}, watches: {}, lastSweepAt: 0 };
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') return (Number.isFinite(value) ? value : 0) as unknown as T;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.filter((x) => x !== undefined).map((x) => stripUndefinedDeep(x)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = stripUndefinedDeep(v);
  }
  return out as T;
}

function trimAlertsMap(map: Record<string, ReleaseAlert>, now: number): Record<string, ReleaseAlert> {
  const entries = Object.entries(map).filter(([, a]) => {
    if (!a || typeof a !== 'object' || !a.id) return false;
    if (a.deleted && now - (a.updatedAt || 0) > TOMBSTONE_TTL_MS) return false;
    return true;
  });
  if (entries.length <= MAX_STORED_ALERTS) {
    return Object.fromEntries(entries);
  }
  entries.sort((a, b) => (b[1].createdAt || b[1].updatedAt || 0) - (a[1].createdAt || a[1].updatedAt || 0));
  return Object.fromEntries(entries.slice(0, MAX_STORED_ALERTS));
}

function trimWatchesMap(map: Record<string, WatchedReleaseEntry>, now: number): Record<string, WatchedReleaseEntry> {
  const out: Record<string, WatchedReleaseEntry> = {};
  for (const [k, w] of Object.entries(map)) {
    if (!w || typeof w !== 'object' || !w.itemId) continue;
    if (w.deleted && now - (w.updatedAt || 0) > TOMBSTONE_TTL_MS) continue;
    out[k] = w;
  }
  return out;
}

/**
 * Conflict-free per-item merge of local and remote release alerts + watch state.
 * Matches the My List ledger merge semantics: newer updatedAt wins per entry, read status
 * propagates across devices without resurrecting dismissed alerts, and tombstones expire after 90 days.
 */
export function mergeReleaseAlertsState(
  local: ReleaseAlertsState | null | undefined,
  remote: ReleaseAlertsState | null | undefined,
  now = Date.now(),
): ReleaseAlertsState {
  const a = local || emptyReleaseAlertsState();
  const b = remote || emptyReleaseAlertsState();

  const mergedAlerts: Record<string, ReleaseAlert> = {};
  const alertIds = new Set([...Object.keys(a.alerts || {}), ...Object.keys(b.alerts || {})]);
  for (const id of alertIds) {
    const la = a.alerts?.[id];
    const rb = b.alerts?.[id];
    if (!la && rb) {
      mergedAlerts[id] = stripUndefinedDeep({ ...rb });
    } else if (la && !rb) {
      mergedAlerts[id] = stripUndefinedDeep({ ...la });
    } else if (la && rb) {
      const winner = (rb.updatedAt || 0) > (la.updatedAt || 0) ? rb : la;
      const other = winner === rb ? la : rb;
      if (winner.deleted) {
        mergedAlerts[id] = stripUndefinedDeep({ ...winner });
      } else {
        const readAt = Math.max(la.readAt || 0, rb.readAt || 0) || undefined;
        const createdAt = Math.min(la.createdAt || rb.createdAt || now, rb.createdAt || la.createdAt || now);
        mergedAlerts[id] = stripUndefinedDeep({
          ...other,
          ...winner,
          createdAt,
          readAt,
          updatedAt: Math.max(la.updatedAt || 0, rb.updatedAt || 0),
        });
      }
    }
  }

  const mergedWatches: Record<string, WatchedReleaseEntry> = {};
  const watchIds = new Set([...Object.keys(a.watches || {}), ...Object.keys(b.watches || {})]);
  for (const id of watchIds) {
    const lw = a.watches?.[id];
    const rw = b.watches?.[id];
    if (!lw && rw) {
      mergedWatches[id] = stripUndefinedDeep({ ...rw });
    } else if (lw && !rw) {
      mergedWatches[id] = stripUndefinedDeep({ ...lw });
    } else if (lw && rw) {
      const winner = (rw.updatedAt || 0) > (lw.updatedAt || 0) ? rw : lw;
      const other = winner === rw ? lw : rw;
      if (winner.deleted) {
        mergedWatches[id] = stripUndefinedDeep({ ...winner });
      } else {
        mergedWatches[id] = stripUndefinedDeep({
          ...other,
          ...winner,
          addedAt: Math.min(lw.addedAt || rw.addedAt || now, rw.addedAt || lw.addedAt || now),
          lastCheckedAt: Math.max(lw.lastCheckedAt || 0, rw.lastCheckedAt || 0),
          confirmedUnavailable: Boolean(lw.confirmedUnavailable || rw.confirmedUnavailable),
          resolved: winner.type === 'movie' ? Boolean(lw.resolved || rw.resolved) : Boolean(winner.resolved),
          updatedAt: Math.max(lw.updatedAt || 0, rw.updatedAt || 0),
        });
      }
    }
  }

  return {
    alerts: trimAlertsMap(mergedAlerts, now),
    watches: trimWatchesMap(mergedWatches, now),
    lastSweepAt: Math.max(a.lastSweepAt || 0, b.lastSweepAt || 0),
  };
}

/** Sync the watches map against the user's current My List (adds newly saved eligible titles, tombstones removed ones). */
export function syncWatchesWithMyList(
  prev: ReleaseAlertsState,
  opts: {
    myList: Item[];
    history: Record<string, HistoryEntry>;
    readGate?: (type: Kind, videoId: string) => QualityGateCache | null;
    now?: Date;
  },
): { state: ReleaseAlertsState; changed: boolean } {
  const { myList, history, readGate = readQualityGate, now = new Date() } = opts;
  const nowMs = now.getTime();
  const nextWatches: Record<string, WatchedReleaseEntry> = { ...prev.watches };
  const inList = new Set<string>();
  const purge = new Set<string>();
  let changed = false;

  for (const item of myList) {
    if (!item?.id) continue;
    inList.add(item.id);
    const existing = nextWatches[item.id];
    const hist = findHistoryForItem(history, item);
    const imdb = extractImdbId(item);

    if (item.type === 'series') {
      // New-episode alerts only for a series the user actually started watching; a saved series that
      // is not out yet is watched too (alert once its first episode has a reliable copy).
      const started = !!hist && Object.keys(hist.videos || {}).length > 0;
      const premiere = Date.parse(normalizeAirDate(item.released) || '');
      const upcoming = Number.isFinite(premiere) && premiere > nowMs;
      if (!started && !upcoming) {
        if (existing && !existing.deleted) {
          nextWatches[item.id] = { ...existing, deleted: true, updatedAt: nowMs };
          purge.add(item.id);
          changed = true;
        }
        continue;
      }
      if (!existing || existing.deleted) {
        nextWatches[item.id] = {
          itemId: item.id,
          imdbId: imdb,
          type: 'series',
          title: item.name,
          poster: item.poster,
          releaseDate: normalizeAirDate(item.released),
          reason: 'series',
          addedAt: nowMs,
          lastCheckedAt: 0,
          updatedAt: nowMs,
        };
        changed = true;
      } else if (
        existing.title !== item.name ||
        (item.poster && existing.poster !== item.poster) ||
        (imdb && existing.imdbId !== imdb)
      ) {
        nextWatches[item.id] = {
          ...existing,
          title: item.name,
          poster: item.poster || existing.poster,
          imdbId: imdb || existing.imdbId,
          updatedAt: nowMs,
        };
        changed = true;
      }
      continue;
    }

    // Movie: watch only if unreleased, in cinema window, or quality-gate blocked (CAM/extra/hardsub)
    const gate = (imdb ? readGate('movie', imdb) : null) || readGate('movie', item.id);
    const cls = classifyMovieWatch({
      item,
      history: hist,
      qualityGate: gate,
      existingWatch: existing,
      now,
    });

    if (cls) {
      const alreadyAlerted = Boolean(prev.alerts[movieAlertId(item.id)]);
      if (!existing || existing.deleted) {
        nextWatches[item.id] = {
          itemId: item.id,
          imdbId: imdb,
          type: 'movie',
          title: item.name,
          poster: item.poster,
          releaseDate: cls.releaseDate,
          reason: cls.reason,
          confirmedUnavailable: cls.confirmedUnavailable,
          addedAt: nowMs,
          lastCheckedAt: 0,
          resolved: alreadyAlerted,
          updatedAt: nowMs,
        };
        changed = true;
      } else {
        const nextReason = existing.reason === 'cam_only' ? 'cam_only' : cls.reason;
        const nextConfirmed = Boolean(existing.confirmedUnavailable || cls.confirmedUnavailable);
        const nextResolved = Boolean(existing.resolved || alreadyAlerted);
        if (
          existing.title !== item.name ||
          (item.poster && existing.poster !== item.poster) ||
          (imdb && existing.imdbId !== imdb) ||
          (cls.releaseDate && existing.releaseDate !== cls.releaseDate) ||
          existing.reason !== nextReason ||
          Boolean(existing.confirmedUnavailable) !== nextConfirmed ||
          Boolean(existing.resolved) !== nextResolved
        ) {
          nextWatches[item.id] = {
            ...existing,
            title: item.name,
            poster: item.poster || existing.poster,
            imdbId: imdb || existing.imdbId,
            releaseDate: cls.releaseDate || existing.releaseDate,
            reason: nextReason,
            confirmedUnavailable: nextConfirmed,
            resolved: nextResolved,
            updatedAt: nowMs,
          };
          changed = true;
        }
      }
    } else if (existing && !existing.deleted && hist?.finished) {
      // User finished watching the movie: stop watching it
      nextWatches[item.id] = { ...existing, resolved: true, updatedAt: nowMs };
      changed = true;
    }
  }

  // Tombstone watches for titles removed from My List
  for (const [id, w] of Object.entries(nextWatches)) {
    if (!w.deleted && !inList.has(id)) {
      nextWatches[id] = { ...w, deleted: true, updatedAt: nowMs };
      changed = true;
    }
  }

  if (!changed) return { state: prev, changed: false };
  // drop new-episode alerts of series that are no longer followed
  const alerts = purge.size
    ? Object.fromEntries(Object.entries(prev.alerts).filter(([id]) => ![...purge].some((p) => id.startsWith(`ep:${p}:`))))
    : prev.alerts;
  return { state: { ...prev, watches: nextWatches, alerts }, changed: true };
}

// ---------- injectable check sweep engine (pure + testable) ----------

export interface ReleaseCheckDeps {
  getMyList: () => Item[];
  getHistory: () => Record<string, HistoryEntry>;
  getLang: () => Lang;
  getTmdbKey: () => string;
  fetchStreams: (type: Kind, videoId: string, ctx: { originalLang?: string; anime?: boolean; imdbId?: string }) => Promise<StreamInfo[]>;
  fetchSeriesInfo: (item: Item, lang: Lang, tmdbKey: string) => Promise<{ imdbId?: string; airInfo?: SeriesAirInfo; name?: string; background?: string } | null>;
  fetchMovieMeta?: (item: Item) => Promise<{ imdbId?: string; releaseDate?: string; digitalDate?: string; originalLanguage?: string; anime?: boolean; background?: string; name?: string } | null>;
  readGate?: (type: Kind, videoId: string) => QualityGateCache | null;
  writeGate?: (type: Kind, videoId: string, decision: Pick<QualityGateCache, 'blocked' | 'reason'>) => void;
  now?: () => number;
}

export interface SweepResult {
  nextState: ReleaseAlertsState;
  newAlerts: ReleaseAlert[];
  checkedCount: number;
  changed: boolean;
}

async function runBounded<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await fn(cur);
    }
  });
  await Promise.all(workers);
}

/**
 * Runs one release/new-episode sweep against watched My List items.
 * Fully pure with injected dependencies so tests can verify every movie & series scenario deterministically.
 */
export async function runReleaseCheckSweep(
  currentState: ReleaseAlertsState,
  deps: ReleaseCheckDeps,
  opts: { cooldownMs?: number; maxItems?: number } = {},
): Promise<SweepResult> {
  const nowMs = deps.now ? deps.now() : Date.now();
  const nowDate = new Date(nowMs);
  const cooldownMs = opts.cooldownMs ?? AUTO_ITEM_COOLDOWN_MS;
  const maxItems = opts.maxItems ?? MAX_ITEMS_PER_SWEEP;
  const myList = deps.getMyList();
  const history = deps.getHistory();
  const lang = deps.getLang();
  const tmdbKey = deps.getTmdbKey();
  const readGate = deps.readGate ?? readQualityGate;
  const writeGate = deps.writeGate ?? cacheQualityGate;

  const synced = syncWatchesWithMyList(currentState, { myList, history, readGate, now: nowDate });
  let nextAlerts: Record<string, ReleaseAlert> = { ...synced.state.alerts };
  let nextWatches: Record<string, WatchedReleaseEntry> = { ...synced.state.watches };
  let changed = synced.changed;
  const newAlerts: ReleaseAlert[] = [];

  const itemById = new Map(myList.map((it) => [it.id, it]));

  // Select active, unresolved watches whose cooldown elapsed, prioritizing oldest checked first.
  const candidates = Object.values(nextWatches)
    .filter((w) => {
      if (w.deleted) return false;
      if (w.type === 'movie' && w.resolved) return false;
      if (!itemById.has(w.itemId)) return false;
      if (cooldownMs > 0 && w.lastCheckedAt > 0 && nowMs - w.lastCheckedAt < cooldownMs) return false;
      return true;
    })
    .sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0))
    .slice(0, maxItems);

  let checkedCount = 0;

  await runBounded(candidates, SWEEP_CONCURRENCY, async (watch) => {
    const item = itemById.get(watch.itemId);
    if (!item) return;
    checkedCount++;

    if (item.type === 'movie') {
      let imdbId = watch.imdbId || extractImdbId(item);
      let releaseDate = watch.releaseDate || normalizeAirDate(item.released);
      let digitalDate = watch.digitalDate;
      let originalLang = item.originalLanguage;
      let anime = item.anime;
      let background = item.background;
      let displayTitle = item.name || watch.title;

      // Resolve IMDb id / release date / digital date if missing (e.g. saved from TMDB-only catalog or day-1 streaming release)
      const age = releaseDate ? (nowMs - Date.parse(releaseDate + 'T00:00:00Z')) / 864e5 : NaN;
      const needDigital = !digitalDate && age >= 0 && age < SCARCE_DAYS;
      if ((!imdbId || !releaseDate || needDigital) && deps.fetchMovieMeta) {
        try {
          const meta = await deps.fetchMovieMeta(item);
          if (meta) {
            if (!imdbId && meta.imdbId) imdbId = meta.imdbId;
            if (!releaseDate && meta.releaseDate) releaseDate = normalizeAirDate(meta.releaseDate);
            if (!digitalDate && meta.digitalDate) digitalDate = normalizeAirDate(meta.digitalDate);
            if (!originalLang && meta.originalLanguage) originalLang = meta.originalLanguage;
            if (anime === undefined && meta.anime !== undefined) anime = meta.anime;
            if (!background && meta.background) background = meta.background;
            if (meta.name) displayTitle = meta.name;
          }
        } catch { /* best effort */ }
      }

      const todayKey = toDateKey(nowDate);
      let confirmedUnavailable = Boolean(watch.confirmedUnavailable);
      let nextReason: WatchReason = watch.reason;

      if (releaseDate) {
        if (releaseDate > todayKey) {
          confirmedUnavailable = true;
          nextReason = 'unreleased';
        } else {
          const daysSince = (nowMs - Date.parse(releaseDate + 'T12:00:00Z')) / 86_400_000;
          // Movie released long ago and never confirmed unavailable/CAM -> retire silently without fetching streams
          if (!confirmedUnavailable && daysSince > MOVIE_CINEMA_WINDOW_DAYS) {
            nextWatches[watch.itemId] = {
              ...watch,
              imdbId: imdbId || watch.imdbId,
              releaseDate,
              title: displayTitle,
              poster: item.poster || watch.poster,
              resolved: true,
              lastCheckedAt: nowMs,
              updatedAt: nowMs,
            };
            changed = true;
            return;
          }
        }
      }

      const videoId = imdbId || item.id;
      const early = tooEarlyForDigital(releaseDate, nowDate, digitalDate);
      // an 'out now' alert sent before the rule existed (a fake copy days after the cinema release) is taken back
      if (early && nextAlerts[movieAlertId(item.id)]) {
        delete nextAlerts[movieAlertId(item.id)];
        changed = true;
      }
      const streams = await deps.fetchStreams('movie', videoId, { originalLang, anime, imdbId }).catch(() => [] as StreamInfo[]);
      // a 'copy' within three weeks of the cinema release is fake or a relabelled recording: never 'out now'
      // and later on the player's own rules decide (a lone unlabelled '1080p' during the cinema run is a recording)
      const gate = qualityGateDecision(streams, displayTitle, streams, releaseDate, digitalDate, nowDate);
      const reliable = early ? null : pickReliableCopy(streams.filter(gate.ok), { type: 'movie', title: displayTitle, anime });

      const updatedWatch: WatchedReleaseEntry = {
        ...watch,
        imdbId: imdbId || watch.imdbId,
        releaseDate: releaseDate || watch.releaseDate,
        digitalDate: digitalDate || watch.digitalDate,
        reason: nextReason,
        confirmedUnavailable,
        title: displayTitle,
        poster: item.poster || watch.poster,
        lastCheckedAt: nowMs,
        updatedAt: nowMs,
      };

      if (reliable) {
        // Clear any stale CAM quality-gate badge so Detail reflects availability immediately
        try { writeGate('movie', videoId, { blocked: false, reason: null }); } catch { /* ignore */ }

        const id = movieAlertId(item.id);
        const alreadyHadAlert = Boolean(nextAlerts[id]);
        // Only alert if we knew it was unreleased/CAM/previously-unavailable (avoid false alert when bookmarking an already-available cinema-window film).
        if (!alreadyHadAlert && confirmedUnavailable) {
          const alert: ReleaseAlert = {
            id,
            kind: 'movie_release',
            itemId: item.id,
            imdbId: imdbId || undefined,
            type: 'movie',
            title: displayTitle,
            poster: item.poster || watch.poster,
            background,
            videoId,
            qualityLabel: reliable.qualityLabel,
            rdCached: reliable.rdCached || undefined,
            seeders: reliable.seeders,
            createdAt: nowMs,
            updatedAt: nowMs,
          };
          nextAlerts[id] = alert;
          newAlerts.push(alert);
        }
        updatedWatch.resolved = true;
        updatedWatch.notifiedKey = 'released';
      } else {
        // Confirmed no reliable copy exists yet -> once one appears later, fire the alert!
        updatedWatch.confirmedUnavailable = true;
        if (streams.length > 0 && updatedWatch.reason === 'cinema') {
          updatedWatch.reason = 'cam_only';
        }
      }

      nextWatches[watch.itemId] = updatedWatch;
      changed = true;
      return;
    }

    // Series: check for a newly aired episode, then verify a reliable copy exists before alerting.
    const hist = findHistoryForItem(history, item);
    const info = await deps.fetchSeriesInfo(item, lang, tmdbKey).catch(() => null);
    const imdbId = info?.imdbId || watch.imdbId || extractImdbId(item);
    const displayTitle = info?.name || item.name || watch.title;

    const updatedWatch: WatchedReleaseEntry = {
      ...watch,
      imdbId: imdbId || watch.imdbId,
      title: displayTitle,
      poster: item.poster || watch.poster,
      lastCheckedAt: nowMs,
      updatedAt: nowMs,
    };

    const epTarget = evaluateSeriesAlertCandidate({
      item,
      history: hist,
      airInfo: info?.airInfo,
      watch: updatedWatch,
      alerts: nextAlerts,
      now: nowDate,
    });

    if (epTarget) {
      const videoId = episodeVideoId(item, epTarget, imdbId);
      if (videoId) {
        const streams = await deps.fetchStreams('series', videoId, {
          originalLang: item.originalLanguage,
          anime: item.anime,
          imdbId,
        }).catch(() => [] as StreamInfo[]);
        const reliable = pickReliableCopy(streams, {
          type: 'series',
          title: displayTitle,
          anime: item.anime,
        });

        if (reliable) {
          const id = episodeAlertId(item.id, epTarget.season, epTarget.episode);
          const alert: ReleaseAlert = {
            id,
            kind: 'new_episode',
            itemId: item.id,
            imdbId: imdbId || undefined,
            type: 'series',
            title: displayTitle,
            poster: item.poster || watch.poster,
            background: info?.background || item.background,
            videoId,
            season: epTarget.season,
            episode: epTarget.episode,
            qualityLabel: reliable.qualityLabel,
            rdCached: reliable.rdCached || undefined,
            seeders: reliable.seeders,
            createdAt: nowMs,
            updatedAt: nowMs,
          };
          nextAlerts[id] = alert;
          newAlerts.push(alert);
          updatedWatch.notifiedKey = `S${epTarget.season}E${epTarget.episode}`;
        }
      }
    }

    nextWatches[watch.itemId] = updatedWatch;
    changed = true;
  });

  const nextState: ReleaseAlertsState = {
    alerts: trimAlertsMap(nextAlerts, nowMs),
    watches: trimWatchesMap(nextWatches, nowMs),
    lastSweepAt: checkedCount > 0 ? nowMs : synced.state.lastSweepAt,
  };

  return { nextState, newAlerts, checkedCount, changed: changed || checkedCount > 0 };
}

// ---------- reactive local store + persistence + Firestore account sync ----------

let alertState: ReleaseAlertsState = loadLocalState();
let checking = false;
const listeners = new Set<() => void>();
let cachedSnapshot: ReleaseWatchSnapshot | null = null;

function loadLocalState(): ReleaseAlertsState {
  if (typeof localStorage === 'undefined') return emptyReleaseAlertsState();
  try {
    const raw = localStorage.getItem(RELEASE_ALERTS_STORAGE_KEY);
    if (!raw) return emptyReleaseAlertsState();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyReleaseAlertsState();
    return {
      alerts: parsed.alerts && typeof parsed.alerts === 'object' ? parsed.alerts : {},
      watches: parsed.watches && typeof parsed.watches === 'object' ? parsed.watches : {},
      lastSweepAt: Number.isFinite(parsed.lastSweepAt) ? parsed.lastSweepAt : 0,
    };
  } catch {
    return emptyReleaseAlertsState();
  }
}

function saveLocalState() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RELEASE_ALERTS_STORAGE_KEY, JSON.stringify(alertState));
  } catch { /* quota */ }
}

function buildSnapshot(): ReleaseWatchSnapshot {
  const visibleAlerts = Object.values(alertState.alerts)
    .filter((a) => a && !a.deleted)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const unreadCount = visibleAlerts.reduce((n, a) => n + (a.readAt ? 0 : 1), 0);
  const activeWatches = Object.values(alertState.watches)
    .filter((w) => w && !w.deleted && !(w.type === 'movie' && w.resolved))
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return {
    alerts: visibleAlerts,
    unreadCount,
    watches: activeWatches,
    checking,
    lastSweepAt: alertState.lastSweepAt,
  };
}

function emitState(opts: { persist?: boolean; sync?: boolean } = {}) {
  cachedSnapshot = buildSnapshot();
  if (opts.persist !== false) saveLocalState();
  if (opts.sync) scheduleCloudPush();
  listeners.forEach((cb) => cb());
}

export function getReleaseWatchSnapshot(): ReleaseWatchSnapshot {
  if (!cachedSnapshot) cachedSnapshot = buildSnapshot();
  return cachedSnapshot;
}

export function subscribeReleaseWatch(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function getReleaseAlertsRawState(): ReleaseAlertsState {
  return alertState;
}

/** Reloads release alerts from localStorage (used when switching profiles on this device). */
export function reloadLocalReleaseAlerts(): void {
  detachCloudSync();
  alertState = loadLocalState();
  emitState({ persist: false, sync: false });
}

/** Flushes pending release alert writes before switching or removing a profile. */
export function flushReleaseAlertsBeforeSwitch(): Promise<void> {
  return flushCloudSync();
}

// ---------- user actions on the board ----------

export function markAlertRead(id: string): void {
  const cur = alertState.alerts[id];
  if (!cur || cur.deleted || cur.readAt) return;
  const now = Date.now();
  alertState = {
    ...alertState,
    alerts: {
      ...alertState.alerts,
      [id]: { ...cur, readAt: now, updatedAt: now },
    },
  };
  emitState({ persist: true, sync: true });
}

export function markAllAlertsRead(): void {
  const now = Date.now();
  let changed = false;
  const nextAlerts: Record<string, ReleaseAlert> = { ...alertState.alerts };
  for (const [id, a] of Object.entries(nextAlerts)) {
    if (a && !a.deleted && !a.readAt) {
      nextAlerts[id] = { ...a, readAt: now, updatedAt: now };
      changed = true;
    }
  }
  if (!changed) return;
  alertState = { ...alertState, alerts: nextAlerts };
  emitState({ persist: true, sync: true });
}

export function dismissAlert(id: string): void {
  const cur = alertState.alerts[id];
  if (!cur || cur.deleted) return;
  const now = Date.now();
  alertState = {
    ...alertState,
    alerts: {
      ...alertState.alerts,
      [id]: { ...cur, deleted: true, readAt: cur.readAt || now, updatedAt: now },
    },
  };
  emitState({ persist: true, sync: true });
}

export function clearAllAlerts(): void {
  const now = Date.now();
  let changed = false;
  const nextAlerts: Record<string, ReleaseAlert> = { ...alertState.alerts };
  for (const [id, a] of Object.entries(nextAlerts)) {
    if (a && !a.deleted) {
      nextAlerts[id] = { ...a, deleted: true, readAt: a.readAt || now, updatedAt: now };
      changed = true;
    }
  }
  if (!changed) return;
  alertState = { ...alertState, alerts: nextAlerts };
  emitState({ persist: true, sync: true });
}

// ---------- system & in-app notifications ----------

export function canRequestSystemNotifications(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  if (cap?.isNativePlatform?.()) return false;
  return typeof Notification !== 'undefined' && Notification.permission === 'default';
}

export async function requestSystemNotificationPermission(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

async function deliverSystemNotification(alert: ReleaseAlert, lang: Lang): Promise<void> {
  if (typeof window === 'undefined') return;
  const body = formatAlertMessage(alert, lang);
  const title = 'Absolute Cinema';
  const playHref = alert.videoId
    ? `#/watch/${alert.type}/${encodeURIComponent(alert.itemId)}/${encodeURIComponent(alert.videoId)}`
    : `#/title/${alert.type}/${encodeURIComponent(alert.itemId)}`;

  // 1. In-app toast when the app is open
  try {
    const [{ toast }, { navigate }] = await Promise.all([
      import('../components/ui'),
      import('../router'),
    ]);
    toast(
      body,
      {
        label: lang === 'he' ? 'צפייה' : 'Play',
        run: () => {
          markAlertRead(alert.id);
          navigate(playHref.slice(1));
        },
      },
      6500,
    );
  } catch { /* ignore */ }

  // 2. Android native notification (Capacitor LocalNotifications or future CinemaNative.showNotification)
  try {
    const { Capacitor, registerPlugin } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      if (Capacitor.isPluginAvailable('LocalNotifications')) {
        const LocalNotifications = registerPlugin<any>('LocalNotifications');
        const perm = await LocalNotifications.checkPermissions?.().catch(() => null);
        if (perm?.display !== 'granted') {
          await LocalNotifications.requestPermissions?.().catch(() => null);
        }
        const nid = Math.abs(hashString(alert.id)) % 2_000_000_000 || 1;
        await LocalNotifications.schedule({
          notifications: [{ id: nid, title, body, extra: { href: playHref } }],
        });
        return;
      }
      if (Capacitor.isPluginAvailable('CinemaNative')) {
        const CinemaNative = registerPlugin<any>('CinemaNative');
        if (typeof CinemaNative?.showNotification === 'function') {
          try {
            await CinemaNative.showNotification({ id: alert.id, title, body, href: playHref });
            return;
          } catch {
            // APK 1.2 does not implement showNotification yet — fall through safely
          }
        }
      }
    }
  } catch { /* ignore */ }

  // 3. Browser / Desktop Web Notification API (when already granted)
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(title, {
        body,
        tag: alert.id,
        icon: alert.poster || './favicon.svg',
      });
      n.onclick = () => {
        try { window.focus(); } catch { /* ignore */ }
        markAlertRead(alert.id);
        location.hash = playHref;
        n.close();
      };
    }
  } catch { /* ignore */ }
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

// ---------- Firestore account sync (same users/{uid}/state/{key} envelope as My List) ----------

let activeAccountUid: string | null = null;
let cloudUnsub: (() => void) | null = null;
let cloudPushTimer: ReturnType<typeof setTimeout> | undefined;
let cloudDirty = false;
let cloudInitialDone = false;
let lastRemoteJson = '';
let localDeviceId = '';

function scheduleCloudPush() {
  cloudDirty = true;
  if (!activeAccountUid || !cloudInitialDone) return;
  clearTimeout(cloudPushTimer);
  cloudPushTimer = setTimeout(() => {
    cloudPushTimer = undefined;
    void flushCloudSync();
  }, SYNC_DEBOUNCE_MS);
}

export async function flushCloudSync(): Promise<void> {
  clearTimeout(cloudPushTimer);
  cloudPushTimer = undefined;
  if (!activeAccountUid || !cloudDirty) return;
  const uid = activeAccountUid;
  const clean = stripUndefinedDeep(alertState);
  const canon = JSON.stringify(clean);
  if (canon === lastRemoteJson) {
    cloudDirty = false;
    return;
  }
  try {
    const [{ doc, setDoc }, { getFirebaseDb, getLocalDeviceId }] = await Promise.all([
      import('firebase/firestore'),
      import('../api/firebase'),
    ]);
    if (activeAccountUid !== uid) return;
    if (!localDeviceId) localDeviceId = getLocalDeviceId();
    const db = getFirebaseDb();
    await setDoc(doc(db, 'users', uid, 'state', RELEASE_ALERTS_DOC_KEY), {
      value: clean,
      updatedAt: Date.now(),
      deviceId: localDeviceId,
    });
    lastRemoteJson = canon;
    cloudDirty = false;
  } catch {
    // Keep cloudDirty = true to retry on next flush / reconnect
  }
}

function detachCloudSync() {
  if (cloudUnsub) {
    cloudUnsub();
    cloudUnsub = null;
  }
  clearTimeout(cloudPushTimer);
  cloudPushTimer = undefined;
  activeAccountUid = null;
  cloudInitialDone = false;
  cloudDirty = false;
  lastRemoteJson = '';
}

async function attachCloudSync(accountUid: string): Promise<void> {
  if (activeAccountUid === accountUid && cloudUnsub) return;
  detachCloudSync();
  activeAccountUid = accountUid;
  cloudInitialDone = false;

  try {
    const [{ doc, onSnapshot }, { getFirebaseDb, getLocalDeviceId }] = await Promise.all([
      import('firebase/firestore'),
      import('../api/firebase'),
    ]);
    if (activeAccountUid !== accountUid) return;
    localDeviceId = getLocalDeviceId();
    const db = getFirebaseDb();
    const ref = doc(db, 'users', accountUid, 'state', RELEASE_ALERTS_DOC_KEY);

    cloudUnsub = onSnapshot(
      ref,
      (snap) => {
        if (activeAccountUid !== accountUid) return;
        const fromCache = Boolean(snap.metadata?.fromCache);
        if (!cloudInitialDone && fromCache && !snap.exists() && navigator.onLine !== false) {
          return;
        }
        const raw = snap.exists() ? (snap.data() as { value?: ReleaseAlertsState; deviceId?: string } | undefined) : undefined;
        const remoteVal = raw?.value && typeof raw.value === 'object' ? raw.value : null;
        const remoteCanon = remoteVal ? JSON.stringify(stripUndefinedDeep(remoteVal)) : '';

        if (cloudInitialDone && raw?.deviceId === localDeviceId && remoteCanon === lastRemoteJson) {
          return;
        }
        cloudInitialDone = true;
        if (remoteCanon) lastRemoteJson = remoteCanon;

        const merged = mergeReleaseAlertsState(alertState, remoteVal, Date.now());
        const mergedCanon = JSON.stringify(stripUndefinedDeep(merged));
        const localCanon = JSON.stringify(stripUndefinedDeep(alertState));

        if (mergedCanon !== localCanon) {
          alertState = merged;
          emitState({ persist: true, sync: false });
        }

        const hasData = Object.keys(merged.alerts).length > 0 || Object.keys(merged.watches).length > 0;
        if (hasData && mergedCanon !== remoteCanon) {
          scheduleCloudPush();
        }
      },
      () => {
        // Offline or permission hiccup: stay functional locally
      },
    );
  } catch { /* ignore */ }
}

// ---------- runtime watcher lifecycle ----------

let watcherStarted = false;
let periodicTimer: ReturnType<typeof setInterval> | undefined;
let startupTimer: ReturnType<typeof setTimeout> | undefined;
let inflightCheck: Promise<ReleaseAlert[]> | null = null;
let lastManualAt = 0;
const cleanupFns: Array<() => void> = [];

/** True when a released movie is within the cinema window (or lacks an exact date but is from the current/recent year). */
export function isMovieInCinemaWindow(
  opts: { releaseDate?: string; released?: string; year?: string },
  now = new Date(),
): boolean {
  const today = toDateKey(now);
  const rel = normalizeAirDate(opts.releaseDate || opts.released);
  if (rel) {
    if (rel > today) return false;
    const daysSince = (Date.parse(today + 'T12:00:00Z') - Date.parse(rel + 'T12:00:00Z')) / 86_400_000;
    return daysSince >= 0 && daysSince <= MOVIE_CINEMA_WINDOW_DAYS;
  }
  const yearNum = opts.year ? Number(opts.year.slice(0, 4)) : NaN;
  if (!Number.isFinite(yearNum) || yearNum > now.getFullYear()) return false;
  return yearNum === now.getFullYear() || (yearNum === now.getFullYear() - 1 && now.getMonth() < 4);
}

/** True when Detail should run a background quality-gate probe for this title. */
export function shouldProbeMovieQualityGate(opts: {
  type: Kind;
  releaseDate?: string;
  released?: string;
  year?: string;
  upcoming?: boolean;
  cachedGate: QualityGateCache | null;
  now?: number;
}): boolean {
  if (opts.type !== 'movie' || opts.upcoming) return false;
  const nowMs = opts.now ?? Date.now();
  if (isQualityGateFresh(opts.cachedGate, nowMs)) return false;
  return isMovieInCinemaWindow(
    { releaseDate: opts.releaseDate, released: opts.released, year: opts.year },
    new Date(nowMs),
  );
}

const inflightQualityProbes = new Map<string, Promise<ReturnType<typeof qualityGateDecision> | null>>();

/** Fetches streams using releaseWatch's browser addon path, runs qualityGateDecision, and caches the gate. */
export async function fetchBrowserStreams(
  type: Kind,
  videoId: string,
  ctx: { originalLang?: string; anime?: boolean; imdbId?: string },
): Promise<StreamInfo[]> {
  const { getStreams } = await import('../api/addons');
  const res = await getStreams(type, videoId, ctx);
  // a source that did not answer says nothing about the film
  if (res.failed && !res.streams.length) throw new Error('sources did not answer');
  return res.streams || [];
}

/** Background CAM/TS check for Detail: fetches streams, runs qualityGateDecision, and persists the cached gate. */
export function probeMovieQualityGate(
  opts: {
    videoId: string;
    title: string;
    releaseDate?: string;
    digitalDate?: string;
    originalLang?: string;
    anime?: boolean;
    imdbId?: string;
    tv?: boolean;
  },
  deps?: {
    fetchStreams?: typeof fetchBrowserStreams;
    writeGate?: typeof cacheQualityGate;
  },
): Promise<ReturnType<typeof qualityGateDecision> | null> {
  const key = `${opts.videoId}|${opts.tv ? 1 : 0}`;
  const existing = !deps ? inflightQualityProbes.get(key) : undefined;
  if (existing) return existing;

  const fetchFn = deps?.fetchStreams ?? fetchBrowserStreams;
  const writeFn = deps?.writeGate ?? cacheQualityGate;

  const task = (async () => {
    try {
      const streams = await fetchFn('movie', opts.videoId, {
        originalLang: opts.originalLang,
        anime: opts.anime,
        imdbId: opts.imdbId,
      });
      const ranked = rankStreams(streams, {
        releaseDate: opts.releaseDate,
        title: opts.title,
        anime: opts.anime,
        tv: opts.tv,
      });
      const decision = qualityGateDecision(ranked, opts.title, streams, opts.releaseDate, opts.digitalDate);
      writeFn('movie', opts.videoId, decision);
      return decision;
    } catch {
      return null;
    }
  })();

  if (!deps) {
    inflightQualityProbes.set(key, task);
    void task.finally(() => {
      if (inflightQualityProbes.get(key) === task) inflightQualityProbes.delete(key);
    });
  }
  return task;
}

async function buildBrowserDeps(): Promise<ReleaseCheckDeps> {
  const [{ getState }, { fetchMyListCardData }, { getMeta }] = await Promise.all([
    import('../store'),
    import('./newEpisodeFetch'),
    import('../api/meta'),
  ]);
  return {
    getMyList: () => getState().myList,
    getHistory: () => getState().history,
    getLang: () => getState().settings.lang,
    getTmdbKey: () => getState().settings.tmdbKey || '',
    fetchStreams: fetchBrowserStreams,
    fetchSeriesInfo: async (item, lang, tmdbKey) => {
      const data = await fetchMyListCardData(item, lang, tmdbKey);
      if (!data) return null;
      return {
        imdbId: data.imdbId,
        airInfo: data.airInfo,
        name: data.name,
        background: data.background,
      };
    },
    fetchMovieMeta: async (item) => {
      const m = await getMeta('movie', item.id);
      if (!m) return null;
      return {
        imdbId: m.imdbId,
        releaseDate: m.releaseDate || m.released,
        digitalDate: m.digitalDate,
        originalLanguage: m.originalLanguage,
        anime: m.anime,
        background: m.background,
        name: m.name,
      };
    },
  };
}

/** Triggers a release & new-episode check pass. Safe to call on startup, periodically, on board open, or manually. */
export async function checkReleaseAlertsNow(opts: {
  reason?: 'startup' | 'periodic' | 'board_open' | 'manual';
  force?: boolean;
} = {}): Promise<ReleaseAlert[]> {
  if (typeof window === 'undefined') return [];
  if (navigator.onLine === false) return [];

  const reason = opts.reason ?? 'manual';
  const now = Date.now();
  if (reason === 'manual' && !opts.force && now - lastManualAt < MANUAL_REFRESH_COOLDOWN_MS) {
    return [];
  }
  if (reason === 'manual') lastManualAt = now;

  if (inflightCheck) return inflightCheck;

  const cooldownMs =
    opts.force || reason === 'manual'
      ? 0
      : reason === 'board_open'
        ? BOARD_OPEN_COOLDOWN_MS
        : AUTO_ITEM_COOLDOWN_MS;

  checking = true;
  emitState({ persist: false, sync: false });

  const run = (async (): Promise<ReleaseAlert[]> => {
    try {
      const deps = await buildBrowserDeps();
      const res = await runReleaseCheckSweep(alertState, deps, { cooldownMs });
      if (res.changed) {
        alertState = res.nextState;
        emitState({ persist: true, sync: true });
      }
      if (res.newAlerts.length > 0) {
        const lang = deps.getLang();
        for (const a of res.newAlerts) {
          void deliverSystemNotification(a, lang);
        }
      }
      return res.newAlerts;
    } catch {
      return [];
    } finally {
      checking = false;
      emitState({ persist: false, sync: false });
    }
  })();

  inflightCheck = run.finally(() => { inflightCheck = null; });
  return inflightCheck;
}

/** Starts the singleton watcher (idempotent; mounted automatically by <NotificationsBell />). */
export function startReleaseWatcher(): void {
  if (watcherStarted || typeof window === 'undefined') return;
  watcherStarted = true;

  // 1. Sync watch list with store + react to My List changes
  void import('../store').then(({ getState, onStoreChange }) => {
    if (!watcherStarted) return;
    const syncNow = () => {
      const s = getState();
      const res = syncWatchesWithMyList(alertState, { myList: s.myList, history: s.history });
      if (res.changed) {
        alertState = res.state;
        emitState({ persist: true, sync: true });
      }
    };
    syncNow();
    const unsubStore = onStoreChange((prev, next) => {
      if (prev.myList !== next.myList || prev.history !== next.history) {
        syncNow();
      }
    });
    cleanupFns.push(unsubStore);
  }).catch(() => { /* ignore */ });

  // 2. Wire Firestore account sync (same state subcollection as My List; clears local cache on explicit sign-out)
  void import('../api/firebase').then(({ getAccountState, onAccountChange, onBeforeSignOut }) => {
    if (!watcherStarted) return;
    const handleAcct = (acct: { status: string; accountUid: string | null }) => {
      if (acct.status === 'signedIn' && acct.accountUid) {
        void attachCloudSync(acct.accountUid);
      } else if (acct.status === 'signedOut') {
        const wasSignedIn = activeAccountUid !== null;
        detachCloudSync();
        if (wasSignedIn) {
          // Signed-out = guest: wipe local account alerts without touching the cloud
          alertState = emptyReleaseAlertsState();
          try { localStorage.removeItem(RELEASE_ALERTS_STORAGE_KEY); } catch { /* ignore */ }
          emitState({ persist: false, sync: false });
        }
      }
    };
    const unsubAcct = onAccountChange(handleAcct);
    const unsubSignOut = onBeforeSignOut(() => flushCloudSync());
    cleanupFns.push(unsubAcct, unsubSignOut);
    handleAcct(getAccountState());
  }).catch(() => { /* ignore */ });

  // 3. Startup check (delayed so initial UI / Hero loads first) + periodic 3h sweep
  startupTimer = setTimeout(() => {
    startupTimer = undefined;
    void checkReleaseAlertsNow({ reason: 'startup' });
  }, STARTUP_DELAY_MS);

  periodicTimer = setInterval(() => {
    void checkReleaseAlertsNow({ reason: 'periodic' });
  }, CHECK_INTERVAL_MS);

  // 4. Flush sync on hide/pagehide and wake up sweep on return/reconnect when stale
  const onVis = () => {
    if (document.visibilityState === 'hidden') {
      void flushCloudSync();
    } else if (Date.now() - alertState.lastSweepAt >= CHECK_INTERVAL_MS) {
      void checkReleaseAlertsNow({ reason: 'periodic' });
    }
  };
  const onPageHide = () => { void flushCloudSync(); };
  const onOnline = () => {
    void flushCloudSync();
    if (Date.now() - alertState.lastSweepAt >= CHECK_INTERVAL_MS) {
      void checkReleaseAlertsNow({ reason: 'periodic' });
    }
  };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('online', onOnline);
  cleanupFns.push(
    () => document.removeEventListener('visibilitychange', onVis),
    () => window.removeEventListener('pagehide', onPageHide),
    () => window.removeEventListener('online', onOnline),
  );
}

/** Stops background timers and listeners (useful for teardown/tests). */
export function stopReleaseWatcher(): void {
  watcherStarted = false;
  clearTimeout(startupTimer);
  startupTimer = undefined;
  clearInterval(periodicTimer);
  periodicTimer = undefined;
  detachCloudSync();
  while (cleanupFns.length) {
    const fn = cleanupFns.pop();
    try { fn?.(); } catch { /* ignore */ }
  }
}
