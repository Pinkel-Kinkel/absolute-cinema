// Learns taste from what you watched, finished, liked, disliked and saved,
// then scores titles by genre, director, cast, decade and anime-ness.
import type { AppState, Item } from '../types';
import { isNicheLocal } from './nicheLocal.ts';
import { tooEarlyForDigital } from './qualityGate.ts';
import { storyKeysSeen } from './stories.ts';
import { isHolidayTitle } from './holiday.ts';
import { savedKeys } from './savedDedupe.ts';

/** `like`: how much this title says about the taste, 1 = loved, negative = disliked. */
type Sig = { f: Map<string, number>; sq: Record<string, number>; v: number; like: number };
export type Profile = { sigs: Sig[]; /** how liked the viewer's titles are on average */ meanLike: number; w: Map<string, number>; signals: number; total: number; norm: number; tasteNorm: number; seen: Set<string>; disliked: Set<string>; languages: Map<string, number>; languageTotal: number };
export interface CoOccurrence { score: number; hits: number }
/** `sure`: 1 for a title the viewer liked, less for one only watched. */
export interface SeedEntry { item: Item; strength: number; rating: number; updatedAt: number; sure: number }
export interface SeedCandidateList {
  seedKey: string;
  strength: number;
  items: Item[];
  weightScale?: number;
  /** How much this title counts as one of "several of yours lead here" (default 1). */
  sure?: number;
}
export interface RecommendOptions {
  co?: ReadonlyMap<string, CoOccurrence>;
  now?: Date;
  isDigitalOut?: (it: Item) => boolean;
  /** Titles nobody's taste points at (all-time lists) only fill the places the viewer's own titles leave empty. */
  tasteFirst?: boolean;
  /** Leave Christmas films out (viewers who never liked any). */
  noHoliday?: boolean;
}

/** How many of the viewer's own titles lead to each title (key -> count), from the last Top Picks. */
let evidence: ReadonlyMap<string, number> = new Map();
export function setTasteEvidence(m: ReadonlyMap<string, number>) { evidence = m; }

function genreKey(g: string) {
  const key = g.trim().toLowerCase().replace(/[ -]/g, '');
  const aliases: Record<string, string> = { sciencefiction: 'Sci-Fi', scifi: 'Sci-Fi', scifiandfantasy: 'Sci-Fi', 'scifi&fantasy': 'Sci-Fi', actionandadventure: 'Action', 'action&adventure': 'Action' };
  return aliases[key] || g.trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
const coreFeature = (k: string) => k.startsWith('g:') || k.startsWith('y:') || k === 'anime';

function features(it: Item): [string, number][] {
  const f: [string, number][] = [];
  const genres = [...new Set((it.genres || []).map(genreKey))];
  for (const g of genres) f.push(['g:' + g, 1 / Math.sqrt(genres.length || 1)]);
  for (const d of (it.director || []).slice(0, 2)) f.push(['d:' + d, 1.4]);
  for (const c of (it.cast || []).slice(0, 4)) f.push(['c:' + c, 0.5]);
  if (it.year) f.push(['y:' + it.year.slice(0, 3), 0.35]);
  if (it.anime) f.push(['anime', 1.2]);
  f.push(['t:' + it.type, 0.4]);
  return f;
}

function keyOf(it: Item) { return it.imdbId || it.id; }
function languageOf(it: Item) { return it.originalLanguage?.trim().toLowerCase().split(/[-_]/)[0]; }

function normTitle(s?: string) {
  return (s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\u0590-\u05ff]+/g, '');
}

/** Every identity key for a title: own id, IMDb id, TMDB id, and (when a 4-digit year is known) normalized title+year. */
export function itemKeys(it: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId' | 'name' | 'originalName' | 'searchName' | 'year'>): string[] {
  const keys = new Set<string>(savedKeys(it));
  const m = /^tmdb:(?:(movie|series|tv):)?(\d+)$/i.exec(it.id);
  if (m) keys.add(`tmdb:${it.type}:${Number(m[2])}`);
  const yr = it.year && /^\d{4}/.test(it.year) ? it.year.slice(0, 4) : '';
  if (yr) {
    for (const n of [it.name, it.originalName, it.searchName]) {
      const nt = normTitle(n);
      if (nt.length >= 2) keys.add(`ty:${it.type}:${nt}:${yr}`);
    }
  }
  return [...keys];
}

export function isSeen(p: Pick<Profile, 'seen'>, it: Item): boolean {
  return itemKeys(it).some((k) => p.seen.has(k));
}

export function isDisliked(p: Pick<Profile, 'disliked'>, it: Item): boolean {
  return itemKeys(it).some((k) => p.disliked.has(k));
}

/** True for titles that cannot be watched yet: unreleased dates/years, or movies still in their cinema window. */
export function isUnwatchable(
  it: Pick<Item, 'type' | 'released' | 'year'> & { digitalDate?: string },
  now = new Date(),
  digitalOut = false,
): boolean {
  if (it.released && /^\d{4}-\d{2}-\d{2}/.test(it.released)) {
    if (it.type === 'movie') return !digitalOut && tooEarlyForDigital(it.released, now, it.digitalDate);
    const d = Date.parse(it.released.slice(0, 10) + 'T00:00:00Z');
    if (Number.isFinite(d) && d > now.getTime()) return true;
  }
  if (it.year && /^\d{4}/.test(it.year) && Number(it.year.slice(0, 4)) > now.getFullYear()) return true;
  return false;
}

