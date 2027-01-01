// Christmas films fill every popular list in December. Someone who never asked for them does not want them
// among their picks or in the general rows; searching for them still works.
import type { AppState, Item } from '../types';

const TITLE = /\b(?:christmas|x-?mas|santa|noel|nutcracker|grinch|mistletoe|holidaze|yuletide|jingle|ebenezer|scrooge)\b|\bholiday (?:dance|wish|romance|calendar|season)|חג המולד|כריסמס|סנטה/i;
const PLOT = /\bchristmas\b|\bsanta claus\b|חג המולד|כריסמס/i;
/** Set at Christmas without being a Christmas film (Die Hard). */
const LIGHT = new Set(['Comedy', 'Family', 'Romance', 'Animation', 'Music', 'Fantasy', 'Kids']);

export function isHolidayTitle(it: Pick<Item, 'name' | 'originalName' | 'description' | 'genres'>): boolean {
  if (TITLE.test(`${it.name || ''}\n${it.originalName || ''}`)) return true;
  return PLOT.test(it.description || '') && (it.genres || []).some((g) => LIGHT.has(g));
}

/** Liked a few of them: they are this viewer's taste after all. */
export function likesHolidayTitles(s: Pick<AppState, 'ratings' | 'items'>): boolean {
  let n = 0;
  for (const [id, v] of Object.entries(s.ratings || {})) if (v > 0 && s.items?.[id] && isHolidayTitle(s.items[id])) n++;
  return n >= 3;
}
