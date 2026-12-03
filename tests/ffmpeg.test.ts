import test from 'node:test';
import assert from 'node:assert/strict';
import { summarise, textSubtitleCodec, ffmpegRoute, remuxArgs } from '../server/ffmpeg.mjs';

test('remux seeks only at input, rebases timestamps and emits short fragments', () => {
  const args = remuxArgs('source', 2, 811);
  assert.equal(args.filter((x) => x === '-ss').length, 1);
  assert.ok(args.indexOf('-ss') < args.indexOf('-i'));
  assert.equal(args[args.indexOf('-ss') + 1], '811');
  assert.ok(args.includes('0:a:2'));
  assert.equal(args.includes('-copyts'), false);
  assert.equal(args[args.indexOf('-avoid_negative_ts') + 1], 'make_zero');
  assert.equal(args[args.indexOf('-frag_duration') + 1], '1000000');
  assert.equal(remuxArgs('source', 0, 0).includes('-ss'), false);
});

test('probe subtitle indices include image streams and do not use global stream indices', () => {
  const result = summarise({ streams: [
    { index: 0, codec_type: 'video' },
    { index: 1, codec_type: 'audio', codec_name: 'opus' },
    { index: 2, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle' },
    { index: 3, codec_type: 'audio', codec_name: 'aac' },
    { index: 4, codec_type: 'subtitle', codec_name: 'ass', tags: { LANGUAGE: 'eng', TITLE: 'Dub' }, disposition: { forced: 1, hearing_impaired: 1 } },
  ] });
  assert.deepEqual(result.audio.map((s) => s.index), [0, 1]);
  assert.deepEqual(result.subtitles[1], { index: 1, lang: 'eng', title: 'Dub', codec: 'ass', forced: true, hearing_impaired: true });
  assert.equal(textSubtitleCodec(result.subtitles[0].codec), false);
  for (const codec of ['ass', 'subrip', 'webvtt', 'mov_text']) assert.equal(textSubtitleCodec(codec), true);
  for (const codec of ['dvd_subtitle', 'dvb_subtitle', undefined]) assert.equal(textSubtitleCodec(codec), false);
});

test('subtitle extraction rejects invalid inputs before starting any process', async () => {
  for (const query of ['url=file:///x&s=0', 'url=https://example.invalid&s=-1', 'url=https://example.invalid', 'url=https://example.invalid&s=1.5']) {
    let status = 0;
    let body = '';
    const res = { headersSent: false, writeHead(code) { status = code; }, end(value) { body = value; } };
    assert.equal(ffmpegRoute({ method: 'GET' }, res, new URL(`http://localhost/api/subextract?${query}`)), true);
    await Promise.resolve();
    assert.equal(status, 400);
    assert.ok(!body.includes('example.invalid'));
  }
});
