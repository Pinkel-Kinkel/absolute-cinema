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
  { key: 'ac-state', category: 'sync', docKey: 'settings+collections', reason: 'Main AppState (settings, addons, keys, RD key, profiles, list, history, diary, ratings, items, seriesPrefs)' },
  { key: 'ac-watched-ranges', category: 'sync', docKey: 'watchedRanges', reason: 'Multi-session played intervals per video' },
  { key: 'ac-series-audio', category: 'sync', docKey: 'seriesPrefs', reason: 'Per-series chosen audio language' },
  { key: 'ac-sub-pos', category: 'sync', docKey: 'subPos', reason: 'Global subtitle vertical position' },
  { key: 'ac-vol', category: 'sync', docKey: 'volume', reason: 'Player volume preference' },
  { key: 'ac-discover-v1', category: 'sync', docKey: 'discover', reason: 'Discover catalog/type/genre/year selection' },
  { key: 'ac-stremio-sync-meta', category: 'sync', docKey: 'stremioMeta', reason: 'Stremio two-way sync item timestamps' },
  { key: 'ac-stremio-synced-likes', category: 'sync', docKey: 'stremioMeta', reason: 'Stremio synced likes baseline' },

  // Local caches & device-only state (never synced)
  { key: 'ac-index', category: 'local', reason: 'Fuzzy search index cache (rebuilt locally)' },
  { key: 'ac-recent-searches', category: 'local', reason: 'Recent search queries (device-local)' },
  { key: 'ac-bad-streams', category: 'local', reason: 'Device-specific failed stream demotions' },
  { key: 'ac-stremio-remote-addons', category: 'local', reason: 'Cached raw Stremio manifests (refetched automatically)' },
  { key: 'ac-stremio-welcome-dismissed', category: 'local', reason: 'Device-local Stremio welcome dismissal' },
  { key: 'ac-last-build', category: 'local', reason: 'Device bundle update toast tracker' },
  { key: 'ac-tv', category: 'local', reason: 'Device-specific TV navigation override' },
  { key: 'ac-torrent-progress', category: 'local', reason: 'PC-only WebTorrent resume state' },
  { key: 'ac-torrent-sources', category: 'local', reason: 'PC-only WebTorrent magnet/file cache' },
  { key: 'ac-recent-torrents', category: 'local', reason: 'PC-only WebTorrent recent items' },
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
  if (key.startsWith('ac-sync-')) return 'sync';
  // Explicit local/cache prefixes: backend core caches, firebase/account bookkeeping, caches
  if (
    key.startsWith('ac-core-') ||
    key.startsWith('ac-account-') ||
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

/** Per-series merge unifying store `seriesPrefs` and `ac-series-audio`. */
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

/** History and diary of one profile cleared at `at`: copies still in the cloud from before that do not come back. */
export function clearProfileBlobHistory(blob: SyncedProfileBlob | null, at: number): SyncedProfileBlob {
  const base = blob || mergeProfileBlob(null, null);
  return { ...base, history: { ...base.history, entries: {}, clearedAt: at }, watchLog: {} };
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
export const HOSTED_WEB_APP_URL = 'https://pinkel-kinkel.github.io/absolute-cinema/';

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

export function buildPairUrl(
  code: string,
  baseUrl = HOSTED_WEB_APP_URL,
  opts?: { auto?: boolean },
): string {
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const autoParam = opts?.auto ? '&auto=1' : '';
  return `${cleanBase}#/pair?code=${encodeURIComponent(norm)}${autoParam}`;
}

/**
 * Builds URLs that force Capacitor's Android WebView to hand off to the system browser:
 * - Primary: `googlechrome://navigate?url=...` opens Chrome directly without leaving an intermediate tab.
 * - Fallback: `https://www.google.com/url?q=...` uses a host outside `allowNavigation` so Capacitor launches the default browser.
 */
export function buildExternalBrowserPairUrls(pairUrl: string): {
  chromeUrl: string;
  fallbackUrl: string;
} {
  const encoded = encodeURIComponent(pairUrl);
  return {
    chromeUrl: `googlechrome://navigate?url=${encoded}`,
    fallbackUrl: `https://www.google.com/url?q=${encoded}`,
  };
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

// ---------- 7. Chunked Firestore document storage (1 MiB limit protection) ----------

export const CHUNK_MANIFEST_VERSION = 1;
/** Hard per-chunk byte ceiling (conservative Firestore estimate, strictly below 400 KB and far under 1 MiB). */
export const CHUNK_MAX_BYTES = 380 * 1024;
/** Packing target leaving ~80 KB headroom per chunk for in-place edits without splitting. */
export const CHUNK_TARGET_BYTES = 300 * 1024;
/** Threshold at which other map-based keys (watchLog, myList, ratings, profile_*, etc.) automatically chunk. */
export const AUTO_CHUNK_THRESHOLD_BYTES = 250 * 1024;
/** Keys that always use chunked format (migrates existing single history/items docs on first run). */
export const ALWAYS_CHUNK_KEYS: ReadonlySet<string> = new Set(['history', 'items']);

const CHUNKABLE_BASE_KEYS: ReadonlySet<string> = new Set([
  'history',
  'items',
  'watchLog',
  'myList',
  'ratings',
  'seriesPrefs',
  'watchedRanges',
  'stremioMeta',
]);

const CHUNK_ID_RE = /^(.+)__(\d+)$/;
const CHUNK_ENVELOPE_OVERHEAD = 256;
const MAX_DELETED_VIDEOS_IN_META = 2000;
const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export interface SyncManifestDoc {
  chunked: true;
  version: number;
  chunks: string[];
  chunkHashes?: Record<string, string>;
  meta?: Record<string, unknown>;
  updatedAt: number;
  deviceId: string;
}

export interface SyncChunkDoc<E = unknown> {
  chunkOf: string;
  index: number;
  entries: Record<string, E>;
  hash: string;
  updatedAt: number;
  deviceId: string;
}

export interface ExistingChunkInfo<E = unknown> {
  docId: string;
  index: number;
  entries: Record<string, E>;
  hash?: string;
}

export interface PlannedChunk<E = unknown> {
  docId: string;
  index: number;
  entries: Record<string, E>;
  hash: string;
  estimatedBytes: number;
}

export interface ChunkWritePlan<E = unknown> {
  chunkIds: string[];
  chunkHashes: Record<string, string>;
  allChunks: PlannedChunk<E>[];
  changedChunks: PlannedChunk<E>[];
  staleChunkIds: string[];
  manifestChanged: boolean;
}

export interface ReassembledDoc {
  key: string;
  envelope: SyncDocEnvelope;
  isChunked: boolean;
  manifest: SyncManifestDoc | null;
  chunks: Map<string, SyncChunkDoc>;
  allChunkIdsInFirestore: Set<string>;
  hasMissingManifestChunk: boolean;
}

export function utf8ByteLength(str: string): number {
  if (utf8Encoder) return utf8Encoder.encode(str).byteLength;
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

/**
 * Conservative Firestore document byte-size estimator (UTF-8 strings + field names + protobuf overhead).
 * Stays safely above raw JSON UTF-8 size so chunks capped at 380 KB remain well under Firestore's 1 MiB limit.
 */
export function estimateFirestoreBytes(value: unknown): number {
  if (value === null || value === undefined) return 4;
  const t = typeof value;
  if (t === 'boolean') return 4;
  if (t === 'number') return 12;
  if (t === 'string') return utf8ByteLength(value as string) + 6;
  if (Array.isArray(value)) {
    let sum = 8;
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== undefined) sum += estimateFirestoreBytes(value[i]);
    }
    return sum;
  }
  if (t === 'object') {
    let sum = 16;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      sum += utf8ByteLength(k) + 6 + estimateFirestoreBytes(v);
    }
    return sum;
  }
  return 8;
}

/** Order-independent canonical JSON serialization (ignores object key insertion order & undefined fields). */
export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value as number) ? JSON.stringify(value) : '0';
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== undefined) parts.push(canonicalStringify(value[i]));
    }
    return '[' + parts.join(',') + ']';
  }
  if (t === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = obj[k];
      if (v === undefined) continue;
      parts.push(JSON.stringify(k) + ':' + canonicalStringify(v));
    }
    return '{' + parts.join(',') + '}';
  }
  return 'null';
}

