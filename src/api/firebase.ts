// Firebase Auth + Firestore initialization, Google sign-in, anonymous device pairing,
// and connected device management. Never logs tokens, authKeys, or private user data.
import { useSyncExternalStore } from 'react';
import { deleteApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type OAuthCredential,
  type User,
} from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  clearIndexedDbPersistence,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  setDoc,
  terminate,
  updateDoc,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { isTizenApp } from '../lib/tizen.ts';
import { firebaseConfig } from './firebaseConfig.ts';
import { isTV } from '../lib/tvnav.ts';
import type { ProfileMeta } from '../types.ts';
import {
  buildExternalBrowserPairUrls,
  createPairingManager,
  DEFAULT_FIREBASE_SLOT,
  emptyDeviceProfilesRegistry,
  generateSlotId,
  isPairCodeValid,
  isPairExpired,
  normalizePairCode,
  PAIR_TTL_MS,
  removeDeviceProfileFromRegistry,
  setActiveDeviceSlot,
  stripUndefined,
  upsertDeviceProfile,
  type DeviceProfileEntry,
  type DeviceProfilesRegistry,
} from './accountSyncCore.ts';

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
  slotId?: string | null;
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
  cancel: () => Promise<void>;
  checkNow: () => Promise<boolean>;
}

export interface BrowserSignInState {
  status: 'idle' | 'starting' | 'waiting' | 'expired' | 'error';
  code: string | null;
  url: string | null;
  expiresAt: number;
}

export type SignInOrBrowserResult =
  | { mode: 'native' | 'popup'; profile: AccountProfile }
  | { mode: 'browser'; session: PairingSession }
  | { mode: 'cancelled' };

export interface PendingRedirectPair {
  code: string;
  auto: boolean;
  ts: number;
}

export interface PairPreview {
  code: string;
  deviceName: string;
  deviceType: DevicePlatform;
  createdAt: number;
  expiresAt: number;
}

// ---------- local storage helpers (device-only keys) ----------

const DEVICE_ID_KEY = 'ac-account-device-id';
const DEVICE_PROFILES_KEY = 'ac-device-profiles-v1';
const SLOT_PAIRS_KEY = 'ac-account-slot-pairs-v1';
const SLOT_SIGNED_IN_KEY = 'ac-account-slot-signedin-v1';
const PAIRED_KEY = 'ac-account-paired';
const SIGNED_IN_AT_KEY = 'ac-account-signed-in-at';
const PENDING_PAIR_KEY = 'ac-account-pending-pair';
const PENDING_REDIRECT_PAIR_KEY = 'ac-account-redirect-pair';
const REDIRECT_IN_FLIGHT_KEY = 'ac-account-redirect-in-flight';
const AUTO_PAIR_TRIED_PREFIX = 'ac-account-auto-pair-tried:';

export const NATIVE_PICKER_WAIT_MS = 8000;
export const NATIVE_PICKER_MIN_CANCEL_MS = 700;
export const EXTERNAL_BROWSER_FALLBACK_MS = 1200;
const REDIRECT_IN_FLIGHT_TTL_MS = 5 * 60 * 1000;

function readSessionJson<T>(key: string): T | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeSessionJson(key: string, val: unknown) {
  if (typeof sessionStorage === 'undefined') return;
  try { sessionStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
}

function removeSessionKey(key: string) {
  if (typeof sessionStorage === 'undefined') return;
  try { sessionStorage.removeItem(key); } catch { /* ignore */ }
}

export function getPendingRedirectPair(now = Date.now()): PendingRedirectPair | null {
  const stored = readSessionJson<PendingRedirectPair>(PENDING_REDIRECT_PAIR_KEY);
  if (!stored || !isPairCodeValid(stored.code)) return null;
  if (!Number.isFinite(stored.ts) || now - stored.ts > PAIR_TTL_MS) {
    removeSessionKey(PENDING_REDIRECT_PAIR_KEY);
    return null;
  }
  return stored;
}

export function setPendingRedirectPair(code: string, auto: boolean, now = Date.now()): void {
  const norm = normalizePairCode(code);
  if (!isPairCodeValid(norm)) return;
  writeSessionJson(PENDING_REDIRECT_PAIR_KEY, { code: norm, auto: Boolean(auto), ts: now } satisfies PendingRedirectPair);
}

export function clearPendingRedirectPair(): void {
  removeSessionKey(PENDING_REDIRECT_PAIR_KEY);
}

export function hasTriedAutoPairSignIn(code: string): boolean {
  if (typeof sessionStorage === 'undefined') return false;
  const norm = normalizePairCode(code);
  if (!norm) return false;
  try {
    return sessionStorage.getItem(AUTO_PAIR_TRIED_PREFIX + norm) === '1';
  } catch {
    return false;
  }
}

export function markTriedAutoPairSignIn(code: string): void {
  if (typeof sessionStorage === 'undefined') return;
  const norm = normalizePairCode(code);
  if (!norm) return;
  try {
    sessionStorage.setItem(AUTO_PAIR_TRIED_PREFIX + norm, '1');
  } catch { /* ignore */ }
}

function hasRedirectInFlight(now = Date.now()): boolean {
  const ts = Number(readSessionJson<number>(REDIRECT_IN_FLIGHT_KEY) || 0);
  if (!ts || now - ts > REDIRECT_IN_FLIGHT_TTL_MS) {
    if (ts) removeSessionKey(REDIRECT_IN_FLIGHT_KEY);
    return false;
  }
  return true;
}

function markRedirectInFlight(now = Date.now()): void {
  writeSessionJson(REDIRECT_IN_FLIGHT_KEY, now);
}

function clearRedirectInFlight(): void {
  removeSessionKey(REDIRECT_IN_FLIGHT_KEY);
}

interface StoredPairLink {
  accountUid: string;
  anonUid: string;
  profile?: AccountProfile;
  pairedAt: number;
}

interface StoredPendingPair {
  code: string;
  anonUid: string;
  slotId?: string;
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

export interface SignInUiEnv {
  isTv: boolean;
  isCapacitorNative: boolean;
  isNativePluginAvailable: boolean;
  isEmbeddedWebView: boolean;
  userAgent: string;
}

export interface SignInUiCapabilities {
  surface: 'phone' | 'tv' | 'desktop';
  canGoogle: boolean;
  useNativeGoogle: boolean;
  showCodeOption: boolean;
  codeIsSecondary: boolean;
}

export interface NativeFirebaseAuthLike {
  signInWithGoogle: (options?: { skipNativeAuth?: boolean }) => Promise<{
    credential?: { idToken?: string | null; accessToken?: string | null } | null;
  }>;
  signOut: () => Promise<void>;
}

function safeIsTV(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return isTV();
  } catch {
    return false;
  }
}

export function isCapacitorNative(): boolean {
  try {
    return Boolean(
      Capacitor.isNativePlatform?.() ||
      (typeof window !== 'undefined' && (window as any).Capacitor?.isNativePlatform?.()),
    );
  } catch {
    return false;
  }
}

export function isNativeFirebaseAuthAvailable(): boolean {
  if (!isCapacitorNative()) return false;
  try {
    return Boolean(
      Capacitor.isPluginAvailable?.('FirebaseAuthentication') ||
      (typeof window !== 'undefined' && (window as any).Capacitor?.isPluginAvailable?.('FirebaseAuthentication')),
    );
  } catch {
    return false;
  }
}

export function isEmbeddedAndroidWebView(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /\bwv\b|; wv\)/i.test(ua) || (/Android/i.test(ua) && /Version\/\d+\.\d+.*Chrome\//i.test(ua));
}

export function resolveSignInUiCapabilities(env: SignInUiEnv): SignInUiCapabilities {
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(env.userAgent || '');
  const surface: 'phone' | 'tv' | 'desktop' = env.isTv
    ? 'tv'
    : env.isCapacitorNative || env.isEmbeddedWebView || isMobileUa
      ? 'phone'
      : 'desktop';

  const useNativeGoogle = env.isCapacitorNative && env.isNativePluginAvailable;
  const canPopupGoogle = !env.isCapacitorNative && !env.isEmbeddedWebView;
  const canGoogle = useNativeGoogle || canPopupGoogle;

  // Phone: Gmail only (no code button) whenever Google sign-in is available.
  // TV: Gmail first with pairing code as a small secondary option.
  // Desktop/Web: Google + code option; old APK / embedded WebView without native plugin falls back to code.
  const showCodeOption = !canGoogle || surface !== 'phone';
  const codeIsSecondary = surface === 'tv' && canGoogle;

  return {
    surface,
    canGoogle,
    useNativeGoogle,
    showCodeOption,
    codeIsSecondary,
  };
}

export function getSignInUiCapabilities(): SignInUiCapabilities {
  return resolveSignInUiCapabilities({
    isTv: safeIsTV(),
    isCapacitorNative: isCapacitorNative(),
    isNativePluginAvailable: isNativeFirebaseAuthAvailable(),
    isEmbeddedWebView: isEmbeddedAndroidWebView() || isTizenApp(), // no Google popup on a Samsung TV: pair with a code
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent || '' : '',
  });
}

/** True when direct Google/Gmail sign-in is available (native Capacitor plugin or web OAuth popup). */
export function canUseGoogleSignIn(): boolean {
  if (typeof window === 'undefined') return false;
  return getSignInUiCapabilities().canGoogle;
}

/** Compatibility alias used by Pair.tsx: true when direct Google sign-in (popup or native) is supported. */
export function canUseGooglePopup(): boolean {
  return canUseGoogleSignIn();
}

/** True on Android phone app, Android TV, or embedded Android WebView (targets first-run sign-in prompt). */
export function isPhoneOrTvClient(): boolean {
  if (typeof window === 'undefined') return false;
  return safeIsTV() || isCapacitorNative() || isEmbeddedAndroidWebView();
}

export function isGoogleSignInCancelled(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = String(e.code || '').trim();
  const msg = String(e.message || '').trim();
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === '12501' ||
    code === '16' ||
    /^SIGN_IN_CANCELLED$/i.test(code) ||
    /^CANCELL?ED$/i.test(code)
  ) {
    return true;
  }
  if (/\b12501\b/.test(msg) || /\bSIGN_IN_CANCELLED\b/i.test(msg)) return true;
  if (/^\s*16\s*:/.test(msg) || /\buser\s+cancell?ed\b/i.test(msg) || /\bcancell?ed\s+by\s+user\b/i.test(msg)) return true;
  if (/\bsign[\s-]?in\b.*\bcancell?ed\b/i.test(msg)) return true;
  return false;
}

