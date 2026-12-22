import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, matchPercent, tasteScore } from '../src/lib/recommend.ts';
import { mergeTaste, titlesMissingTaste } from '../src/lib/tasteFill.ts';
import type { AppState, Item } from '../src/types.ts';

const mk = (id: string, genres: string[], cast: string[] = [], extra: Partial<Item> = {}): Item =>
  ({ id, imdbId: id, type: 'movie', name: id, genres, cast, year: '2010', originalLanguage: 'en', imdbRating: 7.5, ...extra });

function state(liked: Item[], disliked: Item[] = []): AppState {
  const items: Record<string, Item> = {};
  const ratings: Record<string, number> = {};
  for (const it of liked) { items[it.id] = it; ratings[it.id] = 2; }
  for (const it of disliked) { items[it.id] = it; ratings[it.id] = -1; }
  return { items, ratings, history: {}, myList: [] } as unknown as AppState;
}

test('a title close to what you loved scores higher than a popular title unlike it', () => {
  const liked = [1, 2, 3, 4].map((i) => mk('tt' + i, ['Animation', 'Fantasy'], ['Voice A', 'Voice B'], { anime: true, originalLanguage: 'ja' }));
  const p = buildProfile(state(liked));
  const near = mk('tt10', ['Animation', 'Adventure'], ['Voice A'], { anime: true, originalLanguage: 'ja' });
  const far = mk('tt11', ['Drama', 'Romance'], ['Someone Else'], { imdbRating: 8.4 });
  assert.ok(tasteScore(p, near) > tasteScore(p, far));
  assert.ok(matchPercent(p, near)! > matchPercent(p, far)! + 10);
});

test('dislikes pull similar titles down', () => {
  const liked = [mk('tt1', ['Comedy']), mk('tt2', ['Comedy'])];
  const disliked = [1, 2, 3].map((i) => mk('tt9' + i, ['Horror'], ['Scream Queen']));
  const p = buildProfile(state(liked, disliked));
  assert.ok(tasteScore(p, mk('tt50', ['Horror'], ['Scream Queen'])) < 0);
});

test('shared common genres alone (Drama) count less than a rarer shared genre', () => {
  const p = buildProfile(state([mk('tt1', ['Drama', 'War']), mk('tt2', ['Drama', 'War'])]));
  assert.ok(tasteScore(p, mk('tt3', ['War'])) > tasteScore(p, mk('tt4', ['Drama'])));
});

test('no genres, too few signals or a disliked title: no percentage', () => {
  const p = buildProfile(state([mk('tt1', ['Drama']), mk('tt2', ['Drama'])], [mk('tt3', ['Drama'])]));
  assert.equal(matchPercent(p, mk('tt5', [])), null);
  assert.equal(matchPercent(p, mk('tt3', ['Drama'])), null);
  assert.equal(matchPercent(buildProfile(state([mk('tt1', ['Drama'])])), mk('tt5', ['Drama'])), null);
});

test('percentages stay within 40-98', () => {
  const p = buildProfile(state([1, 2, 3].map((i) => mk('tt' + i, ['Sci-Fi'], ['Star']))));
  for (const it of [mk('tt7', ['Sci-Fi'], ['Star'], { imdbRating: 9.5 }), mk('tt8', ['Documentary'], [], { imdbRating: 2 })]) {
    const m = matchPercent(p, it)!;
    assert.ok(m >= 40 && m <= 98, String(m));
  }
});

test('taste fill finds signal titles without genres and never overwrites known data', () => {
  const s = state([mk('tt1', []), mk('tt2', ['Drama'])]);
  assert.deepEqual(titlesMissingTaste(s).map((x) => x.imdb), ['tt1']);
  assert.deepEqual(titlesMissingTaste(s, new Set(['tt1'])), []);
  const merged = mergeTaste(mk('tt2', ['Drama'], ['Kept']), { genres: ['Comedy'], cast: ['New'], director: ['D'] });
  assert.deepEqual(merged.genres, ['Drama']);
  assert.deepEqual(merged.cast, ['Kept']);
  assert.deepEqual(merged.director, ['D']);
});

test('a new profile gets a real spread of percentages, not 40% on everything', () => {
  const p = buildProfile(state([mk('tt1', ['Sci-Fi', 'Action'], ['A']), mk('tt2', ['Sci-Fi', 'Thriller'], ['B']), mk('tt3', ['Adventure', 'Sci-Fi'], ['C'])]));
  const near = matchPercent(p, mk('tt7', ['Sci-Fi', 'Action']))!, far = matchPercent(p, mk('tt8', ['Romance', 'Music']))!;
  assert.ok(near >= 75, String(near));
  assert.ok(near - far >= 20, `${near} ${far}`);
});
