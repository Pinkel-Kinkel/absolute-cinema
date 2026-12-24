// Live Firestore sync engine for Absolute Cinema accounts.
// Syncs users/{uid}/state/{key} via onSnapshot + persistentLocalCache (offline-capable),
// debounces writes (~1.5 s), and flushes on visibilitychange / pagehide / online / sign-out.
// Never logs tokens, authKeys, RD keys, or private user data.
import { useSyncExternalStore } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  type QuerySnapshot,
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
  replaceStoreForAccountSwitch,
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
  resetStremioSyncBaseline,
  type LocalSyncMeta,
} from './stremioAccount';
import {
  flushReleaseAlertsBeforeSwitch,
  getReleaseAlertsRawState,
  RELEASE_ALERTS_STORAGE_KEY,
  reloadLocalReleaseAlerts,
} from '../lib/releaseWatch';
import {
  getAccountState,
  getActiveSlotId,
  getFirebaseDb,
  getLocalDeviceId,
  initFirebaseAuth,
  onAccountChange,
  onBeforeAccountSwitch,
  onBeforeProfileRemove,
  onBeforeSignOut,
  updateSlotLegacySubProfiles,
  type AccountState,
} from './firebase';
import {
  baseKeyFromDocId,
  canonicalStringify,
  CHUNK_MANIFEST_VERSION,
  compactItem,
  decodeWatchedRanges,
  encodeWatchedRanges,
  extractChunkableEntries,
  extractProfileFromAppState,
  getLegacySubProfiles,
  mergeHistoryLedger,
  mergeItemsMap,
  mergeMyListLedger,
  mergeProfileBlob,
  clearProfileBlobHistory,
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
  planChunkedWrite,
  primaryProfileId,
  profileDataFromBlob,
  profilesFromLedger,
  ratingsFromLedger,
  reassembleLogicalDocs,
  seriesPrefsFromLedger,
  shouldStoreChunked,
  stripUndefined,
  watchLogFromLedger,
  watchLogKey,
  type DiscoverSelectionLike,
  type ExistingChunkInfo,
  type HistoryLedger,
  type MyListLedger,
  type ProfilesLedger,
  type RatingsLedger,
  type ReassembledDoc,
  type SeriesPrefsLedger,
  type SettingsLedger,
  type StremioMetaSnapshot,
  type SubSyncMap,
  type SyncChunkDoc,
  type SyncDocEnvelope,
  type SyncManifestDoc,
  type SyncedProfileBlob,
  type SyncedWatchedRangesMap,
  type WatchLogLedger,
} from './accountSyncCore';
import type { AppState, HistoryEntry, Item, ProfileData, Settings } from '../types';

export interface AccountSyncStatus {
  state: 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
  lastSyncAt: number;
  pendingCount: number;
  error: string | null;
}