/** Niche local titles (non-en/he/anime with few ratings) stay out of recommendations. */
export function isNicheLocalItem(it: Pick<Item, 'type' | 'name' | 'originalLanguage' | 'votes' | 'anime' | 'genres'>): boolean {
  return isNicheLocal({
    original_language: it.originalLanguage,
    vote_count: it.votes,
    genre_ids: it.anime || (it.genres || []).includes('Animation') ? [16] : [],
    name: it.type === 'series' ? it.name : undefined,
  });
}

function mergeItem(a: Item, b?: Item): Item {
  if (!b) return a;
  return {
    ...b,
    ...a,
    imdbId: a.imdbId || b.imdbId,
    tmdbId: a.tmdbId ?? b.tmdbId,
    originalName: a.originalName || b.originalName,
    searchName: a.searchName || b.searchName,
    originalLanguage: a.originalLanguage || b.originalLanguage,
    year: a.year || b.year,
    released: a.released || b.released,
    genres: a.genres?.length ? a.genres : b.genres,
    cast: a.cast?.length ? a.cast : b.cast,
    director: a.director?.length ? a.director : b.director,
    anime: a.anime ?? b.anime,
    poster: a.poster || b.poster,
    background: a.background || b.background,
    imdbRating: a.imdbRating ?? b.imdbRating,
    tmdbRating: a.tmdbRating ?? b.tmdbRating,
    votes: a.votes ?? b.votes,
    votesSource: a.votesSource ?? b.votesSource,
  };
}

function addAllKeys(set: Set<string>, it: Item, imdbToTmdb?: ReadonlyMap<string, string>) {
  for (const k of itemKeys(it)) set.add(k);
  if (imdbToTmdb) {
    const imdb = it.imdbId || (/^tt\d+$/.test(it.id) ? it.id : undefined);
    const mapped = imdb ? imdbToTmdb.get(imdb) : undefined;
    if (mapped) set.add(mapped);
  }
}

// ---- What a title says about the viewer's taste ----
// A like or a super like says it outright. A title only watched was fine, not more: it counts for little once the
// viewer rates titles, and for more when they kept going with its film series or watched a lot of the show.
const RATED_ENOUGH = 10;
/** 0 = this viewer never likes anything (then what they finished is all there is to go by), 1 = their likes speak for them. */
function ratesTitles(s: Pick<AppState, 'ratings'>): number {
  return Math.min(1, Object.values(s.ratings || {}).filter((v) => v > 0).length / RATED_ENOUGH);
}
/** "Harry Potter and the Goblet of Fire", "John Wick: Chapter 4", "Toy Story 3" -> the name their film series shares. */
export function filmSeriesKey(it: Pick<Item, 'name' | 'originalName' | 'searchName'>): string {
  const full = (it.searchName || it.originalName || it.name || '').toLowerCase().replace(/^the /, '');
  let k = full.split(/:| [-–—] /)[0];
  k = k.replace(/^(\S+ \S+) and the .*/, '$1');
  k = k.replace(/[\s,]+(part|chapter|episode|vol\.?|volume)\s+\S+$/, '').replace(/\s+(\d{1,2}|i{2,3}|iv|vi{0,3}|ix|x)$/, '').trim();
  return k.length >= 3 ? k : '';
}
/** Film series the viewer kept going with: two or more of the films finished. */
function followedFilmSeries(s: AppState): (it: Item) => boolean {
  const films = new Map<string, Set<string>>();
  for (const h of Object.values(s.history || {})) {
    if (h.item.type !== 'movie' || !h.finished) continue;
    const it = mergeItem(h.item, s.items?.[h.item.id]);
    const k = filmSeriesKey(it);
    if (k) films.set(k, (films.get(k) || new Set()).add(normTitle(it.searchName || it.originalName || it.name) + (it.year || '')));
  }
  return (it) => it.type === 'movie' && (films.get(filmSeriesKey(it))?.size || 0) >= 2;
}
/** Episodes that show a series was liked and not just tried. */
const MANY_EPISODES = 20;

