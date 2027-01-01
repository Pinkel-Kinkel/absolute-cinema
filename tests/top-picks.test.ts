import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfile,
  isNicheLocalItem,
  isRecommendationCatalog,
  isSeen,
  isUnwatchable,
  matchPercent,
  mergeSeedCandidates,
  recommend,
  seedTitle,
  selectSeeds,
  isTopPicksCatalog,
  shouldPrependNewBigFilms,
} from '../src/lib/recommend.ts';
import type { AppState, HistoryEntry, Item } from '../src/types.ts';

const NOW = new Date('2026-12-19T12:00:00Z');
const DAY = 86_400_000;

const movie = (id: string, extra: Partial<Item> = {}): Item => ({
  id,
  type: 'movie',
  name: `Title ${id}`,
  genres: ['Sci-Fi', 'Thriller'],
  year: '2020',
  released: '2020-05-10',
  originalLanguage: 'en',
  tmdbRating: 7.6,
  votes: 4000,
  votesSource: 'tmdb',
  popularity: 25,
  poster: 'https://example.invalid/p.jpg',
  ...extra,
});

const series = (id: string, extra: Partial<Item> = {}): Item => ({
  id,
  type: 'series',
  name: `Show ${id}`,
  genres: ['Mystery', 'Drama'],
  year: '2021',
  released: '2021-03-01',
  originalLanguage: 'en',
  tmdbRating: 8.1,
  votes: 1800,
  votesSource: 'tmdb',
  popularity: 25,
  poster: 'https://example.invalid/s.jpg',
  ...extra,
});

function hist(item: Item, opts: { finished?: boolean; eps?: number; daysAgo?: number; position?: number; duration?: number } = {}): HistoryEntry {
  const videos: HistoryEntry['videos'] = {};
  const eps = opts.eps ?? 0;
  for (let i = 1; i <= eps; i++) {
    videos[`${item.id}:1:${i}`] = { position: 2400, duration: 2400, finished: true, updatedAt: NOW.getTime() - (opts.daysAgo ?? 5) * DAY };
  }
  return {
    item,
    lastVideoId: item.id,
    position: opts.position ?? (opts.finished ? 7200 : 100),
    duration: opts.duration ?? 7200,
    updatedAt: NOW.getTime() - (opts.daysAgo ?? 5) * DAY,
    finished: Boolean(opts.finished),
    videos,
  };
}

function makeState(parts: Partial<AppState> = {}): AppState {
  return {
    history: {},
    ratings: {},
    items: {},
    myList: [],
    watchLog: [],
    seriesPrefs: {},
    profiles: [],
    activeProfile: 'p1',
    otherProfiles: {},
    settings: {} as AppState['settings'],
    ...parts,
  } as AppState;
}

