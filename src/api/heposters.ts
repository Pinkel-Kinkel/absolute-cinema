// Hebrew posters on cards (no TMDB key) + image fallback chain (metahub -> TMDB -> TVmaze -> Cinemeta).
import { useEffect, useState } from 'react';
import { getState, useStore } from '../store';
import type { Item, Kind, Lang, Meta } from '../types';
import { api } from './backendClient';
import { getJson } from './http';
import { cinemetaMeta } from './cinemeta';
import {
  getTmdbSeasonAlias,
  tmdbFindImdb,
  tmdbImages,
  tmdbSeasonImages,
  tmdbSeasonStills,
  type TmdbSeasonImages,
  type TmdbSeasonStills,
} from './tmdb';
import { parseMetahubUrl } from './seasons';

const cache = new Map<string, string | null>();
const waiting = new Map<string, ((p: string | null) => void)[]>();
let timer: ReturnType<typeof setTimeout> | undefined;

function flush() {
  timer = undefined;
  const all = [...waiting.keys()];
  for (let i = 0; i < all.length; i += 50) {
    const chunk = all.slice(i, i + 50);
    api(`/api/heposters?articles=${encodeURIComponent(chunk.join('|'))}`)
      .then((r) => r.json())
      .catch(() => ({}))
      .then((j: Record<string, string | null>) => {
        for (const a of chunk) {
          const p = j[a] ?? null;
          if (a in j) cache.set(a, p);
          (waiting.get(a) || []).forEach((cb) => cb(p));
          waiting.delete(a);
        }
      });
  }
}

function hePoster(article: string): Promise<string | null> {
  if (cache.has(article)) return Promise.resolve(cache.get(article)!);
  return new Promise((resolve) => {
    waiting.set(article, [...(waiting.get(article) || []), resolve]);
    if (!timer) timer = setTimeout(flush, 80);
  });
}

/** The poster to show: Hebrew when in Hebrew mode and one exists, otherwise the catalog's (or metahub fallback trigger). */
export function usePoster(it: Item): string | undefined {
  const lang = useStore((s) => s.settings.lang);
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const article = lang === 'he' && !tmdbKey ? it.heArticle : null;
  const [p, setP] = useState<string | null | undefined>(() => (article ? cache.get(article) : undefined));
  useEffect(() => {
    if (!article) { setP(undefined); return; }
    let live = true;
    hePoster(article).then((x) => live && setP(x));
    return () => { live = false; };
  }, [article]);
  if (article && p) return p;
  if (it.poster) return it.poster;
  const imdb = it.imdbId || (/^tt\d+$/.test(it.id) ? it.id : undefined);
  return imdb ? `https://images.metahub.space/poster/medium/${imdb}/img` : undefined;
}

// ---------- TVmaze lookup (cached via /api/fetch) ----------

export interface TvmazeArt {
  id: number;
  poster?: string;
  background?: string;
  logo?: string;
}

export interface TvmazeEpisode {
  season: number;
  episode: number;
  title?: string;
  overview?: string;
  thumbnail?: string;
  released?: string;
}

const stripHtml = (h?: string | null) =>
  h ? h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim() || undefined : undefined;

function pickTvmazeImg(images: any[] | undefined, type: string): string | undefined {
  if (!Array.isArray(images)) return undefined;
  const matches = images.filter((x) => x?.type === type && (x.resolutions?.original?.url || x.resolutions?.medium?.url));
  const best = matches.find((x) => x.main) || matches[0];
  return best?.resolutions?.original?.url || best?.resolutions?.medium?.url || undefined;
}

const tvmazeShowCache = new Map<string, Promise<TvmazeArt | null>>();
export function tvmazeShowByImdb(imdbId: string): Promise<TvmazeArt | null> {
  if (!/^tt\d+$/.test(imdbId)) return Promise.resolve(null);
  if (!tvmazeShowCache.has(imdbId)) {
    const p = (async (): Promise<TvmazeArt | null> => {
      try {
        const show = await getJson(`https://api.tvmaze.com/lookup/shows?imdb=${imdbId}`, { ttl: 7 * 86400 });
        if (!show?.id) return null;
        const imgs = await getJson(`https://api.tvmaze.com/shows/${show.id}/images`, { ttl: 7 * 86400 }).catch(() => []);
        return {
          id: show.id,
          poster: pickTvmazeImg(imgs, 'poster') || show.image?.original || show.image?.medium || undefined,
          background: pickTvmazeImg(imgs, 'background') || undefined,
          logo: pickTvmazeImg(imgs, 'typography') || undefined,
        };
      } catch {
        return null;
      }
    })();
    if (tvmazeShowCache.size > 1000) tvmazeShowCache.delete(tvmazeShowCache.keys().next().value!);
    tvmazeShowCache.set(imdbId, p);
  }
  return tvmazeShowCache.get(imdbId)!;
}

