// Live Firestore sync engine for Absolute Cinema accounts.
// Syncs users/{uid}/state/{key} via onSnapshot + persistentLocalCache (offline-capable),
// debounces writes (~1.5 s), and flushes on visibilitychange / pagehide / online / sign-out.
// Never logs tokens, authKeys, RD keys, or private user data.
import { useSyncExternalStore } from 'react';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  applyRemoteSeriesAudioMap,
  applyRemoteStoreState,
  applyRemoteSubPos,
  applyRemoteWatchedRanges,
  DEFAULT_SETTINGS,
  getSeriesAudioMap,
  getState,
  getSubPos,
  getWatchedRanges,
  onHistoryCleared,
  onSeriesAudioChange,
  onStoreChange,
  onSubPosChange,
  onWatchedRangesChange,
} from '../store';
import {
  applyRemoteDiscoverSelection,
  loadDiscoverSelection,
  onDiscoverSelectionChange,
  type DiscoverSelection,
} from '../components/discover/catalogs';
import {
  applyRemoteStremioMeta,
  getStremioMetaSnapshot,
  onStremioMetaChange,
  type LocalSyncMeta,
} from './stremioAccount';
import {
  getAccountState,
  getFirebaseDb,
  getLocalDeviceId,
  initFirebaseAuth,
  onAccountChange,
  onBeforeSignOut,
  type AccountState,
} from './firebase';
import {
  compactItem,
  decodeWatchedRanges,
  encodeWatchedRanges,
  extractProfileFromAppState,
  mergeHistoryLedger,
  mergeItemsMap,
  mergeMyListLedger,
  mergeProfileBlob,
  mergeProfilesLedger,
  mergeRatingsLedger,
  mergeScalarLww,
  mergeSeriesPrefsLedger,
  mergeSettingsLedger,
  mergeStremioMeta,
  mergeSubSyncMap,
  mergeWatchedRanges,
  mergeWatchLogLedger,
  myListFromLedger,
  primaryProfileId,
  profileDataFromBlob,
  profilesFromLedger,
  ratingsFromLedger,
  seriesPrefsFromLedger,
  stripUndefined,
  watchLogFromLedger,
  watchLogKey,
  type DiscoverSelectionLike,
  type HistoryLedger,
  type MyListLedger,
  type ProfilesLedger,
  type RatingsLedger,
  type SeriesPrefsLedger,
  type SettingsLedger,
  type StremioMetaSnapshot,
  type SubSyncMap,
  type SyncDocEnvelope,
  type SyncedProfileBlob,
  type SyncedWatchedRangesMap,
  type WatchLogLedger,
} from './accountSyncCore';
import type { AppState, Item, ProfileData, Settings } from '../types';

export interface AccountSyncStatus {
  state: 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
  lastSyncAt: number;
  pendingCount: number;
  error: string | null;
}

const DEBOUNCE_MS = 1500;
const LEDGER_KEY = 'marquee-account-ledger-v1';
const VOL_KEY = 'marquee-vol';
const SYNC_PREFIX = 'marquee-sync-';

interface LocalLedger {
  settingsFieldTimes: Record<string, number>;
  myList: MyListLedger;
  historyClearedAt: number;
  deletedVideos: Record<string, number>;
  watchLog: WatchLogLedger;
  ratings: RatingsLedger;
  seriesPrefsAt: Record<string, number>;
  watchedRanges: SyncedWatchedRangesMap;
  profiles: ProfilesLedger;
  extraProfiles: Record<string, SyncedProfileBlob>;
  subPosAt: number;
  volumeAt: number;
  discoverAt: number;
  subSync: SubSyncMap;
  stremioMetaAt: number;
  docUpdatedAt: Record<string, number>;
  lastSyncedAccountUid?: string;
}

function emptyLedger(): LocalLedger {
  return {
    settingsFieldTimes: {},
    myList: {},
    historyClearedAt: 0,
    deletedVideos: {},
    watchLog: {},
    ratings: {},
    seriesPrefsAt: {},
    watchedRanges: {},
    profiles: {},
    extraProfiles: {},
    subPosAt: 0,
    volumeAt: 0,
    discoverAt: 0,
    subSync: {},
    stremioMetaAt: 0,
    docUpdatedAt: {},
  };
}

function loadLedger(): LocalLedger {
  if (typeof localStorage === 'undefined') return emptyLedger();
  try {
    const raw = localStorage.getItem(LEDGER_KEY);
    if (!raw) return emptyLedger();
    const parsed = JSON.parse(raw);
    return { ...emptyLedger(), ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return emptyLedger();
  }
}

let ledgerSaveTimer: ReturnType<typeof setTimeout> | undefined;
function persistLedger(immediate = false) {
  if (typeof localStorage === 'undefined') return;
  const write = () => {
    ledgerSaveTimer = undefined;
    try { localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger)); } catch { /* quota */ }
  };
  if (immediate) {
    clearTimeout(ledgerSaveTimer);
    write();
    return;
  }
  if (!ledgerSaveTimer) ledgerSaveTimer = setTimeout(write, 800);
}

// ---------- reactive sync status ----------

let syncStatus: AccountSyncStatus = {
  state: 'idle',
  lastSyncAt: 0,
  pendingCount: 0,
  error: null,
};
const statusListeners = new Set<() => void>();

function setSyncStatus(patch: Partial<AccountSyncStatus>) {
  syncStatus = { ...syncStatus, ...patch };
  statusListeners.forEach((l) => l());
}

export function useAccountSyncStatus(): AccountSyncStatus {
  return useSyncExternalStore(
    (cb) => { statusListeners.add(cb); return () => statusListeners.delete(cb); },
    () => syncStatus,
  );
}

export function getAccountSyncStatus(): AccountSyncStatus {
  return syncStatus;
}

// ---------- runtime state ----------

let started = false;
let activeAccountUid: string | null = null;
let stateColUnsub: Unsubscribe | null = null;
let initialSnapshotHandled = false;
let serverSnapshotSeen = false;
let applyingRemote = false;
let ledger: LocalLedger = loadLedger();

const dirtyKeys = new Set<string>();
const lastRemoteJson = new Map<string, string>();
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let inflightPush: Promise<void> | null = null;
let lastObservedVol: string | null = null;
let lastObservedSubSync: Record<string, string> = {};

const deviceId = getLocalDeviceId();

// ---------- reading local Player.tsx-owned localStorage keys ----------

