// One place that decides where metadata comes from:
// TMDB when the owner gave a key (any language), otherwise Cinemeta (+ Hebrew from Wikidata/Wikipedia).
import { getState, addToSearchIndex } from '../store';
import type { Item, Kind, Meta, Episode, Lang, Ratings } from '../types';
import { cinemetaCatalog, cinemetaAnime, cinemetaMeta, cinemetaSearch } from './cinemeta';
import {
  getTmdbSeasonAlias,
  tmdbList,
  tmdbMeta,
  tmdbSeasonDetailed,
  tmdbSearch,
  tmdbFindImdb,
  tmdbLocalize,
  tmdbRecommendations,
  type TmdbList,
  type TmdbSeasonEpisode,
} from './tmdb';
import { getJson } from './http';
import { ratingsFor, imdbRating, imdbVotes, type CardRatings } from './ratings';
import { wellKnownEnough, withRecommendationVotes } from '../lib/recommend';
import { storyOf, storyShow } from '../lib/stories';
import { isHolidayTitle, likesHolidayTitles } from '../lib/holiday';
import { api } from './backendClient';
import { isGenericEpisodeTitle, isMetahubUrl, pickEpisodeTitle } from './seasons';
import {
  isImageFailed,
  probeImageUrl,
  resolveMetahubFallbackUrl,
  tvmazeSeasonEpisodes,
  tvmazeShowByImdb,
  type TvmazeEpisode,
} from './heposters';

export interface RowSource { kind: TmdbList; type: Kind; genre?: string }

const registry = new Map<Lang, Map<string, Item>>();
export function knownItems() { return [...(registry.get(cfg().lang)?.values() || [])]; }
function register(items: Item[], lang: Lang) {
  let bucket = registry.get(lang);
  if (!bucket) registry.set(lang, bucket = new Map());
  for (const it of items) bucket.set(it.id, it);
  addToSearchIndex(items);
}

function cfg() { return getState().settings; }

// ---------- Hebrew without TMDB: Wikidata names ----------
const heNames = new Map<string, { name: string | null; article: string | null } | null>();

export async function hebrewNames(ids: string[]) {
  const need = [...new Set(ids.filter((id) => id.startsWith('tt') && !heNames.has(id)))];
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    try {
      const r = await api(`/api/hebrew?ids=${chunk.join(',')}`);
      const j = await r.json();
      for (const id of chunk) heNames.set(id, j[id] ?? null);
    } catch { /* keep English */ }
  }
  return heNames;
}

async function localizeHebrew(items: Item[]): Promise<Item[]> {
  const ids = items.map((x) => x.imdbId || x.id);
  await hebrewNames(ids);
  return items.map((it) => {
    const h = heNames.get(it.imdbId || it.id);
    if (!h || !h.name) return { ...it, heArticle: h?.article ?? null };
    return { ...it, name: h.name, originalName: it.name, heArticle: h.article };
  });
}

// ---------- rows ----------
export async function fetchRow(src: RowSource): Promise<Item[]> {
  const { tmdbKey, lang } = cfg();
  let items: Item[];
  if (tmdbKey) {
    const [a, b] = await Promise.all([
      tmdbList(tmdbKey, lang, src.type, src.kind, { genre: src.genre }),
      tmdbList(tmdbKey, lang, src.type, src.kind, { genre: src.genre, page: 2 }).catch(() => [] as Item[]),
    ]);
    items = dedupe([...a, ...b]);
  } else {
    const year = String(new Date().getFullYear());
    switch (src.kind) {
      case 'trending': items = await cinemetaCatalog(src.type, 'top'); break;
      case 'popular': items = await cinemetaCatalog(src.type, 'top', { skip: 50 }); break;
      case 'top': items = await cinemetaCatalog(src.type, 'imdbRating'); break;
      case 'new': items = await cinemetaCatalog(src.type, 'year', { genre: year }); break;
      case 'anime': items = await cinemetaAnime(src.type); break;
      default: items = await cinemetaCatalog(src.type, 'top', { genre: src.genre || '' });
    }
    items = items.filter((x) => x.poster);
    if (lang === 'he') items = await localizeHebrew(items);
    if (src.kind === 'trending' || src.kind === 'anime') {
      items = await repairHeroArt(items);
    }
  }
  register(items, lang);
  return likesHolidayTitles(getState()) ? items : items.filter((it) => !isHolidayTitle(it));
}

