import type { Item } from '../types';

/** Every id a saved title is known by: its own id, its IMDb id, and its TMDB id (from the field or a tmdb:type:N id). */
export function savedKeys(it: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>): string[] {
  const keys = [it.id];
  if (it.imdbId) keys.push(it.imdbId);
  const m = /^tmdb:(movie|series):(\d+)$/.exec(it.id);
  const tmdb = it.tmdbId ?? (m ? Number(m[2]) : undefined);
  if (tmdb) keys.push(`tmdb:${it.type}:${tmdb}`);
  return keys;
}

/** The same title saved twice under different ids (an IMDb id and a TMDB id) shows once: the first one wins. */
export function dedupeSaved<T extends Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    const keys = savedKeys(it);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    out.push(it);
  }
  return out;
}