test('seen and disliked filters match across IMDb id, TMDB id, stored items, title+year, and learned map', () => {
  const watchedDirect = movie('tt9000001', { imdbId: 'tt9000001', tmdbId: 501, name: 'Glass Orbit', year: '2019' });
  const watchedViaItems = movie('tt9000002', { imdbId: 'tt9000002', name: 'Quiet Signal', year: '2018' });
  const watchedImdbOnly = movie('tt9000003', { imdbId: 'tt9000003', name: 'Starlight Harbor', year: '2021' });
  const watchedMapped = series('tt9000004', { imdbId: 'tt9000004', name: 'Kaze Monogatari', year: '2022', anime: true, originalLanguage: 'ja', genres: ['Animation', 'Fantasy'] });
  const dislikedImdb = movie('tt9000005', { imdbId: 'tt9000005', tmdbId: 505, name: 'Boring Holiday', year: '2023', genres: ['Comedy', 'Family'] });

  const s = makeState({
    history: {
      tt9000001: hist(watchedDirect, { finished: true }),
      tt9000002: hist(watchedViaItems, { finished: true }),
      tt9000003: hist(watchedImdbOnly, { finished: true }),
      tt9000004: hist(watchedMapped, { eps: 4 }),
    },
    ratings: { tt9000005: -1, tt9000001: 2 },
    items: {
      tt9000001: watchedDirect,
      tt9000002: { ...watchedViaItems, tmdbId: 502 },
      tt9000005: dislikedImdb,
    },
  });

  const p = buildProfile(s, new Map([['tt9000004', 'tmdb:series:504']]));

  const candDirect = movie('tmdb:movie:501', { tmdbId: 501, name: 'מסלול זכוכית', originalName: 'Glass Orbit', year: '2019' });
  const candItems = movie('tmdb:movie:502', { tmdbId: 502, name: 'אות שקט', originalName: 'Different Localized Name', year: '2018' });
  const candTitleYear = movie('tmdb:movie:503', { tmdbId: 503, name: 'נמל אור כוכבים', originalName: 'Starlight Harbor', year: '2021' });
  const candMapped = series('tmdb:series:504', { tmdbId: 504, name: 'Wind Chronicles', year: '2022', anime: true, originalLanguage: 'ja', genres: ['Animation', 'Fantasy'] });
  const candDisliked = movie('tmdb:movie:505', { tmdbId: 505, name: 'חג משעמם', originalName: 'Boring Holiday', year: '2023', genres: ['Comedy', 'Family'] });
  const candFresh = movie('tmdb:movie:599', { tmdbId: 599, name: 'Neon Canyon', year: '2022' });

  assert.equal(isSeen(p, candDirect), true);
  assert.equal(isSeen(p, candItems), true);
  assert.equal(isSeen(p, candTitleYear), true);
  assert.equal(isSeen(p, candMapped), true);
  assert.equal(matchPercent(p, candDisliked), null);

  // Also deduplicates identical unseen candidate arriving under both IMDb and TMDB ids.
  const candFreshDup = movie('tt9000599', { imdbId: 'tt9000599', tmdbId: 599, name: 'Neon Canyon', year: '2022' });
  const out = recommend(p, [candDirect, candItems, candTitleYear, candMapped, candDisliked, candFresh, candFreshDup], 20, { now: NOW });
  assert.deepEqual(out.map((x) => x.tmdbId), [599]);
});

test('excludes unreleased films, in-cinema films, and niche local titles; allows day-1 digital and aired series', () => {
  const s = makeState({
    ratings: { tt1: 2, tt2: 2 },
    items: {
      tt1: movie('tt1', { genres: ['Sci-Fi', 'Action'] }),
      tt2: movie('tt2', { genres: ['Sci-Fi', 'Thriller'] }),
    },
  });
  const p = buildProfile(s);

  const notOutYet = movie('tmdb:movie:701', { tmdbId: 701, released: '2027-01-15', year: '2027' });
  const futureYearOnly = movie('tmdb:movie:702', { tmdbId: 702, released: undefined, year: '2027' });
  const inCinema = movie('tmdb:movie:703', { tmdbId: 703, released: '2026-12-10', year: '2026' }); // 9 days ago
  const streamingDay1 = movie('tmdb:movie:704', { tmdbId: 704, released: '2026-12-12', year: '2026' }); // 7 days ago, digital out
  const watchableFilm = movie('tmdb:movie:705', { tmdbId: 705, released: '2026-10-15', year: '2026' });
  const futureSeries = series('tmdb:series:706', { tmdbId: 706, released: '2027-02-01', year: '2027' });
  const airedSeries = series('tmdb:series:707', { tmdbId: 707, released: '2026-12-14', year: '2026' }); // 5 days ago
  const nicheLocal = movie('tmdb:movie:708', { tmdbId: 708, originalLanguage: 'tr', votes: undefined, votesSource: undefined, popularity: 80 });

  assert.equal(isUnwatchable(notOutYet, NOW), true);
  assert.equal(isUnwatchable(futureYearOnly, NOW), true);
  assert.equal(isUnwatchable(inCinema, NOW), true);
  assert.equal(isUnwatchable(streamingDay1, NOW, true), false);
  assert.equal(isUnwatchable(watchableFilm, NOW), false);
  assert.equal(isUnwatchable(futureSeries, NOW), true);
  assert.equal(isUnwatchable(airedSeries, NOW), false);
  assert.equal(isNicheLocalItem(nicheLocal), true);

  const out = recommend(
    p,
    [notOutYet, futureYearOnly, inCinema, streamingDay1, watchableFilm, futureSeries, airedSeries, nicheLocal],
    20,
    { now: NOW, isDigitalOut: (it) => it.tmdbId === 704 },
  );
  assert.deepEqual(out.map((x) => x.tmdbId).sort((a, b) => (a || 0) - (b || 0)), [704, 705, 707]);
});

