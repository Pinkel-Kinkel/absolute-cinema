import test from 'node:test';
import assert from 'node:assert/strict';
import {
  debridPlaceholderKind, isDebridPlaceholder, isDebridPlaceholderUrl,
  isRdCached, nextSource, parseStream,
} from '../src/lib/streams.ts';
import {
  isDebridPlaceholderUrl as serverIsDebridPlaceholderUrl,
  subextractArgs,
} from '../server/ffmpeg.mjs';

const mkStream = (name: string, title: string, url: string, quality = 1080) => ({
  ...parseStream({ name, title, url }, 'Torrentio', 'ja', true),
  quality,
  qualityLabel: `${quality}p`,
});

test('detects debrid placeholder URLs (downloading, failed, denied, limit)', () => {
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/downloading_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/download_failed_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/access_denied_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/debrid_limit.mp4'), true);
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/downloading_v2.mp4'), 'downloading');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/access_denied_v2.mp4'), 'error');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/download_failed.mp4'), 'error');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/limit_reached.mp4'), 'error');

  assert.equal(isDebridPlaceholderUrl('https://cdn.real-debrid.com/d/ABC123/Demon.Slayer.1080p.mkv'), false);
  assert.equal(isDebridPlaceholderUrl('https://example.com/videos/movie_1080p.mp4'), false);
  assert.equal(isDebridPlaceholderUrl(null), false);

  assert.equal(serverIsDebridPlaceholderUrl('https://torrentio.strem.fun/videos/downloading_v2.mp4'), true);
  assert.equal(serverIsDebridPlaceholderUrl('https://cdn.real-debrid.com/d/XYZ/film.mkv'), false);
});

test('detects debrid placeholder on loadedmetadata duration (< 120 s when runtime > 10 min)', () => {
  // ~30 s green downloading clip on a 2 h movie or 24 min episode
  assert.equal(isDebridPlaceholder({ duration: 30.2, expectedRuntimeSec: 7200, url: 'https://rd.example/stream.mp4' }), true);
  assert.equal(isDebridPlaceholder({ duration: 119, expectedRuntimeSec: 1440, url: 'https://rd.example/ep.mp4' }), true);

  // Boundaries & non-placeholders
  assert.equal(isDebridPlaceholder({ duration: 120, expectedRuntimeSec: 1440, url: 'https://rd.example/ep.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 600, url: 'https://rd.example/short.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 0, url: 'https://rd.example/unknown.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 7200, url: 'https://rd.example/remux.mp4', isRemux: true }), false);

  // URL match still triggers even if runtime is unknown or remux flag is set
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 0, url: 'https://torrentio.strem.fun/videos/downloading_v2.mp4' }), true);
});

test('nextSource with preferCached switches straight to [RD⚡] cached sources first', () => {
  const uncached1 = mkStream('[RD download] Torrentio 1080p', 'Movie.1080p.mkv', 'https://t/1');
  const uncached2 = mkStream('[RD download] Torrentio 1080p', 'Movie.1080p.v2.mkv', 'https://t/2');
  const cached720 = mkStream('[RD⚡] Torrentio 720p', 'Movie.720p.mkv', 'https://t/3', 720);
  const cached1080 = mkStream('[RD+] Torrentio 1080p', 'Movie.1080p.cached.mkv', 'https://t/4', 1080);

  assert.equal(isRdCached(cached720), true);
  assert.equal(isRdCached(cached1080), true);
  assert.equal(isRdCached(uncached1), false);

  const ranked = [uncached1, uncached2, cached720, cached1080];
  assert.equal(nextSource(uncached1, ranked, [uncached1.url!], { preferCached: true })?.url, 'https://t/4');
  assert.equal(nextSource(cached1080, ranked, [uncached1.url!, cached1080.url!], { preferCached: true })?.url, 'https://t/3');
  assert.equal(nextSource(cached720, ranked, [uncached1.url!, cached1080.url!, cached720.url!], { preferCached: true })?.url, 'https://t/2');
  assert.equal(nextSource(uncached2, ranked, [uncached1.url!, cached1080.url!, cached720.url!, uncached2.url!], { preferCached: true }), null);
});

test('subextractArgs uses small probesize/analyzeduration, subtitle-only mapping and immediate packet flushing', () => {
  const args = subextractArgs('https://cdn.example/film.mkv', 3);
  assert.equal(args[args.indexOf('-probesize') + 1], '5M');
  assert.equal(args[args.indexOf('-analyzeduration') + 1], '5M');
  assert.ok(args.indexOf('-probesize') < args.indexOf('-i'));
  assert.ok(args.indexOf('-analyzeduration') < args.indexOf('-i'));
  assert.ok(args.includes('-vn'));
  assert.ok(args.includes('-an'));
  assert.ok(args.includes('-dn'));
  assert.equal(args[args.indexOf('-map') + 1], '0:s:3');
  assert.equal(args[args.indexOf('-c:s') + 1], 'webvtt');
  assert.equal(args[args.indexOf('-flush_packets') + 1], '1');
  assert.equal(args[args.indexOf('-f') + 1], 'webvtt');
  assert.equal(args[args.length - 1], 'pipe:1');
});
