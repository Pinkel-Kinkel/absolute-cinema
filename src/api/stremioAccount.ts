// Stremio account sign-in and two-way sync (addons, library/progress, likes).
// All network calls go through /api/* so CORS works identically on PC (server), Android (native) and web proxy.
import { useSyncExternalStore } from 'react';
import { getState, onStoreChange, OPENSUBTITLES_ADDON, setState, updateSettings } from '../store.ts';
import type { AppState, EpisodeProgress, HistoryEntry, Item, Kind, Rating, StremioAccountInfo } from '../types.ts';

let apiFn: typeof import('./backendClient').api | null = null;
async function getApi() {
  return (apiFn ??= (await import('./backendClient')).api);
}

// ---------- Stremio protocol types ----------
export interface StremioAddonDescriptor {
  transportUrl: string;
  manifest: Record<string, any>;
  flags?: { official?: boolean; protected?: boolean };
}

export interface StremioLibraryItemState {
  lastWatched: string;
  timeWatched: number;
  timeOffset: number;
  overallTimeWatched: number;
  timesWatched: number;
  flaggedWatched: number;
  duration: number;
  video_id: string | null;
  watched: string | null;
  noNotif: boolean;
  season?: number;
  episode?: number;
}

export interface StremioLibraryItem {
  _id: string;
  removed: boolean;
  temp: boolean;
  _ctime: string;
  _mtime: string;
  state: StremioLibraryItemState;
  name: string;
  type: Kind | string;
  poster?: string;
  posterShape?: string;
  background?: string;
  logo?: string;
  year?: string;
}

export interface StremioLikeEntry {
  id: string;
  status: 'loved' | 'liked';
  type: string;
  name?: string;
}

export interface LocalSyncMeta {
  mtime: number;
  inListAt?: number;
  removedLocally?: boolean;
  ctime?: string;
  watchedField?: string | null;
  overallTimeWatched?: number;
  timesWatched?: number;
  noNotif?: boolean;
}

export interface SyncSummary {
  addons: number;
  library: number;
  likes: number;
}

export interface SyncStatusState {
  syncing: boolean;
  error: string | null;
  expired: boolean;
}

// ---------- pure helpers (unit-tested in tests/stremioSync.test.ts) ----------
const MIN_VALID_TS = Date.parse('2000-01-01T00:00:00Z');
const SKIPPED_ADDON_IDS = new Set(['local', 'org.stremio.local', 'com.stremio.local']);

export function parseStremioTime(v?: string | number | null): number {
  if (typeof v === 'number') return Number.isFinite(v) && v >= MIN_VALID_TS ? v : 0;
  if (!v || typeof v !== 'string') return 0;
  const ms = Date.parse(v.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(ms) && ms >= MIN_VALID_TS ? ms : 0;
}

export function normalizeStremioAddonUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let u = raw.trim();
  if (!u) return '';
  if (u.startsWith('stremio://')) u = 'https://' + u.slice('stremio://'.length);
  return u;
}

export function isSkippedSystemAddon(desc: { transportUrl?: string; manifest?: { id?: string } } | null | undefined): boolean {
  if (!desc || typeof desc !== 'object') return true;
  const id = String(desc.manifest?.id || '').trim().toLowerCase();
  if (id && SKIPPED_ADDON_IDS.has(id)) return true;
  const url = normalizeStremioAddonUrl(desc.transportUrl);
  if (!url) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') return true;
    if (/\/local-addon(\/|$)/i.test(parsed.pathname)) return true;
  } catch {
    return true;
  }
  return false;
}

