// Pure account-sync logic: storage key classification, Firestore payload sanitization,
// conflict-free per-item / per-field merging, device pairing helpers, and offline QR encoding.
// Zero Firebase SDK or DOM dependencies so unit tests run directly in Node.
import type {
  AppState,
  EpisodeProgress,
  HistoryEntry,
  Item,
  ProfileData,
  ProfileMeta,
  Rating,
  SeriesPrefs,
  Settings,
  WatchLogEntry,
} from '../types.ts';

// ---------- 1. Storage key classification ----------

export type StorageKeyCategory = 'sync' | 'local';

export interface StorageKeySpec {
  key: string;
  category: StorageKeyCategory;
  docKey?: string;
  reason: string;
}

/** Complete classification of every localStorage key used across src/. */
export const STORAGE_KEY_REGISTRY: readonly StorageKeySpec[] = [
  // Synced user data
  { key: 'marquee-state', category: 'sync', docKey: 'settings+collections', reason: 'Main AppState (settings, addons, keys, RD key, profiles, list, history, diary, ratings, items, seriesPrefs)' },
  { key: 'marquee-watched-ranges', category: 'sync', docKey: 'watchedRanges', reason: 'Multi-session played intervals per video' },
  { key: 'marquee-series-audio', category: 'sync', docKey: 'seriesPrefs', reason: 'Per-series chosen audio language' },
  { key: 'marquee-sub-pos', category: 'sync', docKey: 'subPos', reason: 'Global subtitle vertical position' },
  { key: 'marquee-vol', category: 'sync', docKey: 'volume', reason: 'Player volume preference' },
  { key: 'marquee-discover-v1', category: 'sync', docKey: 'discover', reason: 'Discover catalog/type/genre/year selection' },
  { key: 'marquee-stremio-sync-meta', category: 'sync', docKey: 'stremioMeta', reason: 'Stremio two-way sync item timestamps' },
  { key: 'marquee-stremio-synced-likes', category: 'sync', docKey: 'stremioMeta', reason: 'Stremio synced likes baseline' },

  // Local caches & device-only state (never synced)
  { key: 'marquee-index', category: 'local', reason: 'Fuzzy search index cache (rebuilt locally)' },
  { key: 'marquee-recent-searches', category: 'local', reason: 'Recent search queries (device-local)' },
  { key: 'marquee-bad-streams', category: 'local', reason: 'Device-specific failed stream demotions' },
  { key: 'marquee-stremio-remote-addons', category: 'local', reason: 'Cached raw Stremio manifests (refetched automatically)' },
  { key: 'marquee-stremio-welcome-dismissed', category: 'local', reason: 'Device-local Stremio welcome dismissal' },
  { key: 'marquee-last-build', category: 'local', reason: 'Device bundle update toast tracker' },
  { key: 'marquee-tv', category: 'local', reason: 'Device-specific TV navigation override' },
  { key: 'marquee-torrent-progress', category: 'local', reason: 'PC-only WebTorrent resume state' },
  { key: 'marquee-torrent-sources', category: 'local', reason: 'PC-only WebTorrent magnet/file cache' },
  { key: 'marquee-recent-torrents', category: 'local', reason: 'PC-only WebTorrent recent items' },
];

const EXACT_SYNC_KEYS = new Set(
  STORAGE_KEY_REGISTRY.filter((s) => s.category === 'sync').map((s) => s.key),
);
const EXACT_LOCAL_KEYS = new Set(
  STORAGE_KEY_REGISTRY.filter((s) => s.category === 'local').map((s) => s.key),
);

/**
 * Classifies any localStorage key into 'sync' (follows the user across devices)
 * or 'local' (caches, device-only flags, session/account bookkeeping).
 */
export function classifyStorageKey(key: string): StorageKeyCategory {
  if (!key || typeof key !== 'string') return 'local';
  if (EXACT_SYNC_KEYS.has(key)) return 'sync';
  if (EXACT_LOCAL_KEYS.has(key)) return 'local';
  if (key.startsWith('marquee-sync-')) return 'sync';
  // Explicit local/cache prefixes: backend core caches, firebase/account bookkeeping, caches
  if (
    key.startsWith('marquee-core-') ||
    key.startsWith('marquee-account-') ||
    key.startsWith('firebase:') ||
    key.endsWith('-cache') ||
    key === 'he-cache' ||
    key === 'he-posters' ||
    key === 'ratings-cache' ||
    key === 'tmdb-imdb' ||
    key === 'franchise' ||
    key === 'seasons'
  ) {
    return 'local';
  }
  return 'local';
}

export function isSyncedStorageKey(key: string): boolean {
  return classifyStorageKey(key) === 'sync';
}

// ---------- 2. Firestore payload sanitization & codecs ----------

/** Recursively strips `undefined`, `NaN`, and `Infinity` so Firestore setDoc never rejects payloads. */
export function stripUndefined<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') return (Number.isFinite(value) ? value : 0) as unknown as T;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const el of value) {
      if (el !== undefined) out.push(stripUndefined(el));
    }
    return out as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = stripUndefined(v);
  }
  return out as T;
}

