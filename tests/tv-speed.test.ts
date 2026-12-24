import test from 'node:test';
import assert from 'node:assert/strict';
import { skipRepeat, tvRowLimit, TV_ROW_AHEAD, TV_ROW_FIRST } from '../src/lib/tvRow.ts';
import { flushIdleSaves, idleSave } from '../src/lib/idleSave.ts';
import { quietDelay, QUIET_MS } from '../src/lib/remoteQuiet.ts';

test('a TV row draws the first posters, then stays ahead of the remote and never shrinks', () => {
  assert.equal(tvRowLimit(TV_ROW_FIRST, 0, 30), TV_ROW_FIRST);
  assert.equal(tvRowLimit(TV_ROW_FIRST, 9, 30), 10 + TV_ROW_AHEAD);
  assert.equal(tvRowLimit(25, 3, 30), 25);
  assert.equal(tvRowLimit(25, 29, 30), 30);
  assert.equal(tvRowLimit(TV_ROW_FIRST, 0, 4), 4);
  // walking the whole row one press at a time always finds a next poster
  let limit = TV_ROW_FIRST;
  for (let i = 0; i < 29; i++) { limit = tvRowLimit(limit, i, 30); assert.ok(limit > i + 1); }
});

test('single presses always move; a held key skips queued and too-fast repeats', () => {
  assert.equal(skipRepeat({ repeat: false, now: 1000, stamp: 0, lastMoveAt: 999 }), false);
  assert.equal(skipRepeat({ repeat: true, now: 1000, stamp: 990, lastMoveAt: 950 }), true);
  assert.equal(skipRepeat({ repeat: true, now: 1000, stamp: 990, lastMoveAt: 900 }), false);
  assert.equal(skipRepeat({ repeat: true, now: 1000, stamp: 700, lastMoveAt: 500 }), true);
});

test('idle saves write each key once, with its newest value, and survive a full storage', () => {
  const wrote: [string, string][] = [];
  const old = (globalThis as any).localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { setItem: (k: string, v: string) => { if (k === 'full') throw new Error('quota'); wrote.push([k, v]); } } });
  let n = 1;
  idleSave('full', () => 'x');
  idleSave('a', () => String(n));
  idleSave('a', () => String(n));
  n = 2;
  assert.equal(wrote.length, 0);
  flushIdleSaves();
  flushIdleSaves();
  assert.deepEqual(wrote, [['a', '2']]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: old });
});

test('refresh work waits for the remote to rest, but never longer than three seconds', () => {
  assert.equal(quietDelay(1000, -Infinity, 1000), 0);
  assert.equal(quietDelay(1000, 1000, 1000), QUIET_MS);
  assert.equal(quietDelay(1100, 1000, 1000), QUIET_MS - 100);
  assert.equal(quietDelay(3900, 3890, 1000), 100);
  assert.equal(quietDelay(4000, 3999, 1000), 0);
});
