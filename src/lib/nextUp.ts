// What a series the viewer follows needs next: an episode that is out, one that is still to come, or nothing.
import type { HistoryEntry } from '../types';
import { isStorySeries } from './stories.ts';
import { compareEpisodes, normalizeAirDate, parseVideoIdEpisode, pickLatestAiredEpisode, toDateKey, type EpisodeRef, type SeriesAirInfo } from './newEpisode.ts';

type Ep = { season: number; episode: number };
export type NextUp =
  | { kind: 'episode'; season: number; episode: number; airDate?: string } // out now, not watched yet
  | { kind: 'soon'; season: number; episode: number; airDate?: string } // everything out was watched, more is coming
  | { kind: 'done' }; // nothing left (a later season makes it 'soon' or 'episode' again)

const key = (e: Ep) => `${e.season}:${e.episode}`;

/** Regular episodes (never specials) watched to the end. */
export function finishedEpisodes(h: HistoryEntry): Set<string> {
  const out = new Set<string>();
  for (const [vid, p] of Object.entries(h.videos || {})) {
    const e = p?.finished ? parseVideoIdEpisode(vid) : null;
    if (e && e.season > 0) out.add(key(e));
  }
  return out;
}

function after(e: Ep, air: SeriesAirInfo): Ep {
  const count = air.seasons?.find((s) => s.season === e.season)?.episodeCount || 0;
  if (count && e.episode >= count && air.seasons?.some((s) => s.season === e.season + 1)) return { season: e.season + 1, episode: 1 };
  return { season: e.season, episode: e.episode + 1 };
}

/** The first announced episode that has not aired. */
function upcoming(air: SeriesAirInfo, latest: EpisodeRef | null, today: string): EpisodeRef | null {
  const n = air.nextEpisodeToAir;
  if (n && n.season > 0 && n.episode > 0) return { ...n, airDate: normalizeAirDate(n.airDate) };
  const listed = (air.episodes || [])
    .filter((e) => e.season > 0 && e.episode > 0 && (normalizeAirDate(e.released) || '') > today)
    .sort(compareEpisodes)[0];
  if (listed) return { season: listed.season, episode: listed.episode, airDate: normalizeAirDate(listed.released) };
  // the season is announced with more episodes than have aired, dates still unknown
  if (latest && !air.ended) {
    const count = air.seasons?.find((s) => s.season === latest.season)?.episodeCount || 0;
    if (count > latest.episode) return { season: latest.season, episode: latest.episode + 1 };
  }
  return null;
}

/** null = not enough is known (nothing finished yet, or no air dates). */
export function nextUp(h: HistoryEntry | undefined, air: SeriesAirInfo | null | undefined, now = new Date()): NextUp | null {
  if (!h || !air) return null;
  const done = finishedEpisodes(h);
  if (!done.size) return null;
  const today = toDateKey(now);
  const latest = pickLatestAiredEpisode(air, today);
  if (!latest) return null;

  // go on from the episode played last; when that one was left in the middle, from the furthest finished one
  const last = parseVideoIdEpisode(h.lastVideoId);
  const furthest = [...done].map((k) => k.split(':').map(Number)).map(([season, episode]) => ({ season, episode })).sort(compareEpisodes)[done.size - 1];
  let cur: Ep = last && done.has(key(last)) ? last : furthest;

  // each season a story of its own: the next story is not 'the next episode'
  const only = isStorySeries(h.item) ? cur.season : 0;
  const aired = (air.episodes || [])
    .filter((e) => e.season > 0 && (!only || e.season === only) && e.episode > 0 && normalizeAirDate(e.released) && normalizeAirDate(e.released)! <= today)
    .sort(compareEpisodes);
  if (aired.length) {
    const next = aired.find((e) => compareEpisodes(e, cur) > 0 && !done.has(key(e)));
    if (next) return { kind: 'episode', season: next.season, episode: next.episode, airDate: normalizeAirDate(next.released) };
  } else {
    for (let i = 0; i < 3000; i++) {
      cur = after(cur, air);
      if (compareEpisodes(cur, latest) > 0 || (only && cur.season !== only)) break;
      if (!done.has(key(cur))) return { kind: 'episode', ...cur, airDate: compareEpisodes(cur, latest) === 0 ? latest.airDate : undefined };
    }
  }
  const soon = upcoming(air, latest, today);
  return soon && (!only || soon.season === only) ? { kind: 'soon', ...soon } : { kind: 'done' };
}