const tvmazeAllEpsCache = new Map<string, Promise<TvmazeEpisode[]>>();
function tvmazeAllEpisodes(imdbId: string): Promise<TvmazeEpisode[]> {
  if (!/^tt\d+$/.test(imdbId)) return Promise.resolve([]);
  if (!tvmazeAllEpsCache.has(imdbId)) {
    const p = (async (): Promise<TvmazeEpisode[]> => {
      const show = await tvmazeShowByImdb(imdbId);
      if (!show) return [];
      try {
        const list = await getJson(`https://api.tvmaze.com/shows/${show.id}/episodes`, { ttl: 24 * 3600 });
        if (!Array.isArray(list)) return [];
        return list
          .filter((e: any) => typeof e?.season === 'number' && typeof e?.number === 'number')
          .map((e: any) => ({
            season: e.season,
            episode: e.number,
            title: e.name || undefined,
            overview: stripHtml(e.summary),
            thumbnail: e.image?.original || e.image?.medium || undefined,
            released: e.airdate || undefined,
          }));
      } catch {
        return [];
      }
    })();
    if (tvmazeAllEpsCache.size > 500) tvmazeAllEpsCache.delete(tvmazeAllEpsCache.keys().next().value!);
    tvmazeAllEpsCache.set(imdbId, p);
  }
  return tvmazeAllEpsCache.get(imdbId)!;
}

export async function tvmazeSeasonEpisodes(imdbId: string, season: number): Promise<TvmazeEpisode[]> {
  const all = await tvmazeAllEpisodes(imdbId);
  return all.filter((e) => e.season === season);
}

// ---------- Failed-URL tracking & staged metahub fallback (TMDB -> TVmaze -> Cinemeta) ----------

// a picture that failed is skipped for a while, not for good: one lost request must not hide a logo until the app restarts
const FAILED_FOR_MS = 3 * 60e3;
const failedUrls = new Map<string, number>();
const workingFallbacks = new Map<string, string>();

export function markImageFailed(url: string | undefined) {
  if (!url) return;
  if (failedUrls.size > 4000) failedUrls.delete(failedUrls.keys().next().value!);
  failedUrls.set(url, Date.now());
}

export function isImageFailed(url: string | undefined): boolean {
  return !!url && Date.now() - (failedUrls.get(url) || 0) < FAILED_FOR_MS;
}

export function markImageLoaded(originalUrl: string | undefined, loadedUrl: string | undefined) {
  if (!originalUrl || !loadedUrl || originalUrl === loadedUrl) return;
  if (workingFallbacks.size > 2000) workingFallbacks.delete(workingFallbacks.keys().next().value!);
  workingFallbacks.set(getState().settings.lang + '|' + originalUrl, loadedUrl);
}

export function peekImageFallback(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const key = getState().settings.lang + '|' + url;
  const hit = workingFallbacks.get(key);
  if (hit && failedUrls.has(hit)) {
    workingFallbacks.delete(key);
    return undefined;
  }
  return hit;
}

export type FallbackStage = 'tmdb' | 'tvmaze' | 'cinemeta';
export const FALLBACK_STAGES: readonly FallbackStage[] = ['tmdb', 'tvmaze', 'cinemeta'];

const findImdbCache = new Map<string, Promise<Item | null>>();
function findTmdbCached(key: string, lang: Lang, imdbId: string): Promise<Item | null> {
  const k = `${key.slice(-6)}|${lang}|${imdbId}`;
  if (!findImdbCache.has(k)) {
    const p = tmdbFindImdb(key, lang, imdbId).catch(() => null);
    if (findImdbCache.size > 1000) findImdbCache.delete(findImdbCache.keys().next().value!);
    findImdbCache.set(k, p);
  }
  return findImdbCache.get(k)!;
}

