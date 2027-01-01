// Unit tests for player startup speed, Real-Debrid 451/early-win/abort, audio sync density & seek guard,
// and hash-matched subtitle upgrade after playback starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRdCache, resolveRdHash, type RdTransport } from '../src/core/rdResolve.ts';
import { decorateLazyRdStream, parseTorrentioStreams, resolveTopRdCandidates } from '../src/api/sourcesCore.ts';
import { bestSpeechShift, isSpeechSeekJump, type EnergySample } from '../src/lib/audioSync.ts';
import { shouldKeepCurrentSub } from '../src/lib/subs.ts';
import type { SubtitleTrack } from '../src/types.ts';

const GB = 1024 ** 3;
const H1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const H2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const H3 = 'cccccccccccccccccccccccccccccccccccccccc';
const H4 = 'dddddddddddddddddddddddddddddddddddddddd';
const H5 = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

function makeLazyStreams(hashes: string[], cache = createRdCache(null)) {
  return hashes.map((h, i) => decorateLazyRdStream(
    parseTorrentioStreams([{
      name: 'Torrentio\n1080p',
      title: `Sample.Film.2025.1080p.WEB-DL.x264-G${i}\n👤 ${200 - i * 10} 💾 2.2 GB ⚙️ 1337x`,
      infoHash: h,
      fileIdx: 0,
      behaviorHints: { filename: `Sample.Film.2025.1080p.WEB-DL.x264-G${i}.mkv` },
    }])[0],
    {},
    cache,
  ));
}

// ---------- Item 1: maxParallel 4, maxBatches 1, checkEarlyWin cap, outer abort cap ----------

test('resolveTopRdCandidates allows 4 parallel in 1 batch and stops after batch 1', async () => {
  const cache = createRdCache(null);
  const list = makeLazyStreams([H1, H2, H3, H4, H5], cache);
  let active = 0;
  let maxConcurrent = 0;
  const seen: string[] = [];

  const res = await resolveTopRdCandidates(list, {
    maxParallel: 4,
    maxBatches: 1,
    cache,
    resolve: async (params) => {
      seen.push(params.hash);
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return { cached: false, reason: 'not_cached' };
    },
  });

  assert.equal(maxConcurrent, 4);
  assert.equal(res.attempted, 4);
  assert.deepEqual(seen, [H1, H2, H3, H4]);
});

test('resolveTopRdCandidates checkEarlyWin waits only briefly for #0 once #1 is cached', async () => {
  const cache = createRdCache(null);
  const list = makeLazyStreams([H1, H2, H3], cache);
  let h1Aborted = false;
  const t0 = Date.now();

  const res = await resolveTopRdCandidates(list, {
    maxParallel: 3,
    maxBatches: 1,
    earlyWinWaitMs: 60,
    cache,
    resolve: async (params, signal) => {
      if (params.hash === H1) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4000);
          signal?.addEventListener('abort', () => { h1Aborted = true; clearTimeout(timer); resolve(); }, { once: true });
        });
        return { cached: null, error: 'aborted', httpStatus: 499 };
      }
      if (params.hash === H2) {
        await new Promise((r) => setTimeout(r, 10));
        return { cached: true, url: 'https://rd.example/h2.mkv', filename: 'h2.mkv', filesize: 2 * GB, mimeType: 'video/x-matroska' };
      }
      return { cached: false, reason: 'not_cached' };
    },
  });

  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1000, `should finish shortly after earlyWinWaitMs, took ${elapsed} ms`);
  assert.equal(h1Aborted, true);
  assert.equal(res.streams[1].url, 'https://rd.example/h2.mkv');
});

test('resolveTopRdCandidates aborts cleanly on outer cap and keeps already-resolved copies', async () => {
  const cache = createRdCache(null);
  const list = makeLazyStreams([H1, H2], cache);
  const ctrl = new AbortController();
  const cap = setTimeout(() => ctrl.abort(), 300);
  const t0 = Date.now();

  const res = await resolveTopRdCandidates(list, {
    maxParallel: 2,
    maxBatches: 1,
    earlyWinWaitMs: 5000,
    signal: ctrl.signal,
    cache,
    resolve: async (params) => {
      if (params.hash === H1) {
        // Simulates a native transport that ignores AbortSignal
        await new Promise((r) => setTimeout(r, 5000));
        return { cached: false, reason: 'not_cached' };
      }
      await new Promise((r) => setTimeout(r, 10));
      return { cached: true, url: 'https://rd.example/h2-fast.mkv', filename: 'h2.mkv', filesize: 2 * GB, mimeType: 'video/x-matroska' };
    },
  });
  clearTimeout(cap);

  assert.ok(Date.now() - t0 < 1000, 'outer abort must return immediately even if a transport hangs');
  assert.equal(res.streams[1].url, 'https://rd.example/h2-fast.mkv');
  assert.equal(res.resolvedByOrigUrl.size, 1);
});

