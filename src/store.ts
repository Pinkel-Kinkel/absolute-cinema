import { historyFor, historyIds, sameTitle } from './lib/historyIndex.ts';
import { parseVideoIdEpisode } from './lib/newEpisode.ts';
import { useSyncExternalStore } from 'react';
import type { AppState, Item, Meta, HistoryEntry, WatchLogEntry, Settings, IndexEntry, AudioLang, SubPref, Rating, ProfileMeta, ProfileData } from './types';
import { PROFILE_PREFS } from './types.ts';

let apiFn: typeof import('./api/backendClient').api | null = null;
async function getApi() {
  return (apiFn ??= (await import('./api/backendClient')).api);
}

export const OPENSUBTITLES_ADDON = 'https://opensubtitles-v3.strem.io/manifest.json';

// Keys built into the app at build time (GitHub secrets -> VITE_*), so nobody has to find API keys.
// Real-Debrid is never built in: it is personal and stays the user's own.
const env = ((import.meta as any).env || {}) as Record<string, string | undefined>;
export const BUILT_IN_KEYS = {
  tmdbKey: env.VITE_TMDB_KEY || '',
  omdbKey: env.VITE_OMDB_KEY || '',
  mdblistKey: env.VITE_MDBLIST_KEY || '',
  geminiKey: env.VITE_GEMINI_KEY || '',
} as const;

export const DEFAULT_SETTINGS: Settings = {
  lang: 'he',
  tmdbKey: BUILT_IN_KEYS.tmdbKey,
  omdbKey: BUILT_IN_KEYS.omdbKey,
  mdblistKey: BUILT_IN_KEYS.mdblistKey,
  addons: [OPENSUBTITLES_ADDON],
  subtitleSize: 1,
  preferredSub: 'heb',
  animeAudio: 'ja',
  autoplayNext: true,
  defaultQuality: 1080,
  subColor: 'white',
  subBackground: 0,
  reduceMotion: false,
  appName: '',
  appLogo: '',
  appNameColor: 'gradient',
  appNameFont: 'sans',
  spotlightOn: true,
  spotlightCatalogs: [],
  spotlightRows: false,
};

const defaults: AppState = {
  settings: { ...DEFAULT_SETTINGS },
  myList: [],
  history: {},
  watchLog: [],
  ratings: {},
  items: {},
  seriesPrefs: {},
  profiles: [{ id: 'p1', name: 'אני', color: '#e50914' }],
  activeProfile: 'p1',
  otherProfiles: {},
};

let state: AppState = load();
const listeners = new Set<() => void>();
const localChangeListeners = new Set<(prev: AppState, next: AppState) => void>();
const historyClearListeners = new Set<(at: number) => void>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let serverLoaded = false;

function load(): AppState {
  try {
    const raw = localStorage.getItem('ac-state');
    if (raw) return merge(JSON.parse(raw));
  } catch { /* ignore */ }
  return structuredClone(defaults);
}

