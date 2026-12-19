import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertRdUrl,
  createRdCache,
  isLazyRdUrl,
  makeLazyRdUrl,
  parseLazyRdUrl,
  pickTorrentFile,
  RD_CACHE_TTL_MS,
  RD_ORIGIN,
  RD_UNCACHED_TTL_MS,
  resolveRdHash,
  type RdTransport,
} from '../src/core/rdResolve.ts';
import {
  decorateLazyRdStream,
  isExtraSourcesEnabled,
  mergeStreams,
  parseTorrentioStreams,
  resolveTopRdCandidates,
  torrentioStreamUrl,
} from '../src/api/sourcesCore.ts';
import { parseStream, rankStreams } from '../src/lib/streams.ts';
import { qualityGateDecision, qualityGateReason } from '../src/lib/qualityGate.ts';
import { pickFile as serverPickFile } from '../server/realdebrid.mjs';

const GB = 1024 ** 3;
const H1 = '1111111111111111111111111111111111111111';
const H2 = '2222222222222222222222222222222222222222';
const H3 = '3333333333333333333333333333333333333333';
const H4 = '4444444444444444444444444444444444444444';
const H5 = '5555555555555555555555555555555555555555';
const H6 = '6666666666666666666666666666666666666666';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

test('torrentioStreamUrl builds public URLs with zero keys/tokens and supports IMDb + TMDB fallback', () => {
  assert.equal(
    torrentioStreamUrl('movie', 'tt38121182'),
    'https://torrentio.strem.fun/stream/movie/tt38121182.json',
  );
  assert.equal(
    torrentioStreamUrl('series', 'tt0944947:1:2'),
    'https://torrentio.strem.fun/stream/series/tt0944947:1:2.json',
  );
  assert.equal(
    torrentioStreamUrl('movie', 'tmdb:movie:999', 'tt38121182'),
    'https://torrentio.strem.fun/stream/movie/tt38121182.json',
  );
  assert.equal(
    torrentioStreamUrl('series', 'tmdb:series:999:2:5', 'tt0944947'),
    'https://torrentio.strem.fun/stream/series/tt0944947:2:5.json',
  );
  assert.equal(torrentioStreamUrl('movie', 'tmdb:movie:999'), null);
  assert.equal(torrentioStreamUrl('series', 'tt0944947'), null);
  assert.equal(torrentioStreamUrl('movie', 'tt38121182?realdebrid=SECRET'), null);
});

test('isExtraSourcesEnabled is on by default for everyone and honours explicit toggle', () => {
  assert.equal(isExtraSourcesEnabled({ rdKey: '' }), true);
  assert.equal(isExtraSourcesEnabled({ rdKey: '   ' }), true);
  assert.equal(isExtraSourcesEnabled({ rdKey: 'RD_TEST_TOKEN' }), true);
  assert.equal(isExtraSourcesEnabled({ rdKey: 'RD_TEST_TOKEN', extraSources: false }), false);
  assert.equal(isExtraSourcesEnabled({ rdKey: '', extraSources: true }), true);
});

