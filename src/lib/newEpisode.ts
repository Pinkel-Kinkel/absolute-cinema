// Pure new-episode detection logic for series in My List.
import type { Episode, HistoryEntry, Item } from '../types';
import { historyFor } from './historyIndex.ts';

export interface EpisodeRef {
  season: number;
  episode: number;
  airDate?: string; // YYYY-MM-DD
}

export interface SeasonEpisodeCount {
  season: number;
  episodeCount: number;
}

export interface SeriesAirInfo {
  /** Latest episode TMDB considers aired (last_episode_to_air). */
  lastEpisodeToAir?: EpisodeRef | null;
  /** Optional list of episodes (e.g. from Cinemeta) as fallback when TMDB data is absent. */
  episodes?: Pick<Episode, 'season' | 'episode' | 'released'>[];
  /** Season episode counts (from TMDB tv details) for rolling over to S+1 E1 accurately. */
  seasons?: SeasonEpisodeCount[];
  /** The next announced episode (TMDB next_episode_to_air). */
  nextEpisodeToAir?: EpisodeRef | null;
  /** The series is over (TMDB status Ended / Canceled). */
  ended?: boolean;
}

export interface NewEpisodeResult {
  hasNew: boolean;
  latest?: EpisodeRef;
  nextEpisode?: { season: number; episode: number };
  lastWatched?: { season: number; episode: number };
}

/** Parse a date string (YYYY-MM-DD or ISO timestamp) into canonical YYYY-MM-DD, or undefined. */
export function normalizeAirDate(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  if (!m) return undefined;
  const iso = m[1];
  const d = new Date(iso + 'T12:00:00Z');
  if (Number.isNaN(d.getTime())) return undefined;
  // Reject invalid calendar dates like 2026-02-31 that rolled over.
  if (d.toISOString().slice(0, 10) !== iso) return undefined;
  return iso;
}

/** Format a local calendar date YYYY-MM-DD for a timestamp or Date. */
export function toDateKey(input: number | Date): string {
  const d = input instanceof Date ? input : new Date(input);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Compare two regular episodes by (season, episode). Returns >0 if a is later than b. */
export function compareEpisodes(
  a: { season: number; episode: number },
  b: { season: number; episode: number },
): number {
  return a.season !== b.season ? a.season - b.season : a.episode - b.episode;
}

/** Parse a Stremio-style videoId ("tt12345:2:5" or "tmdb:series:12:2:5") into { season, episode }. */
export function parseVideoIdEpisode(videoId?: string | null): { season: number; episode: number } | null {
  if (!videoId || typeof videoId !== 'string') return null;
  const parts = videoId.split(':');
  if (parts.length < 3) return null;
  const s = Number(parts[parts.length - 2]);
  const e = Number(parts[parts.length - 1]);
  if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= 0) return null;
  return { season: s, episode: e };
}

/** Find the watch history entry matching a My List item across id, imdbId, and tmdbId. */
export function findHistoryForItem(
  history: Record<string, HistoryEntry>,
  item: Pick<Item, 'id' | 'imdbId' | 'tmdbId'>,
): HistoryEntry | undefined {
  if (!history) return undefined;
  const type = (item as Item).type;
  const known = type ? historyFor(history, item as Item) : history[item.id];
  if (known) return known;
  const imdb = item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  if (imdb && history[imdb]) return history[imdb];
  const tmdb = item.tmdbId ?? (item.id.startsWith('tmdb:series:') ? Number(item.id.split(':')[2]) || undefined : undefined);
  for (const entry of Object.values(history)) {
    if (!entry?.item) continue;
    if (imdb && (entry.item.imdbId === imdb || entry.item.id === imdb)) return entry;
    if (tmdb && entry.item.tmdbId === tmdb) return entry;
  }
  return undefined;
}

/**
 * Extract the user's highest reached regular episode (season > 0) and most recent watch timestamp.
 * Episodes that were started (position > 0) or finished both count as reached so an in-progress
 * latest episode does not falsely trigger a "New Episode" badge.
 */
export function getLastWatchedEpisode(entry?: HistoryEntry | null): {
  episode?: { season: number; episode: number };
  watchedAt: number;
} {
  if (!entry) return { watchedAt: 0 };
  let best: { season: number; episode: number } | undefined;
  let watchedAt = Number.isFinite(entry.updatedAt) && entry.updatedAt > 0 ? entry.updatedAt : 0;

  const consider = (season?: number, episode?: number, at?: number) => {
    if (typeof at === 'number' && Number.isFinite(at) && at > watchedAt) watchedAt = at;
    if (typeof season !== 'number' || typeof episode !== 'number') return;
    if (!Number.isInteger(season) || !Number.isInteger(episode) || season <= 0 || episode <= 0) return;
    if (!best || compareEpisodes({ season, episode }, best) > 0) {
      best = { season, episode };
    }
  };

  if (entry.videos) {
    for (const [vid, prog] of Object.entries(entry.videos)) {
      if (!prog) continue;
      const touched = prog.finished || prog.position > 0 || prog.updatedAt > 0;
      if (!touched) continue;
      const parsed = parseVideoIdEpisode(vid);
      if (parsed && parsed.season > 0) {
        consider(parsed.season, parsed.episode, prog.updatedAt);
      }
    }
  }

  if (typeof entry.season === 'number' && typeof entry.episode === 'number') {
    consider(entry.season, entry.episode, entry.updatedAt);
  } else if (entry.lastVideoId) {
    const parsed = parseVideoIdEpisode(entry.lastVideoId);
    if (parsed && parsed.season > 0) consider(parsed.season, parsed.episode, entry.updatedAt);
  }

  return { episode: best, watchedAt };
}