// image.tmdb.org times out on some networks, so saved image addresses switch to the wsrv.nl WebP proxy (see api/tmdb.ts).
const TMDB_IMG = /https?:\/\/image\.tmdb\.org\/([^"\\\s]+)/g;
const WSRV_TMDB_IMG = /https:\/\/wsrv\.nl\/\?url=image\.tmdb\.org\/([^"\\\s]+)/g;
export function viaImageProxy<T>(s: T): T {
  const text = JSON.stringify(s);
  if (!text || !text.includes('image.tmdb.org/')) return s;
  const addWebp = (rest: string) =>
    /(?:^|[?&])output=/i.test(rest) || /\.svg(?:$|[?&])/i.test(rest)
      ? rest
      : `${rest}&output=webp`;
  const next = text
    .replace(TMDB_IMG, (_m, rest: string) => `https://wsrv.nl/?url=image.tmdb.org/${addWebp(rest)}`)
    .replace(WSRV_TMDB_IMG, (_m, rest: string) => `https://wsrv.nl/?url=image.tmdb.org/${addWebp(rest)}`);
  return next === text ? s : JSON.parse(next);
}

function merge(saved: Partial<AppState>): AppState {
  const s = viaImageProxy(saved);
  const out = {
    ...structuredClone(defaults),
    ...s,
    settings: { ...defaults.settings, ...(s.settings || {}) },
  };
  // Migrate untouched legacy default box opacity (0.42) to transparent outline-only subtitles.
  if (out.settings.subBackground === 0.42) out.settings.subBackground = 0;
  // an empty key falls back to the built-in one
  for (const k of Object.keys(BUILT_IN_KEYS) as (keyof typeof BUILT_IN_KEYS)[]) {
    if (!out.settings[k] && BUILT_IN_KEYS[k]) (out.settings as any)[k] = BUILT_IN_KEYS[k];
  }
  delete (out as any).searchIndex; // older copies kept the index here
  return out;
}

export async function loadFromServer() {
  try {
    const call = await getApi();
    const r = await call('/api/state');
    const s = await r.json();
    const localAt = (state as any).savedAt || 0;
    if (s && s.settings && (s.savedAt || 0) >= localAt) {
      state = merge(s);
      emit(false);
    } else {
      serverLoaded = true;
      flush(); // first run, or this browser has newer changes: put them on disk
    }
  } catch { /* server not reachable: localStorage only */ }
  serverLoaded = true;
}

let dirty = false;
let localDirty = false;
let localIdleId = 0;
let serializedState: AppState | undefined;
let serializedBody = '';
function serializeState() {
  if (serializedState !== state) {
    serializedBody = JSON.stringify(state);
    serializedState = state;
  }
  return serializedBody;
}
function writeLocal() {
  localDirty = false;
  try { localStorage.setItem('ac-state', serializeState()); } catch { /* full */ }
}
function flush() {
  if (localDirty) writeLocal();
  if (!serverLoaded || !dirty || !apiFn) return;
  dirty = false;
  clearTimeout(saveTimer);
  const body = serializeState();
  apiFn('/api/state', { method: 'PUT', body, headers: { 'Content-Type': 'application/json' }, keepalive: body.length < 60000 }).catch(() => { dirty = true; });
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flush);
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

function persist(stampSavedAt = true) {
  if (stampSavedAt) state = { ...state, savedAt: Date.now() } as AppState;
  dirty = true;
  localDirty = true;
  if (typeof window === 'undefined') return;
  // Defer JSON.stringify + localStorage write off the video playback frame.
  if (!localIdleId) {
    const ric = (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout: number }) => number) | undefined;
    if (ric) localIdleId = ric(() => { localIdleId = 0; if (localDirty) writeLocal(); }, { timeout: 1500 });
    else localIdleId = window.setTimeout(() => { localIdleId = 0; if (localDirty) writeLocal(); }, 50);
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 1500);
}

function emit(save = true) {
  if (save) persist();
  listeners.forEach((l) => l());
}

export function getState() { return state; }

export function onStoreChange(cb: (prev: AppState, next: AppState) => void): () => void {
  localChangeListeners.add(cb);
  return () => { localChangeListeners.delete(cb); };
}

export function onHistoryCleared(cb: (at: number) => void): () => void {
  historyClearListeners.add(cb);
  return () => { historyClearListeners.delete(cb); };
}

/** Applies a merged cloud snapshot into store + localStorage + PC server without echoing back to cloud sync. */
export function applyRemoteStoreState(next: Partial<AppState>) {
  state = merge(next);
  persist();
  listeners.forEach((l) => l());
}

/** Replaces the in-memory store when switching accounts on this device (does not echo as local edits). */
export function replaceStoreForAccountSwitch(next: Partial<AppState>, opts: { preserveSavedAt?: boolean } = {}) {
  state = merge(next);
  if (!opts.preserveSavedAt && !next.savedAt) {
    delete state.savedAt;
  }
  persist(Boolean(opts.preserveSavedAt && state.savedAt));
  listeners.forEach((l) => l());
}

export function setState(fn: (s: AppState) => AppState) {
  const prev = state;
  const next = fn(prev);
  state = next;
  emit();
  if (next !== prev) localChangeListeners.forEach((cb) => cb(prev, state));
}

export function useStore<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => selector(state),
  );
}

