import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSeasonDownload, cuesToVtt, downloadId, isDownloadableSource, selectDownloadSource, supportsDownloads } from '../src/lib/downloads.ts';
import type { StreamInfo } from '../src/types.ts';

const source = (overrides: Partial<StreamInfo> = {}): StreamInfo => ({
  addon: 'test', name: 'WEB-DL', title: 'Film', url: 'https://example.org/video.mp4',
  quality: 1080, qualityLabel: '1080p', audio: 'original', audioLangs: ['en'], isHls: false,
  ...overrides,
});

test('offline selection refuses CAM, disguised same-file CAM, extras and hardsubs', () => {
  const cam = source({ title: 'Film TELESYNC', sizeBytes: 123456789 });
  const disguised = source({ sizeBytes: 123456789 });
  assert.equal(selectDownloadSource([cam, disguised], 'Film'), undefined);
  assert.equal(selectDownloadSource([source({ filename: 'Film.Trailer.mp4' })], 'Film'), undefined);
  assert.equal(selectDownloadSource([source({ filename: 'Film.KORSUB.mp4' })], 'Film'), undefined);
});

test('offline selection chooses a smaller HD download over 4K', () => {
  const uhd = source({ quality: 2160, sizeBytes: 9000000000 });
  const hd = source({ quality: 720, sizeBytes: 700000000 });
  const fullHd = source({ sizeBytes: 2000000000 });
  assert.equal(selectDownloadSource([uhd, fullHd, hd]), hd);
});

test('native download cannot save manifests, header-dependent streams or server torrent endpoints', () => {
  for (const override of [
    { isHls: true }, { url: 'https://example.org/video.m3u8?token=fake' },
    { url: 'https://example.org/video.mpd' }, { headers: { Referer: 'https://example.org' } },
    { url: 'http://localhost:7171/video.mp4' }, { url: 'http://127.0.0.1:7171/video.mp4' },
    { torrentId: 'example' }, { url: 'https://example.org/api/remux?url=fake' },
    { url: 'magnet:?xt=fake' }, { url: undefined },
  ]) assert.equal(isDownloadableSource(source(override)), false);
  assert.equal(isDownloadableSource(source()), true);
});

test('native item IDs distinguish punctuation, title kind and episodes', () => {
  assert.notEqual(downloadId('series', 'tt1:1:2'), downloadId('series', 'tt1_1_2'));
  assert.notEqual(downloadId('movie', 'tt1'), downloadId('series', 'tt1'));
  assert.match(downloadId('series', 'tt1:1:2'), /^[a-z0-9-]+$/);
  assert.throws(() => downloadId('movie', 'a'.repeat(60)), /too_long/);
});

test('offline VTT keeps timing through hour boundaries and excludes invalid cues', () => {
  const vtt = cuesToVtt([
    { s: 3599.9996, e: 3602.5, t: 'Hello\nworld' },
    { s: NaN, e: 4, t: 'invalid' }, { s: 8, e: 7, t: 'reversed' },
  ]);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.match(vtt, /01:00:00\.000 --> 01:00:02\.500/);
  assert.match(vtt, /Hello\nworld/);
  assert.doesNotMatch(vtt, /invalid|reversed/);
});

test('ordinary web environments do not expose native download actions', () => {
  assert.equal(supportsDownloads(), false);
});

test('offline downloads prefer an H.264 copy over a smaller HEVC one', async () => {
  const { selectDownloadSource } = await import('../src/lib/downloads.ts');
  const hevc = { url: 'https://x/a.mkv', name: 'Torrentio', title: 'Film.2001.1080p.BluRay.x265-GRP', quality: 1080, codec: 'HEVC', sizeBytes: 1.2e9 } as any;
  const avc = { url: 'https://x/b.mp4', name: 'Torrentio', title: 'Film.2001.1080p.BluRay.x264-GRP', quality: 1080, codec: 'H.264', sizeBytes: 2.4e9 } as any;
  assert.equal(selectDownloadSource([hevc, avc], 'Film')?.url, avc.url);
});

test('season downloads deduplicate, prepare sequentially and continue after a failed episode', async () => {
  const calls: string[] = [];
  let active = false;
  const result = await startSeasonDownload(['one', 'two', 'one', 'three'].map(videoId => ({ type: 'series', id: 'show', videoId, title: 'Show' })), async request => {
    assert.equal(active, false);
    active = true;
    calls.push(request.videoId);
    await Promise.resolve();
    active = false;
    if (request.videoId === 'two') throw new Error('no source');
    return {} as Awaited<ReturnType<typeof import('../src/lib/downloads.ts').startDownload>>;
  });
  assert.deepEqual(calls, ['one', 'two', 'three']);
  assert.deepEqual(result, { started: 2, failed: 1 });
});