const tmdbImgCache = new Map<string, Promise<TmdbSeasonImages>>();
function tmdbImagesCached(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<TmdbSeasonImages> {
  const k = `${key.slice(-6)}|${lang}|${type}|${tmdbId}`;
  if (!tmdbImgCache.has(k)) {
    const p = tmdbImages(key, lang, type, tmdbId).catch(() => ({} as TmdbSeasonImages));
    if (tmdbImgCache.size > 1000) tmdbImgCache.delete(tmdbImgCache.keys().next().value!);
    tmdbImgCache.set(k, p);
  }
  return tmdbImgCache.get(k)!;
}

const tmdbStillsCache = new Map<string, Promise<TmdbSeasonStills>>();
function tmdbStillsCached(key: string, lang: Lang, tmdbId: number, season: number): Promise<TmdbSeasonStills> {
  const k = `${key.slice(-6)}|${lang}|${tmdbId}|${season}`;
  if (!tmdbStillsCache.has(k)) {
    const p = tmdbSeasonStills(key, lang, tmdbId, season).catch(() => ({ byEp: {} } as TmdbSeasonStills));
    if (tmdbStillsCache.size > 500) tmdbStillsCache.delete(tmdbStillsCache.keys().next().value!);
    tmdbStillsCache.set(k, p);
  }
  return tmdbStillsCache.get(k)!;
}

const cineCache = new Map<string, Promise<Meta | null>>();
function cinemetaCached(imdbId: string, type?: Kind): Promise<Meta | null> {
  const k = `${type || 'any'}|${imdbId}`;
  if (!cineCache.has(k)) {
    const first: Kind = type || 'series';
    const second: Kind = first === 'movie' ? 'series' : 'movie';
    const p = cinemetaMeta(first, imdbId)
      .catch(() => (type ? null : cinemetaMeta(second, imdbId).catch(() => null)));
    if (cineCache.size > 1000) cineCache.delete(cineCache.keys().next().value!);
    cineCache.set(k, p);
  }
  return cineCache.get(k)!;
}

function dedupeCandidates(urls: (string | undefined)[], excludeUrl: string): string[] {
  const seen = new Set<string>([excludeUrl]);
  const out: string[] = [];
  for (const u of urls) {
    if (!u || seen.has(u) || failedUrls.has(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

/** Resolve candidate fallback URLs for a single stage (TMDB -> TVmaze -> Cinemeta) after a metahub 404. */
export async function resolveMetahubStage(
  url: string,
  stage: FallbackStage,
  opts?: { type?: Kind },
): Promise<string[]> {
  const target = parseMetahubUrl(url);
  if (!target) return [];
  const { tmdbKey, lang } = getState().settings;

  if (stage === 'tmdb') {
    if (!tmdbKey) return [];
    const found = await findTmdbCached(tmdbKey, lang, target.imdbId);
    if (!found?.tmdbId) return [];
    const alias = getTmdbSeasonAlias(target.imdbId);
    if (target.kind === 'episode') {
      if (found.type !== 'series') return [];
      const sNum = alias && target.season === 1 ? alias.season : target.season;
      const stills = await tmdbStillsCached(tmdbKey, lang, found.tmdbId, sNum);
      return dedupeCandidates([stills.byEp[target.episode]], url);
    }
    const candidates: (string | undefined)[] = [];
    if (target.kind === 'poster') {
      candidates.push(found.poster);
      if (!found.poster) {
        const imgs = await tmdbImagesCached(tmdbKey, lang, found.type, found.tmdbId);
        candidates.push(imgs.poster);
      }
    } else if (target.kind === 'background') {
      if (alias) {
        const [sImg, sStills] = await Promise.all([
          tmdbSeasonImages(tmdbKey, lang, alias.tmdbId, alias.season).catch(() => ({} as TmdbSeasonImages)),
          tmdbStillsCached(tmdbKey, lang, alias.tmdbId, alias.season),
        ]);
        candidates.push(sImg.background, sStills.first);
      }
      candidates.push(found.background);
      if (!found.background) {
        const imgs = await tmdbImagesCached(tmdbKey, lang, found.type, found.tmdbId);
        candidates.push(imgs.background);
      }
    } else if (target.kind === 'logo') {
      const imgs = await tmdbImagesCached(tmdbKey, lang, found.type, found.tmdbId);
      candidates.push(imgs.logo);
    }
    return dedupeCandidates(candidates, url);
  }

  if (stage === 'tvmaze') {
    if (opts?.type === 'movie') return [];
    if (target.kind === 'episode') {
      const eps = await tvmazeSeasonEpisodes(target.imdbId, target.season);
      const hit = eps.find((e) => e.episode === target.episode);
      return dedupeCandidates([hit?.thumbnail], url);
    }
    const show = await tvmazeShowByImdb(target.imdbId);
    if (!show) return [];
    return dedupeCandidates([show[target.kind]], url);
  }

  // stage === 'cinemeta'
  const cine = await cinemetaCached(target.imdbId, target.kind === 'episode' ? 'series' : opts?.type);
  if (!cine) return [];
  if (target.kind === 'episode') {
    const hit = cine.episodes?.find((e) => e.season === target.season && e.episode === target.episode);
    return dedupeCandidates([hit?.thumbnail], url);
  }
  return dedupeCandidates([cine[target.kind]], url);
}

/** Resolve the first working fallback URL across TMDB -> TVmaze -> Cinemeta (used for non-Img surfaces like Hero). */
export async function resolveMetahubFallbackUrl(url: string, opts?: { type?: Kind }): Promise<string | undefined> {
  const cached = peekImageFallback(url);
  if (cached) return cached;
  for (const stage of FALLBACK_STAGES) {
    const list = await resolveMetahubStage(url, stage, opts);
    if (list.length) return list[0];
  }
  return undefined;
}

const probeCache = new Map<string, Promise<boolean>>();
/** Quick browser-side check for whether an image URL loads (used sparingly for Hero slides in Cinemeta mode). */
export function probeImageUrl(url: string, timeoutMs = 1500): Promise<boolean> {
  if (failedUrls.has(url)) return Promise.resolve(false);
  if (typeof Image === 'undefined') return Promise.resolve(true);
  if (!probeCache.has(url)) {
    const p = new Promise<boolean>((resolve) => {
      const im = new Image();
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        if (!ok) markImageFailed(url);
        resolve(ok);
      };
      const t = setTimeout(() => finish(true), timeoutMs);
      im.onload = () => finish(true);
      im.onerror = () => finish(false);
      im.src = url;
    });
    if (probeCache.size > 500) probeCache.delete(probeCache.keys().next().value!);
    probeCache.set(url, p);
  }
  return probeCache.get(url)!;
}