function readLocalVolume(): { value: number; hasExplicit: boolean } {
  if (typeof localStorage === 'undefined') return { value: 1, hasExplicit: false };
  try {
    const raw = localStorage.getItem(VOL_KEY);
    if (raw === null) return { value: 1, hasExplicit: false };
    const n = Number(raw);
    if (!Number.isFinite(n)) return { value: 1, hasExplicit: false };
    return { value: Math.max(0, Math.min(1, n)), hasExplicit: true };
  } catch {
    return { value: 1, hasExplicit: false };
  }
}

function writeLocalVolume(v: number) {
  if (typeof localStorage === 'undefined') return;
  const clamped = Math.max(0, Math.min(1, Number(v)));
  if (!Number.isFinite(clamped)) return;
  const str = String(clamped);
  lastObservedVol = str;
  try { localStorage.setItem(VOL_KEY, str); } catch { /* ignore */ }
}

function readLocalSubSyncRaw(): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof localStorage === 'undefined') return out;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(SYNC_PREFIX)) continue;
      const vid = k.slice(SYNC_PREFIX.length);
      if (!vid) continue;
      const v = Number(localStorage.getItem(k));
      if (Number.isFinite(v) && v !== 0) out[vid] = v;
    }
  } catch { /* ignore */ }
  return out;
}

function writeLocalSubSync(map: SubSyncMap) {
  if (typeof localStorage === 'undefined') return;
  const nextObs: Record<string, string> = {};
  try {
    for (const [vid, entry] of Object.entries(map)) {
      if (!entry || !Number.isFinite(entry.offset)) continue;
      const s = String(entry.offset);
      nextObs[vid] = s;
      if (entry.offset !== 0) localStorage.setItem(SYNC_PREFIX + vid, s);
      else localStorage.removeItem(SYNC_PREFIX + vid);
    }
  } catch { /* ignore */ }
  lastObservedSubSync = nextObs;
}

function scanPlayerLocalKeys() {
  if (applyingRemote || typeof localStorage === 'undefined') return;
  const now = Date.now();
  let changed = false;

  // Volume
  try {
    const curVol = localStorage.getItem(VOL_KEY);
    if (curVol !== null && curVol !== lastObservedVol) {
      lastObservedVol = curVol;
      const n = Number(curVol);
      if (Number.isFinite(n) && n >= 0 && n <= 1) {
        ledger.volumeAt = now;
        markDirty('volume', now);
        changed = true;
      }
    }
  } catch { /* ignore */ }

  // Per-video subtitle offsets (marquee-sync-<videoId>)
  try {
    const curRaw = readLocalSubSyncRaw();
    let syncChanged = false;
    for (const [vid, offset] of Object.entries(curRaw)) {
      const s = String(offset);
      if (lastObservedSubSync[vid] !== s) {
        lastObservedSubSync[vid] = s;
        ledger.subSync[vid] = { offset, updatedAt: now };
        syncChanged = true;
      }
    }
    for (const vid of Object.keys(lastObservedSubSync)) {
      if (!(vid in curRaw)) {
        delete lastObservedSubSync[vid];
        ledger.subSync[vid] = { offset: 0, updatedAt: now };
        syncChanged = true;
      }
    }
    if (syncChanged) {
      markDirty('subSync', now);
      changed = true;
    }
  } catch { /* ignore */ }

  if (changed) persistLedger();
}

// ---------- building ledgers from live AppState ----------

function buildProfileBlobFromData(
  data: ProfileData,
  prev: SyncedProfileBlob | undefined,
  fallbackAt: number,
): SyncedProfileBlob {
  const myList: MyListLedger = { ...(prev?.myList || {}) };
  const inList = new Set<string>();
  data.myList.forEach((it, idx) => {
    inList.add(it.id);
    const old = myList[it.id];
    const order = old && !old.deleted ? (old.order ?? old.updatedAt) : fallbackAt - idx;
    myList[it.id] = {
      item: compactItem(it),
      deleted: false,
      updatedAt: old && !old.deleted ? old.updatedAt : fallbackAt,
      order,
    };
  });

  const watchLog: WatchLogLedger = { ...(prev?.watchLog || {}) };
  for (const e of data.watchLog) {
    const k = watchLogKey(e);
    const old = watchLog[k];
    if (!old || old.deleted) {
      watchLog[k] = { entry: stripUndefined({ ...e }), deleted: false, updatedAt: e.at || fallbackAt };
    }
  }

  const ratings: RatingsLedger = { ...(prev?.ratings || {}) };
  for (const [id, val] of Object.entries(data.ratings || {})) {
    const old = ratings[id];
    if (!old || old.value !== val) ratings[id] = { value: val, updatedAt: fallbackAt };
  }

  const seriesPrefs: SeriesPrefsLedger = { ...(prev?.seriesPrefs || {}) };
  for (const [id, pref] of Object.entries(data.seriesPrefs || {})) {
    const old = seriesPrefs[id];
    seriesPrefs[id] = { pref, audioLang: pref.audio || old?.audioLang, updatedAt: old?.updatedAt || fallbackAt };
  }

  return {
    myList,
    history: {
      entries: { ...(data.history || {}) },
      clearedAt: prev?.history?.clearedAt || 0,
      deletedVideos: { ...(prev?.history?.deletedVideos || {}) },
    },
    watchLog,
    ratings,
    items: { ...(data.items || {}) },
    seriesPrefs,
    prefs: { ...(data.prefs || {}) },
    prefsUpdatedAt: prev?.prefsUpdatedAt || fallbackAt,
  };
}

