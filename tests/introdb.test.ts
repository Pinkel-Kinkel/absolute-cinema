import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIntroDbUrl,
  fetchIntroDb,
  INTRODB_HIT_TTL_MS,
  INTRODB_NONE_TTL_MS,
  introDbCacheKey,
  introDbToSkips,
  parseIntroDbPayload,
  resetIntroDbState,
} from '../src/api/introdb.ts';
import { fetchSkipTimes, mergeSkips, type SkipTimes } from '../src/lib/skipTimes.ts';

function memStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

function mockResp(status: number, body?: unknown, headers?: Record<string, string>): Response {
  const h = new Headers(headers);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: h,
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  } as unknown as Response;
}

test('TheIntroDB URL and cache key build cleanly for series and movies (IMDb & TMDB)', () => {
  assert.equal(
    buildIntroDbUrl({ type: 'series', imdbId: 'tt0903747', season: 1, episode: 2, duration: 2890.4 }),
    'https://api.theintrodb.org/v4/media?imdb_id=tt0903747&season=1&episode=2&duration_ms=2890400',
  );
  assert.equal(
    buildIntroDbUrl({ type: 'series', tmdbId: 1396, season: 1, episode: 2, duration: 2890 }),
    'https://api.theintrodb.org/v4/media?tmdb_id=1396&season=1&episode=2&duration_ms=2890000',
  );
  assert.equal(
    buildIntroDbUrl({ type: 'movie', imdbId: 'tt0133093', duration: 8160 }),
    'https://api.theintrodb.org/v4/media?imdb_id=tt0133093&duration_ms=8160000',
  );
  assert.equal(
    buildIntroDbUrl({ type: 'movie', tmdbId: 603, duration: 8160 }),
    'https://api.theintrodb.org/v4/media?tmdb_id=603&duration_ms=8160000',
  );
  assert.equal(introDbCacheKey({ type: 'series', imdbId: 'tt0903747', season: 1, episode: 2 }), 'ac-introdb-imdb-tt0903747-s1e2');
  assert.equal(introDbCacheKey({ type: 'movie', tmdbId: 603 }), 'ac-introdb-tmdb-603');
  // Invalid queries produce null
  assert.equal(buildIntroDbUrl({ type: 'series', imdbId: 'tt0903747' }), null);
  assert.equal(buildIntroDbUrl({ type: 'series', imdbId: 'bad', season: 1, episode: 2 }), null);
  assert.equal(buildIntroDbUrl({ type: 'series', imdbId: 'tt0903747', season: 1, episode: 0 }), null);
  assert.equal(buildIntroDbUrl({ type: 'movie' }), null);
});

test('TheIntroDB parse handles real payload, open-ended credits, malformed data, and ignores segments outside duration', () => {
  const breakingBadS1E2 = {
    intro: [{ start_ms: 314499, end_ms: 331126 }],
    recap: [{ start_ms: null, end_ms: 42000 }],
    credits: [{ start_ms: 2848809, end_ms: null }],
    preview: [{ start_ms: 2880000, end_ms: 2890000 }],
  };
  const skips = introDbToSkips(breakingBadS1E2, 2890);
  assert.deepEqual(skips, {
    intro: { start: 314.499, end: 331.126 },
    recap: { start: 0, end: 42 },
    credits: 2848.809,
    source: 'introdb',
  });

  // Credits with explicit end_ms inside duration sets creditsEnd
  const withCreditsEnd = introDbToSkips({
    credits: [{ start_ms: 2600000, end_ms: 2700000 }],
  }, 2800);
  assert.deepEqual(withCreditsEnd, { credits: 2600, creditsEnd: 2700, source: 'introdb' });

  // Segments that do not fit inside the playing copy's duration are ignored
  assert.deepEqual(introDbToSkips(breakingBadS1E2, 2000), {
    intro: { start: 314.499, end: 331.126 },
    recap: { start: 0, end: 42 },
    source: 'introdb',
  });
  assert.deepEqual(introDbToSkips({
    intro: [{ start_ms: 100000, end_ms: 250000 }],
    credits: [{ start_ms: 180000, end_ms: 260000 }],
  }, 240), {});

  // Picks the first valid segment if an earlier candidate does not fit duration
  const fallbackSeg = introDbToSkips({
    intro: [
      { start_ms: 1400000, end_ms: 1500000 }, // exceeds 1420s
      { start_ms: 60000, end_ms: 150000 }, // fits
    ],
  }, 1420);
  assert.deepEqual(fallbackSeg, { intro: { start: 60, end: 150 }, source: 'introdb' });

  // Defensive against malformed inputs & non-positive duration
  for (const junk of [null, undefined, 'str', 42, [], {}, { intro: [{ start_ms: -5, end_ms: 20000 }] }, { intro: [{ start_ms: 50000, end_ms: 10000 }] }, { credits: [{ start_ms: null, end_ms: 50000 }] }]) {
    assert.deepEqual(introDbToSkips(junk, 2800), {});
  }
  assert.equal(parseIntroDbPayload({ preview: [{ start_ms: 1000, end_ms: 5000 }] }), null);
  assert.deepEqual(introDbToSkips(breakingBadS1E2, 0), {});
  assert.deepEqual(introDbToSkips(breakingBadS1E2, Number.NaN), {});
});