/** Deterministic 64-bit (dual FNV-1a) hex hash over canonical JSON. */
export function hashCanonical(value: unknown): string {
  const str = canonicalStringify(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x01000193);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0')) + ((h2 >>> 0).toString(16).padStart(8, '0'));
}

export function makeChunkDocId(baseKey: string, index: number): string {
  return `${baseKey}__${index}`;
}

export function parseChunkDocId(docId: string): { baseKey: string; index: number } | null {
  const m = CHUNK_ID_RE.exec(docId);
  if (!m) return null;
  const index = Number(m[2]);
  if (!Number.isInteger(index) || index < 0) return null;
  return { baseKey: m[1], index };
}

export function baseKeyFromDocId(docId: string): string {
  const parsed = parseChunkDocId(docId);
  return parsed ? parsed.baseKey : docId;
}

export function isChunkManifestDoc(data: unknown): data is SyncManifestDoc {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return d.chunked === true && Array.isArray(d.chunks);
}

export function isChunkDoc(data: unknown): data is SyncChunkDoc {
  if (!data || typeof data !== 'object') return false;
  const d = data as Record<string, unknown>;
  return typeof d.chunkOf === 'string' && typeof d.index === 'number' && !!d.entries && typeof d.entries === 'object';
}

export function isChunkableKey(key: string): boolean {
  return CHUNKABLE_BASE_KEYS.has(key) || key.startsWith('profile_');
}

export function shouldStoreChunked(
  key: string,
  value: unknown,
  alreadyChunked = false,
  thresholdBytes = AUTO_CHUNK_THRESHOLD_BYTES,
): boolean {
  if (!isChunkableKey(key)) return false;
  if (alreadyChunked) return true;
  if (ALWAYS_CHUNK_KEYS.has(key)) return true;
  return estimateFirestoreBytes(value) > thresholdBytes;
}

function pruneDeletedVideosMap(deletedVideos: Record<string, number> | undefined, now = Date.now()): Record<string, number> {
  if (!deletedVideos || typeof deletedVideos !== 'object') return {};
  const kept: Array<[string, number]> = [];
  for (const [vid, at] of Object.entries(deletedVideos)) {
    const ts = Number(at);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (now - ts > TOMBSTONE_TTL_MS) continue;
    kept.push([vid, ts]);
  }
  if (kept.length > MAX_DELETED_VIDEOS_IN_META) {
    kept.sort((a, b) => b[1] - a[1]);
    kept.length = MAX_DELETED_VIDEOS_IN_META;
  }
  const out: Record<string, number> = {};
  for (const [vid, ts] of kept) out[vid] = ts;
  return out;
}

export interface ExtractedChunkable {
  entries: Record<string, unknown>;
  meta?: Record<string, unknown>;
  getOrder: (id: string, val: unknown) => number;
}

/** Extracts the chunkable map entries + compact manifest metadata for any supported key. */
export function extractChunkableEntries(
  key: string,
  value: unknown,
  now = Date.now(),
): ExtractedChunkable | null {
  if (!value || typeof value !== 'object') return null;

  if (key === 'history') {
    const hl = value as HistoryLedger;
    const entries: Record<string, HistoryEntry> = {};
    for (const [id, entry] of Object.entries(hl.entries || {})) {
      if (!entry) continue;
      entries[id] = stripUndefined({ ...entry, item: entry.item ? compactItem(entry.item) : entry.item });
    }
    return {
      entries,
      meta: stripUndefined({
        clearedAt: Number(hl.clearedAt) || 0,
        deletedVideos: pruneDeletedVideosMap(hl.deletedVideos, now),
      }),
      getOrder: (_id, v) => Number((v as HistoryEntry)?.updatedAt) || 0,
    };
  }

  if (key === 'items') {
    const src = value as Record<string, Item>;
    const entries: Record<string, Item> = {};
    for (const [id, it] of Object.entries(src)) {
      if (it) entries[id] = compactItem(it);
    }
    return {
      entries,
      getOrder: () => 0,
    };
  }

  if (key === 'myList') {
    const src = value as MyListLedger;
    const entries: Record<string, MyListLedgerEntry> = {};
    for (const [id, e] of Object.entries(src)) {
      if (!e) continue;
      entries[id] = stripUndefined(e.item ? { ...e, item: compactItem(e.item) } : { ...e });
    }
    return {
      entries,
      getOrder: (_id, v) => Number((v as MyListLedgerEntry)?.updatedAt) || 0,
    };
  }

  if (key === 'watchLog' || key === 'ratings' || key === 'seriesPrefs' || key === 'watchedRanges') {
    return {
      entries: stripUndefined({ ...(value as Record<string, unknown>) }),
      getOrder: (_id, v) => Number((v as { updatedAt?: number })?.updatedAt) || 0,
    };
  }

  if (key === 'stremioMeta') {
    const sm = value as StremioMetaSnapshot;
    return {
      entries: stripUndefined({ ...(sm.syncMeta || {}) }),
      meta: stripUndefined({
        syncedLikes: { ...(sm.syncedLikes || {}) },
        updatedAt: Number(sm.updatedAt) || 0,
      }),
      getOrder: (_id, v) => Number((v as { mtime?: number })?.mtime) || 0,
    };
  }

  if (key.startsWith('profile_')) {
    const blob = value as SyncedProfileBlob;
    const entries: Record<string, unknown> = {};
    for (const [id, e] of Object.entries(blob.history?.entries || {})) {
      if (e) entries[`h:${id}`] = stripUndefined({ ...e, item: e.item ? compactItem(e.item) : e.item });
    }
    for (const [id, it] of Object.entries(blob.items || {})) {
      if (it) entries[`i:${id}`] = compactItem(it);
    }
    for (const [id, e] of Object.entries(blob.myList || {})) {
      if (e) entries[`m:${id}`] = stripUndefined(e.item ? { ...e, item: compactItem(e.item) } : { ...e });
    }
    for (const [k, e] of Object.entries(blob.watchLog || {})) {
      if (e) entries[`w:${k}`] = stripUndefined({ ...e });
    }
    for (const [id, e] of Object.entries(blob.ratings || {})) {
      if (e) entries[`r:${id}`] = stripUndefined({ ...e });
    }
    for (const [id, e] of Object.entries(blob.seriesPrefs || {})) {
      if (e) entries[`s:${id}`] = stripUndefined({ ...e });
    }
    return {
      entries,
      meta: stripUndefined({
        prefs: { ...(blob.prefs || {}) },
        prefsUpdatedAt: Number(blob.prefsUpdatedAt) || 0,
        historyClearedAt: Number(blob.history?.clearedAt) || 0,
        historyDeletedVideos: pruneDeletedVideosMap(blob.history?.deletedVideos, now),
      }),
      getOrder: (_id, v) => Number((v as { updatedAt?: number })?.updatedAt) || 0,
    };
  }

  return null;
}