export function detectDeviceMeta(): { name: string; type: DevicePlatform } {
  if (typeof navigator === 'undefined') return { name: 'Device', type: 'web' };
  const ua = navigator.userAgent || '';
  if (isTizenApp()) return { name: 'Samsung TV', type: 'tv' };
  if (safeIsTV()) return { name: 'Android TV', type: 'tv' };
  if (isCapacitorNative() || isEmbeddedAndroidWebView() || /Android/i.test(ua)) {
    const modelMatch = /;\s*([^;)]+)\s+Build\//i.exec(ua);
    const model = modelMatch?.[1]?.trim();
    const cleanModel = model && model.length >= 2 && model.length <= 28 && !/^K$/i.test(model) ? model : '';
    return { name: cleanModel ? `Android · ${cleanModel}` : 'Android', type: 'phone' };
  }
  if (/iPad/i.test(ua)) return { name: 'iPad', type: 'phone' };
  if (/iPhone/i.test(ua)) return { name: 'iPhone', type: 'phone' };
  const proxyEnv = typeof import.meta !== 'undefined' ? (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PROXY : undefined;
  const isLocalPc =
    (!isCapacitorNative() && !proxyEnv) ||
    (typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost'));
  if (isLocalPc) {
    if (/Mac/i.test(ua)) return { name: 'Mac', type: 'desktop' };
    if (/Linux/i.test(ua)) return { name: 'Linux PC', type: 'desktop' };
    return { name: 'Windows PC', type: 'desktop' };
  }
  if (/Mac/i.test(ua)) return { name: 'Mac · Web', type: 'web' };
  if (/Windows/i.test(ua)) return { name: 'Windows · Web', type: 'web' };
  return { name: 'Web Browser', type: 'web' };
}

// ---------- lazy native Capacitor Google Auth bridge ----------

/** A Capacitor plugin must never be the value a promise resolves to (see loadNativeFirebaseAuth). */
type PluginBox = { plugin: NativeFirebaseAuthLike };
const unbox = (got: NativeFirebaseAuthLike | PluginBox | null): NativeFirebaseAuthLike | null =>
  got && Object.prototype.hasOwnProperty.call(got, 'plugin') ? (got as PluginBox).plugin : (got as NativeFirebaseAuthLike | null);
let cachedNativeAuthPlugin: Promise<PluginBox | null> | null = null;

async function loadNativeFirebaseAuth(): Promise<PluginBox | null> {
  if (!isNativeFirebaseAuthAvailable()) return null;
  if (!cachedNativeAuthPlugin) {
    cachedNativeAuthPlugin = import('@capacitor-firebase/authentication')
      .then((mod) => {
        const plugin = mod?.FirebaseAuthentication as NativeFirebaseAuthLike | undefined;
        // Wrapped: a Capacitor plugin is a Proxy that answers every property, including `then`, so
        // resolving a promise with it calls the native 'then' method ("not implemented on android")
        // and the promise never settles. That is why the Google picker never opened.
        if (plugin && typeof plugin.signInWithGoogle === 'function' && typeof plugin.signOut === 'function') {
          return { plugin };
        }
        return null;
      })
      .catch(() => null);
  }
  const box = await cachedNativeAuthPlugin;
  if (!box) cachedNativeAuthPlugin = null;
  return box;
}

/** Decides whether a failed/timed-out native sign-in attempt should automatically switch to the browser flow. */
export function shouldFallbackToBrowserSignIn(input: {
  err: unknown;
  pickerShown: boolean;
  pickerDurationMs?: number;
}): boolean {
  if (!input.pickerShown) return true;
  if (!isGoogleSignInCancelled(input.err)) return true;
  if (typeof input.pickerDurationMs === 'number' && input.pickerDurationMs < NATIVE_PICKER_MIN_CANCEL_MS) {
    return true;
  }
  return false;
}

/** Decides whether a web `signInWithPopup` failure should fall back to `signInWithRedirect`. */
export function shouldFallbackToRedirectSignIn(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '').trim();
  return (
    code === 'auth/popup-blocked' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/web-storage-unsupported'
  );
}

/** Detects when an Android native activity (picker or system browser) covers the WebView. */
export function watchNativePickerAppearance(onShown: () => void): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let fired = false;
  const trigger = () => {
    if (fired) return;
    fired = true;
    onShown();
  };
  const onVis = () => {
    if (document.hidden || document.visibilityState === 'hidden') trigger();
  };
  const onBlur = () => trigger();
  const onPageHide = () => trigger();
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('blur', onBlur);
  window.addEventListener('pagehide', onPageHide);
  return () => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('pagehide', onPageHide);
  };
}

function navigateOutsideWebView(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof document !== 'undefined' && document.body) {
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
  } catch { /* fall through */ }
  try {
    window.location.href = url;
  } catch { /* ignore */ }
}

/**
 * Opens a pairing URL in the system browser (leaving the Capacitor WebView):
 * tries `googlechrome://navigate?url=...` first, and if the WebView does not leave
 * the foreground within `fallbackMs`, falls back to an external https redirect URL
 * outside `capacitor.config.json`'s `allowNavigation`.
 */
export function openUrlInSystemBrowser(
  targetUrl: string,
  deps: {
    navigate?: (url: string) => void;
    watchLeave?: (onLeft: () => void) => () => void;
    fallbackMs?: number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (id: unknown) => void;
  } = {},
): () => void {
  const { chromeUrl, fallbackUrl } = buildExternalBrowserPairUrls(targetUrl);
  const nav = deps.navigate ?? navigateOutsideWebView;
  const watch = deps.watchLeave ?? watchNativePickerAppearance;
  const fallbackMs = deps.fallbackMs ?? EXTERNAL_BROWSER_FALLBACK_MS;
  const setTimerFn = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimerFn = deps.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));

  let leftApp = false;
  let cleaned = false;
  let timer: unknown = undefined;
  let unwatch: (() => void) | null = null;

  const stop = () => {
    if (cleaned) return;
    cleaned = true;
    if (timer !== undefined) {
      clearTimerFn(timer);
      timer = undefined;
    }
    if (unwatch) {
      unwatch();
      unwatch = null;
    }
  };

  unwatch = watch(() => {
    leftApp = true;
    stop();
  });

  nav(chromeUrl);

  if (!leftApp && !cleaned) {
    timer = setTimerFn(() => {
      timer = undefined;
      if (leftApp || cleaned) return;
      stop();
      nav(fallbackUrl);
    }, fallbackMs);
  }

  return stop;
}

