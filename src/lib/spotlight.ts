// What the Home banner may feature: new films and series people are watching, plus picks for the viewer.
import type { Item } from '../types';

const FRESH_YEARS = 2;
const PICK_YEARS = 10;
const yearOf = (it: Item) => Number(/\d{4}/.exec(String(it.year || it.released || ''))?.[0]) || 0;

/** A series counts by its last year when the list gives one ("2019-2026" or "2019-"). */
function lastYear(it: Item, now: Date) {
  const y = String(it.year || '');
  const span = /^\d{4}\s*[-–]\s*(\d{4})?\s*$/.exec(y);
  return span ? Number(span[1]) || now.getFullYear() : yearOf(it);
}
export function freshOnly(items: Item[], years = FRESH_YEARS, now = new Date()): Item[] {
  return items.filter((it) => lastYear(it, now) >= now.getFullYear() - years);
}

/**
 * The banner's lists, in the order they take turns. Chosen catalogs keep only their recent titles (a "top rated"
 * catalog opened the app with films from the 1940s); one with nothing recent leaves its turns to the popular titles.
 */
export function spotlightLists(opts: { chosen: Item[][]; popular: Item[]; picks: Item[]; skip?: (it: Item) => boolean; now?: Date }): Item[][] {
  const { now = new Date(), skip } = opts;
  const ok = (it: Item) => !!it.background && !skip?.(it);
  const chosen = opts.chosen.map((l) => freshOnly(l.filter(ok), FRESH_YEARS, now)).filter((l) => l.length >= 2);
  const picks = freshOnly(opts.picks.filter(ok), PICK_YEARS, now);
  const popular = freshOnly(opts.popular.filter(ok), FRESH_YEARS, now);
  const lists = chosen.length ? [chosen[0], picks, ...chosen.slice(1)] : [popular, picks];
  if (chosen.length && lists.length < 4) lists.push(popular);
  return lists.filter((l) => l.length);
}