/**
 * Recombines chunk entry maps (+ manifest metadata + optional legacy fallback) into the logical value
 * while preserving exact per-item merge semantics when the same key appears in multiple chunks.
 */
export function combineChunkedKey(
  key: string,
  chunkEntriesList: Array<Record<string, unknown>>,
  meta: Record<string, unknown> | undefined,
  legacyValue?: unknown,
  now = Date.now(),
): unknown {
  if (key === 'history') {
    const legacy = (legacyValue && typeof legacyValue === 'object') ? (legacyValue as HistoryLedger) : null;
    const clearedAt = Math.max(Number(meta?.clearedAt) || 0, Number(legacy?.clearedAt) || 0);
    const deletedVideos = pruneDeletedVideosMap(
      { ...(legacy?.deletedVideos || {}), ...((meta?.deletedVideos as Record<string, number>) || {}) },
      now,
    );
    const hasFilter = clearedAt > 0 || Object.keys(deletedVideos).length > 0;
    const entries: Record<string, HistoryEntry> = {};

    const foldMap = (map: Record<string, unknown> | undefined) => {
      if (!map || typeof map !== 'object') return;
      for (const [id, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as HistoryEntry;
        const existing = entries[id];
        if (!existing && !hasFilter) {
          entries[id] = stripUndefined({ ...incoming, item: incoming.item ? compactItem(incoming.item) : incoming.item });
        } else {
          const merged = mergeHistoryLedger(
            existing ? { entries: { [id]: existing }, clearedAt, deletedVideos } : null,
            { entries: { [id]: incoming }, clearedAt, deletedVideos },
            now,
          );
          if (merged.entries[id]) entries[id] = merged.entries[id];
          else delete entries[id];
        }
      }
    };

    if (legacy?.entries) foldMap(legacy.entries);
    for (const ch of chunkEntriesList) foldMap(ch);
    return { entries, clearedAt, deletedVideos } satisfies HistoryLedger;
  }

  if (key === 'items') {
    const out: Record<string, Item> = {};
    const foldMap = (map: Record<string, unknown> | undefined) => {
      if (!map || typeof map !== 'object') return;
      for (const [id, raw] of Object.entries(map)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as Item;
        out[id] = out[id] ? mergeItemMetadata(out[id], incoming, true) : compactItem(incoming);
      }
    };
    if (legacyValue && typeof legacyValue === 'object') foldMap(legacyValue as Record<string, unknown>);
    for (const ch of chunkEntriesList) foldMap(ch);
    return out;
  }

  if (key === 'myList') {
    let acc: MyListLedger = (legacyValue && typeof legacyValue === 'object') ? { ...(legacyValue as MyListLedger) } : {};
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      for (const [id, raw] of Object.entries(ch)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as MyListLedgerEntry;
        if (!acc[id]) {
          if (incoming.deleted && now - incoming.updatedAt > TOMBSTONE_TTL_MS) continue;
          acc[id] = stripUndefined(incoming.item ? { ...incoming, item: compactItem(incoming.item) } : { ...incoming });
        } else {
          const m = mergeMyListLedger({ [id]: acc[id] }, { [id]: incoming }, now);
          if (m[id]) acc[id] = m[id];
          else delete acc[id];
        }
      }
    }
    return acc;
  }

  if (key === 'watchLog') {
    const acc: WatchLogLedger = (legacyValue && typeof legacyValue === 'object') ? { ...(legacyValue as WatchLogLedger) } : {};
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      for (const [k, raw] of Object.entries(ch)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as WatchLogLedgerEntry;
        if (!acc[k]) {
          if (incoming.deleted && now - incoming.updatedAt > TOMBSTONE_TTL_MS) continue;
          acc[k] = stripUndefined({ ...incoming });
        } else {
          const m = mergeWatchLogLedger({ [k]: acc[k] }, { [k]: incoming }, 0, now);
          if (m[k]) acc[k] = m[k];
          else delete acc[k];
        }
      }
    }
    return acc;
  }

  if (key === 'ratings') {
    const acc: RatingsLedger = (legacyValue && typeof legacyValue === 'object') ? { ...(legacyValue as RatingsLedger) } : {};
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      for (const [id, raw] of Object.entries(ch)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as RatingLedgerEntry;
        if (!acc[id]) {
          if (incoming.value === null && now - incoming.updatedAt > TOMBSTONE_TTL_MS) continue;
          acc[id] = { ...incoming };
        } else {
          const m = mergeRatingsLedger({ [id]: acc[id] }, { [id]: incoming }, now);
          if (m[id]) acc[id] = m[id];
          else delete acc[id];
        }
      }
    }
    return acc;
  }

  if (key === 'seriesPrefs') {
    const acc: SeriesPrefsLedger = (legacyValue && typeof legacyValue === 'object') ? { ...(legacyValue as SeriesPrefsLedger) } : {};
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      for (const [id, raw] of Object.entries(ch)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as SeriesPrefLedgerEntry;
        if (!acc[id]) acc[id] = stripUndefined({ ...incoming });
        else acc[id] = mergeSeriesPrefsLedger({ [id]: acc[id] }, { [id]: incoming })[id];
      }
    }
    return acc;
  }

  if (key === 'watchedRanges') {
    let acc: SyncedWatchedRangesMap = (legacyValue && typeof legacyValue === 'object') ? { ...(legacyValue as SyncedWatchedRangesMap) } : {};
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      acc = mergeWatchedRanges(acc, ch as SyncedWatchedRangesMap, 0);
    }
    return acc;
  }

  if (key === 'stremioMeta') {
    const legacy = (legacyValue && typeof legacyValue === 'object') ? (legacyValue as StremioMetaSnapshot) : null;
    const syncMeta: Record<string, { mtime: number; [k: string]: unknown }> = { ...(legacy?.syncMeta || {}) };
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      for (const [id, raw] of Object.entries(ch)) {
        if (!raw || typeof raw !== 'object') continue;
        const incoming = raw as { mtime: number; [k: string]: unknown };
        const existing = syncMeta[id];
        if (!existing || (incoming.mtime || 0) >= (existing.mtime || 0)) syncMeta[id] = { ...incoming };
      }
    }
    const metaAt = Number(meta?.updatedAt) || 0;
    const legacyAt = Number(legacy?.updatedAt) || 0;
    const syncedLikes = metaAt >= legacyAt
      ? { ...((meta?.syncedLikes as Record<string, 1 | 2>) || legacy?.syncedLikes || {}) }
      : { ...(legacy?.syncedLikes || {}) };
    return {
      syncMeta,
      syncedLikes,
      updatedAt: Math.max(metaAt, legacyAt),
    } satisfies StremioMetaSnapshot;
  }

  if (key.startsWith('profile_')) {
    const legacy = (legacyValue && typeof legacyValue === 'object') ? (legacyValue as SyncedProfileBlob) : null;
    const hChunks: Array<Record<string, unknown>> = [];
    const iChunks: Array<Record<string, unknown>> = [];
    const mChunks: Array<Record<string, unknown>> = [];
    const wChunks: Array<Record<string, unknown>> = [];
    const rChunks: Array<Record<string, unknown>> = [];
    const sChunks: Array<Record<string, unknown>> = [];
    for (const ch of chunkEntriesList) {
      if (!ch || typeof ch !== 'object') continue;
      const h: Record<string, unknown> = {};
      const i: Record<string, unknown> = {};
      const m: Record<string, unknown> = {};
      const w: Record<string, unknown> = {};
      const r: Record<string, unknown> = {};
      const s: Record<string, unknown> = {};
      for (const [pk, v] of Object.entries(ch)) {
        if (pk.startsWith('h:')) h[pk.slice(2)] = v;
        else if (pk.startsWith('i:')) i[pk.slice(2)] = v;
        else if (pk.startsWith('m:')) m[pk.slice(2)] = v;
        else if (pk.startsWith('w:')) w[pk.slice(2)] = v;
        else if (pk.startsWith('r:')) r[pk.slice(2)] = v;
        else if (pk.startsWith('s:')) s[pk.slice(2)] = v;
      }
      if (Object.keys(h).length) hChunks.push(h);
      if (Object.keys(i).length) iChunks.push(i);
      if (Object.keys(m).length) mChunks.push(m);
      if (Object.keys(w).length) wChunks.push(w);
      if (Object.keys(r).length) rChunks.push(r);
      if (Object.keys(s).length) sChunks.push(s);
    }
    const history = combineChunkedKey(
      'history',
      hChunks,
      { clearedAt: Number(meta?.historyClearedAt) || 0, deletedVideos: (meta?.historyDeletedVideos as Record<string, number>) || {} },
      legacy?.history,
      now,
    ) as HistoryLedger;
    const fromChunks: SyncedProfileBlob = {
      myList: combineChunkedKey('myList', mChunks, undefined, legacy?.myList, now) as MyListLedger,
      history,
      watchLog: combineChunkedKey('watchLog', wChunks, undefined, legacy?.watchLog, now) as WatchLogLedger,
      ratings: combineChunkedKey('ratings', rChunks, undefined, legacy?.ratings, now) as RatingsLedger,
      items: combineChunkedKey('items', iChunks, undefined, legacy?.items, now) as Record<string, Item>,
      seriesPrefs: combineChunkedKey('seriesPrefs', sChunks, undefined, legacy?.seriesPrefs, now) as SeriesPrefsLedger,
      prefs: { ...((meta?.prefs as Partial<Settings>) || {}) },
      prefsUpdatedAt: Number(meta?.prefsUpdatedAt) || 0,
    };
    return legacy ? mergeProfileBlob(legacy, fromChunks, now) : fromChunks;
  }

  return legacyValue;
}

