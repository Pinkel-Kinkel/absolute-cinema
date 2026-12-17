// Learns taste from what you watched, finished, liked, disliked and saved,
// then scores titles by genre, director, cast, decade and anime-ness.
import type { AppState, Item } from '../types';

type Sig = { f: Map<string, number>; sq: Record<string, number>; v: number };
type Profile = { sigs: Sig[]; w: Map<string, number>; signals: number; total: number; norm: number; tasteNorm: number; seen: Set<string>; disliked: Set<string>; languages: Map<string, number>; languageTotal: number };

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

export function buildProfile(s: AppState): Profile {
  const sig = new Map<string, { it: Item; v: number }>();
  const add = (it: Item | undefined, v: number) => {
    if (!it) return;
    const k = keyOf(it);
    const cur = sig.get(k);
    sig.set(k, { it: cur?.it || it, v: (cur?.v || 0) + v });
  };
  const seen = new Set<string>();
  const disliked = new Set<string>();
  const watched = new Map<string, Item>();
  const remember = (it: Item) => {
    const saved = s.items[it.id];
    watched.set(keyOf(it), { ...it, originalLanguage: it.originalLanguage || saved?.originalLanguage || watched.get(keyOf(it))?.originalLanguage });
  };
  for (const h of Object.values(s.history)) {
    remember(h.item);
    seen.add(keyOf(h.item));
    const finishedEps = Object.values(h.videos).filter((v) => v.finished).length;
    if (h.item.type === 'movie') add(h.item, h.finished ? 2 : h.duration && h.position / h.duration > 0.3 ? 0.8 : 0.2);
    else add(h.item, finishedEps >= 3 ? 2.5 : finishedEps >= 1 ? 1.2 : 0.4);
  }
  for (const it of s.myList) add(it, 1);
  for (const [id, v] of Object.entries(s.ratings)) {
    const it = s.items[id];
    if (!it) continue;
    remember(it);
    add(it, v === 2 ? 5 : v === 1 ? 3 : -3);
    if (v === -1) disliked.add(keyOf(it));
    seen.add(keyOf(it));
  }
  const w = new Map<string, number>();
  // every title you reacted to, kept as its own feature vector: the match compares a title with the ones
  // nearest to it, not with an average taste (the average matched popular titles as well as your own)
  const sigs: Sig[] = [];
  for (const { it, v } of sig.values()) {
    if (!it.genres?.length || !v) continue;
    const f = new Map(simFeatures(it));
    const sq: Record<string, number> = {};
    for (const [k, x] of f) sq[k[0]] = (sq[k[0]] || 0) + x * x;
    sigs.push({ f, sq, v });
  }
  let total = 0;
  for (const { it, v } of sig.values()) {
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
  return { sigs, w, signals: sig.size, total, norm, tasteNorm, seen, disliked, languages, languageTotal };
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

/** How close a title is to the titles you reacted to: the 8 most similar, each by how much you liked it (dislikes pull down). */
export function tasteScore(p: Profile, it: Item) {
  const f = simFeatures(it);
  const n = Math.sqrt(f.reduce((a, [, x]) => a + x * x, 0));
  if (!n) return 0;
  // compare only on what both titles know: a card without cast is not 'unlike' a film because the card lacks it
  const kinds = [...new Set(['g', 'a', 't', ...f.map(([k]) => k[0])])]; // anime or not is always known
  const sims: { s: number; v: number }[] = [];
  for (const g of p.sigs) {
    let dot = 0;
    for (const [k, x] of f) { const y = g.f.get(k); if (y) dot += x * y; }
    if (dot <= 0) continue;
    let gn = 0;
    for (const kind of kinds) gn += g.sq[kind] || 0;
    sims.push({ s: dot / (n * Math.sqrt(gn)), v: g.v });
  }
  sims.sort((a, b) => b.s - a.s);
  let num = 0, den = 0;
  for (const { s: sim, v } of sims.slice(0, TASTE_K)) { const w = Math.min(3, Math.abs(v)); num += sim * Math.sign(v) * w; den += w; }
  // few close titles is weaker evidence than many
  return num / Math.max(den, TASTE_K * 0.6);
}
const TASTE_K = 8;


/** Netflix-style match percentage, or null when there is too little to go on. */
export function matchPercent(p: Profile, it: Item) {
  if (p.signals < 2 || !p.total || p.disliked.has(keyOf(it)) || !p.sigs.length) return null;
  // a title with no genres can't be judged at all: no percentage rather than an invented one
  if (!it.genres?.length) return null;
  const rating = (it.imdbRating || it.tmdbRating || 6.5) - 6.5;
  const x = tasteScore(p, it) * 10 + rating * 0.2;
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
  return Math.max(40, Math.min(unfamiliar ? 72 : 98, pct));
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

export function recommend(p: Profile, pool: Item[], limit = 24) {
  const out = new Map<string, { it: Item; s: number }>();
  for (const it of pool) {
    const k = keyOf(it);
    if (p.seen.has(k) || p.disliked.has(k) || out.has(k) || !recommendationEligible(it)) continue;
    const rating = (it.imdbRating || it.tmdbRating || 6.3) - 6.3;
    const lang = languageOf(it);
    const unfamiliar = lang && p.languageTotal > 0 && (p.languages.get(lang) || 0) / p.languageTotal < 0.03;
    // Subtract a profile-scaled penalty: multiplying negative scores would promote them.
    const penalty = unfamiliar ? Math.max(1, p.norm) * 2 : 0;
    const s = p.sigs.length
      ? onRichScale(tasteScore(p, it) * 10 + rating * 0.2, it) - (unfamiliar ? 3 : 0)
      : affinity(p, it) + rating * (p.total / Math.max(1, p.signals)) * 0.12 - penalty;
    out.set(k, { it, s });
  }
  return [...out.values()].sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.it);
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

/** The most recent title you liked or finished, to build "Because you liked X". */
/** Was the seed title liked, or only watched? (decides "because you liked" vs "because you watched") */
export function seedIsLiked(s: AppState, it: Item) { const v = s.ratings[it.id]; return v === 1 || v === 2; }

export function seedTitle(s: AppState): Item | null {
  const disliked = new Set(Object.entries(s.ratings).filter(([, v]) => v === -1).map(([id]) => id));
  const liked = Object.entries(s.ratings).filter(([, v]) => v === 1 || v === 2).map(([id]) => s.items[id]).filter(Boolean);
  const finished = Object.values(s.history)
    .filter((h) => !disliked.has(h.item.id) && (h.finished || Object.values(h.videos).filter((v) => v.finished).length >= 2))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((h) => h.item);
  return liked[liked.length - 1] || finished[0] || null;
}
