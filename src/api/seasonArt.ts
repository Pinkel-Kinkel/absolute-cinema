// Season-specific poster, backdrop, logo, title and trailers for series.
// Prefers TMDB season images/stills & season poster_path (cached), falls back to Wikidata/TVmaze (seasons.ts),
// then episode stills, and finally the series-level art (never a portrait poster as season backdrop).
import { useEffect, useMemo, useState } from 'react';
import type { Item, Lang, Meta } from '../types';
import { storyShow } from '../lib/stories.ts';
import { useStore } from '../store';
import {
  getTmdbSeasonAlias,
  tmdbFindImdb,
  tmdbSeasonImages,
  tmdbSeasonStills,
  tmdbSeasonVideos,
  type TmdbSeasonImages,
  type TmdbSeasonStills,
} from './tmdb';
import {
  getSeasons,
  isMetahubUrl,
  isOwnSeasonName,
  peekSeasons,
  seasonOwnName,
  seasonSubtitle,
  type SeasonInfo,
  type Seasons,
} from './seasons';
import {
  isImageFailed,
  tvmazeSeasonEpisodes,
  tvmazeShowByImdb,
  type TvmazeArt,
  type TvmazeEpisode,
} from './heposters';

export interface SeasonArt {
  poster?: string;
  background?: string;
  logo?: string;
  name?: string;
  subtitle?: string;
}

const imgInflight = new Map<string, Promise<TmdbSeasonImages>>();
const imgResolved = new Map<string, TmdbSeasonImages>();
const stillInflight = new Map<string, Promise<TmdbSeasonStills>>();
const stillResolved = new Map<string, TmdbSeasonStills>();
const vidInflight = new Map<string, Promise<string[]>>();
const vidResolved = new Map<string, string[]>();
const tmdbIdInflight = new Map<string, Promise<number | null>>();
const tmdbIdResolved = new Map<string, number | null>();

