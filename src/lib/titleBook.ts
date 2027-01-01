// The titles the search knows by heart: about 8,000 well-known films and series, in English and Hebrew.
// TMDB answers "sil" with 20 titles out of 10,000 and Silo is not one of them, though "si" had it. Here every title whose
// name goes on the way it is being typed is found, at every letter, before the network answers.
import type { Item } from '../types';
import { editDistance } from './fuzzy.ts';
import { fameScore, flipKeyboardLayout, isExactTitleMatch, keepMeant, itemCloseness, matchesTyping, rankSearchResults, squash } from './searchRank.ts';

export type BookRow = [tv: 0 | 1, id: number, en: string, he: string | 0, year: number, poster: string, votes: number, pop: number, lang: string];
interface Entry { item: Item; keys: string[]; he?: string }

let book: Entry[] = [];
let loading: Promise<void> | null = null;
/** Titles met while searching in this visit (new releases the book does not have yet). */
const met = new Map<string, Entry>();

const names = (it: Item) => [it.name, it.originalName, it.searchName].filter((n): n is string => !!n);
const entry = (item: Item, he?: string): Entry => ({ item, he, keys: [...new Set([...names(item), ...(he ? [he] : [])].map(squash))].filter(Boolean) });

export function setTitleBook(rows: BookRow[]) {
  book = rows.map(([tv, id, en, he, year, poster, votes, pop, lang]) => {
    const type = tv ? 'series' : 'movie';
    return entry({
      id: `tmdb:${type}:${id}`, tmdbId: id, type, name: en, searchName: en, year: year ? String(year) : undefined,
      poster: `https://image.tmdb.org/t/p/w342/${poster}.jpg`, votes, votesSource: 'tmdb', popularity: pop, originalLanguage: lang,
    } as Item, he || undefined);
  });
}
export function loadTitleBook(): Promise<void> {
  return (loading ??= import('../data/titles.json').then((m) => setTitleBook(m.default as unknown as BookRow[])).catch(() => { loading = null; }));
}
export function rememberTitles(items: Item[]) {
  for (const it of items) if (it.poster) met.set(it.id, entry(it));
  while (met.size > 1500) met.delete(met.keys().next().value!);
}

const shown = (e: Entry, lang: string): Item => (e.he && lang === 'he' ? { ...e.item, name: e.he, originalName: e.item.name } : e.item);
const all = () => [...book, ...met.values()];

function typed(q: string, lang: string, limit: number): Item[] {
  const s = squash(q);
  if (q.trim().length < 2) return [];
  // "the", "the l": there is no more to go by yet than the article
  const article = /^(the|an?)(\s+\S)?$/i.test(q.trim());
  const hits: Item[] = [];
  const ids = new Set<string>();
  for (const e of all()) {
    if (ids.has(e.item.id) || !article && !e.keys.some((k) => k.includes(s) || sharesWords(q, k))) continue;
    const it = e.he ? { ...e.item, originalName: e.he } : e.item;
    if (!matchesTyping(q, it)) continue;
    ids.add(e.item.id);
    hits.push(shown(e, lang));
  }
  // (two letters fit hundreds of names: only the best known of them are compared closely)
  const few = hits.length > 120 ? [...hits.filter((x) => isExactTitleMatch(q, x)), ...hits.sort((a, b) => fameScore(b) - fameScore(a)).slice(0, 120)] : hits;
  return keepMeant(q, rankSearchResults(q, [...new Set(few)])).slice(0, limit);
}
/** Several words typed with one left out ("lord rings"). */
function sharesWords(q: string, k: string) { const w = q.trim().split(/\s+/).map(squash).filter(Boolean); return w.length > 1 && w.every((x) => k.includes(x)); }

/** A name typed almost right: "incepton", "braking bad". */
function misspelt(q: string, lang: string, limit: number): Item[] {
  const s = squash(q);
  if (s.length < 4) return [];
  const slips = s.length >= 8 ? 2 : 1;
  const pairs = Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2));
  const out: { it: Item; d: number }[] = [];
  for (const e of all()) {
    let best = 9;
    for (const k of e.keys) {
      if (k.length < s.length - slips) continue;
      const head = k.slice(0, s.length + slips);
      let same = 0;
      for (const p of pairs) if (head.includes(p)) same++;
      if (same < pairs.length - slips * 2 - 1) continue;
      // against the whole name, and against its start: the name may not be fully typed yet
      for (const n of [k.length <= s.length + slips ? k : '', k.slice(0, s.length - 1), k.slice(0, s.length), k.slice(0, s.length + 1)]) if (n) best = Math.min(best, editDistance(s, n));
    }
    if (best <= slips) out.push({ it: shown(e, lang), d: best });
  }
  const order = new Map(rankSearchResults(q, out.map((x) => x.it)).map((it, i) => [it.id, i]));
  return out.sort((a, b) => a.d - b.d || order.get(a.it.id)! - order.get(b.it.id)!).slice(0, limit).map((x) => x.it);
}

export interface BookHits { items: Item[]; /** typed as is, or read as a slip of the finger / the other keyboard */ exact: boolean }
/** What the viewer is typing, from the titles known here. */
export function findInBook(q: string, lang: string, limit = 24): BookHits {
  const direct = typed(q, lang, limit);
  if (direct.length) return { items: direct, exact: true };
  const other = flipKeyboardLayout(q);
  const flipped = other ? typed(other, lang, limit) : [];
  if (flipped.length) return { items: flipped, exact: false };
  return { items: misspelt(q, lang, limit), exact: false };
}

/** The best name for "showing results for", when what was typed is not the start of it. */
export const bookCorrection = (q: string, hits: BookHits): string | null =>
  !hits.exact && hits.items[0] && itemCloseness(q, hits.items[0]) < 0.86 ? hits.items[0].name : null;
