// Firebase Auth + Firestore initialization, Google sign-in, anonymous device pairing,
// and connected device management. Never logs tokens, authKeys, or private user data.
import { useSyncExternalStore } from 'react';
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  setDoc,
  updateDoc,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { firebaseConfig } from './firebaseConfig';
import { runMode } from './backendClient';
import { isTV } from '../lib/tvnav';
import {
  buildPairUrl,
  generatePairCode,
  isPairCodeValid,
  isPairExpired,
  normalizePairCode,
  PAIR_TTL_MS,
  stripUndefined,
} from './accountSyncCore';

// ---------- types ----------

export type DevicePlatform = 'tv' | 'phone' | 'desktop' | 'web';

export interface AccountProfile {
  email: string;
  displayName?: string;
  photoURL?: string;
}

export interface ConnectedDevice {
  id: string;
  uid: string;
  isPaired: boolean;
  name: string;
  type: DevicePlatform;
  addedAt: number;
  lastSeenAt: number;
  isCurrent: boolean;
}

export interface AccountState {
  status: 'loading' | 'signedOut' | 'signedIn';
  accountUid: string | null;
  authUid: string | null;
  isPaired: boolean;
  profile: AccountProfile | null;
  devices: ConnectedDevice[];
  deviceId: string;
  revokedNotice: boolean;
}

export interface PairingSession {
  code: string;
  url: string;
  expiresAt: number;
  cancel: () => void;
}

export interface PairPreview {
  code: string;
  deviceName: string;
  deviceType: DevicePlatform;
  createdAt: number;
  expiresAt: number;
}

// ---------- local storage helpers (device-only keys) ----------

const DEVICE_ID_KEY = 'marquee-account-device-id';
const PAIRED_KEY = 'marquee-account-paired';
const SIGNED_IN_AT_KEY = 'marquee-account-signed-in-at';

interface StoredPairLink {
  accountUid: string;
  anonUid: string;
  profile?: AccountProfile;
  pairedAt: number;
}

function readJson<T>(key: string): T | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, val: unknown) {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
}

function removeKey(key: string) {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function getLocalDeviceId(): string {
  if (typeof localStorage === 'undefined') return 'dev_node';
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,48}$/.test(existing)) return existing;
    let id = 'dev_';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      id += Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    } else {
      id += Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return 'dev_' + Date.now().toString(36);
  }
}

// ---------- platform helpers ----------

export function isCapacitorNative(): boolean {
  try {
    return Boolean(Capacitor.isNativePlatform?.() || (window as any).Capacitor?.isNativePlatform?.());
  } catch {
    return false;
  }
}

export function isEmbeddedAndroidWebView(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /\bwv\b|; wv\)/i.test(ua) || (/Android/i.test(ua) && /Version\/\d+\.\d+.*Chrome\//i.test(ua));
}

/** True when Google OAuth popup is supported (PC WebView2/Electron, desktop browsers, regular mobile browsers). */
export function canUseGooglePopup(): boolean {
  if (typeof window === 'undefined') return false;
  return !isCapacitorNative() && !isEmbeddedAndroidWebView() && !isTV();
}

/** True on Android phone app, Android TV, or embedded Android WebView (targets first-run pairing prompt). */
export function isPhoneOrTvClient(): boolean {
  if (typeof window === 'undefined') return false;
  return isTV() || isCapacitorNative() || isEmbeddedAndroidWebView();
}

export function detectDeviceMeta(): { name: string; type: DevicePlatform } {
  if (typeof navigator === 'undefined') return { name: 'Device', type: 'web' };
  const ua = navigator.userAgent || '';
  if (isTV()) return { name: 'Android TV', type: 'tv' };
  if (isCapacitorNative() || isEmbeddedAndroidWebView() || /Android/i.test(ua)) {
    const modelMatch = /;\s*([^;)]+)\s+Build\//i.exec(ua);
    const model = modelMatch?.[1]?.trim();
    const cleanModel = model && model.length >= 2 && model.length <= 28 && !/^K$/i.test(model) ? model : '';
    return { name: cleanModel ? `Android · ${cleanModel}` : 'Android', type: 'phone' };
  }
  if (/iPad/i.test(ua)) return { name: 'iPad', type: 'phone' };
  if (/iPhone/i.test(ua)) return { name: 'iPhone', type: 'phone' };
  const isLocalPc = runMode === 'server' || (typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost'));
  if (isLocalPc) {
    if (/Mac/i.test(ua)) return { name: 'Mac', type: 'desktop' };
    if (/Linux/i.test(ua)) return { name: 'Linux PC', type: 'desktop' };
    return { name: 'Windows PC', type: 'desktop' };
  }
  if (/Mac/i.test(ua)) return { name: 'Mac · Web', type: 'web' };
  if (/Windows/i.test(ua)) return { name: 'Windows · Web', type: 'web' };
  return { name: 'Web Browser', type: 'web' };
}