export interface RangeSpan {
  s: number;
  e: number;
}

export interface SyncedWatchedRangesEntry {
  ranges: RangeSpan[];
  updatedAt: number;
}

export type SyncedWatchedRangesMap = Record<string, SyncedWatchedRangesEntry>;

/** Merge overlapping/adjacent [start, end] playback intervals (pure duplicate of store helper). */
export function mergeRangePairs(
  ...inputs: Array<Array<[number, number]> | RangeSpan[] | null | undefined>
): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  for (const list of inputs) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry) continue;
      let s: number;
      let e: number;
      if (Array.isArray(entry)) {
        s = Math.max(0, Number(entry[0]));
        e = Number(entry[1]);
      } else {
        s = Math.max(0, Number(entry.s));
        e = Number(entry.e);
      }
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) raw.push([s, e]);
    }
  }
  if (!raw.length) return [];
  raw.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[raw[0][0], raw[0][1]]];
  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    if (raw[i][0] <= prev[1] + 0.5) prev[1] = Math.max(prev[1], raw[i][1]);
    else out.push([raw[i][0], raw[i][1]]);
  }
  return out;
}

/** Encodes nested `[start, end][]` tuples into Firestore-safe `{ s, e }[]` objects (no nested arrays). */
export function encodeWatchedRanges(
  raw: Record<string, Array<[number, number]>>,
  prev: SyncedWatchedRangesMap = {},
  now = Date.now(),
): SyncedWatchedRangesMap {
  const out: SyncedWatchedRangesMap = {};
  for (const [vid, pairs] of Object.entries(raw || {})) {
    const merged = mergeRangePairs(pairs);
    if (!merged.length) continue;
    const spans: RangeSpan[] = merged.map(([s, e]) => ({ s: Math.round(s * 10) / 10, e: Math.round(e * 10) / 10 }));
    const old = prev[vid];
    const unchanged = old && JSON.stringify(old.ranges) === JSON.stringify(spans);
    out[vid] = { ranges: spans, updatedAt: unchanged ? old.updatedAt : now };
  }
  return out;
}

export function decodeWatchedRanges(synced: SyncedWatchedRangesMap): Record<string, Array<[number, number]>> {
  const out: Record<string, Array<[number, number]>> = {};
  for (const [vid, entry] of Object.entries(synced || {})) {
    if (!entry || !Array.isArray(entry.ranges)) continue;
    const pairs = mergeRangePairs(entry.ranges);
    if (pairs.length) out[vid] = pairs;
  }
  return out;
}

// ---------- 3. Ledger & Synced Document Types ----------

export interface SyncDocEnvelope<T = unknown> {
  value: T;
  updatedAt: number;
  deviceId: string;
}

export interface MyListLedgerEntry {
  item?: Item;
  deleted?: boolean;
  updatedAt: number;
  order?: number;
}
export type MyListLedger = Record<string, MyListLedgerEntry>;

export interface WatchLogLedgerEntry {
  entry?: WatchLogEntry;
  deleted?: boolean;
  updatedAt: number;
}
export type WatchLogLedger = Record<string, WatchLogLedgerEntry>;

export interface RatingLedgerEntry {
  value: Rating | null;
  updatedAt: number;
}
export type RatingsLedger = Record<string, RatingLedgerEntry>;

export interface SeriesPrefLedgerEntry {
  pref?: SeriesPrefs;
  audioLang?: string;
  updatedAt: number;
}
export type SeriesPrefsLedger = Record<string, SeriesPrefLedgerEntry>;

export interface ProfileLedgerEntry {
  meta?: ProfileMeta;
  deleted?: boolean;
  updatedAt: number;
  order?: number;
}
export type ProfilesLedger = Record<string, ProfileLedgerEntry>;

export interface SettingsLedger {
  settings: Settings;
  fieldTimes: Record<string, number>;
}

export interface HistoryLedger {
  entries: Record<string, HistoryEntry>;
  clearedAt: number;
  deletedVideos?: Record<string, number>;
}

export interface SubSyncEntry {
  offset: number;
  updatedAt: number;
}
export type SubSyncMap = Record<string, SubSyncEntry>;

export interface DiscoverSelectionLike {
  type: string;
  catalog: string;
  genre: string;
  year: string;
}

export interface StremioMetaSnapshot {
  syncMeta: Record<string, { mtime: number; [k: string]: unknown }>;
  syncedLikes: Record<string, 1 | 2>;
  updatedAt: number;
}

export interface SyncedProfileBlob {
  myList: MyListLedger;
  history: HistoryLedger;
  watchLog: WatchLogLedger;
  ratings: RatingsLedger;
  items: Record<string, Item>;
  seriesPrefs: SeriesPrefsLedger;
  prefs: Partial<Settings>;
  prefsUpdatedAt: number;
}

