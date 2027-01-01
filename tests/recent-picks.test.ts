import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mixRecent } from '../src/lib/recommend.ts';
const it = (n: number, year: string): any => ({ id: `tt${n}`, type: 'movie', name: `n${n}`, year, released: `${year}-05-01` });
test('recent titles are spread among the picks, once each, never at the very top', () => {
  const old = Array.from({ length: 18 }, (_, i) => it(i + 1, '2010'));
  const out = mixRecent(old, [it(3, '2010'), it(101, '2026'), it(102, '2026')], '2026-01-01');
  assert.deepEqual(out.map((x, i) => (x.year === '2026' ? i : -1)).filter((i) => i >= 0), [4, 10]);
  assert.equal(new Set(out.map((x) => x.id)).size, out.length);
  assert.equal(out[0].id, 'tt1');
});
test('a list that has recent titles already is left alone', () => {
  const list = Array.from({ length: 6 }, (_, i) => it(i + 1, i === 2 ? '2026' : '2010'));
  assert.deepEqual(mixRecent(list, [it(101, '2026')], '2026-01-01'), list);
});