test('TheIntroDB caches hits (7d), caches 204/404 "none" (1d), deduplicates in-flight, and respects 429 without retrying', async () => {
  resetIntroDbState();
  const storage = memStorage();
  let fakeNow = 1_700_000_000_000;
  let calls = 0;

  // 1) 200 hit is cached per episode and re-validated against duration without re-fetching
  const hitFetch = (async () => {
    calls++;
    return mockResp(200, {
      intro: [{ start_ms: 314499, end_ms: 331126 }],
      credits: [{ start_ms: 2848809, end_ms: null }],
    });
  }) as unknown as typeof fetch;

  const q = { type: 'series' as const, imdbId: 'tt0903747', season: 1, episode: 2, duration: 2890 };
  const [a, b] = await Promise.all([
    fetchIntroDb(q, { fetch: hitFetch, storage, now: () => fakeNow }),
    fetchIntroDb(q, { fetch: hitFetch, storage, now: () => fakeNow }),
  ]);
  assert.equal(calls, 1, 'concurrent calls share one in-flight request');
  assert.deepEqual(a.intro, { start: 314.499, end: 331.126 });
  assert.deepEqual(b.intro, { start: 314.499, end: 331.126 });

  // Cached hit with a shorter copy filters out credits that no longer fit, with 0 network calls
  const shorter = await fetchIntroDb({ ...q, duration: 2500 }, { fetch: hitFetch, storage, now: () => fakeNow + 60_000 });
  assert.equal(calls, 1);
  assert.deepEqual(shorter.intro, { start: 314.499, end: 331.126 });
  assert.equal(shorter.credits, undefined);

  // After 7 days hit expires and fetches again
  fakeNow += INTRODB_HIT_TTL_MS + 1000;
  await fetchIntroDb(q, { fetch: hitFetch, storage, now: () => fakeNow });
  assert.equal(calls, 2);

  // 2) 204 and 404 cache 'none' for 1 day
  let noneCalls = 0;
  const noneFetch = (async () => {
    noneCalls++;
    return mockResp(noneCalls === 1 ? 204 : 404);
  }) as unknown as typeof fetch;

  const qNone = { type: 'movie' as const, imdbId: 'tt9999999', duration: 5400 };
  assert.deepEqual(await fetchIntroDb(qNone, { fetch: noneFetch, storage, now: () => fakeNow }), {});
  assert.equal(noneCalls, 1);
  assert.deepEqual(await fetchIntroDb(qNone, { fetch: noneFetch, storage, now: () => fakeNow + INTRODB_NONE_TTL_MS - 1000 }), {});
  assert.equal(noneCalls, 1, 'negative cache suppresses repeat requests for 1 day');
  fakeNow += INTRODB_NONE_TTL_MS + 1000;
  assert.deepEqual(await fetchIntroDb(qNone, { fetch: noneFetch, storage, now: () => fakeNow }), {});
  assert.equal(noneCalls, 2, 'negative cache expires after 1 day');

  // 3) 429 rate limit: never retries in a loop, enters cooldown, does NOT cache 'none' for 1 day
  let rlCalls = 0;
  const rlFetch = (async () => {
    rlCalls++;
    if (rlCalls === 1) return mockResp(429, null, { 'retry-after': '120' });
    return mockResp(200, { intro: [{ start_ms: 30000, end_ms: 90000 }] });
  }) as unknown as typeof fetch;

  const qRl = { type: 'series' as const, imdbId: 'tt1234567', season: 2, episode: 5, duration: 2700 };
  assert.deepEqual(await fetchIntroDb(qRl, { fetch: rlFetch, storage, now: () => fakeNow }), {});
  assert.equal(rlCalls, 1, '429 must never retry in a loop');
  // During 120s cooldown: no network call
  assert.deepEqual(await fetchIntroDb(qRl, { fetch: rlFetch, storage, now: () => fakeNow + 60_000 }), {});
  assert.equal(rlCalls, 1, 'stays quiet during 429 cooldown');
  // After cooldown: fetches normally because 429 was not cached as "none"
  fakeNow += 121_000;
  const recovered = await fetchIntroDb(qRl, { fetch: rlFetch, storage, now: () => fakeNow });
  assert.equal(rlCalls, 2);
  assert.deepEqual(recovered.intro, { start: 30, end: 90 });

  // Corrupted storage entry is ignored defensively
  storage.setItem('ac-introdb-imdb-tt0903747-s1e2', '{broken-json');
  const fromBadCache = await fetchIntroDb(q, { fetch: hitFetch, storage, now: () => fakeNow });
  assert.deepEqual(fromBadCache.intro, { start: 314.499, end: 331.126 });
  resetIntroDbState();
});