/** Ensures the local ledger accurately reflects the current in-memory store & localStorage. */
function hydrateLedgerFromLocal(s: AppState) {
  const baseAt = s.savedAt || 0;
  const pId = primaryProfileId(s);
  const primary = extractProfileFromAppState(s, pId);

  // Settings field timestamps
  for (const k of Object.keys(s.settings) as Array<keyof Settings>) {
    if (ledger.settingsFieldTimes[k] === undefined) {
      const val = s.settings[k];
      const isDefault = JSON.stringify(val) === JSON.stringify(DEFAULT_SETTINGS[k]);
      ledger.settingsFieldTimes[k] = isDefault ? 0 : (baseAt || 1);
    }
  }

  // Primary My List
  primary.myList.forEach((it, idx) => {
    const old = ledger.myList[it.id];
    if (!old || old.deleted) {
      const ts = baseAt || 1;
      ledger.myList[it.id] = {
        item: compactItem(it),
        deleted: false,
        updatedAt: ts,
        order: ts - idx,
      };
    } else {
      ledger.myList[it.id] = { ...old, item: compactItem(it) };
    }
  });

  // Primary Watch Log
  for (const e of primary.watchLog) {
    const k = watchLogKey(e);
    const old = ledger.watchLog[k];
    if (!old || old.deleted) {
      ledger.watchLog[k] = { entry: stripUndefined({ ...e }), deleted: false, updatedAt: e.at || baseAt || 1 };
    }
  }

  // Primary Ratings
  for (const [id, val] of Object.entries(primary.ratings || {})) {
    const old = ledger.ratings[id];
    if (!old || old.value !== val) {
      ledger.ratings[id] = { value: val, updatedAt: baseAt || 1 };
    }
  }

  // Profiles
  s.profiles.forEach((p, idx) => {
    const old = ledger.profiles[p.id];
    if (!old || old.deleted) {
      ledger.profiles[p.id] = { meta: stripUndefined({ ...p }), deleted: false, updatedAt: baseAt || 1, order: idx };
    } else {
      ledger.profiles[p.id] = { ...old, meta: stripUndefined({ ...p }) };
    }
  });

  // Extra profiles
  for (const p of s.profiles) {
    if (p.id === pId) continue;
    const pdata = extractProfileFromAppState(s, p.id);
    ledger.extraProfiles[p.id] = buildProfileBlobFromData(pdata, ledger.extraProfiles[p.id], baseAt || 1);
  }

  // Watched ranges
  ledger.watchedRanges = encodeWatchedRanges(getWatchedRanges(), ledger.watchedRanges, baseAt || Date.now());

  // Sub sync
  const rawSync = readLocalSubSyncRaw();
  for (const [vid, offset] of Object.entries(rawSync)) {
    if (!ledger.subSync[vid]) ledger.subSync[vid] = { offset, updatedAt: baseAt || 1 };
  }
}

function currentSeriesPrefsLedger(s: AppState): SeriesPrefsLedger {
  const pId = primaryProfileId(s);
  const primary = extractProfileFromAppState(s, pId);
  const audioMap = getSeriesAudioMap();
  const out: SeriesPrefsLedger = {};
  const ids = new Set<string>([...Object.keys(primary.seriesPrefs || {}), ...Object.keys(audioMap)]);
  const fallback = s.savedAt || 1;
  for (const id of ids) {
    out[id] = stripUndefined({
      pref: primary.seriesPrefs?.[id],
      audioLang: audioMap[id] || primary.seriesPrefs?.[id]?.audio,
      updatedAt: ledger.seriesPrefsAt[id] || fallback,
    });
  }
  return out;
}

function buildLocalDocValue(key: string, s: AppState): { value: unknown; updatedAt: number } | null {
  const pId = primaryProfileId(s);
  const primary = extractProfileFromAppState(s, pId);
  const fallbackAt = ledger.docUpdatedAt[key] || s.savedAt || Date.now();

  if (key === 'settings') {
    const val: SettingsLedger = {
      settings: stripUndefined({ ...s.settings }),
      fieldTimes: { ...ledger.settingsFieldTimes },
    };
    const maxField = Math.max(0, ...Object.values(val.fieldTimes));
    return { value: val, updatedAt: Math.max(maxField, ledger.docUpdatedAt.settings || 0) };
  }
  if (key === 'myList') {
    return { value: stripUndefined(ledger.myList), updatedAt: fallbackAt };
  }
  if (key === 'history') {
    const val: HistoryLedger = {
      entries: stripUndefined(primary.history),
      clearedAt: ledger.historyClearedAt,
      deletedVideos: stripUndefined(ledger.deletedVideos),
    };
    return { value: val, updatedAt: fallbackAt };
  }
  if (key === 'watchLog') {
    return { value: stripUndefined(ledger.watchLog), updatedAt: fallbackAt };
  }
  if (key === 'ratings') {
    return { value: stripUndefined(ledger.ratings), updatedAt: fallbackAt };
  }
  if (key === 'items') {
    const compact: Record<string, Item> = {};
    for (const [id, it] of Object.entries(primary.items || {})) compact[id] = compactItem(it);
    return { value: compact, updatedAt: fallbackAt };
  }
  if (key === 'seriesPrefs') {
    return { value: stripUndefined(currentSeriesPrefsLedger(s)), updatedAt: fallbackAt };
  }
  if (key === 'watchedRanges') {
    return { value: stripUndefined(ledger.watchedRanges), updatedAt: fallbackAt };
  }
  if (key === 'profiles') {
    return { value: stripUndefined(ledger.profiles), updatedAt: fallbackAt };
  }
  if (key === 'subPos') {
    return { value: getSubPos(), updatedAt: ledger.subPosAt };
  }
  if (key === 'volume') {
    const v = readLocalVolume();
    return { value: v.value, updatedAt: ledger.volumeAt };
  }
  if (key === 'discover') {
    return { value: loadDiscoverSelection(), updatedAt: ledger.discoverAt };
  }
  if (key === 'subSync') {
    return { value: stripUndefined(ledger.subSync), updatedAt: fallbackAt };
  }
  if (key === 'stremioMeta') {
    const snap = getStremioMetaSnapshot();
    const val: StremioMetaSnapshot = {
      syncMeta: stripUndefined(snap.syncMeta as Record<string, { mtime: number; [k: string]: unknown }>),
      syncedLikes: stripUndefined(snap.syncedLikes),
      updatedAt: ledger.stremioMetaAt,
    };
    return { value: val, updatedAt: ledger.stremioMetaAt };
  }
  if (key.startsWith('profile_')) {
    const pid = key.slice('profile_'.length);
    const blob = ledger.extraProfiles[pid];
    if (!blob) return null;
    return { value: stripUndefined(blob), updatedAt: fallbackAt };
  }
  return null;
}

// ---------- dirty tracking & debounced push ----------

function markDirty(key: string, at = Date.now()) {
  ledger.docUpdatedAt[key] = Math.max(ledger.docUpdatedAt[key] || 0, at);
  dirtyKeys.add(key);
  setSyncStatus({ pendingCount: dirtyKeys.size });
  if (activeAccountUid && initialSnapshotHandled) {
    schedulePush();
  }
}

function schedulePush() {
  if (!activeAccountUid || !dirtyKeys.size) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = undefined;
    void flushAccountSync();
  }, DEBOUNCE_MS);
}