// ---------- 4. Per-item & per-field merge functions ----------

const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_OPENSUBTITLES = 'https://opensubtitles-v3.strem.io/manifest.json';

export function watchLogKey(e: Pick<WatchLogEntry, 'videoId' | 'date'>): string {
  return `${e.videoId}|${e.date}`;
}

export function compactItem(item: Item): Item {
  const {
    id, type, name, originalName, poster, background, year, genres,
    imdbRating, imdbId, tmdbId, cast, director, country, anime, logo, heArticle,
  } = item;
  return stripUndefined({
    id, type, name, originalName, poster, background, year, genres,
    imdbRating, imdbId, tmdbId, cast: cast?.slice(0, 6), director, country, anime, logo, heArticle,
  });
}

/** Merge two Item snapshots, keeping richer metadata (poster/background/imdbId/genres) without losing fields. */
export function mergeItemMetadata(a: Item | undefined, b: Item | undefined, preferB = false): Item {
  if (!a) return compactItem(b!);
  if (!b) return compactItem(a);
  const primary = preferB ? b : a;
  const secondary = preferB ? a : b;
  return compactItem({
    ...secondary,
    ...primary,
    name: primary.name || secondary.name,
    originalName: primary.originalName || secondary.originalName,
    poster: primary.poster || secondary.poster,
    background: primary.background || secondary.background,
    logo: primary.logo || secondary.logo,
    year: primary.year || secondary.year,
    imdbRating: primary.imdbRating ?? secondary.imdbRating,
    imdbId: primary.imdbId || secondary.imdbId,
    tmdbId: primary.tmdbId ?? secondary.tmdbId,
    genres: primary.genres?.length ? primary.genres : secondary.genres,
    cast: primary.cast?.length ? primary.cast : secondary.cast,
    director: primary.director?.length ? primary.director : secondary.director,
    country: primary.country || secondary.country,
    anime: primary.anime ?? secondary.anime,
    heArticle: primary.heArticle !== undefined ? primary.heArticle : secondary.heArticle,
  });
}

/** Checks if a settings field is still at its blank/factory default (so first sign-in never overwrites cloud). */
export function isDefaultSettingValue(key: string, value: unknown, defaults?: Partial<Settings>): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (key === 'addons') {
    if (!Array.isArray(value)) return true;
    return value.length === 0 || (value.length === 1 && value[0] === DEFAULT_OPENSUBTITLES);
  }
  if (key === 'spotlightCatalogs') return !Array.isArray(value) || value.length === 0;
  if (key === 'stremio') return !value;
  if (defaults && key in defaults) {
    return (defaults as Record<string, unknown>)[key] === value;
  }
  return false;
}

/**
 * Per-field Settings merge by fieldUpdatedAt.
 * On first sign-in (`initialMerge: true`), untouched/default local fields yield to non-default remote fields.
 */
export function mergeSettingsLedger(
  local: SettingsLedger | null,
  remote: SettingsLedger | null,
  defaults: Settings,
  opts: { initialMerge?: boolean; localDocAt?: number; remoteDocAt?: number } = {},
): SettingsLedger {
  if (!local && !remote) return { settings: { ...defaults }, fieldTimes: {} };
  if (!local) return { settings: { ...defaults, ...remote!.settings }, fieldTimes: { ...remote!.fieldTimes } };
  if (!remote) return { settings: { ...defaults, ...local.settings }, fieldTimes: { ...local.fieldTimes } };

  const merged: Record<string, unknown> = { ...defaults };
  const fieldTimes: Record<string, number> = {};
  const keys = new Set<string>([
    ...Object.keys(defaults),
    ...Object.keys(local.settings || {}),
    ...Object.keys(remote.settings || {}),
  ]);

  const lFallback = opts.localDocAt || 0;
  const rFallback = opts.remoteDocAt || 0;

  for (const k of keys) {
    const lVal = (local.settings as any)[k];
    const rVal = (remote.settings as any)[k];
    const lAt = local.fieldTimes?.[k] ?? (lVal !== undefined ? lFallback : 0);
    const rAt = remote.fieldTimes?.[k] ?? (rVal !== undefined ? rFallback : 0);

    if (opts.initialMerge) {
      const lDef = isDefaultSettingValue(k, lVal, defaults);
      const rDef = isDefaultSettingValue(k, rVal, defaults);
      if (lDef && !rDef) {
        merged[k] = rVal;
        fieldTimes[k] = Math.max(rAt, 1);
        continue;
      }
      if (!lDef && rDef) {
        merged[k] = lVal;
        fieldTimes[k] = Math.max(lAt, 1);
        continue;
      }
      // Special case: addons union on first sign-in if both devices installed custom addons
      if (k === 'addons' && Array.isArray(lVal) && Array.isArray(rVal) && !lDef && !rDef) {
        const base = rAt >= lAt ? rVal : lVal;
        const extra = rAt >= lAt ? lVal : rVal;
        const combined = [...base];
        for (const u of extra) if (u && !combined.includes(u)) combined.push(u);
        merged[k] = combined;
        fieldTimes[k] = Math.max(lAt, rAt, 1);
        continue;
      }
    }

    if (rAt > lAt) {
      merged[k] = rVal !== undefined ? rVal : (defaults as any)[k];
      fieldTimes[k] = rAt;
    } else if (lAt > rAt) {
      merged[k] = lVal !== undefined ? lVal : (defaults as any)[k];
      fieldTimes[k] = lAt;
    } else {
      // Equal timestamps: prefer remote if defined (and non-default over default)
      if (rVal !== undefined && (!isDefaultSettingValue(k, rVal, defaults) || isDefaultSettingValue(k, lVal, defaults))) {
        merged[k] = rVal;
      } else if (lVal !== undefined) {
        merged[k] = lVal;
      }
      fieldTimes[k] = Math.max(lAt, rAt);
    }
  }

  return { settings: merged as unknown as Settings, fieldTimes };
}

