// Christmas films fill every popular list in December. Someone who never asked for them does not want them
// among their picks or in the general rows; searching for them still works.
import type { AppState, Item } from '../types';
import { HOLIDAY_FILMS } from './holidayIds.ts';

const KNOWN = new Set<string>(HOLIDAY_FILMS.flatMap(([imdb, tmdb]) => [imdb, `tmdb:movie:${tmdb}`]));

const TITLE = /\b(?:christmas|x-?mas|santa|noel|nutcracker|grinch|mistletoe|holidaze|yuletide|jingle|ebenezer|scrooge)\b|\bholiday (?:dance|wish|romance|calendar|season)|חג המולד|כריסמס|סנטה/i;
const PLOT = /\bchristmas\b|\bsanta claus\b|חג המולד|כריסמס/i;
/** Set at Christmas without being a Christmas film (Die Hard). */
const LIGHT = new Set(['Comedy', 'Family', 'Romance', 'Animation', 'Music', 'Fantasy', 'Kids']);

export function isHolidayTitle(it: Pick<Item, 'name' | 'originalName' | 'description' | 'genres'> & Partial<Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>>): boolean {
  if (KNOWN.has(it.imdbId || '') || KNOWN.has(it.id || '') || (it.type === 'movie' && KNOWN.has(`tmdb:movie:${it.tmdbId}`))) return true;
  if (TITLE.test(`${it.name || ''}\n${it.originalName || ''}`)) return true;
  return PLOT.test(it.description || '') && (it.genres || []).some((g) => LIGHT.has(g));
}

/** Liked a few of them, and not just three among hundreds of other films: they are this viewer's taste after all. */
export function likesHolidayTitles(s: Pick<AppState, 'ratings' | 'items'>): boolean {
  let n = 0, liked = 0;
  for (const [id, v] of Object.entries(s.ratings || {})) if (v > 0 && s.items?.[id]) { liked++; if (isHolidayTitle(s.items[id])) n++; }
  return n >= Math.max(3, liked * 0.05);
}
