// Seed-driven "Top Picks for You" pool builder shared by Discover and Browse home rows.
import { cinemetaCatalog } from './cinemeta';
import { getJson } from './http';
import { getMeta, knownItems, localizeSaved } from './meta';
import { imdbVotes } from './ratings';
import {
  fromTmdb,
  genreToTmdb,
  isNicheRegional,
  peekDigitalOut,
  peekImdbTmdbMap,
  resolveItemTmdbId,
  tmdbRecommendations,
  tmdbSimilar,
} from './tmdb';
import { isNicheLocal } from '../lib/nicheLocal.ts';
import { likesHolidayTitles } from '../lib/holiday.ts';
import { idleSave } from '../lib/idleSave.ts';
import {
  buildProfile,
  mergeSeedCandidates,
  matchPercent,
  mixRecent,
  isUnwatchable,
  mixSaved,
  savedPicks,
  prefersType,
  recommend,
  selectSeeds,
  setTasteEvidence,
  topGenres,
  withRecommendationVotes,
  type SeedCandidateList,
} from '../lib/recommend.ts';
import { addToSearchIndex, getState } from '../store';
import type { Item, Kind, Lang } from '../types';

export type ForYouType = 'movie' | 'series' | 'anime' | 'all';

export interface ForYouOptions {
  type: ForYouType;
  genre?: string;
  year?: string;
  cursor?: number;
  limit?: number;
}

export interface ForYouResult {
  items: Item[];
  hasMore: boolean;
  nextCursor: number;
}

const TMDB_API = 'https://api.themoviedb.org/3';
// More of the viewer's own titles asked means more picks that several of them agree on (18 titles: 7 of the first 24
// picks, 36 titles: 14), so one odd neighbour of one title no longer makes the row.
const SEEDS_PER_PAGE = typeof document !== 'undefined' && document.documentElement.classList.contains('tv') ? 24 : 36;
const RECENT_DAYS = 400;
const EVIDENCE_KEY = 'ac-taste-v1';
let evidence = new Map<string, number>();
try { evidence = new Map(JSON.parse(localStorage.getItem(EVIDENCE_KEY) || '[]')); setTasteEvidence(evidence); } catch { /* first run */ }
/** Remembered between visits, so a percentage does not change between opening the app and the row's refresh. */
function keepEvidence(co: ReadonlyMap<string, { hits: number }>) {
  const next = new Map(evidence);
  for (const [k, c] of co) { if (k.startsWith('ty:')) continue; const hits = Math.max(c.hits, next.get(k) || 0); next.delete(k); next.set(k, hits); }
  evidence = new Map([...next].slice(-1500));
  setTasteEvidence(evidence);
  idleSave(EVIDENCE_KEY, () => JSON.stringify([...evidence]));
}

const VALID_GENRES: Record<Exclude<ForYouType, 'all'>, readonly string[]> = {
  movie: [
    'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
    'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'War', 'Western',
  ],
  series: [
    'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
    'Family', 'Fantasy', 'Kids', 'Mystery', 'Reality-TV', 'Sci-Fi', 'War', 'Western',
  ],
  anime: ['Action', 'Adventure', 'Comedy', 'Crime', 'Drama', 'Family', 'Fantasy', 'Mystery', 'Sci-Fi'],
};

function matchesForYouType(it: Item, type: ForYouType): boolean {
  if (type === 'all') return true;
  if (type === 'anime') return !!it.anime;
  if (type === 'movie') return it.type === 'movie' && !it.anime;
  return it.type === 'series' && !it.anime;
}

function matchesGenre(it: Item, genre: string): boolean {
  if (!genre) return true;
  const g = genre.toLowerCase();
  return (it.genres || []).some((x) => {
    const lx = x.toLowerCase();
    return lx === g || (g === 'sci-fi' && lx === 'science fiction') || (g === 'science fiction' && lx === 'sci-fi');
  });
}