/** Merge My List ledgers per item ID by updatedAt, keeping tombstones for deletions. */
export function mergeMyListLedger(
  local: MyListLedger | null,
  remote: MyListLedger | null,
  now = Date.now(),
): MyListLedger {
  const out: MyListLedger = {};
  const ids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const id of ids) {
    const l = local?.[id];
    const r = remote?.[id];
    let pick: MyListLedgerEntry;
    if (!l) {
      pick = { ...r! };
    } else if (!r) {
      pick = { ...l };
    } else if (r.updatedAt > l.updatedAt) {
      pick = { ...r, item: r.deleted ? undefined : mergeItemMetadata(l.item, r.item, true) };
    } else if (l.updatedAt > r.updatedAt) {
      pick = { ...l, item: l.deleted ? undefined : mergeItemMetadata(l.item, r.item, false) };
    } else {
      // Tie: non-deleted wins so concurrent add beats concurrent stale delete
      const deleted = Boolean(l.deleted && r.deleted);
      pick = {
        deleted,
        updatedAt: l.updatedAt,
        order: Math.max(l.order || 0, r.order || 0) || l.updatedAt,
        item: deleted ? undefined : mergeItemMetadata(l.item, r.item, true),
      };
    }
    if (pick.deleted && now - pick.updatedAt > TOMBSTONE_TTL_MS) continue;
    if (pick.item) pick.item = compactItem(pick.item);
    out[id] = stripUndefined(pick);
  }
  return out;
}

export function myListFromLedger(ledger: MyListLedger): Item[] {
  return Object.values(ledger)
    .filter((e): e is MyListLedgerEntry & { item: Item } => !e.deleted && !!e.item)
    .sort((a, b) => (b.order ?? b.updatedAt) - (a.order ?? a.updatedAt))
    .map((e) => e.item);
}

/** Merge per-episode progress maps for one title. */
export function mergeEpisodeVideos(
  local: Record<string, EpisodeProgress> | undefined,
  remote: Record<string, EpisodeProgress> | undefined,
  deletedVideos: Record<string, number> = {},
  clearedAt = 0,
): Record<string, EpisodeProgress> {
  const out: Record<string, EpisodeProgress> = {};
  const vids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const vid of vids) {
    const l = local?.[vid];
    const r = remote?.[vid];
    const delAt = Math.max(clearedAt, deletedVideos[vid] || 0);
    let pick: EpisodeProgress | undefined;
    if (!l) pick = r;
    else if (!r) pick = l;
    else if (r.updatedAt > l.updatedAt) pick = { ...r, finished: r.finished || (r.updatedAt === l.updatedAt && l.finished) };
    else if (l.updatedAt > r.updatedAt) pick = { ...l };
    else {
      pick = {
        position: Math.max(l.position, r.position),
        duration: Math.max(l.duration, r.duration),
        finished: l.finished || r.finished,
        updatedAt: Math.max(l.updatedAt, r.updatedAt),
      };
    }
    if (!pick) continue;
    if (delAt > 0 && pick.updatedAt <= delAt) continue;
    out[vid] = stripUndefined({ ...pick });
  }
  return out;
}