export function buildProfile(s: AppState, imdbToTmdb?: ReadonlyMap<string, string>): Profile {
  const items = s.items || {};
  const history = s.history || {};
  const ratings = s.ratings || {};
  const myList = s.myList || [];

  // Map every known identity key to a single canonical bucket so tt + tmdb copies of one title don't double-count.
  const alias = new Map<string, string>();
  const sig = new Map<string, { it: Item; rating: number; seen: number; like: number }>();
  const resolveCanonical = (it: Item) => {
    const keys = itemKeys(it);
    let canon: string | undefined;
    for (const k of keys) { const hit = alias.get(k); if (hit) { canon = hit; break; } }
    if (!canon) canon = keyOf(it);
    for (const k of keys) alias.set(k, canon);
    return canon;
  };
  const raters = ratesTitles(s);
  const keptGoing = followedFilmSeries(s);
  // seen = the weight without any rating; like = the same on the 0..1 scale of the nearest-titles match
  const add = (it: Item | undefined, x: { rating?: number; seen?: number; like?: number }) => {
    if (!it) return;
    const k = resolveCanonical(it);
    const cur = sig.get(k);
    sig.set(k, {
      it: cur ? mergeItem(cur.it, it) : it,
      rating: x.rating ?? cur?.rating ?? 0,
      seen: Math.max(cur?.seen || 0, x.seen || 0),
      like: Math.max(cur?.like || 0, x.like || 0),
    });
  };
  /** From what it is worth to a viewer who never rates, to what it is worth next to their likes. */
  const fade = (alone: number, besideLikes: number) => alone + (besideLikes - alone) * raters;
  const seen = new Set<string>();
  const disliked = new Set<string>();
  const watched = new Map<string, Item>();
  const remember = (it: Item) => {
    const k = resolveCanonical(it);
    watched.set(k, mergeItem(it, watched.get(k)));
  };
  for (const h of Object.values(history)) {
    const merged = mergeItem(h.item, items[h.item.id]);
    remember(merged);
    addAllKeys(seen, merged, imdbToTmdb);
    for (const k of storyKeysSeen(h)) seen.add(k);
    const finishedEps = Object.values(h.videos || {}).filter((v) => v.finished).length;
    const more = merged.type === 'movie' ? h.finished && keptGoing(merged) : finishedEps >= MANY_EPISODES;
    const done = merged.type === 'movie' ? h.finished : finishedEps >= 3;
    const some = merged.type === 'movie' ? !!h.duration && h.position / h.duration > 0.3 : finishedEps >= 1;
    add(merged, more ? { seen: fade(2.5, 1.8), like: fade(0.9, MORE) } : done ? { seen: fade(2, 0.8), like: fade(0.85, OK) } : some ? { seen: 0.5, like: fade(0.5, 0.2) } : { seen: 0.2, like: fade(0.3, 0.1) });
  }
  for (const it of myList) add(mergeItem(it, items[it.id]), { seen: fade(1, 0.6), like: fade(0.6, 0.3) });
  for (const [id, v] of Object.entries(ratings)) {
    const it = items[id];
    if (!it) {
      seen.add(id);
      if (v === -1) disliked.add(id);
      continue;
    }
    remember(it);
    add(it, { rating: v });
    if (v === -1) { disliked.add(id); addAllKeys(disliked, it, imdbToTmdb); }
    seen.add(id);
    addAllKeys(seen, it, imdbToTmdb);
  }
  const w = new Map<string, number>();
  // every title you reacted to, kept as its own feature vector: the match compares a title with the ones
  // nearest to it, not with an average taste (the average matched popular titles as well as your own)
  const sigs: Sig[] = [];
  const worth = (x: { rating: number; seen: number; like: number }) => (x.rating === 2 ? { v: 5, like: 1 } : x.rating === 1 ? { v: 3, like: LIKE } : x.rating < 0 ? { v: -3, like: -1 } : { v: x.seen, like: x.like });
  for (const x of sig.values()) {
    const { it } = x, { v, like } = worth(x);
    if (!it.genres?.length || !v) continue;
    const f = new Map(simFeatures(it));
    const sq: Record<string, number> = {};
    for (const [k, x] of f) sq[k[0]] = (sq[k[0]] || 0) + x * x;
    sigs.push({ f, sq, v, like });
  }
  const meanLike = sigs.reduce((a, g) => a + g.like, 0) / Math.max(1, sigs.length);
  let total = 0;
  for (const x of sig.values()) {
    const { it } = x, { v } = worth(x);
    for (const [f, fw] of features(it)) {
      w.set(f, (w.get(f) || 0) + v * fw);
      total += Math.abs(v * fw);
    }
  }
  const norm = Math.sqrt([...w.values()].reduce((s, x) => s + x * x, 0));
  const tasteNorm = Math.sqrt([...w.entries()].filter(([k]) => coreFeature(k)).reduce((s, [, x]) => s + x * x, 0));
  const languages = new Map<string, number>();
  let languageTotal = 0;
  for (const it of watched.values()) {
    const lang = languageOf(it);
    if (!lang) continue;
    languages.set(lang, (languages.get(lang) || 0) + 1);
    languageTotal++;
  }
  return { sigs, meanLike, w, signals: sig.size, total, norm, tasteNorm, seen, disliked, languages, languageTotal };
}

/** Raw affinity of an item to the profile. */
export function affinity(p: Profile, it: Item) {
  let s = 0;
  for (const [f, fw] of features(it)) s += (p.w.get(f) || 0) * fw;
  return s;
}

// Common genres say little about taste (most popular titles are dramas), so a shared genre counts by how rare it is.
const GENRE_WEIGHT: Record<string, number> = { Drama: 0.45, Comedy: 0.6, Action: 0.65, Thriller: 0.7, Adventure: 0.75, Crime: 0.8, Romance: 0.85 };
function simFeatures(it: Item): [string, number][] {
  const f: [string, number][] = [];
  for (const g of new Set((it.genres || []).map(genreKey))) f.push(['g:' + g, GENRE_WEIGHT[g] ?? 1]);
  for (const d of (it.director || []).slice(0, 2)) f.push(['d:' + d, 1]);
  for (const c of (it.cast || []).slice(0, 4)) f.push(['c:' + c, 1.5]);
  if (it.year) f.push(['y:' + it.year.slice(0, 3), 0.4]);
  if (it.anime) f.push(['anime', 1.4]);
  f.push(['t:' + it.type, 0.35]);
  return f;
}