/** Extracts ordered manifest URLs from Stremio's addonCollectionGet response, skipping built-in local/system addons. */
export function extractSyncAddonUrls(descriptors: StremioAddonDescriptor[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of descriptors || []) {
    if (isSkippedSystemAddon(d)) continue;
    const url = normalizeStremioAddonUrl(d.transportUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/** Builds full descriptors for addonCollectionSet while preserving skipped Stremio system/local addons. */
export function mergeAddonDescriptorsForPush(
  addonUrls: string[],
  fetchedManifests: Record<string, Record<string, any> | undefined>,
  prevRemote: StremioAddonDescriptor[],
): StremioAddonDescriptor[] {
  const prevByUrl = new Map<string, StremioAddonDescriptor>();
  const systemAddons: StremioAddonDescriptor[] = [];
  for (const d of prevRemote || []) {
    if (!d || typeof d !== 'object') continue;
    if (isSkippedSystemAddon(d)) {
      systemAddons.push(d);
      continue;
    }
    const norm = normalizeStremioAddonUrl(d.transportUrl);
    if (norm && !prevByUrl.has(norm)) prevByUrl.set(norm, d);
  }

  const out: StremioAddonDescriptor[] = [];
  const seen = new Set<string>();
  for (const rawUrl of addonUrls || []) {
    const url = normalizeStremioAddonUrl(rawUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const prev = prevByUrl.get(url);
    const manifest = fetchedManifests[rawUrl] || fetchedManifests[url] || prev?.manifest;
    if (!manifest || typeof manifest !== 'object') continue;
    const entry: StremioAddonDescriptor = { transportUrl: url, manifest };
    if (prev?.flags) entry.flags = prev.flags;
    out.push(entry);
  }

  for (const sys of systemAddons) {
    const key = normalizeStremioAddonUrl(sys.transportUrl) || String(sys.manifest?.id || '');
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(sys);
  }
  return out;
}

export function hasUserAddons(addons: string[]): boolean {
  return (addons || []).some((u) => !!u && u !== OPENSUBTITLES_ADDON);
}

export function imdbIdOf(item?: Pick<Item, 'id' | 'imdbId'> | null, fallbackId?: string): string | null {
  if (item?.imdbId && /^tt\d+$/.test(item.imdbId)) return item.imdbId;
  if (item?.id && /^tt\d+$/.test(item.id)) return item.id;
  if (fallbackId && /^tt\d+$/.test(fallbackId)) return fallbackId;
  return null;
}

function itemSnapshot(item: Item): Item {
  const { id, type, name, originalName, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast, director, country, anime, logo, heArticle } = item;
  return { id, type, name, originalName, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast: cast?.slice(0, 6), director, country, anime, logo, heArticle };
}

function remoteItemToAppItem(raw: StremioLibraryItem, existing?: Item): Item {
  const id = raw._id;
  const kind: Kind = raw.type === 'series' ? 'series' : 'movie';
  const remotePoster = typeof raw.poster === 'string' && /^https?:\/\//.test(raw.poster)
    ? raw.poster.replace('/poster/small/', '/poster/medium/')
    : `https://images.metahub.space/poster/medium/${id}/img`;
  const remoteBg = typeof raw.background === 'string' && /^https?:\/\//.test(raw.background) ? raw.background : undefined;
  const remoteLogo = typeof raw.logo === 'string' && /^https?:\/\//.test(raw.logo) ? raw.logo : undefined;
  const remoteYear = typeof raw.year === 'string' && /^\d{4}/.test(raw.year) ? raw.year.slice(0, 4) : undefined;
  const remoteName = String(raw.name || id);

  if (existing) {
    return itemSnapshot({
      ...existing,
      imdbId: existing.imdbId || id,
      name: existing.name || remoteName,
      originalName: existing.originalName || (remoteName !== existing.name ? remoteName : undefined),
      poster: existing.poster || remotePoster,
      background: existing.background || remoteBg,
      logo: existing.logo || remoteLogo,
      year: existing.year || remoteYear,
    });
  }
  return {
    id,
    imdbId: id,
    type: kind,
    name: remoteName,
    poster: remotePoster,
    background: remoteBg,
    logo: remoteLogo,
    year: remoteYear,
  };
}

function parseEpisodeFromState(id: string, kind: Kind, st: Partial<StremioLibraryItemState>): { videoId: string; season?: number; episode?: number } {
  if (kind === 'movie') return { videoId: id };
  const vid = String(st.video_id || '');
  const m = /^tt\d+:(\d+):(\d+)$/.exec(vid);
  if (m) return { videoId: vid, season: Number(m[1]), episode: Number(m[2]) };
  const season = Number(st.season || 0);
  const episode = Number(st.episode || 0);
  if (season > 0 && episode > 0) return { videoId: `${id}:${season}:${episode}`, season, episode };
  return { videoId: vid };
}

export interface MergeLibraryInput {
  myList: Item[];
  history: Record<string, HistoryEntry>;
  items: Record<string, Item>;
  syncMeta: Record<string, LocalSyncMeta>;
}

export interface MergeLibraryResult {
  myList: Item[];
  history: Record<string, HistoryEntry>;
  items: Record<string, Item>;
  syncMeta: Record<string, LocalSyncMeta>;
  libraryCount: number;
  staleOnRemote: string[];
}

/**
 * Merges Stremio datastoreGet library items into local Absolute Cinema state.
 * Conflict resolution: newer _mtime wins for My List membership and watch progress.
 */
export function mergeStremioLibrary(input: MergeLibraryInput, remoteRaw: any[]): MergeLibraryResult {
  // Unwrap .d (if wrapped) and dedupe remote entries by _id keeping newest _mtime
  const remoteById = new Map<string, { item: StremioLibraryItem; mtime: number }>();
  for (const entry of remoteRaw || []) {
    if (!entry || typeof entry !== 'object') continue;
    const it: StremioLibraryItem = entry.d && typeof entry.d === 'object' ? entry.d : entry;
    const id = String(it._id || entry.__id || '');
    if (!/^tt\d+$/.test(id)) continue;
    if (it.type !== 'movie' && it.type !== 'series') continue;
    const mtime = Math.max(
      parseStremioTime(it._mtime),
      parseStremioTime(entry._mtime),
      parseStremioTime(it.state?.lastWatched),
      parseStremioTime(it._ctime),
    );
    const prev = remoteById.get(id);
    if (!prev || mtime >= prev.mtime) {
      remoteById.set(id, { item: { ...it, _id: id }, mtime });
    }
  }

  const items: Record<string, Item> = { ...input.items };
  const history: Record<string, HistoryEntry> = { ...input.history };
  const syncMeta: Record<string, LocalSyncMeta> = { ...input.syncMeta };
  const staleSet = new Set<string>();

  // Index local myList and history by IMDb ID so tmdb:... items with imdbId don't duplicate
  const localListKeyByImdb = new Map<string, string>();
  const myListMap = new Map<string, Item>();
  const myListOrder: string[] = [];
  for (const it of input.myList) {
    myListMap.set(it.id, it);
    myListOrder.push(it.id);
    const tt = imdbIdOf(it);
    if (tt && !localListKeyByImdb.has(tt)) localListKeyByImdb.set(tt, it.id);
  }

  const localHistKeyByImdb = new Map<string, string>();
  for (const [k, h] of Object.entries(input.history)) {
    const tt = imdbIdOf(h.item, k);
    if (tt && !localHistKeyByImdb.has(tt)) localHistKeyByImdb.set(tt, k);
  }

  const toPrependToList: { item: Item; sortAt: number }[] = [];
  let activeRemoteLibraryCount = 0;

  for (const [id, { item: rem, mtime: remoteMtime }] of remoteById) {
    const kind: Kind = rem.type === 'series' ? 'series' : 'movie';
    const existingListKey = localListKeyByImdb.get(id);
    const existingHistKey = localHistKeyByImdb.get(id);
    const existingItem = items[existingListKey || existingHistKey || id]
      || (existingListKey ? myListMap.get(existingListKey) : undefined)
      || (existingHistKey ? history[existingHistKey]?.item : undefined);
    const mergedItem = remoteItemToAppItem(rem, existingItem);
    const storeKey = existingListKey || existingHistKey || id;
    items[storeKey] = mergedItem;

    const prevMeta = syncMeta[id];
    const inLocalList = !!existingListKey;
    const remoteSaved = !rem.removed && !rem.temp;
    const remoteExplicitRemoved = !!rem.removed && !rem.temp;
    const localListMtime = prevMeta?.inListAt || prevMeta?.mtime || 0;

    // --- 1) My List membership (newer _mtime wins) ---
    let finalInList = inLocalList;
    if (remoteSaved) {
      if (prevMeta?.removedLocally && localListMtime > remoteMtime) {
        finalInList = false;
        staleSet.add(storeKey);
      } else {
        finalInList = true;
        if (!inLocalList) {
          toPrependToList.push({ item: mergedItem, sortAt: remoteMtime || parseStremioTime(rem._ctime) });
        } else if (existingListKey) {
          myListMap.set(existingListKey, mergedItem);
        }
      }
    } else if (remoteExplicitRemoved) {
      if (inLocalList) {
        if (remoteMtime > localListMtime) {
          finalInList = false;
          myListMap.delete(existingListKey!);
        } else {
          finalInList = true;
          staleSet.add(storeKey);
        }
      }
    } else {
      // remote.removed && remote.temp (watch-only entry on Stremio)
      if (inLocalList) {
        if (prevMeta && !prevMeta.removedLocally && remoteMtime > localListMtime) {
          finalInList = false;
          myListMap.delete(existingListKey!);
        } else {
          finalInList = true;
          staleSet.add(storeKey);
        }
      }
    }
    if (finalInList) activeRemoteLibraryCount++;

    // --- 2) Watch progress / history (newer _mtime / lastWatched wins) ---
    const st = rem.state || ({} as Partial<StremioLibraryItemState>);
    const lastWatchedMs = parseStremioTime(st.lastWatched);
    const timeOffsetSec = Math.max(0, Math.round(Number(st.timeOffset || 0) / 1000));
    const durationSec = Math.max(0, Math.round(Number(st.duration || 0) / 1000));
    const timesWatched = Number(st.timesWatched || 0);
    const flaggedWatched = Number(st.flaggedWatched || 0);
    const hasRemoteProgress = lastWatchedMs > 0 || timeOffsetSec > 0 || timesWatched > 0 || flaggedWatched > 0;
    const remoteWatchTime = lastWatchedMs || (hasRemoteProgress ? remoteMtime : 0);

    const localHist = existingHistKey ? history[existingHistKey] : history[id];
    const localHistMtime = localHist?.updatedAt || 0;

    if (hasRemoteProgress && remoteWatchTime > localHistMtime) {
      const epInfo = parseEpisodeFromState(id, kind, st);
      const ratio = durationSec > 0 ? timeOffsetSec / durationSec : 0;
      const epFinished = timesWatched > 0 || flaggedWatched > 0 || ratio >= 0.9;
      const videos: Record<string, EpisodeProgress> = { ...(localHist?.videos || {}) };
      if (epInfo.videoId) {
        videos[epInfo.videoId] = {
          position: epFinished && timeOffsetSec === 0 ? 0 : timeOffsetSec,
          duration: durationSec,
          finished: epFinished,
          updatedAt: remoteWatchTime,
        };
      }
      history[storeKey] = {
        item: mergedItem,
        lastVideoId: epInfo.videoId || localHist?.lastVideoId || (kind === 'movie' ? id : ''),
        season: epInfo.season ?? localHist?.season,
        episode: epInfo.episode ?? localHist?.episode,
        epTitle: epInfo.videoId === localHist?.lastVideoId ? localHist?.epTitle : undefined,
        epThumb: epInfo.videoId === localHist?.lastVideoId ? localHist?.epThumb : undefined,
        position: timeOffsetSec,
        duration: durationSec,
        updatedAt: remoteWatchTime,
        finished: kind === 'movie' ? epFinished : false,
        videos,
      };
    } else if (localHist && localHistMtime > remoteWatchTime) {
      staleSet.add(storeKey);
    }

    // Preserve Stremio metadata for future datastorePut calls
    const mergedMtime = Math.max(remoteMtime, localListMtime, localHistMtime);
    syncMeta[id] = {
      mtime: mergedMtime,
      inListAt: finalInList !== inLocalList ? remoteMtime : (prevMeta?.inListAt ?? (finalInList ? remoteMtime : undefined)),
      removedLocally: finalInList ? false : prevMeta?.removedLocally,
      ctime: rem._ctime || prevMeta?.ctime,
      watchedField: st.watched !== undefined ? st.watched : prevMeta?.watchedField ?? null,
      overallTimeWatched: Math.max(Number(st.overallTimeWatched || 0), prevMeta?.overallTimeWatched || 0),
      timesWatched: Math.max(timesWatched, prevMeta?.timesWatched || 0),
      noNotif: st.noNotif ?? prevMeta?.noNotif ?? false,
    };
  }

  // Local-only My List items (added locally, not yet on Stremio) stay in myList and queue for push
  for (const it of input.myList) {
    const tt = imdbIdOf(it);
    if (tt && !remoteById.has(tt)) {
      staleSet.add(it.id);
      activeRemoteLibraryCount++;
    }
  }
  for (const [k, h] of Object.entries(input.history)) {
    const tt = imdbIdOf(h.item, k);
    if (tt && !remoteById.has(tt) && h.updatedAt > 0 && (syncMeta[tt]?.mtime || 0) < h.updatedAt) {
      staleSet.add(k);
    }
  }

  // Reconstruct myList: newly added remote items sorted newest-first, followed by surviving local order
  toPrependToList.sort((a, b) => b.sortAt - a.sortAt);
  const myList: Item[] = [
    ...toPrependToList.map((x) => x.item),
    ...myListOrder.map((k) => myListMap.get(k)).filter((x): x is Item => !!x),
  ];

  return {
    myList,
    history,
    items,
    syncMeta,
    libraryCount: Math.max(myList.length, activeRemoteLibraryCount),
    staleOnRemote: [...staleSet],
  };
}

/** Builds a Stremio datastorePut libraryItem payload from local Absolute Cinema state. */
export function buildStremioLibraryItem(args: {
  item: Item;
  inMyList: boolean;
  history?: HistoryEntry;
  prevMeta?: LocalSyncMeta;
  now?: number;
}): StremioLibraryItem | null {
  const { item, inMyList, history, prevMeta } = args;
  const id = imdbIdOf(item);
  if (!id) return null;
  const nowMs = args.now ?? Date.now();
  const isoNow = new Date(nowMs).toISOString();
  const posMs = history ? Math.max(0, Math.round((history.position || 0) * 1000)) : 0;
  const durMs = history ? Math.max(0, Math.round((history.duration || 0) * 1000)) : 0;
  const lastEp = history?.lastVideoId ? history.videos?.[history.lastVideoId] : undefined;
  const epFinished = item.type === 'movie' ? !!history?.finished : !!lastEp?.finished;
  const lastWatched = history?.updatedAt ? new Date(history.updatedAt).toISOString() : '';

  const removed = !inMyList;
  const temp = inMyList ? false : !prevMeta?.removedLocally;

  return {
    _id: id,
    removed,
    temp,
    _ctime: prevMeta?.ctime || isoNow,
    _mtime: isoNow,
    name: item.originalName || item.name || id,
    type: item.type,
    poster: item.poster || `https://images.metahub.space/poster/medium/${id}/img`,
    posterShape: 'poster',
    background: item.background || '',
    logo: item.logo || '',
    year: item.year || '',
    state: {
      lastWatched,
      timeWatched: posMs,
      timeOffset: posMs,
      overallTimeWatched: Math.max(prevMeta?.overallTimeWatched || 0, posMs),
      timesWatched: epFinished ? Math.max(1, prevMeta?.timesWatched || 0) : (prevMeta?.timesWatched || 0),
      flaggedWatched: epFinished ? 1 : 0,
      duration: durMs,
      video_id: history?.lastVideoId || (item.type === 'movie' && history ? id : null),
      watched: prevMeta?.watchedField ?? null,
      noNotif: prevMeta?.noNotif ?? false,
      season: history?.season ?? 0,
      episode: history?.episode ?? 0,
    },
  };
}

export function ratingToStremioLikeStatus(value: Rating | undefined): 'liked' | 'loved' | null {
  if (value === 2) return 'loved';
  if (value === 1) return 'liked';
  return null;
}

/** Merges Stremio likes (loved=2, liked=1) into local ratings while keeping local dislikes (-1). */
export function mergeStremioLikes(
  localRatings: Record<string, Rating>,
  localItems: Record<string, Item>,
  remoteLikes: StremioLikeEntry[],
  lastSyncedLikes: Record<string, 1 | 2> = {},
): { ratings: Record<string, Rating>; items: Record<string, Item>; syncedLikes: Record<string, 1 | 2> } {
  const ratings: Record<string, Rating> = { ...localRatings };
  const items: Record<string, Item> = { ...localItems };
  const nextSynced: Record<string, 1 | 2> = {};

  // Loved takes priority over liked when an id appears in both
  for (const r of remoteLikes || []) {
    if (!r || !/^tt\d+$/.test(String(r.id || ''))) continue;
    const id = String(r.id);
    const val: 1 | 2 = r.status === 'loved' ? 2 : 1;
    if (nextSynced[id] === 2) continue;
    nextSynced[id] = val;
    ratings[id] = val;
    if (!items[id]) {
      const kind: Kind = r.type === 'series' ? 'series' : 'movie';
      items[id] = {
        id,
        imdbId: id,
        type: kind,
        name: r.name || id,
        poster: `https://images.metahub.space/poster/medium/${id}/img`,
      };
    }
  }

  // If a title was previously synced from Stremio and is no longer liked/loved on Stremio, clear it
  for (const [id, prevVal] of Object.entries(lastSyncedLikes)) {
    if (!nextSynced[id] && ratings[id] === prevVal) {
      delete ratings[id];
    }
  }

  return { ratings, items, syncedLikes: nextSynced };
}

// ---------- local sync metadata persistence ----------
const SYNC_META_KEY = 'ac-stremio-sync-meta';
const SYNC_LIKES_KEY = 'ac-stremio-synced-likes';
const REMOTE_ADDONS_KEY = 'ac-stremio-remote-addons';

function readJsonStorage<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key: string, val: unknown) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch { /* storage full */ }
}

const stremioMetaListeners = new Set<() => void>();
export function onStremioMetaChange(cb: () => void): () => void {
  stremioMetaListeners.add(cb);
  return () => { stremioMetaListeners.delete(cb); };
}
export function getStremioMetaSnapshot(): { syncMeta: Record<string, LocalSyncMeta>; syncedLikes: Record<string, 1 | 2> } {
  return { syncMeta: { ...getSyncMeta() }, syncedLikes: { ...getSyncedLikes() } };
}
export function applyRemoteStremioMeta(syncMeta: Record<string, LocalSyncMeta>, syncedLikes: Record<string, 1 | 2>) {
  syncMetaCache = { ...syncMeta };
  syncedLikesCache = { ...syncedLikes };
  writeJsonStorage(SYNC_META_KEY, syncMetaCache);
  writeJsonStorage(SYNC_LIKES_KEY, syncedLikesCache);
}

let syncMetaCache: Record<string, LocalSyncMeta> | null = null;
function getSyncMeta(): Record<string, LocalSyncMeta> {
  return (syncMetaCache ??= readJsonStorage<Record<string, LocalSyncMeta>>(SYNC_META_KEY, {}));
}
function saveSyncMeta(m: Record<string, LocalSyncMeta>) {
  syncMetaCache = m;
  writeJsonStorage(SYNC_META_KEY, m);
  stremioMetaListeners.forEach((cb) => cb());
}

let syncedLikesCache: Record<string, 1 | 2> | null = null;
function getSyncedLikes(): Record<string, 1 | 2> {
  return (syncedLikesCache ??= readJsonStorage<Record<string, 1 | 2>>(SYNC_LIKES_KEY, {}));
}
function saveSyncedLikes(m: Record<string, 1 | 2>) {
  syncedLikesCache = m;
  writeJsonStorage(SYNC_LIKES_KEY, m);
  stremioMetaListeners.forEach((cb) => cb());
}

let remoteAddonsCache: StremioAddonDescriptor[] | null = null;
function getRemoteAddons(): StremioAddonDescriptor[] {
  return (remoteAddonsCache ??= readJsonStorage<StremioAddonDescriptor[]>(REMOTE_ADDONS_KEY, []));
}
function saveRemoteAddons(list: StremioAddonDescriptor[]) {
  remoteAddonsCache = list;
  writeJsonStorage(REMOTE_ADDONS_KEY, list);
}

// ---------- reactive sync status for UI ----------
let syncStatus: SyncStatusState = { syncing: false, error: null, expired: false };
const statusListeners = new Set<() => void>();
function setSyncStatus(patch: Partial<SyncStatusState>) {
  syncStatus = { ...syncStatus, ...patch };
  statusListeners.forEach((l) => l());
}
export function useStremioSyncStatus(): SyncStatusState {
  return useSyncExternalStore(
    (cb) => { statusListeners.add(cb); return () => statusListeners.delete(cb); },
    () => syncStatus,
  );
}

// ---------- low-level backend API calls ----------
function isAuthError(res: any, status: number): boolean {
  if (status === 401 || status === 403) return true;
  const code = res?.error?.code;
  const msg = String(res?.error?.message || res?.error || '');
  return code === 1 || code === 2 || /session|not logged|invalid auth|unauthorized/i.test(msg);
}

async function stremioApiCall(method: string, payload: Record<string, unknown>, opts: { keepalive?: boolean } = {}) {
  const call = await getApi();
  const r = await call('/api/stremio-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, payload }),
    keepalive: opts.keepalive,
  });
  const data = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, data };
}

