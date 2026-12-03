// TMDB: localized titles, descriptions, posters and logos (needs the owner's free key).
import { getJson } from './http';
import { isGenericEpisodeTitle, pickEpisodeTitle } from './seasons';
import type { Item, Kind, Meta, Episode, Lang, CastMember, SeasonMeta } from '../types';

const API = 'https://api.themoviedb.org/3';
// image.tmdb.org does not answer on some networks (it times out here), so TMDB images come through the
// wsrv.nl image proxy, which fetches the same file.
const IMG = 'https://wsrv.nl/?url=image.tmdb.org/t/p/';

export const MOVIE_GENRES: Record<number, string[]> = {
  28: ['Action'], 12: ['Adventure'], 16: ['Animation'], 35: ['Comedy'], 80: ['Crime'], 99: ['Documentary'], 18: ['Drama'],
  10751: ['Family'], 14: ['Fantasy'], 36: ['History'], 27: ['Horror'], 10402: ['Music'], 9648: ['Mystery'], 10749: ['Romance'],
  878: ['Sci-Fi'], 10770: ['TV Movie'], 53: ['Thriller'], 10752: ['War'], 37: ['Western'],
};
export const TV_GENRES: Record<number, string[]> = {
  10759: ['Action', 'Adventure'], 16: ['Animation'], 35: ['Comedy'], 80: ['Crime'], 99: ['Documentary'], 18: ['Drama'],
  10751: ['Family'], 10762: ['Kids'], 9648: ['Mystery'], 10763: ['News'], 10764: ['Reality-TV'], 10765: ['Sci-Fi', 'Fantasy'],
  10766: ['Soap'], 10767: ['Talk-Show'], 10768: ['War', 'Politics'], 37: ['Western'],
};

export function genreToTmdb(type: Kind, genre: string): number | undefined {
  const table = type === 'movie' ? MOVIE_GENRES : TV_GENRES;
  for (const [id, names] of Object.entries(table)) if (names.includes(genre)) return Number(id);
  if (type === 'series' && genre === 'Thriller') return 9648;
  if (type === 'series' && genre === 'Horror') return 9648;
  if (type === 'series' && genre === 'Romance') return 18;
  return undefined;
}

function tmdbLang(lang: Lang) { return lang === 'he' ? 'he-IL' : 'en-US'; }
const tv = (t: Kind) => (t === 'movie' ? 'movie' : 'tv');

function req(path: string, key: string, params: Record<string, string | number | undefined> = {}) {
  const bearer = key.startsWith('eyJ');
  const qs = new URLSearchParams();
  if (!bearer) qs.set('api_key', key);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  return getJson(`${API}${path}?${qs}`, { auth: bearer ? `Bearer ${key}` : undefined });
}

/**
 * The film series a movie belongs to on TMDB ("The Avengers Collection"), oldest first. TMDB's collections are the
 * series people mean, where Wikidata's smallest group can be a studio "phase" that mixes unrelated films.
 */
export async function tmdbCollectionByImdb(key: string, lang: Lang, imdbId: string): Promise<{ imdb: string; title: string; original: string; date: string }[]> {
  const found = await req(`/find/${imdbId}`, key, { external_source: 'imdb_id', language: tmdbLang(lang) });
  const movie = found?.movie_results?.[0];
  if (!movie) return [];
  const full = await req(`/movie/${movie.id}`, key, { language: tmdbLang(lang) });
  const cid = full?.belongs_to_collection?.id;
  if (!cid) return [];
  const col = await req(`/collection/${cid}`, key, { language: tmdbLang(lang) });
  const parts: any[] = (col?.parts || []).filter((p: any) => p?.id);
  const withIds = await Promise.all(parts.map(async (p) => {
    const ext = await req(`/movie/${p.id}/external_ids`, key).catch(() => null);
    return { imdb: String(ext?.imdb_id || ''), title: p.title || p.original_title || '', original: p.original_title || p.title || '', date: p.release_date || '' };
  }));
  const seen = new Set<string>();
  return withIds
    .filter((p) => /^tt\d+$/.test(p.imdb) && !seen.has(p.imdb) && seen.add(p.imdb))
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
}

export async function testTmdbKey(key: string) {
  try { await req('/configuration', key); return true; } catch { return false; }
}

export function img(path: string | null | undefined, size: string) {
  return path ? IMG + size + path : undefined;
}

