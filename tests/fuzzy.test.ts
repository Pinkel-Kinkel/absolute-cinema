import test from 'node:test';
import assert from 'node:assert/strict';
import { similarity, bestMatches } from '../src/lib/fuzzy.ts';
import { parseStream, parseQuality } from '../src/lib/streams.ts';

const index = [
  { n: 'Interstellar', id: 'tt0816692', t: 'movie' as const },
  { n: 'Breaking Bad', id: 'tt0903747', t: 'series' as const },
  { n: 'The Shawshank Redemption', id: 'tt0111161', t: 'movie' as const },
  { n: 'שובר שורות', id: 'tt0903747', t: 'series' as const },
  { n: 'Attack on Titan', id: 'tt2560140', t: 'series' as const },
  { n: 'Inception', id: 'tt1375666', t: 'movie' as const },
];

test('typos find the intended title', () => {
  for (const [typed, want] of [
    ['intersteller', 'tt0816692'],
    ['breakin bad', 'tt0903747'],
    ['shawshenk redemtion', 'tt0111161'],
    ['atack on titen', 'tt2560140'],
    ['שובר שורת', 'tt0903747'],
    ['incepton', 'tt1375666'],
  ]) {
    const top = bestMatches(typed, index, 1)[0];
    assert.ok(top, `no match for ${typed}`);
    assert.equal(top.e.id, want, `${typed} -> ${top.e.n}`);
  }
});

test('unrelated text does not match', () => {
  assert.equal(bestMatches('zzzzqqq', index).length, 0);
  assert.ok(similarity('car', 'Interstellar') < 0.55);
});

test('stream parsing reads quality, size and dub', () => {
  assert.equal(parseQuality('Torrentio\n4k DV').quality, 2160);
  const s = parseStream({ name: 'X\n1080p', title: 'Movie.2014.1080p.BluRay.x264\n💾 2.1 GB 👤 50\n🇮🇹', url: 'http://a/b.mp4' }, 'X', 'en', false);
  assert.equal(s.quality, 1080);
  assert.equal(s.sizeLabel, '2.1 GB');
  assert.equal(s.audio, 'dub');
  const a = parseStream({ name: 'X', title: '[SubsPlease] Show - 01 (1080p) Dual Audio', url: 'http://a' }, 'X', 'ja', true);
  assert.equal(a.audio, 'dual');
  assert.deepEqual(a.audioLangs, ['ja', 'en']);
});