/**
 * Plans a chunked write using sticky entry placement so incremental edits write ONLY changed chunks:
 * - Initial split packs entries ordered by (time asc, id asc) up to `targetBytes` (leaving ~80 KB headroom).
 * - Incremental updates keep surviving entries in their existing chunks, split ONLY overflowing chunks,
 *   append new entries to the tail chunk (or a new chunk), compact only on heavy shrinkage,
 *   and return `changedChunks` + `staleChunkIds` to delete.
 */
export function planChunkedWrite<E = unknown>(
  baseKey: string,
  entries: Record<string, E>,
  prevChunks: ExistingChunkInfo<E>[] = [],
  allExistingDocIds: Iterable<string> = [],
  prevManifest: SyncManifestDoc | null = null,
  nextMeta?: Record<string, unknown>,
  opts: {
    maxBytes?: number;
    targetBytes?: number;
    getOrder?: (id: string, val: E) => number;
  } = {},
): ChunkWritePlan<E> {
  const maxBytes = Math.max(512, opts.maxBytes ?? CHUNK_MAX_BYTES);
  const targetBytes = Math.max(
    256,
    Math.min(maxBytes, opts.targetBytes ?? (opts.maxBytes ? Math.floor(maxBytes * 0.8) : CHUNK_TARGET_BYTES)),
  );
  const getOrder = opts.getOrder ?? (() => 0);

  const prevHashById = new Map<string, string>();
  const sortedPrev = [...prevChunks].sort((a, b) => a.index - b.index);
  const prevPlacement = new Map<string, number>();
  for (const pc of sortedPrev) {
    prevHashById.set(pc.docId, pc.hash || hashCanonical(pc.entries));
    for (const id of Object.keys(pc.entries || {})) {
      if (!prevPlacement.has(id)) prevPlacement.set(id, pc.index);
    }
  }

  const entrySizes = new Map<string, number>();
  const allIds = Object.keys(entries);
  let totalEntryBytes = 0;
  for (const id of allIds) {
    const sz = utf8ByteLength(id) + 6 + estimateFirestoreBytes(entries[id]);
    entrySizes.set(id, sz);
    totalEntryBytes += sz;
  }

  const compareEntries = (aId: string, bId: string): number => {
    const oa = getOrder(aId, entries[aId]);
    const ob = getOrder(bId, entries[bId]);
    if (oa !== ob) return oa - ob;
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  };

  interface Bucket {
    index: number;
    entries: Record<string, E>;
    bytes: number;
  }

  const packFresh = (): Bucket[] => {
    if (!allIds.length) return [];
    const ordered = [...allIds].sort(compareEntries);
    const out: Bucket[] = [];
    let cur: Bucket | null = null;
    for (const id of ordered) {
      const sz = entrySizes.get(id)!;
      if (!cur || (Object.keys(cur.entries).length > 0 && cur.bytes + sz > targetBytes)) {
        cur = { index: out.length, entries: {}, bytes: CHUNK_ENVELOPE_OVERHEAD };
        out.push(cur);
      }
      cur.entries[id] = entries[id];
      cur.bytes += sz;
    }
    return out;
  };

  let buckets: Bucket[];
  if (!allIds.length) {
    buckets = [];
  } else if (sortedPrev.length === 0) {
    buckets = packFresh();
  } else {
    const bucketMap = new Map<number, Bucket>();
    const unassigned: string[] = [];
    for (const id of allIds) {
      const prevIdx = prevPlacement.get(id);
      if (prevIdx !== undefined) {
        let b = bucketMap.get(prevIdx);
        if (!b) {
          b = { index: prevIdx, entries: {}, bytes: CHUNK_ENVELOPE_OVERHEAD };
          bucketMap.set(prevIdx, b);
        }
        b.entries[id] = entries[id];
        b.bytes += entrySizes.get(id)!;
      } else {
        unassigned.push(id);
      }
    }

    // Split ONLY buckets that exceed maxBytes (keep oldest entries in place, spill newest)
    for (const b of bucketMap.values()) {
      const ids = Object.keys(b.entries);
      if (b.bytes <= maxBytes || ids.length <= 1) continue;
      ids.sort(compareEntries);
      const kept: Record<string, E> = {};
      let keptBytes = CHUNK_ENVELOPE_OVERHEAD;
      let keptCount = 0;
      for (const id of ids) {
        const sz = entrySizes.get(id)!;
        if (keptCount === 0 || keptBytes + sz <= targetBytes) {
          kept[id] = b.entries[id];
          keptBytes += sz;
          keptCount++;
        } else {
          unassigned.push(id);
        }
      }
      b.entries = kept;
      b.bytes = keptBytes;
    }

    // Drop any buckets that became empty
    for (const [idx, b] of bucketMap) {
      if (Object.keys(b.entries).length === 0) bucketMap.delete(idx);
    }

    const allocateNextIndex = (): number => {
      let idx = 0;
      while (bucketMap.has(idx)) idx++;
      return idx;
    };

    // Append new / spilled entries to the highest-index bucket if it fits under targetBytes, else open a new chunk
    if (unassigned.length) {
      unassigned.sort(compareEntries);
      let tail: Bucket | null = null;
      if (bucketMap.size > 0) {
        const maxIdx = Math.max(...bucketMap.keys());
        tail = bucketMap.get(maxIdx) || null;
      }
      for (const id of unassigned) {
        const sz = entrySizes.get(id)!;
        if (!tail || (Object.keys(tail.entries).length > 0 && tail.bytes + sz > targetBytes)) {
          const nextIdx = allocateNextIndex();
          tail = { index: nextIdx, entries: {}, bytes: CHUNK_ENVELOPE_OVERHEAD };
          bucketMap.set(nextIdx, tail);
        }
        tail.entries[id] = entries[id];
        tail.bytes += sz;
      }
    }

    buckets = [...bucketMap.values()].sort((a, b) => a.index - b.index);

    // Compact after heavy shrinkage: either >=3 chunks fitting in half as many, or 2 sparse chunks well under 1 chunk
    const usablePerChunk = Math.max(1, targetBytes - CHUNK_ENVELOPE_OVERHEAD);
    const minNeeded = Math.max(1, Math.ceil(totalEntryBytes / usablePerChunk));
    const shouldCompact =
      (buckets.length > 2 && minNeeded <= Math.floor(buckets.length / 2)) ||
      (buckets.length === 2 && totalEntryBytes <= Math.floor(usablePerChunk * 0.6));
    if (shouldCompact) {
      buckets = packFresh();
    }
  }

  const allChunks: PlannedChunk<E>[] = [];
  const changedChunks: PlannedChunk<E>[] = [];
  const chunkIds: string[] = [];
  const chunkHashes: Record<string, string> = {};

  for (const b of buckets) {
    const docId = makeChunkDocId(baseKey, b.index);
    const hash = hashCanonical(b.entries);
    const planned: PlannedChunk<E> = {
      docId,
      index: b.index,
      entries: b.entries,
      hash,
      estimatedBytes: b.bytes,
    };
    allChunks.push(planned);
    chunkIds.push(docId);
    chunkHashes[docId] = hash;
    if (prevHashById.get(docId) !== hash) {
      changedChunks.push(planned);
    }
  }

  const activeSet = new Set(chunkIds);
  const existingSet = new Set<string>(allExistingDocIds);
  for (const pc of sortedPrev) existingSet.add(pc.docId);
  const staleChunkIds = [...existingSet].filter((id) => !activeSet.has(id)).sort();

  const prevMetaHash = prevManifest ? hashCanonical(stripUndefined(prevManifest.meta || {})) : null;
  const nextMetaHash = hashCanonical(stripUndefined(nextMeta || {}));
  const sameChunkList =
    prevManifest !== null &&
    prevManifest.chunks.length === chunkIds.length &&
    prevManifest.chunks.every((id, i) => id === chunkIds[i]);
  const manifestChanged =
    prevManifest === null ||
    !sameChunkList ||
    prevMetaHash !== nextMetaHash ||
    changedChunks.length > 0;

  return {
    chunkIds,
    chunkHashes,
    allChunks,
    changedChunks,
    staleChunkIds,
    manifestChanged,
  };
}

