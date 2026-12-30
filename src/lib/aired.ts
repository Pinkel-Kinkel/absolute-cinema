// Which episodes are out, and whether everything that is out was watched.
import type { Episode, HistoryEntry, Lang } from '../types';
import type { NextUp } from './nextUp';
import { finishedEpisodes } from './nextUp.ts';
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

/** The same answer from the stored air dates, for posters of series whose page is not open. */
export function caughtUpFromAir(h: HistoryEntry, next: NextUp, air: SeriesAirInfo | undefined): boolean {
  return next.kind !== 'episode' && caughtUp(air?.episodes as Ep[] | undefined, h) !== false;
}

/** The first episode still to come, when its date is known. */
export function nextToAir<T extends Ep>(eps: T[], today = todayKey()): T | undefined {
  return eps.filter((e) => e.season > 0 && e.released && e.released.slice(0, 10) > today)
    .sort((a, b) => a.released!.localeCompare(b.released!) || a.season - b.season || a.episode - b.episode)[0];
}

/** '25 June 2027' (the year only when it is another year). */
export function airDateText(day: string, lang: Lang): string {
  return new Date(day.slice(0, 10) + 'T12:00:00').toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US',
    { day: 'numeric', month: 'long', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) });
}