// ---------- actions ----------
export function updateSettings(patch: Partial<Settings>) {
  setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
}

function snapshot(item: Item): Item {
  const { id, type, name, originalName, originalLanguage, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast, director, country, anime, logo, heArticle } = item;
  return { id, type, name, originalName, originalLanguage, poster, background, year, genres, imdbRating, imdbId, tmdbId, cast: cast?.slice(0, 6), director, country, anime, logo, heArticle };
}

export function rememberItem(item: Item) {
  setState((s) => ({ ...s, items: { ...s.items, [item.id]: snapshot(item) } }));
}

/** A saved title the user has really watched (a film played to the end; series stay until marked). */
/** Series: remember whether every released episode was watched (for the check mark on its poster). */
export function setSeriesAllWatched(item: Item, done: boolean) {
  setState((s) => {
    // under every id the series is saved by, or a poster with the other id keeps the old answer
    const ids = historyIds(s.history, item).filter((id) => !!s.history[id].allWatched !== done);
    if (!ids.length) return s;
    const history = { ...s.history };
    for (const id of ids) history[id] = { ...history[id], allWatched: done };
    return { ...s, history };
  });
}

export function isItemWatched(s: Pick<AppState, 'history'>, it: Item): boolean {
  return !!historyFor(s.history, it)?.finished;
}

export function toggleMyList(item: Item) {
  setState((s) => {
    const has = s.myList.some((x) => sameTitle(x, item));
    return {
      ...s,
      myList: has ? s.myList.filter((x) => !sameTitle(x, item)) : [snapshot(item), ...s.myList],
      items: { ...s.items, [item.id]: snapshot(item) },
    };
  });
}

export function rate(item: Item, value: Rating) {
  setState((s) => {
    const ratings = { ...s.ratings };
    if (ratings[item.id] === value) delete ratings[item.id];
    else ratings[item.id] = value;
    return { ...s, ratings, items: { ...s.items, [item.id]: snapshot(item) } };
  });
}

export function localDate(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface TimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

/** Parse a metadata runtime string ("180 min", "1h 42m", "45") into seconds. */
export function parseRuntimeSeconds(runtime?: string | number): number {
  if (typeof runtime === 'number') return Number.isFinite(runtime) && runtime > 0 ? runtime : 0;
  if (!runtime || typeof runtime !== 'string') return 0;
  const hm = /(\d+)\s*(?:h|hr|hrs|hours?|שע[׳']?)\s*(?:(\d+)\s*(?:m|min|mins|minutes?|דק[׳']?))?/i.exec(runtime);
  if (hm) return Number(hm[1]) * 3600 + (hm[2] ? Number(hm[2]) * 60 : 0);
  const m = /(\d+)/.exec(runtime);
  return m && Number(m[1]) > 0 ? Number(m[1]) * 60 : 0;
}