async function fetchManifestViaApi(url: string): Promise<Record<string, any> | undefined> {
  try {
    const call = await getApi();
    const r = await call(`/api/fetch?url=${encodeURIComponent(url)}&ttl=3600`);
    if (!r.ok) return undefined;
    const j = await r.json();
    return j && typeof j === 'object' && j.id && j.resources ? j : undefined;
  } catch {
    return undefined;
  }
}

// ---------- account operations ----------
export async function login(email: string, password: string): Promise<{ account: StremioAccountInfo; summary: SyncSummary }> {
  const cleanEmail = email.trim();
  if (!cleanEmail || !password) throw Object.assign(new Error('credentials'), { code: 'INVALID_CREDENTIALS' });

  const { ok, status, data } = await stremioApiCall('login', {
    type: 'Login',
    email: cleanEmail,
    password,
    facebook: false,
  });

  const authKey = data?.result?.authKey;
  if (!ok || !authKey || typeof authKey !== 'string') {
    const invalid = isAuthError(data, status) || status === 400 || !!data?.error;
    throw Object.assign(new Error(invalid ? 'invalid' : 'network'), { code: invalid ? 'INVALID_CREDENTIALS' : 'NETWORK' });
  }

  const user = data?.result?.user || {};
  const account: StremioAccountInfo = {
    authKey,
    email: typeof user.email === 'string' && user.email ? user.email : cleanEmail,
    name: typeof user.fullname === 'string' && user.fullname.trim() ? user.fullname.trim() : undefined,
    avatar: typeof user.avatar === 'string' && /^https?:\/\//.test(user.avatar) ? user.avatar : undefined,
  };

  applyingRemote = true;
  try {
    updateSettings({ stremio: account });
    lastObservedState = getState();
  } finally {
    applyingRemote = false;
  }

  setSyncStatus({ expired: false, error: null });
  initStremioSync(false);
  const summary = await syncNow();
  return { account: getState().settings.stremio || account, summary: summary || { addons: 0, library: 0, likes: 0 } };
}

