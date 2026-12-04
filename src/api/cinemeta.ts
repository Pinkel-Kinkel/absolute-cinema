// Cinemeta: Stremio's free metadata service (English, IMDb ids, no key).
import { getJson } from './http';
import type { Item, Kind, Meta, Episode } from '../types';

const BASE = 'https://v3-cinemeta.strem.io';

export function isAnimeLike(genres?: string[], country?: string, lang?: string) {
  const anim = (genres || []).some((g) => /anim/i.test(g));
  const jp = /japan/i.test(country || '') || lang === 'ja';
  return anim && jp;
}

function upgrade(url?: string, kind: 'poster' | 'background' = 'poster') {
  if (!url) return url;
  if (kind === 'poster') return url.replace('/poster/small/', '/poster/medium/');
  return url.replace('/background/medium/', '/background/large/');
}

// some names arrive with HTML entities ("O&apos;Dea")
const ENT: Record<string, string> = { '&apos;': "'", '&#39;': "'", '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>' };
export const unescapeHtml = (x: string) => x.replace(/&(apos|quot|amp|lt|gt|#39);/g, (e) => ENT[e] || e);
const names = (a?: string[]) => (a ? a.map(unescapeHtml) : a);

export function fromCinemeta(m: any, type: Kind): Item {
  const genres: string[] = m.genres || m.genre || [];
  const id = m.imdb_id || m.id;
  return {
    id,
    type,
    name: unescapeHtml(m.name || ''),
    poster: upgrade(m.poster) || (id?.startsWith('tt') ? `https://images.metahub.space/poster/medium/${id}/img` : undefined),
    background: upgrade(m.background, 'background'),
    logo: m.logo,
    year: (m.releaseInfo || m.year || '').toString().slice(0, 4) || undefined,
    released: m.released ? String(m.released).slice(0, 10) : undefined,
    description: m.description,
    genres,
    imdbRating: m.imdbRating ? parseFloat(m.imdbRating) : undefined,
    imdbId: id?.startsWith('tt') ? id : undefined,
    tmdbId: m.moviedb_id,
    cast: names(m.cast),
    director: names(m.director),
    country: m.country,
    anime: isAnimeLike(genres, m.country),
    popularity: m.popularity,
  };
}

export async function cinemetaCatalog(type: Kind, catalog: 'top' | 'imdbRating' | 'year', extra: Record<string, string | number> = {}): Promise<Item[]> {
  const parts = Object.entries(extra).filter(([, v]) => v !== undefined && v !== '' && v !== 0).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  const url = `${BASE}/catalog/${type}/${catalog}${parts.length ? '/' + parts.join('&') : ''}.json`;
  const j = await getJson(url);
  return (j.metas || []).map((m: any) => fromCinemeta(m, type));
}

export async function cinemetaAnime(type: Kind, minCount = 24): Promise<Item[]> {
  const out: Item[] = [];
  for (let skip = 0; skip < 400 && out.length < minCount; skip += 50) {
    const page = await cinemetaCatalog(type, 'top', { genre: 'Animation', skip });
    if (!page.length) break;
    out.push(...page.filter((x) => x.anime));
  }
  return out;
}

export async function cinemetaMeta(type: Kind, id: string): Promise<Meta> {
  const j = await getJson(`${BASE}/meta/${type}/${id}.json`);
  const m = j.meta;
  if (!m) throw new Error('not found');
  const base = fromCinemeta(m, type);
  const episodes: Episode[] = (m.videos || [])
    .filter((v: any) => v.season !== undefined)
    .map((v: any) => ({
      id: v.id,
      season: Number(v.season),
      episode: Number(v.episode ?? v.number),
      title: v.name || v.title || '',
      overview: v.overview || v.description,
      thumbnail: v.thumbnail,
      released: v.released || v.firstAired,
    }))
    .sort((a: Episode, b: Episode) => a.season - b.season || a.episode - b.episode);
  const seasons = [...new Set(episodes.map((e) => e.season))].sort((a, b) => (a === 0 ? 999 : a) - (b === 0 ? 999 : b));
  return {
    ...base,
    runtime: m.runtime,
    releaseDate: m.released ? String(m.released).slice(0, 10) : undefined,
    trailers: (m.trailers || []).map((t: any) => t.source).filter(Boolean),
    episodes,
    seasons,
    castFull: (m.cast || []).slice(0, 15).map((name: string) => ({ name: unescapeHtml(name) })),
  };
}

export async function cinemetaSearch(q: string): Promise<Item[]> {
  const enc = encodeURIComponent(q);
  const [movies, series] = await Promise.all([
    getJson(`${BASE}/catalog/movie/top/search=${enc}.json`).catch(() => ({ metas: [] })),
    getJson(`${BASE}/catalog/series/top/search=${enc}.json`).catch(() => ({ metas: [] })),
  ]);
  return [
    ...(movies.metas || []).map((m: any) => fromCinemeta(m, 'movie')),
    ...(series.metas || []).map((m: any) => fromCinemeta(m, 'series')),
  ];
}