/** Hero renders raw <img> for up to 4 slides: ensure metahub 404s fall back TMDB -> TVmaze -> Cinemeta. */
async function repairHeroArt(items: Item[]): Promise<Item[]> {
  const heroIdxs: number[] = [];
  for (let i = 0; i < items.length && heroIdxs.length < 4; i++) {
    if (items[i].background) heroIdxs.push(i);
  }
  if (!heroIdxs.length) return items;
  const out = [...items];
  await Promise.all(heroIdxs.map(async (idx) => {
    const it = out[idx];
    let background = it.background;
    let logo = it.logo;
    if (background && isMetahubUrl(background)) {
      const ok = await probeImageUrl(background, 1200);
      if (!ok) {
        const fb = await resolveMetahubFallbackUrl(background, { type: it.type }).catch(() => undefined);
        if (fb) background = fb;
      }
    }
    if (logo && isMetahubUrl(logo)) {
      const ok = await probeImageUrl(logo, 1200);
      if (!ok) {
        logo = await resolveMetahubFallbackUrl(logo, { type: it.type }).catch(() => undefined);
      }
    }
    if (background !== it.background || logo !== it.logo) {
      out[idx] = { ...it, background, logo };
    }
  }));
  return out;
}

function dedupe(items: Item[]) {
  const seen = new Set<string>();
  return items.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
}

// ---------- details ----------
const metaCache = new Map<string, Promise<Meta>>();
/** Details put together while TMDB did not answer (no logo, no localized text): shown, but asked for again. */
const partial = new WeakSet<Meta>();
export function isPartialMeta(m: Meta): boolean { return partial.has(m); }
const coreMetaCache = new Map<string, Promise<Meta>>();
export function getMeta(type: Kind, id: string): Promise<Meta> {
  const { tmdbKey, lang } = cfg();
  const k = `${lang}|${tmdbKey ? 1 : 0}|${type}|${id}`;
  if (!metaCache.has(k)) {
    const p = loadMeta(type, id);
    metaCache.set(k, p);
    p.then((m) => { if (partial.has(m)) metaCache.delete(k); }, () => metaCache.delete(k));
  }
  return metaCache.get(k)!;
}

/** Same as getMeta without the 'more like this' row (a catalog fetch + IMDb votes the player never shows). */
export function getMetaCore(type: Kind, id: string): Promise<Meta> {
  const { tmdbKey, lang } = cfg();
  const k = `${lang}|${tmdbKey ? 1 : 0}|${type}|${id}`;
  if (metaCache.has(k)) return metaCache.get(k)!;
  if (!coreMetaCache.has(k)) {
    const p = loadMeta(type, id, true);
    coreMetaCache.set(k, p);
    p.then((m) => { if (partial.has(m)) coreMetaCache.delete(k); }, () => coreMetaCache.delete(k));
  }
  return coreMetaCache.get(k)!;
}