test('mergeStreams dedupes by infoHash+fileIdx and filename+size while preserving readiness and bad-copy tags', () => {
  const addonSameHash = parseStream({
    name: '[RD+] Personal Cinema\n1080p',
    title: 'Movie.2025.1080p.WEB-DL.x264-GRP\n💾 2.4 GB',
    url: 'https://addon.example/stream/1',
    infoHash: H1.toUpperCase(),
    fileIdx: 0,
    behaviorHints: { filename: 'Movie.2025.1080p.WEB-DL.x264-GRP.mkv' },
  }, 'Personal Cinema', 'en', false);

  const torrentioRaw = parseTorrentioStreams([
    {
      name: 'Torrentio\n1080p',
      title: 'Movie.2025.1080p.WEB-DL.x264-GRP\n👤 180 💾 2.4 GB ⚙️ 1337x',
      infoHash: H1,
      fileIdx: 0,
      behaviorHints: { filename: 'Movie.2025.1080p.WEB-DL.x264-GRP.mkv' },
    },
    // Same infoHash, DIFFERENT fileIdx (another episode in a season pack): must NOT dedupe!
    {
      name: 'Torrentio\n1080p',
      title: 'Show.S01E02.1080p.WEB-DL.x264-GRP\n👤 180 💾 1.2 GB ⚙️ 1337x',
      infoHash: H1,
      fileIdx: 1,
      behaviorHints: { filename: 'Show.S01E02.1080p.WEB-DL.x264-GRP.mkv' },
    },
    // Different infoHash, SAME filename + size (within 1%): must dedupe!
    {
      name: 'Torrentio\n1080p',
      title: 'Movie.2025.1080p.WEB-DL.x264-GRP\n👤 95 💾 2.41 GB ⚙️ TorrentGalaxy',
      infoHash: H2,
      fileIdx: 0,
      behaviorHints: { filename: 'Movie.2025.1080p.WEB-DL.x264-GRP.mkv' },
    },
  ], { originalLang: 'en', anime: false });

  const merged = mergeStreams([addonSameHash], torrentioRaw);
  assert.equal(merged.length, 2);
  // Kept the already-ready addon URL and enriched it with Torrentio's seeders
  assert.equal(merged[0].url, 'https://addon.example/stream/1');
  assert.equal(merged[0].seeders, 180);
  assert.equal(merged[0].infoHash, H1);
  // Distinct fileIdx stayed separate
  assert.equal(merged[1].fileIdx, 1);

  // Dedupe must NEVER hide a CAM tag stripped by an addon
  const strippedAddon = parseStream({
    name: '[RD+] Addon 1080p',
    title: 'NewFilm 2026 1080p\n💾 3.1 GB',
    url: 'https://addon.example/stream/cam',
    infoHash: H3,
    fileIdx: 0,
    behaviorHints: { filename: 'NewFilm.2026.1080p.mkv' },
  }, 'Addon', 'en', false);
  const flaggedTorrentio = parseTorrentioStreams([{
    name: 'Torrentio\nTeleSync',
    title: 'NewFilm.2026.1080p.TELESYNC.x264-RGB\n👤 50 💾 3.1 GB ⚙️ TPB',
    infoHash: H3,
    fileIdx: 0,
    behaviorHints: { filename: 'NewFilm.2026.1080p.mkv' },
  }])[0];
  const mergedCam = mergeStreams([strippedAddon], [flaggedTorrentio]);
  assert.equal(mergedCam.length, 1);
  assert.equal(mergedCam[0].qualityLabel, 'CAM');
  assert.equal(qualityGateReason(mergedCam[0], 'NewFilm'), 'cam');

  // Dedupe must preserve CAM tag in secondary.name and hardsub tag on line 2 of secondary.title
  const cleanPrimary = parseStream({
    name: '[RD+] Addon 1080p',
    title: 'AnotherFilm 2026 1080p\n💾 3.1 GB',
    url: 'https://addon.example/stream/cam2',
    infoHash: H4,
    fileIdx: 0,
    behaviorHints: { filename: 'AnotherFilm.2026.1080p.mkv' },
  }, 'Addon', 'en', false);
  const nameOnlyCam = parseTorrentioStreams([{
    name: 'Torrentio\nTeleSync',
    title: 'AnotherFilm 2026 1080p\n👤 50 💾 3.1 GB ⚙️ TPB',
    infoHash: H4,
    fileIdx: 0,
    behaviorHints: { filename: 'AnotherFilm.2026.1080p.mkv' },
  }])[0];
  const mergedNameCam = mergeStreams([cleanPrimary], [nameOnlyCam]);
  assert.equal(mergedNameCam.length, 1);
  assert.equal(mergedNameCam[0].qualityLabel, 'CAM');
  assert.match(mergedNameCam[0].title, /TeleSync/i);
  assert.equal(qualityGateReason(mergedNameCam[0], 'AnotherFilm'), 'cam');

  const line2Hardsub = parseTorrentioStreams([{
    name: 'Torrentio\n1080p',
    title: 'AnotherFilm 2026 1080p\n👤 50 💾 3.1 GB ⚙️ EgyBest',
    infoHash: H5,
    fileIdx: 0,
    behaviorHints: { filename: 'AnotherFilm.2026.1080p.mkv' },
  }])[0];
  const cleanPrimary2 = { ...cleanPrimary, infoHash: H5, url: 'https://addon.example/stream/hs' };
  const mergedHs = mergeStreams([cleanPrimary2], [line2Hardsub]);
  assert.equal(mergedHs.length, 1);
  assert.equal(qualityGateReason(mergedHs[0], 'AnotherFilm'), 'hardsub');
});