/** Rejects with code 'auth/stuck-<step>' when a sign-in step never settles, so the screen can say where it stopped. */
function stepTimeout<T>(p: Promise<T>, step: string, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`Sign-in stuck at ${step}`), { code: `auth/stuck-${step}` })), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function executeNativeGoogleSignIn<TUser>(deps: {
  loadPlugin: () => Promise<NativeFirebaseAuthLike | PluginBox | null>;
  createCredential: (idToken: string) => OAuthCredential;
  signInWithCred: (cred: OAuthCredential) => Promise<{ user: TUser }>;
  onBeforeWebSignIn?: () => void;
  pickerWaitMs?: number;
  overallTimeoutMs?: number;
  watchPicker?: (onShown: () => void) => () => void;
  onPickerShown?: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}): Promise<TUser> {
  const plugin = unbox(await deps.loadPlugin());
  if (!plugin) {
    throw Object.assign(new Error('Native Google sign-in plugin is unavailable'), {
      code: 'auth/native-plugin-unavailable',
    });
  }

  const pickerWaitMs = deps.pickerWaitMs ?? NATIVE_PICKER_WAIT_MS;
  const overallTimeoutMs = deps.overallTimeoutMs ?? 120000;
  const setTimerFn = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimerFn = deps.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));

  const res = await new Promise<{ credential?: { idToken?: string | null; accessToken?: string | null } | null }>((resolve, reject) => {
    let settled = false;
    let pickerShown = false;
    let pickerTimer: unknown = undefined;
    let overallTimer: unknown = undefined;
    let unwatch: (() => void) | null = null;

    const cleanup = () => {
      if (pickerTimer !== undefined) { clearTimerFn(pickerTimer); pickerTimer = undefined; }
      if (overallTimer !== undefined) { clearTimerFn(overallTimer); overallTimer = undefined; }
      if (unwatch) { unwatch(); unwatch = null; }
    };

    const finishResolve = (val: { credential?: { idToken?: string | null; accessToken?: string | null } | null }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    if (deps.watchPicker) {
      unwatch = deps.watchPicker(() => {
        if (settled || pickerShown) return;
        pickerShown = true;
        if (pickerTimer !== undefined) {
          clearTimerFn(pickerTimer);
          pickerTimer = undefined;
        }
        deps.onPickerShown?.();
      });
    }

    if (pickerWaitMs > 0 && pickerWaitMs < overallTimeoutMs) {
      pickerTimer = setTimerFn(() => {
        if (settled || pickerShown) return;
        finishReject(Object.assign(new Error('Native Google picker did not appear'), { code: 'auth/picker-timeout' }));
      }, pickerWaitMs);
    }

    overallTimer = setTimerFn(() => {
      finishReject(Object.assign(new Error('Sign-in stuck at google'), { code: 'auth/stuck-google' }));
    }, overallTimeoutMs);

    Promise.resolve()
      .then(() => plugin.signInWithGoogle({ skipNativeAuth: true }))
      .then(finishResolve, finishReject);
  });

  const idToken = typeof res?.credential?.idToken === 'string' ? res.credential.idToken.trim() : '';
  if (!idToken) {
    throw Object.assign(new Error('Missing Google ID token'), {
      code: 'auth/missing-id-token',
    });
  }
  deps.onBeforeWebSignIn?.();
  const cred = await stepTimeout(deps.signInWithCred(deps.createCredential(idToken)), 'firebase', 30000);
  return cred.user;
}

/**
 * Pure orchestrator for Capacitor native Google sign-in with automatic fallback to browser pairing:
 * tries native first (with short 8s picker wait), and switches to browser flow automatically
 * if the picker never appears, the plugin is missing, or sign-in errors.
 */
export async function runNativeOrBrowserSignIn<TProfile, TBrowser>(deps: {
  nativeAvailable: boolean;
  attemptNative: (onPickerShown: () => void) => Promise<TProfile>;
  startBrowser: () => Promise<TBrowser>;
  now?: () => number;
}): Promise<
  | { mode: 'native'; profile: TProfile }
  | { mode: 'browser'; session: TBrowser }
  | { mode: 'cancelled' }
> {
  const nowFn = deps.now ?? (() => Date.now());
  if (!deps.nativeAvailable) {
    const session = await deps.startBrowser();
    return { mode: 'browser', session };
  }

  let pickerShownAt = 0;
  try {
    const profile = await deps.attemptNative(() => {
      if (!pickerShownAt) pickerShownAt = nowFn();
    });
    return { mode: 'native', profile };
  } catch (err) {
    const pickerShown = pickerShownAt > 0;
    const pickerDurationMs = pickerShown ? Math.max(0, nowFn() - pickerShownAt) : undefined;
    if (shouldFallbackToBrowserSignIn({ err, pickerShown, pickerDurationMs })) {
      const session = await deps.startBrowser();
      return { mode: 'browser', session };
    }
    return { mode: 'cancelled' };
  }
}

export async function executeNativeSignOut(
  nativeAvailable: boolean,
  loadPlugin: () => Promise<NativeFirebaseAuthLike | PluginBox | null>,
): Promise<void> {
  if (!nativeAvailable) return;
  try {
    const plugin = unbox(await loadPlugin());
    await plugin?.signOut();
  } catch { /* ignore if native plugin missing or fails */ }
}

// ---------- Firebase multi-slot instances (one isolated FirebaseApp per Google account on this device) ----------

interface SlotInstance {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore | null;
}

const slotInstances = new Map<string, SlotInstance>();

function readRegistry(): DeviceProfilesRegistry {
  const raw = readJson<DeviceProfilesRegistry>(DEVICE_PROFILES_KEY);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles)) {
    return emptyDeviceProfilesRegistry();
  }
  const profiles = raw.profiles.filter(
    (p): p is DeviceProfileEntry => Boolean(p && typeof p.slotId === 'string' && typeof p.accountUid === 'string' && p.slotId && p.accountUid),
  );
  const activeSlotId = raw.activeSlotId && profiles.some((p) => p.slotId === raw.activeSlotId)
    ? raw.activeSlotId
    : profiles[0]?.slotId || null;
  return { activeSlotId, profiles };
}

let registryState: DeviceProfilesRegistry = readRegistry();
const registryListeners = new Set<() => void>();

function saveRegistry(next: DeviceProfilesRegistry) {
  registryState = next;
  writeJson(DEVICE_PROFILES_KEY, next);
  registryListeners.forEach((l) => l());
}

export function getDeviceProfiles(): DeviceProfilesRegistry {
  return registryState;
}

export function useDeviceProfiles(): DeviceProfilesRegistry {
  return useSyncExternalStore(
    (cb) => { registryListeners.add(cb); return () => registryListeners.delete(cb); },
    () => registryState,
  );
}

export function updateSlotLegacySubProfiles(slotId: string, subs: ProfileMeta[]): void {
  const cur = registryState.profiles.find((p) => p.slotId === slotId);
  if (!cur) return;
  const clean = subs.map((s) => stripUndefined({ ...s }));
  const prevJson = JSON.stringify(cur.legacySubProfiles || []);
  const nextJson = JSON.stringify(clean);
  if (prevJson === nextJson) return;
  const nextProfiles = registryState.profiles.map((p) =>
    p.slotId === slotId
      ? stripUndefined({ ...p, legacySubProfiles: clean.length ? clean : undefined })
      : p,
  );
  saveRegistry({ ...registryState, profiles: nextProfiles });
}

let activeSlotId: string = registryState.activeSlotId || registryState.profiles[0]?.slotId || DEFAULT_FIREBASE_SLOT;

export function getActiveSlotId(): string {
  return activeSlotId;
}

export function allocateAddProfileSlot(): string {
  if (!registryState.profiles.length && accountState.status !== 'signedIn') {
    return DEFAULT_FIREBASE_SLOT;
  }
  return generateSlotId();
}

export function getFirebaseAppForSlot(slotId = activeSlotId): FirebaseApp {
  const existing = slotInstances.get(slotId);
  if (existing) return existing.app;
  const found = getApps().find((a) => a.name === slotId);
  const app = found || (slotId === DEFAULT_FIREBASE_SLOT ? initializeApp(firebaseConfig) : initializeApp(firebaseConfig, slotId));
  const auth = getAuth(app);
  slotInstances.set(slotId, { app, auth, db: null });
  return app;
}

export function getFirebaseAuthForSlot(slotId = activeSlotId): Auth {
  const existing = slotInstances.get(slotId);
  if (existing) return existing.auth;
  getFirebaseAppForSlot(slotId);
  return slotInstances.get(slotId)!.auth;
}

export function getFirebaseDbForSlot(slotId = activeSlotId): Firestore {
  const existing = slotInstances.get(slotId);
  if (existing?.db) return existing.db;
  const app = getFirebaseAppForSlot(slotId);
  const slot = slotInstances.get(slotId)!;
  // The WebChannel stream errors inside the Android app's WebView ('Listen stream transport errored'),
  // so live updates (a pairing approval, changes from the PC) never arrive; long polling works there.
  const transport = isCapacitorNative() || isEmbeddedAndroidWebView() || isTizenApp() ? { experimentalForceLongPolling: true } : {};
  let db: Firestore;
  try {
    db = initializeFirestore(app, {
      ...transport,
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    try {
      db = initializeFirestore(app, {
        ...transport,
        localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) }),
      });
    } catch {
      db = getFirestore(app);
    }
  }
  slot.db = db;
  return db;
}