test('skip priority enforces chapters > AniSkip > TheIntroDB across mergeSkips and fetchSkipTimes', async () => {
  const fromChapters: SkipTimes = { intro: { start: 10, end: 100 }, source: 'chapters' };
  const fromAniSkip: SkipTimes = {
    intro: { start: 0, end: 90 },
    credits: 1300,
    creditsEnd: 1390,
    source: 'aniskip',
  };
  const fromIntroDb: SkipTimes = {
    intro: { start: 5, end: 95 },
    recap: { start: 0, end: 40 },
    credits: 1280,
    creditsEnd: 1410,
    source: 'introdb',
  };

  const merged = mergeSkips(fromChapters, fromAniSkip, fromIntroDb);
  assert.deepEqual(merged, {
    intro: { start: 10, end: 100 }, // chapters win
    recap: { start: 0, end: 40 }, // IntroDB fills missing recap
    credits: 1300, // AniSkip beats IntroDB
    creditsEnd: 1390, // AniSkip's creditsEnd preserved
    source: 'chapters',
  });

  // Without chapters, AniSkip wins over IntroDB and IntroDB fills missing fields
  const noChapters = mergeSkips({}, fromAniSkip, fromIntroDb);
  assert.deepEqual(noChapters, {
    intro: { start: 0, end: 90 },
    recap: { start: 0, end: 40 },
    credits: 1300,
    creditsEnd: 1390,
    source: 'aniskip',
  });

  // Live-action series skips AniSkip and merges chapters > TheIntroDB
  let aniCalled = 0;
  let introCalled = 0;
  const liveAction = await fetchSkipTimes(
    {
      type: 'series',
      imdbId: 'tt0903747',
      season: 1,
      episode: 2,
      duration: 2890,
      anime: false,
      chapters: [{ start: 2840, end: 2890, title: 'Credits' }],
    },
    {
      fetchAniSkip: async () => { aniCalled++; return fromAniSkip; },
      fetchIntroDb: async () => { introCalled++; return { intro: { start: 314.5, end: 331.1 }, credits: 2848.8, source: 'introdb' }; },
    },
  );
  assert.equal(aniCalled, 0);
  assert.equal(introCalled, 1);
  assert.deepEqual(liveAction, {
    intro: { start: 314.5, end: 331.1 },
    credits: 2840, // chapter credits win over IntroDB credits
    creditsEnd: 2890,
    source: 'chapters',
  });

  // Anime series merges chapters > AniSkip > TheIntroDB
  const ep = { id: 'tt123:1:1', season: 1, episode: 1, title: 'Ep 1', released: '2020-01-01' };
  const animeMerged = await fetchSkipTimes(
    {
      type: 'series',
      imdbId: 'tt123',
      season: 1,
      episode: 1,
      duration: 1420,
      anime: true,
      allEpisodes: [ep],
      currentEpisode: ep,
      chapters: [{ start: 10, end: 100, title: 'Opening' }],
    },
    {
      fetchAniSkip: async () => fromAniSkip,
      fetchIntroDb: async () => fromIntroDb,
    },
  );
  assert.deepEqual(animeMerged.intro, { start: 10, end: 100 });
  assert.equal(animeMerged.credits, 1300);
  assert.deepEqual(animeMerged.recap, { start: 0, end: 40 });
  assert.equal(animeMerged.source, 'chapters');

  // Movie uses TheIntroDB (never AniSkip)
  let movieIntroQuery: any = null;
  const movieSkips = await fetchSkipTimes(
    { type: 'movie', tmdbId: 603, duration: 8160 },
    {
      fetchAniSkip: async () => { throw new Error('must not call AniSkip for movies'); },
      fetchIntroDb: async (q) => { movieIntroQuery = q; return { credits: 7600, source: 'introdb' }; },
    },
  );
  assert.equal(movieIntroQuery?.tmdbId, 603);
  assert.equal(movieIntroQuery?.type, 'movie');
  assert.deepEqual(movieSkips, { credits: 7600, source: 'introdb' });

  // Complete file chapters skip all external lookups
  let externalCalls = 0;
  const completeChapters = await fetchSkipTimes(
    {
      type: 'series',
      imdbId: 'tt0903747',
      season: 1,
      episode: 2,
      duration: 1420,
      anime: true,
      allEpisodes: [ep],
      currentEpisode: ep,
      chapters: [
        { start: 0, end: 30, title: 'Recap' },
        { start: 30, end: 120, title: 'Opening' },
        { start: 1300, end: 1420, title: 'Ending' },
      ],
    },
    {
      fetchAniSkip: async () => { externalCalls++; return {}; },
      fetchIntroDb: async () => { externalCalls++; return {}; },
    },
  );
  assert.equal(externalCalls, 0);
  assert.equal(completeChapters.source, 'chapters');
});
