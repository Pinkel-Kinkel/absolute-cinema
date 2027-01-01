import test from 'node:test';
import assert from 'node:assert/strict';
import { addStall, stallsTooOften, steadierCopy, type Stall } from '../src/lib/stalls.ts';

const run = (gaps: [number, number][]) => gaps.reduce<Stall[]>((l, [from, ms]) => addStall(l, { from, to: from + ms }), []);
test('a copy that keeps stopping is found out, a single hiccup is not', () => {
  assert.equal(stallsTooOften(run([[0, 6000]])), false);
  assert.equal(stallsTooOften(run([[0, 5000], [30_000, 5000], [60_000, 5000]])), true);
  assert.equal(stallsTooOften(run([[0, 700], [5000, 900], [9000, 800], [12_000, 600]])), false); // not noticeable
  assert.equal(stallsTooOften(run([[0, 5000], [300_000, 5000], [600_000, 5000]])), false); // far apart
});

const GB = 1024 ** 3;
const s = (n: number, gb: number, seeders: number, quality = 1080, over = {}): any => ({
  name: 'T', title: `Film.2024.${quality}p.BluRay.x264-G${n}`, addon: 'T', url: `http://l/api/torrent/stream/${String(n).repeat(40)}`,
  infoHash: String(n).repeat(40), torrentId: String(n).repeat(40), quality, qualityLabel: quality + 'p', sizeBytes: gb * GB, seeders, audio: 'original', audioLangs: [], ...over,
});
test('the swap goes to a lighter or much better shared copy, never to a heavier or a dead one', () => {
  const cur = s(1, 10, 12);
  const light = s(2, 2.5, 300), heavy = s(3, 14, 15), dead = s(4, 1.5, 0), shared = s(5, 10, 900);
  assert.equal(steadierCopy(cur, [cur, heavy, dead, light], [], [])?.url, light.url);
  assert.equal(steadierCopy(cur, [cur, heavy, shared], [], [])?.url, shared.url);
  assert.equal(steadierCopy(cur, [cur, heavy, dead], [], []), null);
  assert.equal(steadierCopy(cur, [cur, light], [light.url], []), null); // already failed
  assert.equal(steadierCopy(cur, [cur, light], [], [], () => false), null); // a cinema recording stays out
});
