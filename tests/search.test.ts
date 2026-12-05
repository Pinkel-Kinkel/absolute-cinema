import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import type { IndexEntry, Item } from '../src/types';
import {
  dedupeSearchItems,
  filterObscureSearchResults,
  flipKeyboardLayout,
  isExactTitleMatch,
  isObscureSearchResult,
  pickDidYouMean,
  rankSearchResults,
  spellingVariants,
  suggestFromLocalIndex,
  typoFallbackQueries,
} from '../src/lib/searchRank.ts';

const mockCalls: string[] = [];
const mockMap = new Map<string, any>();
(globalThis as any).__searchTmdbMock = (url: string) => {
  mockCalls.push(url);
  for (const [needle, value] of mockMap.entries()) {
    if (url.includes(needle)) return Promise.resolve(value);
  }
  return Promise.resolve({ results: [] });
};

const HTTP_STUB = 'data:text/javascript,' + encodeURIComponent(
  'export function getJson(url) { return globalThis.__searchTmdbMock(url); }\n',
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/api/tmdb.ts')) {
      if (specifier === './http') return { url: HTTP_STUB, shortCircuit: true };
      if (specifier === './seasons') return nextResolve('./seasons.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { tmdbSearch, tmdbSuggest } = await import('../src/api/tmdb.ts');

function mkItem(patch: Partial<Item> & Pick<Item, 'id' | 'type' | 'name'>): Item {
  return { poster: 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/p.jpg', ...patch };
}

test('jojo ranks JoJo\'s Bizarre Adventure first over Jojo Rabbit and obscure shorts', () => {
  const jojoAnime = mkItem({
    id: 'tmdb:series:45790',
    tmdbId: 45790,
    type: 'series',
    name: "ההרפתקה המוזרה של ג'וג'ו",
    searchName: "JoJo's Bizarre Adventure",
    originalName: 'ジョジョの奇妙な冒険',
    year: '2012',
    votes: 1850,
    votesSource: 'tmdb',
    popularity: 210,
    originalLanguage: 'ja',
  });
  const jojoRabbit = mkItem({
    id: 'tmdb:movie:515001',
    tmdbId: 515001,
    type: 'movie',
    name: "ג'וג'ו ראביט",
    searchName: 'Jojo Rabbit',
    year: '2019',
    votes: 9600,
    votesSource: 'tmdb',
    popularity: 42,
    originalLanguage: 'en',
  });
  const obscureJojo = mkItem({
    id: 'tmdb:movie:999111',
    tmdbId: 999111,
    type: 'movie',
    name: 'Jojo',
    year: '1998',
    votes: 3,
    votesSource: 'tmdb',
    popularity: 0.6,
    originalLanguage: 'en',
  });

  const ranked = rankSearchResults('jojo', [obscureJojo, jojoRabbit, jojoAnime]);
  assert.equal(ranked[0].id, jojoAnime.id);
  assert.equal(ranked[1].id, jojoRabbit.id);
  assert.equal(ranked[2].id, obscureJojo.id);

  // Hebrew query also finds JoJo's Bizarre Adventure first
  const rankedHe = rankSearchResults("ג'וג'ו", [obscureJojo, jojoRabbit, jojoAnime]);
  assert.equal(rankedHe[0].id, jojoAnime.id);
});

test('popularity and IMDb votes rank famous titles above obscure same-name releases', () => {
  const parasite2019 = mkItem({
    id: 'tt6751668',
    imdbId: 'tt6751668',
    type: 'movie',
    name: 'Parasite',
    year: '2019',
  });
  const parasite1982 = mkItem({
    id: 'tt0084472',
    imdbId: 'tt0084472',
    type: 'movie',
    name: 'Parasite',
    year: '1982',
  });
  const parasyte2014 = mkItem({
    id: 'tt3358020',
    imdbId: 'tt3358020',
    type: 'series',
    name: 'Parasyte: The Maxim',
    year: '2014',
  });
  const votes = new Map<string, number>([
    ['tt6751668', 980000],
    ['tt3358020', 62000],
    ['tt0084472', 3200],
  ]);
  const ranked = rankSearchResults('parasite', [parasite1982, parasyte2014, parasite2019], votes);
  assert.deepEqual(ranked.map((x) => x.id), ['tt6751668', 'tt3358020', 'tt0084472']);
});

test('obscure filter drops niche regional and low-vote titles unless query matches title exactly', () => {
  const lionKing = mkItem({
    id: 'tmdb:movie:8587',
    tmdbId: 8587,
    type: 'movie',
    name: 'The Lion King',
    year: '1994',
    votes: 18200,
    votesSource: 'tmdb',
    popularity: 88,
    originalLanguage: 'en',
  });
  const nicheRegional = mkItem({
    id: 'tmdb:movie:888001',
    tmdbId: 888001,
    type: 'movie',
    name: 'King of Kotha',
    year: '2023',
    votes: 22,
    votesSource: 'tmdb',
    popularity: 4.5,
    originalLanguage: 'ml',
  });
  const ruffKanya = mkItem({
    id: 'tt9990001',
    imdbId: 'tt9990001',
    type: 'movie',
    name: 'Ruff and Tuff Kanya',
    year: '2026',
    originalLanguage: 'gu',
  });
  const famousIndian = mkItem({
    id: 'tmdb:movie:579974',
    tmdbId: 579974,
    type: 'movie',
    name: 'RRR',
    year: '2022',
    votes: 1450,
    votesSource: 'tmdb',
    popularity: 36,
    originalLanguage: 'te',
  });
  const zeroVoteShort = mkItem({
    id: 'tmdb:movie:888002',
    tmdbId: 888002,
    type: 'movie',
    name: 'King in the Alley',
    year: '2018',
    votes: 2,
    votesSource: 'tmdb',
    popularity: 0.7,
    originalLanguage: 'en',
  });
  const upcomingBlockbuster = mkItem({
    id: 'tmdb:movie:888003',
    tmdbId: 888003,
    type: 'movie',
    name: 'King of Tomorrow',
    year: '2026',
    votes: 4,
    votesSource: 'tmdb',
    popularity: 65,
    originalLanguage: 'en',
  });
  const votes = new Map<string, number>([['tt9990001', 2300]]);

  // Non-exact query "king": keeps famous + upcoming mainstream, drops niche regional & 2-vote short
  const filtered = filterObscureSearchResults(
    'king',
    [lionKing, nicheRegional, zeroVoteShort, upcomingBlockbuster],
    votes,
    2026,
  );
  assert.deepEqual(filtered.map((x) => x.id), [lionKing.id, upcomingBlockbuster.id]);

  // Regional Gujarati film with 2.3K IMDb votes dropped on partial query "ruff"
  assert.equal(isObscureSearchResult(ruffKanya, 'ruff', votes, 2026), true);
  // Exact title match keeps it!
  assert.equal(isExactTitleMatch('ruff and tuff kanya', ruffKanya), true);
  assert.equal(isObscureSearchResult(ruffKanya, 'Ruff and Tuff Kanya', votes, 2026), false);
  // Exact title match also keeps niche regional film when asked by full name
  assert.equal(isObscureSearchResult(nicheRegional, 'King of Kotha', votes, 2026), false);
  // Famous Indian crossover hit (1450 TMDB votes) is kept even on partial query
  assert.equal(isObscureSearchResult(famousIndian, 'rr', votes, 2026), false);
});

test('typo tolerance: spellingVariants, fallback queries, keyboard layout flip, and Did You Mean', () => {
  assert.ok(spellingVariants('parasite').includes('parasyte'));
  assert.ok(spellingVariants('intersteller').includes('interstellar'));
  assert.ok(spellingVariants('titen').includes('titan'));
  assert.ok(spellingVariants("ג'וג'ו").includes('גוגו'));

  assert.equal(flipKeyboardLayout('חםחם'), 'jojo');
  assert.equal(flipKeyboardLayout('ןמבקפאןםמ'), 'inception');
  assert.equal(flipKeyboardLayout('jojo חם'), null);

  assert.ok(typoFallbackQueries('incepton').includes('incep'));
  assert.ok(typoFallbackQueries('breking bad').includes('bad'));
  assert.ok(typoFallbackQueries('חםחם').includes('jojo'));

  const inception = mkItem({ id: 'tt1375666', type: 'movie', name: 'Inception', year: '2010' });
  const jojo = mkItem({ id: 'tmdb:series:45790', type: 'series', name: "JoJo's Bizarre Adventure", year: '2012' });
  assert.equal(pickDidYouMean('incepton', [inception]), 'Inception');
  assert.equal(pickDidYouMean('חםחם', [jojo], 'jojo'), "JoJo's Bizarre Adventure");
  // Exact or leading-word queries must not show a "Did you mean" banner
  assert.equal(pickDidYouMean('jojo', [jojo]), null);
  assert.equal(pickDidYouMean('Inception', [inception]), null);
});

test('dedupeSearchItems merges TMDB and Cinemeta duplicates keeping richest metadata', () => {
  const fromTmdb = mkItem({
    id: 'tmdb:movie:27205',
    tmdbId: 27205,
    type: 'movie',
    name: 'התחלה',
    searchName: 'Inception',
    year: '2010',
    votes: 36000,
    votesSource: 'tmdb',
    popularity: 120,
  });
  const fromCine = mkItem({
    id: 'tt1375666',
    imdbId: 'tt1375666',
    type: 'movie',
    name: 'Inception',
    year: '2010',
  });
  const merged = dedupeSearchItems([fromTmdb, fromCine]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'התחלה');
  assert.equal(merged[0].imdbId, 'tt1375666');
  assert.equal(merged[0].votes, 36000);
  assert.equal(merged[0].popularity, 120);
});

test('suggestFromLocalIndex returns instant deduplicated prefix and typo matches', () => {
  const idx: IndexEntry[] = [
    { n: 'Interstellar', id: 'tt0816692', t: 'movie', y: '2014' },
    { n: 'בין כוכבים', id: 'tt0816692', t: 'movie', y: '2014' },
    { n: 'Inception', id: 'tt1375666', t: 'movie', y: '2010' },
    { n: "JoJo's Bizarre Adventure", id: 'tt2359704', t: 'series', y: '2012' },
    { n: 'Breaking Bad', id: 'tt0903747', t: 'series', y: '2008' },
  ];
  assert.equal(suggestFromLocalIndex('intersteller', idx)[0]?.id, 'tt0816692');
  assert.equal(suggestFromLocalIndex('jojo', idx)[0]?.id, 'tt2359704');
  assert.equal(suggestFromLocalIndex('a', idx).length, 0);
});

test('tmdbSuggest is lightweight (no N+1 detail calls) and tmdbSearch localizes popular hits first', async () => {
  mockCalls.length = 0;
  mockMap.clear();
  mockMap.set('/search/multi?api_key=k1&query=jojo&language=he-IL', { results: [] });
  mockMap.set('/search/multi?api_key=k1&query=jojo&language=en-US', {
    results: [
      { id: 1, media_type: 'movie', title: 'Obscure Jojo', poster_path: '/a.jpg', popularity: 0.5, vote_count: 2 },
      { id: 45790, media_type: 'tv', name: "JoJo's Bizarre Adventure", poster_path: '/b.jpg', popularity: 210, vote_count: 1850, original_language: 'ja' },
    ],
  });
  mockMap.set('/tv/45790?api_key=k1&language=he-IL', { id: 45790, name: "ההרפתקה המוזרה של ג'וג'ו" });

  const fast = await tmdbSuggest('k1', 'he', 'jojo');
  assert.equal(fast.length, 2);
  // tmdbSuggest must NOT trigger per-item /tv/{id} detail calls
  assert.equal(mockCalls.some((u) => u.includes('/tv/45790')), false);

  mockCalls.length = 0;
  const full = await tmdbSearch('k1', 'he', 'jojo');
  const jojo = full.find((x) => x.tmdbId === 45790);
  assert.equal(jojo?.name, "ההרפתקה המוזרה של ג'וג'ו");
  assert.equal(jojo?.searchName, "JoJo's Bizarre Adventure");
  // Popular item (45790) was fetched before the obscure item (1)
  const tvCallIdx = mockCalls.findIndex((u) => u.includes('/tv/45790'));
  const movieCallIdx = mockCalls.findIndex((u) => u.includes('/movie/1'));
  assert.ok(tvCallIdx >= 0 && movieCallIdx >= 0 && tvCallIdx < movieCallIdx);
});

test('a season with no trailer falls back to its own openings/clips, never the show trailer', async () => {
  const { rankTrailerVideos } = await import('../src/lib/trailers.ts');
  const vids = [
    { site: 'YouTube', type: 'Opening Credits', key: 'op_key_0001', iso_639_1: 'ja' },
    { site: 'YouTube', type: 'Clip', key: 'clipkey0001', iso_639_1: 'en' },
  ] as any;
  assert.deepEqual(rankTrailerVideos(vids, 'he'), []);
  assert.deepEqual(rankTrailerVideos(vids, 'he', true), ['clipkey0001', 'op_key_0001']);
});