export function fromTmdb(r: any, type: Kind): Item {
  const genreTable = type === 'movie' ? MOVIE_GENRES : TV_GENRES;
  const genres = r.genres
    ? r.genres.flatMap((g: any) => genreTable[g.id] || [g.name])
    : (r.genre_ids || []).flatMap((id: number) => genreTable[id] || []);
  const lang = r.original_language;
  const anime = genres.includes('Animation') && (lang === 'ja' || (r.origin_country || []).includes('JP'));
  const date = r.release_date || r.first_air_date || '';
  return {
    id: `tmdb:${type}:${r.id}`,
    type,
    tmdbId: r.id,
    name: r.title || r.name,
    originalName: r.original_title || r.original_name,
    poster: img(r.poster_path, 'w342'),
    background: img(r.backdrop_path, 'w1280'),
    year: date.slice(0, 4) || undefined,
    description: r.overview || undefined,
    genres: [...new Set(genres as string[])],
    tmdbRating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : undefined,
    anime,
    popularity: r.popularity,
    country: (r.origin_country || []).join(', ') || undefined,
  };
}

export type TmdbList = 'trending' | 'popular' | 'top' | 'new' | 'genre' | 'anime';

export async function tmdbList(key: string, lang: Lang, type: Kind, list: TmdbList, opts: { genre?: string; page?: number } = {}): Promise<Item[]> {
  const language = tmdbLang(lang);
  const t = tv(type);
  const page = opts.page || 1;
  let j: any;
  if (list === 'trending') j = await req(`/trending/${t}/week`, key, { language, page });
  else if (list === 'popular') j = await req(`/${t}/popular`, key, { language, page });
  // "best of all time" needs many votes: a film rated 9 by a few dozen people is not among them
  else if (list === 'top') j = await req(`/discover/${t}`, key, { language, page, sort_by: 'vote_average.desc', 'vote_count.gte': type === 'movie' ? 3000 : 800 });
  else if (list === 'new') j = await req(type === 'movie' ? '/movie/now_playing' : '/tv/on_the_air', key, { language, page });
  else if (list === 'anime') {
    j = await req(`/discover/${t}`, key, {
      language, page, with_genres: 16, with_original_language: 'ja', sort_by: 'popularity.desc',
      'vote_count.gte': type === 'movie' ? 200 : 50,
    });
  } else {
    const g = opts.genre ? genreToTmdb(type, opts.genre) : undefined;
    j = await req(`/discover/${t}`, key, {
      language, page, with_genres: g, sort_by: 'popularity.desc', 'vote_count.gte': 300,
    });
  }
  return (j.results || []).filter((r: any) => r.poster_path).map((r: any) => fromTmdb(r, type));
}

const seasonAlias = new Map<string, { tmdbId: number; season: number }>();
export function getTmdbSeasonAlias(imdbId: string | undefined) {
  return imdbId ? seasonAlias.get(imdbId) : undefined;
}

export async function tmdbFindImdb(key: string, lang: Lang, imdbId: string): Promise<Item | null> {
  const j = await req(`/find/${imdbId}`, key, { external_source: 'imdb_id', language: tmdbLang(lang) });
  if (j.movie_results?.[0]) return { ...fromTmdb(j.movie_results[0], 'movie'), imdbId };
  if (j.tv_results?.[0]) return { ...fromTmdb(j.tv_results[0], 'series'), imdbId };
  const s = j.tv_season_results?.[0];
  if (s?.show_id) {
    if (typeof s.season_number === 'number') seasonAlias.set(imdbId, { tmdbId: s.show_id, season: s.season_number });
    return {
      id: `tmdb:series:${s.show_id}`,
      type: 'series',
      tmdbId: s.show_id,
      imdbId,
      name: s.name || '',
      poster: img(s.poster_path, 'w342'),
      year: (s.air_date || '').slice(0, 4) || undefined,
      description: s.overview || undefined,
    };
  }
  return null;
}

function pickLogo(logos: any[] | undefined, lang: Lang) {
  if (!logos?.length) return undefined;
  // in Hebrew only a Hebrew logo: an English one would contradict the Hebrew title, which then shows as text
  const want = lang === 'he' ? ['he'] : ['en', null];
  for (const l of want) {
    const hit = logos.find((x) => (x.iso_639_1 || null) === l && x.file_path);
    if (hit) return img(hit.file_path, 'w500');
  }
  return undefined;
}