/** Immediately pushes all dirty state documents to Firestore. */
export async function flushAccountSync(): Promise<void> {
  clearTimeout(pushTimer);
  pushTimer = undefined;
  if (!activeAccountUid || !dirtyKeys.size) return;
  if (inflightPush) {
    await inflightPush;
    if (!dirtyKeys.size) return;
  }

  const uid = activeAccountUid;
  const keysToPush = [...dirtyKeys];
  dirtyKeys.clear();

  const run = (async () => {
    setSyncStatus({ state: navigator.onLine === false ? 'offline' : 'syncing', pendingCount: keysToPush.length, error: null });
    const db = getFirebaseDb();
    const s = getState();
    hydrateLedgerFromLocal(s);
    const now = Date.now();
    let hadError = false;

    await Promise.all(
      keysToPush.map(async (key) => {
        if (activeAccountUid !== uid) return;
        const built = buildLocalDocValue(key, s);
        if (!built) return;
        const payload: SyncDocEnvelope = stripUndefined({
          value: built.value,
          updatedAt: built.updatedAt || now,
          deviceId,
        });
        const canon = JSON.stringify(payload.value);
        if (lastRemoteJson.get(key) === canon) return;
        try {
          await setDoc(doc(db, 'users', uid, 'state', key), payload);
          lastRemoteJson.set(key, canon);
        } catch {
          hadError = true;
          dirtyKeys.add(key);
        }
      }),
    );

    persistLedger(true);
    if (activeAccountUid !== uid) return;
    if (hadError) {
      setSyncStatus({
        state: navigator.onLine === false ? 'offline' : 'error',
        pendingCount: dirtyKeys.size,
        error: navigator.onLine === false ? null : 'SYNC_WRITE_FAILED',
      });
    } else {
      setSyncStatus({
        state: navigator.onLine === false ? 'offline' : 'synced',
        lastSyncAt: Date.now(),
        pendingCount: dirtyKeys.size,
        error: null,
      });
    }
  })();

  inflightPush = run.finally(() => { inflightPush = null; });
  return inflightPush;
}

// ---------- observing local mutations ----------

function handleLocalStoreChange(prev: AppState, next: AppState) {
  if (applyingRemote) return;
  const now = Date.now();
  const pId = primaryProfileId(next);

  // 1) Settings per-field diff
  if (prev.settings !== next.settings) {
    let settingsChanged = false;
    const keys = new Set<string>([...Object.keys(prev.settings), ...Object.keys(next.settings)]);
    for (const k of keys) {
      if (JSON.stringify((prev.settings as any)[k]) !== JSON.stringify((next.settings as any)[k])) {
        ledger.settingsFieldTimes[k] = now;
        settingsChanged = true;
      }
    }
    if (settingsChanged) markDirty('settings', now);
  }

  // 2) Profiles meta diff
  if (prev.profiles !== next.profiles) {
    const prevIds = new Set(prev.profiles.map((p) => p.id));
    const nextIds = new Set(next.profiles.map((p) => p.id));
    next.profiles.forEach((p, idx) => {
      const oldP = prev.profiles.find((x) => x.id === p.id);
      if (!oldP || JSON.stringify(oldP) !== JSON.stringify(p)) {
        ledger.profiles[p.id] = { meta: stripUndefined({ ...p }), deleted: false, updatedAt: now, order: idx };
      }
    });
    for (const id of prevIds) {
      if (!nextIds.has(id)) {
        ledger.profiles[id] = { deleted: true, updatedAt: now };
        delete ledger.extraProfiles[id];
      }
    }
    markDirty('profiles', now);
  }

  // Profile switch swaps top-level fields in bulk: hydrate instead of treating as deletions
  if (prev.activeProfile !== next.activeProfile) {
    hydrateLedgerFromLocal(next);
    persistLedger();
    return;
  }

  const isPrimaryActive = next.activeProfile === pId;

  if (isPrimaryActive) {
    // 3) My List diff
    if (prev.myList !== next.myList) {
      const prevIds = new Set(prev.myList.map((x) => x.id));
      const nextIds = new Set(next.myList.map((x) => x.id));
      next.myList.forEach((it, idx) => {
        if (!prevIds.has(it.id)) {
          ledger.myList[it.id] = { item: compactItem(it), deleted: false, updatedAt: now, order: now - idx };
        }
      });
      for (const it of prev.myList) {
        if (!nextIds.has(it.id)) {
          ledger.myList[it.id] = { deleted: true, updatedAt: now };
        }
      }
      markDirty('myList', now);
    }

    // 4) History diff (including unwatched episode tombstones)
    if (prev.history !== next.history) {
      for (const [id, oldEntry] of Object.entries(prev.history)) {
        const nextEntry = next.history[id];
        if (!nextEntry) continue;
        for (const vid of Object.keys(oldEntry.videos || {})) {
          if (!nextEntry.videos?.[vid]) {
            ledger.deletedVideos[vid] = now;
          }
        }
      }
      markDirty('history', now);
    }

    // 5) Diary / WatchLog diff
    if (prev.watchLog !== next.watchLog) {
      const prevMap = new Map(prev.watchLog.map((e) => [watchLogKey(e), e]));
      const nextMap = new Map(next.watchLog.map((e) => [watchLogKey(e), e]));
      for (const [k, e] of nextMap) {
        if (!prevMap.has(k)) {
          ledger.watchLog[k] = { entry: stripUndefined({ ...e }), deleted: false, updatedAt: Math.max(e.at || now, now) };
        }
      }
      for (const k of prevMap.keys()) {
        if (!nextMap.has(k)) {
          ledger.watchLog[k] = { deleted: true, updatedAt: now };
        }
      }
      markDirty('watchLog', now);
    }

    // 6) Ratings diff
    if (prev.ratings !== next.ratings) {
      const ids = new Set([...Object.keys(prev.ratings), ...Object.keys(next.ratings)]);
      for (const id of ids) {
        if (prev.ratings[id] !== next.ratings[id]) {
          ledger.ratings[id] = { value: next.ratings[id] ?? null, updatedAt: now };
        }
      }
      markDirty('ratings', now);
    }

    // 7) Items diff
    if (prev.items !== next.items) {
      markDirty('items', now);
    }

    // 8) SeriesPrefs diff
    if (prev.seriesPrefs !== next.seriesPrefs) {
      const ids = new Set([...Object.keys(prev.seriesPrefs), ...Object.keys(next.seriesPrefs)]);
      for (const id of ids) {
        if (JSON.stringify(prev.seriesPrefs[id]) !== JSON.stringify(next.seriesPrefs[id])) {
          ledger.seriesPrefsAt[id] = now;
        }
      }
      markDirty('seriesPrefs', now);
    }
  } else {
    // Non-primary profile edited: update its extraProfile blob
    const pid = next.activeProfile;
    const prevBlob = ledger.extraProfiles[pid];
    const nextBlob = buildProfileBlobFromData(extractProfileFromAppState(next, pid), prevBlob, now);
    // Capture removals inside active non-primary profile
    if (prev.myList !== next.myList) {
      const nextIds = new Set(next.myList.map((x) => x.id));
      for (const it of prev.myList) if (!nextIds.has(it.id)) nextBlob.myList[it.id] = { deleted: true, updatedAt: now };
    }
    if (prev.watchLog !== next.watchLog) {
      const nextKeys = new Set(next.watchLog.map(watchLogKey));
      for (const e of prev.watchLog) {
        const k = watchLogKey(e);
        if (!nextKeys.has(k)) nextBlob.watchLog[k] = { deleted: true, updatedAt: now };
      }
    }
    if (prev.ratings !== next.ratings) {
      for (const id of Object.keys(prev.ratings)) {
        if (next.ratings[id] === undefined) nextBlob.ratings[id] = { value: null, updatedAt: now };
      }
    }
    ledger.extraProfiles[pid] = nextBlob;
    markDirty(`profile_${pid}`, now);
  }

  persistLedger();
}