/** Merge History ledgers per title AND per episode by updatedAt, respecting clearHistory timestamps. */
export function mergeHistoryLedger(
  local: HistoryLedger | null,
  remote: HistoryLedger | null,
  now = Date.now(),
): HistoryLedger {
  const clearedAt = Math.max(local?.clearedAt || 0, remote?.clearedAt || 0);
  const deletedVideos: Record<string, number> = {};
  for (const src of [local?.deletedVideos, remote?.deletedVideos]) {
    if (!src) continue;
    for (const [vid, at] of Object.entries(src)) {
      if (now - at > TOMBSTONE_TTL_MS) continue;
      deletedVideos[vid] = Math.max(deletedVideos[vid] || 0, at);
    }
  }

  const entries: Record<string, HistoryEntry> = {};
  const ids = new Set<string>([
    ...Object.keys(local?.entries || {}),
    ...Object.keys(remote?.entries || {}),
  ]);

  for (const id of ids) {
    const l = local?.entries?.[id];
    const r = remote?.entries?.[id];
    const videos = mergeEpisodeVideos(l?.videos, r?.videos, deletedVideos, clearedAt);

    const lValid = l && (clearedAt <= 0 || l.updatedAt > clearedAt);
    const rValid = r && (clearedAt <= 0 || r.updatedAt > clearedAt);
    if (!lValid && !rValid) continue;

    let winner: HistoryEntry;
    let preferRemote: boolean;
    if (!lValid) {
      winner = r!;
      preferRemote = true;
    } else if (!rValid) {
      winner = l!;
      preferRemote = false;
    } else if (r!.updatedAt > l!.updatedAt) {
      winner = r!;
      preferRemote = true;
    } else if (l!.updatedAt > r!.updatedAt) {
      winner = l!;
      preferRemote = false;
    } else {
      preferRemote = r!.position >= l!.position;
      winner = preferRemote ? r! : l!;
    }

    const other = preferRemote ? l : r;
    const item = mergeItemMetadata(l?.item, r?.item, preferRemote);
    const epThumb = winner.epThumb || (winner.lastVideoId === other?.lastVideoId ? other?.epThumb : undefined);
    const epTitle = winner.epTitle || (winner.lastVideoId === other?.lastVideoId ? other?.epTitle : undefined);

    entries[id] = stripUndefined({
      ...winner,
      item,
      epThumb,
      epTitle,
      videos,
    });
  }

  return { entries, clearedAt, deletedVideos };
}

/** Merge Diary (watchLog) ledgers per `${videoId}|${date}` key. */
export function mergeWatchLogLedger(
  local: WatchLogLedger | null,
  remote: WatchLogLedger | null,
  clearedAt = 0,
  now = Date.now(),
): WatchLogLedger {
  const out: WatchLogLedger = {};
  const keys = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const k of keys) {
    const l = local?.[k];
    const r = remote?.[k];
    let pick: WatchLogLedgerEntry;
    if (!l) pick = { ...r! };
    else if (!r) pick = { ...l };
    else if (r.updatedAt > l.updatedAt) pick = { ...r };
    else if (l.updatedAt > r.updatedAt) pick = { ...l };
    else pick = r.deleted && !l.deleted ? { ...l } : { ...r };

    if (!pick.deleted && clearedAt > 0 && pick.updatedAt <= clearedAt) continue;
    if (pick.deleted && now - pick.updatedAt > TOMBSTONE_TTL_MS) continue;
    out[k] = stripUndefined(pick);
  }
  return out;
}

export function watchLogFromLedger(ledger: WatchLogLedger): WatchLogEntry[] {
  return Object.values(ledger)
    .filter((e): e is WatchLogLedgerEntry & { entry: WatchLogEntry } => !e.deleted && !!e.entry)
    .map((e) => e.entry)
    .sort((a, b) => a.at - b.at);
}

/** Merge Ratings ledgers per title ID by updatedAt, keeping null tombstones for cleared ratings. */
export function mergeRatingsLedger(
  local: RatingsLedger | null,
  remote: RatingsLedger | null,
  now = Date.now(),
): RatingsLedger {
  const out: RatingsLedger = {};
  const ids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const id of ids) {
    const l = local?.[id];
    const r = remote?.[id];
    let pick: RatingLedgerEntry;
    if (!l) pick = { ...r! };
    else if (!r) pick = { ...l };
    else if (r.updatedAt > l.updatedAt) pick = { ...r };
    else if (l.updatedAt > r.updatedAt) pick = { ...l };
    else pick = r.value !== null ? { ...r } : { ...l };

    if (pick.value === null && now - pick.updatedAt > TOMBSTONE_TTL_MS) continue;
    out[id] = pick;
  }
  return out;
}

export function ratingsFromLedger(ledger: RatingsLedger): Record<string, Rating> {
  const out: Record<string, Rating> = {};
  for (const [id, e] of Object.entries(ledger)) {
    if (e.value === -1 || e.value === 1 || e.value === 2) out[id] = e.value;
  }
  return out;
}

/** Union of item snapshots keyed by item ID, keeping richer metadata. */
export function mergeItemsMap(
  local: Record<string, Item> | null,
  remote: Record<string, Item> | null,
): Record<string, Item> {
  const out: Record<string, Item> = {};
  const ids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const id of ids) {
    out[id] = mergeItemMetadata(local?.[id], remote?.[id], true);
  }
  return out;
}

