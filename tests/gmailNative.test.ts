// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
import { GoogleAuthProvider } from 'firebase/auth';
import {
  canUseGooglePopup,
  canUseGoogleSignIn,
  executeNativeGoogleSignIn,
  executeNativeSignOut,
  getSignInUiCapabilities,
  isCapacitorNative,
  isGoogleSignInCancelled,
  isNativeFirebaseAuthAvailable,
  resolveSignInUiCapabilities,
  type NativeFirebaseAuthLike,
} from '../src/api/firebase.ts';

test('resolveSignInUiCapabilities: phone shows ONLY Gmail (no code), TV shows Gmail first + small secondary code, desktop keeps both', () => {
  // 1) Android phone Capacitor app with native plugin
  const androidPhoneNative = resolveSignInUiCapabilities({
    isTv: false,
    isCapacitorNative: true,
    isNativePluginAvailable: true,
    isEmbeddedWebView: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A; wv) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  });
  assert.deepEqual(androidPhoneNative, {
    surface: 'phone',
    canGoogle: true,
    useNativeGoogle: true,
    showCodeOption: false,
    codeIsSecondary: false,
  });

  // 2) Mobile web browser on phone (Chrome Android / Safari iPhone)
  const mobileWeb = resolveSignInUiCapabilities({
    isTv: false,
    isCapacitorNative: false,
    isNativePluginAvailable: false,
    isEmbeddedWebView: false,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  });
  assert.deepEqual(mobileWeb, {
    surface: 'phone',
    canGoogle: true,
    useNativeGoogle: false,
    showCodeOption: false,
    codeIsSecondary: false,
  });

  // 3) Android TV Capacitor app with native plugin -> Gmail primary, code small secondary
  const androidTvNative = resolveSignInUiCapabilities({
    isTv: true,
    isCapacitorNative: true,
    isNativePluginAvailable: true,
    isEmbeddedWebView: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 12; Android TV Build/STT1; wv) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
  });
  assert.deepEqual(androidTvNative, {
    surface: 'tv',
    canGoogle: true,
    useNativeGoogle: true,
    showCodeOption: true,
    codeIsSecondary: true,
  });

  // 4) TV mode in browser (marquee-tv=1 / ?tv) -> Gmail primary, code small secondary
  const tvBrowser = resolveSignInUiCapabilities({
    isTv: true,
    isCapacitorNative: false,
    isNativePluginAvailable: false,
    isEmbeddedWebView: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
  });
  assert.deepEqual(tvBrowser, {
    surface: 'tv',
    canGoogle: true,
    useNativeGoogle: false,
    showCodeOption: true,
    codeIsSecondary: true,
  });

  // 5) PC desktop app / desktop browser
  const desktop = resolveSignInUiCapabilities({
    isTv: false,
    isCapacitorNative: false,
    isNativePluginAvailable: false,
    isEmbeddedWebView: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/126.0',
  });
  assert.deepEqual(desktop, {
    surface: 'desktop',
    canGoogle: true,
    useNativeGoogle: false,
    showCodeOption: true,
    codeIsSecondary: false,
  });

  // 6) Old Android APK without native plugin falls back gracefully to code pairing
  const oldPhoneApk = resolveSignInUiCapabilities({
    isTv: false,
    isCapacitorNative: true,
    isNativePluginAvailable: false,
    isEmbeddedWebView: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
  });
  assert.deepEqual(oldPhoneApk, {
    surface: 'phone',
    canGoogle: false,
    useNativeGoogle: false,
    showCodeOption: true,
    codeIsSecondary: false,
  });

  const oldTvApk = resolveSignInUiCapabilities({
    isTv: true,
    isCapacitorNative: true,
    isNativePluginAvailable: false,
    isEmbeddedWebView: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 12; Chromecast; wv) AppleWebKit/537.36',
  });
  assert.deepEqual(oldTvApk, {
    surface: 'tv',
    canGoogle: false,
    useNativeGoogle: false,
    showCodeOption: true,
    codeIsSecondary: false,
  });
});

test('executeNativeGoogleSignIn exchanges native idToken into Firebase web SDK credential', async () => {
  const events: string[] = [];
  let receivedOptions: { skipNativeAuth?: boolean } | undefined;
  let receivedSignInIdToken: string | undefined;

  const mockPlugin: NativeFirebaseAuthLike = {
    signInWithGoogle: async (opts) => {
      receivedOptions = opts;
      events.push('native:signIn');
      return { credential: { idToken: 'fake-google-id-token-123', accessToken: 'fake-access' } };
    },
    signOut: async () => {
      events.push('native:signOut');
    },
  };

  const user = await executeNativeGoogleSignIn({
    loadPlugin: async () => mockPlugin,
    createCredential: (idToken) => {
      events.push('web:credential');
      return GoogleAuthProvider.credential(idToken);
    },
    signInWithCred: async (cred) => {
      events.push('web:signInWithCredential');
      receivedSignInIdToken = cred.idToken;
      return { user: { uid: 'uid_google_1', email: 'user@gmail.com' } };
    },
    onBeforeWebSignIn: () => {
      events.push('markSessionStart');
    },
  });

  assert.deepEqual(user, { uid: 'uid_google_1', email: 'user@gmail.com' });
  assert.deepEqual(receivedOptions, { skipNativeAuth: true });
  assert.equal(receivedSignInIdToken, 'fake-google-id-token-123');
  assert.deepEqual(events, [
    'native:signIn',
    'markSessionStart',
    'web:credential',
    'web:signInWithCredential',
  ]);
});