function extractTmdbId(meta: Meta | Item): number | undefined {
  if (meta.tmdbId) return meta.tmdbId;
  if (meta.id.startsWith('tmdb:series:')) {
    const n = Number(meta.id.split(':')[2]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function extractImdbId(meta: Meta | Item): string | undefined {
  if (meta.imdbId && /^tt\d+$/.test(meta.imdbId)) return meta.imdbId;
  if (/^tt\d+$/.test(meta.id)) return meta.id;
  return undefined;
}

function keyTag(key: string) {
  return key.slice(-6);
}

function upgradeStill(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace('/t/p/w500/', '/t/p/w1280/').replace('/t/p/w300/', '/t/p/w1280/');
}

function fetchSeasonImagesCached(key: string, lang: Lang, tmdbId: number, season: number): Promise<TmdbSeasonImages> {
  const k = `${keyTag(key)}|${lang}|${tmdbId}|${season}`;
  if (imgResolved.has(k)) return Promise.resolve(imgResolved.get(k)!);
  if (!imgInflight.has(k)) {
    const p = tmdbSeasonImages(key, lang, tmdbId, season).then((res) => {
      if (imgResolved.size > 1000) imgResolved.delete(imgResolved.keys().next().value!);
      imgResolved.set(k, res);
      return res;
    });
    imgInflight.set(k, p);
    p.catch(() => setTimeout(() => imgInflight.delete(k), 60000));
  }
  return imgInflight.get(k)!;
}

function fetchSeasonStillsCached(key: string, lang: Lang, tmdbId: number, season: number): Promise<TmdbSeasonStills> {
  const k = `${keyTag(key)}|${lang}|${tmdbId}|${season}`;
  if (stillResolved.has(k)) return Promise.resolve(stillResolved.get(k)!);
  if (!stillInflight.has(k)) {
    const p = tmdbSeasonStills(key, lang, tmdbId, season).then((res) => {
      if (stillResolved.size > 1000) stillResolved.delete(stillResolved.keys().next().value!);
      stillResolved.set(k, res);
      return res;
    });
    stillInflight.set(k, p);
    p.catch(() => setTimeout(() => stillInflight.delete(k), 60000));
  }
  return stillInflight.get(k)!;
}

function fetchSeasonVideosCached(key: string, lang: Lang, tmdbId: number, season: number): Promise<string[]> {
  const k = `${keyTag(key)}|${lang}|${tmdbId}|${season}`;
  if (vidResolved.has(k)) return Promise.resolve(vidResolved.get(k)!);
  if (!vidInflight.has(k)) {
    const p = tmdbSeasonVideos(key, lang, tmdbId, season).then((res) => {
      if (vidResolved.size > 1000) vidResolved.delete(vidResolved.keys().next().value!);
      vidResolved.set(k, res);
      return res;
    });
    vidInflight.set(k, p);
    p.catch(() => setTimeout(() => vidInflight.delete(k), 60000));
  }
  return vidInflight.get(k)!;
}

function resolveTmdbIdCached(key: string, lang: Lang, imdbId: string): Promise<number | null> {
  const k = `${keyTag(key)}|${imdbId}`;
  if (tmdbIdResolved.has(k)) return Promise.resolve(tmdbIdResolved.get(k)!);
  if (!tmdbIdInflight.has(k)) {
    const p = tmdbFindImdb(key, lang, imdbId).then((found) => {
      const id = found?.type === 'series' && found.tmdbId ? found.tmdbId : null;
      if (tmdbIdResolved.size > 1000) tmdbIdResolved.delete(tmdbIdResolved.keys().next().value!);
      tmdbIdResolved.set(k, id);
      return id;
    });
    tmdbIdInflight.set(k, p);
    p.catch(() => setTimeout(() => tmdbIdInflight.delete(k), 60000));
  }
  return tmdbIdInflight.get(k)!;
}

function aliveUrl(url?: string | null): string | undefined {
  return url && !isImageFailed(url) ? url : undefined;
}

export function resolveSeasonArt(args: {
  meta: Meta | Item | null | undefined;
  season?: number;
  episode?: number;
  lang: Lang;
  tmdbImg?: TmdbSeasonImages;
  tmdbStill?: string;
  sInfo?: SeasonInfo;
  tvmaze?: TvmazeArt | null;
  tvmazeStill?: string;
}): SeasonArt {
  const { meta, season, episode, lang, tmdbImg, tmdbStill, sInfo, tvmaze, tvmazeStill } = args;
  if (!meta) return {};
  if (meta.type !== 'series' || season === undefined) {
    return {
      poster: aliveUrl(meta.poster) || tvmaze?.poster || meta.poster,
      background: aliveUrl(meta.background) || tvmaze?.background || aliveUrl(meta.poster) || tvmaze?.poster || meta.background || meta.poster,
      logo: aliveUrl(meta.logo) || tvmaze?.logo || meta.logo,
      name: meta.name,
    };
  }

  const full = meta as Meta;
  const tmdbSeasonMeta = full.seasonMetas?.[season];
  const showNames = [meta.name, meta.originalName];
  const ownName =
    seasonOwnName(sInfo, lang, showNames) ||
    (isOwnSeasonName(tmdbSeasonMeta?.name, showNames) ? tmdbSeasonMeta!.name!.trim() : null);
  const rawSeasonName = (lang === 'he' && sInfo?.he) || sInfo?.en || sInfo?.he || tmdbSeasonMeta?.name;
  const subtitle = ownName ? undefined : (seasonSubtitle(rawSeasonName, showNames) || undefined);

  const seasonEps = full.episodes?.filter((e) => e.season === season) || [];
  const epMatch = episode !== undefined ? seasonEps.find((e) => e.episode === episode && e.thumbnail) : undefined;
  const epStill = aliveUrl(epMatch?.thumbnail) || aliveUrl(seasonEps.find((e) => e.thumbnail && !isImageFailed(e.thumbnail))?.thumbnail);

  const seasonPoster = aliveUrl(tmdbImg?.poster) || aliveUrl(tmdbSeasonMeta?.poster) || aliveUrl(sInfo?.image);
  const poster = seasonPoster || aliveUrl(meta.poster) || tvmaze?.poster || meta.poster;
  // Sharp landscape backdrop only: TMDB season backdrop -> TMDB HD episode still -> Cinemeta episode still -> series backdrop -> TVmaze.
  // Never use a portrait season poster as a blurred background.
  const background =
    aliveUrl(tmdbImg?.background) ||
    aliveUrl(tmdbStill) ||
    upgradeStill(epStill) ||
    aliveUrl(meta.background) ||
    aliveUrl(tvmazeStill) ||
    aliveUrl(tvmaze?.background) ||
    meta.background;
  // The title over a season is always the series' name (the part's name is the line under it), so its logo fits
  // every season. TMDB has no logos of single seasons: hiding it for named ones left them without any.
  const logo = aliveUrl(tmdbImg?.logo) || aliveUrl(meta.logo) || tvmaze?.logo || meta.logo;
  const name = ownName || meta.name;

  return { poster, background, logo, name, subtitle };
}

export function useSeasonArt(
  meta: Meta | Item | null | undefined,
  season?: number,
  episode?: number,
): SeasonArt {
  const lang = useStore((s) => s.settings.lang);
  const tmdbKey = useStore((s) => s.settings.tmdbKey);

  const active = !!meta && meta.type === 'series' && season !== undefined;
  const imdbId = active ? extractImdbId(meta) : undefined;
  const story = active ? storyShow(imdbId, season) : undefined;
  const directTmdbId = story ?? (active ? extractTmdbId(meta) : undefined);
  const cachedTmdbId = active && !directTmdbId && tmdbKey && imdbId ? tmdbIdResolved.get(`${keyTag(tmdbKey)}|${imdbId}`) : undefined;
  const tmdbId = directTmdbId ?? (cachedTmdbId ?? undefined);
  const alias = imdbId ? getTmdbSeasonAlias(imdbId) : undefined;
  const tmdbSeasonNum = active && season !== undefined
    ? story ? 1 : (alias && alias.tmdbId === tmdbId && season === 1 ? alias.season : season)
    : undefined;
  const imgKey = active && tmdbKey && tmdbId && tmdbSeasonNum !== undefined ? `${keyTag(tmdbKey)}|${lang}|${tmdbId}|${tmdbSeasonNum}` : '';
  const reqKey = active ? `${meta.id}|${season}|${lang}|${tmdbKey ? keyTag(tmdbKey) : ''}` : '';

  const [fetched, setFetched] = useState<{
    key: string;
    tmdbImg?: TmdbSeasonImages;
    tmdbStills?: TmdbSeasonStills;
    seasons?: Seasons;
    tvmaze?: TvmazeArt | null;
    tvmazeEps?: TvmazeEpisode[];
  }>({ key: '' });

  useEffect(() => {
    if (!active || season === undefined) return;
    let live = true;

    if (tmdbKey) {
      const idPromise = tmdbId
        ? Promise.resolve<number | null>(tmdbId)
        : imdbId
          ? resolveTmdbIdCached(tmdbKey, lang, imdbId).catch(() => null)
          : Promise.resolve<number | null>(null);

      idPromise.then((resolvedId) => {
        if (!live || !resolvedId) return;
        const resolvedAlias = imdbId ? getTmdbSeasonAlias(imdbId) : undefined;
        const sNum = story ? 1 : resolvedAlias && resolvedAlias.tmdbId === resolvedId && season === 1 ? resolvedAlias.season : season;
        const k = `${keyTag(tmdbKey)}|${lang}|${resolvedId}|${sNum}`;
        const ensureStills = () => {
          if (stillResolved.has(k)) {
            const hit = stillResolved.get(k);
            setFetched((prev) =>
              prev.key === reqKey && prev.tmdbStills === hit
                ? prev
                : { ...(prev.key === reqKey ? prev : { key: reqKey }), tmdbStills: hit },
            );
            return;
          }
          fetchSeasonStillsCached(tmdbKey, lang, resolvedId, sNum)
            .then((stills) => {
              if (!live) return;
              setFetched((prev) => ({ ...(prev.key === reqKey ? prev : { key: reqKey }), tmdbStills: stills }));
            })
            .catch(() => {});
        };

        if (imgResolved.has(k)) {
          const hit = imgResolved.get(k)!;
          setFetched((prev) =>
            prev.key === reqKey && prev.tmdbImg === hit
              ? prev
              : { ...(prev.key === reqKey ? prev : { key: reqKey }), tmdbImg: hit },
          );
          if (!hit.background) ensureStills();
          return;
        }
        fetchSeasonImagesCached(tmdbKey, lang, resolvedId, sNum)
          .then((res) => {
            if (!live) return;
            setFetched((prev) => ({ ...(prev.key === reqKey ? prev : { key: reqKey }), tmdbImg: res }));
            if (!res.background) ensureStills();
          })
          .catch(() => { if (live) ensureStills(); });
      });
    }

    if (imdbId) {
      if (peekSeasons(imdbId)) {
        const hit = peekSeasons(imdbId);
        setFetched((prev) => (prev.key === reqKey && prev.seasons === hit ? prev : { ...(prev.key === reqKey ? prev : { key: reqKey }), seasons: hit }));
      } else {
        getSeasons(imdbId)
          .then((s) => {
            if (!live) return;
            setFetched((prev) => ({ ...(prev.key === reqKey ? prev : { key: reqKey }), seasons: s }));
          })
          .catch(() => {});
      }

      const mayNeedTvmaze =
        !tmdbKey ||
        !tmdbId ||
        !meta.background ||
        !meta.poster ||
        isMetahubUrl(meta.background) ||
        isMetahubUrl(meta.poster);
      if (mayNeedTvmaze) {
        tvmazeShowByImdb(imdbId)
          .then((tv) => {
            if (!live || !tv) return;
            setFetched((prev) => ({ ...(prev.key === reqKey ? prev : { key: reqKey }), tvmaze: tv }));
          })
          .catch(() => {});
        tvmazeSeasonEpisodes(imdbId, season)
          .then((eps) => {
            if (!live || !eps.length) return;
            setFetched((prev) => ({ ...(prev.key === reqKey ? prev : { key: reqKey }), tvmazeEps: eps }));
          })
          .catch(() => {});
      }
    }

    return () => { live = false; };
  }, [active, reqKey, tmdbKey, tmdbId, imdbId, lang, season, meta?.background, meta?.poster]);

  const tmdbImg = (imgKey ? imgResolved.get(imgKey) : undefined) ?? (fetched.key === reqKey ? fetched.tmdbImg : undefined);
  const tmdbStills = (imgKey ? stillResolved.get(imgKey) : undefined) ?? (fetched.key === reqKey ? fetched.tmdbStills : undefined);
  const tmdbStill = (episode !== undefined ? tmdbStills?.byEp[episode] : undefined) || tmdbStills?.first;
  const seasons = (imdbId ? peekSeasons(imdbId) : undefined) ?? (fetched.key === reqKey ? fetched.seasons : undefined);
  const sInfo = active && season !== undefined ? seasons?.[season] : undefined;
  const tvmaze = fetched.key === reqKey ? fetched.tvmaze : undefined;
  const tvmazeEps = fetched.key === reqKey ? fetched.tvmazeEps : undefined;
  const tvmazeStill =
    (episode !== undefined ? tvmazeEps?.find((e) => e.episode === episode && e.thumbnail)?.thumbnail : undefined) ||
    tvmazeEps?.find((e) => e.thumbnail)?.thumbnail;

  return useMemo(
    () => resolveSeasonArt({ meta, season, episode, lang, tmdbImg, tmdbStill, sInfo, tvmaze, tvmazeStill }),
    [meta, season, episode, lang, tmdbImg, tmdbStill, sInfo, tvmaze, tvmazeStill],
  );
}

/** Cached TMDB trailers (YouTube keys) for a specific season. */
export async function getSeasonTrailers(
  meta: Meta | Item | null | undefined,
  season: number | undefined,
  key: string,
  lang: Lang,
): Promise<string[]> {
  if (!meta || meta.type !== 'series' || season === undefined || !key) return [];
  const imdbId = extractImdbId(meta);
  const story = storyShow(imdbId, season);
  const direct = story ?? extractTmdbId(meta);
  const tmdbId = direct ?? (imdbId ? await resolveTmdbIdCached(key, lang, imdbId).catch(() => null) : null);
  if (!tmdbId) return [];
  const alias = imdbId ? getTmdbSeasonAlias(imdbId) : undefined;
  const sNum = story ? 1 : alias && alias.tmdbId === tmdbId && season === 1 ? alias.season : season;
  return fetchSeasonVideosCached(key, lang, tmdbId, sNum).catch(() => []);
}

/** Returns cached/fetched YouTube trailer keys for the selected season (undefined while loading). */
export function useSeasonTrailers(
  meta: Meta | Item | null | undefined,
  season?: number,
): string[] | undefined {
  const lang = useStore((s) => s.settings.lang);
  const tmdbKey = useStore((s) => s.settings.tmdbKey);

  const active = !!meta && meta.type === 'series' && season !== undefined && !!tmdbKey;
  const imdbId = active ? extractImdbId(meta) : undefined;
  const directTmdbId = storyShow(imdbId, season) ?? (active ? extractTmdbId(meta) : undefined);
  const cachedTmdbId = active && !directTmdbId && imdbId ? tmdbIdResolved.get(`${keyTag(tmdbKey)}|${imdbId}`) : undefined;
  const tmdbId = directTmdbId ?? (cachedTmdbId ?? undefined);
  const vidKey = active && tmdbId ? `${keyTag(tmdbKey)}|${lang}|${tmdbId}|${storyShow(imdbId, season) ? 1 : season}` : '';
  const reqKey = active ? `${meta.id}|${season}|${lang}|${keyTag(tmdbKey)}` : '';

  const [fetched, setFetched] = useState<{ key: string; videos?: string[] }>({ key: '' });

  useEffect(() => {
    if (!active || season === undefined) return;
    let live = true;
    getSeasonTrailers(meta, season, tmdbKey, lang).then((videos) => {
      if (!live) return;
      setFetched({ key: reqKey, videos });
    });
    return () => { live = false; };
  }, [active, reqKey, meta, season, tmdbKey, lang]);

  if (!active) return [];
  return (vidKey ? vidResolved.get(vidKey) : undefined) ?? (fetched.key === reqKey ? fetched.videos : undefined);
}