async function loadMeta(type: Kind, id: string, core = false): Promise<Meta> {
  const { tmdbKey, lang } = cfg();
  let meta: Meta;
  let cine: Meta | null = null;
  let lost = false;

  if (id.startsWith('tmdb:')) {
    if (!tmdbKey) throw new Error('needs tmdb key');
    meta = await tmdbMeta(tmdbKey, lang, type, Number(id.split(':')[2]));
    if (meta.imdbId) cine = await cinemetaMeta(type, meta.imdbId).catch(() => null);
  } else if (tmdbKey) {
    const [found, c] = await Promise.all([
      tmdbFindImdb(tmdbKey, lang, id).catch(() => { lost = true; return null; }),
      cinemetaMeta(type, id).catch(() => null),
    ]);
    cine = c;
    const resolvedTmdbId = found?.tmdbId || c?.tmdbId;
    const resolvedType = found?.type || c?.type || type;
    if (resolvedTmdbId) {
      const tm = await tmdbMeta(tmdbKey, lang, resolvedType, resolvedTmdbId).catch(() => null);
      lost = !tm;
      if (tm) {
        const alias = getTmdbSeasonAlias(id);
        meta = { ...tm, id };
        if (alias && c?.name) {
          meta.name = c.name;
          if (found?.poster) meta.poster = found.poster;
        }
      } else if (c) {
        meta = c;
      } else {
        throw new Error('not found');
      }
    } else if (c) meta = c;
    else throw new Error('not found');
  } else {
    // a title found by its Hebrew name may be filed under the other type
    meta = await cinemetaMeta(type, id).catch(() => cinemetaMeta(type === 'movie' ? 'series' : 'movie', id));
    cine = meta;
    if (lang === 'he') {
      const [loc] = await localizeHebrew([meta]);
      meta = { ...meta, ...loc };
      if (loc.heArticle) {
        const r = await api(`/api/hewiki?article=${encodeURIComponent(loc.heArticle)}`).then((x) => x.json()).catch(() => ({}));
        if (r.description) meta.description = r.description;
        if (r.poster) meta.poster = r.poster;
      }
    }
  }

  // Cinemeta (IMDb numbering) gives the episode ids that stream addons understand.
  if (cine) {
    meta.imdbRating = meta.imdbRating ?? cine.imdbRating;
    meta.imdbId = meta.imdbId || cine.imdbId;
    if (type === 'series') {
      if (cine.episodes?.length) meta.episodes = cine.episodes;
      if (cine.seasons?.length) meta.seasons = cine.seasons;
    }
    if (!meta.trailers?.length) meta.trailers = cine.trailers;
    if (!meta.poster) meta.poster = cine.poster;
    if (!meta.background) meta.background = cine.background;
    if (!meta.logo && !(lang === 'he')) meta.logo = cine.logo;
    if (!meta.director?.length) meta.director = cine.director;
    meta.country = meta.country || cine.country;
    meta.anime = meta.anime || cine.anime;
  }
  const imdbId = meta.imdbId || (/^tt\d+$/.test(id) ? id : undefined);
  if (meta.type === 'series' && imdbId && (!meta.poster || !meta.background)) {
    const tv = await tvmazeShowByImdb(imdbId).catch(() => null);
    if (tv) {
      if (!meta.poster && tv.poster) meta.poster = tv.poster;
      if (!meta.background && tv.background) meta.background = tv.background;
      if (!meta.logo && !(lang === 'he') && tv.logo) meta.logo = tv.logo;
    }
  }
  if (!core && !meta.similar?.length) meta.similar = await similarFromCatalog(meta).catch(() => []);
  if (!core && meta.similar?.length) meta.similar = await wellKnownOnly(meta.similar);
  register([meta], lang);
  if (lost) partial.add(meta);
  return meta;
}

/** "More like this" follows the recommendation rule: no high scores from a few thousand votes. */
async function wellKnownOnly(items: Item[]): Promise<Item[]> {
  const ids = items.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id));
  const votes = await imdbVotes(ids).catch(() => new Map<string, number>());
  return withRecommendationVotes(items, votes).filter(wellKnownEnough);
}