test('selectSeeds orders strongest and most recent first, excludes dislikes, separates types, and honors genre', () => {
  const recentLoved = movie('tt101', { imdbId: 'tt101', tmdbId: 101, genres: ['Sci-Fi'] });
  const olderLoved = movie('tt102', { imdbId: 'tt102', tmdbId: 102, genres: ['Drama'] });
  const recentLiked = movie('tt103', { imdbId: 'tt103', tmdbId: 103, genres: ['Comedy'] });
  const recentFinished = movie('tt104', { imdbId: 'tt104', tmdbId: 104, genres: ['Action'] });
  const dislikedMovie = movie('tt105', { imdbId: 'tt105', tmdbId: 105, genres: ['Sci-Fi'] });
  const strongSeries = series('tt201', { imdbId: 'tt201', tmdbId: 201, genres: ['Crime'] });
  const weakSeries = series('tt202', { imdbId: 'tt202', tmdbId: 202, genres: ['Crime'] });
  const lovedAnime = series('tt301', { imdbId: 'tt301', tmdbId: 301, anime: true, originalLanguage: 'ja', genres: ['Animation', 'Action'] });

  const s = makeState({
    history: {
      tt101: hist(recentLoved, { finished: true, daysAgo: 3 }),
      tt102: hist(olderLoved, { finished: true, daysAgo: 300 }),
      tt103: hist(recentLiked, { finished: true, daysAgo: 5 }),
      tt104: hist(recentFinished, { finished: true, daysAgo: 1 }),
      tt105: hist(dislikedMovie, { finished: true, daysAgo: 1 }),
      tt201: hist(strongSeries, { eps: 5, daysAgo: 4 }),
      tt202: hist(weakSeries, { eps: 1, daysAgo: 1 }),
      tt301: hist(lovedAnime, { eps: 12, daysAgo: 2 }),
    },
    ratings: { tt101: 2, tt102: 2, tt103: 1, tt105: -1, tt301: 2 },
    items: {
      tt101: recentLoved, tt102: olderLoved, tt103: recentLiked, tt104: recentFinished,
      tt105: dislikedMovie, tt201: strongSeries, tt202: weakSeries, tt301: lovedAnime,
    },
  });

  const movieSeeds = selectSeeds(s, { type: 'movie', limit: 10, now: NOW });
  assert.deepEqual(movieSeeds.map((x) => x.item.id), ['tt101', 'tt102', 'tt103', 'tt104']); // a super like stays above a like, however old

  const dramaSeeds = selectSeeds(s, { type: 'movie', genre: 'Drama', limit: 10, now: NOW });
  assert.equal(dramaSeeds[0].item.id, 'tt102');

  const seriesSeeds = selectSeeds(s, { type: 'series', limit: 10, now: NOW });
  assert.deepEqual(seriesSeeds.map((x) => x.item.id), ['tt201', 'tt202']); // 5-ep strong beats 1-ep fallback

  const animeSeeds = selectSeeds(s, { type: 'anime', limit: 10, now: NOW });
  assert.deepEqual(animeSeeds.map((x) => x.item.id), ['tt301']);
});