/**
 * How close a title is to the titles you reacted to: the 8 most similar (dislikes pull down), then up when the titles
 * around it are ones you liked and down when you only watched them. An even profile is left as it is.
 */
export function tasteScore(p: Profile, it: Item) {
  const f = simFeatures(it);
  const n = Math.sqrt(f.reduce((a, [, x]) => a + x * x, 0));
  if (!n) return 0;
  // compare only on what both titles know: a card without cast is not 'unlike' a film because the card lacks it
  const kinds = [...new Set(['g', 'a', 't', ...f.map(([k]) => k[0])])]; // anime or not is always known
  const sims: { s: number; v: number; like: number }[] = [];
  for (const g of p.sigs) {
    let dot = 0;
    for (const [k, x] of f) { const y = g.f.get(k); if (y) dot += x * y; }
    if (dot <= 0) continue;
    let gn = 0;
    for (const kind of kinds) gn += g.sq[kind] || 0;
    sims.push({ s: dot / (n * Math.sqrt(gn)), v: g.v, like: g.like });
  }
  sims.sort((a, b) => b.s - a.s);
  let num = 0, den = 0;
  for (const { s: sim, v } of sims.slice(0, TASTE_K)) { const w = Math.min(3, Math.abs(v)); num += sim * Math.sign(v) * w; den += w; }
  // (the closest count most: the difference between a title's 1st and 20th neighbour is small, the 4th power brings it out)
  let liked = 0, near = 0;
  for (const { s: sim, like } of sims.slice(0, LIKE_K)) { const w = sim ** 4; liked += w * like; near += w; }
  // few close titles is weaker evidence than many
  return num / Math.max(den, TASTE_K * 0.6) + (near ? (liked / near - p.meanLike) * LIKE_PULL * Math.min(1, sims.length / LIKE_K) : 0);
}
const TASTE_K = 8;
const LIKE_K = 20;
// measured on a real profile (liked titles hidden in turn): they come out above only-watched ones more often, and the match % keeps its scale
const LIKE_PULL = 0.25;
/** Next to a super like (1): a like, a film series or a long show kept going with, and a title only watched. */
const LIKE = 0.9, MORE = 0.65, OK = 0.4;


/** Netflix-style match percentage, or null when there is too little to go on. */
export function matchPercent(p: Profile, it: Item) {
  if (p.signals < 2 || !p.total || isDisliked(p, it) || !p.sigs.length) return null;
  // a title with no genres can't be judged at all: no percentage rather than an invented one
  if (!it.genres?.length) return null;
  const rating = (it.imdbRating || it.tmdbRating || 6.5) - 6.5;
  const x = onFullScale(p, tasteScore(p, it) * 10 + rating * 0.2, it);
  // Checked offline on a real profile (each liked/finished title hidden in turn, against 700 popular titles never
  // watched): it ranks the hidden title above an unwatched one 74% of the time (the old average-taste score: 52%, i.e. chance).
  // An ordinary popular title lands near 68%, the top 3% of them above 90%.
  // above 90 the scale flattens, so the best picks spread over 90-98 instead of all showing 98
  // a card that knows only its genres looks closer to everything, so it is read on its own scale
  const c = it.cast?.length ? MATCH_RICH : MATCH_SPARSE;
  const raw = x <= c.top ? 40 + 58 / (1 + Math.exp(-(x - c.center) * c.spread)) : 90 + 8 * (1 - Math.exp(-(x - c.top) / 2));
  const pct = Math.round(raw);
  const lang = languageOf(it);
  const unfamiliar = lang && p.languageTotal > 0 && (p.languages.get(lang) || 0) / p.languageTotal < 0.03;
  // two films can share every genre and nothing else: with genres alone to go by, a high number needs
  // the viewer's own titles to lead to this one
  const hits = Math.max(0, ...itemKeys(it).map((k) => evidence.get(k) || 0));
  const top = unfamiliar ? 72 : it.cast?.length || hits >= 2 ? 98 : hits ? 93 : GENRES_ONLY_TOP;
  // squeezed into the room below the ceiling rather than cut off there, so the titles still differ from one another
  const at = pct <= 68 ? pct : 68 + (pct - 68) * (top - 68) / 30;
  return Math.max(40, Math.min(top, Math.round(at)));
}
const GENRES_ONLY_TOP = 88;
// The more titles a profile has, the closer its nearest ones get, so the same film scores higher on a big profile.
// [titles in the profile, score of an ordinary popular title, score of the top 3%], measured on random parts of a large one.
// Without this every title showed ~40% until a profile had about a hundred titles.
const SCALE_RICH = [[3, 0.7, 1.8], [12, 0.9, 1.9], [35, 1.57, 2.65], [100, 2.26, 3.37], [450, 3.11, 4.09]];
const SCALE_SPARSE = [[3, 2.22, 5.0], [12, 2.96, 5.2], [35, 5.25, 7.19], [100, 6.57, 8.47], [450, 8.21, 9.8]];
/** A score from a small profile, moved onto the scale of a full one (little evidence also moves it less from the middle). */
function onFullScale(p: Pick<Profile, 'sigs'>, x: number, it: Item) {
  const t = it.cast?.length ? SCALE_RICH : SCALE_SPARSE;
  const full = t[t.length - 1];
  const n = Math.max(t[0][0], p.sigs.length);
  if (n >= full[0]) return x;
  const i = t.findIndex((r) => r[0] > n);
  const a = t[i - 1], b = t[i];
  const k = Math.log(n / a[0]) / Math.log(b[0] / a[0]);
  const mid = a[1] + (b[1] - a[1]) * k, top = a[2] + (b[2] - a[2]) * k;
  const sure = Math.min(1, 0.6 + n / 50);
  return full[1] + (x - mid) * (full[2] - full[1]) / (top - mid) * sure;
}
/** The taste score of a title that knows only its genres, moved onto the scale of a title with full cast,
 *  so lists mixing both are ordered the way their percentages read. */