async function disposeSlotApp(slotId: string): Promise<void> {
  const entry = slotInstances.get(slotId);
  slotInstances.delete(slotId);
  const app = entry?.app || getApps().find((a) => a.name === slotId);
  const auth = entry?.auth || (app ? getAuth(app) : null);
  const db = entry?.db || null;
  if (auth) {
    try { await signOut(auth); } catch { /* ignore */ }
  }
  if (db) {
    try { await terminate(db); } catch { /* ignore */ }
    try { await clearIndexedDbPersistence(db); } catch { /* ignore */ }
  }
  if (app) {
    try { await deleteApp(app); } catch { /* ignore */ }
  }
}

export function getFirebaseApp(): FirebaseApp {
  return getFirebaseAppForSlot(activeSlotId);
}

export function getFirebaseAuth(): Auth {
  return getFirebaseAuthForSlot(activeSlotId);
}

export function getFirebaseDb(): Firestore {
  return getFirebaseDbForSlot(activeSlotId);
}

// ---------- per-slot pairing & session metadata ----------

function readSlotPairLink(slotId: string): StoredPairLink | null {
  const map = readJson<Record<string, StoredPairLink>>(SLOT_PAIRS_KEY);
  const hit = map?.[slotId];
  if (hit && hit.accountUid && hit.anonUid) return hit;
  if (slotId === DEFAULT_FIREBASE_SLOT) {
    const legacy = readJson<StoredPairLink>(PAIRED_KEY);
    if (legacy && legacy.accountUid && legacy.anonUid) return legacy;
  }
  const fromReg = registryState.profiles.find((p) => p.slotId === slotId && p.isPaired);
  if (fromReg) {
    return {
      accountUid: fromReg.accountUid,
      anonUid: fromReg.authUid,
      profile: fromReg.profile,
      pairedAt: fromReg.pairedAt || fromReg.addedAt,
    };
  }
  return null;
}

function writeSlotPairLink(slotId: string, link: StoredPairLink | null) {
  const map = readJson<Record<string, StoredPairLink>>(SLOT_PAIRS_KEY) || {};
  if (link) map[slotId] = link;
  else delete map[slotId];
  writeJson(SLOT_PAIRS_KEY, map);
  if (slotId === DEFAULT_FIREBASE_SLOT) {
    if (link) writeJson(PAIRED_KEY, link);
    else removeKey(PAIRED_KEY);
  }
}

function readSlotSignedInAt(slotId: string): number {
  const map = readJson<Record<string, number>>(SLOT_SIGNED_IN_KEY);
  if (map?.[slotId]) return Number(map[slotId]) || 0;
  if (slotId === DEFAULT_FIREBASE_SLOT) return Number(readJson<number>(SIGNED_IN_AT_KEY) || 0);
  return 0;
}

function writeSlotSignedInAt(slotId: string, ts: number) {
  const map = readJson<Record<string, number>>(SLOT_SIGNED_IN_KEY) || {};
  if (ts > 0) map[slotId] = ts;
  else delete map[slotId];
  writeJson(SLOT_SIGNED_IN_KEY, map);
  if (slotId === DEFAULT_FIREBASE_SLOT) {
    if (ts > 0) writeJson(SIGNED_IN_AT_KEY, ts);
    else removeKey(SIGNED_IN_AT_KEY);
  }
}

// ---------- reactive account state ----------