export async function logout(): Promise<void> {
  const authKey = getState().settings.stremio?.authKey;
  clearTimers();
  pendingListIds.clear();
  pendingProgressIds.clear();

  applyingRemote = true;
  try {
    updateSettings({ stremio: null });
    lastObservedState = getState();
  } finally {
    applyingRemote = false;
  }

  saveSyncMeta({});
  saveSyncedLikes({});
  saveRemoteAddons([]);
  syncedAuthKey = '';
  setSyncStatus({ syncing: false, error: null, expired: false });

  if (authKey) {
    stremioApiCall('logout', { type: 'Logout', authKey }).catch(() => {});
  }
}

export async function getUser(authKeyOverride?: string): Promise<Omit<StremioAccountInfo, 'authKey'> | null> {
  const cur = getState().settings.stremio;
  const authKey = authKeyOverride || cur?.authKey;
  if (!authKey) return null;

  const { ok, status, data } = await stremioApiCall('getUser', { type: 'GetUser', authKey });
  if (!ok || !data?.result) {
    if (isAuthError(data, status)) setSyncStatus({ expired: true });
    return null;
  }
  const u = data.result;
  const info: Omit<StremioAccountInfo, 'authKey'> = {
    email: typeof u.email === 'string' && u.email ? u.email : cur?.email || '',
    name: typeof u.fullname === 'string' && u.fullname.trim() ? u.fullname.trim() : undefined,
    avatar: typeof u.avatar === 'string' && /^https?:\/\//.test(u.avatar) ? u.avatar : undefined,
  };

  if (cur && cur.authKey === authKey && (cur.email !== info.email || cur.name !== info.name || cur.avatar !== info.avatar)) {
    applyingRemote = true;
    try {
      updateSettings({ stremio: { ...cur, ...info } });
      lastObservedState = getState();
    } finally {
      applyingRemote = false;
    }
  }
  return info;
}

