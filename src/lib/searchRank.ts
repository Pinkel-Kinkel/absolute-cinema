// Pure search ranking, typo tolerance, obscure filtering, and autocomplete helpers.
import type { IndexEntry, Item } from '../types';
import { bestMatches, editDistance, normalize, similarity } from './fuzzy.ts';

const HAS_HEB = /[\u0590-\u05FF]/;
const HAS_LATIN = /[a-z]/i;

/** Indian regional languages whose niche releases often flood TMDB/IMDb with low global votes. */
export const REGIONAL_LANGS = new Set([
  'hi', 'ta', 'te', 'ml', 'kn', 'mr', 'bn', 'pa', 'gu', 'or', 'as', 'ur',
]);

// Standard Israeli Hebrew <-> US QWERTY keyboard layout mapping for mistyped queries (e.g. "חםחם" -> "jojo").
const HE_TO_EN: Record<string, string> = {
  '/': 'q', "'": 'w', 'ק': 'e', 'ר': 'r', 'א': 't', 'ט': 'y', 'ו': 'u', 'ן': 'i', 'ם': 'o', 'פ': 'p',
  'ש': 'a', 'ד': 's', 'ג': 'd', 'כ': 'f', 'ע': 'g', 'י': 'h', 'ח': 'j', 'ל': 'k', 'ך': 'l', 'ף': ';',
  'ז': 'z', 'ס': 'x', 'ב': 'c', 'ה': 'v', 'נ': 'b', 'מ': 'n', 'צ': 'm', 'ת': ',', 'ץ': '.',
};
const EN_TO_HE: Record<string, string> = {
  q: '/', w: "'", e: 'ק', r: 'ר', t: 'א', y: 'ט', u: 'ו', i: 'ן', o: 'ם', p: 'פ',
  a: 'ש', s: 'ד', d: 'ג', f: 'כ', g: 'ע', h: 'י', j: 'ח', k: 'ל', l: 'ך', ';': 'ף',
  z: 'ז', x: 'ס', c: 'ב', v: 'ה', b: 'נ', n: 'מ', m: 'צ', ',': 'ת', '.': 'ץ',
};

/** Flips a mistyped Hebrew-keyboard-for-English (or English-for-Hebrew) string; null if not applicable. */
export function flipKeyboardLayout(q: string): string | null {
  const s = q.trim();
  if (s.length < 3) return null;
  const heb = HAS_HEB.test(s);
  const lat = HAS_LATIN.test(s);
  if (heb && lat) return null;
  if (heb) {
    let out = '';
    for (const ch of s) {
      if (ch === ' ') { out += ' '; continue; }
      const m = HE_TO_EN[ch];
      if (!m) return null;
      out += m;
    }
    return HAS_LATIN.test(out) ? out.trim() : null;
  }
  if (lat) {
    let out = '';
    for (const ch of s.toLowerCase()) {
      if (ch === ' ') { out += ' '; continue; }
      const m = EN_TO_HE[ch];
      if (!m) return null;
      out += m;
    }
    return HAS_HEB.test(out) ? out.trim() : null;
  }
  return null;
}