function onRichScale(x: number, it: Item) {
  return it.cast?.length ? x : (x - MATCH_SPARSE.center) * MATCH_SPARSE.spread / MATCH_RICH.spread + MATCH_RICH.center;
}
// where an ordinary popular title lands (~68%), how fast it moves, and where it reaches 90% (top 3%)
const MATCH_RICH = { center: 2.89, spread: 1.9, top: 3.92 };
const MATCH_SPARSE = { center: 8.32, spread: 1.36, top: 9.78 };

// Indian regional cinema: a few thousand fan votes give 9+ ratings that say little next to
// films rated by hundreds of thousands. Only the ones that became real hits are recommended.
const REGIONAL_LANGS = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'mr', 'bn', 'pa', 'gu', 'or', 'as', 'ur']);

/**
 * Only titles enough people have rated get recommended. Vote counts and rating scales must come
 * from the same provider (TMDB counts are roughly a tenth of IMDb's).
 * IMDb: movies 10K+, series 5K+; a rating of 8.3+ needs 50K+ / 25K+; Indian regional titles 30K+.
 * TMDB: movies 800+, series 300+; 8.3+ needs 4,000+ / 1,500+; Indian regional titles 2,000+.
 */
export function recommendationEligible(it: Item) {
  if (Number.isFinite(it.votes) && it.votes! >= 0 && it.votesSource) {
    const imdb = it.votesSource === 'imdb';
    const series = it.type === 'series';
    const v = it.votes!;
    const min = imdb ? (series ? 5000 : 10000) : (series ? 300 : 800);
    if (v < min) return false;
    if (it.originalLanguage && REGIONAL_LANGS.has(it.originalLanguage) && v < (imdb ? 30000 : 2000)) return false;
    const rating = imdb ? it.imdbRating : it.tmdbRating;
    return !(rating != null && rating >= 8.3 && v < (imdb ? (series ? 25000 : 50000) : (series ? 1500 : 4000)));
  }
  // Missing vote data is not evidence of a reliable high rating.
  return Number.isFinite(it.popularity) && it.popularity! >= 30
    && !(it.originalLanguage && REGIONAL_LANGS.has(it.originalLanguage));
}

/** Lists that are not ranked by taste (fallbacks, "More like this"): titles with vote data must pass
 *  the rule; titles with no vote data at all (IMDb file not loaded) are kept rather than emptying the list. */
export function wellKnownEnough(it: Item) {
  return it.votesSource || Number.isFinite(it.popularity) ? recommendationEligible(it) : true;
}

/** Attach only confirmed IMDb counts; the ratings API uses zero for missing data. */
export function withRecommendationVotes(items: Item[], votes: ReadonlyMap<string, number>): Item[] {
  return items.map((it) => {
    const count = votes.get(keyOf(it));
    // Keep a known failing TMDB signal even if IMDb has a larger audience.
    if (it.votesSource === 'tmdb' && !recommendationEligible(it)) return it;
    return count != null && Number.isFinite(count) && count > 0
      ? { ...it, votes: count, votesSource: 'imdb' }
      : it;
  });
}

/** Enduring all-time vote reach (normalized to TMDB scale, never current/seasonal popularity). */
function voteReachBonus(it: Item): number {
  if (!Number.isFinite(it.votes) || !it.votes || it.votes <= 0 || !it.votesSource) return 0;
  const eff = it.votesSource === 'imdb' ? it.votes / 10 : it.votes;
  return Math.max(-0.5, Math.min(1.5, Math.log10(Math.max(100, eff)) - 3.0));
}

function lookupCo(co: ReadonlyMap<string, CoOccurrence> | undefined, keys: string[]): CoOccurrence | undefined {
  if (!co || !co.size) return undefined;
  let score = 0;
  let hits = 0;
  const seen = new Set<CoOccurrence>();
  for (const k of keys) {
    const hit = co.get(k);
    if (!hit || seen.has(hit)) continue;
    seen.add(hit);
    score += hit.score;
    hits += hit.hits;
  }
  return score > 0 || hits > 0 ? { score, hits } : undefined;
}

