// Cached TMDB/Cinemeta lookup for My List landscape cards (backdrop, logo, and series air status).
import type { Item, Kind, Lang } from '../types';
import { getJson } from '../api/http';
import { cinemetaMeta } from '../api/cinemeta';
import { img, isReadableText, pickLogo, tmdbFindImdb } from '../api/tmdb';
import { normalizeAirDate, type SeriesAirInfo } from './newEpisode';

const TMDB_API = 'https://api.themoviedb.org/3';
const MAX_CONCURRENCY = 4;

export interface MyListCardData {
  name?: string;
  originalName?: string;
  background?: string;
  logo?: string;
  imdbId?: string;
  tmdbId?: number;
  airInfo?: SeriesAirInfo;
}

const resolvedCache = new Map<string, MyListCardData | null>();
const inflightCache = new Map<string, Promise<MyListCardData | null>>();
let activeCount = 0;
const queue: (() => void)[] = [];

function runQueued<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeCount++;
      fn().then(resolve, reject).finally(() => {
        activeCount--;
        const next = queue.shift();
        if (next) next();
      });
    };
    if (activeCount < MAX_CONCURRENCY) start();
    else queue.push(start);
  });
}

function tmdbReq(
  path: string,
  key: string,
  params: Record<string, string | number | undefined>,
  ttl: number,
) {
  const bearer = key.startsWith('eyJ');
  const qs = new URLSearchParams();
  if (!bearer) qs.set('api_key', key);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  return getJson(`${TMDB_API}${path}?${qs}`, {
    auth: bearer ? `Bearer ${key}` : undefined,
    ttl,
  });
}

function extractImdbId(item: Pick<Item, 'id' | 'imdbId'>): string | undefined {
  if (item.imdbId && /^tt\d+$/.test(item.imdbId)) return item.imdbId;
  if (/^tt\d+$/.test(item.id)) return item.id;
  return undefined;
}