/** Lowercase word tokens: strips niqqud, diacritics, English possessive "'s", and punctuation. */
export function titleTokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0591-\u05C7\u0300-\u036F]/g, '')
    .replace(/(?<=[a-z])['’]s\b/g, '')
    .replace(/['’׳`"״]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Compact space-joined normalized title (keeps all words). */
export function compactNorm(s: string): string {
  return titleTokens(s).join(' ');
}

/** A title with nothing but its letters and digits, no leading "the": "Spider-Man" = "spiderman". */
export function squash(s: string): string {
  return stripLeadingArticle(compactNorm(s)).replace(/ /g, '');
}

/** Strips a leading English article ("the", "a", "an") when other words follow. */
export function stripLeadingArticle(norm: string): string {
  return norm.replace(/^(the|a|an)\s+(?=\S)/, '');
}

const stem = (s: string) => s.trim().toLowerCase().replace(/(?<=\w{3})(es|s)$/, '');

export function normalizeEq(a: string, b: string): boolean {
  const ca = compactNorm(a);
  const cb = compactNorm(b);
  if (!ca || !cb) return false;
  return ca === cb || stripLeadingArticle(ca) === stripLeadingArticle(cb);
}

/** True when the query matches any of the item's known titles exactly (ignoring case/punctuation/articles). */
export function isExactTitleMatch(
  q: string,
  item: Pick<Item, 'name' | 'originalName' | 'searchName'>,
): boolean {
  const cq = compactNorm(q);
  if (!cq) return false;
  const aq = stripLeadingArticle(cq);
  for (const cand of [item.name, item.originalName, item.searchName]) {
    if (!cand) continue;
    const cc = compactNorm(cand);
    if (!cc) continue;
    if (cq === cc || (aq.length >= 2 && aq === stripLeadingArticle(cc))) return true;
  }
  return false;
}

/** True when the query's words match the leading word(s) of the title ("jojo" -> "JoJo's Bizarre Adventure"). */
export function leadsWith(q: string, name: string): boolean {
  const a = titleTokens(q);
  const words = titleTokens(name);
  if (!a.length) return false;
  // "spiderman", "walle": the same letters without the spaces
  const sq = squash(q);
  if (sq.length >= 3 && squash(name).startsWith(sq)) return true;
  const starts = (b: string[]) => a.length <= b.length && a.every((w, i) => {
    if (b[i] === w) return true;
    return i === a.length - 1 && (w.length >= 2 || a.length > 1) && b[i].startsWith(w);
  });
  if (starts(words)) return true;
  // "boys" -> "The Boys", "נוקמים" -> "הנוקמים"
  if (words.length > 1 && /^(the|a|an)$/.test(words[0]) && starts(words.slice(1))) return true;
  return /^ה[\u0590-\u05FF]{3,}/.test(words[0] || '') && starts([words[0].slice(1), ...words.slice(1)]);
}

/** The title is one being typed: its name starts that way, or the typed words are all in it. */
export function matchesTyping(q: string, item: Pick<Item, 'name' | 'originalName' | 'searchName'>): boolean {
  return [item.name, item.originalName, item.searchName].some((n) => !!n && (leadsWith(q, n) || containsAllWords(q, n)));
}

/** True when every query word matches a word (or >=3-char prefix) anywhere in the title. */
export function containsAllWords(q: string, name: string): boolean {
  const a = titleTokens(q);
  const b = titleTokens(name);
  if (!a.length || !b.length) return false;
  return a.every((w) => b.some((tw) => tw === w || (w.length >= 3 && tw.startsWith(w))));
}

/** 0..1 closeness between query and a single title string. */
export function titleCloseness(q: string, name?: string): number {
  if (!name) return 0;
  const cq = compactNorm(q);
  const cn = compactNorm(name);
  if (!cq || !cn) return 0;
  if (cq === cn || (cq.length >= 2 && stripLeadingArticle(cq) === stripLeadingArticle(cn))) return 1;
  const sim = Math.max(similarity(q, name), similarity(stem(q), stem(name)));
  if (leadsWith(q, name)) return Math.max(0.93, sim);
  if (containsAllWords(q, name)) return Math.max(0.86, sim);
  // Single-word typo against the leading word of a multi-word title (e.g. "interstelar" or "shawshenk")
  const qt = titleTokens(q);
  const nt = titleTokens(name);
  if (qt.length === 1 && qt[0].length >= 4 && nt.length > 1) {
    const leadSim = 1 - editDistance(qt[0], nt[0]) / Math.max(qt[0].length, nt[0].length);
    if (leadSim >= 0.72) return Math.max(sim, leadSim * 0.9);
  }
  return sim;
}

/** Best closeness across all localized/original/search names on an Item. */
export function itemCloseness(
  q: string,
  item: Pick<Item, 'name' | 'originalName' | 'searchName'>,
): number {
  return Math.max(
    titleCloseness(q, item.name),
    titleCloseness(q, item.originalName),
    titleCloseness(q, item.searchName),
  );
}

function isTmdbSourced(it: Item): boolean {
  return Boolean(it.tmdbId || it.id.startsWith('tmdb:') || it.votesSource === 'tmdb');
}

function getImdbVotes(it: Item, imdbVotesMap?: ReadonlyMap<string, number>): number | undefined {
  const key = it.imdbId || (/^tt\d+$/.test(it.id) ? it.id : undefined);
  if (key && imdbVotesMap?.has(key)) return imdbVotesMap.get(key) || 0;
  if (it.votesSource === 'imdb' && typeof it.votes === 'number') return it.votes;
  return undefined;
}

function getTmdbVotes(it: Item): number | undefined {
  if (it.votesSource === 'tmdb' && typeof it.votes === 'number') return it.votes;
  return undefined;
}

/**
 * Popularity/fame boost so famous titles rank ahead of obscure matches.
 * Combines IMDb votes, TMDB vote_count (TV scaled x3 to match movie vote volume), and TMDB popularity.
 */
export function fameScore(it: Item, imdbVotesMap?: ReadonlyMap<string, number>): number {
  const imdbV = getImdbVotes(it, imdbVotesMap) || 0;
  const tmdbV = getTmdbVotes(it) || 0;
  const tmdbPop = isTmdbSourced(it) && typeof it.popularity === 'number' && it.popularity > 0 ? it.popularity : 0;

  let voteSignal = 0;
  if (imdbV > 0) {
    voteSignal = Math.log10(imdbV + 1) * 0.36;
  } else if (tmdbV > 0) {
    const eff = it.type === 'series' ? tmdbV * 3 : tmdbV;
    voteSignal = Math.log10(eff + 1) * 0.44;
  }

  const popSignal = tmdbPop > 0 ? Math.log10(tmdbPop + 1) * 0.65 : 0;

  if (voteSignal > 0 && popSignal > 0) return voteSignal * 0.55 + popSignal * 0.75;
  if (popSignal > 0) return popSignal * 0.95;
  if (voteSignal > 0) return voteSignal * 1.05;
  return 0;
}

/**
 * Returns true for obscure low-vote titles (including niche regional releases with few votes)
 * that should be dropped from search results unless the user typed the title exactly.
 */
export function isObscureSearchResult(
  it: Item,
  q: string,
  imdbVotesMap?: ReadonlyMap<string, number>,
  nowYear = new Date().getFullYear(),
): boolean {
  if (isExactTitleMatch(q, it)) return false;

  const imdbV = getImdbVotes(it, imdbVotesMap);
  const tmdbV = getTmdbVotes(it);
  const pop = isTmdbSourced(it) && typeof it.popularity === 'number' ? it.popularity : 0;
  const itemYear = Number(it.year?.slice(0, 4)) || 0;
  const lang = it.originalLanguage?.toLowerCase() || '';

  // Upcoming or brand-new mainstream releases may have few votes yet, but carry high popularity.
  if (itemYear >= nowYear && pop >= 12 && (!lang || !REGIONAL_LANGS.has(lang))) return false;

  if (lang && REGIONAL_LANGS.has(lang)) {
    if (imdbV !== undefined) return imdbV < 5000 && (tmdbV === undefined || tmdbV < 150);
    if (tmdbV !== undefined) return tmdbV < 150 && pop < 25;
    return pop < 8;
  }

  if (tmdbV !== undefined) {
    const minVotes = it.type === 'series' ? 10 : 25;
    if (tmdbV === 0 && (imdbV ?? 0) < 300 && pop < 12) return true;
    if (tmdbV < minVotes && (imdbV ?? 0) < 300 && pop < 8) return true;
    return false;
  }

  if (imdbV !== undefined) {
    return imdbV < 300 && pop < 8;
  }

  // If IMDb votes were loaded and an IMDb-id item wasn't in the dataset at all, treat as low-vote unless popular.
  if (imdbVotesMap && imdbVotesMap.size > 0 && /^tt\d+$/.test(it.imdbId || it.id)) {
    return pop < 8;
  }

  return false;
}

/** Removes obscure low-vote titles unless the query matches their title exactly. */
export function filterObscureSearchResults(
  q: string,
  items: Item[],
  imdbVotesMap?: ReadonlyMap<string, number>,
  nowYear = new Date().getFullYear(),
): Item[] {
  return items.filter((it) => !isObscureSearchResult(it, q, imdbVotesMap, nowYear));
}

/** Deduplicates TMDB + Cinemeta results while preserving the richest metadata (IMDb id, votes, popularity, Hebrew name). */
export function dedupeSearchItems(items: Item[]): Item[] {
  const out: Item[] = [];
  const keyToIdx = new Map<string, number>();

  const nameKey = (x: Item) => {
    const n = [x.searchName, x.originalName, x.name].find((s) => s && !HAS_HEB.test(s));
    const norm = n ? compactNorm(n) : '';
    return norm && x.year ? `${x.type}|${norm}|${x.year}` : '';
  };

  for (const x of items) {
    const keys = [x.imdbId, x.id, nameKey(x)].filter((k): k is string => Boolean(k));
    const existingIdx = keys.map((k) => keyToIdx.get(k)).find((idx) => idx !== undefined);
    if (existingIdx !== undefined) {
      const cur = out[existingIdx];
      const merged: Item = {
        ...cur,
        imdbId: cur.imdbId || x.imdbId,
        tmdbId: cur.tmdbId || x.tmdbId,
        searchName: cur.searchName || x.searchName,
        originalName: cur.originalName || x.originalName,
        originalLanguage: cur.originalLanguage || x.originalLanguage,
        poster: cur.poster || x.poster,
        background: cur.background || x.background,
        votes: cur.votes ?? x.votes,
        votesSource: cur.votesSource ?? x.votesSource,
        popularity: Math.max(cur.popularity || 0, x.popularity || 0) || undefined,
      };
      out[existingIdx] = merged;
      for (const k of keys) keyToIdx.set(k, existingIdx);
      continue;
    }
    const idx = out.length;
    out.push(x);
    for (const k of keys) keyToIdx.set(k, idx);
  }
  return out;
}

/** Ranks search results by text closeness + fame (popularity & votes), with famous titles first. */
export function rankSearchResults(
  q: string,
  items: Item[],
  imdbVotesMap?: ReadonlyMap<string, number>,
): Item[] {
  return items
    .map((it, i) => {
      const c = itemCloseness(q, it);
      const f = fameScore(it, imdbVotesMap);
      const noPosterPenalty = it.poster ? 0 : -0.35;
      return { it, typed: c >= 0.72, score: c * 2.2 + f + noPosterPenalty - i * 0.002 };
    })
    // what is being typed first; titles the search engine merely connects to it come after
    .sort((a, b) => Number(b.typed) - Number(a.typed) || b.score - a.score)
    .map((x) => x.it);
}

/**
 * Strict: when a well-known title is what is being typed, what stays is what goes by that name. Little-known namesakes
 * and titles the search engine only connects to it go, and a film listed twice under two English names shows once.
 */
export function keepMeant(q: string, ranked: Item[], imdbVotesMap?: ReadonlyMap<string, number>): Item[] {
  const close = new Map(ranked.map((it) => [it, itemCloseness(q, it)]));
  const big = (it: Item) => (getImdbVotes(it, imdbVotesMap) || 0) >= 20000 || (getTmdbVotes(it) || 0) >= (it.type === 'series' ? 300 : 1000);
  const known = ranked.some((it) => close.get(it)! >= 0.93 && big(it));
  const out: Item[] = [];
  for (const it of ranked) {
    const c = close.get(it)!;
    const small = (getImdbVotes(it, imdbVotesMap) || 0) < 2000 && (getTmdbVotes(it) || 0) < 100 && (it.popularity || 0) < 12;
    if (known && (c < 0.72 || small)) continue;
    out.push(it);
  }
  // (TMDB's copy is the one kept)
  return out.filter((it) => it.tmdbId || !it.year || !out.some((o) => {
    if (!o.tmdbId || o.type !== it.type || o.year !== it.year) return false;
    const a = compactNorm(it.searchName || it.originalName || it.name), b = compactNorm(o.searchName || o.originalName || o.name);
    return a.length > 12 && a.slice(0, 12) === b.slice(0, 12) && 1 - editDistance(a, b) / Math.max(a.length, b.length) >= 0.75;
  }));
}

/**
 * Common spelling swaps people mix up in titles ("parasite" <-> "parasyte", "intersteller" -> "interstellar",
 * "titen" -> "titan", "kaos" -> "caos", double letters). Capped at 3 extra queries.
 */
export function spellingVariants(q: string): string[] {
  const s = q.trim().toLowerCase();
  if (s.length < 4) return [];
  const out = new Set<string>();
  const add = (v: string) => { const t = v.trim(); if (t && t !== s) out.add(t); };
  const swap = (re: RegExp, to: string) => add(s.replace(re, to));

  if (HAS_HEB.test(s)) {
    // Strip apostrophes/geresh so "ג'וג'ו" also tries "גוגו"
    swap(/['’׳"]/g, '');
    return [...out].slice(0, 2);
  }

  swap(/er\b/g, 'ar'); // intersteller -> interstellar
  swap(/en\b/g, 'an'); // titen -> titan
  swap(/i(?=[^aeiouy]?e?$)/, 'y'); // parasite -> parasyte
  swap(/y/g, 'i');
  swap(/c(?=[aou])/g, 'k');
  swap(/k/g, 'c');
  swap(/ph/g, 'f');
  swap(/f/g, 'ph');
  swap(/([bcdfghjklmnpqrstvwxz])\1+/g, '$1'); // doubled consonant typo -> single
  return [...out].slice(0, 3);
}

/**
 * Generates recovery queries when a direct search returns empty or weak results due to typos
 * (prefixes like "incepton" -> "incep", individual words for multi-word typos, or keyboard layout flips).
 */
export function typoFallbackQueries(q: string): string[] {
  const trimmed = q.trim();
  if (trimmed.length < 3) return [];
  const lower = trimmed.toLowerCase();
  const out = new Set<string>();
  const add = (v: string | null | undefined) => {
    const t = v?.trim();
    if (t && t.length >= 3 && t.toLowerCase() !== lower) out.add(t);
  };

  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    // Try longest words individually (catches a misspelt first or last word like "breking bad")
    const byLen = [...parts].sort((a, b) => b.length - a.length);
    if (byLen[0].length >= 4) {
      add(byLen[0]);
      if (byLen[0].length >= 6) add(byLen[0].slice(0, 5));
    }
    if (byLen[1] && byLen[1].length >= 3) add(byLen[1]);
    // Also try a variant of the longest word (e.g. "atack on titen" -> "titan")
    for (const v of spellingVariants(byLen[0])) add(v);
  } else if (trimmed.length >= 5) {
    // Single-word typo: prefix recovers missing/swapped letters near the middle or end
    const cut = trimmed.length >= 8 ? 5 : Math.min(5, trimmed.length - 2);
    if (cut >= 3) add(trimmed.slice(0, cut));
    // Suffix half if the typo was at the very start
    if (trimmed.length >= 7) add(trimmed.slice(-4));
  }

  const flipped = flipKeyboardLayout(trimmed);
  if (flipped) add(flipped);

  return [...out].slice(0, 3);
}

/**
 * Instant local autocomplete matches from the browser's search index (0ms before network replies).
 */
export function suggestFromLocalIndex(q: string, index: IndexEntry[], limit = 6): Item[] {
  const trimmed = q.trim();
  if (trimmed.length < 2 || !index.length) return [];
  const direct: { e: IndexEntry; s: number }[] = [];
  const seen = new Set<string>();

  for (const e of index) {
    const s = titleCloseness(trimmed, e.n);
    if (s >= 0.62) direct.push({ e, s });
  }
  if (direct.length < limit) {
    for (const g of bestMatches(trimmed, index, limit * 2, 0.58)) {
      direct.push(g);
    }
  }
  direct.sort((a, b) => b.s - a.s);
  const out: Item[] = [];
  for (const { e } of direct) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push({ id: e.id, type: e.t, name: e.n, year: e.y, poster: e.p });
    if (out.length >= limit) break;
  }
  return out;
}

/** Picks the best "Did you mean" title when a typo-recovered list differs from what was typed. */
export function pickDidYouMean(
  q: string,
  items: Item[],
  altQuery?: string | null,
): string | null {
  const top = items[0];
  if (!top) return null;
  if (isExactTitleMatch(q, top) || leadsWith(q, top.name) || (top.searchName && leadsWith(q, top.searchName))) {
    return null;
  }
  const best = Math.max(
    itemCloseness(q, top),
    altQuery ? itemCloseness(altQuery, top) : 0,
  );
  if (best < 0.5) return null;
  const label = top.name || top.searchName || top.originalName || '';
  if (!label || normalizeEq(label, q)) return null;
  // Don't suggest a correction if the normalized query already equals the start of the title.
  const nq = normalize(q);
  const nl = normalize(label);
  if (nq && nl.startsWith(nq)) return null;
  return label;
}