export async function tmdbMeta(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Meta> {
  const language = tmdbLang(lang);
  const t = tv(type);
  const d = await req(`/${t}/${tmdbId}`, key, {
    language,
    append_to_response: `external_ids,credits,videos,images,recommendations,${type === 'movie' ? 'release_dates' : 'content_ratings'}`,
    include_image_language: lang === 'he' ? 'he,en,null' : 'en,null',
    include_video_language: lang === 'he' ? 'he,en' : 'en',
  });
  const base = fromTmdb(d, type);
  const imdbId: string | undefined = d.external_ids?.imdb_id || d.imdb_id || undefined;
  const castFull: CastMember[] = (d.credits?.cast || []).slice(0, 15).map((c: any) => ({
    name: c.name, character: c.character, photo: img(c.profile_path, 'w185'),
  }));
  const director = type === 'movie'
    ? (d.credits?.crew || []).filter((c: any) => c.job === 'Director').map((c: any) => c.name)
    : (d.created_by || []).map((c: any) => c.name);
  const trailers = (d.videos?.results || [])
    .filter((v: any) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'))
    .sort((a: any, b: any) => (a.type === 'Trailer' ? -1 : 1) - (b.type === 'Trailer' ? -1 : 1))
    .map((v: any) => v.key);
  const runtime = type === 'movie' ? (d.runtime ? `${d.runtime} min` : undefined) : (d.episode_run_time?.[0] ? `${d.episode_run_time[0]} min` : undefined);
  const seasons = type === 'series'
    ? (d.seasons || []).map((s: any) => s.season_number).filter((n: number) => n > 0).concat((d.seasons || []).some((s: any) => s.season_number === 0) ? [0] : [])
    : undefined;
  const seasonMetas: Record<number, SeasonMeta> | undefined = type === 'series' && Array.isArray(d.seasons)
    ? Object.fromEntries(
        d.seasons
          .filter((s: any) => typeof s?.season_number === 'number')
          .map((s: any) => [
            s.season_number,
            {
              season: s.season_number,
              name: s.name || undefined,
              poster: img(s.poster_path, 'w780'),
              overview: s.overview || undefined,
              year: s.air_date ? String(s.air_date).slice(0, 4) || undefined : undefined,
            } satisfies SeasonMeta,
          ]),
      )
    : undefined;
  let certification: string | undefined;
  if (type === 'movie') {
    const us = (d.release_dates?.results || []).find((r: any) => r.iso_3166_1 === 'US');
    certification = us?.release_dates?.find((x: any) => x.certification)?.certification;
  } else {
    certification = (d.content_ratings?.results || []).find((r: any) => r.iso_3166_1 === 'US')?.rating;
  }
  // a poster in the chosen language when TMDB has one
  let poster = base.poster;
  const posters: any[] = d.images?.posters || [];
  const localPoster = posters.find((p) => p.iso_639_1 === (lang === 'he' ? 'he' : 'en'));
  if (localPoster) poster = img(localPoster.file_path, 'w500');
  if (!poster) poster = pickSeasonPoster(posters, lang);
  const background = img(d.backdrop_path, 'original') || base.background || pickSeasonBackdrop(d.images?.backdrops, lang);
  return {
    ...base,
    poster,
    imdbId,
    logo: pickLogo(d.images?.logos, lang),
    background,
    runtime,
    trailers,
    seasons,
    seasonMetas,
    castFull,
    cast: castFull.map((c) => c.name),
    director,
    tagline: d.tagline || undefined,
    certification,
    releaseDate: (type === 'movie' ? d.release_date : d.first_air_date) || undefined,
    originalLanguage: d.original_language,
    similar: (d.recommendations?.results || []).filter((r: any) => r.poster_path).slice(0, 20)
      .map((r: any) => fromTmdb(r, r.media_type === 'tv' ? 'series' : type)),
  };
}

export interface TmdbSeasonImages {
  poster?: string;
  background?: string;
  logo?: string;
}

function pickSeasonPoster(posters: any[] | undefined, lang: Lang): string | undefined {
  if (!posters?.length) return undefined;
  const want = lang === 'he' ? ['he', 'en', null] : ['en', null];
  for (const l of want) {
    const hit = posters.find((x) => (x.iso_639_1 ?? null) === l && x.file_path);
    if (hit) return img(hit.file_path, 'w780');
  }
  const first = posters.find((x) => x?.file_path);
  return first ? img(first.file_path, 'w780') : undefined;
}

function pickSeasonBackdrop(backdrops: any[] | undefined, lang: Lang): string | undefined {
  if (!backdrops?.length) return undefined;
  const want = lang === 'he' ? [null, 'he', 'en'] : [null, 'en'];
  for (const l of want) {
    const hit = backdrops.find((x) => (x.iso_639_1 ?? null) === l && x.file_path);
    if (hit) return img(hit.file_path, 'w1280');
  }
  const first = backdrops.find((x) => x?.file_path);
  return first ? img(first.file_path, 'w1280') : undefined;
}

export async function tmdbImages(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<TmdbSeasonImages> {
  const j = await req(`/${tv(type)}/${tmdbId}/images`, key, {
    include_image_language: lang === 'he' ? 'he,en,null' : 'en,null',
  });
  return {
    poster: pickSeasonPoster(j?.posters, lang),
    background: pickSeasonBackdrop(j?.backdrops, lang),
    logo: pickLogo(j?.logos, lang),
  };
}

export async function tmdbSeasonImages(key: string, lang: Lang, tmdbId: number, season: number): Promise<TmdbSeasonImages> {
  const j = await req(`/tv/${tmdbId}/season/${season}/images`, key);
  return {
    poster: pickSeasonPoster(j?.posters, lang),
    background: pickSeasonBackdrop(j?.backdrops, lang),
    logo: pickLogo(j?.logos, lang),
  };
}

function rankSeasonVideos(results: any[] | undefined, lang: Lang): string[] {
  const list = (results || []).filter(
    (v: any) => v?.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser') && v.key,
  );
  const langRank = (v: any) => {
    if (lang === 'he') return v.iso_639_1 === 'he' ? 0 : v.iso_639_1 === 'en' ? 1 : 2;
    return v.iso_639_1 === 'en' ? 0 : 1;
  };
  list.sort((a: any, b: any) => {
    const lr = langRank(a) - langRank(b);
    if (lr !== 0) return lr;
    const tr = (a.type === 'Trailer' ? 0 : 1) - (b.type === 'Trailer' ? 0 : 1);
    if (tr !== 0) return tr;
    return (a.official ? 0 : 1) - (b.official ? 0 : 1);
  });
  return [...new Set(list.map((v: any) => String(v.key)))];
}

export async function tmdbSeasonVideos(key: string, lang: Lang, tmdbId: number, season: number): Promise<string[]> {
  const j = await req(`/tv/${tmdbId}/season/${season}/videos`, key, {
    language: tmdbLang(lang),
    include_video_language: lang === 'he' ? 'he,en' : 'en',
  });
  let keys = rankSeasonVideos(j?.results, lang);
  if (!keys.length && lang === 'he') {
    const en = await req(`/tv/${tmdbId}/season/${season}/videos`, key, { language: 'en-US' }).catch(() => null);
    keys = rankSeasonVideos(en?.results, 'en');
  }
  return keys;
}

export interface TmdbSeasonStills {
  first?: string;
  byEp: Record<number, string>;
}

export async function tmdbSeasonStills(key: string, lang: Lang, tmdbId: number, season: number): Promise<TmdbSeasonStills> {
  const j = await req(`/tv/${tmdbId}/season/${season}`, key, { language: tmdbLang(lang) });
  const byEp: Record<number, string> = {};
  let first: string | undefined;
  for (const e of j?.episodes || []) {
    const url = img(e?.still_path, 'w1280');
    if (!url) continue;
    if (!first) first = url;
    if (typeof e.episode_number === 'number') byEp[e.episode_number] = url;
  }
  return { first, byEp };
}

export interface TmdbSeasonEpisode extends Episode {
  heTitle?: string;
  enTitle?: string;
}

const HAS_HEB = /[\u0590-\u05FF]/;

export async function tmdbSeasonDetailed(
  key: string,
  lang: Lang,
  tmdbId: number,
  season: number,
  imdbId: string,
): Promise<TmdbSeasonEpisode[]> {
  const primary = await req(`/tv/${tmdbId}/season/${season}`, key, { language: tmdbLang(lang) }).catch(() => null);
  const primEps: any[] = primary?.episodes || [];
  let enEps: any[] = [];
  if (lang === 'he') {
    const needsEn = !primEps.length || primEps.some(
      (e) => !e?.name || isGenericEpisodeTitle(e.name) || !HAS_HEB.test(e.name) || !e.overview || !e.still_path,
    );
    if (needsEn) {
      const en = await req(`/tv/${tmdbId}/season/${season}`, key, { language: 'en-US' }).catch(() => null);
      enEps = en?.episodes || [];
    }
  }
  const byNum = new Map<number, { he?: any; en?: any }>();
  if (lang === 'he') {
    for (const e of primEps) if (typeof e?.episode_number === 'number') byNum.set(e.episode_number, { he: e });
    for (const e of enEps) {
      if (typeof e?.episode_number !== 'number') continue;
      const cur = byNum.get(e.episode_number);
      if (cur) cur.en = e;
      else byNum.set(e.episode_number, { en: e });
    }
  } else {
    for (const e of primEps) if (typeof e?.episode_number === 'number') byNum.set(e.episode_number, { en: e });
  }
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([num, { he, en }]) => {
      const heTitle = he?.name || undefined;
      const enTitle = en?.name || undefined;
      return {
        id: `${imdbId}:${season}:${num}`,
        season,
        episode: num,
        title: pickEpisodeTitle({ tmdbHe: heTitle, tmdbEn: enTitle, lang }),
        heTitle,
        enTitle,
        overview: he?.overview || en?.overview || undefined,
        thumbnail: img(he?.still_path || en?.still_path, 'w500'),
        released: he?.air_date || en?.air_date || undefined,
      };
    });
}

export async function tmdbSeason(key: string, lang: Lang, tmdbId: number, season: number, imdbId: string): Promise<Episode[]> {
  return tmdbSeasonDetailed(key, lang, tmdbId, season, imdbId);
}

export async function tmdbSearch(key: string, lang: Lang, q: string): Promise<Item[]> {
  const page = (language: string) => req('/search/multi', key, { query: q, language, include_adult: 'false' })
    .then((j: any) => (j.results || []).filter((r: any) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path))
    .catch(() => [] as any[]);
  // In Hebrew TMDB matches the Hebrew titles only: "jojo" never finds "ההרפתקה המוזרה של ג'וג'ו". English letters
  // are searched in English too, and a title found only there keeps its Hebrew name when TMDB has one.
  const latin = lang === 'he' && /[a-z]/i.test(q) && !/[֐-׿]/.test(q);
  const [local, english] = await Promise.all([page(tmdbLang(lang)), latin ? page('en-US') : Promise.resolve([] as any[])]);
  const seen = new Set(local.map((r: any) => r.media_type + r.id));
  const extra = english.filter((r: any) => !seen.has(r.media_type + r.id));
  const named = await Promise.all(extra.slice(0, 8).map(async (r: any) => {
    const t = r.media_type === 'tv' ? 'tv' : 'movie';
    const he = await req(`/${t}/${r.id}`, key, { language: 'he-IL' }).catch(() => null);
    const name = t === 'tv' ? he?.name : he?.title;
    return name && /[֐-׿]/.test(name) ? { ...r, title: r.title && name, name: r.name && name, overview: he.overview || r.overview, english: r.title || r.name } : r;
  }));
  // the English name stays as the search name, so the title still ranks for what was typed ("טפיל" for "parasyte")
  const englishName = new Map(english.map((r: any) => [r.media_type + r.id, r.title || r.name]));
  return [...local, ...named, ...extra.slice(8)].map((r: any) => {
    const it = fromTmdb(r, r.media_type === 'tv' ? 'series' : 'movie');
    const en = r.english || englishName.get(r.media_type + r.id);
    return en ? { ...it, searchName: en } : it;
  });
}

export async function tmdbRecommendations(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Item[]> {
  const j = await req(`/${tv(type)}/${tmdbId}/recommendations`, key, { language: tmdbLang(lang) });
  return (j.results || []).filter((r: any) => r.poster_path).map((r: any) => fromTmdb(r, type));
}

/** A light localized copy of an item (name + poster) for history/list cards. */
export async function tmdbLocalize(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Partial<Item>> {
  const d = await req(`/${tv(type)}/${tmdbId}`, key, { language: tmdbLang(lang) });
  return { name: d.title || d.name, poster: img(d.poster_path, 'w342'), background: img(d.backdrop_path, 'w1280'), description: d.overview || undefined };
}
