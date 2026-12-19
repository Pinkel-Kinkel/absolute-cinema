import test from 'node:test';
import assert from 'node:assert/strict';
import { dedupeSaved } from '../src/lib/savedDedupe.ts';

test('a title saved by TMDB id and by IMDb id shows once in My List', () => {
  const items = [
    { id: 'tmdb:movie:129', type: 'movie' as const, name: 'A' },
    { id: 'tt0114369', type: 'movie' as const, name: 'B' },
    { id: 'tt0245429', type: 'movie' as const, imdbId: 'tt0245429', tmdbId: 129, name: 'A' }, // tmdbId learned from lookup
  ];
  assert.deepEqual(dedupeSaved(items).map((x) => x.id), ['tmdb:movie:129', 'tt0114369']);
});

test('a film and a series with the same TMDB number are different titles', () => {
  const items = [
    { id: 'tmdb:movie:5', type: 'movie' as const },
    { id: 'tmdb:series:5', type: 'series' as const },
  ];
  assert.equal(dedupeSaved(items).length, 2);
});
