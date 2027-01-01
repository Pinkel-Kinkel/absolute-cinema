// Which episodes are out, and whether everything that is out was watched.
import type { Episode, HistoryEntry, Lang } from '../types';
import type { NextUp } from './nextUp';
import { BREAK_DAYS, finishedEpisodes, stillAiring } from './nextUp.ts';
import type { SeriesAirInfo } from './newEpisode';

type Ep = Pick<Episode, 'season' | 'episode' | 'released'>;
const todayKey = () => new Date().toISOString().slice(0, 10);

/** Episodes already out. One without a date counts as out, unless it comes after everything that is dated and out. */
export function airedEpisodes<T extends Ep>(eps: T[], today = todayKey()): T[] {
  const after = (a: Ep, b: Ep) => a.season - b.season || a.episode - b.episode;
  let last: Ep | undefined;
  let dated = false;
  for (const e of eps) {
    if (!e.released) continue;
    dated = true;
    if (e.released.slice(0, 10) <= today && (!last || after(e, last) > 0)) last = e;
  }
  return eps.filter((e) => (e.released ? e.released.slice(0, 10) <= today : !dated || (!!last && after(e, last) < 0)));
}

/** Every regular episode that is out was watched (episodes still to come do not count). undefined = no episode list. */
export function caughtUp(eps: Ep[] | undefined, h: HistoryEntry | undefined, today = todayKey()): boolean | undefined {
  const out = airedEpisodes((eps || []).filter((e) => e.season > 0), today);
  if (!out.length) return undefined;
  if (!h) return false;
  // by season and episode: the same episode may be saved under the IMDb and the TMDB id
  const done = finishedEpisodes(h);
  return out.every((e) => done.has(`${e.season}:${e.episode}`));
}

/** The same answer from the stored air dates, for posters of series whose page is not open. A series in the middle of its
 *  season is never 'watched', however much of it was seen. */
export function caughtUpFromAir(h: HistoryEntry, next: NextUp, air: SeriesAirInfo | undefined): boolean {
  return next.kind !== 'episode' && !stillAiring(next, air) && caughtUp(air?.episodes as Ep[] | undefined, h) !== false;
}

/** The first episode still to come, when its date is known. */
export function nextToAir<T extends Ep>(eps: T[], today = todayKey()): T | undefined {
  return eps.filter((e) => e.season > 0 && e.released && e.released.slice(0, 10) > today)
    .sort((a, b) => a.released!.localeCompare(b.released!) || a.season - b.season || a.episode - b.episode)[0];
}

/** The episode that keeps the season going: the next one of the season on air, unless a long break comes first. */
export function midSeason<T extends Ep>(eps: T[], today = todayKey()): T | undefined {
  const out = airedEpisodes(eps.filter((e) => e.season > 0), today);
  const last = out.filter((e) => e.released).sort((a, b) => a.season - b.season || a.episode - b.episode).pop();
  if (!last) return undefined;
  const next = eps.filter((e) => e.season === last.season && e.episode > last.episode).sort((a, b) => a.episode - b.episode)[0];
  if (!next) return undefined;
  const days = (a: string, b: string) => (Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 864e5;
  const on = next.released ? days(next.released, last.released!) <= BREAK_DAYS : days(today, last.released!) <= 14;
  return on ? next : undefined;
}

/** '25 June 2027' (the year only when it is another year). */
export function airDateText(day: string, lang: Lang): string {
  return new Date(day.slice(0, 10) + 'T12:00:00').toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US',
    { day: 'numeric', month: 'long', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) });
}
