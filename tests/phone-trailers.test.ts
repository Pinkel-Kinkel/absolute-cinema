import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTrailerVideos, shouldSkipTrailer, trailerKeys } from '../src/lib/trailers.ts';

test('trailers retain English fallbacks and rank Hebrew, trailer, teaser, official first', () => {
  const video = (key: string, iso_639_1: string, type = 'Trailer', official = true) => ({ key, iso_639_1, type, official, site: 'YouTube' });
  assert.deepEqual(rankTrailerVideos([
    video('en-teaser', 'en', 'Teaser'), video('en-trailer', 'en'),
    video('he-teaser', 'he', 'Teaser'), video('he-unofficial', 'he', 'Trailer', false),
    video('he-trailer', 'he'), video('he-trailer', 'he'), video('featurette', 'he', 'Featurette'),
  ], 'he'), ['he-trailer', 'he-unofficial', 'he-teaser', 'en-trailer', 'en-teaser']);
});

test('blocked, missing and unembeddable trailers advance; identity errors do not exhaust videos', () => {
  for (const code of [100, 101, 150]) assert.equal(shouldSkipTrailer(code), true);
  assert.equal(shouldSkipTrailer(153), false);
});

test('candidate list deduplicates IDs and valid YouTube links', () => {
  assert.deepEqual(trailerKeys(['abcdefghijk', 'https://youtu.be/abcdefghijk', 'https://www.youtube.com/watch?v=lmnopqrstuv', 'https://evil.test/watch?v=abcdefghijk', 'bad']), ['abcdefghijk', 'lmnopqrstuv']);
});
