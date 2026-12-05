// Firebase Auth + Firestore initialization, Google sign-in, anonymous device pairing,
// and connected device management. Never logs tokens, authKeys, or private user data.
import { useSyncExternalStore } from 'react';
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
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
  updateDoc,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { firebaseConfig } from './firebaseConfig.ts';
import { isTV } from '../lib/tvnav.ts';
import {
  buildExternalBrowserPairUrls,
  createPairingManager,
  isPairCodeValid,
  isPairExpired,
  normalizePairCode,
  PAIR_TTL_MS,
  stripUndefined,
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
  accountUid: string | null;
  authUid: string | null;
  isPaired: boolean;
  profile: AccountProfile | null;
  devices: ConnectedDevice[];
  deviceId: string;
  revokedNotice: boolean;
  /** signed in as a family member of another account: the profile that is theirs */
  familyProfileId?: string | null;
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
    isEmbeddedWebView: isEmbeddedAndroidWebView(),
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
  // The WebChannel stream errors inside the Android app's WebView ('Listen stream transport errored'),
  // so live updates (a pairing approval, changes from the PC) never arrive; long polling works there.
  const transport = isCapacitorNative() || isEmbeddedAndroidWebView() ? { experimentalForceLongPolling: true } : {};
  try {
    fbDb = initializeFirestore(app, {
      ...transport,
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    try {
      fbDb = initializeFirestore(app, {
        ...transport,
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
let pairPageHideBound = false;
let sessionSignedInAt = Number(readJson<number>(SIGNED_IN_AT_KEY) || 0);
let ensureUserDocInflight: Promise<void> | null = null;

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
  const run = (async () => {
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
  })();
  ensureUserDocInflight = run;
  try {
    await run;
  } finally {
    if (ensureUserDocInflight === run) ensureUserDocInflight = null;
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

function readFamilyLinkSync(email: string | null): { ownerUid: string; profileId: string } | null {
  const link = readJson<{ email: string; ownerUid: string; profileId: string }>('ac-family-link');
  return link && email && link.email === email.trim().toLowerCase() ? link : null;
}

function attachUserDocListener(accountUid: string, authUid: string, isPaired: boolean, initialProfile: AccountProfile | null) {
  stopUserDocListener();
  if (browserSignInState.status !== 'idle') {
    cleanupBrowserSignInRuntime();
    setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  }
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
  await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
}

/** Starts observing Firebase Auth state (idempotent). */
export function initFirebaseAuth(): void {
  if (authStarted || typeof window === 'undefined') return;
  authStarted = true;
  const auth = getFirebaseAuth();
  // Ensure Firestore persistence initializes early
  getFirebaseDb();

  let awaitingRedirect = hasRedirectInFlight();
  let pendingSignedOutAfterRedirect = false;

  const finishRedirectCheck = () => {
    if (!awaitingRedirect) return;
    awaitingRedirect = false;
    clearRedirectInFlight();
    if (pendingSignedOutAfterRedirect && !auth.currentUser && accountState.status === 'loading') {
      pendingSignedOutAfterRedirect = false;
      setAccountState({
        status: 'signedOut',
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
  }

  void getRedirectResult(auth)
    .then((cred) => {
      clearTimeout(redirectSafetyTimer);
      clearRedirectInFlight();
      if (cred?.user && !cred.user.isAnonymous) {
        if (!sessionSignedInAt) {
          sessionSignedInAt = Date.now();
          writeJson(SIGNED_IN_AT_KEY, sessionSignedInAt);
        }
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

  authUnsub = onAuthStateChanged(auth, (user) => {
    if (!user) {
      stopUserDocListener();
      removeKey(PAIRED_KEY);
      if (awaitingRedirect) {
        pendingSignedOutAfterRedirect = true;
        return;
      }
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

    pendingSignedOutAfterRedirect = false;
    if (awaitingRedirect && !user.isAnonymous) {
      clearTimeout(redirectSafetyTimer);
      awaitingRedirect = false;
      clearRedirectInFlight();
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
      // a family member (their Gmail was given to a profile in someone's account) joins that account
      const remembered = readFamilyLinkSync(user.email);
      if (remembered) {
        attachUserDocListener(remembered.ownerUid, user.uid, false, profile);
        setAccountState({ familyProfileId: remembered.profileId });
      } else {
        attachUserDocListener(user.uid, user.uid, false, profile);
      }
      void import('./family').then(({ resolveFamilyLink }) => resolveFamilyLink(user.uid, user.email)).then((link) => {
        if (getFirebaseAuth().currentUser?.uid !== user.uid) return;
        const now = accountState.accountUid;
        if (link && now !== link.ownerUid) {
          attachUserDocListener(link.ownerUid, user.uid, false, profile);
          setAccountState({ familyProfileId: link.profileId });
        } else if (!link && now !== user.uid) {
          attachUserDocListener(user.uid, user.uid, false, profile);
          setAccountState({ familyProfileId: null });
        } else if (link) {
          setAccountState({ familyProfileId: link.profileId });
        }
      }).catch(() => {});
      return;
    }

    // Anonymous user: only signed-in if already paired to a Google account
    const paired = readJson<StoredPairLink>(PAIRED_KEY);
    if (paired && paired.accountUid && paired.anonUid === user.uid) {
      void touchPairedDeviceLastSeen(paired.accountUid, user.uid);
      attachUserDocListener(paired.accountUid, user.uid, true, paired.profile || null);
      return;
    }

    // Anonymous user exists solely for an in-progress pairing code (clean up any abandoned code from a prior reload)
    void cleanupAbandonedPendingPair(user.uid);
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

export async function signInWithGoogle(opts: { onPickerShown?: () => void } = {}): Promise<AccountProfile> {
  // Delete any pending pairing doc BEFORE switching auth user so Firestore rules allow delete
  await Promise.race([cancelActivePairing(), new Promise<void>((r) => setTimeout(r, 1500))]);
  const auth = getFirebaseAuth();
  const markSessionStart = () => {
    sessionSignedInAt = Date.now();
    writeJson(SIGNED_IN_AT_KEY, sessionSignedInAt);
  };

  let u: User;
  if (isCapacitorNative()) {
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
  // The account document is also written by sync; never hold the sign-in screen on it.
  await stepTimeout(ensureGoogleUserDoc(u), 'account', 15000).catch(() => {});
  return profile;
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
  await Promise.race([cancelActivePairing(), new Promise<void>((r) => setTimeout(r, 1500))]);
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  sessionSignedInAt = Date.now();
  writeJson(SIGNED_IN_AT_KEY, sessionSignedInAt);

  try {
    const cred = await signInWithPopup(auth, provider);
    await stepTimeout(ensureGoogleUserDoc(cred.user), 'account', 15000).catch(() => {});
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

/**
 * Starts the browser-based Gmail sign-in flow using the existing pairing mechanism (`pairs/{code}`):
 * signs in anonymously, creates a code, opens Chrome/system browser at `/#/pair?code=XXXX&auto=1`,
 * listens for approval, and re-checks immediately whenever the app regains focus.
 */
export async function startBrowserGoogleSignIn(callbacks: {
  onPaired?: (accountUid: string) => void;
  onExpired?: () => void;
  onError?: (err: Error) => void;
} = {}): Promise<PairingSession> {
  cleanupBrowserSignInRuntime();
  setBrowserSignInState({ status: 'starting', code: null, url: null, expiresAt: 0 });
  browserFlowActive = true;
  logSignInStep('browser flow: creating code');

  try {
    const session = await pairingManager.start(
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
  cleanupBrowserSignInRuntime();
  setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  await cancelActivePairing();
}

/**
 * Unified Google/Gmail sign-in entry point for AccountSection and AccountPrompt:
 * - Capacitor native (phone/TV): tries native plugin with 8s picker wait; if picker never appears or errors,
 *   automatically switches to the system browser pairing flow without asking.
 * - Embedded Android WebView: switches directly to the system browser pairing flow.
 * - Desktop/web browser: runs standard Google popup sign-in.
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
    // Native Google picker first (fixed: the plugin was resolved through a promise and hung); the
    // browser flow takes over when the picker does not appear within NATIVE_PICKER_WAIT_MS.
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

export async function signOutAccount(): Promise<void> {
  // Delete any pending pairing doc BEFORE signing out so Firestore rules allow delete
  cleanupBrowserSignInRuntime();
  setBrowserSignInState(IDLE_BROWSER_SIGNIN);
  await Promise.race([cancelActivePairing(), new Promise<void>((r) => setTimeout(r, 1500))]);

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
  await executeNativeSignOut(isNativeFirebaseAuthAvailable(), loadNativeFirebaseAuth);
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

function completePairing(accountUid: string, anonUid: string, rawDoc: Record<string, unknown>) {
  const rawProfile = rawDoc.profile as Record<string, any> | undefined;
  const profile: AccountProfile | undefined = rawProfile?.email
    ? {
        email: String(rawProfile.email),
        displayName: rawProfile.displayName ? String(rawProfile.displayName) : undefined,
        photoURL: rawProfile.photoURL ? String(rawProfile.photoURL) : undefined,
      }
    : undefined;
  writeJson(PAIRED_KEY, {
    accountUid,
    anonUid,
    profile,
    pairedAt: Date.now(),
  } satisfies StoredPairLink);
  attachUserDocListener(accountUid, anonUid, true, profile || null);
}

/**
 * A code saved by an earlier page load. Android often reloads the app's page while the user is in
 * Chrome approving it, so before discarding it check whether it was approved meanwhile (then finish
 * signing in) or is still waiting (then keep polling until it is approved or expires).
 */
async function cleanupAbandonedPendingPair(anonUid: string) {
  const stored = readJson<StoredPendingPair>(PENDING_PAIR_KEY);
  if (!stored || !stored.code || stored.anonUid !== anonUid) return;
  if (stored.code === activePendingPairCode) return;
  const ref = doc(getFirebaseDb(), 'pairs', stored.code);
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
      completePairing(d.uid, anonUid, d);
      await finish();
      return;
    }
    if (!d && i > 0) { await finish(); return; }
    if (d && isPairExpired(Number(d.createdAt || 0), Number(d.expiresAt || 0))) { await finish(); return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  await finish();
}

const pairingManager = createPairingManager({
  ensureAnonUid: async () => {
    const auth = getFirebaseAuth();
    let user = auth.currentUser;
    if (!user || !user.isAnonymous) {
      if (user && !user.isAnonymous) throw new Error('Already signed in');
      logSignInStep('anonymous sign-in…');
      const cred = await stepTimeout(signInAnonymously(auth), 'anonymous', 20000);
      user = cred.user;
    }
    logSignInStep('anonymous ok');
    void cleanupAbandonedPendingPair(user.uid);
    return user.uid;
  },
  getDeviceMeta: detectDeviceMeta,
  docExists: async (code) => {
    const snap = await getDoc(doc(getFirebaseDb(), 'pairs', code));
    return snap.exists();
  },
  readDoc: async (code) => {
    const ref = doc(getFirebaseDb(), 'pairs', code);
    try {
      const snap = await getDocFromServer(ref);
      return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    } catch {
      const snap = await getDoc(ref);
      return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    }
  },
  createDoc: async (code, payload) => {
    await setDoc(doc(getFirebaseDb(), 'pairs', code), payload);
  },
  deleteDoc: async (code) => {
    await deleteDoc(doc(getFirebaseDb(), 'pairs', code));
  },
  subscribe: (code, onData, onError) =>
    onSnapshot(
      doc(getFirebaseDb(), 'pairs', code),
      (snap) => onData(snap.exists() ? (snap.data() as Record<string, unknown>) : null),
      (err) => onError(err),
    ),
  onPendingCodeChanged: (pending) => {
    if (pending) {
      activePendingPairCode = pending.code;
      writeJson(PENDING_PAIR_KEY, pending satisfies StoredPendingPair);
      if (!browserFlowActive) bindPairPageHide(true);
    } else {
      activePendingPairCode = null;
      removeKey(PENDING_PAIR_KEY);
      bindPairPageHide(false);
    }
  },
  onBeforePaired: (_code, accountUid, anonUid, rawDoc) => completePairing(accountUid, anonUid, rawDoc),

});

/** Cancels any active or in-flight pairing session and deletes its `pairs/{code}` document. */
export async function cancelActivePairing(): Promise<void> {
  await pairingManager.cancelActive();
  const stored = readJson<StoredPendingPair>(PENDING_PAIR_KEY);
  const curUid = fbAuth?.currentUser?.uid;
  if (stored?.code && curUid && stored.anonUid === curUid) {
    removeKey(PENDING_PAIR_KEY);
    activePendingPairCode = null;
    bindPairPageHide(false);
    try {
      await deleteDoc(doc(getFirebaseDb(), 'pairs', stored.code));
    } catch { /* ignore */ }
  }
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
  return pairingManager.start({
    onPaired: (accountUid) => callbacks.onPaired?.(accountUid),
    onExpired: callbacks.onExpired,
    onError: callbacks.onError,
  });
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

  // Ensure any in-flight first-login user doc initialization completes first so it cannot overwrite `devices`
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
  void pairingManager.cancelActive();
  bindPairPageHide(false);
  stopUserDocListener();
  if (authUnsub) { authUnsub(); authUnsub = null; }
  authStarted = false;
}