// ---------- Item 3: 451 / infringing preserved and stops asking for more copies ----------

test('resolveRdHash preserves 451 status and infringing error on addMagnet and selectFiles', async () => {
  const noSleep = async () => {};

  const add451: RdTransport = async () => ({
    ok: false,
    status: 451,
    json: { error: 'infringing_file', error_code: 35 },
  });
  const r1 = await resolveRdHash('TOKEN', { hash: H1 }, add451, { sleep: noSleep });
  assert.equal(r1.cached, null);
  if (r1.cached === null) {
    assert.equal(r1.httpStatus, 451);
    assert.match(r1.error, /infringing/i);
    assert.equal(r1.rdCode, 35);
  }

  let deleted = false;
  const sel451: RdTransport = async (url, opts) => {
    const p = new URL(url).pathname;
    if (p.endsWith('/torrents/addMagnet')) return { ok: true, status: 201, json: { id: 'T1' } };
    if (p.endsWith('/torrents/info/T1')) {
      return { ok: true, status: 200, json: { status: 'waiting_files_selection', files: [{ id: 1, path: '/Film.mkv', bytes: 2 * GB }] } };
    }
    if (p.endsWith('/torrents/selectFiles/T1')) {
      return { ok: false, status: 451, json: { error: 'infringing_file', error_code: 35 } };
    }
    if (p.endsWith('/torrents/delete/T1') && opts.method === 'DELETE') {
      deleted = true;
      return { ok: true, status: 204, json: null };
    }
    throw new Error('unexpected ' + url);
  };
  const r2 = await resolveRdHash('TOKEN', { hash: H2 }, sel451, { sleep: noSleep });
  assert.equal(r2.cached, null);
  assert.equal(deleted, true);
  if (r2.cached === null) {
    assert.equal(r2.httpStatus, 451);
    assert.match(r2.error, /infringing/i);
  }
});

test('resolveTopRdCandidates stops asking for more copies after 401, 403, 429, or when every copy is refused (451)', async () => {
  for (const status of [401, 403, 429, 451]) {
    const cache = createRdCache(null);
    const list = makeLazyStreams([H1, H2, H3, H4, H5], cache);
    const attempted: string[] = [];
    const res = await resolveTopRdCandidates(list, {
      maxParallel: 2,
      maxBatches: 2,
      cache,
      resolve: async (params) => {
        attempted.push(params.hash);
        if (params.hash === H1 || status === 451) {
          return { cached: null, error: status === 451 ? 'infringing_file' : `rd ${status}`, httpStatus: status };
        }
        await new Promise((r) => setTimeout(r, 30));
        return { cached: false, reason: 'not_cached' };
      },
    });
    assert.equal(res.rdError, true, `status ${status} should set rdError`);
    assert.equal(attempted.length, 2, `status ${status} should not start batch 2`);
  }
});

// ---------- Item 8: playbackRate-scaled seek guard & density-scaled min sample count ----------

test('isSpeechSeekJump scales forward guard with playbackRate and always catches backward seeks', () => {
  assert.equal(isSpeechSeekJump(-1, 50, 1), false);
  // At 1x, a 2.0 s forward jump is a seek (> 1.5 s)
  assert.equal(isSpeechSeekJump(10, 12.0, 1), true);
  assert.equal(isSpeechSeekJump(10, 11.4, 1), false);
  // At 2.5x, a 2.0 s or 3.5 s forward jump during a hitch is NOT a seek (<= 3.75 s), 4.0 s IS
  assert.equal(isSpeechSeekJump(10, 12.0, 2.5), false);
  assert.equal(isSpeechSeekJump(10, 13.5, 2.5), false);
  assert.equal(isSpeechSeekJump(10, 14.0, 2.5), true);
  // Backward seek always resets regardless of playbackRate
  assert.equal(isSpeechSeekJump(30, 0, 2.5), true);
  assert.equal(isSpeechSeekJump(10, 9.9, 1), true);
});