const localDeviceId = getLocalDeviceId();
let accountState: AccountState = {
  status: 'loading',
  slotId: activeSlotId,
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
const beforeAccountSwitchHandlers = new Set<
  (ctx: { outgoingSlotId: string | null; incomingSlotId: string; incomingAccountUid: string }) => Promise<void>
>();
const beforeProfileRemoveHandlers = new Set<(ctx: { slotId: string; isActive: boolean }) => Promise<void>>();

function setAccountState(patch: Partial<AccountState>) {
  const prevUid = accountState.accountUid;
  const prevStatus = accountState.status;
  const prevSlot = accountState.slotId;
  accountState = { ...accountState, ...patch };
  listeners.forEach((l) => l());
  if (accountState.accountUid !== prevUid || accountState.status !== prevStatus || accountState.slotId !== prevSlot) {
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

export function onBeforeAccountSwitch(
  cb: (ctx: { outgoingSlotId: string | null; incomingSlotId: string; incomingAccountUid: string }) => Promise<void>,
): () => void {
  beforeAccountSwitchHandlers.add(cb);
  return () => { beforeAccountSwitchHandlers.delete(cb); };
}

export function onBeforeProfileRemove(
  cb: (ctx: { slotId: string; isActive: boolean }) => Promise<void>,
): () => void {
  beforeProfileRemoveHandlers.add(cb);
  return () => { beforeProfileRemoveHandlers.delete(cb); };
}

export function clearRevokedNotice() {
  if (accountState.revokedNotice) setAccountState({ revokedNotice: false });
}

const IDLE_BROWSER_SIGNIN: BrowserSignInState = {
  status: 'idle',
  code: null,
  url: null,
  expiresAt: 0,
};

let browserSignInState: BrowserSignInState = IDLE_BROWSER_SIGNIN;
const browserSignInListeners = new Set<() => void>();
let browserFlowActive = false;
let stopBrowserResumeListeners: (() => void) | null = null;
let stopExternalBrowserFallback: (() => void) | null = null;

function setBrowserSignInState(next: BrowserSignInState) {
  browserSignInState = next;
  browserSignInListeners.forEach((l) => l());
}

function cleanupBrowserSignInRuntime() {
  browserFlowActive = false;
  if (stopExternalBrowserFallback) {
    stopExternalBrowserFallback();
    stopExternalBrowserFallback = null;
  }
  if (stopBrowserResumeListeners) {
    stopBrowserResumeListeners();
    stopBrowserResumeListeners = null;
  }
}

export function getBrowserSignInState(): BrowserSignInState {
  return browserSignInState;
}

export function useBrowserSignIn(): BrowserSignInState {
  return useSyncExternalStore(
    (cb) => { browserSignInListeners.add(cb); return () => browserSignInListeners.delete(cb); },
    () => browserSignInState,
  );
}

// ---------- user root doc observer ----------

let userDocUnsub: Unsubscribe | null = null;
let authUnsub: Unsubscribe | null = null;
let authStarted = false;
let activePendingPairCode: string | null = null;
let activePendingPairSlot: string | null = null;
let pairPageHideBound = false;
let ensureUserDocInflight: Promise<void> | null = null;
let switchQueue: Promise<boolean> = Promise.resolve(true);

function stopUserDocListener() {
  if (userDocUnsub) {
    userDocUnsub();
    userDocUnsub = null;
  }
}

function stopAuthListener() {
  if (authUnsub) {
    authUnsub();
    authUnsub = null;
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

async function ensureGoogleUserDoc(slotId: string, user: User) {
  const run = (async () => {
    const db = getFirebaseDbForSlot(slotId);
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
  })();
  ensureUserDocInflight = run;
  try {
    await run;
  } finally {
    if (ensureUserDocInflight === run) ensureUserDocInflight = null;
  }
}

async function touchPairedDeviceLastSeen(slotId: string, accountUid: string, anonUid: string) {
  try {
    const db = getFirebaseDbForSlot(slotId);
    const meta = detectDeviceMeta();
    await updateDoc(doc(db, 'users', accountUid), {
      [`deviceInfo.${anonUid}.lastSeenAt`]: Date.now(),
      [`deviceInfo.${anonUid}.name`]: meta.name,
      [`deviceInfo.${anonUid}.type`]: meta.type,
    });
  } catch { /* ignore if offline */ }
}

function registerAccountInSlot(
  slotId: string,
  accountUid: string,
  authUid: string,
  isPaired: boolean,
  profile: AccountProfile,
  opts: { activate?: boolean; signedInAt?: number; pairedAt?: number } = {},
) {
  const now = Date.now();
  const signedInAt = opts.signedInAt || readSlotSignedInAt(slotId) || now;
  writeSlotSignedInAt(slotId, signedInAt);
  const res = upsertDeviceProfile(
    registryState,
    {
      slotId,
      accountUid,
      authUid,
      isPaired,
      profile,
      signedInAt,
      pairedAt: opts.pairedAt,
    },
    { activate: opts.activate, now },
  );
  saveRegistry(res.registry);
  return res;
}

function attachUserDocListener(
  slotId: string,
  accountUid: string,
  authUid: string,
  isPaired: boolean,
  initialProfile: AccountProfile | null,
) {
  if (activeSlotId !== slotId) return;
  stopUserDocListener();
  if (browserSignInState.status !== 'idle') {
    cleanupBrowserSignInRuntime();
    setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  }
  const db = getFirebaseDbForSlot(slotId);
  const currentKey = isPaired ? authUid : localDeviceId;
  const signedInAt = readSlotSignedInAt(slotId);

  setAccountState({
    status: 'signedIn',
    slotId,
    accountUid,
    authUid,
    isPaired,
    profile: initialProfile,
    revokedNotice: false,
  });

  userDocUnsub = onSnapshot(
    doc(db, 'users', accountUid),
    (snap) => {
      if (activeSlotId !== slotId) return;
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
          void handleRevokedLocally(slotId);
          return;
        }
        // Refresh cached profile locally for faster cold boots
        if (remoteProfile) {
          const prevPaired = readSlotPairLink(slotId);
          writeSlotPairLink(slotId, {
            accountUid,
            anonUid: authUid,
            profile: remoteProfile,
            pairedAt: prevPaired?.pairedAt || Date.now(),
          });
        }
      } else {
        const revokedAt = Number(data?.revokedDevices?.[localDeviceId] || 0);
        if (revokedAt > 0 && signedInAt > 0 && revokedAt > signedInAt) {
          void handleRevokedLocally(slotId);
          return;
        }
      }

      if (remoteProfile) {
        const curReg = registryState.profiles.find((p) => p.slotId === slotId);
        if (
          curReg &&
          (curReg.profile.email !== remoteProfile.email ||
            curReg.profile.displayName !== remoteProfile.displayName ||
            curReg.profile.photoURL !== remoteProfile.photoURL)
        ) {
          registerAccountInSlot(slotId, accountUid, authUid, isPaired, remoteProfile, { activate: false });
        }
      }

      setAccountState({
        profile: remoteProfile,
        devices: parseConnectedDevices(data, currentKey),
      });
    },
    (err) => {
      if (activeSlotId !== slotId) return;
      if (isPaired && err?.code === 'permission-denied') {
        void handleRevokedLocally(slotId);
      }
    },
  );
}

async function handleRevokedLocally(slotId: string) {
  if (activeSlotId !== slotId) return;
  stopUserDocListener();
  writeSlotPairLink(slotId, null);
  writeSlotSignedInAt(slotId, 0);
  await Promise.all(
    [...beforeProfileRemoveHandlers].map((fn) =>
      Promise.race([fn({ slotId, isActive: true }).catch(() => {}), new Promise<void>((r) => setTimeout(r, 1500))]),
    ),
  );
  const { registry: nextReg, nextActiveSlotId } = removeDeviceProfileFromRegistry(registryState, slotId);
  saveRegistry(nextReg);
  await disposeSlotApp(slotId);
  await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
  if (nextActiveSlotId) {
    await activateExistingSlotAfterActiveRemoval(nextActiveSlotId);
    return;
  }
  activeSlotId = DEFAULT_FIREBASE_SLOT;
  setAccountState({
    status: 'signedOut',
    slotId: null,
    accountUid: null,
    authUid: null,
    isPaired: false,
    profile: null,
    devices: [],
    revokedNotice: true,
  });
}

function observeActiveSlotAuth(slotId: string) {
  stopAuthListener();
  stopUserDocListener();
  activeSlotId = slotId;
  const auth = getFirebaseAuthForSlot(slotId);
  getFirebaseDbForSlot(slotId);

  let awaitingRedirect = slotId === DEFAULT_FIREBASE_SLOT && hasRedirectInFlight();
  let pendingSignedOutAfterRedirect = false;

  const finishRedirectCheck = () => {
    if (!awaitingRedirect) return;
    awaitingRedirect = false;
    clearRedirectInFlight();
    if (activeSlotId !== slotId) return;
    if (pendingSignedOutAfterRedirect && !auth.currentUser && accountState.status === 'loading') {
      pendingSignedOutAfterRedirect = false;
      setAccountState({
        status: 'signedOut',
        slotId: registryState.profiles.some((p) => p.slotId === slotId) ? slotId : null,
        accountUid: null,
        authUid: null,
        isPaired: false,
        profile: null,
        devices: [],
      });
    }
  };

  let redirectSafetyTimer: ReturnType<typeof setTimeout> | undefined;
  if (awaitingRedirect) {
    redirectSafetyTimer = setTimeout(finishRedirectCheck, 10000);
    void getRedirectResult(auth)
      .then((cred) => {
        clearTimeout(redirectSafetyTimer);
        clearRedirectInFlight();
        if (cred?.user && !cred.user.isAnonymous) {
          if (!readSlotSignedInAt(slotId)) writeSlotSignedInAt(slotId, Date.now());
          const pendingPair = getPendingRedirectPair();
          if (pendingPair && typeof location !== 'undefined' && !/^#\/pair\b/i.test(location.hash || '')) {
            location.hash = `#/pair?code=${encodeURIComponent(pendingPair.code)}${pendingPair.auto ? '&auto=1' : ''}`;
          }
        }
        finishRedirectCheck();
      })
      .catch(() => {
        clearTimeout(redirectSafetyTimer);
        finishRedirectCheck();
      });
  }

  authUnsub = onAuthStateChanged(auth, (user) => {
    if (activeSlotId !== slotId) return;

    if (!user) {
      stopUserDocListener();
      writeSlotPairLink(slotId, null);
      if (awaitingRedirect) {
        pendingSignedOutAfterRedirect = true;
        return;
      }
      setAccountState({
        status: 'signedOut',
        slotId: registryState.profiles.some((p) => p.slotId === slotId) ? slotId : null,
        accountUid: null,
        authUid: null,
        isPaired: false,
        profile: null,
        devices: [],
      });
      return;
    }

    pendingSignedOutAfterRedirect = false;
    if (awaitingRedirect && !user.isAnonymous) {
      clearTimeout(redirectSafetyTimer);
      awaitingRedirect = false;
      clearRedirectInFlight();
    }

    if (!user.isAnonymous) {
      // Signed in directly with Google: each Google account IS its own profile at users/{uid}
      writeSlotPairLink(slotId, null);
      const profile: AccountProfile = {
        email: user.email || '',
        displayName: user.displayName || undefined,
        photoURL: user.photoURL || undefined,
      };
      registerAccountInSlot(slotId, user.uid, user.uid, false, profile, { activate: true });
      void ensureGoogleUserDoc(slotId, user);
      attachUserDocListener(slotId, user.uid, user.uid, false, profile);
      return;
    }

    // Anonymous user: only signed-in if paired to a Google account
    const paired = readSlotPairLink(slotId);
    if (paired && paired.accountUid && paired.anonUid === user.uid) {
      const profile: AccountProfile = paired.profile || { email: '' };
      registerAccountInSlot(slotId, paired.accountUid, user.uid, true, profile, {
        activate: true,
        pairedAt: paired.pairedAt,
      });
      void touchPairedDeviceLastSeen(slotId, paired.accountUid, user.uid);
      attachUserDocListener(slotId, paired.accountUid, user.uid, true, paired.profile || null);
      return;
    }

    // Unpaired anonymous user (e.g. abandoned pending pair code)
    void cleanupAbandonedPendingPair(slotId, user.uid);
    stopUserDocListener();
    setAccountState({
      status: 'signedOut',
      slotId: null,
      accountUid: null,
      authUid: user.uid,
      isPaired: false,
      profile: null,
      devices: [],
    });
  });
}

/** Starts observing Firebase Auth state for the active device profile (idempotent). */
export function initFirebaseAuth(): void {
  if (authStarted || typeof window === 'undefined') return;
  authStarted = true;
  registryState = readRegistry();
  const bootSlotId = registryState.activeSlotId || registryState.profiles[0]?.slotId || DEFAULT_FIREBASE_SLOT;
  observeActiveSlotAuth(bootSlotId);

  // If Android reloaded the WebView while a secondary slot was in the middle of browser sign-in, resume checking it
  const pendingPair = readJson<StoredPendingPair>(PENDING_PAIR_KEY);
  if (pendingPair?.code && pendingPair.slotId && pendingPair.slotId !== bootSlotId) {
    const pSlot = pendingPair.slotId;
    const pAuth = getFirebaseAuthForSlot(pSlot);
    const unsubTemp = onAuthStateChanged(pAuth, (u) => {
      unsubTemp();
      if (u && u.isAnonymous && u.uid === pendingPair.anonUid) {
        void cleanupAbandonedPendingPair(pSlot, u.uid);
      }
    });
  }
}

async function activateExistingSlotAfterActiveRemoval(nextSlotId: string): Promise<void> {
  const nextRec = registryState.profiles.find((p) => p.slotId === nextSlotId);
  if (!nextRec) return;
  await Promise.all(
    [...beforeAccountSwitchHandlers].map((fn) =>
      Promise.race([
        fn({ outgoingSlotId: null, incomingSlotId: nextSlotId, incomingAccountUid: nextRec.accountUid }).catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 2500)),
      ]),
    ),
  );
  observeActiveSlotAuth(nextSlotId);
}

/** Explicitly switches the device's active Google-account profile (never called automatically). */
export function switchDeviceProfile(targetSlotId: string): Promise<boolean> {
  const run = switchQueue.then(async () => {
    const target = registryState.profiles.find((p) => p.slotId === targetSlotId);
    if (!target) return false;
    if (
      activeSlotId === targetSlotId &&
      accountState.status === 'signedIn' &&
      accountState.accountUid === target.accountUid
    ) {
      if (registryState.activeSlotId !== targetSlotId) {
        saveRegistry(setActiveDeviceSlot(registryState, targetSlotId));
      }
      return true;
    }

    const outgoingSlotId = activeSlotId;
    cleanupBrowserSignInRuntime();
    setBrowserSignInState(IDLE_BROWSER_SIGNIN);
    await Promise.race([cancelActivePairing(), new Promise<void>((r) => setTimeout(r, 1000))]);

    stopUserDocListener();
    stopAuthListener();

    await Promise.all(
      [...beforeAccountSwitchHandlers].map((fn) =>
        Promise.race([
          fn({
            outgoingSlotId,
            incomingSlotId: targetSlotId,
            incomingAccountUid: target.accountUid,
          }).catch(() => {}),
          new Promise<void>((r) => setTimeout(r, 2500)),
        ]),
      ),
    );

    saveRegistry(setActiveDeviceSlot(registryState, targetSlotId));
    observeActiveSlotAuth(targetSlotId);
    return true;
  });
  switchQueue = run.catch(() => false);
  return run;
}

// ---------- Auth actions ----------

async function runGoogleSignInOnSlot(
  slotId: string,
  opts: { onPickerShown?: () => void; forceAccountChooser?: boolean } = {},
): Promise<{ user: User; profile: AccountProfile }> {
  await Promise.race([cancelPairingForSlot(slotId), new Promise<void>((r) => setTimeout(r, 1500))]);
  const auth = getFirebaseAuthForSlot(slotId);
  const markSessionStart = () => {
    writeSlotSignedInAt(slotId, Date.now());
  };

  let u: User;
  if (isCapacitorNative()) {
    // When adding another profile, clear native GoogleSignInClient cache so Android prompts for an account
    if (opts.forceAccountChooser) {
      await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
    }
    u = await executeNativeGoogleSignIn({
      loadPlugin: loadNativeFirebaseAuth,
      createCredential: (idToken) => GoogleAuthProvider.credential(idToken),
      signInWithCred: (credential) => signInWithCredential(auth, credential),
      onBeforeWebSignIn: markSessionStart,
      pickerWaitMs: NATIVE_PICKER_WAIT_MS,
      watchPicker: watchNativePickerAppearance,
      onPickerShown: opts.onPickerShown,
    });
  } else {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    markSessionStart();
    const cred = await signInWithPopup(auth, provider);
    u = cred.user;
  }

  const profile: AccountProfile = {
    email: u.email || '',
    displayName: u.displayName || undefined,
    photoURL: u.photoURL || undefined,
  };
  await stepTimeout(ensureGoogleUserDoc(slotId, u), 'account', 15000).catch(() => {});
  return { user: u, profile };
}

export async function signInWithGoogle(opts: { onPickerShown?: () => void } = {}): Promise<AccountProfile> {
  const { profile } = await runGoogleSignInOnSlot(activeSlotId, opts);
  return profile;
}

/**
 * Adds a new Google-account profile on this device (Phone / PC) using an isolated Firebase slot,
 * deduplicates if already present, and switches to it upon completion.
 */
export async function signInNewProfileWithGoogle(
  slotId: string,
  callbacks: { onPaired?: (accountUid: string) => void; onPickerShown?: () => void } = {},
): Promise<
  | { mode: 'native' | 'popup'; profile: AccountProfile; slotId: string; duplicate: boolean }
  | { mode: 'browser'; session: PairingSession }
  | { mode: 'cancelled' }
> {
  signInSteps = [];
  logSignInStep(`add-profile native=${isCapacitorNative()} plugin=${isNativeFirebaseAuthAvailable()} slot=${slotId}`);

  const finalizeUser = async (user: User, profile: AccountProfile) => {
    const regRes = registerAccountInSlot(slotId, user.uid, user.uid, false, profile, {
      activate: false,
      signedInAt: readSlotSignedInAt(slotId) || Date.now(),
    });
    if (regRes.discardedSlotId) {
      await disposeSlotApp(regRes.discardedSlotId);
    }
    if (regRes.replacedSlotId) {
      await Promise.all(
        [...beforeProfileRemoveHandlers].map((fn) =>
          Promise.race([fn({ slotId: regRes.replacedSlotId!, isActive: false }).catch(() => {}), new Promise<void>((r) => setTimeout(r, 1500))]),
        ),
      );
      await disposeSlotApp(regRes.replacedSlotId);
    }
    await switchDeviceProfile(regRes.slotId);
    return {
      profile,
      slotId: regRes.slotId,
      duplicate: Boolean(regRes.discardedSlotId || regRes.replacedSlotId),
    };
  };

  if (isCapacitorNative()) {
    const res = await runNativeOrBrowserSignIn({
      nativeAvailable: isNativeFirebaseAuthAvailable(),
      attemptNative: async (onPickerShown) => {
        const { user, profile } = await runGoogleSignInOnSlot(slotId, {
          onPickerShown: () => { onPickerShown(); callbacks.onPickerShown?.(); },
          forceAccountChooser: slotId !== DEFAULT_FIREBASE_SLOT || registryState.profiles.length > 0,
        });
        return finalizeUser(user, profile);
      },
      startBrowser: () => startBrowserGoogleSignInForSlot(slotId, { onPaired: callbacks.onPaired }),
    });
    if (res.mode === 'native') {
      return { mode: 'native', ...res.profile };
    }
    return res;
  }

  if (isEmbeddedAndroidWebView()) {
    const session = await startBrowserGoogleSignInForSlot(slotId, { onPaired: callbacks.onPaired });
    return { mode: 'browser', session };
  }

  const { user, profile } = await runGoogleSignInOnSlot(slotId);
  const done = await finalizeUser(user, profile);
  return { mode: 'popup', ...done };
}

/**
 * Web browser Google sign-in for `/#/pair`: tries `signInWithPopup` first, and falls back
 * to `signInWithRedirect` when popups are blocked or unsupported (e.g. mobile Chrome auto-open).
 */
export async function signInWithGoogleWeb(opts: {
  allowRedirectFallback?: boolean;
  autoPairCode?: string;
  autoPair?: boolean;
} = {}): Promise<'signedIn' | 'redirected'> {
  const slotId = activeSlotId;
  await Promise.race([cancelPairingForSlot(slotId), new Promise<void>((r) => setTimeout(r, 1500))]);
  const auth = getFirebaseAuthForSlot(slotId);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  writeSlotSignedInAt(slotId, Date.now());

  try {
    const cred = await signInWithPopup(auth, provider);
    await stepTimeout(ensureGoogleUserDoc(slotId, cred.user), 'account', 15000).catch(() => {});
    return 'signedIn';
  } catch (err) {
    if (opts.allowRedirectFallback && shouldFallbackToRedirectSignIn(err)) {
      if (opts.autoPairCode) {
        setPendingRedirectPair(opts.autoPairCode, Boolean(opts.autoPair));
        markTriedAutoPairSignIn(opts.autoPairCode);
      }
      markRedirectInFlight();
      await signInWithRedirect(auth, provider);
      return 'redirected';
    }
    throw err;
  }
}

export async function startBrowserGoogleSignInForSlot(
  slotId: string,
  callbacks: {
    onPaired?: (accountUid: string) => void;
    onExpired?: () => void;
    onError?: (err: Error) => void;
  } = {},
): Promise<PairingSession> {
  cleanupBrowserSignInRuntime();
  setBrowserSignInState({ status: 'starting', code: null, url: null, expiresAt: 0 });
  browserFlowActive = true;
  logSignInStep('browser flow: creating code');

  try {
    const session = await getPairingManagerForSlot(slotId).start(
      {
        onPaired: (accountUid) => {
          cleanupBrowserSignInRuntime();
          setBrowserSignInState(IDLE_BROWSER_SIGNIN);
          callbacks.onPaired?.(accountUid);
        },
        onExpired: () => {
          cleanupBrowserSignInRuntime();
          setBrowserSignInState({ status: 'expired', code: null, url: null, expiresAt: 0 });
          callbacks.onExpired?.();
        },
        onError: (err) => {
          cleanupBrowserSignInRuntime();
          setBrowserSignInState({ status: 'error', code: null, url: null, expiresAt: 0 });
          callbacks.onError?.(err);
        },
      },
      { auto: true },
    );

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      let followUpTimer: ReturnType<typeof setTimeout> | undefined;
      const recheck = () => {
        if (!browserFlowActive) return;
        void session.checkNow();
        clearTimeout(followUpTimer);
        followUpTimer = setTimeout(() => {
          if (browserFlowActive) void session.checkNow();
        }, 1500);
      };
      const onVis = () => {
        if (!document.hidden && document.visibilityState === 'visible') recheck();
      };
      const onFocus = () => recheck();
      const onPageShow = () => recheck();
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('focus', onFocus);
      window.addEventListener('pageshow', onPageShow);
      stopBrowserResumeListeners = () => {
        clearTimeout(followUpTimer);
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('pageshow', onPageShow);
      };
    }

    setBrowserSignInState({
      status: 'waiting',
      code: session.code,
      url: session.url,
      expiresAt: session.expiresAt,
    });
    logSignInStep(`code ${session.code} ready, opening Chrome`);

    stopExternalBrowserFallback = openUrlInSystemBrowser(session.url);
    return session;
  } catch (err: any) {
    logSignInStep(`browser flow failed: ${errText(err)}`);
    cleanupBrowserSignInRuntime();
    if (err?.code === 'PAIR_CANCELLED') {
      setBrowserSignInState(IDLE_BROWSER_SIGNIN);
    } else {
      setBrowserSignInState({ status: 'error', code: null, url: null, expiresAt: 0 });
    }
    throw err;
  }
}