// ---------- Firebase singletons ----------

let fbApp: FirebaseApp | null = null;
let fbAuth: Auth | null = null;
let fbDb: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!fbApp) {
    const apps = getApps();
    fbApp = apps.length ? apps[0] : initializeApp(firebaseConfig);
  }
  return fbApp;
}

export function getFirebaseAuth(): Auth {
  return (fbAuth ??= getAuth(getFirebaseApp()));
}

export function getFirebaseDb(): Firestore {
  if (fbDb) return fbDb;
  const app = getFirebaseApp();
  try {
    fbDb = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    try {
      fbDb = initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) }),
      });
    } catch {
      fbDb = getFirestore(app);
    }
  }
  return fbDb;
}

// ---------- reactive account state ----------

const localDeviceId = getLocalDeviceId();
let accountState: AccountState = {
  status: 'loading',
  accountUid: null,
  authUid: null,
  isPaired: false,
  profile: null,
  devices: [],
  deviceId: localDeviceId,
  revokedNotice: false,
};

const listeners = new Set<() => void>();
const accountChangeHandlers = new Set<(next: AccountState) => void>();
const beforeSignOutHandlers = new Set<() => Promise<void>>();

function setAccountState(patch: Partial<AccountState>) {
  const prevUid = accountState.accountUid;
  const prevStatus = accountState.status;
  accountState = { ...accountState, ...patch };
  listeners.forEach((l) => l());
  if (accountState.accountUid !== prevUid || accountState.status !== prevStatus) {
    accountChangeHandlers.forEach((h) => h(accountState));
  }
}

export function getAccountState(): AccountState {
  return accountState;
}

export function useAccount(): AccountState {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => accountState,
  );
}

export function onAccountChange(cb: (next: AccountState) => void): () => void {
  accountChangeHandlers.add(cb);
  return () => { accountChangeHandlers.delete(cb); };
}

export function onBeforeSignOut(cb: () => Promise<void>): () => void {
  beforeSignOutHandlers.add(cb);
  return () => { beforeSignOutHandlers.delete(cb); };
}

export function clearRevokedNotice() {
  if (accountState.revokedNotice) setAccountState({ revokedNotice: false });
}

// ---------- user root doc observer ----------

let userDocUnsub: Unsubscribe | null = null;
let authUnsub: Unsubscribe | null = null;
let authStarted = false;
let activePairCancel: (() => void) | null = null;
let sessionSignedInAt = Number(readJson<number>(SIGNED_IN_AT_KEY) || 0);

function stopUserDocListener() {
  if (userDocUnsub) {
    userDocUnsub();
    userDocUnsub = null;
  }
}

function parseConnectedDevices(
  data: Record<string, any> | undefined,
  currentKey: string,
): ConnectedDevice[] {
  const devicesArr: string[] = Array.isArray(data?.devices) ? data!.devices.filter((x: unknown) => typeof x === 'string') : [];
  const pairedSet = new Set(devicesArr);
  const infoMap: Record<string, any> = data?.deviceInfo && typeof data.deviceInfo === 'object' ? data.deviceInfo : {};
  const out: ConnectedDevice[] = [];
  const seen = new Set<string>();

  for (const [key, raw] of Object.entries(infoMap)) {
    if (!raw || typeof raw !== 'object') continue;
    const isPaired = Boolean(raw.isPaired);
    // Skip orphaned paired entries that were already removed from `devices`
    if (isPaired && !pairedSet.has(raw.uid || key)) continue;
    seen.add(key);
    out.push({
      id: key,
      uid: String(raw.uid || key),
      isPaired,
      name: String(raw.name || (isPaired ? 'Paired device' : 'Device')),
      type: (['tv', 'phone', 'desktop', 'web'].includes(raw.type) ? raw.type : 'web') as DevicePlatform,
      addedAt: Number(raw.addedAt) || 0,
      lastSeenAt: Number(raw.lastSeenAt) || Number(raw.addedAt) || 0,
      isCurrent: key === currentKey,
    });
  }

  // Include any uid listed in `devices` that lacks a `deviceInfo` entry
  for (const uid of devicesArr) {
    if (seen.has(uid)) continue;
    out.push({
      id: uid,
      uid,
      isPaired: true,
      name: 'Paired device',
      type: 'phone',
      addedAt: 0,
      lastSeenAt: 0,
      isCurrent: uid === currentKey,
    });
  }

  return out.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.lastSeenAt - a.lastSeenAt);
}