// ---------- applying remote Firestore snapshots ----------

function processRemoteSnapshot(docsMap: Map<string, SyncDocEnvelope>, isInitial: boolean) {
  const now = Date.now();
  const s = getState();
  hydrateLedgerFromLocal(s);
  const pId = primaryProfileId(s);
  const localPrimary = extractProfileFromAppState(s, pId);
  const isFreshDevice = !s.savedAt && !Object.keys(s.history).length && !s.myList.length && !s.watchLog.length && !Object.keys(s.ratings).length;

  let nextSettings = s.settings;
  let nextMyList = localPrimary.myList;
  let nextHistory = localPrimary.history;
  let nextWatchLog = localPrimary.watchLog;
  let nextRatings = localPrimary.ratings;
  let nextItems = localPrimary.items;
  let nextSeriesPrefs = localPrimary.seriesPrefs;
  let nextSeriesAudio = getSeriesAudioMap();
  let nextProfiles = s.profiles;
  const nextOtherProfiles: Record<string, ProfileData> = { ...s.otherProfiles };
  let storeChanged = false;

  const docsToPush = new Set<string>();

  const considerDoc = (key: string, remoteEnv: SyncDocEnvelope | undefined) => {
    if (remoteEnv) lastRemoteJson.set(key, JSON.stringify(remoteEnv.value));
    if (!remoteEnv && !isInitial) return false;
    // Skip pure self-echo on live updates when remote matches our already-applied local value
    if (!isInitial && remoteEnv && remoteEnv.deviceId === deviceId) return false;
    return true;
  };

  // 1) Settings
  {
    const remEnv = docsMap.get('settings');
    if (considerDoc('settings', remEnv)) {
      const localSL: SettingsLedger = { settings: s.settings, fieldTimes: ledger.settingsFieldTimes };
      const remSL = remEnv?.value as SettingsLedger | undefined;
      const merged = mergeSettingsLedger(localSL, remSL || null, DEFAULT_SETTINGS, {
        initialMerge: isInitial,
        localDocAt: isFreshDevice ? 0 : (ledger.docUpdatedAt.settings || s.savedAt || 0),
        remoteDocAt: remEnv?.updatedAt || 0,
      });
      ledger.settingsFieldTimes = merged.fieldTimes;
      if (JSON.stringify(merged.settings) !== JSON.stringify(s.settings)) {
        nextSettings = merged.settings;
        storeChanged = true;
      }
      if (!remSL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remSL))) {
        docsToPush.add('settings');
      }
    }
  }

  // 2) History (merge before watchLog & watchedRanges so clearedAt propagates)
  {
    const remEnv = docsMap.get('history');
    if (considerDoc('history', remEnv)) {
      const localHL: HistoryLedger = {
        entries: localPrimary.history,
        clearedAt: ledger.historyClearedAt,
        deletedVideos: ledger.deletedVideos,
      };
      const remHL = remEnv?.value as HistoryLedger | undefined;
      const merged = mergeHistoryLedger(localHL, remHL || null, now);
      ledger.historyClearedAt = merged.clearedAt;
      ledger.deletedVideos = merged.deletedVideos || {};
      if (JSON.stringify(merged.entries) !== JSON.stringify(localPrimary.history)) {
        nextHistory = merged.entries;
        storeChanged = true;
      }
      const hasContent = Object.keys(merged.entries).length > 0 || merged.clearedAt > 0;
      if (hasContent && (!remHL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remHL)))) {
        docsToPush.add('history');
      }
    }
  }

  // 3) My List
  {
    const remEnv = docsMap.get('myList');
    if (considerDoc('myList', remEnv)) {
      const remML = remEnv?.value as MyListLedger | undefined;
      const merged = mergeMyListLedger(ledger.myList, remML || null, now);
      ledger.myList = merged;
      const list = myListFromLedger(merged);
      if (JSON.stringify(list) !== JSON.stringify(localPrimary.myList)) {
        nextMyList = list;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remML || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remML)))) {
        docsToPush.add('myList');
      }
    }
  }

  // 4) Watch Log (Diary)
  {
    const remEnv = docsMap.get('watchLog');
    if (considerDoc('watchLog', remEnv)) {
      const remWL = remEnv?.value as WatchLogLedger | undefined;
      const merged = mergeWatchLogLedger(ledger.watchLog, remWL || null, ledger.historyClearedAt, now);
      ledger.watchLog = merged;
      const log = watchLogFromLedger(merged);
      if (JSON.stringify(log) !== JSON.stringify(localPrimary.watchLog)) {
        nextWatchLog = log;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remWL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remWL)))) {
        docsToPush.add('watchLog');
      }
    }
  }

  // 5) Ratings (likes / loves / dislikes)
  {
    const remEnv = docsMap.get('ratings');
    if (considerDoc('ratings', remEnv)) {
      const remRL = remEnv?.value as RatingsLedger | undefined;
      const merged = mergeRatingsLedger(ledger.ratings, remRL || null, now);
      ledger.ratings = merged;
      const rMap = ratingsFromLedger(merged);
      if (JSON.stringify(rMap) !== JSON.stringify(localPrimary.ratings)) {
        nextRatings = rMap;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remRL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remRL)))) {
        docsToPush.add('ratings');
      }
    }
  }

  // 6) Items snapshots
  {
    const remEnv = docsMap.get('items');
    if (considerDoc('items', remEnv)) {
      const remItems = remEnv?.value as Record<string, Item> | undefined;
      const merged = mergeItemsMap(localPrimary.items, remItems || null);
      if (JSON.stringify(merged) !== JSON.stringify(localPrimary.items)) {
        nextItems = merged;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remItems || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remItems)))) {
        docsToPush.add('items');
      }
    }
  }

  // 7) Series Prefs + Series Audio
  {
    const remEnv = docsMap.get('seriesPrefs');
    if (considerDoc('seriesPrefs', remEnv)) {
      const localSPL = currentSeriesPrefsLedger(s);
      const remSPL = remEnv?.value as SeriesPrefsLedger | undefined;
      const merged = mergeSeriesPrefsLedger(localSPL, remSPL || null);
      for (const [id, entry] of Object.entries(merged)) ledger.seriesPrefsAt[id] = entry.updatedAt;
      const extracted = seriesPrefsFromLedger(merged);
      if (JSON.stringify(extracted.seriesPrefs) !== JSON.stringify(localPrimary.seriesPrefs)) {
        nextSeriesPrefs = extracted.seriesPrefs;
        storeChanged = true;
      }
      if (JSON.stringify(extracted.seriesAudio) !== JSON.stringify(nextSeriesAudio)) {
        nextSeriesAudio = extracted.seriesAudio;
        applyRemoteSeriesAudioMap(extracted.seriesAudio);
      }
      if (Object.keys(merged).length > 0 && (!remSPL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remSPL)))) {
        docsToPush.add('seriesPrefs');
      }
    }
  }

  // 8) Watched Ranges
  {
    const remEnv = docsMap.get('watchedRanges');
    if (considerDoc('watchedRanges', remEnv)) {
      const remWR = remEnv?.value as SyncedWatchedRangesMap | undefined;
      const merged = mergeWatchedRanges(ledger.watchedRanges, remWR || null, ledger.historyClearedAt);
      ledger.watchedRanges = merged;
      const decoded = decodeWatchedRanges(merged);
      if (JSON.stringify(decoded) !== JSON.stringify(getWatchedRanges())) {
        applyRemoteWatchedRanges(decoded);
      }
      if (Object.keys(merged).length > 0 && (!remWR || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remWR)))) {
        docsToPush.add('watchedRanges');
      }
    }
  }

  // 9) Profiles & Extra Profiles
  {
    const remEnv = docsMap.get('profiles');
    if (considerDoc('profiles', remEnv)) {
      const remPL = remEnv?.value as ProfilesLedger | undefined;
      const merged = mergeProfilesLedger(ledger.profiles, remPL || null, now);
      ledger.profiles = merged;
      const list = profilesFromLedger(merged, s.profiles);
      if (JSON.stringify(list) !== JSON.stringify(s.profiles)) {
        nextProfiles = list;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remPL || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remPL)))) {
        docsToPush.add('profiles');
      }
    }

    const extraIds = new Set<string>([
      ...nextProfiles.filter((p) => p.id !== pId).map((p) => p.id),
      ...Object.keys(ledger.extraProfiles),
      ...[...docsMap.keys()].filter((k) => k.startsWith('profile_')).map((k) => k.slice('profile_'.length)),
    ]);
    for (const pid of extraIds) {
      if (pid === pId) continue;
      const docKey = `profile_${pid}`;
      const remEnvP = docsMap.get(docKey);
      if (!considerDoc(docKey, remEnvP)) continue;
      const remBlob = remEnvP?.value as SyncedProfileBlob | undefined;
      const merged = mergeProfileBlob(ledger.extraProfiles[pid] || null, remBlob || null, now);
      ledger.extraProfiles[pid] = merged;
      nextOtherProfiles[pid] = profileDataFromBlob(merged);
      storeChanged = true;
      if (!remBlob || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remBlob))) {
        docsToPush.add(docKey);
      }
    }
  }

  // 10) Subtitle vertical position (subPos)
  {
    const remEnv = docsMap.get('subPos');
    if (considerDoc('subPos', remEnv)) {
      const localPos = getSubPos();
      const remPos = typeof remEnv?.value === 'number' ? { value: remEnv.value, updatedAt: remEnv.updatedAt } : null;
      const merged = mergeScalarLww(
        { value: localPos, updatedAt: ledger.subPosAt },
        remPos,
        { isLocalDefault: ledger.subPosAt === 0 && localPos === 8 },
      );
      if (merged) {
        ledger.subPosAt = merged.updatedAt;
        if (merged.value !== localPos) applyRemoteSubPos(merged.value);
        if ((!remPos && (ledger.subPosAt > 0 || localPos !== 8)) || (remPos && merged.value !== remPos.value)) {
          docsToPush.add('subPos');
        }
      }
    }
  }

  // 11) Volume (marquee-vol)
  {
    const remEnv = docsMap.get('volume');
    if (considerDoc('volume', remEnv)) {
      const localVol = readLocalVolume();
      const remVol = typeof remEnv?.value === 'number' ? { value: remEnv.value, updatedAt: remEnv.updatedAt } : null;
      const merged = mergeScalarLww(
        { value: localVol.value, updatedAt: ledger.volumeAt },
        remVol,
        { isLocalDefault: !localVol.hasExplicit && ledger.volumeAt === 0 },
      );
      if (merged) {
        ledger.volumeAt = merged.updatedAt;
        if (merged.value !== localVol.value || (!localVol.hasExplicit && remVol)) {
          writeLocalVolume(merged.value);
        }
        if ((!remVol && localVol.hasExplicit) || (remVol && merged.value !== remVol.value)) {
          docsToPush.add('volume');
        }
      }
    }
  }

  // 12) Discover selection (marquee-discover-v1)
  {
    const remEnv = docsMap.get('discover');
    if (considerDoc('discover', remEnv)) {
      const localSel = loadDiscoverSelection();
      const isDefaultDiscover = localSel.type === 'movie' && !localSel.catalog && !localSel.genre && !localSel.year;
      const remSel = remEnv?.value && typeof remEnv.value === 'object'
        ? { value: remEnv.value as DiscoverSelectionLike, updatedAt: remEnv.updatedAt }
        : null;
      const merged = mergeScalarLww(
        { value: localSel as DiscoverSelectionLike, updatedAt: ledger.discoverAt },
        remSel,
        { isLocalDefault: isDefaultDiscover && ledger.discoverAt === 0 },
      );
      if (merged) {
        ledger.discoverAt = merged.updatedAt;
        if (JSON.stringify(merged.value) !== JSON.stringify(localSel)) {
          applyRemoteDiscoverSelection(merged.value as DiscoverSelection);
        }
        if ((!remSel && !isDefaultDiscover) || (remSel && JSON.stringify(merged.value) !== JSON.stringify(remSel.value))) {
          docsToPush.add('discover');
        }
      }
    }
  }

  // 13) Per-video subtitle sync offsets (marquee-sync-*)
  {
    const remEnv = docsMap.get('subSync');
    if (considerDoc('subSync', remEnv)) {
      const remSS = remEnv?.value as SubSyncMap | undefined;
      const merged = mergeSubSyncMap(ledger.subSync, remSS || null);
      ledger.subSync = merged;
      writeLocalSubSync(merged);
      if (Object.keys(merged).length > 0 && (!remSS || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remSS)))) {
        docsToPush.add('subSync');
      }
    }
  }

  // 14) Stremio two-way sync metadata
  {
    const remEnv = docsMap.get('stremioMeta');
    if (considerDoc('stremioMeta', remEnv)) {
      const localSnap = getStremioMetaSnapshot();
      const localSM: StremioMetaSnapshot = {
        syncMeta: localSnap.syncMeta as Record<string, { mtime: number; [k: string]: unknown }>,
        syncedLikes: localSnap.syncedLikes,
        updatedAt: ledger.stremioMetaAt,
      };
      const remSM = remEnv?.value as StremioMetaSnapshot | undefined;
      const merged = mergeStremioMeta(localSM, remSM || null);
      ledger.stremioMetaAt = merged.updatedAt;
      if (
        JSON.stringify(merged.syncMeta) !== JSON.stringify(localSnap.syncMeta) ||
        JSON.stringify(merged.syncedLikes) !== JSON.stringify(localSnap.syncedLikes)
      ) {
        applyRemoteStremioMeta(merged.syncMeta as Record<string, LocalSyncMeta>, merged.syncedLikes);
      }
      const hasMeta = Object.keys(merged.syncMeta).length > 0 || Object.keys(merged.syncedLikes).length > 0;
      if (hasMeta && (!remSM || JSON.stringify(stripUndefined(merged)) !== JSON.stringify(stripUndefined(remSM)))) {
        docsToPush.add('stremioMeta');
      }
    }
  }

  // Apply merged AppState into store (writes localStorage + flushes /api/state -> data/state.json on PC)
  if (storeChanged) {
    applyingRemote = true;
    try {
      const activeId = nextProfiles.some((p) => p.id === s.activeProfile) ? s.activeProfile : pId;
      let nextState: AppState;
      if (activeId === pId) {
        delete nextOtherProfiles[pId];
        nextState = {
          ...s,
          settings: nextSettings,
          myList: nextMyList,
          history: nextHistory,
          watchLog: nextWatchLog,
          ratings: nextRatings,
          items: nextItems,
          seriesPrefs: nextSeriesPrefs,
          profiles: nextProfiles,
          activeProfile: activeId,
          otherProfiles: nextOtherProfiles,
        };
      } else {
        // User is currently viewing a non-primary profile: keep primary inside otherProfiles
        nextOtherProfiles[pId] = {
          myList: nextMyList,
          history: nextHistory,
          watchLog: nextWatchLog,
          ratings: nextRatings,
          items: nextItems,
          seriesPrefs: nextSeriesPrefs,
          prefs: {},
        };
        const activeData = nextOtherProfiles[activeId];
        delete nextOtherProfiles[activeId];
        nextState = {
          ...s,
          settings: nextSettings,
          myList: activeData ? activeData.myList : s.myList,
          history: activeData ? activeData.history : s.history,
          watchLog: activeData ? activeData.watchLog : s.watchLog,
          ratings: activeData ? activeData.ratings : s.ratings,
          items: activeData ? activeData.items : s.items,
          seriesPrefs: activeData ? activeData.seriesPrefs : s.seriesPrefs,
          profiles: nextProfiles,
          activeProfile: activeId,
          otherProfiles: nextOtherProfiles,
        };
      }
      applyRemoteStoreState(nextState);
    } finally {
      applyingRemote = false;
    }
  }

  ledger.lastSyncedAccountUid = activeAccountUid || undefined;
  persistLedger(isInitial);

  if (docsToPush.size > 0) {
    for (const k of docsToPush) dirtyKeys.add(k);
    setSyncStatus({ pendingCount: dirtyKeys.size });
    if (isInitial) void flushAccountSync();
    else schedulePush();
  } else {
    setSyncStatus({
      state: navigator.onLine === false ? 'offline' : 'synced',
      lastSyncAt: Date.now(),
      pendingCount: dirtyKeys.size,
      error: null,
    });
  }
}