const DEBOUNCE_MS = 1500;
const LEDGER_KEY = 'ac-account-ledger-v1';
const VOL_KEY = 'ac-vol';
const SYNC_PREFIX = 'ac-sync-';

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
const lastRemoteCanon = new Map<string, string>();
const remoteStates = new Map<string, ReassembledDoc>();
const recentlyDeletedChunks = new Map<string, number>();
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

  // Per-video subtitle offsets (ac-sync-<videoId>)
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
      settings: stripUndefined(withoutDeviceSettings({ ...s.settings })),
      fieldTimes: withoutDeviceSettings({ ...ledger.settingsFieldTimes }),
    };
    const maxField = Math.max(0, ...Object.values(val.fieldTimes));
    return { value: val, updatedAt: Math.max(maxField, ledger.docUpdatedAt.settings || 0) };
  }
  if (key === 'myList') {
    return { value: stripUndefined(ledger.myList), updatedAt: fallbackAt };
  }
  if (key === 'history') {
    const entries: Record<string, HistoryEntry> = {};
    for (const [id, entry] of Object.entries(primary.history || {})) {
      if (!entry) continue;
      entries[id] = stripUndefined({ ...entry, item: entry.item ? compactItem(entry.item) : entry.item });
    }
    const val: HistoryLedger = {
      entries,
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

/**
 * Personal, per-device preferences: they stay on the device and are never sent to or taken from the
 * account (a phone and a TV need different subtitle sizes, volumes and qualities).
 */
// keys (Real-Debrid, Gemini…) and add-ons belong to the account: shared by its devices and profiles, never
// with other accounts. Only these per-device looks and sounds stay on the device.
export const DEVICE_ONLY_SETTINGS = ['subtitleSize', 'subColor', 'subBackground', 'reduceMotion', 'defaultQuality'] as const;
const DEVICE_ONLY_DOCS = new Set(['volume', 'subPos']);

function withoutDeviceSettings<T extends Record<string, unknown>>(o: T): T {
  const out = { ...o };
  for (const k of DEVICE_ONLY_SETTINGS) delete (out as Record<string, unknown>)[k];
  return out;
}

function markDirty(key: string, at = Date.now()) {
  if (DEVICE_ONLY_DOCS.has(key)) return;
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

const CHUNK_WRITE_CONCURRENCY = 6;

function markSelfDeletedChunk(docId: string) {
  const now = Date.now();
  recentlyDeletedChunks.set(docId, now);
  if (recentlyDeletedChunks.size > 200) {
    for (const [k, ts] of recentlyDeletedChunks) {
      if (now - ts > 60_000) recentlyDeletedChunks.delete(k);
    }
  }
}

function hasStaleChunks(remDoc: ReassembledDoc | undefined): boolean {
  if (!remDoc) return false;
  if (!remDoc.manifest) return remDoc.allChunkIdsInFirestore.size > 0;
  const active = new Set(remDoc.manifest.chunks);
  for (const cid of remDoc.allChunkIdsInFirestore) {
    if (!active.has(cid)) return true;
  }
  return false;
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
 * Writes one logical state key to Firestore, automatically chunking large / growing keys
 * (`history`, `items`, and any map-based key over threshold) into `${key}__0..N` + manifest doc.
 * Writes ONLY changed chunks first, then updates the manifest, then deletes stale chunks.
 */
async function writeLogicalDoc(
  db: ReturnType<typeof getFirebaseDb>,
  uid: string,
  key: string,
  rawValue: unknown,
  updatedAt: number,
): Promise<boolean> {
  const cleanValue = stripUndefined(rawValue);
  const canon = canonicalStringify(cleanValue);
  const prevRemote = remoteStates.get(key);
  const useChunks = shouldStoreChunked(key, cleanValue, prevRemote?.isChunked || false);

  if (!useChunks) {
    if (lastRemoteCanon.get(key) === canon && !prevRemote?.isChunked) return true;
    const payload: SyncDocEnvelope = stripUndefined({
      value: cleanValue,
      updatedAt,
      deviceId,
    });
    try {
      await setDoc(doc(db, 'users', uid, 'state', key), payload);
      lastRemoteCanon.set(key, canon);
      remoteStates.set(key, {
        key,
        envelope: payload,
        isChunked: false,
        manifest: null,
        chunks: new Map(),
        allChunkIdsInFirestore: new Set(),
        hasMissingManifestChunk: false,
      });
      return true;
    } catch {
      return false;
    }
  }

  const extracted = extractChunkableEntries(key, cleanValue, Date.now());
  if (!extracted) {
    if (lastRemoteCanon.get(key) === canon) return true;
    const payload: SyncDocEnvelope = stripUndefined({ value: cleanValue, updatedAt, deviceId });
    try {
      await setDoc(doc(db, 'users', uid, 'state', key), payload);
      lastRemoteCanon.set(key, canon);
      return true;
    } catch {
      return false;
    }
  }

  const prevChunks: ExistingChunkInfo[] = prevRemote
    ? [...prevRemote.chunks.entries()].map(([docId, c]) => ({
        docId,
        index: c.index,
        entries: c.entries,
        hash: c.hash,
      }))
    : [];
  const prevAllIds = new Set<string>(prevRemote?.allChunkIdsInFirestore || []);
  if (prevRemote) {
    for (const cid of prevRemote.chunks.keys()) prevAllIds.add(cid);
  }

  const plan = planChunkedWrite(
    key,
    extracted.entries,
    prevChunks,
    prevAllIds,
    prevRemote?.manifest || null,
    extracted.meta,
    { getOrder: extracted.getOrder },
  );

  if (!plan.changedChunks.length && !plan.manifestChanged && !plan.staleChunkIds.length && prevRemote?.isChunked) {
    lastRemoteCanon.set(key, canon);
    return true;
  }

  const nextChunksMap = new Map<string, SyncChunkDoc>(prevRemote?.chunks || []);
  const nextAllIds = new Set<string>(prevAllIds);

  // Step 1: Write ONLY new/changed chunks first so the manifest never references missing chunks
  let chunkWriteFailed = false;
  if (plan.changedChunks.length > 0) {
    await runBounded(plan.changedChunks, CHUNK_WRITE_CONCURRENCY, async (ch) => {
      if (activeAccountUid !== uid) { chunkWriteFailed = true; return; }
      const chunkPayload: SyncChunkDoc = stripUndefined({
        chunkOf: key,
        index: ch.index,
        entries: ch.entries,
        hash: ch.hash,
        updatedAt,
        deviceId,
      });
      try {
        await setDoc(doc(db, 'users', uid, 'state', ch.docId), chunkPayload);
        nextChunksMap.set(ch.docId, chunkPayload);
        nextAllIds.add(ch.docId);
      } catch {
        chunkWriteFailed = true;
      }
    });
  }

  if (chunkWriteFailed || activeAccountUid !== uid) {
    // Remember chunks that did land so retry skips them and can clean up orphans
    if (nextAllIds.size > 0) {
      remoteStates.set(key, {
        key,
        envelope: prevRemote?.envelope || { value: cleanValue, updatedAt, deviceId },
        isChunked: prevRemote?.isChunked || false,
        manifest: prevRemote?.manifest || null,
        chunks: nextChunksMap,
        allChunkIdsInFirestore: nextAllIds,
        hasMissingManifestChunk: prevRemote?.hasMissingManifestChunk || false,
      });
    }
    return false;
  }

  // Step 2: Commit the small manifest doc listing active chunks + hashes + compact metadata
  let finalManifest: SyncManifestDoc | null = prevRemote?.manifest || null;
  if (plan.manifestChanged) {
    const manifestPayload: SyncManifestDoc = stripUndefined({
      chunked: true,
      version: CHUNK_MANIFEST_VERSION,
      chunks: plan.chunkIds,
      chunkHashes: plan.chunkHashes,
      meta: extracted.meta,
      updatedAt,
      deviceId,
    });
    try {
      await setDoc(doc(db, 'users', uid, 'state', key), manifestPayload);
      finalManifest = manifestPayload;
    } catch {
      if (nextAllIds.size > 0) {
        remoteStates.set(key, {
          key,
          envelope: prevRemote?.envelope || { value: cleanValue, updatedAt, deviceId },
          isChunked: prevRemote?.isChunked || false,
          manifest: prevRemote?.manifest || null,
          chunks: nextChunksMap,
          allChunkIdsInFirestore: nextAllIds,
          hasMissingManifestChunk: prevRemote?.hasMissingManifestChunk || false,
        });
      }
      return false;
    }
  }

  // Step 3: Delete stale chunk docs only after all active chunks and manifest succeeded
  let deleteFailed = false;
  if (plan.staleChunkIds.length > 0) {
    await runBounded(plan.staleChunkIds, CHUNK_WRITE_CONCURRENCY, async (staleId) => {
      if (activeAccountUid !== uid) return;
      markSelfDeletedChunk(staleId);
      try {
        await deleteDoc(doc(db, 'users', uid, 'state', staleId));
        nextChunksMap.delete(staleId);
        nextAllIds.delete(staleId);
      } catch {
        deleteFailed = true;
      }
    });
  }

  // Keep only active chunks in nextChunksMap
  const activeSet = new Set(plan.chunkIds);
  for (const cid of [...nextChunksMap.keys()]) {
    if (!activeSet.has(cid)) nextChunksMap.delete(cid);
  }

  lastRemoteCanon.set(key, canon);
  remoteStates.set(key, {
    key,
    envelope: { value: cleanValue, updatedAt, deviceId },
    isChunked: true,
    manifest: finalManifest,
    chunks: nextChunksMap,
    allChunkIdsInFirestore: nextAllIds,
    hasMissingManifestChunk: false,
  });

  return !deleteFailed;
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
        const ok = await writeLogicalDoc(db, uid, key, built.value, built.updatedAt || now);
        if (!ok) {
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
    if (prev.history !== next.history) {
      const gone = (nextBlob.history.deletedVideos ??= {});
      for (const [id, old] of Object.entries(prev.history)) {
        const kept = next.history[id];
        if (kept) for (const vid of Object.keys(old.videos || {})) if (!kept.videos?.[vid]) gone[vid] = now;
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

function collectRawDocs(snap: QuerySnapshot): Map<string, Record<string, unknown>> {
  const rawDocs = new Map<string, Record<string, unknown>>();
  snap.forEach((d) => {
    const data = d.data() as Record<string, unknown> | undefined;
    if (data && typeof data === 'object') rawDocs.set(d.id, data);
  });
  return rawDocs;
}

function processRemoteSnapshot(
  docsMap: Map<string, ReassembledDoc>,
  isInitial: boolean,
  touchedKeys?: Set<string>,
  selfEchoKeys?: Set<string>,
) {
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

  // canonicalStringify already leaves undefined out, so nothing is copied first; each cloud value is read once
  const remoteCanon = new Map<ReassembledDoc, string>();
  const canonOf = (doc: ReassembledDoc): string => {
    let c = remoteCanon.get(doc);
    if (c === undefined) { c = canonicalStringify(doc.envelope.value); remoteCanon.set(doc, c); }
    return c;
  };

  const considerDoc = (key: string, remDoc: ReassembledDoc | undefined) => {
    if (DEVICE_ONLY_DOCS.has(key)) return false; // this device's own look & sound
    if (remDoc) lastRemoteCanon.set(key, canonOf(remDoc));
    if (!isInitial) {
      if (touchedKeys && !touchedKeys.has(key)) return false;
      if (selfEchoKeys?.has(key)) return false;
      if (!remDoc) return false;
    }
    return true;
  };

  const shouldPushKey = (
    key: string,
    remDoc: ReassembledDoc | undefined,
    mergedValue: unknown,
    hasContent: boolean,
  ): boolean => {
    if (!hasContent) {
      return Boolean(isInitial && remDoc && hasStaleChunks(remDoc));
    }
    if (!remDoc) return true;
    if (canonicalStringify(mergedValue) !== canonOf(remDoc)) {
      return true;
    }
    // Migrate existing legacy single docs (e.g. history / items or any oversized map) to chunked docs on first run
    if (!remDoc.isChunked && shouldStoreChunked(key, mergedValue, false)) {
      return true;
    }
    // On initial sync, also clean up any orphan/stale chunk docs from a prior interrupted write
    if (isInitial && remDoc.isChunked && hasStaleChunks(remDoc)) {
      return true;
    }
    return false;
  };

  // 1) Settings
  {
    const remDoc = docsMap.get('settings');
    if (considerDoc('settings', remDoc)) {
      const localSL: SettingsLedger = { settings: s.settings, fieldTimes: ledger.settingsFieldTimes };
      const remSL = remDoc?.envelope.value as SettingsLedger | undefined;
      const merged = mergeSettingsLedger(localSL, remSL || null, DEFAULT_SETTINGS, {
        initialMerge: isInitial,
        localDocAt: isFreshDevice ? 0 : (ledger.docUpdatedAt.settings || s.savedAt || 0),
        remoteDocAt: remDoc?.envelope.updatedAt || 0,
      });
      ledger.settingsFieldTimes = merged.fieldTimes;
      // the device-only fields always keep this device's values, whatever the account holds
      const deviceVals: Record<string, unknown> = {};
      for (const k of DEVICE_ONLY_SETTINGS) deviceVals[k] = (s.settings as unknown as Record<string, unknown>)[k];
      merged.settings = { ...merged.settings, ...deviceVals } as typeof merged.settings;
      if (canonicalStringify(merged.settings) !== canonicalStringify(s.settings)) {
        nextSettings = merged.settings;
        storeChanged = true;
      }
      if (!remSL || canonicalStringify(stripUndefined(merged)) !== canonicalStringify(stripUndefined(remSL))) {
        docsToPush.add('settings');
      }
    }
  }

  // 2) History (merge before watchLog & watchedRanges so clearedAt propagates)
  {
    const remDoc = docsMap.get('history');
    if (considerDoc('history', remDoc)) {
      const localHL: HistoryLedger = {
        entries: localPrimary.history,
        clearedAt: ledger.historyClearedAt,
        deletedVideos: ledger.deletedVideos,
      };
      const remHL = remDoc?.envelope.value as HistoryLedger | undefined;
      const merged = mergeHistoryLedger(localHL, remHL || null, now);
      ledger.historyClearedAt = merged.clearedAt;
      ledger.deletedVideos = merged.deletedVideos || {};
      if (canonicalStringify(merged.entries) !== canonicalStringify(localPrimary.history)) {
        nextHistory = merged.entries;
        storeChanged = true;
      }
      const hasContent = Object.keys(merged.entries).length > 0 || merged.clearedAt > 0;
      if (shouldPushKey('history', remDoc, merged, hasContent)) {
        docsToPush.add('history');
      }
    }
  }

  // 3) My List
  {
    const remDoc = docsMap.get('myList');
    if (considerDoc('myList', remDoc)) {
      const remML = remDoc?.envelope.value as MyListLedger | undefined;
      const merged = mergeMyListLedger(ledger.myList, remML || null, now);
      ledger.myList = merged;
      const list = myListFromLedger(merged);
      if (canonicalStringify(list) !== canonicalStringify(localPrimary.myList)) {
        nextMyList = list;
        storeChanged = true;
      }
      if (shouldPushKey('myList', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('myList');
      }
    }
  }

  // 4) Watch Log (Diary)
  {
    const remDoc = docsMap.get('watchLog');
    if (considerDoc('watchLog', remDoc)) {
      const remWL = remDoc?.envelope.value as WatchLogLedger | undefined;
      const merged = mergeWatchLogLedger(ledger.watchLog, remWL || null, ledger.historyClearedAt, now);
      ledger.watchLog = merged;
      const log = watchLogFromLedger(merged);
      if (canonicalStringify(log) !== canonicalStringify(localPrimary.watchLog)) {
        nextWatchLog = log;
        storeChanged = true;
      }
      if (shouldPushKey('watchLog', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('watchLog');
      }
    }
  }

  // 5) Ratings (likes / loves / dislikes)
  {
    const remDoc = docsMap.get('ratings');
    if (considerDoc('ratings', remDoc)) {
      const remRL = remDoc?.envelope.value as RatingsLedger | undefined;
      const merged = mergeRatingsLedger(ledger.ratings, remRL || null, now);
      ledger.ratings = merged;
      const rMap = ratingsFromLedger(merged);
      if (canonicalStringify(rMap) !== canonicalStringify(localPrimary.ratings)) {
        nextRatings = rMap;
        storeChanged = true;
      }
      if (shouldPushKey('ratings', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('ratings');
      }
    }
  }

  // 6) Items snapshots
  {
    const remDoc = docsMap.get('items');
    if (considerDoc('items', remDoc)) {
      const remItems = remDoc?.envelope.value as Record<string, Item> | undefined;
      const merged = mergeItemsMap(localPrimary.items, remItems || null);
      if (canonicalStringify(merged) !== canonicalStringify(localPrimary.items)) {
        nextItems = merged;
        storeChanged = true;
      }
      if (shouldPushKey('items', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('items');
      }
    }
  }

  // 7) Series Prefs + Series Audio
  {
    const remDoc = docsMap.get('seriesPrefs');
    if (considerDoc('seriesPrefs', remDoc)) {
      const localSPL = currentSeriesPrefsLedger(s);
      const remSPL = remDoc?.envelope.value as SeriesPrefsLedger | undefined;
      const merged = mergeSeriesPrefsLedger(localSPL, remSPL || null);
      for (const [id, entry] of Object.entries(merged)) ledger.seriesPrefsAt[id] = entry.updatedAt;
      const extracted = seriesPrefsFromLedger(merged);
      if (canonicalStringify(extracted.seriesPrefs) !== canonicalStringify(localPrimary.seriesPrefs)) {
        nextSeriesPrefs = extracted.seriesPrefs;
        storeChanged = true;
      }
      if (canonicalStringify(extracted.seriesAudio) !== canonicalStringify(nextSeriesAudio)) {
        nextSeriesAudio = extracted.seriesAudio;
        applyRemoteSeriesAudioMap(extracted.seriesAudio);
      }
      if (shouldPushKey('seriesPrefs', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('seriesPrefs');
      }
    }
  }

  // 8) Watched Ranges
  {
    const remDoc = docsMap.get('watchedRanges');
    if (considerDoc('watchedRanges', remDoc)) {
      const remWR = remDoc?.envelope.value as SyncedWatchedRangesMap | undefined;
      const merged = mergeWatchedRanges(ledger.watchedRanges, remWR || null, ledger.historyClearedAt);
      ledger.watchedRanges = merged;
      const decoded = decodeWatchedRanges(merged);
      if (canonicalStringify(decoded) !== canonicalStringify(getWatchedRanges())) {
        applyRemoteWatchedRanges(decoded);
      }
      if (shouldPushKey('watchedRanges', remDoc, merged, Object.keys(merged).length > 0)) {
        docsToPush.add('watchedRanges');
      }
    }
  }

  // 9) Profiles & Extra Profiles
  {
    const remDoc = docsMap.get('profiles');
    if (considerDoc('profiles', remDoc)) {
      const remPL = remDoc?.envelope.value as ProfilesLedger | undefined;
      const merged = mergeProfilesLedger(ledger.profiles, remPL || null, now);
      ledger.profiles = merged;
      const list = profilesFromLedger(merged, s.profiles);
      if (canonicalStringify(list) !== canonicalStringify(s.profiles)) {
        nextProfiles = list;
        storeChanged = true;
      }
      if (Object.keys(merged).length > 0 && (!remPL || canonicalStringify(stripUndefined(merged)) !== canonicalStringify(stripUndefined(remPL)))) {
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
      const remDocP = docsMap.get(docKey);
      if (!considerDoc(docKey, remDocP)) continue;
      const remBlob = remDocP?.envelope.value as SyncedProfileBlob | undefined;
      const merged = mergeProfileBlob(ledger.extraProfiles[pid] || null, remBlob || null, now);
      ledger.extraProfiles[pid] = merged;
      const nextPData = profileDataFromBlob(merged);
      if (canonicalStringify(nextPData) !== canonicalStringify(s.otherProfiles[pid])) {
        storeChanged = true;
      }
      nextOtherProfiles[pid] = nextPData;
      if (shouldPushKey(docKey, remDocP, merged, true)) {
        docsToPush.add(docKey);
      }
    }
  }

  // 10) Subtitle vertical position (subPos)
  {
    const remDoc = docsMap.get('subPos');
    if (considerDoc('subPos', remDoc)) {
      const localPos = getSubPos();
      const remEnv = remDoc?.envelope;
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

  // 11) Volume (ac-vol)
  {
    const remDoc = docsMap.get('volume');
    if (considerDoc('volume', remDoc)) {
      const localVol = readLocalVolume();
      const remEnv = remDoc?.envelope;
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

  // 12) Discover selection (ac-discover-v1)
  {
    const remDoc = docsMap.get('discover');
    if (considerDoc('discover', remDoc)) {
      const localSel = loadDiscoverSelection();
      const isDefaultDiscover = localSel.type === 'movie' && !localSel.catalog && !localSel.genre && !localSel.year;
      const remEnv = remDoc?.envelope;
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
        if (canonicalStringify(merged.value) !== canonicalStringify(localSel)) {
          applyRemoteDiscoverSelection(merged.value as DiscoverSelection);
        }
        if ((!remSel && !isDefaultDiscover) || (remSel && canonicalStringify(merged.value) !== canonicalStringify(remSel.value))) {
          docsToPush.add('discover');
        }
      }
    }
  }

  // 13) Per-video subtitle sync offsets (ac-sync-*)
  {
    const remDoc = docsMap.get('subSync');
    if (considerDoc('subSync', remDoc)) {
      const remSS = remDoc?.envelope.value as SubSyncMap | undefined;
      const merged = mergeSubSyncMap(ledger.subSync, remSS || null);
      ledger.subSync = merged;
      writeLocalSubSync(merged);
      if (Object.keys(merged).length > 0 && (!remSS || canonicalStringify(stripUndefined(merged)) !== canonicalStringify(stripUndefined(remSS)))) {
        docsToPush.add('subSync');
      }
    }
  }

  // 14) Stremio two-way sync metadata
  {
    const remDoc = docsMap.get('stremioMeta');
    if (considerDoc('stremioMeta', remDoc)) {
      const localSnap = getStremioMetaSnapshot();
      const localSM: StremioMetaSnapshot = {
        syncMeta: localSnap.syncMeta as Record<string, { mtime: number; [k: string]: unknown }>,
        syncedLikes: localSnap.syncedLikes,
        updatedAt: ledger.stremioMetaAt,
      };
      const remSM = remDoc?.envelope.value as StremioMetaSnapshot | undefined;
      const merged = mergeStremioMeta(localSM, remSM || null);
      ledger.stremioMetaAt = merged.updatedAt;
      if (
        canonicalStringify(merged.syncMeta) !== canonicalStringify(localSnap.syncMeta) ||
        canonicalStringify(merged.syncedLikes) !== canonicalStringify(localSnap.syncedLikes)
      ) {
        applyRemoteStremioMeta(merged.syncMeta as Record<string, LocalSyncMeta>, merged.syncedLikes);
      }
      const hasMeta = Object.keys(merged.syncMeta).length > 0 || Object.keys(merged.syncedLikes).length > 0;
      if (shouldPushKey('stremioMeta', remDoc, merged, hasMeta)) {
        docsToPush.add('stremioMeta');
      }
    }
  }

  // Apply merged AppState into store (writes localStorage + flushes /api/state -> data/state.json on PC)
  if (storeChanged) {
    applyingRemote = true;
    try {
      // The selected profile is device state. A remote snapshot may update profile metadata,
      // but must never choose a different profile on this device (only if the selected one was deleted).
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
      updateSlotLegacySubProfiles(getActiveSlotId(), getLegacySubProfiles(nextState));
    } finally {
      applyingRemote = false;
    }
  } else {
    updateSlotLegacySubProfiles(getActiveSlotId(), getLegacySubProfiles(getState()));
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
  lastRemoteCanon.clear();
  remoteStates.clear();
  recentlyDeletedChunks.clear();
  dirtyKeys.clear();
  setSyncStatus({ state: 'idle', pendingCount: 0, error: null });
}

function attachSyncListener(accountUid: string) {
  if (activeAccountUid === accountUid && stateColUnsub) return;
  detachSyncListener();
  activeAccountUid = accountUid;
  initialSnapshotHandled = false;
  serverSnapshotSeen = false;

  // Switching this device to a different account (another Gmail, or joining a family account): what is
  // on the device belongs to the previous account (already in its cloud) and must not merge into this one
  if (ledger.lastSyncedAccountUid && ledger.lastSyncedAccountUid !== accountUid) {
    wipeLocalAccountData();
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

      const rawDocs = collectRawDocs(snap);
      const reassembled = reassembleLogicalDocs(rawDocs, Date.now());
      remoteStates.clear();
      for (const [k, rd] of reassembled) remoteStates.set(k, rd);

      const isFirstServer = !serverSnapshotSeen && !fromCache;
      if (!fromCache) serverSnapshotSeen = true;

      const runInitialMerge = !initialSnapshotHandled || isFirstServer;
      initialSnapshotHandled = true;

      if (runInitialMerge) {
        processRemoteSnapshot(reassembled, true);
        return;
      }

      // Subsequent live updates: map changed/added/removed chunk or manifest docs to their logical keys
      const touchedKeys = new Set<string>();
      const hasForeignChange = new Set<string>();
      const nowTs = Date.now();
      for (const ch of snap.docChanges()) {
        const docId = ch.doc.id;
        const data = ch.doc.data() as Record<string, unknown> | undefined;
        const baseKey =
          (data && typeof data.chunkOf === 'string' && data.chunkOf) ||
          baseKeyFromDocId(docId);
        if (ch.type === 'removed') {
          const selfDelAt = recentlyDeletedChunks.get(docId);
          if (selfDelAt && nowTs - selfDelAt < 60_000) continue;
          touchedKeys.add(baseKey);
          hasForeignChange.add(baseKey);
          continue;
        }
        touchedKeys.add(baseKey);
        const docDev = String(data?.deviceId || '');
        if (docDev !== deviceId) hasForeignChange.add(baseKey);
      }

      if (!touchedKeys.size) {
        setSyncStatus({
          state: fromCache && navigator.onLine === false ? 'offline' : 'synced',
          lastSyncAt: Date.now(),
          pendingCount: dirtyKeys.size,
        });
        return;
      }

      const selfEchoKeys = new Set<string>();
      for (const k of touchedKeys) {
        if (!hasForeignChange.has(k)) selfEchoKeys.add(k);
      }

      if (selfEchoKeys.size === touchedKeys.size) {
        setSyncStatus({
          state: fromCache && navigator.onLine === false ? 'offline' : 'synced',
          lastSyncAt: Date.now(),
          pendingCount: dirtyKeys.size,
        });
        return;
      }

      processRemoteSnapshot(reassembled, false, touchedKeys, selfEchoKeys);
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
    const rawDocs = collectRawDocs(snap);
    const reassembled = reassembleLogicalDocs(rawDocs, Date.now());
    remoteStates.clear();
    for (const [k, rd] of reassembled) remoteStates.set(k, rd);
    processRemoteSnapshot(reassembled, true);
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

// Set right before a sign-out once everything is safely in the cloud: the device then forgets the
// account's data, so a signed-out app never shows its history, list or add-ons.
let wipeAfterSignOut = false;

const SLOT_CACHE_PREFIX = 'ac-slot-cache-v1:';

interface SlotCacheBucket {
  accountUid?: string;
  state: AppState;
  ledger: LocalLedger;
  watchedRanges: Record<string, Array<[number, number]>>;
  seriesAudio: Record<string, string>;
  discover: DiscoverSelection;
  stremioMeta: Record<string, LocalSyncMeta>;
  stremioLikes: Record<string, 1 | 2>;
  subSync: Record<string, number>;
  releaseAlerts: unknown;
  dirtyKeys?: string[];
}

function clearLocalSubSyncKeys() {
  if (typeof localStorage === 'undefined') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SYNC_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch { /* ignore */ }
}

function writeRawSubSyncMap(map: Record<string, number>) {
  clearLocalSubSyncKeys();
  const nextObs: Record<string, string> = {};
  if (typeof localStorage !== 'undefined') {
    try {
      for (const [vid, val] of Object.entries(map || {})) {
        if (!Number.isFinite(val) || val === 0) continue;
        const s = String(val);
        nextObs[vid] = s;
        localStorage.setItem(SYNC_PREFIX + vid, s);
      }
    } catch { /* ignore */ }
  }
  lastObservedSubSync = nextObs;
}

function currentDeviceSettings(s: AppState): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const k of DEVICE_ONLY_SETTINGS) {
    out[k] = (s.settings as unknown as Record<string, unknown>)[k];
  }
  return out as Partial<Settings>;
}

function snapshotSlotCache(slotId: string) {
  if (typeof localStorage === 'undefined' || !slotId) return;
  const s = getState();
  updateSlotLegacySubProfiles(slotId, getLegacySubProfiles(s));
  const stremioSnap = getStremioMetaSnapshot();
  const bucket: SlotCacheBucket = {
    accountUid: activeAccountUid || undefined,
    state: s,
    ledger,
    watchedRanges: getWatchedRanges(),
    seriesAudio: getSeriesAudioMap(),
    discover: loadDiscoverSelection(),
    stremioMeta: stremioSnap.syncMeta,
    stremioLikes: stremioSnap.syncedLikes,
    subSync: readLocalSubSyncRaw(),
    releaseAlerts: getReleaseAlertsRawState(),
    dirtyKeys: [...dirtyKeys],
  };
  try {
    localStorage.setItem(SLOT_CACHE_PREFIX + slotId, JSON.stringify(bucket));
  } catch {
    // Quota fallback: omit large reconstructable items map
    try {
      const compactBucket: SlotCacheBucket = {
        ...bucket,
        state: { ...s, items: {} },
      };
      localStorage.setItem(SLOT_CACHE_PREFIX + slotId, JSON.stringify(compactBucket));
    } catch { /* ignore */ }
  }
}

function restoreSlotCache(slotId: string, incomingAccountUid: string) {
  applyingRemote = true;
  try {
    const cur = getState();
    const deviceVals = currentDeviceSettings(cur);
    let bucket: SlotCacheBucket | null = null;
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(SLOT_CACHE_PREFIX + slotId);
        if (raw) bucket = JSON.parse(raw) as SlotCacheBucket;
      } catch {
        bucket = null;
      }
    }

    if (bucket && bucket.state && (!bucket.accountUid || bucket.accountUid === incomingAccountUid)) {
      replaceStoreForAccountSwitch(
        {
          ...bucket.state,
          settings: { ...DEFAULT_SETTINGS, ...bucket.state.settings, ...deviceVals },
        },
        { preserveSavedAt: Boolean(bucket.state.savedAt) },
      );
      applyRemoteWatchedRanges(bucket.watchedRanges || {});
      applyRemoteSeriesAudioMap(bucket.seriesAudio || {});
      applyRemoteDiscoverSelection(bucket.discover || { type: 'movie', catalog: '', genre: '', year: '' });
      applyRemoteStremioMeta(bucket.stremioMeta || {}, bucket.stremioLikes || {});
      writeRawSubSyncMap(bucket.subSync || {});
      if (typeof localStorage !== 'undefined') {
        try {
          if (bucket.releaseAlerts) {
            localStorage.setItem(RELEASE_ALERTS_STORAGE_KEY, JSON.stringify(bucket.releaseAlerts));
          } else {
            localStorage.removeItem(RELEASE_ALERTS_STORAGE_KEY);
          }
        } catch { /* ignore */ }
      }
      reloadLocalReleaseAlerts();
      ledger = { ...emptyLedger(), ...(bucket.ledger || {}), lastSyncedAccountUid: incomingAccountUid };
      persistLedger(true);
      dirtyKeys.clear();
      for (const dk of bucket.dirtyKeys || []) dirtyKeys.add(dk);
      resetStremioSyncBaseline();
      updateSlotLegacySubProfiles(slotId, getLegacySubProfiles(getState()));
      return;
    }

    // Fresh account on this device: reset to clean defaults while preserving device-only preferences
    replaceStoreForAccountSwitch(
      {
        settings: {
          ...DEFAULT_SETTINGS,
          ...deviceVals,
          addons: [...DEFAULT_SETTINGS.addons],
          rdKey: '',
          rdEnabled: false,
          stremio: null,
          geminiKey: '',
        },
        myList: [],
        history: {},
        watchLog: [],
        ratings: {},
        items: {},
        seriesPrefs: {},
        profiles: [{ id: 'p1', name: 'אני', color: '#e50914' }],
        activeProfile: 'p1',
        otherProfiles: {},
      },
      { preserveSavedAt: false },
    );
    applyRemoteWatchedRanges({});
    applyRemoteSeriesAudioMap({});
    applyRemoteDiscoverSelection({ type: 'movie', catalog: '', genre: '', year: '' });
    applyRemoteStremioMeta({}, {});
    writeRawSubSyncMap({});
    if (typeof localStorage !== 'undefined') {
      try { localStorage.removeItem(RELEASE_ALERTS_STORAGE_KEY); } catch { /* ignore */ }
    }
    reloadLocalReleaseAlerts();
    ledger = emptyLedger();
    ledger.lastSyncedAccountUid = incomingAccountUid;
    persistLedger(true);
    dirtyKeys.clear();
    resetStremioSyncBaseline();
  } finally {
    applyingRemote = false;
  }
}

function dropSlotCache(slotId: string) {
  if (typeof localStorage === 'undefined' || !slotId) return;
  try { localStorage.removeItem(SLOT_CACHE_PREFIX + slotId); } catch { /* ignore */ }
}

function wipeLocalAccountData() {
  applyingRemote = true;
  try {
    const cur = getState();
    const settings = { ...cur.settings, addons: [...DEFAULT_SETTINGS.addons], rdKey: '', rdEnabled: false, stremio: null, geminiKey: '' };
    applyRemoteStoreState({
      settings,
      myList: [], history: {}, watchLog: [], ratings: {}, items: {}, seriesPrefs: {},
      profiles: [{ id: 'p1', name: 'אני', color: '#e50914' }], activeProfile: 'p1', otherProfiles: {},
    });
    applyRemoteWatchedRanges({});
    applyRemoteSeriesAudioMap({});
    applyRemoteStremioMeta({}, {});
    writeRawSubSyncMap({});
    try { localStorage.removeItem(RELEASE_ALERTS_STORAGE_KEY); } catch { /* ignore */ }
    reloadLocalReleaseAlerts();
    ledger = emptyLedger();
    persistLedger(true);
    resetStremioSyncBaseline();
  } finally {
    applyingRemote = false;
  }
}

function handleAccountChange(next: AccountState) {
  if (next.status === 'signedIn' && next.accountUid) {
    updateSlotLegacySubProfiles(next.slotId || getActiveSlotId(), getLegacySubProfiles(getState()));
    attachSyncListener(next.accountUid);
  } else if (next.status === 'signedOut') {
    detachSyncListener();
    if (wipeAfterSignOut) {
      wipeAfterSignOut = false;
      wipeLocalAccountData();
    }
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
    ledger.watchedRanges = {};
    markDirty('watchedRanges', at);
    const s = getState();
    if (s.activeProfile !== primaryProfileId(s)) {
      // another profile's history was cleared: the main profile's cloud history must stay
      ledger.extraProfiles[s.activeProfile] = clearProfileBlobHistory(ledger.extraProfiles[s.activeProfile] || null, at);
      markDirty(`profile_${s.activeProfile}`, at);
      persistLedger();
      return;
    }
    ledger.historyClearedAt = at;
    markDirty('history', at);
    markDirty('watchLog', at);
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

  onBeforeAccountSwitch(async ({ outgoingSlotId, incomingSlotId, incomingAccountUid }) => {
    scanPlayerLocalKeys();
    await flushAccountSync();
    await flushReleaseAlertsBeforeSwitch();
    if (outgoingSlotId) snapshotSlotCache(outgoingSlotId);
    detachSyncListener();
    restoreSlotCache(incomingSlotId, incomingAccountUid);
  });

  onBeforeProfileRemove(async ({ slotId }) => {
    dropSlotCache(slotId);
  });

  onBeforeSignOut(async () => {
    scanPlayerLocalKeys();
    await flushAccountSync();
    // forget the account's data on this device only when nothing is left unsaved
    wipeAfterSignOut = !dirtyKeys.size && navigator.onLine !== false;
  });

  onAccountChange(handleAccountChange);
  initFirebaseAuth();
  handleAccountChange(getAccountState());
}
