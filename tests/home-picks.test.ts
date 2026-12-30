import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshOnly, spotlightLists } from '../src/lib/spotlight.ts';
import { onlyInCinemas, lockedPlayText } from '../src/lib/release.ts';
import { matchPercent, buildProfile, recommend, setTasteEvidence } from '../src/lib/recommend.ts';

const NOW = new Date('2026-12-30T12:00:00Z');
const f = (id: string, year: string, extra: any = {}): any => ({ id, type: 'movie', name: id, year, background: 'b', ...extra });

test('the banner never opens with old films, whatever catalog was chosen', () => {
  const lists = spotlightLists({ chosen: [[f('old1', '1942'), f('old2', '1946'), f('n0', '2026')]], popular: [f('n1', '2026'), f('n2', '2025')], picks: [f('p1', '2022'), f('p2', '1957')], now: NOW });
  assert.deepEqual(lists.map((l) => l.map((x) => x.id).join()), ['n1,n2', 'p1']);
});
test('recent chosen catalogs keep their turn, picks come second, watched titles are skipped', () => {
  const lists = spotlightLists({ chosen: [[f('a', '2026'), f('b', '2026')], [f('c', '2025'), f('d', '2026'), f('s', '2026')]], popular: [f('n', '2026')], picks: [f('p', '2020')], skip: (x) => x.id === 's', now: NOW });
  assert.deepEqual(lists.map((l) => l.map((x) => x.id).join()), ['a,b', 'p', 'c,d', 'n']);
});
test('a running series counts by its last year', () => {
  assert.equal(freshOnly([f('r', '2019–'), f('e', '2010-2014'), f('l', '2019-2026')], 2, NOW).map((x) => x.id).join(), 'r,l');
});
test('one cinema rule for every screen', () => {
  assert.equal(onlyInCinemas('2026-12-20', undefined, null, NOW), true);
  assert.equal(onlyInCinemas('2026-12-20', '2026-12-25', null, NOW), false);
  assert.equal(onlyInCinemas('2026-11-25', undefined, null, NOW), true);
  assert.equal(onlyInCinemas('2026-11-25', undefined, { blocked: false }, NOW), false);
  assert.equal(onlyInCinemas('2026-10-20', undefined, { blocked: true }, NOW), true);
  assert.equal(onlyInCinemas('2026-10-20', undefined, null, NOW), false);
  assert.equal(onlyInCinemas('2027-01-20', undefined, null, NOW), false);
  assert.match(lockedPlayText('2026-11-25', 'en', NOW, undefined, null)!, /In cinemas now/);
});
test('Top Picks: titles the viewer\'s own films lead to come before all-time lists; genres alone never read as a sure match', () => {
  const items = Object.fromEntries(['x', 'y', 'z', 'w'].map((id) => [id, { id, type: 'movie', name: id, year: '2015', genres: ['Sci-Fi', 'Adventure'] }]));
  const p = buildProfile({ items, history: {}, myList: [], ratings: { x: 2, y: 2, z: 1, w: 2 } } as any);
  const known = { type: 'movie', genres: ['Sci-Fi', 'Adventure'], votes: 20000, votesSource: 'tmdb' as const, released: '2014-01-01', year: '2014' };
  const top = { ...known, id: 'top', name: 'top', tmdbRating: 9 } as any, own = { ...known, id: 'own', name: 'own', tmdbRating: 6.8, votes: 3000 } as any;
  assert.deepEqual(recommend(p, [top, own], 5, { co: new Map([['own', { score: 1, hits: 1 }]]), tasteFirst: true, now: NOW }).map((x) => x.id), ['own', 'top']);
  setTasteEvidence(new Map());
  assert.ok(matchPercent(p, top)! <= 88);
  setTasteEvidence(new Map([['top', 3]]));
  assert.ok(matchPercent(p, top)! > 88);
  setTasteEvidence(new Map());
});