// ---------- attaching / detaching Firestore listener ----------

function detachSyncListener() {
  if (stateColUnsub) {
    stateColUnsub();
    stateColUnsub = null;
  }
  clearTimeout(pushTimer);
  pushTimer = undefined;
  activeAccountUid = null;
  initialSnapshotHandled = false;
  serverSnapshotSeen = false;
  lastRemoteJson.clear();
  dirtyKeys.clear();
  setSyncStatus({ state: 'idle', pendingCount: 0, error: null });
}

function attachSyncListener(accountUid: string) {
  if (activeAccountUid === accountUid && stateColUnsub) return;
  detachSyncListener();
  activeAccountUid = accountUid;
  initialSnapshotHandled = false;
  serverSnapshotSeen = false;

  // If switching to a different Google account on this device, reset stale tombstones from the prior account
  if (ledger.lastSyncedAccountUid && ledger.lastSyncedAccountUid !== accountUid) {
    ledger = emptyLedger();
  }

  setSyncStatus({ state: navigator.onLine === false ? 'offline' : 'syncing', error: null });
  const db = getFirebaseDb();
  const stateCol = collection(db, 'users', accountUid, 'state');

  stateColUnsub = onSnapshot(
    stateCol,
    (snap) => {
      if (activeAccountUid !== accountUid) return;
      const fromCache = Boolean(snap.metadata?.fromCache);

      // On first connect while online, wait for the real server snapshot before treating an empty
      // local persistentLocalCache as an empty cloud account (prevents fresh devices pushing defaults).
      if (!serverSnapshotSeen && fromCache && snap.empty && navigator.onLine !== false) {
        return;
      }

      const docsMap = new Map<string, SyncDocEnvelope>();
      snap.forEach((d) => {
        const data = d.data() as Partial<SyncDocEnvelope> | undefined;
        if (!data || !('value' in data)) return;
        docsMap.set(d.id, {
          value: data.value,
          updatedAt: Number(data.updatedAt) || 0,
          deviceId: String(data.deviceId || ''),
        });
      });

      const isFirstServer = !serverSnapshotSeen && !fromCache;
      if (!fromCache) serverSnapshotSeen = true;

      const runInitialMerge = !initialSnapshotHandled || isFirstServer;
      initialSnapshotHandled = true;

      if (runInitialMerge) {
        processRemoteSnapshot(docsMap, true);
        return;
      }

      // Subsequent live updates: process only changed docs so untouched local state isn't re-diffed
      const changedMap = new Map<string, SyncDocEnvelope>();
      for (const ch of snap.docChanges()) {
        if (ch.type === 'removed') continue;
        const env = docsMap.get(ch.doc.id);
        if (env) changedMap.set(ch.doc.id, env);
      }
      if (!changedMap.size) {
        setSyncStatus({
          state: fromCache && navigator.onLine === false ? 'offline' : 'synced',
          lastSyncAt: Date.now(),
          pendingCount: dirtyKeys.size,
        });
        return;
      }
      processRemoteSnapshot(changedMap, false);
    },
    (err) => {
      if (activeAccountUid !== accountUid) return;
      setSyncStatus({
        state: navigator.onLine === false ? 'offline' : 'error',
        error: err?.code || 'SYNC_ERROR',
      });
    },
  );
}