export function recommend(p: Profile, pool: Item[], limit = 24, opts: RecommendOptions = {}) {
  const now = opts.now ?? new Date();
  // Deduplicate candidates across id, IMDb id, TMDB id and title+year, keeping the richest metadata.
  const alias = new Map<string, string>();
  const deduped = new Map<string, { it: Item; keys: string[] }>();
  for (const raw of pool) {
    const keys = itemKeys(raw);
    let canon: string | undefined;
    for (const k of keys) { const hit = alias.get(k); if (hit) { canon = hit; break; } }
    if (!canon) {
      canon = keyOf(raw);
      deduped.set(canon, { it: raw, keys });
    } else {
      const cur = deduped.get(canon)!;
      cur.it = mergeItem(cur.it, raw);
      cur.keys = [...new Set([...cur.keys, ...keys])];
    }
    for (const k of keys) alias.set(k, canon);
  }

  const scored: { it: Item; s: number; own: boolean }[] = [];
  for (const { it, keys } of deduped.values()) {
    if (keys.some((k) => p.seen.has(k) || p.disliked.has(k))) continue;
    if (isUnwatchable(it, now, opts.isDigitalOut?.(it) ?? false)) continue;
    if (isNicheLocalItem(it)) continue;
    if (opts.noHoliday && isHolidayTitle(it)) continue;
    if (!recommendationEligible(it)) continue;

    const rating = (it.imdbRating || it.tmdbRating || 6.3) - 6.3;
    const lang = languageOf(it);
    const unfamiliar = lang && p.languageTotal > 0 && (p.languages.get(lang) || 0) / p.languageTotal < 0.03;
    const co = lookupCo(opts.co, keys);
    // Co-occurrence across several user seeds counts strongly; a single seed gives a gentle preference over fallback lists.
    const coBoost = co && co.score > 0
      ? 0.45 + Math.log1p(co.score) * 0.4 + Math.max(0, co.hits - 1) * 1.4
      : 0;
    const vb = voteReachBonus(it);
    // Subtract a profile-scaled penalty: multiplying negative scores would promote them.
    const penalty = unfamiliar ? Math.max(1, p.norm) * 2 : 0;
    const s = p.sigs.length
      ? coBoost + onRichScale(onFullScale(p, tasteScore(p, it) * 10 + rating * 0.2, it), it) * 0.8 + rating * 0.7 + vb * 1.5 - (unfamiliar ? 3 : 0)
      : coBoost + affinity(p, it) + rating * (p.total ? (p.total / Math.max(1, p.signals)) * 0.12 : 1) + vb * 1.2 - penalty;
    scored.push({ it, s, own: !!co && co.score > 0 });
  }
  return scored.sort((a, b) => (opts.tasteFirst ? Number(b.own) - Number(a.own) : 0) || b.s - a.s).slice(0, limit).map((x) => x.it);
}

/**
 * Picks the user's strongest and most recent positive titles as recommendation seeds
 * (loved/liked ratings, finished movies, series with 3+ finished episodes), strongest and most recent first.
 */
export function selectSeeds(
  s: AppState,
  opts: {
    type?: 'movie' | 'series' | 'anime' | 'all';
    genre?: string;
    limit?: number;
    offset?: number;
    now?: Date;
    imdbToTmdb?: ReadonlyMap<string, string>;
  } = {},
): SeedEntry[] {
  const { type = 'all', genre = '', limit = 12, offset = 0, now = new Date(), imdbToTmdb } = opts;
  const items = s.items || {};
  const history = s.history || {};
  const ratings = s.ratings || {};
  const myList = s.myList || [];
  const raters = ratesTitles(s);
  const keptGoing = followedFilmSeries(s);

  const disliked = new Set<string>();
  for (const [id, v] of Object.entries(ratings)) {
    if (v !== -1) continue;
    disliked.add(id);
    if (items[id]) addAllKeys(disliked, items[id], imdbToTmdb);
  }

  const rOrder = new Map<string, number>();
  const rKeys = Object.keys(ratings);
  rKeys.forEach((id, i) => rOrder.set(id, (i + 1) / Math.max(1, rKeys.length)));

  const alias = new Map<string, string>();
  type RawSeed = { item: Item; rating: number; finished: boolean; eps: number; partial: boolean; saved: boolean; updatedAt: number; rFrac: number };
  const buckets = new Map<string, RawSeed>();

  const matchesTargetType = (it: Item) => {
    if (type === 'all') return true;
    if (type === 'anime') return !!it.anime;
    if (type === 'movie') return it.type === 'movie' && !it.anime;
    return it.type === 'series' && !it.anime;
  };

  const touch = (raw: Item | undefined, fn: (cur: RawSeed) => void) => {
    if (!raw) return;
    const merged = mergeItem(raw, items[raw.id]);
    const keys = itemKeys(merged);
    if (imdbToTmdb) {
      const imdb = merged.imdbId || (/^tt\d+$/.test(merged.id) ? merged.id : undefined);
      const mapped = imdb ? imdbToTmdb.get(imdb) : undefined;
      if (mapped) keys.push(mapped);
    }
    if (keys.some((k) => disliked.has(k))) return;
    let canon: string | undefined;
    for (const k of keys) { const hit = alias.get(k); if (hit) { canon = hit; break; } }
    if (!canon) {
      canon = keyOf(merged);
      buckets.set(canon, { item: merged, rating: 0, finished: false, eps: 0, partial: false, saved: false, updatedAt: 0, rFrac: 0 });
    } else {
      buckets.get(canon)!.item = mergeItem(buckets.get(canon)!.item, merged);
    }
    for (const k of keys) alias.set(k, canon);
    fn(buckets.get(canon)!);
  };

  for (const h of Object.values(history)) {
    const eps = Object.values(h.videos || {}).filter((v) => v.finished).length;
    const partial = h.item.type === 'movie' && !h.finished && Boolean(h.duration && h.position / h.duration > 0.3);
    touch(h.item, (c) => {
      c.finished = c.finished || (h.item.type === 'movie' ? !!h.finished : eps >= 3);
      c.eps = Math.max(c.eps, eps);
      c.partial = c.partial || partial;
      c.updatedAt = Math.max(c.updatedAt, h.updatedAt || 0);
    });
  }
  for (const [id, v] of Object.entries(ratings)) {
    if (v <= 0) continue;
    touch(items[id], (c) => {
      c.rating = Math.max(c.rating, v);
      c.rFrac = Math.max(c.rFrac, rOrder.get(id) || 0);
    });
  }
  for (const it of myList) {
    touch(it, (c) => { c.saved = true; });
  }

  const nowMs = now.getTime();
  const targetGenre = genre ? genreKey(genre) : '';
  const hasGenre = (it: Item) => !targetGenre || (it.genres || []).some((g) => genreKey(g) === targetGenre);

  const scored: (SeedEntry & { strong: boolean; genreMatch: boolean; rFrac: number })[] = [];
  for (const b of buckets.values()) {
    if (!matchesTargetType(b.item)) continue;
    const strong = b.rating === 2 || b.rating === 1 || b.finished;
    const more = b.finished && (b.item.type === 'movie' ? keptGoing(b.item) : b.eps >= MANY_EPISODES);
    const base = (b.rating === 2 ? 3.0
      : b.rating === 1 ? 2.0
        : 0) || (b.finished ? 1.2 - (more ? 0.2 : 0.7) * raters
          : b.eps >= 1 ? 0.7 - 0.4 * raters
            : b.saved ? 0.6 - 0.3 * raters
              : b.partial ? 0.5 - 0.3 * raters
                : 0);
    if (!base) continue;
    const ageDays = b.updatedAt > 0 ? Math.max(0, (nowMs - b.updatedAt) / 864e5) : 180;
    // a like holds for years; what was only watched matters less as time goes by
    const rec = b.rating > 0
      ? 0.8 + 0.2 * (b.updatedAt > 0 ? Math.exp(-ageDays / 180) : b.rFrac)
      : 0.55 + 0.45 * Math.exp(-ageDays / 180);
    scored.push({
      item: b.item,
      strength: base * rec,
      sure: b.rating > 0 ? 1 : 1 - (more ? 0.3 : 0.65) * raters,
      rating: b.rating,
      updatedAt: b.updatedAt,
      strong,
      genreMatch: targetGenre ? hasGenre(b.item) : true,
      rFrac: b.rFrac,
    });
  }

  scored.sort((a, b) =>
    Number(b.genreMatch) - Number(a.genreMatch)
    || Number(b.strong) - Number(a.strong)
    || (b.strength - a.strength)
    || (b.updatedAt - a.updatedAt)
    || (b.rFrac - a.rFrac),
  );
  return scored.slice(offset, offset + limit).map(({ item, strength, rating, updatedAt, sure }) => ({ item, strength, rating, updatedAt, sure }));
}

