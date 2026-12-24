// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@capacitor/core') {
      return {
        url: 'data:text/javascript,export const Capacitor={isNativePlatform:()=>false,isPluginAvailable:()=>false};export function registerPlugin(){return {};}',
        shortCircuit: true,
      };
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { cuesToVtt, unloadWebVideo, nativeErrorPositionSec } = await import('../src/lib/nativePlayer.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

test('cuesToVtt handles malformed cues, non-finite timestamps, NUL bytes, and arrow escaping', () => {
  const vtt = cuesToVtt([
    { s: Number.NaN, e: 5, t: 'bad start' },
    { s: 1, e: Number.POSITIVE_INFINITY, t: 'bad end' },
    { s: 5, e: 4, t: 'inverted' },
    { s: -10, e: -2, t: 'negative' },
    { s: 1, e: 3, t: '   ' },
    { s: 1, e: 3, t: null as any },
    { s: 1.5, e: 4.25, t: 'Hello -->\0\r\nWorld' },
  ], 0);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt, /00:00:01\.500 --> 00:00:04\.250\nHello →\nWorld/);
  assert.doesNotMatch(vtt, /bad start|bad end|inverted|negative/);
  assert.equal(vtt.includes('\0'), false);
});

test('unloadWebVideo pauses, removes src attribute, and calls load() in order without throwing', () => {
  const calls: string[] = [];
  unloadWebVideo({
    pause: () => calls.push('pause'),
    removeAttribute: (attr: string) => calls.push(`remove:${attr}`),
    load: () => calls.push('load'),
  });
  assert.deepEqual(calls, ['pause', 'remove:src', 'load']);

  // Must never throw on null or failing methods
  assert.doesNotThrow(() => unloadWebVideo(null));
  assert.doesNotThrow(() => unloadWebVideo({
    pause: () => { throw new Error('pause fail'); },
    removeAttribute: () => { throw new Error('attr fail'); },
    load: () => { throw new Error('load fail'); },
  }));
});

test('nativeErrorPositionSec extracts positionMs when valid and falls back safely', () => {
  assert.equal(nativeErrorPositionSec({ data: { positionMs: 125500 } }, 10), 125.5);
  assert.equal(nativeErrorPositionSec({ data: { positionMs: 0 } }, 42), 42);
  assert.equal(nativeErrorPositionSec({ data: { positionMs: Number.NaN } }, 42), 42);
  assert.equal(nativeErrorPositionSec(new Error('failed'), 17.5), 17.5);
  assert.equal(nativeErrorPositionSec(null, -5), 0);
});

test('NativePlayerActivity enforces byte-capped LoadControl, no back buffer, and safe trimMemory', () => {
  const java = read('android/app/src/main/java/app/cinema/player/NativePlayerActivity.java');
  assert.doesNotMatch(java, /setPrioritizeTimeOverSizeThresholds\s*\(\s*true\s*\)/);
  assert.doesNotMatch(java, /setBufferDurationsMs\s*\(\s*30000\s*,\s*120000/);
  assert.match(java, /getMemoryClass\s*\(\s*\)/);
  assert.match(java, /setTargetBufferBytes\s*\(/);
  assert.match(java, /setPrioritizeTimeOverSizeThresholds\s*\(\s*false\s*\)/);
  assert.match(java, /setBackBuffer\s*\(\s*0\s*,\s*false\s*\)/);
  assert.match(java, /setBufferDurationsMs\s*\(\s*15000\s*,\s*50000\s*,/);
  assert.match(java, /public void onTrimMemory\s*\(\s*int level\s*\)/);
  assert.match(java, /public void onLowMemory\s*\(\s*\)/);
  assert.match(java, /alloc\.trim\s*\(\s*\)/);
});

test('NativePlayerActivity fails fast on 403/404/codec errors, caps network retries, and wraps risky spots', () => {
  const java = read('android/app/src/main/java/app/cinema/player/NativePlayerActivity.java');
  assert.match(java, /MAX_IO_RETRIES\s*=\s*3/);
  assert.match(java, /InvalidResponseCodeException/);
  assert.match(java, /isRetryableNetworkError\s*\(/);
  assert.match(java, /extractHttpStatusCode\s*\(/);
  assert.match(java, /sanitizeVtt\s*\(/);
  assert.match(java, /installUncaughtExceptionHandler\s*\(/);
  assert.match(java, /failAndFinish\s*\(/);
  assert.match(java, /אין רצועות שמע זמינות/);
  assert.match(java, /handler\.removeCallbacksAndMessages\s*\(\s*null\s*\)/);
});

test('CinemaNativePlugin guarantees single-settlement playVideo calls and safe concurrency', () => {
  const plugin = read('android/app/src/main/java/app/cinema/player/plugin/CinemaNativePlugin.java');
  assert.match(plugin, /activePlaySession\.compareAndSet\s*\(\s*null\s*,\s*session\s*\)/);
  assert.match(plugin, /call\.reject\s*\(\s*"native_player_busy"\s*\)/);
  assert.match(plugin, /session\.settled\.compareAndSet\s*\(\s*false\s*,\s*true\s*\)/);
  assert.match(plugin, /NativePlayerActivity\.isSessionActive\s*\(/);
  assert.match(plugin, /native_player_destroyed/);
});

test('Player.tsx unloads web video on native handoff and restores on native failure', () => {
  const player = read('src/pages/Player.tsx');
  assert.match(player, /unloadWebVideo\s*\(\s*el\s*\)/);
  assert.match(player, /webSourceAbortRef\.current\?\.abort\s*\(\s*\)/);
  assert.match(player, /hlsRef\.current\?\.destroy\s*\(\s*\)/);
  assert.match(player, /nativeErrorPositionSec\s*\(\s*err\s*,\s*nativeLastPosRef\.current\s*\)/);
  assert.match(player, /if \(nativeModeRef\.current === 'on'\) return;/);
});

test('AndroidManifest, build.gradle, and capacitor.config.json match 2.2 / largeHeap / quiet logging', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /android:largeHeap="true"/);

  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /versionCode\s+13/);
  assert.match(gradle, /versionName\s+"2\.2"/);

  const cap = JSON.parse(read('capacitor.config.json'));
  assert.equal(cap.loggingBehavior, 'none');
  assert.equal(cap.android?.loggingBehavior, 'none');
  assert.equal(cap.server?.url, 'https://pinkel-kinkel.github.io/absolute-cinema/');
});