async function ensureGoogleUserDoc(user: User) {
  const db = getFirebaseDb();
  const ref = doc(db, 'users', user.uid);
  const meta = detectDeviceMeta();
  const now = Date.now();
  const profile: AccountProfile = stripUndefined({
    email: user.email || '',
    displayName: user.displayName || undefined,
    photoURL: user.photoURL || undefined,
  });

  try {
    const snap = await getDoc(ref);
    const existing = snap.exists() ? snap.data() : null;
    const prevDev = existing?.deviceInfo?.[localDeviceId];
    const base: Record<string, unknown> = {
      profile,
      deviceInfo: {
        [localDeviceId]: {
          id: localDeviceId,
          uid: localDeviceId,
          isPaired: false,
          name: meta.name,
          type: meta.type,
          addedAt: Number(prevDev?.addedAt) || now,
          lastSeenAt: now,
        },
      },
    };
    if (!existing || !Array.isArray(existing.devices)) {
      base.devices = [];
    }
    await setDoc(ref, stripUndefined(base), { merge: true });
  } catch {
    // Offline: persistentLocalCache will handle or retry on next session
  }
}

async function touchPairedDeviceLastSeen(accountUid: string, anonUid: string) {
  try {
    const db = getFirebaseDb();
    const meta = detectDeviceMeta();
    await updateDoc(doc(db, 'users', accountUid), {
      [`deviceInfo.${anonUid}.lastSeenAt`]: Date.now(),
      [`deviceInfo.${anonUid}.name`]: meta.name,
      [`deviceInfo.${anonUid}.type`]: meta.type,
    });
  } catch { /* ignore if offline */ }
}

function attachUserDocListener(accountUid: string, authUid: string, isPaired: boolean, initialProfile: AccountProfile | null) {
  stopUserDocListener();
  const db = getFirebaseDb();
  const currentKey = isPaired ? authUid : localDeviceId;

  setAccountState({
    status: 'signedIn',
    accountUid,
    authUid,
    isPaired,
    profile: initialProfile,
    revokedNotice: false,
  });

  userDocUnsub = onSnapshot(
    doc(db, 'users', accountUid),
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() as Record<string, any>;
      const remoteProfile: AccountProfile | null = data?.profile?.email
        ? {
            email: String(data.profile.email),
            displayName: data.profile.displayName ? String(data.profile.displayName) : undefined,
            photoURL: data.profile.photoURL ? String(data.profile.photoURL) : undefined,
          }
        : accountState.profile;

      if (isPaired) {
        const list: string[] = Array.isArray(data.devices) ? data.devices : [];
        if (!list.includes(authUid)) {
          void handleRevokedLocally();
          return;
        }
        // Refresh cached profile locally for faster cold boots
        if (remoteProfile) {
          const stored = readJson<StoredPairLink>(PAIRED_KEY);
          if (stored && stored.accountUid === accountUid) {
            writeJson(PAIRED_KEY, { ...stored, profile: remoteProfile });
          }
        }
      } else {
        const revokedAt = Number(data?.revokedDevices?.[localDeviceId] || 0);
        if (revokedAt > 0 && sessionSignedInAt > 0 && revokedAt > sessionSignedInAt) {
          void handleRevokedLocally();
          return;
        }
      }

      setAccountState({
        profile: remoteProfile,
        devices: parseConnectedDevices(data, currentKey),
      });
    },
    (err) => {
      if (isPaired && err?.code === 'permission-denied') {
        void handleRevokedLocally();
      }
    },
  );
}