/**
 * Combines per-seed recommendation lists and secondary fallback lists into one pool plus a co-occurrence map.
 * A title recommended by several distinct seeds accumulates both weighted score and hit count.
 */
export function mergeSeedCandidates(
  seedLists: SeedCandidateList[],
  secondary: Item[],
  filter?: (it: Item) => boolean,
): { pool: Item[]; co: Map<string, CoOccurrence> } {
  const byKey = new Map<string, { item: Item; score: number; hits: number; seeds: Set<string> }>();
  const keyAlias = new Map<string, string>();

  const upsert = (it: Item) => {
    const keys = itemKeys(it);
    let canon: string | undefined;
    for (const k of keys) { const hit = keyAlias.get(k); if (hit) { canon = hit; break; } }
    if (!canon) {
      canon = it.tmdbId ? `tmdb:${it.type}:${it.tmdbId}` : (it.imdbId || it.id);
      byKey.set(canon, { item: it, score: 0, hits: 0, seeds: new Set() });
    } else {
      byKey.get(canon)!.item = mergeItem(byKey.get(canon)!.item, it);
    }
    for (const k of keys) keyAlias.set(k, canon);
    return byKey.get(canon)!;
  };

  for (const list of seedLists) {
    const scale = list.weightScale ?? 1;
    list.items.forEach((it, idx) => {
      if (filter && !filter(it)) return;
      const entry = upsert(it);
      const posW = 1 / (1 + idx / 5);
      entry.score += list.strength * posW * scale;
      if (!entry.seeds.has(list.seedKey)) {
        entry.seeds.add(list.seedKey);
        entry.hits += list.sure ?? 1;
      }
    });
  }

  for (const it of secondary) {
    if (filter && !filter(it)) continue;
    upsert(it);
  }

  const pool: Item[] = [];
  const co = new Map<string, CoOccurrence>();
  for (const entry of byKey.values()) {
    pool.push(entry.item);
    if (entry.score > 0) {
      const c: CoOccurrence = { score: entry.score, hits: entry.hits };
      for (const k of itemKeys(entry.item)) co.set(k, c);
    }
  }
  return { pool, co };
}

export function topGenres(p: Profile, n = 3) {
  return [...p.w.entries()]
    .filter(([k, v]) => k.startsWith('g:') && v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k.slice(2));
}

export function prefersType(p: Profile): 'movie' | 'series' {
  return (p.w.get('t:series') || 0) > (p.w.get('t:movie') || 0) ? 'series' : 'movie';
}