/** Merge overlapping/adjacent [start, end] playback intervals. */
export function mergePlayedRanges(
  ...inputs: Array<TimeRangesLike | Array<[number, number]> | null | undefined>
): Array<[number, number]> {
  const raw: Array<[number, number]> = [];
  for (const src of inputs) {
    if (!src) continue;
    if (Array.isArray(src)) {
      for (const pair of src) {
        if (!pair) continue;
        const s = Math.max(0, pair[0]), e = pair[1];
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) raw.push([s, e]);
      }
    } else if (typeof src.length === 'number') {
      for (let i = 0; i < src.length; i++) {
        const s = Math.max(0, src.start(i)), e = src.end(i);
        if (Number.isFinite(s) && Number.isFinite(e) && e > s) raw.push([s, e]);
      }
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

/** Total distinct seconds covered by played ranges. */
export function sumPlayedRanges(
  ranges: TimeRangesLike | Array<[number, number]> | null | undefined,
): number {
  let total = 0;
  for (const [s, e] of mergePlayedRanges(ranges)) total += e - s;
  return total;
}

const MIN_WATCH_SEC = 600; // 10 minutes
const FINISHED_WATCH_RATIO = 0.9; // really watched: 90% of it actually played
const CREDITS_WATCH_RATIO = 0.8; // or most of it played and the end credits reached

/** Watched = really watched: 90% played, or 80% played and the credits reached. Peeks and seeking never count. */
export function isWatchFinished(args: {
  type: Item['type'];
  position: number;
  duration: number;
  watchedSec: number;
}): boolean {
  const { type, position, duration, watchedSec } = args;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (!Number.isFinite(watchedSec) || watchedSec <= 0) return false;
  const watched = Math.min(watchedSec, duration);
  if (watched < MIN_WATCH_SEC) return false;
  const ratio = watched / duration;
  if (ratio >= FINISHED_WATCH_RATIO) return true;
  // credits: last ~8% of a film (at least 5 min), last 3 min of an episode
  const tail = type === 'movie' ? Math.max(300, duration * 0.08) : Math.min(180, duration * 0.1);
  return ratio >= CREDITS_WATCH_RATIO && Number.isFinite(position) && position >= duration - tail;
}

// Per-video played ranges merged across sessions so multi-session watches still finish accurately
// without counting seek-only peeks.
const RANGES_KEY = 'ac-watched-ranges';
let watchedRangesMap: Record<string, Array<[number, number]>> = (() => {
  try { return JSON.parse(localStorage.getItem(RANGES_KEY) || '{}') || {}; } catch { return {}; }
})();
const watchedRangesListeners = new Set<(map: Record<string, Array<[number, number]>>) => void>();
export function getWatchedRanges(): Record<string, Array<[number, number]>> { return watchedRangesMap; }
export function onWatchedRangesChange(cb: (map: Record<string, Array<[number, number]>>) => void): () => void {
  watchedRangesListeners.add(cb);
  return () => { watchedRangesListeners.delete(cb); };
}
export function applyRemoteWatchedRanges(next: Record<string, Array<[number, number]>>) {
  watchedRangesMap = { ...next };
  saveWatchedRanges(false);
}
function saveWatchedRanges(notify = true) {
  if (typeof window !== 'undefined') {
    try {
      const keys = Object.keys(watchedRangesMap);
      if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete watchedRangesMap[k];
      localStorage.setItem(RANGES_KEY, JSON.stringify(watchedRangesMap));
    } catch { /* ignore */ }
  }
  if (notify) watchedRangesListeners.forEach((cb) => cb(watchedRangesMap));
}

export function recordProgress(args: {
  item: Item;
  videoId: string;
  season?: number;
  episode?: number;
  epTitle?: string;
  epThumb?: string;
  position: number;
  duration: number;
  runtimeSec?: number;
  watchedSec?: number;
  playedRanges?: TimeRangesLike | Array<[number, number]>;
}) {
  const { item, videoId, position, duration } = args;
  const runtimeSec = args.runtimeSec ?? parseRuntimeSeconds((item as Meta).runtime);
  const elDur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const rtDur = Number.isFinite(runtimeSec) && runtimeSec > 0 ? runtimeSec : 0;
  const effDuration = Math.max(elDur, rtDur);
  if (!effDuration || !Number.isFinite(effDuration)) return;
  const safePos = Math.max(0, Math.min(effDuration, Number.isFinite(position) ? position : 0));

  let watchedSec = 0;
  if (args.playedRanges) {
    const merged = mergePlayedRanges(watchedRangesMap[videoId], args.playedRanges);
    watchedRangesMap[videoId] = merged;
    saveWatchedRanges();
    watchedSec = sumPlayedRanges(merged);
  }
  if (args.watchedSec !== undefined && Number.isFinite(args.watchedSec)) {
    watchedSec = Math.max(watchedSec, args.watchedSec);
  }

  const finished = isWatchFinished({
    type: item.type,
    position: safePos,
    duration: effDuration,
    watchedSec,
  });

  setState((s) => {
    const prev: HistoryEntry | undefined = s.history[item.id];
    const videos = { ...(prev?.videos || {}) };
    const wasFinished = videos[videoId]?.finished;
    videos[videoId] = { position: safePos, duration: effDuration, finished: finished || !!wasFinished, updatedAt: Date.now() };
    const entry: HistoryEntry = {
      item: snapshot(item),
      lastVideoId: videoId,
      season: args.season,
      episode: args.episode,
      epTitle: args.epTitle,
      epThumb: args.epThumb ?? (prev?.lastVideoId === videoId ? prev.epThumb : undefined),
      position: safePos,
      duration: effDuration,
      updatedAt: Date.now(),
      finished: item.type === 'movie' ? (finished || !!wasFinished) : false,
      videos,
    };
    let watchLog = s.watchLog;
    if (finished && !wasFinished) watchLog = addLog(watchLog, item, videoId, args.season, args.episode);
    return { ...s, history: { ...s.history, [item.id]: entry }, watchLog, items: { ...s.items, [item.id]: snapshot(item) } };
  });
}

function addLog(log: WatchLogEntry[], item: Item, videoId: string, season?: number, episode?: number, at = Date.now()) {
  const date = localDate(at);
  if (log.some((e) => e.videoId === videoId && e.date === date)) return log;
  return [...log, { date, at, itemId: item.id, videoId, type: item.type, name: item.name, poster: item.poster, season, episode }];
}

export function markWatched(item: Item, videoId: string, season?: number, episode?: number, watched = true) {
  setState((s) => {
    const prev = historyFor(s.history, item);
    const videos = { ...(prev?.videos || {}) };
    if (watched) videos[videoId] = { position: 0, duration: 0, finished: true, updatedAt: Date.now() };
    else delete videos[videoId];
    const entry: HistoryEntry = prev
      ? { ...prev, ...(watched ? {} : { allWatched: false }), videos, finished: item.type === 'movie' ? watched : prev.finished, updatedAt: Date.now() }
      : { item: snapshot(item), lastVideoId: videoId, season, episode, position: 0, duration: 0, updatedAt: Date.now(), finished: item.type === 'movie' && watched, videos };
    // the diary is only for what was actually played in the app; a manual mark is not a viewing
    const watchLog = watched ? s.watchLog : s.watchLog.filter((e) => e.videoId !== videoId);
    const history = { ...s.history, [item.id]: entry };
    // the same title kept under its other id must agree, or the old answer shows through
    if (!watched) for (const id of historyIds(s.history, item)) {
      if (id === item.id) continue;
      const v = { ...history[id].videos };
      delete v[videoId];
      history[id] = { ...history[id], videos: item.type === 'movie' ? {} : v, finished: false, allWatched: false, updatedAt: Date.now() };
    }
    if (!watched && item.type === 'movie') history[item.id] = { ...entry, videos: {} };
    return { ...s, history, watchLog, items: { ...s.items, [item.id]: snapshot(item) } };
  });
}

/** Marks (or unmarks) many episodes at once, e.g. a whole season or series watched elsewhere. Not written to the diary. */
export function markManyWatched(item: Item, eps: { id: string; season: number; episode: number }[], watched = true) {
  if (!eps.length) return;
  setState((s) => {
    const prev = historyFor(s.history, item);
    const videos = { ...(prev?.videos || {}) };
    let watchLog = s.watchLog;
    const now = Date.now();
    // the same episode can be saved under the series' other id: unmarking takes that copy too
    const nums = new Set(eps.map((e) => `${e.season}:${e.episode}`));
    const isOne = (vid: string) => { const e = parseVideoIdEpisode(vid); return !!e && nums.has(`${e.season}:${e.episode}`); };
    if (!watched) for (const vid of Object.keys(videos)) if (isOne(vid)) delete videos[vid];
    for (const ep of eps) {
      if (watched) {
        videos[ep.id] = { position: 0, duration: 0, finished: true, updatedAt: now };
      } else {
        delete videos[ep.id];
      }
    }
    if (!watched) {
      const ids = new Set(eps.map((e) => e.id));
      watchLog = watchLog.filter((e) => !ids.has(e.videoId));
    }
    const last = eps[eps.length - 1];
    const entry: HistoryEntry = prev
      ? { ...prev, ...(watched ? {} : { allWatched: false }), videos, updatedAt: now }
      : { item: snapshot(item), lastVideoId: last.id, season: last.season, episode: last.episode, position: 0, duration: 0, updatedAt: now, finished: false, videos };
    const history = { ...s.history, [item.id]: entry };
    if (!watched) for (const id of historyIds(s.history, item)) {
      if (id === item.id) continue;
      const v = { ...history[id].videos };
      for (const vid of Object.keys(v)) if (isOne(vid)) delete v[vid];
      for (const ep of eps) delete v[ep.id];
      history[id] = { ...history[id], allWatched: false, videos: v, updatedAt: now };
    }
    return { ...s, history, watchLog, items: { ...s.items, [item.id]: snapshot(item) } };
  });
}

export function removeFromContinue(itemId: string) {
  setState((s) => {
    const h = s.history[itemId];
    if (!h) return s;
    // hide it (not 'watched'); a newer updatedAt makes the account sync keep this choice
    const now = Date.now();
    const history = { ...s.history };
    for (const id of new Set([itemId, ...historyIds(s.history, h.item)])) history[id] = { ...history[id], hiddenAt: now, updatedAt: now };
    return { ...s, history };
  });
}

/**
 * Before 2026-12-14 a manual "watched" mark (eye button, season, whole series) also wrote the diary.
 * Those entries are removed: dated from the app's first real viewings (March 2026) up to that change,
 * and never actually played (their video record has no position or length, which is what a mark leaves).
 * Older entries (the Stremio import) and anything really played stay. Deletions sync like any other.
 */
const MANUAL_MARK_FROM = '2026-03-01';
const MANUAL_MARK_UNTIL = '2026-12-14';
export function isOldManualMark(e: WatchLogEntry, history: AppState['history']): boolean {
  if (e.date < MANUAL_MARK_FROM || e.date > MANUAL_MARK_UNTIL) return false;
  const v = history[e.itemId]?.videos?.[e.videoId];
  return !!v && !v.duration && !v.position;
}
export function cleanManualDiaryMarks() {
  const s = getState();
  if (!s.watchLog.some((e) => isOldManualMark(e, s.history))) return 0;
  let removed = 0;
  setState((cur) => {
    const keep = cur.watchLog.filter((e) => !isOldManualMark(e, cur.history));
    removed = cur.watchLog.length - keep.length;
    return removed ? { ...cur, watchLog: keep } : cur;
  });
  return removed;
}

export function removeLogEntry(entry: WatchLogEntry) {
  setState((s) => ({ ...s, watchLog: s.watchLog.filter((e) => !(e.videoId === entry.videoId && e.date === entry.date)) }));
}

// ---------- "did you mean" index: this browser only, not part of the saved state ----------
let searchIndex: IndexEntry[] = (() => {
  try { return JSON.parse(localStorage.getItem('ac-index') || '[]'); } catch { return []; }
})();
let indexTimer: ReturnType<typeof setTimeout> | undefined;
export function getSearchIndex() { return searchIndex; }

export function addToSearchIndex(items: Item[]) {
  const seen = new Set(searchIndex.map((e) => e.n + '|' + e.id));
  const add: IndexEntry[] = [];
  for (const it of items) {
    for (const n of [it.name, it.originalName]) {
      if (!n || seen.has(n + '|' + it.id)) continue;
      seen.add(n + '|' + it.id);
      add.push({ n, id: it.id, t: it.type, y: it.year, p: it.poster });
    }
  }
  if (!add.length) return;
  const arr = [...searchIndex, ...add];
  searchIndex = arr.slice(Math.max(0, arr.length - 8000));
  clearTimeout(indexTimer);
  const saveIndex = () => {
    try { localStorage.setItem('ac-index', JSON.stringify(searchIndex)); } catch { /* full */ }
  };
  indexTimer = setTimeout(() => {
    const ric = typeof window !== 'undefined' ? (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout: number }) => number) | undefined : undefined;
    if (ric) ric(saveIndex, { timeout: 5000 });
    else saveIndex();
  }, 4000);
}