/** A longer pause than this inside a season is a break between its parts, not a weekly wait. */
export const BREAK_DAYS = 60;
/** The season on air now is not over: another of its episodes is days or weeks away. */
export function stillAiring(next: NextUp | undefined, air: SeriesAirInfo | undefined, now = new Date()): boolean {
  if (next?.kind !== 'soon' || !air) return false;
  const last = pickLatestAiredEpisode(air, toDateKey(now));
  if (!last?.airDate || last.season !== next.season) return false;
  const days = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 864e5;
  // no date announced yet: as long as episodes came out lately
  return next.airDate ? days(next.airDate, last.airDate) <= BREAK_DAYS : days(toDateKey(now), last.airDate) <= 14;
}

/** The id of another episode of the same series: "tt1:1:2" -> "tt1:1:3". */
export function siblingVideoId(videoId: string, e: Ep): string | null {
  const parts = videoId.split(':');
  return parseVideoIdEpisode(videoId) ? [...parts.slice(0, -2), e.season, e.episode].join(':') : null;
}

/** Series played longer ago than this do not come back to Continue Watching by themselves, unless something new aired since. */
export const FOLLOW_DAYS = 120;
export function stillFollowed(h: HistoryEntry, now = Date.now()): boolean {
  return !h.hiddenAt && h.item.type === 'series' && now - h.updatedAt < FOLLOW_DAYS * 864e5;
}

/** The awaited episode belongs to the season being watched, and is weeks away at most. */
function waitsInSeason(h: HistoryEntry, n: Exclude<NextUp, { kind: 'done' }>, now: number): boolean {
  if (![...finishedEpisodes(h)].some((k) => k.startsWith(`${n.season}:`))) return false;
  return n.airDate ? Date.parse(n.airDate) - now <= BREAK_DAYS * 864e5 : now - h.updatedAt <= 21 * 864e5;
}

export interface ContinueEntry { entry: HistoryEntry; next?: Exclude<NextUp, { kind: 'done' }> }
/**
 * Continue Watching, in the order things were watched, last one first: what was left in the middle, and the next episode
 * of a series. A series in the middle of its season keeps its place while it waits for the next episode; one whose season
 * was finished leaves until the new season is out.
 */
export function continueList(entries: HistoryEntry[], next: ReadonlyMap<string, NextUp>, now = Date.now()): ContinueEntry[] {
  const out: (ContinueEntry & { at: number })[] = [];
  for (const h of entries) {
    // (a series entry carries `finished` from the last episode played, so only a film ends here)
    if (h.hiddenAt || (h.finished && h.item.type === 'movie')) continue;
    const cur = h.videos?.[h.lastVideoId];
    if (!h.finished && !cur?.finished && h.position > 30 && (!h.duration || h.position / h.duration < 0.95)) {
      out.push({ entry: h, at: h.updatedAt });
      continue;
    }
    const n = next.get(h.item.id);
    if (!n || n.kind === 'done' || (n.kind === 'soon' && !waitsInSeason(h, n, now))) continue;
    const videoId = siblingVideoId(h.lastVideoId, n);
    if (!videoId) continue;
    out.push({
      entry: { ...h, lastVideoId: videoId, season: n.season, episode: n.episode, epTitle: undefined, epThumb: undefined, position: 0, duration: 0 },
      next: n, at: h.updatedAt,
    });
  }
  return out.sort((a, b) => b.at - a.at).map(({ entry, next: n }) => (n ? { entry, next: n } : { entry }));
}