// ---------- full sync (addons + library + likes) ----------
let inflightSync: Promise<SyncSummary | null> | null = null;
let syncedAuthKey = '';

export async function syncNow(): Promise<SyncSummary | null> {
  const cur = getState().settings.stremio;
  if (!cur?.authKey) return null;
  if (inflightSync) return inflightSync;

  const authKey = cur.authKey;
  inflightSync = (async (): Promise<SyncSummary | null> => {
    setSyncStatus({ syncing: true, error: null });
    try {
      const call = await getApi();
      const [addonsRes, libRes, likesRes] = await Promise.all([
        stremioApiCall('addonCollectionGet', { type: 'AddonCollectionGet', authKey, update: true }),
        stremioApiCall('datastoreGet', { authKey, collection: 'libraryItem', ids: [], all: true }),
        call('/api/stremio-likes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authKey }),
        }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);

      // Abort if user signed out while sync was in flight
      if (getState().settings.stremio?.authKey !== authKey) return null;

      if (isAuthError(addonsRes.data, addonsRes.status) || isAuthError(libRes.data, libRes.status)) {
        setSyncStatus({ syncing: false, expired: true, error: 'EXPIRED' });
        return null;
      }

      if (!addonsRes.ok && !libRes.ok) {
        setSyncStatus({ syncing: false, error: 'NETWORK' });
        return null;
      }

      let syncedAddons = getState().settings.addons.length;
      const remoteAddons = Array.isArray(addonsRes.data?.result?.addons)
        ? (addonsRes.data.result.addons as StremioAddonDescriptor[])
        : null;
      let nextAddonUrls: string[] | null = null;
      if (remoteAddons) {
        saveRemoteAddons(remoteAddons);
        nextAddonUrls = extractSyncAddonUrls(remoteAddons);
        syncedAddons = nextAddonUrls.length;
      }

      const remoteLibItems = Array.isArray(libRes.data?.result) ? libRes.data.result : null;
      const remoteLikes: StremioLikeEntry[] | null = Array.isArray(likesRes?.ratings) ? likesRes.ratings : null;

      let staleToPush: string[] = [];
      let syncedLibrary = getState().myList.length;
      let syncedLikesCount = Object.keys(getSyncedLikes()).length;

      applyingRemote = true;
      try {
        setState((s) => {
          let myList = s.myList;
          let history = s.history;
          let items = s.items;
          let ratings = s.ratings;
          const settings = { ...s.settings };

          if (nextAddonUrls) {
            settings.addons = nextAddonUrls;
          }

          if (remoteLibItems) {
            const merged = mergeStremioLibrary(
              { myList, history, items, syncMeta: getSyncMeta() },
              remoteLibItems,
            );
            myList = merged.myList;
            history = merged.history;
            items = merged.items;
            syncedLibrary = merged.libraryCount;
            staleToPush = merged.staleOnRemote;
            saveSyncMeta(merged.syncMeta);
          }

          if (remoteLikes) {
            const mergedLikes = mergeStremioLikes(ratings, items, remoteLikes, getSyncedLikes());
            ratings = mergedLikes.ratings;
            items = mergedLikes.items;
            syncedLikesCount = Object.keys(mergedLikes.syncedLikes).length;
            saveSyncedLikes(mergedLikes.syncedLikes);
          }

          if (settings.stremio && settings.stremio.authKey === authKey) {
            settings.stremio = {
              ...settings.stremio,
              lastSyncAt: Date.now(),
              syncedAddons,
              syncedLibrary,
            };
          }

          return { ...s, settings, myList, history, items, ratings };
        });
        lastObservedState = getState();
      } finally {
        applyingRemote = false;
      }

      syncedAuthKey = authKey;
      setSyncStatus({ syncing: false, error: null, expired: false });

      // Push any locally-newer items back up to Stremio (capped per batch)
      if (staleToPush.length > 0) {
        pushLibraryItems(staleToPush.slice(0, 50)).catch(() => {});
      }

      // Refresh user display info quietly
      getUser(authKey).catch(() => {});

      return { addons: syncedAddons, library: syncedLibrary, likes: syncedLikesCount };
    } catch {
      setSyncStatus({ syncing: false, error: 'NETWORK' });
      return null;
    } finally {
      inflightSync = null;
    }
  })();

  return inflightSync;
}

// ---------- push changes to Stremio ----------
export async function pushAddonsToStremio(addonUrls?: string[]): Promise<boolean> {
  const cur = getState().settings.stremio;
  if (!cur?.authKey) return false;
  const authKey = cur.authKey;
  const urls = addonUrls ?? getState().settings.addons;

  let prevRemote = getRemoteAddons();
  if (!prevRemote.length) {
    const existing = await stremioApiCall('addonCollectionGet', { type: 'AddonCollectionGet', authKey, update: true }).catch(() => null);
    if (Array.isArray(existing?.data?.result?.addons)) {
      prevRemote = existing.data.result.addons;
      saveRemoteAddons(prevRemote);
    }
  }

  const fetched: Record<string, Record<string, any> | undefined> = {};
  await Promise.all(urls.map(async (u) => {
    const m = await fetchManifestViaApi(u);
    if (m) fetched[u] = m;
  }));

  const descriptors = mergeAddonDescriptorsForPush(urls, fetched, prevRemote);
  const { ok, status, data } = await stremioApiCall('addonCollectionSet', {
    type: 'AddonCollectionSet',
    authKey,
    addons: descriptors,
  });
  if (!ok) {
    if (isAuthError(data, status)) setSyncStatus({ expired: true });
    return false;
  }

  saveRemoteAddons(descriptors);
  const latest = getState().settings.stremio;
  if (latest && latest.authKey === authKey) {
    applyingRemote = true;
    try {
      updateSettings({
        stremio: { ...latest, lastSyncAt: Date.now(), syncedAddons: extractSyncAddonUrls(descriptors).length },
      });
      lastObservedState = getState();
    } finally {
      applyingRemote = false;
    }
  }
  return true;
}

async function pushLibraryItems(itemKeys: string[], keepalive = false): Promise<boolean> {
  const cur = getState().settings.stremio;
  if (!cur?.authKey || !itemKeys.length) return false;
  const authKey = cur.authKey;
  const s = getState();
  const meta = getSyncMeta();
  const now = Date.now();
  const changes: StremioLibraryItem[] = [];
  const seenImdb = new Set<string>();

  for (const key of itemKeys) {
    const listItem = s.myList.find((x) => x.id === key || x.imdbId === key);
    const histEntry = s.history[key] || Object.values(s.history).find((h) => h.item.imdbId === key);
    const item = listItem || histEntry?.item || s.items[key] || Object.values(s.items).find((x) => x.imdbId === key);
    if (!item) continue;
    const tt = imdbIdOf(item, key);
    if (!tt || seenImdb.has(tt)) continue;
    seenImdb.add(tt);
    const built = buildStremioLibraryItem({
      item,
      inMyList: !!listItem,
      history: histEntry,
      prevMeta: meta[tt],
      now,
    });
    if (!built) continue;
    changes.push(built);
    meta[tt] = {
      ...meta[tt],
      mtime: now,
      ctime: built._ctime,
      inListAt: listItem ? (meta[tt]?.inListAt || now) : meta[tt]?.inListAt,
      removedLocally: !listItem && !!meta[tt]?.removedLocally,
      overallTimeWatched: built.state.overallTimeWatched,
      timesWatched: built.state.timesWatched,
    };
  }

  if (!changes.length) return true;
  saveSyncMeta(meta);

  const { ok, status, data } = await stremioApiCall(
    'datastorePut',
    { authKey, collection: 'libraryItem', changes },
    { keepalive },
  );
  if (!ok) {
    if (isAuthError(data, status)) setSyncStatus({ expired: true });
    return false;
  }

  const latest = getState().settings.stremio;
  if (latest && latest.authKey === authKey) {
    applyingRemote = true;
    try {
      updateSettings({ stremio: { ...latest, lastSyncAt: Date.now(), syncedLibrary: getState().myList.length } });
      lastObservedState = getState();
    } finally {
      applyingRemote = false;
    }
  }
  return true;
}

async function pushLikeChange(itemId: string, nextVal: Rating | undefined, prevVal: Rating | undefined, stateSnap: AppState) {
  const authKey = stateSnap.settings.stremio?.authKey;
  if (!authKey) return;
  // Don't ping likes.stremio.com when disliking an item that wasn't liked/loved
  if (nextVal === -1 && prevVal !== 1 && prevVal !== 2) return;

  const item = stateSnap.items[itemId]
    || stateSnap.myList.find((x) => x.id === itemId)
    || stateSnap.history[itemId]?.item;
  const mediaId = imdbIdOf(item, itemId);
  if (!mediaId) return;
  const mediaType: Kind = item?.type === 'series' ? 'series' : 'movie';
  const status = ratingToStremioLikeStatus(nextVal);

  try {
    const call = await getApi();
    const r = await call('/api/stremio-like-send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authToken: authKey, mediaId, mediaType, status }),
    });
    if (r.ok) {
      const synced = { ...getSyncedLikes() };
      if (nextVal === 1 || nextVal === 2) synced[mediaId] = nextVal;
      else delete synced[mediaId];
      saveSyncedLikes(synced);
    }
  } catch { /* ignore transient network failures */ }
}

