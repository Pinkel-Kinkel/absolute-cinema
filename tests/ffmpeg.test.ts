import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { summarise, textSubtitleCodec, ffmpegRoute, remuxArgs, handleSpeech } from '../server/ffmpeg.mjs';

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

test('/api/speech enforces bounds, ffmpeg availability, spawn errors, timeout, concurrency cap, and client disconnect', async () => {
  const mkRes = () => {
    const ev = new EventEmitter();
    return Object.assign(ev, {
      status: 0,
      body: '',
      headersSent: false,
      destroyed: false,
      writableEnded: false,
      writeHead(code: number) { this.status = code; this.headersSent = true; },
      end(value = '') { this.body = String(value); this.writableEnded = true; },
    });
  };
  const mkReq = () => Object.assign(new EventEmitter(), { method: 'GET' });
  const mkProc = () => {
    const p: any = new EventEmitter();
    p.stdout = new EventEmitter();
    p.exitCode = null;
    p.killed = false;
    p.kill = () => { p.killed = true; p.exitCode = -1; };
    return p;
  };

  // 1) Bounds validation -> 400 before spawning
  for (const query of [
    'url=file:///x',
    'url=https://example.invalid/v.mp4&a=-1',
    'url=https://example.invalid/v.mp4&a=64',
    'url=https://example.invalid/v.mp4&a=1.5',
    'url=https://example.invalid/v.mp4&from=-1',
    'url=https://example.invalid/v.mp4&from=999999',
    'url=https://example.invalid/v.mp4&dur=0',
    'url=https://example.invalid/v.mp4&dur=999',
  ]) {
    const res = mkRes();
    await handleSpeech(mkReq(), res, new URLSearchParams(query), {
      has: async () => { throw new Error('should not probe binary on bad input'); },
      spawn: () => { throw new Error('should not spawn on bad input'); },
    });
    assert.equal(res.status, 400, query);
  }

  // 2) Missing ffmpeg -> 501
  const resMissing = mkRes();
  await handleSpeech(mkReq(), resMissing, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => false,
    spawn: () => { throw new Error('should not spawn when missing'); },
  });
  assert.equal(resMissing.status, 501);

  // 3) Spawn error event -> 501 without crashing process
  const resErr = mkRes();
  await handleSpeech(mkReq(), resErr, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => true,
    spawn: () => {
      const p = mkProc();
      queueMicrotask(() => p.emit('error', new Error('ENOENT')));
      return p;
    },
  });
  assert.equal(resErr.status, 501);

  // 4) Timeout -> kills child and returns 504
  const hangProc = mkProc();
  const resTimeout = mkRes();
  await handleSpeech(mkReq(), resTimeout, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => true,
    timeoutMs: 25,
    spawn: () => hangProc,
  });
  assert.equal(hangProc.killed, true);
  assert.equal(resTimeout.status, 504);

  // 5) Concurrency cap -> excess request gets 429; client disconnect kills child and releases slot
  const p1 = mkProc();
  const res1 = mkRes();
  const task1 = handleSpeech(mkReq(), res1, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => true,
    maxConcurrent: 1,
    timeoutMs: 5000,
    spawn: () => p1,
  });
  await new Promise((r) => setTimeout(r, 5));
  const resCap = mkRes();
  await handleSpeech(mkReq(), resCap, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => true,
    maxConcurrent: 1,
    spawn: () => { throw new Error('should not spawn over cap'); },
  });
  assert.equal(resCap.status, 429);

  // Client disconnects -> kills p1 and releases slot
  res1.emit('close');
  p1.emit('close', null);
  await task1;
  assert.equal(p1.killed, true);

  // Slot is released -> next request can run
  const resAfter = mkRes();
  await handleSpeech(mkReq(), resAfter, new URLSearchParams('url=https://example.invalid/v.mp4&from=30&dur=60&a=0'), {
    has: async () => true,
    maxConcurrent: 1,
    spawn: () => {
      const p = mkProc();
      queueMicrotask(() => p.emit('close', 1));
      return p;
    },
  });
  assert.equal(resAfter.status, 502);
});