/**
 * Reassembles a raw Firestore `users/{uid}/state` snapshot into logical documents:
 * merges legacy single docs, chunked manifests + `${key}__0..N` chunks, and any in-flight/orphan chunks
 * with full per-item merge semantics.
 */
export function reassembleLogicalDocs(
  rawDocs: Map<string, Record<string, unknown>>,
  now = Date.now(),
): Map<string, ReassembledDoc> {
  const legacyByBase = new Map<string, SyncDocEnvelope>();
  const manifestByBase = new Map<string, SyncManifestDoc>();
  const chunksByBase = new Map<string, Map<string, SyncChunkDoc>>();
  const allChunkIdsByBase = new Map<string, Set<string>>();

  for (const [docId, data] of rawDocs) {
    if (!data || typeof data !== 'object') continue;
    const parsedChunk = parseChunkDocId(docId);
    if (parsedChunk) {
      const baseKey = typeof data.chunkOf === 'string' && data.chunkOf ? data.chunkOf : parsedChunk.baseKey;
      let ids = allChunkIdsByBase.get(baseKey);
      if (!ids) { ids = new Set(); allChunkIdsByBase.set(baseKey, ids); }
      ids.add(docId);
      if (data.entries && typeof data.entries === 'object') {
        let cmap = chunksByBase.get(baseKey);
        if (!cmap) { cmap = new Map(); chunksByBase.set(baseKey, cmap); }
        const entriesObj = data.entries as Record<string, unknown>;
        cmap.set(docId, {
          chunkOf: baseKey,
          index: typeof data.index === 'number' ? data.index : parsedChunk.index,
          entries: entriesObj,
          hash: typeof data.hash === 'string' && data.hash ? data.hash : hashCanonical(entriesObj),
          updatedAt: Number(data.updatedAt) || 0,
          deviceId: String(data.deviceId || ''),
        });
      }
      continue;
    }

    if (isChunkManifestDoc(data)) {
      manifestByBase.set(docId, {
        chunked: true,
        version: Number(data.version) || CHUNK_MANIFEST_VERSION,
        chunks: data.chunks.filter((c): c is string => typeof c === 'string'),
        chunkHashes: data.chunkHashes && typeof data.chunkHashes === 'object'
          ? (data.chunkHashes as Record<string, string>)
          : undefined,
        meta: data.meta && typeof data.meta === 'object' ? (data.meta as Record<string, unknown>) : undefined,
        updatedAt: Number(data.updatedAt) || 0,
        deviceId: String(data.deviceId || ''),
      });
      continue;
    }

    if ('value' in data) {
      legacyByBase.set(docId, {
        value: data.value,
        updatedAt: Number(data.updatedAt) || 0,
        deviceId: String(data.deviceId || ''),
      });
    }
  }

  const allBaseKeys = new Set<string>([
    ...legacyByBase.keys(),
    ...manifestByBase.keys(),
    ...chunksByBase.keys(),
    ...allChunkIdsByBase.keys(),
  ]);

  const out = new Map<string, ReassembledDoc>();

  for (const key of allBaseKeys) {
    const legacy = legacyByBase.get(key) || null;
    const manifest = manifestByBase.get(key) || null;
    const chunks = chunksByBase.get(key) || new Map<string, SyncChunkDoc>();
    const allChunkIds = allChunkIdsByBase.get(key) || new Set<string>();

    if (!manifest && chunks.size === 0 && legacy) {
      out.set(key, {
        key,
        envelope: legacy,
        isChunked: false,
        manifest: null,
        chunks,
        allChunkIdsInFirestore: allChunkIds,
        hasMissingManifestChunk: false,
      });
      continue;
    }

    if (!isChunkableKey(key)) {
      if (legacy) {
        out.set(key, {
          key,
          envelope: legacy,
          isChunked: false,
          manifest: null,
          chunks: new Map(),
          allChunkIdsInFirestore: new Set(),
          hasMissingManifestChunk: false,
        });
      }
      continue;
    }

    const hasMissingManifestChunk = Boolean(
      manifest && manifest.chunks.some((cid) => !chunks.has(cid)),
    );

    // Order chunks deterministically (manifest order first, then any extra/orphan chunks by index)
    const orderedChunks: SyncChunkDoc[] = [];
    const seen = new Set<string>();
    if (manifest) {
      for (const cid of manifest.chunks) {
        const ch = chunks.get(cid);
        if (ch) { orderedChunks.push(ch); seen.add(cid); }
      }
    }
    const extras = [...chunks.entries()]
      .filter(([cid]) => !seen.has(cid))
      .sort((a, b) => a[1].index - b[1].index);
    for (const [, ch] of extras) orderedChunks.push(ch);

    const combinedValue = combineChunkedKey(
      key,
      orderedChunks.map((c) => c.entries),
      manifest?.meta,
      legacy?.value,
      now,
    );

    let maxUpdatedAt = Math.max(manifest?.updatedAt || 0, legacy?.updatedAt || 0);
    let latestDeviceId = manifest?.deviceId || legacy?.deviceId || '';
    for (const ch of orderedChunks) {
      if (ch.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = ch.updatedAt;
        if (ch.deviceId) latestDeviceId = ch.deviceId;
      }
    }

    out.set(key, {
      key,
      envelope: {
        value: combinedValue,
        updatedAt: maxUpdatedAt,
        deviceId: latestDeviceId,
      },
      isChunked: Boolean(manifest),
      manifest,
      chunks,
      allChunkIdsInFirestore: allChunkIds,
      hasMissingManifestChunk,
    });
  }

  return out;
}