// ---------- store subscription & debounced sync queue ----------
const PROGRESS_DEBOUNCE_MS = 30_000;
const LIST_DEBOUNCE_MS = 500;
const ADDONS_DEBOUNCE_MS = 400;

let started = false;
let applyingRemote = false;
let lastObservedState: AppState | null = null;

const pendingListIds = new Set<string>();
const pendingProgressIds = new Set<string>();
let listTimer: ReturnType<typeof setTimeout> | undefined;
let progressTimer: ReturnType<typeof setTimeout> | undefined;
let addonsTimer: ReturnType<typeof setTimeout> | undefined;
let quickCheckTimer: ReturnType<typeof setTimeout> | undefined;

function clearTimers() {
  clearTimeout(listTimer); listTimer = undefined;
  clearTimeout(progressTimer); progressTimer = undefined;
  clearTimeout(addonsTimer); addonsTimer = undefined;
  clearTimeout(quickCheckTimer); quickCheckTimer = undefined;
}

function flushListPuts(keepalive = false) {
  clearTimeout(listTimer);
  listTimer = undefined;
  if (!pendingListIds.size) return;
  const ids = [...pendingListIds];
  pendingListIds.clear();
  pushLibraryItems(ids, keepalive).catch(() => {});
}

function flushProgressPuts(keepalive = false) {
  clearTimeout(progressTimer);
  progressTimer = undefined;
  if (!pendingProgressIds.size) return;
  const ids = [...pendingProgressIds];
  pendingProgressIds.clear();
  pushLibraryItems(ids, keepalive).catch(() => {});
}