function tmdbDiscoverTop(opts: {
  key: string;
  lang: Lang;
  kind: Kind;
  anime: boolean;
  genre: string;
  year: string;
  page: number;
  /** what many people watch, instead of the best rated */
  popular?: boolean;
  since?: string;
}): Promise<{ items: Item[]; hasMore: boolean }> {
  const { key, lang, kind, anime, genre, year, page, popular, since } = opts;
  const t = kind === 'movie' ? 'movie' : 'tv';
  const bearer = key.startsWith('eyJ');
  const gId = genre ? genreToTmdb(kind, genre) : undefined;
  let withGenres: string | number | undefined = gId;
  if (anime) withGenres = gId && gId !== 16 ? `16,${gId}` : '16';
  const minVotes = anime ? (year ? 60 : 200) : kind === 'movie' ? (year ? 250 : 1000) : (year ? 100 : 300);

  const qs = new URLSearchParams();
  if (!bearer) qs.set('api_key', key);
  const params: Record<string, string | number | undefined> = {
    language: lang === 'he' ? 'he-IL' : 'en-US',
    page,
    include_adult: 'false',
    sort_by: popular ? 'popularity.desc' : 'vote_average.desc',
    'vote_count.gte': popular ? (kind === 'movie' ? 300 : 100) : minVotes,
    [kind === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte']: since,
    with_genres: withGenres,
    with_original_language: anime ? 'ja' : undefined,
    without_genres: genre === 'Documentary' ? undefined : '99,10755',
    ...(year ? (t === 'movie' ? { primary_release_year: year } : { first_air_date_year: year }) : {}),
  };
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  return getJson(`${TMDB_API}/discover/${t}?${qs}`, { auth: bearer ? `Bearer ${key}` : undefined, ttl: 1800 })
    .then((j: any) => {
      const items: Item[] = (j.results || [])
        .filter((r: any) => r.poster_path && !isNicheRegional(r) && !isNicheLocal(r))
        .map((r: any) => fromTmdb(r, kind));
      const totalPages = Math.min(Number(j.total_pages) || 1, 50);
      return { items, hasMore: page < totalPages && items.length > 0 };
    })
    .catch(() => ({ items: [] as Item[], hasMore: false }));
}

/** A film saved without its release date may still be in cinemas only: its details tell. */
async function watchableNow(items: Item[]): Promise<Item[]> {
  const lately = new Date().getFullYear() - 1;
  const ok = await Promise.all(items.map(async (it) => {
    if (it.type !== 'movie' || it.released || !it.year || Number(it.year) < lately) return true;
    const m = await getMeta(it.type, it.id).catch(() => null);
    return !!m && !isUnwatchable({ type: it.type, year: it.year, released: m.releaseDate || m.released, digitalDate: m.digitalDate });
  }));
  return items.filter((_, i) => ok[i]).slice(0, 10);
}

/** Builds a personalized, watchable recommendation page driven by the user's own strongest/recent titles. */
export async function fetchForYouRecommendations(opts: ForYouOptions): Promise<ForYouResult> {
  const { type, genre = '', year = '', cursor = 0, limit = 48 } = opts;
  const state = getState();
  const { tmdbKey, lang } = state.settings;
  const imdbToTmdb = peekImdbTmdbMap();
  const profile = buildProfile(state, imdbToTmdb);
  const itemMatches = (it: Item) =>
    Boolean(it.poster) && matchesForYouType(it, type) && matchesGenre(it, genre) && (!year || it.year === year);

  if (tmdbKey) {
    const seeds = selectSeeds(state, {
      type,
      genre,
      limit: SEEDS_PER_PAGE,
      offset: cursor * SEEDS_PER_PAGE,
      imdbToTmdb,
    });

    // Resolve seed TMDB ids and fetch their TMDB /recommendations in parallel (24h cached).
    const seedTask = Promise.all(seeds.map(async (sd): Promise<SeedCandidateList | null> => {
      const resolved = await resolveItemTmdbId(tmdbKey, lang, sd.item).catch(() => null);
      if (!resolved) return null;
      const seedKey = `tmdb:${resolved.type}:${resolved.tmdbId}`;
      // Ensure resolved seed itself is in `seen` even if history only had its IMDb id.
      profile.seen.add(seedKey);
      let recs = await tmdbRecommendations(tmdbKey, lang, resolved.type, resolved.tmdbId).catch(() => [] as Item[]);
      let weightScale = 1;
      if (!recs.length) {
        recs = await tmdbSimilar(tmdbKey, lang, resolved.type, resolved.tmdbId).catch(() => [] as Item[]);
        weightScale = 0.35;
      }
      return { seedKey, strength: sd.strength, sure: sd.sure, items: recs, weightScale };
    }));

    // Small secondary timeless top-rated source only (never popular-this-week / seasonal hype).
    const secPage = cursor + 1;
    const secTasks: Promise<{ items: Item[]; hasMore: boolean }>[] = [];
    if (type === 'all') {
      const primary = prefersType(profile);
      const other: Kind = primary === 'movie' ? 'series' : 'movie';
      secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind: primary, anime: false, genre, year, page: secPage }));
      secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind: other, anime: false, genre, year, page: secPage }));
      if ((profile.w.get('anime') || 0) > 2) {
        secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind: 'series', anime: true, genre, year, page: secPage }));
      }
    } else {
      const kind: Kind = type === 'movie' ? 'movie' : 'series';
      const anime = type === 'anime';
      if (genre) {
        secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime, genre, year, page: secPage }));
        if (year && cursor === 0) {
          secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime, genre, year, page: secPage + 1 }));
        }
      } else {
        secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime, genre: '', year, page: secPage }));
        const favCount = cursor === 0 ? 2 : 1;
        const favGenres = profile.signals >= 2
          ? topGenres(profile, 3).filter((g) => VALID_GENRES[type].includes(g)).slice(0, favCount)
          : [];
        for (const g of favGenres) {
          secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime, genre: g, year, page: secPage }));
        }
      }
    }

    // one year asked for: its well-known titles too, the viewer's own titles lead to only a few of them
    if (year) {
      const kinds: Kind[] = type === 'all' ? ['movie', 'series'] : [type === 'movie' ? 'movie' : 'series'];
      for (const kind of kinds) for (const p of [1, 2]) secTasks.push(tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime: type === 'anime', genre, year, page: cursor * 2 + p, popular: true }));
    }
    // something from this year among the picks
    const since = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10);
    const recentTask = year || cursor ? Promise.resolve([] as Item[]) : Promise.all((type === 'all' ? ['movie', 'series'] as Kind[] : [type === 'movie' ? 'movie' : 'series'] as Kind[])
      .flatMap((kind) => [1, 2].map((p) => tmdbDiscoverTop({ key: tmdbKey, lang, kind, anime: type === 'anime', genre, year: '', page: p, popular: true, since })))).then((r) => r.flatMap((x) => x.items).filter(itemMatches));

    const [seedListsRaw, secSettled] = await Promise.all([seedTask, Promise.all(secTasks)]);
    const seedLists = seedListsRaw.filter((x): x is SeedCandidateList => Boolean(x));
    const secondary = secSettled.flatMap((r) => r.items);

    // Refresh seen with any IMDb -> TMDB pairs newly learned during seed resolution.
    const updatedMap = peekImdbTmdbMap();
    for (const [imdb, tmdbKeyStr] of updatedMap) {
      if (profile.seen.has(imdb)) profile.seen.add(tmdbKeyStr);
      if (profile.disliked.has(imdb)) profile.disliked.add(tmdbKeyStr);
    }

    const { pool: rawPool, co } = mergeSeedCandidates(seedLists, secondary, itemMatches);
    keepEvidence(co);
    const ttIds = rawPool.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id));
    const votes = ttIds.length ? await imdbVotes(ttIds).catch(() => new Map<string, number>()) : new Map<string, number>();
    const pool = ttIds.length ? withRecommendationVotes(rawPool, votes) : rawPool;

    const rules = { co, noHoliday: !likesHolidayTitles(state), isDigitalOut: (it: Item) => Boolean(it.tmdbId && peekDigitalOut(it.tmdbId)) };
    let ranked = recommend(profile, pool, limit, { ...rules, tasteFirst: !year });
    // within one year the choice is small: what fits the viewer comes before what is merely well known
    if (year) { const fits = (it: Item) => (matchPercent(profile, it) ?? 0) >= 65; ranked = [...ranked.filter(fits), ...ranked.filter((it) => !fits(it))]; }
    // (of the newest, only what fits the viewer's taste)
    if (!year && !cursor) ranked = mixRecent(ranked, recommend(profile, await recentTask, 24, rules).filter((it) => (matchPercent(profile, it) ?? 0) >= 75), since).slice(0, limit);
    if (!cursor) {
      const mine = await watchableNow(savedPicks(profile, state, rules.isDigitalOut).filter(itemMatches).slice(0, 14));
      if (mine.length) ranked = mixSaved(ranked, await localizeSaved(mine, lang).catch(() => mine)).slice(0, limit);
    }
    addToSearchIndex(ranked);

    const moreSeeds = seeds.length >= SEEDS_PER_PAGE;
    const moreSec = secSettled.some((r) => r.hasMore);
    return {
      items: ranked,
      hasMore: cursor < 8 && (moreSeeds || moreSec) && ranked.length > 0,
      nextCursor: cursor + 1,
    };
  }

  // Fallback without TMDB key: Cinemeta top-rated (never popular-this-week) + knownItems on page 0.
  const kind: Kind = type === 'all' ? prefersType(profile) : type === 'movie' ? 'movie' : 'series';
  const tasks: Promise<Item[]>[] = [];
  if (genre) {
    tasks.push(cinemetaCatalog(kind, 'imdbRating', { genre, skip: cursor }).catch(() => []));
  } else if (type === 'anime') {
    tasks.push(cinemetaCatalog('series', 'imdbRating', { genre: 'Animation', skip: cursor }).catch(() => []));
  } else {
    tasks.push(cinemetaCatalog(kind, 'imdbRating', { skip: cursor }).catch(() => []));
    const fav = profile.signals >= 2 ? topGenres(profile, 2) : [];
    for (const g of fav) tasks.push(cinemetaCatalog(kind, 'imdbRating', { genre: g, skip: cursor }).catch(() => []));
  }
  const settled = await Promise.all(tasks);
  let pool: Item[] = settled.flat().filter(itemMatches);
  if (cursor === 0) {
    pool = [...pool, ...knownItems().filter(itemMatches)];
  }
  const ttIds = pool.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id));
  const votes = ttIds.length ? await imdbVotes(ttIds).catch(() => new Map<string, number>()) : new Map<string, number>();
  pool = withRecommendationVotes(pool, votes);
  let ranked = recommend(profile, pool, limit, { noHoliday: !likesHolidayTitles(state) });
  if (lang === 'he' && ranked.length) ranked = await localizeSaved(ranked, 'he').catch(() => ranked);
  addToSearchIndex(ranked);
  const maxLen = Math.max(0, ...settled.map((a) => a.length));
  return {
    items: ranked,
    hasMore: maxLen >= 20 && cursor < 400 && ranked.length > 0,
    nextCursor: cursor + Math.max(maxLen, 50),
  };
}