async function similarFromCatalog(meta: Meta): Promise<Item[]> {
  const g = meta.genres?.[0];
  if (!g) return [];
  const pool = await fetchRow({ kind: meta.anime ? 'anime' : 'genre', type: meta.type, genre: g });
  const set = new Set(meta.genres);
  return pool
    .filter((x) => x.id !== meta.id && x.imdbId !== meta.imdbId)
    .map((x) => ({ x, s: (x.genres || []).filter((y) => set.has(y)).length + (x.imdbRating || x.tmdbRating || 0) / 20 }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 18)
    .map((r) => r.x);
}

/** Episodes of one season: titles prefer TMDB (he -> en) -> TVmaze -> Cinemeta; stills keep metahub (fallback via Img) or fill from TMDB -> TVmaze. */
export async function seasonEpisodes(meta: Meta, season: number): Promise<Episode[]> {
  const base = (meta.episodes || []).filter((e) => e.season === season);
  if (season === 0) return base;
  const { tmdbKey, lang } = cfg();
  const imdbId = meta.imdbId || (/^tt\d+$/.test(meta.id) ? meta.id : undefined);

  const story = storyShow(imdbId, season);
  let tmdbId = story ?? meta.tmdbId;
  if (!tmdbId && tmdbKey && imdbId) {
    const found = await tmdbFindImdb(tmdbKey, lang, imdbId).catch(() => null);
    if (found?.type === 'series' && found.tmdbId) tmdbId = found.tmdbId;
  }

  let tmdbEps: TmdbSeasonEpisode[] = [];
  if (tmdbKey && tmdbId) {
    const alias = getTmdbSeasonAlias(imdbId);
    const tmdbSeasonNum = story ? 1 : alias && alias.tmdbId === tmdbId && season === 1 ? alias.season : season;
    tmdbEps = await tmdbSeasonDetailed(tmdbKey, lang, tmdbId, tmdbSeasonNum, imdbId || meta.id).catch(() => []);
  }

  const tmByNum = new Map(tmdbEps.map((e) => [e.episode, e]));
  const needsTvmaze = !!imdbId && (
    !tmdbEps.length ||
    base.some((e) => {
      const tm = tmByNum.get(e.episode);
      const missingTitle = !tm || isGenericEpisodeTitle(tm.title);
      const missingThumb = (!e.thumbnail || isImageFailed(e.thumbnail)) && !tm?.thumbnail;
      return missingTitle || missingThumb;
    })
  );
  const tvEps: TvmazeEpisode[] = needsTvmaze ? await tvmazeSeasonEpisodes(imdbId!, season).catch(() => []) : [];
  const tvByNum = new Map(tvEps.map((e) => [e.episode, e]));

  if (!base.length) {
    if (tmdbEps.length) {
      return tmdbEps.map((tm) => {
        const tv = tvByNum.get(tm.episode);
        return {
          id: story ? `${imdbId}:${season}:${tm.episode}` : tm.id,
          season,
          episode: tm.episode,
          title: pickEpisodeTitle({ tmdbHe: tm.heTitle, tmdbEn: tm.enTitle, tvmaze: tv?.title, lang }),
          overview: tm.overview || tv?.overview,
          thumbnail: tm.thumbnail || tv?.thumbnail,
          released: tm.released || tv?.released,
        };
      });
    }
    return tvEps.map((tv) => ({
      id: `${imdbId || meta.id}:${season}:${tv.episode}`,
      season,
      episode: tv.episode,
      title: tv.title || '',
      overview: tv.overview,
      thumbnail: tv.thumbnail,
      released: tv.released,
    }));
  }

  return base.map((e) => {
    const tm = tmByNum.get(e.episode);
    const tv = tvByNum.get(e.episode);
    const title = pickEpisodeTitle({
      tmdbHe: tm?.heTitle,
      tmdbEn: tm?.enTitle,
      tvmaze: tv?.title,
      cinemeta: e.title,
      lang,
    });
    const overview = tm?.overview || tv?.overview || e.overview;
    const baseThumb = e.thumbnail && !isImageFailed(e.thumbnail) ? e.thumbnail : undefined;
    const thumbnail = (story && tm?.thumbnail) || baseThumb || tm?.thumbnail || tv?.thumbnail;
    return { ...e, title, overview, thumbnail };
  });
}

// ---------- search ----------
export async function searchTitles(q: string): Promise<Item[]> {
  const { tmdbKey, lang } = cfg();
  let items: Item[];
  if (tmdbKey) {
    const [a, b] = await Promise.all([
      tmdbSearch(tmdbKey, lang, q).catch(() => [] as Item[]),
      /[֐-׿]/.test(q) ? Promise.resolve([] as Item[]) : cinemetaSearch(q).catch(() => [] as Item[]),
    ]);
    // TMDB first (localized); Cinemeta only adds what TMDB missed
    const names = new Set(a.map((x) => (x.originalName || x.name).toLowerCase() + x.year));
    items = [...a, ...b.filter((x) => !names.has(x.name.toLowerCase() + x.year)).slice(0, 6)];
  } else if (/[֐-׿]/.test(q)) {
    items = await hebrewSearch(q);
  } else {
    items = (await cinemetaSearch(q)).map((x) => ({ ...x, searchName: x.name }));
    if (lang === 'he') items = await localizeHebrew(items);
  }
  // the stories of Monster are found one by one: the series that holds them all would be a fifth, nameless one
  const held = new Set(items.map((x) => storyOf(x)?.imdb).filter(Boolean));
  if (held.size) items = items.filter((x) => !held.has(x.imdbId || x.id));
  register(items, lang);
  return items;
}

/** Hebrew names without a TMDB key: Wikidata knows them and their IMDb ids. */
async function hebrewSearch(q: string): Promise<Item[]> {
  const list: { imdb: string; type: Kind; name: string; en: string | null }[] = await api(`/api/hesearch?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => []);
  const lang = cfg().lang;
  return list.map((x) => ({
    id: x.imdb,
    imdbId: x.imdb,
    type: x.type,
    name: lang === 'he' ? x.name : x.en || x.name,
    originalName: lang === 'he' && x.en && x.en !== x.name ? x.en : undefined,
    poster: `https://images.metahub.space/poster/medium/${x.imdb}/img`,
  }));
}