// ---------- per-series choices (audio, and anime subtitles for each audio) ----------
const SERIES_AUDIO_KEY = 'ac-series-audio';
let seriesAudioMap: Record<string, string> = (() => {
  try { return JSON.parse(localStorage.getItem(SERIES_AUDIO_KEY) || '{}') || {}; } catch { return {}; }
})();
const seriesAudioListeners = new Set<(map: Record<string, string>) => void>();
export function getSeriesAudioMap(): Record<string, string> { return seriesAudioMap; }
export function onSeriesAudioChange(cb: (map: Record<string, string>) => void): () => void {
  seriesAudioListeners.add(cb);
  return () => { seriesAudioListeners.delete(cb); };
}
export function applyRemoteSeriesAudioMap(next: Record<string, string>) {
  seriesAudioMap = { ...next };
  try { localStorage.setItem(SERIES_AUDIO_KEY, JSON.stringify(seriesAudioMap)); } catch { /* ignore */ }
}

export function setSeriesAudioLang(seriesId: string, lang: string) {
  const norm = lang.toLowerCase().trim();
  if (!norm) return;
  seriesAudioMap = { ...seriesAudioMap, [seriesId]: norm };
  try { localStorage.setItem(SERIES_AUDIO_KEY, JSON.stringify(seriesAudioMap)); } catch { /* ignore */ }
  seriesAudioListeners.forEach((cb) => cb(seriesAudioMap));
  if (norm === 'ja' || norm === 'en') setSeriesAudio(seriesId, norm);
}
export function seriesAudioLang(seriesId: string): string | undefined {
  return seriesAudioMap[seriesId] || state.seriesPrefs[seriesId]?.audio;
}