/** Was the seed title liked, or only watched? (decides "because you liked" vs "because you watched") */
export function seedIsLiked(s: AppState, it: Item) {
  const v = s.ratings[it.id] ?? (it.imdbId ? s.ratings[it.imdbId] : undefined);
  return v === 1 || v === 2;
}

/** The most recent title you liked or finished, to build "Because you liked X". */
export function seedTitle(s: AppState, filter?: (it: Item) => boolean): Item | null {
  const items = s.items || {};
  const ratings = s.ratings || {};
  const history = s.history || {};
  const disliked = new Set<string>();
  for (const [id, v] of Object.entries(ratings)) {
    if (v !== -1) continue;
    disliked.add(id);
    if (items[id]) itemKeys(items[id]).forEach((k) => disliked.add(k));
  }
  const ok = (it: Item | undefined): it is Item => Boolean(it && !itemKeys(it).some((k) => disliked.has(k)) && (!filter || filter(it)));
  const liked = Object.entries(ratings)
    .filter(([, v]) => v === 1 || v === 2)
    .map(([id]) => items[id])
    .filter(ok);
  const finished = Object.values(history)
    .map((h) => ({ h, it: mergeItem(h.item, items[h.item.id]) }))
    .filter(({ h, it }) => ok(it) && (h.finished || Object.values(h.videos || {}).filter((v) => v.finished).length >= 2))
    .sort((a, b) => b.h.updatedAt - a.h.updatedAt)
    .map(({ it }) => it);
  return liked[liked.length - 1] || finished[0] || null;
}

/** Add-on catalogs that recommend ("Top Picks for You", "Recommended", "Because you…") follow the app's rule. */
export function isRecommendationCatalog(catalog: { id: string; label: string }): boolean {
  return /pick|for ?you|recommend|because|similar|watchly|\brec\b|מומלץ|בשבילך/i.test(`${catalog.label} ${catalog.id}`);
}

/**
 * What the viewer put in My List and has not started is a pick they made themselves: the 2nd title, then every third one
 * (at most `max`), the best matching first. A title the list already holds moves up instead of showing twice.
 */
export function mixSaved(ranked: Item[], saved: Item[], max = 10): Item[] {
  const mine = saved.slice(0, max);
  const keys = new Set(mine.flatMap(itemKeys));
  const out = ranked.filter((it) => !itemKeys(it).some((k) => keys.has(k)));
  mine.forEach((it, i) => out.splice(Math.min(out.length, 1 + i * 3), 0, it));
  return out;
}
/** My List without what was watched, started or disliked, and without what cannot be watched yet. */
export function savedPicks(p: Profile, s: Pick<AppState, 'myList' | 'items'>, isDigitalOut?: (it: Item) => boolean): Item[] {
  const used = new Set<string>();
  return (s.myList || []).map((it) => mergeItem(it, s.items?.[it.id]))
    .filter((it) => {
      const keys = itemKeys(it);
      if (isSeen(p, it) || isDisliked(p, it) || isUnwatchable(it, new Date(), isDigitalOut?.(it) ?? false) || keys.some((k) => used.has(k))) return false;
      keys.forEach((k) => used.add(k));
      return true;
    })
    .map((it) => ({ it, m: matchPercent(p, it) ?? 0 }))
    .sort((a, b) => b.m - a.m)
    .map((x) => x.it);
}

/** Every sixth pick is a recent one: where the list has none there, the next of `recent` takes the place. */
export function mixRecent(ranked: Item[], recent: Item[], since: string, every = 6): Item[] {
  const out = [...ranked];
  const isNew = (it: Item) => (it.released || (it.year ? `${it.year}-12-31` : '')) >= since;
  const have = new Set(out.flatMap(itemKeys));
  const fresh = recent.filter((it) => !itemKeys(it).some((k) => have.has(k)));
  for (let at = every - 2; at < out.length && fresh.length; at += every) {
    if (!out.slice(at - every + 2, at + 2).some(isNew)) out.splice(at, 0, fresh.shift()!);
  }
  return out;
}

/** An add-on's general "Top Picks for You" (not "Because you watched..."): the app's own picks take its place. */
export function isTopPicksCatalog(catalog: { id: string; label: string }): boolean {
  return /top.?picks|for.?you|בשבילך/i.test(`${catalog.label} ${catalog.id}`) && !/because|similar|like/i.test(catalog.label);
}

/** "New": what came out lately, so the films now in cinemas belong in it. */
export function isNewCatalog(catalog: { id: string; label: string; builtinKind?: string }): boolean {
  return catalog.builtinKind === 'new' || /^\s*(new|new releases|new movies|חדש|חדשים)\s*$/i.test(catalog.label);
}

/** Big new cinema releases belong at the top of Popular/Trending movie lists, never Top Picks or Top Rated. */
export function shouldPrependNewBigFilms(
  type: string,
  catalog: { id: string; label: string; builtinKind?: string },
  year: string,
  cursor: number,
): boolean {
  if (type !== 'movie' || cursor !== 0 || year) return false;
  if (catalog.builtinKind === 'forYou' || catalog.builtinKind === 'top' || isRecommendationCatalog(catalog)) return false;
  if (/rated|מדורג/i.test(catalog.label)) return false;
  if (isNewCatalog(catalog)) return true;
  return /popular|trending|פופולרי|חם|\btop\b/i.test(`${catalog.label} ${catalog.id} ${catalog.builtinKind || ''}`);
}
