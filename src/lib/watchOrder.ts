import type { Episode, HistoryEntry, Kind, Lang, Meta } from '../types';
import type { Franchise } from '../api/franchise';
import type { Seasons } from '../api/seasons';
import { airedEpisodes } from './aired.ts';

export interface WatchOrderEntry {
  key: string;
  id: string;
  type: Kind;
  name: string;
  poster?: string;
  season?: number;
  date?: string;
  years?: string;
  special: boolean;
  current: boolean;
  watched: boolean;
}

// A year-only source stays a year: missing dates must not become invented release dates.
function release(value?: string | null): string | undefined {
  return value?.match(/^(\d{4})(?:-\d{2}(?:-\d{2})?)?/)?.[0];
}

export function episodesWatched(episodes: Episode[], history?: HistoryEntry): boolean {
  const out = airedEpisodes(episodes);
  return out.length > 0 && out.every((ep) => !!history?.videos?.[ep.id]?.finished);
}

function seriesWatched(meta: Meta | undefined, history?: HistoryEntry): boolean {
  const episodes = (meta?.episodes || []).filter((ep) => ep.season > 0);
  // Some metadata providers load just one season. Never call that the whole show.
  return !!meta && (meta.seasons || []).filter((n) => n > 0).every((n) => episodes.some((ep) => ep.season === n))
    && episodesWatched(episodes, history);
}

export function orderWatchEntries(entries: WatchOrderEntry[]): WatchOrderEntry[] {
  return entries.map((entry, index) => ({ entry, index })).sort((a, b) =>
    Number(a.entry.special) - Number(b.entry.special) ||
    (a.entry.date || '9999').localeCompare(b.entry.date || '9999') ||
    a.index - b.index,
  ).map(({ entry }) => entry);
}

export function buildWatchOrder({ meta, franchise, seasons = {}, lang, history = {}, selectedSeason, relatedMeta = {} }: {
  meta: Meta; franchise?: Franchise | null; seasons?: Seasons | null; lang: Lang;
  history?: Record<string, HistoryEntry>; selectedSeason?: number | null;
  relatedMeta?: Record<string, Meta>;
}): WatchOrderEntry[] {
  const entries: WatchOrderEntry[] = [];
  const imdb = meta.imdbId || meta.id;
  const findHistory = (id: string) => history[id] || Object.values(history).find((h) => h.item.imdbId === id);
  const h = history[meta.id] || findHistory(imdb);
  const seasonNumbers = [...new Set([...(meta.seasons || []), ...Object.keys(seasons || {}).map(Number),
    ...Object.keys(meta.seasonMetas || {}).map(Number), ...(meta.episodes || []).map((e) => e.season)])]
    .filter((n) => Number.isInteger(n) && n >= 0).sort((a, b) => a - b);
  if (meta.type === 'series' && seasonNumbers.length) {
    for (const season of seasonNumbers) {
      const info = seasons?.[season];
      const sm = meta.seasonMetas?.[season];
      const eps = (meta.episodes || []).filter((ep) => ep.season === season);
      const dates = eps.map((ep) => release(ep.released)).filter((d): d is string => !!d).sort();
      const date = dates[0] || release(info?.year) || release(sm?.year);
      const end = dates[dates.length - 1]?.slice(0, 4);
      const start = date?.slice(0, 4);
      entries.push({ key: `${meta.id}:season:${season}`, id: meta.id, type: 'series', season,
        name: (lang === 'he' ? info?.he || info?.en : info?.en) || sm?.name || meta.name,
        poster: info?.image || sm?.poster || meta.poster, date,
        years: start && end && start !== end ? `${start}–${end}` : start,
        special: season === 0, current: selectedSeason == null || selectedSeason === season,
        watched: episodesWatched(eps, h) });
    }
  } else {
    entries.push({ key: meta.id, id: meta.id, type: meta.type, name: meta.name, poster: meta.poster,
      date: release(meta.releaseDate || meta.released || meta.year), years: meta.year,
      special: false, current: true,
      watched: meta.type === 'movie' ? !!h?.finished : seriesWatched(meta, h) });
  }
  const seen = new Set([meta.id, imdb]);
  for (const f of [...(franchise?.collection || []), ...(franchise?.related || []), ...(franchise?.films || [])]) {
    if (seen.has(f.imdb)) continue;
    seen.add(f.imdb);
    const name = (lang === 'he' ? f.he || f.en : f.en || f.he) || f.imdb;
    const other = relatedMeta[f.imdb];
    entries.push({ key: f.imdb, id: f.imdb, type: f.type, name,
      poster: other?.poster || `https://images.metahub.space/poster/small/${f.imdb}/img`,
      date: release(f.date || f.year), years: f.year || undefined,
      special: !!f.special || /\b(?:OVA|OAD|specials?)\b/i.test(name), current: false,
      watched: f.type === 'movie' ? !!findHistory(f.imdb)?.finished : seriesWatched(other, findHistory(f.imdb)) });
  }
  return orderWatchEntries(entries);
}