// ---------- localized copies for saved items ----------
const locCache = new Map<string, Partial<Item>>();
export async function localizeSaved(items: Item[], lang: Lang): Promise<Item[]> {
  const { tmdbKey } = cfg();
  const out: Item[] = [];
  const heTargets: Item[] = [];
  await Promise.all(items.map(async (it) => {
    const k = `${tmdbKey}|${lang}|${it.type}|${it.id}`;
    if (locCache.has(k)) return;
    const imdb = it.imdbId || (/^tt\d+$/.test(it.id) ? it.id : undefined);
    if (tmdbKey && (it.tmdbId || imdb)) {
      try {
        const found = it.tmdbId ? it : await tmdbFindImdb(tmdbKey, lang, imdb!, it.type);
        if (found?.tmdbId) {
          // keep the TMDB id: the same title saved once by IMDb id and once by TMDB id is then recognised
          locCache.set(k, { ...(await tmdbLocalize(tmdbKey, lang, found.type, found.tmdbId)), tmdbId: found.tmdbId });
          return;
        }
      } catch { /* retry next time; use Cinemeta/Wikidata below */ }
    }
    if (lang === 'en' && imdb) {
      try {
        const meta = await cinemetaMeta(it.type, imdb);
        locCache.set(k, { name: meta.name, originalName: meta.originalName, poster: meta.poster, background: meta.background, logo: undefined });
      } catch { if (it.originalName) locCache.set(k, { name: it.originalName }); }
    } else if (lang === 'he' && (it.imdbId || it.id.startsWith('tt'))) {
      heTargets.push(it);
    } else if (lang === 'en' && it.originalName) {
      locCache.set(k, { name: it.originalName });
    }
  }));
  if (heTargets.length) {
    const loc = await localizeHebrew(heTargets);
    loc.forEach((x) => locCache.set(`${tmdbKey}|he|${x.type}|${x.id}`, x.name !== heTargets.find((h) => h.id === x.id)?.name ? { name: x.name, originalName: x.originalName } : {}));
  }
  for (const it of items) out.push({ ...it, ...(locCache.get(`${tmdbKey}|${lang}|${it.type}|${it.id}`) || {}) });
  return out;
}

