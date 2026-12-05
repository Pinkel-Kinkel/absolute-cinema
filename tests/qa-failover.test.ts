import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStream, nextSource } from '../src/lib/streams.ts';
import { judgeProbe, nextBetter, pickProbeCandidates, chooseBestProbedCandidate } from '../src/lib/failover.ts';
const mk = (title: string, url: string, infoHash?: string) => parseStream({ name: 'Addon', title, url, infoHash }, 'Addon', 'en', false);

test('known foreign default is rejected despite an untagged secondary track', () => {
  assert.equal(judgeProbe({ audio: [{ lang: 'rus', default: true }, { lang: 'und' }] }, { originalLang: 'en' }), 'audio');
  assert.equal(judgeProbe({ audio: [{ lang: 'und', default: true }, { lang: 'rus' }] }, { originalLang: 'en' }), null);
  assert.equal(judgeProbe({ audio: [{ lang: 'rus', default: true }, { lang: 'eng' }] }, { originalLang: 'en' }), null);
  assert.equal(judgeProbe({ audio: [{ lang: 'rus', default: true }, { lang: 'eng', commentary: true }] }, {}), 'audio');
  assert.equal(judgeProbe({ audio: [{ lang: 'und' }] }, {}), null);
});

test('automatic failover excludes CAM and previous torrent identities across addon URLs', () => {
  const cur = mk('Movie.1080p.x264', 'https://example.invalid/current', 'aaa');
  const same = mk('Movie.1080p.x264', 'https://example.invalid/duplicate', 'aaa');
  const failed = mk('Movie.1080p.x264', 'https://example.invalid/failed', 'bbb');
  const failedDuplicate = mk('Movie.1080p.x264', 'https://example.invalid/failed-duplicate', 'bbb');
  const cam = mk('Movie.HDCAM.x264', 'https://example.invalid/cam');
  const good = mk('Movie.1080p.WEB-DL.x264', 'https://example.invalid/good', 'ccc');
  assert.equal(nextBetter(cur, [same, failed, failedDuplicate, cam, good], [failed.url], []), good);
  assert.equal(nextBetter(cur, [cam], [], []), null);
  assert.equal(nextSource(cur, [cam], []), null);
});

test('hard 4K preprobe permits smooth 1080p, keeps duplicate hashes out and selects it', () => {
  const hard = mk('Movie.2160p.x265', 'https://example.invalid/hard', 'aaa');
  const smooth = mk('Movie.1080p.x264', 'https://example.invalid/smooth', 'bbb');
  const duplicate = mk('Movie.1080p.x264', 'https://example.invalid/duplicate', 'bbb');
  const low = mk('Movie.720p.x264', 'https://example.invalid/low', 'ccc');
  assert.deepEqual(pickProbeCandidates([hard, smooth, duplicate, low]), [hard, smooth]);
  const audio = [{ lang: 'eng', codec: 'aac' }];
  const chosen = chooseBestProbedCandidate([
    { stream: hard, probe: { video: { codec: 'hevc', width: 3840, height: 2160 }, audio } },
    { stream: smooth, probe: { video: { codec: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080 }, audio } },
  ]);
  assert.equal(chosen?.stream, smooth);
  const easy = mk('Movie.2160p.x264', 'https://example.invalid/easy');
  assert.deepEqual(pickProbeCandidates([easy, smooth]), [easy]);
});

test('a torrent Real-Debrid does not store can still play through the built-in engine (PC)', async () => {
  const { buildEngineStream } = await import('../src/lib/engineStream.ts');
  const hash = 'a'.repeat(40);
  const title = ['Show S01E01 1080p', '120 peers'].join(String.fromCharCode(10));
  const s = buildEngineStream({ name: 'Torrentio', title, infoHash: hash, fileIdx: 3, quality: 1080 } as any, 'http://127.0.0.1:7171/', ['udp://t.example:1337']);
  assert.ok(s);
  assert.equal(s!.url, `http://127.0.0.1:7171/api/torrent/stream/${hash}?f=3`);
  assert.equal(s!.torrentId, hash);
  assert.ok(s!.magnet!.startsWith(`magnet:?xt=urn:btih:${hash}&dn=Show%20S01E01%201080p&tr=`));
});