export function flushPendingSync(keepalive = false) {
  checkStoreChanges();
  flushListPuts(keepalive);
  flushProgressPuts(keepalive);
}

/** Called from Settings when addons are installed or removed for immediate sync. */
export function notifyAddonsChanged() {
  if (!getState().settings.stremio?.authKey) return;
  clearTimeout(addonsTimer);
  addonsTimer = setTimeout(() => {
    addonsTimer = undefined;
    pushAddonsToStremio().catch(() => {});
  }, ADDONS_DEBOUNCE_MS);
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function checkStoreChanges() {
  if (applyingRemote) return;
  const next = getState();
  if (!lastObservedState) {
    lastObservedState = next;
    if (next.settings.stremio?.authKey && syncedAuthKey !== next.settings.stremio.authKey) {
      syncNow().catch(() => {});
    }
    return;
  }
  if (next === lastObservedState) return;

  const prev = lastObservedState;
  lastObservedState = next;

  const authKey = next.settings.stremio?.authKey;
  if (!authKey) return;

  // If authKey was just hydrated by loadFromServer(), run startup sync once
  if (authKey !== prev.settings.stremio?.authKey && syncedAuthKey !== authKey) {
    syncNow().catch(() => {});
    return;
  }

  // Profile switch replaces myList/history/ratings in bulk: don't push as edits
  if (prev.activeProfile !== next.activeProfile) return;

  // 1) Addons installed/removed
  if (!sameStringArray(prev.settings.addons, next.settings.addons)) {
    notifyAddonsChanged();
  }

  // 2) My List additions / removals
  if (prev.myList !== next.myList) {
    const prevSet = new Set(prev.myList.map((x) => x.id));
    const nextSet = new Set(next.myList.map((x) => x.id));
    const meta = getSyncMeta();
    const now = Date.now();
    let metaDirty = false;
    for (const it of next.myList) {
      if (!prevSet.has(it.id)) {
        const tt = imdbIdOf(it);
        if (tt) {
          meta[tt] = { ...meta[tt], mtime: now, inListAt: now, removedLocally: false };
          metaDirty = true;
        }
        pendingListIds.add(it.id);
      }
    }
    for (const it of prev.myList) {
      if (!nextSet.has(it.id)) {
        const tt = imdbIdOf(it);
        if (tt) {
          meta[tt] = { ...meta[tt], mtime: now, inListAt: now, removedLocally: true };
          metaDirty = true;
        }
        pendingListIds.add(it.id);
      }
    }
    if (metaDirty) saveSyncMeta(meta);
    if (pendingListIds.size) {
      clearTimeout(listTimer);
      listTimer = setTimeout(() => flushListPuts(false), LIST_DEBOUNCE_MS);
    }
  }

  // 3) Watch progress / history updates (debounced every 30s; flushed on pause / leave)
  if (prev.history !== next.history) {
    for (const [id, entry] of Object.entries(next.history)) {
      if (prev.history[id] !== entry) pendingProgressIds.add(id);
    }
    if (pendingProgressIds.size && !progressTimer) {
      progressTimer = setTimeout(() => flushProgressPuts(false), PROGRESS_DEBOUNCE_MS);
    }
  }

  // 4) Ratings (like / love / clear)
  if (prev.ratings !== next.ratings) {
    const allIds = new Set([...Object.keys(prev.ratings), ...Object.keys(next.ratings)]);
    for (const id of allIds) {
      if (prev.ratings[id] !== next.ratings[id]) {
        pushLikeChange(id, next.ratings[id], prev.ratings[id], next);
      }
    }
  }
}

function scheduleQuickCheck() {
  if (quickCheckTimer) return;
  quickCheckTimer = setTimeout(() => {
    quickCheckTimer = undefined;
    checkStoreChanges();
  }, 80);
}

/** Resets Stremio sync observer baseline after switching device account profiles. */
export function resetStremioSyncBaseline() {
  clearTimers();
  pendingListIds.clear();
  pendingProgressIds.clear();
  const s = getState();
  lastObservedState = s;
  syncedAuthKey = s.settings.stremio?.authKey || '';
}

/** Starts background store observation and (when signed in) runs startup sync once. */
export function initStremioSync(runInitialSync = true) {
  if (typeof window === 'undefined') return;
  if (!started) {
    started = true;
    lastObservedState = getState();
    // Event-driven store observation (no 1.5s background polling that causes periodic TV frame drops)
    onStoreChange(() => scheduleQuickCheck());
    // One-shot check after server hydration in case authKey arrived via loadFromServer()
    window.setTimeout(checkStoreChanges, 2500);
    // Flush progress immediately when playback pauses (capture phase catches non-bubbling <video> pause)
    document.addEventListener('pause', () => {
      window.setTimeout(() => flushPendingSync(false), 150);
    }, true);
    window.addEventListener('hashchange', () => flushPendingSync(false));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPendingSync(true);
    });
    window.addEventListener('pagehide', () => flushPendingSync(true));
  }

  const authKey = getState().settings.stremio?.authKey;
  if (runInitialSync && authKey && syncedAuthKey !== authKey) {
    syncNow().catch(() => {});
  }
}

// Fallback bootstrap if user enters directly on a route other than Browse/Settings
if (typeof window !== 'undefined') {
  window.setTimeout(() => initStremioSync(true), 1200);
}
