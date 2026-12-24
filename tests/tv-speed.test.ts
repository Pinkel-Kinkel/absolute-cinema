import test from 'node:test';
import assert from 'node:assert/strict';
import { skipRepeat, tvRowLimit, tvSized, TV_ROW_AHEAD, TV_ROW_FIRST } from '../src/lib/tvRow.ts';
import { flushIdleSaves, idleSave } from '../src/lib/idleSave.ts';
import { quietDelay, QUIET_MS } from '../src/lib/remoteQuiet.ts';
import { HERO_KEEP_MS, readHero, writeHero } from '../src/lib/heroCache.ts';
import { canAskDirectly } from '../src/lib/directHosts.ts';
import { canonicalStringify, stripUndefined } from '../src/api/accountSyncCore.ts';
import { rowsAhead } from '../src/lib/decodeAhead.ts';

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

test('the banner opens with saved films: kept for a visit when recent, only a stand-in when older, dropped after a week', () => {
  const film = { id: 'x', type: 'movie', name: 'X' } as any;
  writeHero('empty', [[]], 1000);
  assert.equal(readHero('empty', 1000), null);
  writeHero('home', [[film]], 1000);
  assert.deepEqual(readHero('home', 1000 + HERO_KEEP_MS - 1), { lists: [[film]], keep: true });
  assert.equal(readHero('home', 1000 + HERO_KEEP_MS)?.keep, false);
  assert.equal(readHero('home', 1000 + 8 * 86400_000), null);
  assert.equal(readHero('another profile', 1000), null);
});

test('only plain reads from services that allow web pages skip the native bridge', () => {
  assert.equal(canAskDirectly('https://api.themoviedb.org/3/movie/278?api_key=x'), true);
  assert.equal(canAskDirectly('https://api.themoviedb.org/3/movie/278', 'POST'), false);
  assert.equal(canAskDirectly('http://api.themoviedb.org/3'), false);
  assert.equal(canAskDirectly('https://api.real-debrid.com/rest/1.0/user'), false);
  assert.equal(canAskDirectly('https://api.themoviedb.org.evil.test/3'), false);
  assert.equal(canAskDirectly('not a url'), false);
});

test('the sync comparison gives the same text with and without cleaning undefined values first', () => {
  const v = { b: [1, undefined, null, NaN, { z: undefined, a: 'א"' }], a: { y: undefined, x: Infinity }, c: undefined, d: [], e: {}, f: '' };
  assert.equal(canonicalStringify(v), canonicalStringify(stripUndefined(v)));
  assert.equal(canonicalStringify(v), '{"a":{"x":0},"b":[1,null,0,{"a":"א\\""}],"d":[],"e":{},"f":""}');
});

test('TV pictures are asked for at the size they are drawn, once, and only through the image proxy', () => {
  const p = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/a.jpg&output=webp';
  assert.equal(tvSized(p, 230), p + '&w=230');
  assert.equal(tvSized(p + '&w=230', 430), p + '&w=230');
  assert.equal(tvSized('https://images.metahub.space/poster/medium/tt1/img', 230), 'https://images.metahub.space/poster/medium/tt1/img');
  assert.equal(tvSized('https://wsrv.nl/?url=image.tmdb.org/t/p/w342/a.svg', 230), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/a.svg');
  assert.equal(tvSized(undefined, 230), undefined);
});

test('pictures are prepared for the rows right after the current one, and for the first rows from the banner', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(rowsAhead(rows, null), ['a', 'b', 'c']);
  assert.deepEqual(rowsAhead(rows, 'b'), ['c', 'd', 'e']);
  assert.deepEqual(rowsAhead(rows, 'e'), []);
});
