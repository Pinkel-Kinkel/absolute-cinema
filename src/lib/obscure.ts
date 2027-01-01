import { imdbVotes } from '../api/ratings';
import type { Item } from '../types';

/** Fewer IMDb ratings than this: practically nobody has seen it, whatever its year. */
const unknownVotes = (it: Item) => (it.anime ? 1000 : it.type === 'series' ? 2000 : 5000);
/** The same bar in TMDB votes (the trending list has none of its own), lower for a title only weeks old. */
const FRESH_DAYS = 45;
function unknownTmdb(it: Item): number {
  const age = it.released ? (Date.now() - Date.parse(it.released)) / 864e5 : Infinity;
  if (it.anime) return age < FRESH_DAYS ? 10 : 50;
  return (it.type === 'series' ? 100 : 200) / (age < FRESH_DAYS ? 2 : 1);
}
/** Indian films get thousands of local votes; only real hits are known abroad (the same bar as in Top Picks). */
const INDIAN_VOTES = 30000;
const INDIAN = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'mr', 'bn', 'pa', 'gu', 'or', 'as', 'ur']);
export const isIndian = (it: Pick<Item, 'originalLanguage' | 'country'>) =>
  INDIAN.has((it.originalLanguage || '').slice(0, 2).toLowerCase()) || (!it.originalLanguage && /^\s*(india|IN)\s*$/i.test((it.country || '').split(',')[0]));

/** Takes out titles with next to no ratings. A title whose count is not known stays. */
export async function dropUnknown<T extends Item>(items: T[]): Promise<T[]> {
  const idOf = (it: Item) => it.imdbId || it.id;
  const ids = items.map(idOf).filter((id) => /^tt\d+$/.test(id));
  const votes = ids.length ? await imdbVotes(ids).catch(() => new Map<string, number>()) : new Map<string, number>();
  return items.filter((it) => {
    const v = votes.get(idOf(it)) || 0;
    if (v > 0) return v >= (isIndian(it) ? INDIAN_VOTES : Math.min(unknownVotes(it), Number(it.year?.slice(0, 4)) >= new Date().getFullYear() - 1 ? 3000 : Infinity));
    if (it.votesSource === 'tmdb' && Number.isFinite(it.votes)) return it.votes! >= (isIndian(it) ? 2000 : unknownTmdb(it));
    return true;
  });
}

/**
 * Rows and the banner show titles people actually know. Recent titles (this year or last) need
 * 3,000+ IMDb votes, and an 8.5+ rating needs 25,000+ (Ruff and Tuff Kanya: 9.7 from 2.3K is a fan
 * campaign); unreleased titles are dropped. When vote counts are unavailable (IMDb's file could not
 * be loaded) nothing is dropped for low votes, so a failed download never empties the home page.
 */
export async function dropHypedObscure(items: Item[]): Promise<Item[]> {
  items = await dropUnknown(items);
  const year = new Date().getFullYear();
  const today = new Date().toISOString().slice(0, 10);
  items = items.filter((it) => !it.released || it.released <= today);
  const recent = items.filter((it) => Number(it.year?.slice(0, 4)) >= year - 1 && /^tt\d+$/.test(it.imdbId || it.id));
  if (!recent.length) return items;
  const votes = await imdbVotes(recent.map((it) => it.imdbId || it.id)).catch(() => new Map<string, number>());
  const known = recent.filter((it) => (votes.get(it.imdbId || it.id) || 0) > 0);
  if (!known.length) return items;
  const drop = new Set(recent.filter((it) => {
    const v = votes.get(it.imdbId || it.id) || 0;
    return v < 3000 || ((it.imdbRating || 0) >= 8.5 && v < 25000);
  }).map((it) => it.id));
  return items.filter((it) => !drop.has(it.id));
}