async function handleRevokedLocally() {
  stopUserDocListener();
  removeKey(PAIRED_KEY);
  removeKey(SIGNED_IN_AT_KEY);
  setAccountState({
    status: 'signedOut',
    accountUid: null,
    authUid: null,
    isPaired: false,
    profile: null,
    devices: [],
    revokedNotice: true,
  });
  try {
    await signOut(getFirebaseAuth());
  } catch { /* ignore */ }
}

/** Starts observing Firebase Auth state (idempotent). */
export function initFirebaseAuth(): void {
  if (authStarted || typeof window === 'undefined') return;
  authStarted = true;
  const auth = getFirebaseAuth();
  // Ensure Firestore persistence initializes early
  getFirebaseDb();

  authUnsub = onAuthStateChanged(auth, (user) => {
    if (!user) {
      stopUserDocListener();
      removeKey(PAIRED_KEY);
      setAccountState({
        status: 'signedOut',
        accountUid: null,
        authUid: null,
        isPaired: false,
        profile: null,
        devices: [],
      });
      return;
    }

    if (!user.isAnonymous) {
      // Signed in directly with Google
      if (!sessionSignedInAt) {
        sessionSignedInAt = Date.now();
        writeJson(SIGNED_IN_AT_KEY, sessionSignedInAt);
      }
      removeKey(PAIRED_KEY);
      const profile: AccountProfile = {
        email: user.email || '',
        displayName: user.displayName || undefined,
        photoURL: user.photoURL || undefined,
      };
      void ensureGoogleUserDoc(user);
      attachUserDocListener(user.uid, user.uid, false, profile);
      return;
    }

    // Anonymous user: only signed-in if already paired to a Google account
    const paired = readJson<StoredPairLink>(PAIRED_KEY);
    if (paired && paired.accountUid && paired.anonUid === user.uid) {
      void touchPairedDeviceLastSeen(paired.accountUid, user.uid);
      attachUserDocListener(paired.accountUid, user.uid, true, paired.profile || null);
      return;
    }

    // Anonymous user exists solely for an in-progress pairing code
    stopUserDocListener();
    setAccountState({
      status: 'signedOut',
      accountUid: null,
      authUid: user.uid,
      isPaired: false,
      profile: null,
      devices: [],
    });
  });
}

// ---------- Auth actions ----------

export async function signInWithGoogle(): Promise<AccountProfile> {
  if (activePairCancel) {
    activePairCancel();
    activePairCancel = null;
  }
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  sessionSignedInAt = Date.now();
  writeJson(SIGNED_IN_AT_KEY, sessionSignedInAt);
  const cred = await signInWithPopup(auth, provider);
  const u = cred.user;
  const profile: AccountProfile = {
    email: u.email || '',
    displayName: u.displayName || undefined,
    photoURL: u.photoURL || undefined,
  };
  await ensureGoogleUserDoc(u);
  return profile;
}

export async function signOutAccount(): Promise<void> {
  if (activePairCancel) {
    activePairCancel();
    activePairCancel = null;
  }

  // Best-effort flush of pending sync writes before detaching
  await Promise.all(
    [...beforeSignOutHandlers].map((fn) =>
      Promise.race([fn().catch(() => {}), new Promise<void>((r) => setTimeout(r, 2500))]),
    ),
  );

  const cur = accountState;
  const db = getFirebaseDb();
  if (cur.status === 'signedIn' && cur.accountUid) {
    try {
      const ref = doc(db, 'users', cur.accountUid);
      if (cur.isPaired && cur.authUid) {
        await updateDoc(ref, {
          devices: arrayRemove(cur.authUid),
          [`deviceInfo.${cur.authUid}`]: deleteField(),
        });
      } else {
        await updateDoc(ref, {
          [`deviceInfo.${localDeviceId}`]: deleteField(),
        });
      }
    } catch { /* offline or already removed */ }
  }

  stopUserDocListener();
  removeKey(PAIRED_KEY);
  removeKey(SIGNED_IN_AT_KEY);
  sessionSignedInAt = 0;

  setAccountState({
    status: 'signedOut',
    accountUid: null,
    authUid: null,
    isPaired: false,
    profile: null,
    devices: [],
    revokedNotice: false,
  });

  try {
    await signOut(getFirebaseAuth());
  } catch { /* ignore */ }
}