export function setSeriesAudio(seriesId: string, audio: AudioLang) {
  seriesAudioMap = { ...seriesAudioMap, [seriesId]: audio };
  try { localStorage.setItem(SERIES_AUDIO_KEY, JSON.stringify(seriesAudioMap)); } catch { /* ignore */ }
  seriesAudioListeners.forEach((cb) => cb(seriesAudioMap));
  setState((s) => ({ ...s, seriesPrefs: { ...s.seriesPrefs, [seriesId]: { ...s.seriesPrefs[seriesId], audio } } }));
}
export function setSeriesSub(seriesId: string, audio: AudioLang, pref: SubPref) {
  setState((s) => {
    const cur = s.seriesPrefs[seriesId] || {};
    return { ...s, seriesPrefs: { ...s.seriesPrefs, [seriesId]: { ...cur, subs: { ...cur.subs, [audio]: pref } } } };
  });
}
export function seriesAudio(seriesId: string): AudioLang {
  return state.seriesPrefs[seriesId]?.audio || state.settings.animeAudio;
}

// ---------- global subtitle vertical position (% from bottom, 2..30, default 8) ----------
const SUB_POS_KEY = 'ac-sub-pos';
let subPos: number = (() => {
  try {
    const raw = localStorage.getItem(SUB_POS_KEY);
    if (raw !== null) {
      const v = Number(raw);
      if (Number.isFinite(v)) return Math.max(2, Math.min(30, Math.round(v)));
    }
  } catch { /* ignore */ }
  return 8;
})();
const subPosListeners = new Set<() => void>();
const subPosLocalListeners = new Set<(v: number) => void>();
export function getSubPos() { return subPos; }
export function onSubPosChange(cb: (v: number) => void): () => void {
  subPosLocalListeners.add(cb);
  return () => { subPosLocalListeners.delete(cb); };
}
export function applyRemoteSubPos(v: number) {
  const next = Math.max(2, Math.min(30, Math.round(v)));
  if (!Number.isFinite(next) || next === subPos) return;
  subPos = next;
  try { localStorage.setItem(SUB_POS_KEY, String(subPos)); } catch { /* ignore */ }
  subPosListeners.forEach((l) => l());
}
export function setSubPos(v: number) {
  const next = Math.max(2, Math.min(30, Math.round(v)));
  if (next === subPos) return;
  subPos = next;
  try { localStorage.setItem(SUB_POS_KEY, String(subPos)); } catch { /* ignore */ }
  subPosListeners.forEach((l) => l());
  subPosLocalListeners.forEach((cb) => cb(subPos));
}
export function useSubPos() {
  return useSyncExternalStore(
    (cb) => { subPosListeners.add(cb); return () => subPosListeners.delete(cb); },
    () => subPos,
  );
}