/** Manual "Sync now" trigger from Settings: pulls fresh snapshot and pushes any dirty keys. */
export async function syncAccountNow(): Promise<boolean> {
  if (!activeAccountUid) return false;
  const uid = activeAccountUid;
  scanPlayerLocalKeys();
  setSyncStatus({ state: 'syncing', error: null });
  try {
    const db = getFirebaseDb();
    const snap = await getDocs(collection(db, 'users', uid, 'state'));
    if (activeAccountUid !== uid) return false;
    const docsMap = new Map<string, SyncDocEnvelope>();
    snap.forEach((d) => {
      const data = d.data() as Partial<SyncDocEnvelope> | undefined;
      if (!data || !('value' in data)) return;
      docsMap.set(d.id, {
        value: data.value,
        updatedAt: Number(data.updatedAt) || 0,
        deviceId: String(data.deviceId || ''),
      });
    });
    processRemoteSnapshot(docsMap, true);
    await flushAccountSync();
    return true;
  } catch {
    setSyncStatus({
      state: navigator.onLine === false ? 'offline' : 'error',
      error: navigator.onLine === false ? null : 'SYNC_ERROR',
    });
    return false;
  }
}

function handleAccountChange(next: AccountState) {
  if (next.status === 'signedIn' && next.accountUid) {
    attachSyncListener(next.accountUid);
  } else if (next.status === 'signedOut') {
    detachSyncListener();
  }
}

