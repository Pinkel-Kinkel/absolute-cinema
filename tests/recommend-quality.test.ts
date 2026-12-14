import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, recommend, recommendationEligible, withRecommendationVotes } from '../src/lib/recommend.ts';
import type { AppState, Item } from '../src/types.ts';

const item = (id: string, extra: Partial<Item> = {}): Item => ({
  id, name: id, type: 'movie', genres: ['Drama'], originalLanguage: 'en',
  imdbRating: 8, votes: 50000, votesSource: 'imdb', ...extra,
});
function state(items: Item[] = []): AppState {
  return { history: {}, myList: [], ratings: Object.fromEntries(items.map((it) => [it.id, 1])),
    items: Object.fromEntries(items.map((it) => [it.id, it])) } as unknown as AppState;
}

test('rejects Ruff-and-Tuff-Kanya-like scores even with high popularity', () => {
  const p = buildProfile(state());
  const ruff = item('ruff', { originalLanguage: 'gu', imdbRating: 9.7, votes: 2300, popularity: 1000 });
  assert.deepEqual(recommend(p, [ruff, item('good')]).map((it) => it.id), ['good']);
  assert.equal(recommendationEligible({ ...ruff, votes: 49999 }), false);
  assert.equal(recommendationEligible({ ...ruff, votes: 50000 }), true);
});

test('applies exact provider-specific vote and suspicious-score thresholds', () => {
  assert.equal(recommendationEligible(item('x', { votes: 9999 })), false);
  assert.equal(recommendationEligible(item('x', { votes: 10000 })), true);
  assert.equal(recommendationEligible(item('x', { type: 'series', votes: 5000 })), true);
  assert.equal(recommendationEligible(item('x', { imdbRating: 8.5, votes: 49999 })), false);
  const tmdb = item('x', { votesSource: 'tmdb', tmdbRating: 8, imdbRating: 9.9 });
  assert.equal(recommendationEligible({ ...tmdb, votes: 799 }), false);
  assert.equal(recommendationEligible({ ...tmdb, votes: 800 }), true);
  assert.equal(recommendationEligible({ ...tmdb, votes: 3999, tmdbRating: 8.8 }), false);
  assert.equal(recommendationEligible({ ...tmdb, votes: 4000, tmdbRating: 8.8 }), true);
});

test('Indian regional films rated by a few thousand people are never recommended', () => {
  const telugu = item('te', { originalLanguage: 'te', imdbRating: 8.1, votes: 2000 });
  assert.equal(recommendationEligible(telugu), false);
  assert.equal(recommendationEligible({ ...telugu, votes: 29999 }), false);
  assert.equal(recommendationEligible({ ...telugu, votes: 30000 }), true);
  const tmdbHindi = item('hi', { originalLanguage: 'hi', votesSource: 'tmdb', tmdbRating: 7.9, votes: 400 });
  assert.equal(recommendationEligible(tmdbHindi), false);
  assert.equal(recommendationEligible({ ...tmdbHindi, votes: 2000 }), true);
  assert.equal(recommendationEligible(item('hi', { originalLanguage: 'hi', votes: undefined, popularity: 500 })), false);
});

test('unknown votes need finite decent popularity; known zero cannot use popularity', () => {
  for (const popularity of [undefined, 0, 29.9, NaN, Infinity]) {
    assert.equal(recommendationEligible(item('x', { votes: undefined, popularity })), false);
  }
  assert.equal(recommendationEligible(item('x', { votes: undefined, popularity: 30 })), true);
  assert.equal(recommendationEligible(item('x', { votes: 0, popularity: 100 })), false);
  assert.equal(recommendationEligible(item('x', { votesSource: undefined, popularity: 0 })), false);
});

test('cached IMDb votes are copied without mutating candidates or erasing failed TMDB evidence', () => {
  const unknown = item('tt123', { votes: undefined, votesSource: undefined });
  const [enriched] = withRecommendationVotes([unknown], new Map([['tt123', 2300]]));
  assert.equal(enriched.votesSource, 'imdb');
  assert.equal(recommendationEligible(enriched), false);
  assert.equal(unknown.votes, undefined);
  const tmdb = item('tt124', { votes: 100, votesSource: 'tmdb', tmdbRating: 9.7 });
  assert.equal(withRecommendationVotes([tmdb], new Map([['tt124', 100000]]))[0], tmdb);
  assert.equal(withRecommendationVotes([unknown], new Map([['tt123', 0]]))[0], unknown);
});

test('language preference is learned, applies to every language, and never excludes by itself', () => {
  const p = buildProfile(state([item('seen1'), item('seen2')]));
  const foreign = item('foreign', { originalLanguage: 'gu', imdbRating: 8.7 });
  assert.deepEqual(recommend(p, [foreign, item('familiar')]).map((it) => it.id), ['familiar', 'foreign']);
  const gu = buildProfile(state([item('seen', { originalLanguage: 'gu' })]));
  assert.deepEqual(recommend(gu, [item('english'), foreign]).map((it) => it.id), ['foreign', 'english']);
  const cold = buildProfile(state());
  assert.deepEqual(recommend(cold, [foreign, item('english')]).map((it) => it.id), ['foreign', 'english']);
});

test('language shares deduplicate history and ratings and exclude saved-only/unknown languages', () => {
  const s = state([item('seen', { originalLanguage: 'GU' })]);
  s.history = { seen: { item: s.items.seen, videos: {}, finished: true } } as AppState['history'];
  s.myList = [item('saved')];
  const p = buildProfile(s);
  assert.equal(p.languageTotal, 1);
  assert.equal(p.languages.get('gu'), 1);
  assert.equal(recommend(p, [item('seen')]).length, 0);
});

test('languages below three percent are demoted but remain eligible', () => {
  const watched = Array.from({ length: 100 }, (_, i) => item(`seen${i}`, { originalLanguage: i < 2 ? 'gu' : 'en' }));
  const candidate = item('gu', { originalLanguage: 'gu', imdbRating: 8.7 });
  assert.equal(recommend(buildProfile(state(watched)), [candidate, item('en')])[0].id, 'en');
  watched[2].originalLanguage = 'gu';
  assert.equal(recommend(buildProfile(state(watched)), [candidate, item('en')])[0].id, 'gu');
});
