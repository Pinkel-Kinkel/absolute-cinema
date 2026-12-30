// What the title page's Play button means for a series: resume, the next unwatched episode, or (when
// everything was watched) watch again from the start. Pure, so it is tested directly.
import { airedEpisodes } from './aired.ts';
import type { Episode, HistoryEntry, Lang } from '../types';

type T = (key: any) => string;

export function pickSeasonTarget(
  list: Episode[],
  h: HistoryEntry | undefined,
  showId: string,
  lang: Lang,
  t: T,
) {
  if (!list.length) return null;
  // an episode that is not out yet is never what Play starts
  const out = airedEpisodes(list);
  const eps = out.length ? out : list;
  let ep: Episode = eps[0];
  let inProgress = false;

  let allDone = false;
  if (h?.videos) {
    // The most recent activity decides: a half-watched episode only wins when it is newer than the
    // last finished one (an old abandoned episode 2 must not beat finishing episode 10).
    const at = (e: Episode, i: number) => (e.id === h.lastVideoId ? Number.MAX_SAFE_INTEGER : (h.videos[e.id]?.updatedAt || i + 1));
    const done = (e: Episode) => !!h.videos[e.id]?.finished;
    let unfinished: { ep: Episode; at: number } | null = null;
    let lastFin: { idx: number; at: number } | null = null;
    eps.forEach((e, i) => {
      const v = h.videos[e.id];
      if (!v) return;
      if (v.finished) { if (!lastFin || at(e, i) >= lastFin.at) lastFin = { idx: i, at: at(e, i) }; }
      else if (v.position > 0 && (!unfinished || at(e, i) > unfinished.at)) unfinished = { ep: e, at: at(e, i) };
    });
    const u = unfinished as { ep: Episode; at: number } | null;
    const f = lastFin as { idx: number; at: number } | null;
    if (u && (!f || u.at > f.at)) {
      ep = u.ep;
      inProgress = true;
    } else if (f) {
      // the first episode after the last one watched that is not watched yet; else any unwatched one
      const after = eps.slice(f.idx + 1).find((e) => !done(e));
      const anyLeft = after || eps.find((e) => !done(e));
      if (anyLeft) {
        ep = anyLeft;
        inProgress = true;
      } else {
        allDone = true; // everything here was watched: offer to watch again from the start
      }
    }
  }

  const seasonPart = ep.season === 0 ? (lang === 'he' ? 'מיוחדים' : 'Specials') : `${t('season')} ${ep.season}`;
  return {
    showId,
    videoId: ep.id,
    label: allDone ? t('watchAgain') : inProgress ? t('resume') : t('play'),
    sub: `${seasonPart} · ${t('episode')} ${ep.episode}`,
  };
}