// ---------- imported history (Netflix / Stremio) ----------
export interface ImportedWatch { item: Item; videoId: string; season?: number; episode?: number; at: number; finished: boolean; playable: boolean }

export function applyImport(watches: ImportedWatch[], ratings: { item: Item; value: Rating }[]) {
  setState((s) => {
    const history = { ...s.history };
    const items = { ...s.items };
    const seen = new Set(s.watchLog.map((e) => e.videoId + '|' + e.date));
    const log = [...s.watchLog];
    for (const w of [...watches].sort((a, b) => a.at - b.at)) {
      const snap = snapshot(w.item);
      items[w.item.id] = items[w.item.id] || snap;
      const prev = history[w.item.id];
      const videos = { ...(prev?.videos || {}) };
      if (w.playable) videos[w.videoId] = { position: 0, duration: 0, finished: w.finished || !!videos[w.videoId]?.finished, updatedAt: w.at };
      const newer = !prev || w.at >= prev.updatedAt;
      history[w.item.id] = {
        item: prev?.item || snap,
        lastVideoId: newer && w.playable ? w.videoId : prev?.lastVideoId || (w.item.type === 'movie' ? w.videoId : ''),
        season: newer && w.playable ? w.season : prev?.season,
        episode: newer && w.playable ? w.episode : prev?.episode,
        position: prev?.position || 0,
        duration: prev?.duration || 0,
        updatedAt: Math.max(prev?.updatedAt || 0, w.at),
        finished: w.item.type === 'movie' ? (prev?.finished || w.finished) : false,
        videos,
      };
      if (w.finished) {
        const date = localDate(w.at);
        const k = w.videoId + '|' + date;
        if (!seen.has(k)) {
          seen.add(k);
          log.push({ date, at: w.at, itemId: w.item.id, videoId: w.videoId, type: w.item.type, name: w.item.name, poster: w.item.poster, season: w.season, episode: w.episode });
        }
      }
    }
    const ratingsOut = { ...s.ratings };
    for (const r of ratings) {
      ratingsOut[r.item.id] = r.value;
      items[r.item.id] = items[r.item.id] || snapshot(r.item);
    }
    return { ...s, history, items, watchLog: log, ratings: ratingsOut };
  });
}