test('JJK Execution (tt38121182): real-looking Torrentio + addon merge blocks all extras/TELESYNC/TS/CAM and catches untagged CAM sibling', () => {
  const title = 'JUJUTSU KAISEN: Execution';

  // 1. User's addon returned only the Blu-ray Stage Greeting extra (as reported in item 67)
  const addonExtra = parseStream({
    name: 'Personal Cinema\n1080p',
    title: '[RD+] Opening Day Stage Greeting.mkv\n💾 3.8 GB',
    url: 'https://addon.example/rd/stage-greeting',
    behaviorHints: { filename: 'Opening Day Stage Greeting.mkv' },
  }, 'Personal Cinema', 'ja', true);

  // Public Torrentio index for tt38121182
  const torrentioRaw = [
    {
      name: 'Torrentio\n1080p',
      title: 'Shibuya Incident x Culling Game - Opening Day Stage Greeting\n👤 15 💾 3.8 GB ⚙️ NyaaSi\n🇯🇵',
      infoHash: H1,
      fileIdx: 0,
      behaviorHints: { filename: 'Extras/Opening Day Stage Greeting.mkv' },
    },
    {
      name: 'Torrentio\n1080p',
      title: 'Jujutsu.Kaisen.Execution.2025.1080p.TELESYNC.x264-RGB\n👤 64 💾 4.56 GB ⚙️ ThePirateBay\n🇬🇧 / 🇯🇵 / 🇦🇪',
      infoHash: H2,
      fileIdx: 0,
      behaviorHints: { filename: 'Jujutsu.Kaisen.Execution.2025.1080p.TELESYNC.x264-RGB.mkv' },
    },
    {
      name: 'Torrentio\n1080p',
      title: 'Jujutsu Kaisen Execution 2025 1080p TS AR EN JP-RGB\n👤 28 💾 4.56 GB ⚙️ 1337x\n🇦🇪 / 🇬🇧 / 🇯🇵',
      infoHash: H3,
      fileIdx: 0,
      behaviorHints: { filename: 'Jujutsu.Kaisen.Execution.2025.1080p.TS.AR.EN.JP-RGB.mp4' },
    },
    {
      name: 'Torrentio\nCAM',
      title: 'Jujutsu.Kaisen.Execution.2025.1080p.CAM.CinemaCity.rip\n👤 19 💾 1.92 GB ⚙️ 1337x',
      infoHash: H4,
      fileIdx: 0,
      behaviorHints: { filename: 'Jujutsu.Kaisen.Execution.2025.CAM.mp4' },
    },
  ];
  const cache = createRdCache(memoryStorage());
  const torrentioDecorated = parseTorrentioStreams(torrentioRaw, { originalLang: 'ja', anime: true })
    .map((s) => decorateLazyRdStream(s, {}, cache));

  const merged = mergeStreams([addonExtra], torrentioDecorated);
  // Addon's Stage Greeting + Torrentio's Extras/Opening Day Stage Greeting deduped into 1 (preserving Extras/ path)
  assert.equal(merged.length, 4);
  assert.match(merged[0].filename || '', /^Extras\//i);

  const ranked = rankStreams(merged, { audio: 'ja', anime: true });
  const gate = qualityGateDecision(ranked, title, merged);
  assert.equal(gate.blocked, true);

  // 2. CAM sibling rule: addon has an UNTAGGED 4.56 GB re-upload of the TELESYNC copy (no RD key on Torrentio)
  const untaggedAddon = parseStream({
    name: 'Personal Cinema\n1080p',
    title: '[RD+] Jujutsu Kaisen Execution 2025 1080p\n💾 4.56 GB',
    url: 'https://addon.example/rd/untagged-456',
    behaviorHints: { filename: 'Jujutsu Kaisen Execution 2025 1080p.mp4' },
  }, 'Personal Cinema', 'ja', true);
  // Even without RD key (Torrentio entries have no url), Torrentio siblings in r.streams still catch the untagged copy!
  const torrentioNoUrl = parseTorrentioStreams(torrentioRaw, { originalLang: 'ja', anime: true });
  const mergedWithUntagged = mergeStreams([untaggedAddon], torrentioNoUrl);
  const playableOnly = rankStreams(mergedWithUntagged.filter((s) => s.url), { audio: 'ja', anime: true });
  assert.equal(playableOnly.length, 1);
  assert.equal(qualityGateReason(untaggedAddon, title, mergedWithUntagged), 'cam');
  const siblingGate = qualityGateDecision(playableOnly, title, mergedWithUntagged);
  assert.equal(siblingGate.blocked, true);
  assert.equal(siblingGate.reason, 'cam');

  // Same-infoHash sibling without sizeBytes is also caught as CAM
  const hashOnlyUntagged = { name: 'Addon 1080p', title: 'Jujutsu Kaisen Execution 2025', filename: 'jjk.mp4', infoHash: H2, fileIdx: 0 };
  assert.equal(qualityGateReason(hashOnlyUntagged, title, mergedWithUntagged), 'cam');

  // 3. Once a real WEB-DL appears on Torrentio, own source search surfaces it above the addon's extra and unblocks playback!
  const properWebDl = decorateLazyRdStream(
    parseTorrentioStreams([{
      name: 'Torrentio\n1080p',
      title: 'Jujutsu.Kaisen.Execution.2025.1080p.WEB-DL.H.264.AAC-SubsPlease\n👤 240 💾 2.85 GB ⚙️ NyaaSi\n🇯🇵',
      infoHash: H5,
      fileIdx: 0,
      behaviorHints: { filename: 'Jujutsu.Kaisen.Execution.2025.1080p.WEB-DL.H.264.AAC-SubsPlease.mkv' },
    }], { originalLang: 'ja', anime: true })[0],
    {},
    cache,
  );
  const mergedWithProper = mergeStreams([addonExtra], [...torrentioDecorated, properWebDl]);
  const rankedWithProper = rankStreams(mergedWithProper, { audio: 'ja', anime: true });
  assert.equal(rankedWithProper[0].infoHash, H5);
  const openGate = qualityGateDecision(rankedWithProper, title, mergedWithProper);
  assert.equal(openGate.blocked, false);
  assert.equal(openGate.selected?.infoHash, H5);
});

test('pickTorrentFile and server pickFile select by filename first, then fileIdx, then episode, then largest video', () => {
  const files = [
    { id: 1, path: '/Pack/Sample/sample.mkv', bytes: 50_000_000 },
    { id: 2, path: '/Pack/Show.S01E01.1080p.mkv', bytes: 1_200_000_000 },
    { id: 3, path: '/Pack/Show.S01E02.1080p.mkv', bytes: 1_300_000_000 },
    { id: 4, path: '/Pack/Extras/Opening Day Stage Greeting.mkv', bytes: 3_800_000_000 },
  ];
  assert.equal(pickTorrentFile(files, { filename: 'Show.S01E01.1080p.mkv', fileIdx: 2 })?.id, 2);
  assert.equal(serverPickFile(files, { filename: 'Extras/Opening Day Stage Greeting.mkv' })?.id, 4);
  assert.equal(pickTorrentFile(files, { fileIdx: 2 })?.id, 3);
  assert.equal(pickTorrentFile(files, { season: 1, episode: 2 })?.id, 3);
  assert.equal(pickTorrentFile(files, {})?.id, 3); // skips sample & Extras/
});

test('resolveRdHash uses only api.real-debrid.com, unrestricts cached downloads, and deletes+skips uncached torrents', async () => {
  assert.throws(() => assertRdUrl('https://evil.example/steal'));
  assert.throws(() => assertRdUrl('/../../evil'));

  const noSleep = async () => {};
  const seenOrigins = new Set<string>();
  const deletedIds: string[] = [];

  // Cached torrent flow
  let infoStep = 0;
  const cachedTransport: RdTransport = async (url, opts) => {
    const u = new URL(url);
    seenOrigins.add(u.origin);
    assert.equal(opts.headers.Authorization, 'Bearer SECRET_RD_KEY');
    if (u.pathname.endsWith('/torrents/addMagnet')) return { ok: true, status: 201, json: { id: 'T_CACHED' } };
    if (u.pathname.endsWith('/torrents/info/T_CACHED')) {
      infoStep++;
      if (infoStep === 1) {
        return {
          ok: true,
          status: 200,
          json: {
            status: 'waiting_files_selection',
            files: [
              { id: 1, path: '/Movie/sample.mkv', bytes: 20_000_000, selected: 0 },
              { id: 2, path: '/Movie/Film.1080p.WEB-DL.mkv', bytes: 2_500_000_000, selected: 0 },
            ],
          },
        };
      }
      return {
        ok: true,
        status: 200,
        json: {
          status: 'downloaded',
          progress: 100,
          files: [{ id: 2, path: '/Movie/Film.1080p.WEB-DL.mkv', bytes: 2_500_000_000, selected: 1 }],
          links: ['https://real-debrid.com/d/HOSTER123'],
        },
      };
    }
    if (u.pathname.endsWith('/torrents/selectFiles/T_CACHED')) {
      assert.equal(opts.body, 'files=2');
      return { ok: true, status: 204, json: null };
    }
    if (u.pathname.endsWith('/unrestrict/link')) {
      return {
        ok: true,
        status: 200,
        json: { download: 'https://lon1.download.real-debrid.com/d/DIRECT/Film.1080p.WEB-DL.mkv', filename: 'Film.1080p.WEB-DL.mkv', filesize: 2_500_000_000, mimeType: 'video/x-matroska' },
      };
    }
    throw new Error('unexpected ' + url);
  };

  const okRes = await resolveRdHash('SECRET_RD_KEY', { hash: H1, filename: 'Film.1080p.WEB-DL.mkv' }, cachedTransport, { sleep: noSleep });
  assert.equal(okRes.cached, true);
  if (okRes.cached === true) {
    assert.equal(okRes.url, 'https://lon1.download.real-debrid.com/d/DIRECT/Film.1080p.WEB-DL.mkv');
  }
  assert.deepEqual([...seenOrigins], [RD_ORIGIN]);

  // Uncached torrent flow: reports 'downloading' -> must DELETE torrent and return { cached: false } immediately
  let dlChecks = 0;
  const uncachedTransport: RdTransport = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/torrents/addMagnet')) return { ok: true, status: 201, json: { id: 'T_UNCACHED' } };
    if (u.pathname.endsWith('/torrents/info/T_UNCACHED')) {
      dlChecks++;
      if (dlChecks === 1) {
        return { ok: true, status: 200, json: { status: 'waiting_files_selection', files: [{ id: 1, path: '/Film.mkv', bytes: 2 * GB }] } };
      }
      return { ok: true, status: 200, json: { status: 'downloading', progress: 3, links: [] } };
    }
    if (u.pathname.endsWith('/torrents/selectFiles/T_UNCACHED')) return { ok: true, status: 204, json: null };
    if (u.pathname.endsWith('/torrents/delete/T_UNCACHED') && opts.method === 'DELETE') {
      deletedIds.push('T_UNCACHED');
      return { ok: true, status: 204, json: null };
    }
    throw new Error('unexpected ' + url);
  };

  const missRes = await resolveRdHash('SECRET_RD_KEY', { hash: H2 }, uncachedTransport, { sleep: noSleep, cachedOnly: true });
  assert.equal(missRes.cached, false);
  assert.deepEqual(deletedIds, ['T_UNCACHED']);

  // Auth error (401): returns cached: null so caller does NOT mark torrent as 'not cached'
  const authFail: RdTransport = async () => ({ ok: false, status: 401, json: { error: 'bad_token' } });
  const errRes = await resolveRdHash('BAD', { hash: H3 }, authFail, { sleep: noSleep });
  assert.equal(errRes.cached, null);
  if (errRes.cached === null) assert.equal(errRes.httpStatus, 401);
});