/** Boots Firebase Auth + Firestore live sync once (called from main.tsx after loadFromServer). */
export function initAccountSystem(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  // Baseline observations for Player.tsx-owned localStorage keys
  try { lastObservedVol = localStorage.getItem(VOL_KEY); } catch { lastObservedVol = null; }
  const initSync = readLocalSubSyncRaw();
  lastObservedSubSync = {};
  for (const [k, v] of Object.entries(initSync)) lastObservedSubSync[k] = String(v);

  // Subscribe to all owned stores & modules
  onStoreChange(handleLocalStoreChange);
  onHistoryCleared((at) => {
    if (applyingRemote) return;
    ledger.historyClearedAt = at;
    ledger.watchedRanges = {};
    markDirty('history', at);
    markDirty('watchLog', at);
    markDirty('watchedRanges', at);
    persistLedger();
  });
  onWatchedRangesChange((map) => {
    if (applyingRemote) return;
    const now = Date.now();
    ledger.watchedRanges = encodeWatchedRanges(map, ledger.watchedRanges, now);
    markDirty('watchedRanges', now);
    persistLedger();
  });
  onSeriesAudioChange((map) => {
    if (applyingRemote) return;
    const now = Date.now();
    for (const id of Object.keys(map)) ledger.seriesPrefsAt[id] = now;
    markDirty('seriesPrefs', now);
    persistLedger();
  });
  onSubPosChange(() => {
    if (applyingRemote) return;
    const now = Date.now();
    ledger.subPosAt = now;
    markDirty('subPos', now);
    persistLedger();
  });
  onDiscoverSelectionChange(() => {
    if (applyingRemote) return;
    const now = Date.now();
    ledger.discoverAt = now;
    markDirty('discover', now);
    persistLedger();
  });
  onStremioMetaChange(() => {
    if (applyingRemote) return;
    const now = Date.now();
    ledger.stremioMetaAt = now;
    markDirty('stremioMeta', now);
    persistLedger();
  });

  // Periodic lightweight scan for Player.tsx-owned localStorage keys (volume + per-video subtitle offset)
  window.setInterval(scanPlayerLocalKeys, 4000);
  window.addEventListener('hashchange', scanPlayerLocalKeys);

  // Flush on page hide / tab switch / reconnect / sign-out
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      scanPlayerLocalKeys();
      void flushAccountSync();
    }
  });
  window.addEventListener('pagehide', () => {
    scanPlayerLocalKeys();
    void flushAccountSync();
  });
  window.addEventListener('online', () => {
    if (activeAccountUid) {
      setSyncStatus({ state: dirtyKeys.size ? 'syncing' : 'synced', error: null });
      void flushAccountSync();
    }
  });
  window.addEventListener('offline', () => {
    if (activeAccountUid) setSyncStatus({ state: 'offline' });
  });

  onBeforeSignOut(async () => {
    scanPlayerLocalKeys();
    await flushAccountSync();
  });

  onAccountChange(handleAccountChange);
  initFirebaseAuth();
  handleAccountChange(getAccountState());
}