// ---------- 8. Pure pairing session lifecycle coordinator ----------

export interface PairDocPayload {
  status: 'pending';
  deviceUid: string;
  deviceName: string;
  deviceType: string;
  createdAt: number;
  expiresAt: number;
}

export interface PairSessionCallbacks {
  onPaired?: (accountUid: string, rawDoc: Record<string, unknown>) => void;
  onExpired?: () => void;
  onError?: (err: Error) => void;
}

export interface ManagedPairingSession {
  code: string;
  url: string;
  expiresAt: number;
  cancel: () => Promise<void>;
  checkNow: () => Promise<boolean>;
}

export interface PairSessionStartOptions {
  auto?: boolean;
}

export interface PairSessionAdapter {
  ensureAnonUid: () => Promise<string>;
  getDeviceMeta: () => { name: string; type: string };
  docExists: (code: string) => Promise<boolean>;
  readDoc?: (code: string) => Promise<Record<string, unknown> | null>;
  createDoc: (code: string, payload: PairDocPayload) => Promise<void>;
  deleteDoc: (code: string) => Promise<void>;
  subscribe: (
    code: string,
    onData: (data: Record<string, unknown> | null) => void,
    onError: (err: Error) => void,
  ) => () => void;
  onPendingCodeChanged?: (pending: { code: string; anonUid: string } | null) => void;
  onBeforePaired?: (code: string, accountUid: string, anonUid: string, rawDoc: Record<string, unknown>) => void;
  now?: () => number;
  generateCode?: () => string;
  ttlMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/**
 * Race-safe device pairing coordinator:
 * - Cancelling an active session OR an in-flight start ALWAYS deletes `pairs/{code}` (even if `createDoc`
 *   finishes right after cancel, e.g. under React StrictMode or fast Back/Cancel clicks).
 * - Starting a new session cancels and deletes any prior session first.
 * - `cancel()` is idempotent and returns a Promise resolving after `deleteDoc`.
 */
export function createPairingManager(adapter: PairSessionAdapter) {
  let seq = 0;
  let activeCancel: (() => Promise<void>) | null = null;
  let inflightStart: Promise<void> | null = null;

  const nowFn = adapter.now ?? (() => Date.now());
  const genCode = adapter.generateCode ?? (() => generatePairCode());
  const ttlMs = adapter.ttlMs ?? PAIR_TTL_MS;
  const setTimerFn = adapter.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimerFn = adapter.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const makeCancelledErr = () => Object.assign(new Error('Pairing cancelled'), { code: 'PAIR_CANCELLED' });

  const cancelActive = async (): Promise<void> => {
    seq += 1;
    const fn = activeCancel;
    activeCancel = null;
    if (fn) await fn().catch(() => {});
    const pending = inflightStart;
    if (pending) await pending.catch(() => {});
  };

  const start = async (
    callbacks: PairSessionCallbacks = {},
    opts?: PairSessionStartOptions,
  ): Promise<ManagedPairingSession> => {
    const mySeq = ++seq;
    const prevCancel = activeCancel;
    activeCancel = null;
    if (prevCancel) await prevCancel().catch(() => {});
    const prevStart = inflightStart;
    if (prevStart) await prevStart.catch(() => {});
    if (seq !== mySeq) throw makeCancelledErr();

    let resolveStart!: () => void;
    const startDone = new Promise<void>((r) => { resolveStart = r; });
    inflightStart = startDone;

    try {
      const anonUid = await adapter.ensureAnonUid();
      if (seq !== mySeq) throw makeCancelledErr();

      const meta = adapter.getDeviceMeta();
      const createdAt = nowFn();
      const expiresAt = createdAt + ttlMs;

      let code = '';
      for (let attempt = 0; attempt < 5; attempt++) {
        if (seq !== mySeq) throw makeCancelledErr();
        const candidate = genCode();
        const exists = await adapter.docExists(candidate).catch(() => false);
        if (seq !== mySeq) throw makeCancelledErr();
        if (exists) continue;

        await adapter.createDoc(candidate, {
          status: 'pending',
          deviceUid: anonUid,
          deviceName: meta.name,
          deviceType: meta.type,
          createdAt,
          expiresAt,
        });

        // If cancelled while createDoc was on the wire, delete the just-created pairs/{code} immediately!
        if (seq !== mySeq) {
          await adapter.deleteDoc(candidate).catch(() => {});
          throw makeCancelledErr();
        }

        code = candidate;
        break;
      }

      if (!code) throw new Error('PAIR_CREATE_FAILED');
      adapter.onPendingCodeChanged?.({ code, anonUid });

      let closed = false;
      let unsub: (() => void) | null = null;
      let expiryTimer: unknown = undefined;
      let deletePromise: Promise<void> | null = null;

      const cleanup = (deleteRemote: boolean): Promise<void> => {
        if (!closed) {
          closed = true;
          if (expiryTimer !== undefined) {
            clearTimerFn(expiryTimer);
            expiryTimer = undefined;
          }
          if (unsub) {
            unsub();
            unsub = null;
          }
          if (activeCancel === cancel) activeCancel = null;
        }
        if (deleteRemote && !deletePromise) {
          deletePromise = adapter.deleteDoc(code)
            .catch(() => {})
            .finally(() => {
              adapter.onPendingCodeChanged?.(null);
            });
        }
        return deletePromise || Promise.resolve();
      };

      const cancel = (): Promise<void> => cleanup(true);
      activeCancel = cancel;

      expiryTimer = setTimerFn(() => {
        if (closed) return;
        void cleanup(true);
        callbacks.onExpired?.();
      }, ttlMs);

      const handlePairDoc = (d: Record<string, unknown> | null): boolean => {
        if (closed || !d) return false;
        if (isPairExpired(Number(d.createdAt || createdAt), Number(d.expiresAt || expiresAt), nowFn())) {
          void cleanup(true);
          callbacks.onExpired?.();
          return false;
        }
        if (d.status === 'paired' && typeof d.uid === 'string' && d.uid) {
          const accountUid = d.uid;
          adapter.onBeforePaired?.(code, accountUid, anonUid, d);
          void cleanup(true);
          callbacks.onPaired?.(accountUid, d);
          return true;
        }
        return false;
      };

      const checkNow = async (): Promise<boolean> => {
        if (closed || !adapter.readDoc) return false;
        try {
          const d = await adapter.readDoc(code);
          return handlePairDoc(d);
        } catch {
          return false;
        }
      };

      unsub = adapter.subscribe(
        code,
        (d) => {
          handlePairDoc(d);
        },
        (err) => {
          if (closed) return;
          void cleanup(true);
          callbacks.onError?.(err);
        },
      );

      return {
        code,
        url: buildPairUrl(code, HOSTED_WEB_APP_URL, { auto: opts?.auto }),
        expiresAt,
        cancel,
        checkNow,
      };
    } finally {
      if (inflightStart === startDone) inflightStart = null;
      resolveStart();
    }
  };

  return { start, cancelActive };
}

// ---------- 9. Multi-account device profile registry (one Google account = one profile) ----------

export const DEFAULT_FIREBASE_SLOT = '[DEFAULT]';

export const PROFILE_AVATAR_COLORS = [
  '#ff4d5a',
  '#2f80ed',
  '#f2a93b',
  '#27ae60',
  '#9b51e0',
  '#ff6b26',
  '#56ccf2',
  '#eb5757',
] as const;

export interface DeviceAccountProfile {
  email: string;
  displayName?: string;
  photoURL?: string;
}

export interface DeviceProfileEntry {
  slotId: string;
  accountUid: string;
  authUid: string;
  isPaired: boolean;
  profile: DeviceAccountProfile;
  signedInAt: number;
  pairedAt?: number;
  addedAt: number;
  color: string;
  legacySubProfiles?: ProfileMeta[];
}

export interface DeviceProfilesRegistry {
  activeSlotId: string | null;
  profiles: DeviceProfileEntry[];
}

export function emptyDeviceProfilesRegistry(): DeviceProfilesRegistry {
  return { activeSlotId: null, profiles: [] };
}

export function pickSlotColor(index: number, seed?: string): string {
  if (seed) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
    return PROFILE_AVATAR_COLORS[Math.abs(h) % PROFILE_AVATAR_COLORS.length];
  }
  return PROFILE_AVATAR_COLORS[Math.abs(index) % PROFILE_AVATAR_COLORS.length];
}