test('co-occurrence across multiple seeds beats single-seed and secondary picks; popularity gives no boost', () => {
  const s = makeState({
    ratings: { s1: 2, s2: 2, s3: 2 },
    items: {
      s1: movie('s1', { genres: ['Sci-Fi', 'Thriller'] }),
      s2: movie('s2', { genres: ['Sci-Fi', 'Mystery'] }),
      s3: movie('s3', { genres: ['Thriller', 'Mystery'] }),
    },
  });
  const p = buildProfile(s);

  const multiSeedPick = movie('tmdb:movie:801', { tmdbId: 801, tmdbRating: 7.5, votes: 4000, popularity: 12 });
  const singleSeedPick = movie('tmdb:movie:802', { tmdbId: 802, tmdbRating: 7.5, votes: 4000, popularity: 500 });
  const seasonalSpike = movie('tmdb:movie:803', { tmdbId: 803, tmdbRating: 7.5, votes: 4000, popularity: 9500 });

  const { pool, co } = mergeSeedCandidates(
    [
      { seedKey: 'tmdb:movie:1', strength: 2.8, items: [singleSeedPick, multiSeedPick] },
      { seedKey: 'tmdb:movie:2', strength: 2.6, items: [multiSeedPick] },
      { seedKey: 'tmdb:movie:3', strength: 2.4, items: [multiSeedPick] },
    ],
    [seasonalSpike],
  );

  assert.equal(co.get('tmdb:movie:801')?.hits, 3);
  assert.equal(co.get('tmdb:movie:802')?.hits, 1);
  assert.equal(co.get('tmdb:movie:803'), undefined);

  const ranked = recommend(p, pool, 10, { co, now: NOW });
  assert.deepEqual(ranked.map((x) => x.tmdbId), [801, 802, 803]);
});

test('seedTitle respects tab filter and skips disliked titles', () => {
  const likedMovie = movie('tt810', { imdbId: 'tt810' });
  const likedSeries = series('tt820', { imdbId: 'tt820' });
  const dislikedSeries = series('tt821', { imdbId: 'tt821' });
  const s = makeState({
    ratings: { tt820: 1, tt810: 2, tt821: -1 },
    items: { tt810: likedMovie, tt820: likedSeries, tt821: dislikedSeries },
    history: { tt821: hist(dislikedSeries, { eps: 5, daysAgo: 0 }) },
  });
  assert.equal(seedTitle(s, (it) => it.type === 'series')?.id, 'tt820');
  assert.equal(seedTitle(s, (it) => it.type === 'movie')?.id, 'tt810');
});

test('Discover never prepends in-cinema newBigFilms onto Top Picks or Top Rated catalogs', () => {
  assert.equal(isRecommendationCatalog({ id: 'forYou', label: 'Top Picks for You' }), true);
  assert.equal(isRecommendationCatalog({ id: 'forYou', label: 'מומלץ בשבילך' }), true);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'forYou', label: 'Top Picks for You', builtinKind: 'forYou' }, '', 0), false);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'addon:watchly:movie:top-picks', label: 'Top Picks for You' }, '', 0), false);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'top', label: 'הכי מדורג בכל הזמנים', builtinKind: 'top' }, '', 0), false);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'popular', label: 'Popular', builtinKind: 'popular' }, '', 0), true);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'popular', label: 'פופולרי', builtinKind: 'popular' }, '', 0), true);
  assert.equal(shouldPrependNewBigFilms('movie', { id: 'addon:x:movie:new', label: 'New' }, '', 0), true);
  assert.equal(shouldPrependNewBigFilms('series', { id: 'addon:x:series:new', label: 'New' }, '', 0), false);
  assert.ok(isTopPicksCatalog({ id: 'addon:x:movie:picks', label: 'Top Picks for You' }));
  assert.ok(isTopPicksCatalog({ id: 'a', label: 'מומלץ בשבילך' }));
  assert.ok(!isTopPicksCatalog({ id: 'a', label: 'Because you watched Dark' }));
  assert.ok(!isTopPicksCatalog({ id: 'a', label: 'Popular' }));
  assert.equal(shouldPrependNewBigFilms('series', { id: 'popular', label: 'Popular', builtinKind: 'popular' }, '', 0), false);
});
