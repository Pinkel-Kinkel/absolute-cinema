import { imdbVotes } from '../api/ratings';
import type { Item } from '../types';

/**
 * Rows and the banner show titles people actually know. Recent titles (this year or last) need
 * 3,000+ IMDb votes, and an 8.5+ rating needs 25,000+ (Ruff and Tuff Kanya: 9.7 from 2.3K is a fan
 * campaign); unreleased titles are dropped. When vote counts are unavailable (IMDb's file could not
 * be loaded) nothing is dropped for low votes, so a failed download never empties the home page.
 */
export async function dropHypedObscure(items: Item[]): Promise<Item[]> {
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