export function generateSlotId(now = Date.now(), rand?: string): string {
  const suffix = rand ?? Math.random().toString(36).slice(2, 6);
  return `prof_${now.toString(36)}_${suffix}`;
}

export function mergeDeviceAccountProfile(
  prev: DeviceAccountProfile | null | undefined,
  next: DeviceAccountProfile | null | undefined,
): DeviceAccountProfile {
  const email = (next?.email || prev?.email || '').trim();
  const displayName = (next?.displayName || prev?.displayName || '').trim() || undefined;
  const photoURL = (next?.photoURL || prev?.photoURL || '').trim() || undefined;
  return stripUndefined({ email, displayName, photoURL });
}

export function getDisplayNameForAccount(
  profile: DeviceAccountProfile | null | undefined,
  fallback = '',
): string {
  return profile?.displayName?.trim() || profile?.email?.trim() || fallback;
}

/**
 * Inserts or updates a Google-account profile in this device's registry.
 * Deduplicates by `accountUid` so adding an already-present Google account never creates duplicates.
 * Never changes `activeSlotId` unless `opts.activate` is explicitly true or no active slot exists yet.
 */
export function upsertDeviceProfile(
  reg: DeviceProfilesRegistry,
  entry: Omit<DeviceProfileEntry, 'addedAt' | 'color'> & { addedAt?: number; color?: string },
  opts: { activate?: boolean; now?: number } = {},
): {
  registry: DeviceProfilesRegistry;
  slotId: string;
  discardedSlotId?: string;
  replacedSlotId?: string;
} {
  const now = opts.now ?? Date.now();
  const existingByUid = reg.profiles.find((p) => p.accountUid === entry.accountUid);
  const existingBySlot = reg.profiles.find((p) => p.slotId === entry.slotId);

  let nextProfiles = [...reg.profiles];
  let chosenSlotId = entry.slotId;
  let discardedSlotId: string | undefined;
  let replacedSlotId: string | undefined;

  if (existingByUid) {
    if (existingByUid.slotId === entry.slotId) {
      const updated: DeviceProfileEntry = stripUndefined({
        ...existingByUid,
        authUid: entry.authUid,
        isPaired: entry.isPaired,
        profile: mergeDeviceAccountProfile(existingByUid.profile, entry.profile),
        signedInAt: entry.signedInAt || existingByUid.signedInAt,
        pairedAt: entry.pairedAt ?? existingByUid.pairedAt,
        color: entry.color || existingByUid.color,
        legacySubProfiles: entry.legacySubProfiles ?? existingByUid.legacySubProfiles,
      });
      nextProfiles = nextProfiles.map((p) => (p.slotId === existingByUid.slotId ? updated : p));
    } else if (entry.slotId !== DEFAULT_FIREBASE_SLOT && existingByUid.isPaired === entry.isPaired && existingByUid.authUid === entry.authUid) {
      // Exact same auth session already registered on an existing slot: keep existing slot, discard temp slot
      const updated: DeviceProfileEntry = stripUndefined({
        ...existingByUid,
        profile: mergeDeviceAccountProfile(existingByUid.profile, entry.profile),
        signedInAt: entry.signedInAt || existingByUid.signedInAt,
        pairedAt: entry.pairedAt ?? existingByUid.pairedAt,
      });
      nextProfiles = nextProfiles.map((p) => (p.slotId === existingByUid.slotId ? updated : p));
      chosenSlotId = existingByUid.slotId;
      discardedSlotId = entry.slotId;
    } else {
      // Re-authenticated same account in a new slot (e.g. direct Google or fresh pairing): replace old slot cleanly
      replacedSlotId = existingByUid.slotId;
      const updated: DeviceProfileEntry = stripUndefined({
        slotId: entry.slotId,
        accountUid: entry.accountUid,
        authUid: entry.authUid,
        isPaired: entry.isPaired,
        profile: mergeDeviceAccountProfile(existingByUid.profile, entry.profile),
        signedInAt: entry.signedInAt || now,
        pairedAt: entry.pairedAt ?? existingByUid.pairedAt,
        addedAt: existingByUid.addedAt,
        color: entry.color || existingByUid.color,
        legacySubProfiles: entry.legacySubProfiles ?? existingByUid.legacySubProfiles,
      });
      nextProfiles = nextProfiles.map((p) => (p.slotId === existingByUid.slotId ? updated : p));
      chosenSlotId = entry.slotId;
    }
  } else if (existingBySlot) {
    // A different account signed into an existing slot (e.g. [DEFAULT] after sign-out)
    const updated: DeviceProfileEntry = stripUndefined({
      slotId: entry.slotId,
      accountUid: entry.accountUid,
      authUid: entry.authUid,
      isPaired: entry.isPaired,
      profile: mergeDeviceAccountProfile(null, entry.profile),
      signedInAt: entry.signedInAt || now,
      pairedAt: entry.pairedAt,
      addedAt: entry.addedAt ?? now,
      color: entry.color || pickSlotColor(nextProfiles.length, entry.accountUid),
      legacySubProfiles: entry.legacySubProfiles,
    });
    nextProfiles = nextProfiles.map((p) => (p.slotId === entry.slotId ? updated : p));
  } else {
    const created: DeviceProfileEntry = stripUndefined({
      slotId: entry.slotId,
      accountUid: entry.accountUid,
      authUid: entry.authUid,
      isPaired: entry.isPaired,
      profile: mergeDeviceAccountProfile(null, entry.profile),
      signedInAt: entry.signedInAt || now,
      pairedAt: entry.pairedAt,
      addedAt: entry.addedAt ?? now,
      color: entry.color || pickSlotColor(nextProfiles.length, entry.accountUid),
      legacySubProfiles: entry.legacySubProfiles,
    });
    nextProfiles.push(created);
  }

  let nextActive = reg.activeSlotId;
  if (replacedSlotId && nextActive === replacedSlotId) {
    nextActive = chosenSlotId;
  }
  if (opts.activate || !nextActive || !nextProfiles.some((p) => p.slotId === nextActive)) {
    nextActive = chosenSlotId;
  }

  return {
    registry: { activeSlotId: nextActive, profiles: nextProfiles },
    slotId: chosenSlotId,
    discardedSlotId,
    replacedSlotId,
  };
}