// ---------- legacy local sub-profiles (read/switch/delete only; new profiles are Google accounts) ----------

function extractProfile(s: AppState): ProfileData {
  const prefs: Record<string, unknown> = {};
  for (const k of PROFILE_PREFS) prefs[k] = s.settings[k];
  return { myList: s.myList, history: s.history, watchLog: s.watchLog, ratings: s.ratings, items: s.items, seriesPrefs: s.seriesPrefs, prefs };
}

export function switchProfile(id: string) {
  setState((s) => {
    if (id === s.activeProfile || !s.profiles.some((p) => p.id === id)) return s;
    const others = { ...s.otherProfiles, [s.activeProfile]: extractProfile(s) };
    const next = others[id] || { myList: [], history: {}, watchLog: [], ratings: {}, items: {}, seriesPrefs: {}, prefs: {} };
    delete others[id];
    return {
      ...s,
      myList: next.myList, history: next.history, watchLog: next.watchLog, ratings: next.ratings, items: next.items, seriesPrefs: next.seriesPrefs,
      settings: { ...s.settings, ...next.prefs },
      activeProfile: id,
      otherProfiles: others,
    };
  });
}

export function removeProfile(id: string) {
  setState((s) => {
    if (s.profiles.length < 2 || id === s.activeProfile) return s;
    const others = { ...s.otherProfiles };
    delete others[id];
    return { ...s, profiles: s.profiles.filter((p) => p.id !== id), otherProfiles: others };
  });
}

export function activeProfile(): ProfileMeta {
  return state.profiles.find((p) => p.id === state.activeProfile) || state.profiles[0];
}

/** Clears this profile's history and diary (keeps the list and likes). */
export function clearHistory() {
  const at = Date.now();
  watchedRangesMap = {};
  saveWatchedRanges();
  historyClearListeners.forEach((cb) => cb(at));
  setState((s) => ({ ...s, history: {}, watchLog: [] }));
}