export async function removeConnectedDevice(device: ConnectedDevice): Promise<void> {
  const cur = accountState;
  if (cur.status !== 'signedIn' || !cur.accountUid) return;
  if (device.isCurrent) {
    await signOutAccount();
    return;
  }
  const db = getFirebaseDb();
  const ref = doc(db, 'users', cur.accountUid);
  if (device.isPaired) {
    await updateDoc(ref, {
      devices: arrayRemove(device.uid),
      [`deviceInfo.${device.id}`]: deleteField(),
    });
  } else {
    await updateDoc(ref, {
      [`deviceInfo.${device.id}`]: deleteField(),
      [`revokedDevices.${device.id}`]: Date.now(),
    });
  }
}

// ---------- Device pairing (6-char code + QR) ----------

/**
 * Starts a pairing session on a signed-out device (Phone / TV / secondary browser):
 * signs in anonymously, creates pairs/{code}, and listens until an authenticated device approves it.
 */
export async function startPairingSession(callbacks: {
  onPaired?: (accountUid: string) => void;
  onExpired?: () => void;
  onError?: (err: Error) => void;
} = {}): Promise<PairingSession> {
  if (activePairCancel) {
    activePairCancel();
    activePairCancel = null;
  }

  const auth = getFirebaseAuth();
  const db = getFirebaseDb();

  let user = auth.currentUser;
  if (!user || !user.isAnonymous) {
    if (user && !user.isAnonymous) {
      throw new Error('Already signed in');
    }
    const cred = await signInAnonymously(auth);
    user = cred.user;
  }

  const anonUid = user.uid;
  const meta = detectDeviceMeta();
  const now = Date.now();
  const expiresAt = now + PAIR_TTL_MS;

  // Pick a fresh unused code (32^6 > 1B codes; skip any existing doc so setDoc always hits the create rule)
  let code = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generatePairCode();
    const ref = doc(db, 'pairs', candidate);
    const existing = await getDoc(ref).catch(() => null);
    if (existing && existing.exists()) continue;
    await setDoc(ref, {
      status: 'pending',
      deviceUid: anonUid,
      deviceName: meta.name,
      deviceType: meta.type,
      createdAt: now,
      expiresAt,
    });
    code = candidate;
    break;
  }
  if (!code) throw new Error('PAIR_CREATE_FAILED');

  const pairRef = doc(db, 'pairs', code);
  let closed = false;
  let pairUnsub: Unsubscribe | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = (deleteRemote = false) => {
    if (closed) return;
    closed = true;
    if (expiryTimer) clearTimeout(expiryTimer);
    if (pairUnsub) { pairUnsub(); pairUnsub = null; }
    if (activePairCancel === cancel) activePairCancel = null;
    if (deleteRemote) deleteDoc(pairRef).catch(() => {});
  };

  const cancel = () => cleanup(true);
  activePairCancel = cancel;

  expiryTimer = setTimeout(() => {
    if (closed) return;
    cleanup(true);
    callbacks.onExpired?.();
  }, PAIR_TTL_MS);

  pairUnsub = onSnapshot(
    pairRef,
    (snap) => {
      if (closed || !snap.exists()) return;
      const d = snap.data() as Record<string, any>;
      if (isPairExpired(Number(d.createdAt || now), Number(d.expiresAt || expiresAt))) {
        cleanup(true);
        callbacks.onExpired?.();
        return;
      }
      if (d.status === 'paired' && typeof d.uid === 'string' && d.uid) {
        const accountUid = d.uid;
        const profile: AccountProfile | undefined = d.profile?.email
          ? {
              email: String(d.profile.email),
              displayName: d.profile.displayName ? String(d.profile.displayName) : undefined,
              photoURL: d.profile.photoURL ? String(d.profile.photoURL) : undefined,
            }
          : undefined;
        writeJson(PAIRED_KEY, {
          accountUid,
          anonUid,
          profile,
          pairedAt: Date.now(),
        } satisfies StoredPairLink);
        cleanup(true); // deletes pairs/{code} now that pairing succeeded
        attachUserDocListener(accountUid, anonUid, true, profile || null);
        callbacks.onPaired?.(accountUid);
      }
    },
    (err) => {
      if (closed) return;
      cleanup(false);
      callbacks.onError?.(err);
    },
  );

  return {
    code,
    url: buildPairUrl(code),
    expiresAt,
    cancel,
  };
}