/**
 * Removes a profile from this device's registry.
 * Keeps `activeSlotId` untouched unless the removed slot was the active one.
 */
export function removeDeviceProfileFromRegistry(
  reg: DeviceProfilesRegistry,
  slotId: string,
): {
  registry: DeviceProfilesRegistry;
  removed: DeviceProfileEntry | null;
  nextActiveSlotId: string | null;
} {
  const removed = reg.profiles.find((p) => p.slotId === slotId) || null;
  const remaining = reg.profiles.filter((p) => p.slotId !== slotId);
  let nextActiveSlotId = reg.activeSlotId;
  if (reg.activeSlotId === slotId || (nextActiveSlotId && !remaining.some((p) => p.slotId === nextActiveSlotId))) {
    nextActiveSlotId = remaining[0]?.slotId || null;
  }
  return {
    registry: { activeSlotId: nextActiveSlotId, profiles: remaining },
    removed,
    nextActiveSlotId,
  };
}

/** Explicit user-initiated profile switch. Never alters anything if `slotId` is not registered. */
export function setActiveDeviceSlot(
  reg: DeviceProfilesRegistry,
  slotId: string,
): DeviceProfilesRegistry {
  if (!reg.profiles.some((p) => p.slotId === slotId)) return reg;
  if (reg.activeSlotId === slotId) return reg;
  return { ...reg, activeSlotId: slotId };
}

/**
 * Returns extra old local sub-profiles (beyond the primary profile) from the previous local-partition design.
 * Normal single-profile accounts return `[]`.
 */
export function getLegacySubProfiles(state: Pick<AppState, 'profiles' | 'activeProfile'>): ProfileMeta[] {
  const list = Array.isArray(state.profiles) ? state.profiles : [];
  if (list.length <= 1) return [];
  const primaryId = list[0]?.id;
  return list.filter((p) => p && p.id && p.id !== primaryId);
}