/**
 * Starts the browser-based Gmail sign-in flow using the existing pairing mechanism (`pairs/{code}`).
 */
export async function startBrowserGoogleSignIn(callbacks: {
  onPaired?: (accountUid: string) => void;
  onExpired?: () => void;
  onError?: (err: Error) => void;
} = {}): Promise<PairingSession> {
  return startBrowserGoogleSignInForSlot(activeSlotId, callbacks);
}

/** Re-opens the active browser sign-in URL in the system browser if the user wants to return to it. */
export function reopenBrowserGoogleSignIn(): void {
  if (!browserSignInState.url) return;
  if (stopExternalBrowserFallback) {
    stopExternalBrowserFallback();
    stopExternalBrowserFallback = null;
  }
  stopExternalBrowserFallback = openUrlInSystemBrowser(browserSignInState.url);
}

/** Cancels an active browser Gmail sign-in session and deletes its `pairs/{code}` doc. */
export async function cancelBrowserGoogleSignIn(): Promise<void> {
  const targetSlot = activePendingPairSlot || activeSlotId;
  cleanupBrowserSignInRuntime();
  setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  await cancelPairingForSlot(targetSlot);
}

/**
 * Unified Google/Gmail sign-in entry point for AccountSection and AccountPrompt.
 */
// ---------- on-screen sign-in trace (the phone app has no console we can read) ----------
let signInSteps: string[] = [];
const signInStepListeners = new Set<() => void>();
export function logSignInStep(step: string) {
  const t = new Date();
  signInSteps = [...signInSteps.slice(-11), `${t.toLocaleTimeString('en-GB')} ${step}`];
  signInStepListeners.forEach((fn) => fn());
}
export function useSignInSteps(): string[] {
  return useSyncExternalStore(
    (fn) => { signInStepListeners.add(fn); return () => { signInStepListeners.delete(fn); }; },
    () => signInSteps,
  );
}
const errText = (e: any) => String(e?.code || e?.message || e || 'error').slice(0, 90);