/** Per-series merge unifying store `seriesPrefs` and `marquee-series-audio`. */
export function mergeSeriesPrefsLedger(
  local: SeriesPrefsLedger | null,
  remote: SeriesPrefsLedger | null,
): SeriesPrefsLedger {
  const out: SeriesPrefsLedger = {};
  const ids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const id of ids) {
    const l = local?.[id];
    const r = remote?.[id];
    if (!l) { out[id] = stripUndefined({ ...r! }); continue; }
    if (!r) { out[id] = stripUndefined({ ...l }); continue; }
    const preferRemote = r.updatedAt >= l.updatedAt;
    const primary = preferRemote ? r : l;
    const secondary = preferRemote ? l : r;
    const mergedSubs = (primary.pref?.subs || secondary.pref?.subs)
      ? { ...(secondary.pref?.subs || {}), ...(primary.pref?.subs || {}) }
      : undefined;
    const audio = primary.pref?.audio ?? secondary.pref?.audio;
    const audioLang = primary.audioLang || secondary.audioLang || audio;
    const pref: SeriesPrefs | undefined = (audio || mergedSubs) ? stripUndefined({ audio, subs: mergedSubs }) : undefined;
    out[id] = stripUndefined({
      pref,
      audioLang,
      updatedAt: Math.max(l.updatedAt, r.updatedAt),
    });
  }
  return out;
}

export function seriesPrefsFromLedger(ledger: SeriesPrefsLedger): {
  seriesPrefs: Record<string, SeriesPrefs>;
  seriesAudio: Record<string, string>;
} {
  const seriesPrefs: Record<string, SeriesPrefs> = {};
  const seriesAudio: Record<string, string> = {};
  for (const [id, entry] of Object.entries(ledger)) {
    if (entry.pref && (entry.pref.audio || entry.pref.subs)) seriesPrefs[id] = entry.pref;
    if (entry.audioLang) seriesAudio[id] = entry.audioLang;
    else if (entry.pref?.audio) seriesAudio[id] = entry.pref.audio;
  }
  return { seriesPrefs, seriesAudio };
}

/** Interval-union merge for per-video played ranges (respects historyClearedAt, capped at 200 videos). */
export function mergeWatchedRanges(
  local: SyncedWatchedRangesMap | null,
  remote: SyncedWatchedRangesMap | null,
  clearedAt = 0,
): SyncedWatchedRangesMap {
  const combined: Array<[string, SyncedWatchedRangesEntry]> = [];
  const vids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const vid of vids) {
    const l = local?.[vid];
    const r = remote?.[vid];
    const lKeep = l && (clearedAt <= 0 || l.updatedAt > clearedAt) ? l : undefined;
    const rKeep = r && (clearedAt <= 0 || r.updatedAt > clearedAt) ? r : undefined;
    if (!lKeep && !rKeep) continue;
    const mergedPairs = mergeRangePairs(lKeep?.ranges, rKeep?.ranges);
    if (!mergedPairs.length) continue;
    combined.push([
      vid,
      {
        ranges: mergedPairs.map(([s, e]) => ({ s: Math.round(s * 10) / 10, e: Math.round(e * 10) / 10 })),
        updatedAt: Math.max(lKeep?.updatedAt || 0, rKeep?.updatedAt || 0),
      },
    ]);
  }
  combined.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out: SyncedWatchedRangesMap = {};
  for (const [vid, entry] of combined.slice(0, 200)) out[vid] = entry;
  return out;
}

/** Merge Profiles ledger per profile ID by updatedAt, always keeping at least one profile. */
export function mergeProfilesLedger(
  local: ProfilesLedger | null,
  remote: ProfilesLedger | null,
  now = Date.now(),
): ProfilesLedger {
  const out: ProfilesLedger = {};
  const ids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const id of ids) {
    const l = local?.[id];
    const r = remote?.[id];
    let pick: ProfileLedgerEntry;
    if (!l) pick = { ...r! };
    else if (!r) pick = { ...l };
    else if (r.updatedAt > l.updatedAt) pick = { ...r };
    else if (l.updatedAt > r.updatedAt) pick = { ...l };
    else pick = r.deleted && !l.deleted ? { ...l } : { ...r };

    if (pick.deleted && now - pick.updatedAt > TOMBSTONE_TTL_MS) continue;
    out[id] = stripUndefined(pick);
  }
  return out;
}

export function profilesFromLedger(ledger: ProfilesLedger, fallback: ProfileMeta[]): ProfileMeta[] {
  const list = Object.values(ledger)
    .filter((e): e is ProfileLedgerEntry & { meta: ProfileMeta } => !e.deleted && !!e.meta)
    .sort((a, b) => (a.order ?? a.updatedAt) - (b.order ?? b.updatedAt))
    .map((e) => e.meta);
  return list.length ? list : fallback;
}