test('bestSpeechShift works at 2.5x sample density (4 samples/s) and still rejects too-short speech', () => {
  const shift = 7.4;
  const cues: { s: number; e: number; t: string }[] = [];
  let t = 600;
  for (let i = 0; i < 40; i++) {
    const d = 1.4 + ((i * 29) % 15) / 10;
    cues.push({ s: t, e: t + d, t: 'line' });
    t += d + 1.6 + ((i * 41) % 30) / 10;
  }

  // 70 s window at 2.5x (0.25 s between samples = 280 samples, previously rejected by <300 and c<80)
  const fastSamples: EnergySample[] = [];
  for (let x = 600; x < 670; x += 0.25) {
    const talking = cues.some((c) => x >= c.s + shift && x <= c.e + shift);
    fastSamples.push({ t: x, e: talking ? 0.25 : 0.02 });
  }
  const hit = bestSpeechShift(fastSamples, cues);
  assert.ok(hit && Math.abs(hit.offset - shift) <= 0.2, `expected ~${shift}, got ${hit?.offset}`);

  // Only ~3 s of total subtitle dialogue inside the window (< 6 s minimum) -> returns null
  const tinyCues = Array.from({ length: 14 }, (_, i) => ({ s: 610 + i * 2, e: 610 + i * 2 + 0.2, t: 'hi' }));
  assert.equal(bestSpeechShift(fastSamples, tinyCues), null);
});

// ---------- Item 11: hash-matched (synced) track upgrades unsynced auto-picked track after playback starts ----------

function mkSub(id: string, lang: 'heb' | 'eng', score: number, synced = false): SubtitleTrack {
  return { id, lang, url: `https://subs.example/${id}.srt`, label: `${id}.srt`, synced, score };
}

test('shouldKeepCurrentSub allows hash-matched track to replace unsynced track after playback started only when not manual', () => {
  const unsynced = mkSub('sub-unsynced', 'heb', 90, false);
  const synced = mkSub('sub-hash', 'heb', 85, true);
  const higherUnsynced = mkSub('sub-higher', 'heb', 140, false);
  const otherSynced = mkSub('sub-hash-2', 'heb', 120, true);
  const base = {
    audio: 'orig',
    preferredLang: 'heb' as const,
    sameStreamManual: false,
    playbackStarted: true,
    cueLangReady: true,
    curFailedOrSparse: false,
    curLatestScore: 90,
    curLatestSynced: false,
  };

  // Auto-picked unsynced track yields to late hash-matched track after playback started
  assert.equal(shouldKeepCurrentSub(unsynced, synced, [unsynced, synced], base), false);

  // User hand-picked track is kept even when a hash-matched track arrives
  assert.equal(
    shouldKeepCurrentSub(unsynced, synced, [unsynced, synced], {
      ...base, sameStreamManual: true, manualLang: 'heb', manualTrackId: unsynced.id,
    }),
    true,
  );

  // Unsynced higher-scoring track does NOT churn subtitles after playback started
  assert.equal(shouldKeepCurrentSub(unsynced, higherUnsynced, [unsynced, higherUnsynced], base), true);

  // Already-synced track is NOT churned by another synced track after playback started
  assert.equal(
    shouldKeepCurrentSub(synced, otherSynced, [synced, otherSynced], {
      ...base, curLatestScore: 85, curLatestSynced: true,
    }),
    true,
  );
});

test('one blocked copy (451) does not stop the others from being tried', async () => {
  const cache = createRdCache(null);
  const list = makeLazyStreams([H1, H2, H3], cache);
  const res = await resolveTopRdCandidates(list, {
    maxParallel: 3, maxBatches: 1, cache,
    resolve: async (params) => {
      if (params.hash === H1) return { cached: null, error: 'infringing_file', httpStatus: 451 };
      await new Promise((r) => setTimeout(r, 20));
      return params.hash === H2
        ? { cached: true, url: 'https://rd.example/h2.mkv', filename: 'h2.mkv', filesize: 2 * GB, mimeType: 'video/x-matroska' }
        : { cached: false, reason: 'not_cached' };
    },
  });
  assert.equal(res.rdError, false);
  assert.equal(res.streams[1].url, 'https://rd.example/h2.mkv');
});