test('executeNativeGoogleSignIn rejects cleanly when plugin missing, idToken missing, or user cancels', async () => {
  let calledWeb = false;
  await assert.rejects(
    () =>
      executeNativeGoogleSignIn({
        loadPlugin: async () => null,
        createCredential: (idToken) => GoogleAuthProvider.credential(idToken),
        signInWithCred: async () => { calledWeb = true; return { user: {} }; },
        onBeforeWebSignIn: () => { calledWeb = true; },
      }),
    (err: any) => err?.code === 'auth/native-plugin-unavailable',
  );
  assert.equal(calledWeb, false);

  await assert.rejects(
    () =>
      executeNativeGoogleSignIn({
        loadPlugin: async () => ({
          signInWithGoogle: async () => ({ credential: { idToken: '   ' } }),
          signOut: async () => {},
        }),
        createCredential: (idToken) => GoogleAuthProvider.credential(idToken),
        signInWithCred: async () => { calledWeb = true; return { user: {} }; },
        onBeforeWebSignIn: () => { calledWeb = true; },
      }),
    (err: any) => err?.code === 'auth/missing-id-token',
  );
  assert.equal(calledWeb, false);

  await assert.rejects(
    () =>
      executeNativeGoogleSignIn({
        loadPlugin: async () => ({
          signInWithGoogle: async () => { throw new Error('12501: '); },
          signOut: async () => {},
        }),
        createCredential: (idToken) => GoogleAuthProvider.credential(idToken),
        signInWithCred: async () => { calledWeb = true; return { user: {} }; },
        onBeforeWebSignIn: () => { calledWeb = true; },
      }),
    (err: any) => isGoogleSignInCancelled(err),
  );
  assert.equal(calledWeb, false);
});

test('executeNativeSignOut skips loading plugin on web/PC and calls plugin.signOut safely on native', async () => {
  let loadCount = 0;
  let signOutCount = 0;

  // Web/PC: must never attempt to load native plugin
  await executeNativeSignOut(false, async () => {
    loadCount += 1;
    return null;
  });
  assert.equal(loadCount, 0);

  // Native with working plugin
  await executeNativeSignOut(true, async () => {
    loadCount += 1;
    return {
      signInWithGoogle: async () => ({}),
      signOut: async () => { signOutCount += 1; },
    };
  });
  assert.equal(loadCount, 1);
  assert.equal(signOutCount, 1);

  // Native where plugin signOut throws -> swallowed cleanly
  await executeNativeSignOut(true, async () => ({
    signInWithGoogle: async () => ({}),
    signOut: async () => { throw new Error('native boom'); },
  }));
});

test('isGoogleSignInCancelled distinguishes user cancellation from real auth errors', () => {
  assert.equal(isGoogleSignInCancelled({ code: 'auth/popup-closed-by-user' }), true);
  assert.equal(isGoogleSignInCancelled({ code: 'auth/cancelled-popup-request' }), true);
  assert.equal(isGoogleSignInCancelled({ message: '12501: ' }), true);
  assert.equal(isGoogleSignInCancelled({ message: '12501: SIGN_IN_CANCELLED' }), true);
  assert.equal(isGoogleSignInCancelled({ message: '16: ' }), true);
  assert.equal(isGoogleSignInCancelled({ message: 'The user canceled the sign-in flow.' }), true);
  assert.equal(isGoogleSignInCancelled({ code: 'SIGN_IN_CANCELLED' }), true);

  assert.equal(isGoogleSignInCancelled({ message: '10: ' }), false);
  assert.equal(isGoogleSignInCancelled({ message: '12500: ' }), false);
  assert.equal(isGoogleSignInCancelled({ message: '7: NETWORK_ERROR' }), false);
  assert.equal(isGoogleSignInCancelled({ code: 'auth/popup-blocked' }), false);
  assert.equal(isGoogleSignInCancelled({ code: 'auth/native-plugin-unavailable' }), false);
  assert.equal(isGoogleSignInCancelled({ code: 'auth/missing-id-token' }), false);
  assert.equal(isGoogleSignInCancelled(null), false);
});