/** Merge an inactive profile's ProfileData bundle. */
export function mergeProfileBlob(
  local: SyncedProfileBlob | null,
  remote: SyncedProfileBlob | null,
  now = Date.now(),
): SyncedProfileBlob {
  if (!local && !remote) {
    return {
      myList: {},
      history: { entries: {}, clearedAt: 0 },
      watchLog: {},
      ratings: {},
      items: {},
      seriesPrefs: {},
      prefs: {},
      prefsUpdatedAt: 0,
    };
  }
  if (!local) return remote!;
  if (!remote) return local;
  const history = mergeHistoryLedger(local.history, remote.history, now);
  return {
    myList: mergeMyListLedger(local.myList, remote.myList, now),
    history,
    watchLog: mergeWatchLogLedger(local.watchLog, remote.watchLog, history.clearedAt, now),
    ratings: mergeRatingsLedger(local.ratings, remote.ratings, now),
    items: mergeItemsMap(local.items, remote.items),
    seriesPrefs: mergeSeriesPrefsLedger(local.seriesPrefs, remote.seriesPrefs),
    prefs: remote.prefsUpdatedAt >= local.prefsUpdatedAt ? { ...local.prefs, ...remote.prefs } : { ...remote.prefs, ...local.prefs },
    prefsUpdatedAt: Math.max(local.prefsUpdatedAt, remote.prefsUpdatedAt),
  };
}

export function profileDataFromBlob(blob: SyncedProfileBlob): ProfileData {
  return {
    myList: myListFromLedger(blob.myList),
    history: blob.history.entries,
    watchLog: watchLogFromLedger(blob.watchLog),
    ratings: ratingsFromLedger(blob.ratings),
    items: blob.items,
    seriesPrefs: seriesPrefsFromLedger(blob.seriesPrefs).seriesPrefs,
    prefs: blob.prefs,
  };
}

/** Last-write-wins merge for simple scalar / config docs (subPos, volume, discover). */
export function mergeScalarLww<T>(
  local: { value: T; updatedAt: number } | null,
  remote: { value: T; updatedAt: number } | null,
  opts: { isLocalDefault?: boolean } = {},
): { value: T; updatedAt: number } | null {
  if (!local && !remote) return null;
  if (!local) return remote;
  if (!remote) return local;
  if (opts.isLocalDefault && remote.updatedAt > 0) return remote;
  if (remote.updatedAt > local.updatedAt) return remote;
  if (local.updatedAt > remote.updatedAt) return local;
  return remote;
}

/** Per-video subtitle sync offset merge (capped at 100 recent entries). */
export function mergeSubSyncMap(
  local: SubSyncMap | null,
  remote: SubSyncMap | null,
): SubSyncMap {
  const entries: Array<[string, SubSyncEntry]> = [];
  const vids = new Set<string>([...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const vid of vids) {
    const l = local?.[vid];
    const r = remote?.[vid];
    const pick = !l ? r! : !r ? l : r.updatedAt >= l.updatedAt ? r : l;
    if (pick && Number.isFinite(pick.offset)) entries.push([vid, pick]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out: SubSyncMap = {};
  for (const [vid, e] of entries.slice(0, 100)) out[vid] = e;
  return out;
}

/** Merge Stremio two-way sync metadata per IMDb ID by mtime. */
export function mergeStremioMeta(
  local: StremioMetaSnapshot | null,
  remote: StremioMetaSnapshot | null,
): StremioMetaSnapshot {
  if (!local && !remote) return { syncMeta: {}, syncedLikes: {}, updatedAt: 0 };
  if (!local) return remote!;
  if (!remote) return local;
  const syncMeta: Record<string, { mtime: number; [k: string]: unknown }> = {};
  const ids = new Set<string>([...Object.keys(local.syncMeta || {}), ...Object.keys(remote.syncMeta || {})]);
  for (const id of ids) {
    const l = local.syncMeta?.[id];
    const r = remote.syncMeta?.[id];
    if (!l) syncMeta[id] = { ...r! };
    else if (!r) syncMeta[id] = { ...l };
    else syncMeta[id] = (r.mtime || 0) >= (l.mtime || 0) ? { ...r } : { ...l };
  }
  const syncedLikes = remote.updatedAt >= local.updatedAt
    ? { ...(remote.syncedLikes || {}) }
    : { ...(local.syncedLikes || {}) };
  return {
    syncMeta,
    syncedLikes,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0),
  };
}

/** Helper: extracts primary profile ID and resolves a profile's data out of AppState regardless of activeProfile. */
export function primaryProfileId(state: AppState): string {
  return state.profiles[0]?.id || state.activeProfile || 'p1';
}

export function extractProfileFromAppState(state: AppState, profileId: string): ProfileData {
  if (state.activeProfile === profileId) {
    return {
      myList: state.myList,
      history: state.history,
      watchLog: state.watchLog,
      ratings: state.ratings,
      items: state.items,
      seriesPrefs: state.seriesPrefs,
      prefs: {},
    };
  }
  return state.otherProfiles[profileId] || {
    myList: [],
    history: {},
    watchLog: [],
    ratings: {},
    items: {},
    seriesPrefs: {},
    prefs: {},
  };
}

// ---------- 5. Device pairing code helpers ----------

export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIR_CODE_LENGTH = 6;
export const PAIR_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const HOSTED_WEB_APP_URL = 'https://pinkel-kinkel.github.io/marquee/';

export function generatePairCode(randomByte?: () => number): string {
  const len = PAIR_CODE_ALPHABET.length;
  let code = '';
  if (!randomByte && typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(PAIR_CODE_LENGTH);
    crypto.getRandomValues(buf);
    for (let i = 0; i < PAIR_CODE_LENGTH; i++) code += PAIR_CODE_ALPHABET[buf[i] % len];
    return code;
  }
  for (let i = 0; i < PAIR_CODE_LENGTH; i++) {
    const r = randomByte ? randomByte() : Math.floor(Math.random() * 256);
    code += PAIR_CODE_ALPHABET[Math.abs(Math.floor(r)) % len];
  }
  return code;
}

export function normalizePairCode(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/0/g, 'O')
    .replace(/1/g, 'I')
    .slice(0, PAIR_CODE_LENGTH);
}

export function isPairCodeValid(raw: string): boolean {
  const norm = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (norm.length !== PAIR_CODE_LENGTH) return false;
  for (const ch of norm) if (!PAIR_CODE_ALPHABET.includes(ch)) return false;
  return true;
}

export function isPairExpired(createdAt: number, expiresAt?: number, now = Date.now()): boolean {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return true;
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
    return now > expiresAt;
  }
  return now - createdAt > PAIR_TTL_MS;
}

