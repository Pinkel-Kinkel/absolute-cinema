import test from 'node:test';
import assert from 'node:assert/strict';
import { isNicheLocal } from '../src/lib/nicheLocal.ts';

test('local titles with few ratings stay out of the general rows', () => {
  assert.equal(isNicheLocal({ original_language: 'tr', vote_count: 35, name: 'x' }), true); // Turkish series
  assert.equal(isNicheLocal({ original_language: 'zh', vote_count: 7, name: 'x' }), true);
  assert.equal(isNicheLocal({ original_language: 'ko', vote_count: 219, name: 'x' }), false); // known abroad
  assert.equal(isNicheLocal({ original_language: 'es', vote_count: 208 }), false);
  assert.equal(isNicheLocal({ original_language: 'fr', vote_count: 120 }), true); // film under 200
  assert.equal(isNicheLocal({ original_language: 'en', vote_count: 6, name: 'x' }), false);
  assert.equal(isNicheLocal({ original_language: 'he', vote_count: 3 }), false);
  assert.equal(isNicheLocal({ original_language: 'ja', vote_count: 10, genre_ids: [16], name: 'x' }), false); // new anime season
  assert.equal(isNicheLocal({ original_language: 'ja', vote_count: 10, genre_ids: [18], name: 'x' }), true);
});