/** Pick the latest aired regular episode (season > 0, airDate <= today) from TMDB or episode list. */
export function pickLatestAiredEpisode(info: SeriesAirInfo, today: string): EpisodeRef | null {
  const candidates: EpisodeRef[] = [];

  const l = info.lastEpisodeToAir;
  if (l && Number.isInteger(l.season) && Number.isInteger(l.episode) && l.season > 0 && l.episode > 0) {
    const airDate = normalizeAirDate(l.airDate);
    if (airDate && airDate <= today) {
      candidates.push({ season: l.season, episode: l.episode, airDate });
    }
  }

  if (Array.isArray(info.episodes)) {
    for (const ep of info.episodes) {
      if (!ep || ep.season <= 0 || ep.episode <= 0) continue;
      const airDate = normalizeAirDate(ep.released);
      if (!airDate || airDate > today) continue;
      candidates.push({ season: ep.season, episode: ep.episode, airDate });
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => compareEpisodes(b, a));
  return candidates[0];
}

/** Compute the immediate next episode to watch after `watched`, up to `latest`. */
export function computeNextEpisode(
  watched: { season: number; episode: number },
  latest: EpisodeRef,
  info: SeriesAirInfo,
  today: string,
): { season: number; episode: number } {
  // If we have an explicit episode list, pick the first aired regular episode after `watched`.
  if (Array.isArray(info.episodes) && info.episodes.length) {
    const airedAfter = info.episodes
      .filter((ep) => {
        if (!ep || ep.season <= 0 || ep.episode <= 0) return false;
        if (compareEpisodes(ep, watched) <= 0) return false;
        const d = normalizeAirDate(ep.released);
        return !!d && d <= today;
      })
      .sort(compareEpisodes);
    if (airedAfter.length) {
      return { season: airedAfter[0].season, episode: airedAfter[0].episode };
    }
  }

  if (latest.season === watched.season) {
    return { season: watched.season, episode: Math.min(watched.episode + 1, latest.episode) };
  }

  const seasonInfo = info.seasons?.find((s) => s.season === watched.season);
  if (seasonInfo && seasonInfo.episodeCount > 0 && watched.episode < seasonInfo.episodeCount) {
    return { season: watched.season, episode: watched.episode + 1 };
  }

  if (info.seasons?.length) {
    const nextSeason = info.seasons
      .filter((s) => s.season > watched.season && s.season <= latest.season && s.episodeCount > 0)
      .sort((a, b) => a.season - b.season)[0];
    if (nextSeason) return { season: nextSeason.season, episode: 1 };
  }

  return { season: latest.season, episode: 1 };
}

/**
 * Determine whether a My List title has a new episode available since the user last watched it.
 *
 * Rules:
 * - Movies never trigger.
 * - Requires existing watch history for the series.
 * - Latest aired regular episode (season > 0, airDate <= today) must be newer than the user's
 *   highest reached episode (or aired strictly after lastWatchedAt if episode numbers weren't saved).
 * - Latest episode's airDate must be on or after the day the user last watched the series so old
 *   finished shows (e.g. ended years ago) never show a false "New Episode" badge.
 */
export function checkNewEpisode(opts: {
  type: Item['type'];
  history?: HistoryEntry | null;
  airInfo?: SeriesAirInfo | null;
  now?: Date;
}): NewEpisodeResult {
  const { type, history, airInfo, now = new Date() } = opts;
  if (type !== 'series' || !history || !airInfo) return { hasNew: false };

  const today = toDateKey(now);
  const latest = pickLatestAiredEpisode(airInfo, today);
  if (!latest || !latest.airDate) return { hasNew: false };

  const { episode: watched, watchedAt } = getLastWatchedEpisode(history);
  const watchedDate = watchedAt > 0 ? toDateKey(watchedAt) : undefined;

  if (watched) {
    if (compareEpisodes(latest, watched) <= 0) {
      return { hasNew: false, latest, lastWatched: watched };
    }
    if (watchedDate && latest.airDate < watchedDate) {
      return { hasNew: false, latest, lastWatched: watched };
    }
    const nextEpisode = computeNextEpisode(watched, latest, airInfo, today);
    return { hasNew: true, latest, nextEpisode, lastWatched: watched };
  }

  // Fallback when history exists (e.g. imported entry without parsed S/E) with a real timestamp.
  if (watchedDate && latest.airDate > watchedDate) {
    return {
      hasNew: true,
      latest,
      nextEpisode: { season: latest.season, episode: latest.episode },
    };
  }

  return { hasNew: false, latest };
}

/** Build the playable Stremio videoId for an episode when an IMDb id is known. */
export function episodeVideoId(
  item: Pick<Item, 'id' | 'imdbId'>,
  ep: { season: number; episode: number },
  resolvedImdbId?: string,
): string | undefined {
  const imdb = resolvedImdbId || item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  return imdb ? `${imdb}:${ep.season}:${ep.episode}` : undefined;
}
