import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, filmSeriesKey, matchPercent, selectSeeds, tasteScore } from '../src/lib/recommend.ts';
const film = (n: number, genres: string[], name = `Film number ${n}a`): any => ({ id: `tt${n}`, imdbId: `tt${n}`, type: 'movie', name, year: '2015', genres, imdbRating: 7 });
const state = (films: any[], ratings: Record<string, number>): any => ({
  items: Object.fromEntries(films.map((f) => [f.id, f])), ratings, myList: [], settings: {},
  history: Object.fromEntries(films.map((f) => [f.id, { item: f, lastVideoId: f.id, position: 0, duration: 6000, finished: true, updatedAt: Date.parse('2026-12-01'), videos: {} }])),
});
const scifi = Array.from({ length: 12 }, (_, i) => film(100 + i, ['Science Fiction', 'Mystery']));
const western = Array.from({ length: 12 }, (_, i) => film(200 + i, ['Western', 'History']));
const a = film(900, ['Science Fiction', 'Mystery']), b = film(901, ['Western', 'History']);

test('what resembles liked titles comes before what resembles titles only watched', () => {
  const p = buildProfile(state([...scifi, ...western], Object.fromEntries(scifi.map((f) => [f.id, 1]))));
  assert.ok(tasteScore(p, a) > tasteScore(p, b) + 0.05);
  assert.ok(matchPercent(p, a)! >= matchPercent(p, b)!);
});
test('a viewer who never rates is still understood from what they watched', () => {
  const p = buildProfile(state([...scifi, ...western], {}));
  assert.ok(Math.abs(tasteScore(p, a) - tasteScore(p, b)) < 1e-9);
  assert.ok(matchPercent(p, a)! > 50);
});
test('seeds: super like, like, a film series kept going with, then films only watched', () => {
  const series = [film(301, ['Fantasy'], 'Harry Potter and the Goblet of Fire'), film(302, ['Fantasy'], 'Harry Potter and the Order of the Phoenix')];
  const one = film(303, ['Drama'], 'Some Other Film');
  const r = Object.fromEntries(scifi.map((f, i) => [f.id, i < 2 ? 2 : 1]));
  const seeds = selectSeeds(state([...scifi, ...series, one], r), { type: 'movie', limit: 40, now: new Date('2027-01-01') });
  assert.deepEqual(seeds.slice(0, 2).map((x) => x.rating), [2, 2]);
  assert.deepEqual(seeds.slice(12).map((x) => x.item.id).sort(), ['tt301', 'tt302', 'tt303']);
  assert.equal(seeds.at(-1)!.item.id, 'tt303');
  assert.ok(seeds[0].sure === 1 && seeds[12].sure > seeds.at(-1)!.sure);
});
test('films of one series share a name', () => {
  const k = (name: string) => filmSeriesKey({ name } as any);
  assert.equal(k('Toy Story 3'), k('Toy Story'));
  assert.equal(k('John Wick: Chapter 4'), k('John Wick'));
  assert.equal(k('The Avengers'), k('Avengers: Endgame'));
  assert.equal(k('Guardians of the Galaxy Vol. 2'), k('Guardians of the Galaxy'));
  assert.notEqual(k('Catch Me If You Can'), k('Inception'));
});
test('My List is part of the picks: unstarted titles only, spread, none twice', async () => {
  const { mixSaved, savedPicks } = await import('../src/lib/recommend.ts');
  const s = state(scifi, {});
  const want = film(500, ['Science Fiction']), soon = { ...film(501, ['Drama']), year: '2099' };
  s.myList = [scifi[0], soon, want, { ...want }, film(502, ['Western'])];
  const mine = savedPicks(buildProfile(s), s);
  assert.deepEqual(mine.map((x) => x.id).sort(), ['tt500', 'tt502']);
  const ranked = [film(601, ['Drama']), film(602, ['Drama']), film(603, ['Drama']), want, film(604, ['Drama'])];
  const out = mixSaved(ranked, mine);
  assert.equal(out[0].id, 'tt601');
  assert.equal(out[1].id, mine[0].id);
  assert.equal(out[4].id, mine[1].id);
  assert.equal(new Set(out.map((x) => x.id)).size, out.length);
});
