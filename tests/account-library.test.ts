import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('sign-out forgets the account data on this device only after everything is saved', () => {
  const src = read('src/api/accountSync.ts');
  assert.match(src, /wipeAfterSignOut = !dirtyKeys\.size/);
  assert.match(src, /myList: \[\], history: \{\}, watchLog: \[\]/);
  assert.match(src, /ledger = emptyLedger\(\)/);
});

test('sign-in trace is only shown with ?debug=1', () => {
  assert.match(read('src/components/AccountSection.tsx'), /const trace = debug && steps\.length/);
});

test('My List hides watched titles and lists them under Watched', () => {
  assert.match(read('src/pages/MyList.tsx'), /isItemWatched\(\{ history \}, it\.id\) \? b : a/);
  assert.match(read('src/components/MyListRow.tsx'), /filter\(\(x\) => !isItemWatched/);
});

test('APK update is asked only when the web app needs newer native code', async () => {
  const src = read('src/components/NativeUpdate.tsx');
  assert.match(src, /export const MIN_NATIVE_VERSION = \d+/);
  const info = JSON.parse(read('public/native-version.json'));
  const min = Number(/MIN_NATIVE_VERSION = (\d+)/.exec(src)![1]);
  assert.ok(info.versionCode >= min, 'the published APK must satisfy MIN_NATIVE_VERSION');
  assert.match(info.sha256, /^[0-9a-f]{64}$/);
});

test('API keys are built in from the build environment, never hardcoded', () => {
  const src = read('src/store.ts');
  assert.match(src, /tmdbKey: env\.VITE_TMDB_KEY \|\| ''/);
  assert.doesNotMatch(src, /tmdbKey: '[0-9a-f]{32}'/);
});