export function buildPairUrl(code: string, baseUrl = HOSTED_WEB_APP_URL): string {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `${cleanBase}#/pair?code=${encodeURIComponent(norm)}`;
}

// ---------- 6. Pure ISO/IEC 18004 QR Code Matrix Generator (Byte mode, EC Level M, Versions 1..6) ----------

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  align: number[];
}

const QR_VERSIONS_M: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

export function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

/** Computes the 15-bit BCH(15,5) QR format string (masked with 0x5412). EC M = 0b00. */
export function qrFormatBitsM(mask: number): number {
  const data = (0b00 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function qrMaskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function qrPenalty(grid: boolean[][]): number {
  const n = grid.length;
  let score = 0;
  // Rule 1: 5+ same-color in row/col
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r][c]) dark++;
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/**
 * Generates an ISO/IEC 18004 QR code boolean matrix (true = dark module) for ASCII/UTF-8 text
 * up to 106 bytes using Byte mode and Error Correction Level M.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS_M.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) throw new Error(`QR payload too long (${bytes.length} bytes)`);

  // 1) Encode bit buffer: 0100 (byte mode) + 8-bit length + bytes + terminator + pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const totalDataBits = spec.dataCodewords * 8;
  const term = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    data[i] = b;
  }
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i++, p++) {
    data[i] = p % 2 === 0 ? 0xec : 0x11;
  }

  // 2) Split into blocks, compute RS EC per block, and interleave
  const blockDataLen = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }
  const codewords: number[] = [];
  for (let i = 0; i < blockDataLen; i++) for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b][i]);
  for (let i = 0; i < spec.ecPerBlock; i++) for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b][i]);

  // 3) Place function patterns on base grid
  const n = spec.size;
  const base: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    base[r][c] = dark;
    reserved[r][c] = true;
  };

  // Finder patterns + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFn(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns (skip corners overlapping finders)
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= n - 8) || (ar >= n - 8 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas + fixed dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) { reserved[8][i] = true; reserved[i][8] = true; }
  }
  for (let i = n - 8; i < n; i++) {
    reserved[8][i] = true;
    reserved[i][8] = true;
  }
  setFn(n - 8, 8, true); // dark module (4*version + 9, 8)

  // 4) Place data + EC bits in standard upward/downward 2-column zigzag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r][c]) continue;
        const bit = bitIdx < totalBits ? ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1 : false;
        bitIdx++;
        base[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // 5) Evaluate all 8 masks and pick the lowest penalty
  const writeFormat = (grid: boolean[][], mask: number) => {
    const fmt = qrFormatBitsM(mask);
    const bit = (i: number) => ((fmt >> i) & 1) === 1;
    // Copy 1 (top-left)
    for (let c = 0; c <= 5; c++) grid[8][c] = bit(14 - c);
    grid[8][7] = bit(8);
    grid[8][8] = bit(7);
    grid[7][8] = bit(6);
    for (let r = 5; r >= 0; r--) grid[r][8] = bit(r);
    // Copy 2 (bottom-left & top-right)
    for (let i = 0; i < 7; i++) grid[n - 1 - i][8] = bit(14 - i);
    for (let i = 0; i < 8; i++) grid[8][n - 8 + i] = bit(7 - i);
  };

  let bestGrid: boolean[][] | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const cand = base.map((row, r) => row.map((v, c) => (!reserved[r][c] && qrMaskBit(mask, r, c) ? !v : v)));
    writeFormat(cand, mask);
    const score = qrPenalty(cand);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = cand;
    }
  }
  return bestGrid!;
}