export async function signInWithGoogleOrBrowser(callbacks: {
  onPaired?: (accountUid: string) => void;
} = {}): Promise<SignInOrBrowserResult> {
  signInSteps = [];
  logSignInStep(`start native=${isCapacitorNative()} plugin=${isNativeFirebaseAuthAvailable()}`);
  if (isCapacitorNative()) {
    return runNativeOrBrowserSignIn({
      nativeAvailable: isNativeFirebaseAuthAvailable(),
      attemptNative: (onPickerShown) => signInWithGoogle({ onPickerShown }),
      startBrowser: () => startBrowserGoogleSignIn({ onPaired: callbacks.onPaired }),
    });
  }
  if (isEmbeddedAndroidWebView()) {
    const session = await startBrowserGoogleSignIn({ onPaired: callbacks.onPaired });
    return { mode: 'browser', session };
  }
  const profile = await signInWithGoogle();
  return { mode: 'popup', profile };
}

/**
 * Removes a Google-account profile from THIS device:
 * signs its slot out, drops its local cache & Firestore IndexedDB cache,
 * and removes only this device's entry from users/{uid} (never deletes cloud data).
 */
export async function removeDeviceProfile(slotId: string): Promise<void> {
  const target = registryState.profiles.find((p) => p.slotId === slotId);
  const isActive = slotId === activeSlotId;

  if (isActive) {
    cleanupBrowserSignInRuntime();
    setBrowserSignInState(IDLE_BROWSER_SIGNIN);
    await Promise.race([cancelPairingForSlot(slotId), new Promise<void>((r) => setTimeout(r, 1500))]);

    await Promise.all(
      [...beforeSignOutHandlers].map((fn) =>
        Promise.race([fn().catch(() => {}), new Promise<void>((r) => setTimeout(r, 2500))]),
      ),
    );

    const cur = accountState;
    const db = getFirebaseDbForSlot(slotId);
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
    stopAuthListener();
  } else if (target) {
    // Best-effort remove device entry for an inactive slot without switching to it
    try {
      const auth = getFirebaseAuthForSlot(slotId);
      const user = auth.currentUser || await new Promise<User | null>((resolve) => {
        const timer = setTimeout(() => { unsub(); resolve(null); }, 1200);
        const unsub = onAuthStateChanged(auth, (u) => {
          clearTimeout(timer);
          unsub();
          resolve(u);
        });
      });
      if (user) {
        const db = getFirebaseDbForSlot(slotId);
        const ref = doc(db, 'users', target.accountUid);
        if (target.isPaired) {
          await updateDoc(ref, {
            devices: arrayRemove(target.authUid),
            [`deviceInfo.${target.authUid}`]: deleteField(),
          });
        } else {
          await updateDoc(ref, {
            [`deviceInfo.${localDeviceId}`]: deleteField(),
          });
        }
      }
    } catch { /* offline or already removed */ }
  }

  await Promise.all(
    [...beforeProfileRemoveHandlers].map((fn) =>
      Promise.race([fn({ slotId, isActive }).catch(() => {}), new Promise<void>((r) => setTimeout(r, 1500))]),
    ),
  );

  writeSlotPairLink(slotId, null);
  writeSlotSignedInAt(slotId, 0);

  const { registry: nextReg, nextActiveSlotId } = removeDeviceProfileFromRegistry(registryState, slotId);
  saveRegistry(nextReg);

  await disposeSlotApp(slotId);
  if (isActive) {
    await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
    if (nextActiveSlotId) {
      await activateExistingSlotAfterActiveRemoval(nextActiveSlotId);
      return;
    }
    activeSlotId = DEFAULT_FIREBASE_SLOT;
    setAccountState({
      status: 'signedOut',
      slotId: null,
      accountUid: null,
      authUid: null,
      isPaired: false,
      profile: null,
      devices: [],
      revokedNotice: false,
    });
  }
}

export async function signOutAccount(): Promise<void> {
  if (registryState.profiles.some((p) => p.slotId === activeSlotId)) {
    await removeDeviceProfile(activeSlotId);
    return;
  }
  cleanupBrowserSignInRuntime();
  setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  await Promise.race([cancelActivePairing(), new Promise<void>((r) => setTimeout(r, 1500))]);
  await Promise.all(
    [...beforeSignOutHandlers].map((fn) =>
      Promise.race([fn().catch(() => {}), new Promise<void>((r) => setTimeout(r, 2500))]),
    ),
  );
  stopUserDocListener();
  writeSlotPairLink(activeSlotId, null);
  writeSlotSignedInAt(activeSlotId, 0);
  setAccountState({
    status: 'signedOut',
    slotId: null,
    accountUid: null,
    authUid: null,
    isPaired: false,
    profile: null,
    devices: [],
    revokedNotice: false,
  });
  try { await signOut(getFirebaseAuthForSlot(activeSlotId)); } catch { /* ignore */ }
  await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
}

