import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStream, rankStreams, streamScore } from '../src/lib/streams.ts';

test('a plain 1080p MP4 in the original language ranks above a dual-audio HLS of the same quality for a movie', () => {
  const mp4 = parseStream({ name: 'Test\n1080p', title: 'Big.Buck.Bunny.1080p.x264\n💾 150 MB', url: 'https://x/BigBuckBunny.mp4', behaviorHints: { filename: 'BigBuckBunny.mp4' } }, 'T', 'en', false);
  const hls = parseStream({ name: 'Test\n1080p', title: 'Show.S01E01.1080p Dual Audio', url: 'https://x/index.m3u8' }, 'T', 'en', false);
  const ranked = rankStreams([hls, mp4]);
  assert.equal(ranked[0].url, mp4.url, `mp4 ${streamScore(mp4)} hls ${streamScore(hls)} ${JSON.stringify(mp4)}`);
});

test('anime prefers the chosen audio language', () => {
  const sub = parseStream({ name: 'A\n1080p', title: '[Group] Show - 01 (1080p)', url: 'https://x/a.mkv' }, 'A', 'ja', true);
  const dub = parseStream({ name: 'A\n1080p', title: '[Group] Show - 01 (1080p) English Dub', url: 'https://x/b.mkv' }, 'A', 'ja', true);
  assert.equal(rankStreams([sub, dub], { audio: 'en' })[0].url, dub.url);
  assert.equal(rankStreams([dub, sub], { audio: 'ja' })[0].url, sub.url);
});

const src = (seeders: number, gb: number, q = '1080p', extra = '') =>
  parseStream({ name: `T\n${q}`, title: `Movie.${q}.x264 ${extra}\n👤 ${seeders} 💾 ${gb} GB`, url: `https://x/${seeders}-${gb}-${q}.mp4` }, 'T', 'en', false);

test('peers against size: 30 peers 2 GB beats 33 peers 4 GB, 300 peers 4 GB beats both', () => {
  const a = src(30, 2), b = src(33, 4), c = src(300, 4);
  assert.equal(rankStreams([b, a])[0].url, a.url);
  assert.equal(rankStreams([a, b, c])[0].url, c.url);
});

test('1080p first even when a 4K or 720p source is healthier; a chosen 4K stays 4K', () => {
  const p1080 = src(20, 3), p4k = src(900, 3, '2160p'), p720 = src(900, 1, '720p');
  assert.equal(rankStreams([p4k, p720, p1080])[0].url, p1080.url);
  assert.equal(rankStreams([p720, p1080, p4k], { quality: 2160 })[0].url, p4k.url);
});

test('failover stays on the same quality and audio', async () => {
  const { nextSource } = await import('../src/lib/streams.ts');
  const cur = src(50, 3), same = src(10, 3), other720 = src(500, 1, '720p');
  const ranked = rankStreams([cur, same, other720]);
  assert.equal(nextSource(cur, ranked, [])?.url, same.url);
  assert.equal(nextSource(cur, ranked, [same.url!])?.url, other720.url);
});

test('cinema-camera, screener and hard-subbed copies are recognised', async () => {
  const { isCamRip } = await import('../src/lib/streams.ts');
  for (const n of ['Movie.2025.1080p.HDCAM.x264', 'Film 2025 TeleSync 720p', 'Movie.2025.HDTS.1080p', 'Movie 2025 HC HDRip', 'JJK Execution 1080p CinemaCity', 'Movie.2024.DVDSCR', 'Movie.2025.1080p.TS.x264'])
    assert.equal(isCamRip(n), true, n);
  for (const n of ['Movie.2025.1080p.WEB-DL.x264', 'Movie.2024.2160p.BluRay.HDR', 'Camera.Obscura.2020.1080p.BluRay', 'Scream.2022.1080p.WEBRip'])
    assert.equal(isCamRip(n), false, n);
});

test('4K HEVC does not win over a 1080p AV1 copy whose audio needs help, unless 4K was chosen', () => {
  const hevc4k = parseStream({ name: 'T\n2160p', title: 'Companion.2025.2160p.WEB-DL.HEVC.DDP5.1\n👤 200 💾 4.33 GB', url: 'https://x/c4k.mkv' }, 'T', 'en', false);
  const av1 = parseStream({ name: 'T\n1080p', title: 'Companion.2025.1080p.WEB-DL.AV1.DDP5.1\n👤 200 💾 1.44 GB', url: 'https://x/c1080.mkv' }, 'T', 'en', false);
  assert.equal(rankStreams([hevc4k, av1])[0].url, av1.url);
  assert.equal(rankStreams([av1, hevc4k], { quality: 2160 })[0].url, hevc4k.url);
});