test('resolveTopRdCandidates resolves lazily (max 3 in parallel), skips uncached, caches per infoHash for 24h', async () => {
  const store = memoryStorage();
  const cache = createRdCache(store);
  const hashes = [H1, H2, H3, H4, H5, H6];
  const makeStream = (h: string, idx: number) => decorateLazyRdStream(
    parseTorrentioStreams([{
      name: 'Torrentio\n1080p',
      title: `Film.2025.1080p.WEB-DL.x264-G${idx}\n👤 ${100 - idx * 10} 💾 2.1 GB ⚙️ 1337x`,
      infoHash: h,
      fileIdx: 0,
      behaviorHints: { filename: `Film.2025.1080p.WEB-DL.x264-G${idx}.mkv` },
    }])[0],
    {},
    cache,
  );
  const list = hashes.map(makeStream);
  assert.equal(isLazyRdUrl(list[0].url), true);
  assert.equal(parseLazyRdUrl(list[0].url)?.hash, H1);

  // Batch 1 (H1, H2, H3) all uncached; Batch 2 (H4, H5, H6) has H5 cached!
  let active = 0;
  let maxConcurrent = 0;
  const attemptedHashes: string[] = [];
  const res = await resolveTopRdCandidates(list, {
    maxParallel: 3,
    maxBatches: 2,
    cache,
    resolve: async (params) => {
      attemptedHashes.push(params.hash);
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      await new Promise((r) => setTimeout(r, params.hash === H5 ? 10 : 20));
      active--;
      if (params.hash === H5) {
        return { cached: true, url: 'https://rd.example/h5.mkv', filename: 'h5.mkv', filesize: 2 * GB, mimeType: 'video/x-matroska' };
      }
      return { cached: false, reason: 'not_cached' };
    },
  });

  assert.ok(maxConcurrent <= 3, `max concurrent should be <= 3, got ${maxConcurrent}`);
  assert.equal(res.attempted, 6);
  // H1..H4 marked uncached, H5 resolved to direct HTTPS link + [RD⚡]
  assert.equal(res.streams[4].url, 'https://rd.example/h5.mkv');
  assert.match(res.streams[4].name, /^\[RD⚡\]/);
  assert.ok(res.uncachedUrls.includes(list[0].url!));
  assert.equal(cache.getStatus(H5), true);
  assert.equal(cache.getStatus(H1), false);

  // Persisted storage has NO tokens and NO direct URLs, and expires after 24h (cached) / 15m (uncached)
  const rawSaved = [...store.map.values()].join('');
  assert.ok(!rawSaved.includes('https://rd.example/h5.mkv'));
  const now = Date.now();
  const freshCache = createRdCache(store);
  assert.equal(freshCache.getStatus(H5, now + RD_CACHE_TTL_MS - 1000), true);
  assert.equal(freshCache.getStatus(H5, now + RD_CACHE_TTL_MS + 1000), null);
  assert.equal(freshCache.getStatus(H1, now + RD_UNCACHED_TTL_MS + 1000), null);

  // Second run hits 1-hour warm link cache with 0 RD API calls!
  let calls = 0;
  const repeat = await resolveTopRdCandidates([makeStream(H5, 4)], {
    cache,
    resolve: async () => { calls++; return { cached: false, reason: 'not_cached' }; },
  });
  assert.equal(calls, 0);
  assert.equal(repeat.streams[0].url, 'https://rd.example/h5.mkv');
});

test('security & i18n guard: no token logging, RD origin enforced, and localized strings present', () => {
  for (const rel of ['src/core/rdResolve.ts', 'src/api/sourcesCore.ts', 'src/api/sources.ts', 'server/realdebrid.mjs']) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(!/\bconsole\.(log|info|warn|error|debug)\b/.test(src), `${rel} must not log`);
  }
  const i18n = fs.readFileSync(path.resolve('src/i18n.ts'), 'utf8');
  for (const key of ['extraSources', 'extraSourcesHint', 'rdNotCached', 'rdResolving']) {
    const matches = i18n.match(new RegExp(`\\b${key}:`, 'g')) || [];
    assert.equal(matches.length, 2, `i18n key ${key} must exist in both he and en`);
  }
});