function extractTmdbId(item: Pick<Item, 'id' | 'tmdbId'>): number | undefined {
  if (item.tmdbId && Number.isFinite(item.tmdbId)) return item.tmdbId;
  if (item.id.startsWith('tmdb:')) {
    const n = Number(item.id.split(':')[2]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

/** Prefer clean textless backdrops when overlaying a logo/title, then default backdrop_path. */
function pickCardBackdrop(d: any, lang: Lang): string | undefined {
  const backdrops: any[] = Array.isArray(d?.images?.backdrops) ? d.images.backdrops : [];
  const textless = backdrops.find((b) => b?.file_path && (b.iso_639_1 === null || b.iso_639_1 === ''));
  if (textless) return img(textless.file_path, 'w780');
  if (d?.backdrop_path) return img(d.backdrop_path, 'w780');
  const want = lang === 'he' ? ['he', 'iw', 'en'] : ['en'];
  for (const l of want) {
    const hit = backdrops.find((b) => b?.file_path && b.iso_639_1 === l);
    if (hit) return img(hit.file_path, 'w780');
  }
  const first = backdrops.find((b) => b?.file_path);
  return first ? img(first.file_path, 'w780') : undefined;
}

function cacheKey(item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>, lang: Lang, tmdbKey: string) {
  const tag = tmdbKey ? tmdbKey.slice(-6) : 'none';
  return `${tag}|${lang}|${item.type}|${item.id}`;
}

export function peekMyListCardData(
  item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>,
  lang: Lang,
  tmdbKey: string,
): MyListCardData | null | undefined {
  return resolvedCache.get(cacheKey(item, lang, tmdbKey));
}

function extractAirInfoFromTmdb(d: any): SeriesAirInfo | undefined {
  const l = d?.last_episode_to_air;
  const lastEpisodeToAir = l && typeof l.season_number === 'number' && typeof l.episode_number === 'number'
    ? {
        season: l.season_number,
        episode: l.episode_number,
        airDate: normalizeAirDate(l.air_date),
      }
    : null;
  const seasons = Array.isArray(d?.seasons)
    ? d.seasons
        .filter((s: any) => typeof s?.season_number === 'number' && s.season_number > 0)
        .map((s: any) => ({
          season: s.season_number as number,
          episodeCount: typeof s.episode_count === 'number' ? s.episode_count : 0,
        }))
    : undefined;
  const n = d?.next_episode_to_air;
  const nextEpisodeToAir = n && typeof n.season_number === 'number' && typeof n.episode_number === 'number'
    ? { season: n.season_number, episode: n.episode_number, airDate: normalizeAirDate(n.air_date) }
    : null;
  if (!lastEpisodeToAir && !seasons?.length) return undefined;
  return { lastEpisodeToAir, seasons, nextEpisodeToAir, ended: /ended|cancell?ed/i.test(String(d?.status || '')) };
}

async function fetchCardDataImpl(item: Item, lang: Lang, tmdbKey: string): Promise<MyListCardData | null> {
  const imdbId = extractImdbId(item);
  let tmdbId = extractTmdbId(item);
  let resolvedType: Kind = item.type;

  if (tmdbKey) {
    if (!tmdbId && imdbId) {
      const found = await tmdbFindImdb(tmdbKey, lang, imdbId, item.type).catch(() => null);
      if (found?.tmdbId) {
        tmdbId = found.tmdbId;
        resolvedType = found.type;
      }
    }
    if (tmdbId) {
      const tv = resolvedType === 'movie' ? 'movie' : 'tv';
      const ttl = resolvedType === 'series' ? 6 * 3600 : 7 * 86400;
      const d = await tmdbReq(
        `/${tv}/${tmdbId}`,
        tmdbKey,
        {
          language: lang === 'he' ? 'he-IL' : 'en-US',
          append_to_response: 'images,external_ids',
          include_image_language: lang === 'he' ? 'he,en,null' : 'en,null',
        },
        ttl,
      ).catch(() => null);

      if (d) {
        const rawName = d.title || d.name;
        const rawOrig = d.original_title || d.original_name;
        const name = isReadableText(rawName, lang) ? rawName.trim() : undefined;
        const originalName = isReadableText(rawOrig, 'en') ? rawOrig.trim() : undefined;
        const resolvedImdb = d.external_ids?.imdb_id || d.imdb_id || imdbId;
        return {
          name,
          originalName,
          background: pickCardBackdrop(d, lang),
          logo: pickLogo(d.images?.logos, lang),
          imdbId: typeof resolvedImdb === 'string' && /^tt\d+$/.test(resolvedImdb) ? resolvedImdb : imdbId,
          tmdbId,
          airInfo: resolvedType === 'series' ? extractAirInfoFromTmdb(d) : undefined,
        };
      }
    }
  }

  // Fallback without TMDB key (or if TMDB couldn't resolve the title): Cinemeta meta.
  if (imdbId) {
    const cine = await cinemetaMeta(item.type, imdbId).catch(() => null);
    if (cine) {
      return {
        originalName: isReadableText(cine.name, 'en') ? cine.name : undefined,
        background: cine.background,
        logo: cine.logo,
        imdbId,
        airInfo: item.type === 'series' && cine.episodes?.length
          ? { episodes: cine.episodes }
          : undefined,
      };
    }
  }

  return null;
}

export function fetchMyListCardData(item: Item, lang: Lang, tmdbKey: string): Promise<MyListCardData | null> {
  const k = cacheKey(item, lang, tmdbKey);
  if (resolvedCache.has(k)) return Promise.resolve(resolvedCache.get(k)!);
  const existing = inflightCache.get(k);
  if (existing) return existing;

  const p = runQueued(() => fetchCardDataImpl(item, lang, tmdbKey))
    .then((res) => {
      if (resolvedCache.size > 600) resolvedCache.delete(resolvedCache.keys().next().value!);
      resolvedCache.set(k, res);
      return res;
    })
    .catch(() => null)
    .finally(() => {
      inflightCache.delete(k);
    });

  inflightCache.set(k, p);
  return p;
}