test('runtime platform probes work with mocked Capacitor native phone and TV globals', () => {
  const g = globalThis as any;
  const hadWin = 'window' in g;
  const origWin = g.window;
  const hadLoc = 'location' in g;
  const origLoc = g.location;
  const hadLs = 'localStorage' in g;
  const origLs = g.localStorage;
  const origNavDesc = Object.getOwnPropertyDescriptor(g, 'navigator');

  const setNavUa = (ua: string) => {
    Object.defineProperty(g, 'navigator', { value: { userAgent: ua }, configurable: true, writable: true });
  };
  const makeStorage = (init: Record<string, string> = {}) => {
    const map = new Map(Object.entries(init));
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
    };
  };

  try {
    // Default Node environment: non-native, plugin unavailable
    assert.equal(isCapacitorNative(), false);
    assert.equal(isNativeFirebaseAuthAvailable(), false);

    // Mock Android Phone Capacitor APK with FirebaseAuthentication plugin
    g.location = { search: '', hostname: 'pinkel-kinkel.github.io', href: 'https://pinkel-kinkel.github.io/marquee/' };
    g.localStorage = makeStorage();
    setNavUa('Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36');
    g.window = {
      Capacitor: {
        isNativePlatform: () => true,
        isPluginAvailable: (name: string) => name === 'FirebaseAuthentication',
      },
    };

    assert.equal(isCapacitorNative(), true);
    assert.equal(isNativeFirebaseAuthAvailable(), true);
    assert.equal(canUseGoogleSignIn(), true);
    assert.equal(canUseGooglePopup(), true);
    const phoneCap = getSignInUiCapabilities();
    assert.equal(phoneCap.surface, 'phone');
    assert.equal(phoneCap.canGoogle, true);
    assert.equal(phoneCap.useNativeGoogle, true);
    assert.equal(phoneCap.showCodeOption, false);

    // Mock Android TV via marquee-tv=1 in localStorage
    g.localStorage = makeStorage({ 'marquee-tv': '1' });
    const tvCap = getSignInUiCapabilities();
    assert.equal(tvCap.surface, 'tv');
    assert.equal(tvCap.canGoogle, true);
    assert.equal(tvCap.useNativeGoogle, true);
    assert.equal(tvCap.showCodeOption, true);
    assert.equal(tvCap.codeIsSecondary, true);
  } finally {
    if (hadWin) g.window = origWin; else delete g.window;
    if (hadLoc) g.location = origLoc; else delete g.location;
    if (hadLs) g.localStorage = origLs; else delete g.localStorage;
    if (origNavDesc) Object.defineProperty(g, 'navigator', origNavDesc);
    else delete g.navigator;
  }
});

test('source guard: dynamic plugin import only, no console logs, and i18n/UI wiring intact', () => {
  const fbSrc = readFileSync(new URL('../src/api/firebase.ts', import.meta.url), 'utf8');
  const secSrc = readFileSync(new URL('../src/components/AccountSection.tsx', import.meta.url), 'utf8');
  const promptSrc = readFileSync(new URL('../src/components/AccountPrompt.tsx', import.meta.url), 'utf8');
  const i18nSrc = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');

  // Must not statically import the Capacitor plugin (would break web/PC builds if absent)
  assert.equal(/^\s*import\s+.*['"]@capacitor-firebase\/authentication['"]/m.test(fbSrc), false);
  assert.match(fbSrc, /import\(['"]@capacitor-firebase\/authentication['"]\)/);
  assert.match(fbSrc, /isPluginAvailable\?\.\(['"]FirebaseAuthentication['"]\)/);
  assert.match(fbSrc, /signInWithCredential\(/);
  assert.match(fbSrc, /GoogleAuthProvider\.credential\(/);
  assert.equal(/\bconsole\.(log|info|debug|warn|error)\b/.test(fbSrc), false);

  // UI wiring checks
  assert.match(secSrc, /getSignInUiCapabilities\(/);
  assert.match(secSrc, /accountSignInGmail/);
  assert.match(secSrc, /accountTvCodeFallback/);
  assert.match(secSrc, /isGoogleSignInCancelled\(/);

  assert.match(promptSrc, /getSignInUiCapabilities\(/);
  assert.match(promptSrc, /signInWithGoogleOrBrowser\(/);
  assert.match(promptSrc, /accountSignInGmail/);
  assert.match(promptSrc, /accountTvCodeFallback/);
  assert.match(promptSrc, /isGoogleSignInCancelled\(/);

  // i18n he + en keys present (2 occurrences each: once in he, once in en)
  for (const key of ['accountSignInGmail', 'accountTvCodeFallback', 'accountGmailPromptDesc', 'accountNativeUnavailable']) {
    const matches = i18nSrc.match(new RegExp(`\\b${key}:`, 'g')) || [];
    assert.equal(matches.length, 2, `expected ${key} in both he and en dicts`);
  }
  assert.match(i18nSrc, /accountSignInGmail:\s*'התחבר עם Gmail'/);
  assert.match(i18nSrc, /accountSignInGmail:\s*'Sign in with Gmail'/);
});