export async function removeConnectedDevice(device: ConnectedDevice): Promise<void> {
  const cur = accountState;
  if (cur.status !== 'signedIn' || !cur.accountUid) return;
  if (device.isCurrent) {
    await signOutAccount();
    return;
  }
  const db = getFirebaseDbForSlot(activeSlotId);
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

const onPairPageHide = () => {
  if (browserFlowActive) return;
  void cancelActivePairing();
};

function bindPairPageHide(bind: boolean) {
  if (typeof window === 'undefined') return;
  if (bind && !pairPageHideBound) {
    pairPageHideBound = true;
    window.addEventListener('pagehide', onPairPageHide);
  } else if (!bind && pairPageHideBound) {
    pairPageHideBound = false;
    window.removeEventListener('pagehide', onPairPageHide);
  }
}

function completePairingForSlot(slotId: string, accountUid: string, anonUid: string, rawDoc: Record<string, unknown>) {
  const rawProfile = rawDoc.profile as Record<string, any> | undefined;
  const profile: AccountProfile | undefined = rawProfile?.email
    ? {
        email: String(rawProfile.email),
        displayName: rawProfile.displayName ? String(rawProfile.displayName) : undefined,
        photoURL: rawProfile.photoURL ? String(rawProfile.photoURL) : undefined,
      }
    : undefined;
  const now = Date.now();
  writeSlotPairLink(slotId, {
    accountUid,
    anonUid,
    profile,
    pairedAt: now,
  });

  const regRes = registerAccountInSlot(
    slotId,
    accountUid,
    anonUid,
    true,
    profile || { email: '' },
    { activate: slotId === activeSlotId, pairedAt: now, signedInAt: now },
  );

  if (slotId === activeSlotId) {
    attachUserDocListener(slotId, accountUid, anonUid, true, profile || null);
    return;
  }

  // Secondary slot finished pairing (e.g. TV QR "Add profile"): switch to it cleanly
  void (async () => {
    if (regRes.discardedSlotId) {
      await disposeSlotApp(regRes.discardedSlotId);
    }
    if (regRes.replacedSlotId) {
      await Promise.all(
        [...beforeProfileRemoveHandlers].map((fn) =>
          Promise.race([fn({ slotId: regRes.replacedSlotId!, isActive: false }).catch(() => {}), new Promise<void>((r) => setTimeout(r, 1500))]),
        ),
      );
      await disposeSlotApp(regRes.replacedSlotId);
    }
    await switchDeviceProfile(regRes.slotId);
  })();
}

/**
 * A code saved by an earlier page load. Android often reloads the app's page while the user is in
 * Chrome approving it, so before discarding it check whether it was approved meanwhile (then finish
 * signing in) or is still waiting (then keep polling until it is approved or expires).
 */
async function cleanupAbandonedPendingPair(slotId: string, anonUid: string) {
  const stored = readJson<StoredPendingPair>(PENDING_PAIR_KEY);
  if (!stored || !stored.code || stored.anonUid !== anonUid) return;
  if (stored.slotId && stored.slotId !== slotId) return;
  if (stored.code === activePendingPairCode) return;
  const ref = doc(getFirebaseDbForSlot(slotId), 'pairs', stored.code);
  const finish = async () => {
    removeKey(PENDING_PAIR_KEY);
    try { await deleteDoc(ref); } catch { /* already gone or offline */ }
  };
  for (let i = 0; i < 200; i++) {
    let d: Record<string, unknown> | null = null;
    try {
      const snap = await getDoc(ref);
      d = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    } catch { /* offline: try again */ }
    if (readJson<StoredPendingPair>(PENDING_PAIR_KEY)?.code !== stored.code) return;
    if (d && d.status === 'paired' && typeof d.uid === 'string' && d.uid) {
      logSignInStep('approved while the app was away, signing in');
      completePairingForSlot(slotId, d.uid, anonUid, d);
      await finish();
      return;
    }
    if (!d && i > 0) { await finish(); return; }
    if (d && isPairExpired(Number(d.createdAt || 0), Number(d.expiresAt || 0))) { await finish(); return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  await finish();
}

const pairingManagers = new Map<string, ReturnType<typeof createPairingManager>>();

function getPairingManagerForSlot(slotId: string) {
  let mgr = pairingManagers.get(slotId);
  if (mgr) return mgr;
  mgr = createPairingManager({
    ensureAnonUid: async () => {
      const auth = getFirebaseAuthForSlot(slotId);
      let user = auth.currentUser;
      if (!user || !user.isAnonymous) {
        if (user && !user.isAnonymous) throw new Error('Already signed in');
        logSignInStep('anonymous sign-in…');
        const cred = await stepTimeout(signInAnonymously(auth), 'anonymous', 20000);
        user = cred.user;
      }
      logSignInStep('anonymous ok');
      void cleanupAbandonedPendingPair(slotId, user.uid);
      return user.uid;
    },
    getDeviceMeta: detectDeviceMeta,
    docExists: async (code) => {
      const snap = await getDoc(doc(getFirebaseDbForSlot(slotId), 'pairs', code));
      return snap.exists();
    },
    readDoc: async (code) => {
      const ref = doc(getFirebaseDbForSlot(slotId), 'pairs', code);
      try {
        const snap = await getDocFromServer(ref);
        return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      } catch {
        const snap = await getDoc(ref);
        return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      }
    },
    createDoc: async (code, payload) => {
      await setDoc(doc(getFirebaseDbForSlot(slotId), 'pairs', code), payload);
    },
    deleteDoc: async (code) => {
      await deleteDoc(doc(getFirebaseDbForSlot(slotId), 'pairs', code));
    },
    subscribe: (code, onData, onError) =>
      onSnapshot(
        doc(getFirebaseDbForSlot(slotId), 'pairs', code),
        (snap) => onData(snap.exists() ? (snap.data() as Record<string, unknown>) : null),
        (err) => onError(err),
      ),
    onPendingCodeChanged: (pending) => {
      if (pending) {
        activePendingPairCode = pending.code;
        activePendingPairSlot = slotId;
        writeJson(PENDING_PAIR_KEY, { ...pending, slotId } satisfies StoredPendingPair);
        if (!browserFlowActive) bindPairPageHide(true);
      } else {
        activePendingPairCode = null;
        activePendingPairSlot = null;
        removeKey(PENDING_PAIR_KEY);
        bindPairPageHide(false);
      }
    },
    onBeforePaired: (_code, accountUid, anonUid, rawDoc) => completePairingForSlot(slotId, accountUid, anonUid, rawDoc),
  });
  pairingManagers.set(slotId, mgr);
  return mgr;
}

export async function cancelPairingForSlot(slotId: string): Promise<void> {
  const mgr = pairingManagers.get(slotId);
  if (mgr) await mgr.cancelActive();
  const stored = readJson<StoredPendingPair>(PENDING_PAIR_KEY);
  const curUid = slotInstances.get(slotId)?.auth?.currentUser?.uid;
  if (stored?.code && (!stored.slotId || stored.slotId === slotId) && curUid && stored.anonUid === curUid) {
    removeKey(PENDING_PAIR_KEY);
    activePendingPairCode = null;
    activePendingPairSlot = null;
    bindPairPageHide(false);
    try {
      await deleteDoc(doc(getFirebaseDbForSlot(slotId), 'pairs', stored.code));
    } catch { /* ignore */ }
  }
}

/** Disposes an unused temporary slot (e.g. user cancelled Add Profile modal before signing in). */
export async function disposeUnusedSlot(slotId: string): Promise<void> {
  await cancelPairingForSlot(slotId);
  pairingManagers.delete(slotId);
  if (registryState.profiles.some((p) => p.slotId === slotId)) return;
  if (slotId === activeSlotId) return;
  await disposeSlotApp(slotId);
}

/** Cancels any active or in-flight pairing session and deletes its `pairs/{code}` document. */
export async function cancelActivePairing(): Promise<void> {
  const slotId = activePendingPairSlot || activeSlotId;
  await cancelPairingForSlot(slotId);
}

export async function startPairingSessionForSlot(
  slotId: string,
  callbacks: {
    onPaired?: (accountUid: string) => void;
    onExpired?: () => void;
    onError?: (err: Error) => void;
  } = {},
): Promise<PairingSession> {
  return getPairingManagerForSlot(slotId).start({
    onPaired: (accountUid) => callbacks.onPaired?.(accountUid),
    onExpired: callbacks.onExpired,
    onError: callbacks.onError,
  });
}

/**
 * Starts a pairing session on a signed-out device (Phone / TV / secondary browser):
 * signs in anonymously, creates pairs/{code}, and listens until an authenticated device approves it.
 */
export async function startPairingSession(callbacks: {
  onPaired?: (accountUid: string) => void;
  onExpired?: () => void;
  onError?: (err: Error) => void;
} = {}): Promise<PairingSession> {
  return startPairingSessionForSlot(activeSlotId, callbacks);
}

/** Reads pending pair info (for the confirmation screen on /#/pair?code=XXXX). */
export async function peekPairingCode(rawCode: string): Promise<PairPreview> {
  const code = normalizePairCode(rawCode);
  if (!isPairCodeValid(code)) throw Object.assign(new Error('invalid'), { code: 'INVALID_CODE' });
  const db = getFirebaseDbForSlot(activeSlotId);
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

  const db = getFirebaseDbForSlot(activeSlotId);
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

  if (ensureUserDocInflight) {
    await Promise.race([ensureUserDocInflight.catch(() => {}), new Promise<void>((r) => setTimeout(r, 4000))]);
  }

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
  cleanupBrowserSignInRuntime();
  setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  for (const mgr of pairingManagers.values()) {
    void mgr.cancelActive();
  }
  bindPairPageHide(false);
  stopUserDocListener();
  stopAuthListener();
  authStarted = false;
}