// ---------- ratings ----------
export async function getRatings(meta: Meta): Promise<Ratings> {
  const { omdbKey, mdblistKey } = cfg();
  const r: Ratings = { imdb: meta.imdbRating, tmdb: meta.tmdbRating };
  let imdbId = meta.imdbId || (meta.id.startsWith('tt') ? meta.id : undefined);
  if (mdblistKey || omdbKey) {
    const target = imdbId && !meta.imdbId ? { ...meta, imdbId } : meta;
    const m = await ratingsFor(target, { priority: true }).catch(() => ({} as CardRatings));
    if (typeof m.imdb === 'number' && !Number.isNaN(m.imdb) && m.imdb > 0) r.imdb = m.imdb;
    if (typeof m.rt === 'number' && !Number.isNaN(m.rt)) r.rt = m.rt;
    if (typeof m.rta === 'number' && !Number.isNaN(m.rta)) r.rta = m.rta;
    if (typeof m.mc === 'number' && !Number.isNaN(m.mc)) r.metacritic = m.mc;
    if (!imdbId && m.imdbId) imdbId = m.imdbId;
  }
  if (!r.imdb && imdbId) r.imdb = (await imdbRating(imdbId).catch(() => null)) ?? undefined;
  // Last-resort OMDb lookup by title+year if the title has no IMDb id at all
  if (omdbKey && r.rt === undefined && !imdbId && (meta.originalName || meta.name)) {
    try {
      const title = meta.originalName || meta.name;
      const type = meta.type === 'movie' ? 'movie' : 'series';
      const y = meta.year ? `&y=${encodeURIComponent(meta.year)}` : '';
      const j = await getJson(`https://www.omdbapi.com/?t=${encodeURIComponent(title)}&type=${type}${y}&apikey=${encodeURIComponent(omdbKey)}`, { ttl: 30 * 86400 });
      if (j.Response !== 'False') {
        if (j.imdbRating && j.imdbRating !== 'N/A' && !r.imdb) {
          const n = parseFloat(j.imdbRating);
          if (!Number.isNaN(n) && n > 0) r.imdb = n;
        }
        for (const x of j.Ratings || []) {
          if (!x?.Value || x.Value === 'N/A') continue;
          if (x.Source === 'Rotten Tomatoes') {
            const n = parseInt(x.Value, 10);
            if (!Number.isNaN(n) && n >= 0 && n <= 100) r.rt = n;
          }
          if (x.Source === 'Metacritic' && !r.metacritic) {
            const n = parseInt(x.Value, 10);
            if (!Number.isNaN(n) && n >= 0 && n <= 100) r.metacritic = n;
          }
        }
      }
    } catch { /* keep what we have */ }
  }
  return r;
}

export async function testOmdbKey(key: string) {
  try {
    const j = await getJson(`https://www.omdbapi.com/?i=tt0816692&apikey=${encodeURIComponent(key)}`, { fresh: true });
    return j.Response === 'True';
  } catch { return false; }
}

export async function recommendationsFor(item: Item): Promise<Item[]> {
  const { tmdbKey, lang } = cfg();
  if (tmdbKey) {
    let tmdbId = item.tmdbId;
    let type = item.type;
    if (!tmdbId && item.imdbId) {
      const f = await tmdbFindImdb(tmdbKey, lang, item.imdbId).catch(() => null);
      tmdbId = f?.tmdbId; if (f) type = f.type;
    }
    if (tmdbId) {
      const items = await tmdbRecommendations(tmdbKey, lang, type, tmdbId);
      register(items, lang);
      return items;
    }
  }
  const meta = { ...item } as Meta;
  return similarFromCatalog(meta);
}