/** Reads pending pair info (for the confirmation screen on /#/pair?code=XXXX). */
export async function peekPairingCode(rawCode: string): Promise<PairPreview> {
  const code = normalizePairCode(rawCode);
  if (!isPairCodeValid(code)) throw Object.assign(new Error('invalid'), { code: 'INVALID_CODE' });
  const db = getFirebaseDb();
  const snap = await getDoc(doc(db, 'pairs', code));
  if (!snap.exists()) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
  const d = snap.data() as Record<string, any>;
  if (d.status !== 'pending' || !d.deviceUid) throw Object.assign(new Error('used'), { code: 'ALREADY_USED' });
  const createdAt = Number(d.createdAt || 0);
  const expiresAt = Number(d.expiresAt || createdAt + PAIR_TTL_MS);
  if (isPairExpired(createdAt, expiresAt)) throw Object.assign(new Error('expired'), { code: 'EXPIRED' });
  return {
    code,
    deviceName: String(d.deviceName || 'Device'),
    deviceType: (['tv', 'phone', 'desktop', 'web'].includes(d.deviceType) ? d.deviceType : 'phone') as DevicePlatform,
    createdAt,
    expiresAt,
  };
}

/**
 * Approves a pending 6-char pairing code from an already-signed-in device:
 * adds the waiting device's anonymous uid to users/{accountUid}.devices, then marks pairs/{code} paired.
 */
export async function approvePairingCode(rawCode: string): Promise<{ deviceName: string; deviceType: DevicePlatform }> {
  const cur = accountState;
  if (cur.status !== 'signedIn' || !cur.accountUid) {
    throw Object.assign(new Error('not signed in'), { code: 'NOT_SIGNED_IN' });
  }
  const code = normalizePairCode(rawCode);
  if (!isPairCodeValid(code)) throw Object.assign(new Error('invalid'), { code: 'INVALID_CODE' });

  const db = getFirebaseDb();
  const pairRef = doc(db, 'pairs', code);
  const snap = await getDoc(pairRef);
  if (!snap.exists()) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });

  const d = snap.data() as Record<string, any>;
  if (d.status !== 'pending' || typeof d.deviceUid !== 'string' || !d.deviceUid) {
    throw Object.assign(new Error('used'), { code: 'ALREADY_USED' });
  }
  const createdAt = Number(d.createdAt || 0);
  const expiresAt = Number(d.expiresAt || createdAt + PAIR_TTL_MS);
  if (isPairExpired(createdAt, expiresAt)) {
    throw Object.assign(new Error('expired'), { code: 'EXPIRED' });
  }

  const now = Date.now();
  const deviceUid = d.deviceUid;
  const deviceName = String(d.deviceName || 'Device');
  const deviceType = (['tv', 'phone', 'desktop', 'web'].includes(d.deviceType) ? d.deviceType : 'phone') as DevicePlatform;
  const profile = cur.profile ? stripUndefined(cur.profile) : undefined;

  // 1) Authorize the anonymous device on users/{accountUid} FIRST so its immediate read succeeds
  await setDoc(
    doc(db, 'users', cur.accountUid),
    stripUndefined({
      devices: arrayUnion(deviceUid),
      ...(profile ? { profile } : {}),
      deviceInfo: {
        [deviceUid]: {
          id: deviceUid,
          uid: deviceUid,
          isPaired: true,
          name: deviceName,
          type: deviceType,
          addedAt: now,
          lastSeenAt: now,
        },
      },
    }),
    { merge: true },
  );

  // 2) Signal the waiting device by updating pairs/{code}
  await updateDoc(
    pairRef,
    stripUndefined({
      status: 'paired',
      uid: cur.accountUid,
      pairedAt: now,
      ...(profile ? { profile } : {}),
    }),
  );

  return { deviceName, deviceType };
}

export function __cleanupFirebaseForTests() {
  stopUserDocListener();
  if (authUnsub) { authUnsub(); authUnsub = null; }
  authStarted = false;
}
