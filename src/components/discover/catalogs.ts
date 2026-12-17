// Discover catalog registry and paginated loader:
// Mirrors Stremio's Discover over installed addons (manifest order, extras, paging, meta)
// and falls back to built-in TMDB / Cinemeta catalogs only when no addon declares catalogs for a type.
import { addonBase, loadManifest, resourcesOf, supports, type Manifest } from '../../api/addons';
import { cinemetaCatalog, isAnimeLike, unescapeHtml } from '../../api/cinemeta';
import { getJson, withTimeout } from '../../api/http';
import { hebrewNames, knownItems, localizeSaved, searchTitles } from '../../api/meta';
import { fromTmdb, genreToTmdb, img as tmdbImg } from '../../api/tmdb';
import { tFor } from '../../i18n';
import { affinity, buildProfile, recommend, topGenres, wellKnownEnough, withRecommendationVotes } from '../../lib/recommend';
import { imdbVotes } from '../../api/ratings';
import { addToSearchIndex, getState } from '../../store';
import type { Item, Kind, Lang } from '../../types';

export type DiscoverType = 'movie' | 'series' | 'anime' | 'collections';
export const BASE_DISCOVER_TYPES: DiscoverType[] = ['movie', 'series', 'anime'];
export const DISCOVER_TYPES: DiscoverType[] = ['movie', 'series', 'anime', 'collections'];

export type BuiltinKind = 'forYou' | 'popular' | 'new' | 'top' | 'animeMovies';

export interface DiscoverCatalog {
  id: string;
  label: string;
  sourceLabel?: string;
  source: 'builtin' | 'addon';
  builtinKind?: BuiltinKind;
  genres: string[];
  supportsGenre: boolean;
  genreRequired?: boolean;
  years: string[];
  supportsYear: boolean;
  yearRequired?: boolean;
  addonUrl?: string;
  rawType?: string;
  catalogId?: string;
  supportsSkip?: boolean;
  isCollection?: boolean;
}

export interface DiscoverItem extends Item {
  isCollection?: boolean;
  rawId?: string;
  rawType?: string;
  addonUrl?: string;
  tmdbCollectionId?: number;
}

export interface CollectionDetail {
  id: string;
  name: string;
  originalName?: string;
  description?: string;
  poster?: string;
  background?: string;
  genres?: string[];
  year?: string;
  imdbRating?: number;
  movies: Item[];
}

export interface DiscoverSelection {
  type: DiscoverType;
  catalog: string;
  genre: string;
  year: string;
}

export interface DiscoverPageResult {
  items: DiscoverItem[];
  hasMore: boolean;
  nextCursor: number;
}

interface AddonExtraDef {
  name: string;
  isRequired?: boolean;
  options?: string[];
}

interface AddonCatalogDef {
  type: string;
  id: string;
  name?: string;
  extra?: AddonExtraDef[];
  extraSupported?: string[];
  extraRequired?: string[];
  genres?: string[];
}

interface RawManifest extends Manifest {
  catalogs?: AddonCatalogDef[];
}

const STORAGE_KEY = 'ac-discover-v1';
const TMDB_API = 'https://api.themoviedb.org/3';

export const MOVIE_DISCOVER_GENRES = [
  'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
  'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'War', 'Western',
];

export const SERIES_DISCOVER_GENRES = [
  'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama',
  'Family', 'Fantasy', 'Kids', 'Mystery', 'Reality-TV', 'Sci-Fi', 'War', 'Western',
];

export const ANIME_DISCOVER_GENRES = [
  'Action', 'Adventure', 'Comedy', 'Crime', 'Drama', 'Family', 'Fantasy', 'Mystery', 'Sci-Fi',
];

export function genresForType(type: DiscoverType): string[] {
  if (type === 'movie') return MOVIE_DISCOVER_GENRES;
  if (type === 'series') return SERIES_DISCOVER_GENRES;
  if (type === 'anime') return ANIME_DISCOVER_GENRES;
  return [];
}

export function discoverYears(): string[] {
  const now = new Date().getFullYear();
  const years: string[] = [];
  for (let y = now; y >= 1960; y--) years.push(String(y));
  return years;
}

export function loadDiscoverSelection(): DiscoverSelection {
  const fallback: DiscoverSelection = { type: 'movie', catalog: '', genre: '', year: '' };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw);
    const type: DiscoverType = DISCOVER_TYPES.includes(p?.type) ? p.type : 'movie';
    const catalog = typeof p?.catalog === 'string' && p.catalog !== 'freeFilms' ? p.catalog : '';
    const genre = typeof p?.genre === 'string' ? p.genre : '';
    const year = typeof p?.year === 'string' ? p.year : '';
    return { type, catalog, genre, year };
  } catch {
    return fallback;
  }
}

const discoverListeners = new Set<(sel: DiscoverSelection) => void>();

export function onDiscoverSelectionChange(cb: (sel: DiscoverSelection) => void): () => void {
  discoverListeners.add(cb);
  return () => { discoverListeners.delete(cb); };
}

export function applyRemoteDiscoverSelection(sel: DiscoverSelection) {
  const clean: DiscoverSelection = {
    type: DISCOVER_TYPES.includes(sel?.type) ? sel.type : 'movie',
    catalog: typeof sel?.catalog === 'string' && sel.catalog !== 'freeFilms' ? sel.catalog : '',
    genre: typeof sel?.genre === 'string' ? sel.genre : '',
    year: typeof sel?.year === 'string' ? sel.year : '',
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
  } catch { /* ignore storage quota errors */ }
}

export function saveDiscoverSelection(sel: DiscoverSelection) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sel));
  } catch { /* ignore storage quota errors */ }
  discoverListeners.forEach((cb) => cb(sel));
}

export function resolveGenreForCatalog(cat: DiscoverCatalog | null | undefined, current: string): string {
  if (!cat || !cat.supportsGenre || !cat.genres.length) return '';
  if (current && cat.genres.includes(current)) return current;
  return cat.genreRequired ? cat.genres[0] : '';
}

export function resolveYearForCatalog(cat: DiscoverCatalog | null | undefined, current: string): string {
  if (!cat || !cat.supportsYear || !cat.years.length) return '';
  if (current && cat.years.includes(current)) return current;
  return cat.yearRequired ? cat.years[0] : '';
}

/** Fallback built-in catalogs, used ONLY when no installed addon declares catalogs for that type. */
export function builtinCatalogsFor(type: DiscoverType, lang: Lang): DiscoverCatalog[] {
  if (type === 'collections') return [];
  const genres = genresForType(type);
  const years = discoverYears();
  const base: DiscoverCatalog[] = [
    { id: 'forYou', label: tFor(lang, 'discoverForYou'), source: 'builtin', builtinKind: 'forYou', genres, supportsGenre: true, years, supportsYear: true },
    { id: 'popular', label: tFor(lang, 'discoverPopular'), source: 'builtin', builtinKind: 'popular', genres, supportsGenre: true, years, supportsYear: true },
    { id: 'new', label: tFor(lang, 'discoverNew'), source: 'builtin', builtinKind: 'new', genres, supportsGenre: true, years, supportsYear: true },
    { id: 'top', label: tFor(lang, 'discoverTopRated'), source: 'builtin', builtinKind: 'top', genres, supportsGenre: true, years, supportsYear: true },
  ];
  if (type === 'anime') {
    base.push({
      id: 'animeMovies',
      label: tFor(lang, 'animeMovies'),
      source: 'builtin',
      builtinKind: 'animeMovies',
      genres: ANIME_DISCOVER_GENRES,
      supportsGenre: true,
      years,
      supportsYear: true,
    });
  }
  return base;
}

/** Returns strictly the addon catalogs when any exist for `type`; otherwise falls back to built-ins. */
export function catalogsForType(
  type: DiscoverType,
  addonCatalogs: Record<DiscoverType, DiscoverCatalog[]>,
  lang: Lang,
): DiscoverCatalog[] {
  const fromAddons = addonCatalogs[type] || [];
  // Cinemeta (Stremio's default addon) floods the list with its generic popular/new/featured lists,
  // which surface obscure titles; once another addon offers catalogs for this type, hide Cinemeta's.
  const isCinemeta = (c: DiscoverCatalog) => /cinemeta/i.test(`${c.addonUrl || ''} ${c.sourceLabel || ''}`);
  const own = fromAddons.filter((c) => !isCinemeta(c));
  if (own.length > 0) return own;
  if (fromAddons.length > 0) return fromAddons;
  return builtinCatalogsFor(type, lang);
}

// ---------- Addon manifest catalog discovery (Stremio-exact) ----------

const KNOWN_CATALOG_HE: Record<string, string> = {
  'top picks for you': 'מומלץ בשבילך',
  'popular': 'פופולרי',
  'new': 'חדש',
  'top rated of all time': 'הכי מדורג בכל הזמנים',
  'trending now': 'חם עכשיו',
  'most popular': 'הכי פופולרי',
  'this season': 'העונה',
  'top rated': 'הכי מדורג',
  'movie collections': 'אוספי סרטים',
  'new collections': 'אוספים חדשים',
};

function addonCatalogLabel(rawName: string | undefined, rawId: string, lang: Lang): string {
  const name = (rawName || '').trim() || rawId.trim();
  if (lang === 'he') {
    const hit = KNOWN_CATALOG_HE[name.toLowerCase()];
    if (hit) return hit;
  }
  return name;
}

/** Route direct TMDB image URLs through wsrv.nl like src/api/tmdb.ts does. */
function fixTmdbImg(url?: string): string | undefined {
  if (!url) return undefined;
  if (/^https?:\/\/image\.tmdb\.org\//i.test(url)) {
    return 'https://wsrv.nl/?url=' + url.replace(/^https?:\/\//i, '');
  }
  return url;
}

function upgradeMetahub(url?: string, kind: 'poster' | 'background' = 'poster'): string | undefined {
  if (!url) return undefined;
  if (kind === 'poster') return url.replace('/poster/small/', '/poster/medium/');
  return url.replace('/background/medium/', '/background/large/');
}

export function extractTmdbCollectionId(id: string): number | null {
  const s = id.trim();
  const m = /^(?:tmdbc|ctmdb|tmdb(?:[-:_]?collections?)?|collections?)[.:_-](\d+)$/i.exec(s);
  if (m) return Number(m[1]);
  if (/^\d{2,9}$/.test(s)) return Number(s);
  return null;
}

function isCollectionCatalog(m: RawManifest, c: AddonCatalogDef): boolean {
  const t = (c.type || '').toLowerCase();
  if (t === 'collections' || t === 'collection') return true;
  if (/^tmdbc[.:_-]/i.test(c.id || '')) return true;
  if (t === 'other') {
    const text = `${c.id || ''} ${c.name || ''} ${m.id || ''} ${m.name || ''}`;
    return /collect|franchise|saga|אוספ|אוסף/i.test(text);
  }
  return false;
}

function mapAddonType(m: RawManifest, c: AddonCatalogDef): DiscoverType | null {
  if (isCollectionCatalog(m, c)) return 'collections';
  const t = (c.type || '').toLowerCase();
  if (t === 'movie' || t === 'movies') return 'movie';
  if (t === 'series' || t === 'tv') return 'series';
  if (t === 'anime') return 'anime';
  return null;
}

function mapMetaKind(raw?: string): Kind {
  const t = (raw || '').toLowerCase();
  if (t === 'series' || t === 'tv' || t === 'anime') return 'series';
  return 'movie';
}

function hasHebrew(s: string): boolean {
  return /[\u0590-\u05ff]/.test(s);
}

/** Reads manifests of all installed addons and lists their Discover catalogs in exact manifest order. */
export async function loadAddonCatalogs(urls: string[], lang: Lang): Promise<Record<DiscoverType, DiscoverCatalog[]>> {
  const byType: Record<DiscoverType, DiscoverCatalog[]> = { movie: [], series: [], anime: [], collections: [] };
  if (!urls.length) return byType;

  const manifests = await Promise.all(urls.map(async (url) => {
    try {
      const m = (await withTimeout(loadManifest(url), 8000)) as RawManifest;
      return { url, m };
    } catch {
      return null;
    }
  }));

  const seenId = new Set<string>();

  for (const entry of manifests) {
    if (!entry) continue;
    const { url, m } = entry;
    const cats = Array.isArray(m.catalogs) ? m.catalogs : [];
    if (!cats.length) continue;
    const hasCatalogResource = !m.resources?.length || resourcesOf(m).includes('catalog');
    if (!hasCatalogResource) continue;

    for (const c of cats) {
      if (!c?.id || !c?.type) continue;
      const dtype = mapAddonType(m, c);
      if (!dtype) continue;

      const extras = Array.isArray(c.extra) ? c.extra : [];
      const reqExtra = extras.filter((e) => e?.isRequired).map((e) => e.name);
      const allReq = new Set([...reqExtra, ...(Array.isArray(c.extraRequired) ? c.extraRequired : [])]);

      // Skip catalogs that require search, calendarVideosIds, or any other non-Discover extra
      if (allReq.has('search') || allReq.has('calendarVideosIds')) continue;
      const unsupportedReq = [...allReq].some((n) => n !== 'genre' && n !== 'year' && n !== 'skip');
      if (unsupportedReq) continue;

      const genreExtra = extras.find((e) => e?.name === 'genre');
      const rawGenres = (Array.isArray(genreExtra?.options) && genreExtra!.options.length
        ? genreExtra!.options
        : Array.isArray(c.genres) ? c.genres : []
      ).map((g) => String(g)).filter(Boolean);
      const genreDeclared = Boolean(genreExtra || (c.extraSupported || []).includes('genre') || rawGenres.length > 0);
      const supportsGenre = genreDeclared && rawGenres.length > 0;
      const genreRequired = Boolean(allReq.has('genre'));
      if (genreRequired && !rawGenres.length) continue;

      const yearExtra = extras.find((e) => e?.name === 'year');
      const supportsYear = Boolean(yearExtra || (c.extraSupported || []).includes('year'));
      const rawYears = Array.isArray(yearExtra?.options) && yearExtra!.options.length
        ? yearExtra!.options.map((y) => String(y)).filter(Boolean)
        : supportsYear ? discoverYears() : [];
      const yearRequired = Boolean(allReq.has('year'));

      const supportsSkip = extras.some((e) => e?.name === 'skip') || (c.extraSupported || []).includes('skip');

      const uid = `addon:${m.id}:${c.type}:${c.id}`;
      if (seenId.has(uid)) continue;
      seenId.add(uid);

      byType[dtype].push({
        id: uid,
        label: addonCatalogLabel(c.name, c.id, lang),
        sourceLabel: m.name,
        source: 'addon',
        genres: supportsGenre ? rawGenres : [],
        supportsGenre,
        genreRequired,
        years: supportsYear ? rawYears : [],
        supportsYear: supportsYear && rawYears.length > 0,
        yearRequired,
        addonUrl: url,
        rawType: c.type,
        catalogId: c.id,
        supportsSkip,
        isCollection: dtype === 'collections',
      });
    }
  }

  return byType;
}

// ---------- Addon meta parsing & title ID resolution ----------

function extractImdbId(m: any): string | undefined {
  const candidates = [m?.imdb_id, m?.imdbId, m?.id, m?.ids?.imdb];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const hit = /^(tt\d+)$/.exec(c.trim());
      if (hit) return hit[1];
    }
  }
  return undefined;
}

function extractImdbFromLinks(links: any): string | undefined {
  if (!Array.isArray(links)) return undefined;
  for (const l of links) {
    const u = typeof l?.url === 'string' ? l.url : '';
    const m = /(?:imdb\.com\/title\/|stremio:\/\/\/(?:detail|meta)\/[^/]+\/)(tt\d+)/i.exec(u);
    if (m) return m[1];
  }
  return undefined;
}

function extractImdbFromVideos(videos: any): string | undefined {
  if (!Array.isArray(videos)) return undefined;
  for (const v of videos) {
    const id = extractImdbId(v);
    if (id) return id;
    if (typeof v?.id === 'string') {
      const m = /^(tt\d+)(?:[:_]|$)/.exec(v.id.trim());
      if (m) return m[1];
    }
  }
  return undefined;
}

function extractTmdbFromMeta(m: any): number | undefined {
  if (typeof m?.moviedb_id === 'number' && m.moviedb_id > 0) return m.moviedb_id;
  if (typeof m?.tmdb_id === 'number' && m.tmdb_id > 0) return m.tmdb_id;
  const rawId = typeof m?.id === 'string' ? m.id.trim() : '';
  const idMatch = /^tmdb:(?:(?:movie|series|tv):)?(\d+)$/i.exec(rawId);
  if (idMatch) return Number(idMatch[1]);
  if (Array.isArray(m?.links)) {
    for (const l of m.links) {
      const u = typeof l?.url === 'string' ? l.url : '';
      const lm = /themoviedb\.org\/(?:movie|tv)\/(\d+)/i.exec(u);
      if (lm) return Number(lm[1]);
    }
  }
  return undefined;
}

function parseRating(v: any): number | undefined {
  if (v == null || v === '') return undefined;
  const n = parseFloat(String(v));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseYear(v: any): string | undefined {
  const s = (v ?? '').toString().trim();
  if (!s) return undefined;
  const m = /\d{4}/.exec(s);
  return m ? m[0] : s.slice(0, 4) || undefined;
}

export function isNativeTitleId(id: string, hasTmdbKey: boolean): boolean {
  if (/^tt\d+$/.test(id)) return true;
  if (hasTmdbKey && /^tmdb:(movie|series):\d+$/.test(id)) return true;
  return false;
}

function fromAddonMeta(m: any, cat: DiscoverCatalog): DiscoverItem {
  const rawId = String(m.id || m.imdb_id || '').trim();
  const imdbId = extractImdbId(m);
  const rawType = String(m.type || cat.rawType || 'movie');
  const kind = mapMetaKind(m.subtype === 'movie' ? 'movie' : rawType);
  const tmdbMatch = /^tmdb:(?:(movie|series|tv):)?(\d+)$/i.exec(rawId);
  const tmdbId = tmdbMatch
    ? Number(tmdbMatch[2])
    : (typeof m.moviedb_id === 'number' ? m.moviedb_id : typeof m.tmdb_id === 'number' ? m.tmdb_id : undefined);

  let id = rawId;
  if (imdbId) {
    id = imdbId;
  } else if (tmdbMatch) {
    const tk: Kind = tmdbMatch[1]?.toLowerCase() === 'movie' ? 'movie' : tmdbMatch[1] ? 'series' : kind;
    id = `tmdb:${tk}:${tmdbMatch[2]}`;
  }

  const genres: string[] = Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : [];
  const poster = fixTmdbImg(upgradeMetahub(m.poster))
    || (imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : undefined);
  const background = fixTmdbImg(upgradeMetahub(m.background, 'background'));
  const anime = cat.rawType?.toLowerCase() === 'anime' || rawType.toLowerCase() === 'anime' || isAnimeLike(genres, m.country);

  return {
    id,
    type: kind,
    name: unescapeHtml(String(m.name || '')),
    poster,
    background,
    logo: fixTmdbImg(m.logo),
    year: parseYear(m.releaseInfo || m.year),
    released: m.released ? String(m.released).slice(0, 10) : undefined,
    description: m.description,
    genres,
    imdbRating: parseRating(m.imdbRating),
    imdbId,
    tmdbId,
    cast: Array.isArray(m.cast) ? m.cast.map((x: string) => unescapeHtml(String(x))) : undefined,
    director: Array.isArray(m.director) ? m.director.map((x: string) => unescapeHtml(String(x))) : undefined,
    country: m.country,
    anime,
    popularity: m.popularity,
    rawId,
    rawType,
    addonUrl: cat.addonUrl,
  };
}

function fromCollectionMeta(m: any, cat: DiscoverCatalog): DiscoverItem {
  const id = String(m.id || m.imdb_id || '').trim();
  const genres: string[] = Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : [];
  const tmdbCollectionId = extractTmdbCollectionId(id) ?? (typeof m.moviedb_id === 'number' ? m.moviedb_id : undefined);
  const rawYear = (m.releaseInfo || m.year || '').toString().trim() || undefined;
  return {
    id,
    type: 'movie',
    name: unescapeHtml(String(m.name || '')),
    poster: fixTmdbImg(m.poster),
    background: fixTmdbImg(m.background),
    logo: fixTmdbImg(m.logo),
    year: rawYear,
    description: m.description,
    genres,
    imdbRating: parseRating(m.imdbRating),
    tmdbId: tmdbCollectionId,
    isCollection: true,
    rawId: id,
    rawType: m.type || cat.rawType || 'collections',
    addonUrl: cat.addonUrl,
    tmdbCollectionId,
  };
}

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u0590-\u05ff]+/g, ' ').trim();
}

function pickBestSearchMatch(
  candidates: Item[],
  targetName: string,
  targetYear: string | undefined,
  wantKind: Kind,
  wantAnime: boolean,
  hasTmdbKey: boolean,
): { type: Kind; id: string } | null {
  const norm = normalizeTitle(targetName);
  let best: { item: Item; score: number } | null = null;
  const ty = targetYear ? Number(targetYear) : NaN;

  for (const it of candidates) {
    if (!isNativeTitleId(it.id, hasTmdbKey)) continue;
    let score = 0;
    const names = [it.name, it.originalName].filter(Boolean).map((n) => normalizeTitle(n!));
    if (norm && names.includes(norm)) score += 100;
    else if (norm && names.some((n) => n.startsWith(norm) || norm.startsWith(n))) score += 55;
    else if (norm && names.some((n) => n.includes(norm) || norm.includes(n))) score += 35;

    if (it.type === wantKind) score += 15;
    if (wantAnime && it.anime) score += 15;
    if (Number.isFinite(ty) && it.year) {
      const cy = Number(it.year);
      if (cy === ty) score += 25;
      else if (Math.abs(cy - ty) === 1) score += 10;
    }

    if (!best || score > best.score) best = { item: it, score };
  }

  return best && best.score >= 40 ? { type: best.item.type, id: best.item.id } : null;
}

const resolvedTargetCache = new Map<string, Promise<{ type: Kind; id: string } | null>>();

/**
 * Resolves a non-native Discover item ID (e.g. kitsu:12345) to a title ID Detail.tsx supports
 * (tt... or tmdb:type:id) using the addon's /meta resource first, then searchTitles fallback.
 */
export function resolveDiscoverItemTarget(
  item: DiscoverItem,
  installedAddons: string[],
): Promise<{ type: Kind; id: string } | null> {
  const { tmdbKey } = getState().settings;
  const hasTmdb = Boolean(tmdbKey);
  if (isNativeTitleId(item.id, hasTmdb)) {
    return Promise.resolve({ type: item.type, id: item.id });
  }
  const rawId = item.rawId || item.id;
  const cacheKey = `${hasTmdb ? 1 : 0}|${item.rawType || item.type}|${rawId}`;
  const cached = resolvedTargetCache.get(cacheKey);
  if (cached) return cached;

  const p = (async (): Promise<{ type: Kind; id: string } | null> => {
    const candidates: string[] = [];
    if (item.addonUrl) candidates.push(item.addonUrl);
    for (const u of installedAddons) {
      if (!candidates.includes(u)) candidates.push(u);
    }

    const tryTypes = [...new Set([
      item.rawType,
      item.type,
      ...(item.rawType === 'anime' || item.anime ? ['anime', 'series', 'movie'] : []),
    ].filter(Boolean) as string[])];

    let metaName = item.name;
    let metaYear = item.year;
    let metaKind: Kind = item.type;

    outer:
    for (const url of candidates) {
      let manifest: Manifest | null = null;
      if (url !== item.addonUrl) {
        manifest = await withTimeout(loadManifest(url), 5000).catch(() => null);
        if (!manifest) continue;
      }
      for (const tp of tryTypes) {
        if (manifest && !supports(manifest, 'meta', tp, rawId)) continue;
        try {
          const metaUrl = `${addonBase(url)}/meta/${encodeURIComponent(tp)}/${encodeURIComponent(rawId)}.json`;
          const j = await withTimeout(getJson(metaUrl, { ttl: 3600 }), 8000);
          const m = j?.meta;
          if (!m) continue;

          if (m.name) metaName = unescapeHtml(String(m.name));
          if (m.releaseInfo || m.year) metaYear = parseYear(m.releaseInfo || m.year) || metaYear;
          const mt = String(m.subtype === 'movie' ? 'movie' : m.type || tp).toLowerCase();
          metaKind = mt === 'movie' ? 'movie' : 'series';

          const imdb = extractImdbId(m) || extractImdbFromLinks(m.links) || extractImdbFromVideos(m.videos);
          if (imdb) return { type: metaKind, id: imdb };

          if (hasTmdb) {
            const tid = extractTmdbFromMeta(m);
            if (tid) return { type: metaKind, id: `tmdb:${metaKind}:${tid}` };
          }
          break outer;
        } catch { /* try next type/addon */ }
      }
    }

    // Fallback: search by title+year in TMDB/Cinemeta
    if (metaName) {
      const results = await searchTitles(metaName).catch(() => [] as Item[]);
      const hit = pickBestSearchMatch(results, metaName, metaYear, metaKind, Boolean(item.anime), hasTmdb);
      if (hit) return hit;
    }

    return null;
  })().catch(() => null);

  resolvedTargetCache.set(cacheKey, p);
  p.then((res) => { if (!res) resolvedTargetCache.delete(cacheKey); });
  return p;
}

// ---------- Addon paginated fetcher (Stremio protocol) ----------

async function localizeHebrewItems<T extends Item>(items: T[], lang: Lang): Promise<T[]> {
  if (lang !== 'he' || !items.length) return items;
  const ids = items
    .filter((x) => !hasHebrew(x.name))
    .map((x) => x.imdbId || x.id)
    .filter((id) => id.startsWith('tt'));
  if (!ids.length) return items;
  const map = await hebrewNames(ids);
  return items.map((it) => {
    if (hasHebrew(it.name)) return it;
    const h = map.get(it.imdbId || it.id);
    if (!h?.name) return it;
    return { ...it, name: h.name, originalName: it.originalName || it.name, heArticle: h.article };
  });
}

async function fetchAddonCatalogPage(
  cat: DiscoverCatalog,
  genre: string,
  year: string,
  cursor: number,
): Promise<DiscoverPageResult> {
  const { lang } = getState().settings;
  if (cursor > 0 && !cat.supportsSkip) return { items: [], hasMore: false, nextCursor: cursor };

  const extras: string[] = [];
  const effectiveGenre = resolveGenreForCatalog(cat, genre);
  const effectiveYear = resolveYearForCatalog(cat, year);
  if (effectiveGenre && cat.supportsGenre) extras.push(`genre=${encodeURIComponent(effectiveGenre)}`);
  if (effectiveYear && cat.supportsYear) extras.push(`year=${encodeURIComponent(effectiveYear)}`);
  if (cursor > 0 && cat.supportsSkip) extras.push(`skip=${encodeURIComponent(String(cursor))}`);

  const tail = extras.length ? '/' + extras.join('&') : '';
  const url = `${addonBase(cat.addonUrl!)}/catalog/${encodeURIComponent(cat.rawType!)}/${encodeURIComponent(cat.catalogId!)}${tail}.json`;

  // A filtered addon catalog can take ~10 s on its first request (the addon builds it, then caches): wait long
  // enough, and try once more before showing an error.
  const j = await withTimeout(getJson(url, { ttl: 1800 }), 35000)
    .catch(() => withTimeout(getJson(url, { ttl: 1800, fresh: true }), 35000));
  const raw: any[] = Array.isArray(j?.metas) ? j.metas : [];
  if (!raw.length) {
    return { items: [], hasMore: false, nextCursor: cursor };
  }

  let items: DiscoverItem[];
  if (cat.isCollection) {
    items = raw.filter((m) => m && (m.id || m.name)).map((m) => fromCollectionMeta(m, cat));
  } else {
    items = raw.filter((m) => m && (m.id || m.imdb_id)).map((m) => fromAddonMeta(m, cat));
  }

  // Dedupe within the page while preserving exact addon order
  items = dedupeById(items);

  if (!cat.isCollection) {
    // Hebrew names come from Wikidata, which answers slowly: never hold the posters back for them
    const plain = items;
    items = lang === 'en'
      // add-ons hand over the original title and a local poster ('En nombre de otro', a Spanish Netflix poster):
      // TMDB's English name and poster instead
      ? await withTimeout(localizeSaved(items, 'en') as Promise<DiscoverItem[]>, 4000).catch(() => plain)
      : await withTimeout(localizeHebrewItems(items, lang), 2000).catch(() => plain);
    addToSearchIndex(items.filter((x) => /^tt\d+$/.test(x.id) || /^tmdb:(movie|series):\d+$/.test(x.id)));
  }

  return {
    items,
    hasMore: Boolean(cat.supportsSkip),
    nextCursor: cursor + raw.length,
  };
}

// ---------- Built-in fallback fetchers (ONLY used when no addon declares catalogs for a type) ----------

function tmdbReq(path: string, key: string, params: Record<string, string | number | undefined> = {}) {
  const bearer = key.startsWith('eyJ');
  const qs = new URLSearchParams();
  if (!bearer) qs.set('api_key', key);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  return getJson(`${TMDB_API}${path}?${qs}`, { auth: bearer ? `Bearer ${key}` : undefined, ttl: 1800 });
}

function matchesGenre(it: Item, genre: string): boolean {
  if (!genre) return true;
  const g = genre.toLowerCase();
  return (it.genres || []).some((x) => {
    const lx = x.toLowerCase();
    return lx === g || (g === 'sci-fi' && lx === 'science fiction') || (g === 'science fiction' && lx === 'sci-fi');
  });
}

function matchesType(it: Item, type: DiscoverType): boolean {
  if (type === 'collections') return false;
  if (type === 'anime') return !!it.anime;
  if (type === 'movie') return it.type === 'movie' && !it.anime;
  return it.type === 'series' && !it.anime;
}

function dedupeById<T extends Item>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((it) => {
    const k = it.id;
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function bayesianScore(rating: number, votes: number, minVotes: number, prior = 6.8): number {
  return (votes / (votes + minVotes)) * rating + (minVotes / (votes + minVotes)) * prior;
}

async function fetchTmdbDiscover(opts: {
  key: string;
  lang: Lang;
  kind: Kind;
  anime: boolean;
  mode: 'popular' | 'new' | 'top';
  genre: string;
  year: string;
  page: number;
}): Promise<{ items: Item[]; totalPages: number }> {
  const { key, lang, kind, anime, mode, genre, year, page } = opts;
  const t = kind === 'movie' ? 'movie' : 'tv';
  const language = lang === 'he' ? 'he-IL' : 'en-US';
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);

  const gId = genre ? genreToTmdb(kind, genre) : undefined;
  let withGenres: string | number | undefined = gId;
  if (anime) withGenres = gId && gId !== 16 ? `16,${gId}` : '16';

  const params: Record<string, string | number | undefined> = {
    language,
    page,
    include_adult: 'false',
    with_genres: withGenres,
    with_original_language: anime ? 'ja' : undefined,
  };

  if (year) {
    if (t === 'movie') params.primary_release_year = year;
    else params.first_air_date_year = year;
  }

  const minTopVotes = anime
    ? (year ? 60 : 200)
    : kind === 'movie'
      ? (year ? 250 : 1000)
      : (year ? 100 : 300);

  if (mode === 'popular') {
    params.sort_by = 'popularity.desc';
    params['vote_count.gte'] = anime ? 25 : genre || year ? 20 : 80;
  } else if (mode === 'new') {
    const dateKey = t === 'movie' ? 'primary_release_date' : 'first_air_date';
    params.sort_by = `${dateKey}.desc`;
    params[`${dateKey}.lte`] = today;
    if (!year) params[`${dateKey}.gte`] = yearAgo;
    params['vote_count.gte'] = year ? 5 : anime ? 8 : 20;
  } else {
    params.sort_by = 'vote_average.desc';
    params['vote_count.gte'] = minTopVotes;
    if (genre !== 'Documentary') params.without_genres = '99,10755';
  }

  const j = await tmdbReq(`/discover/${t}`, key, params);
  let rawResults: any[] = (j.results || []).filter((r: any) => r.poster_path);
  if (mode === 'top') {
    rawResults = [...rawResults].sort((a, b) =>
      bayesianScore(Number(b.vote_average) || 0, Number(b.vote_count) || 0, minTopVotes)
      - bayesianScore(Number(a.vote_average) || 0, Number(a.vote_count) || 0, minTopVotes),
    );
  }
  const items: Item[] = rawResults.map((r: any) => fromTmdb(r, kind));
  addToSearchIndex(items);
  return { items, totalPages: Math.min(Number(j.total_pages) || 1, 50) };
}

async function fetchCinemetaDiscover(opts: {
  lang: Lang;
  kind: Kind;
  anime: boolean;
  mode: 'popular' | 'new' | 'top';
  genre: string;
  year: string;
  skip: number;
}): Promise<DiscoverPageResult> {
  const { lang, kind, anime, mode, genre, year, skip } = opts;
  const collected: Item[] = [];
  let cursor = skip;
  let reachedEnd = false;
  const maxChunks = anime || (year && genre) ? 3 : 1;

  for (let c = 0; c < maxChunks && collected.length < 24; c++) {
    let raw: Item[];
    if (anime) {
      const cat = mode === 'top' ? 'imdbRating' : 'top';
      raw = await cinemetaCatalog(kind, cat, { genre: 'Animation', skip: cursor });
    } else if (year) {
      raw = await cinemetaCatalog(kind, 'year', { genre: year, skip: cursor });
    } else if (mode === 'new') {
      raw = await cinemetaCatalog(kind, 'year', { genre: String(new Date().getFullYear()), skip: cursor });
    } else if (mode === 'top') {
      raw = await cinemetaCatalog(kind, 'imdbRating', { ...(genre ? { genre } : {}), skip: cursor });
    } else {
      raw = await cinemetaCatalog(kind, 'top', { ...(genre ? { genre } : {}), skip: cursor });
    }
    if (!raw.length) {
      reachedEnd = true;
      break;
    }
    cursor += raw.length;
    let filtered = raw.filter((x) => x.poster);
    if (anime) filtered = filtered.filter((x) => x.anime);
    if (genre && (anime || year || mode === 'new')) filtered = filtered.filter((x) => matchesGenre(x, genre));
    if (year && anime) filtered = filtered.filter((x) => x.year === year);
    collected.push(...filtered);
    if (raw.length < 20) {
      reachedEnd = true;
      break;
    }
  }

  let out = dedupeById(collected);
  if (mode === 'top' && year) out.sort((a, b) => (b.imdbRating || 0) - (a.imdbRating || 0));
  out = await localizeHebrewItems(out, lang);
  addToSearchIndex(out);
  return { items: out, hasMore: !reachedEnd && cursor < 800, nextCursor: cursor };
}

async function fetchStandardPage(
  type: DiscoverType,
  mode: 'popular' | 'new' | 'top' | 'animeMovies',
  genre: string,
  year: string,
  cursor: number,
): Promise<DiscoverPageResult> {
  if (type === 'collections') return { items: [], hasMore: false, nextCursor: cursor };
  const { tmdbKey, lang } = getState().settings;
  const resolvedMode: 'popular' | 'new' | 'top' = mode === 'animeMovies' ? 'popular' : mode;
  const anime = type === 'anime' || mode === 'animeMovies';
  const kind: Kind = mode === 'animeMovies' || type === 'movie' ? 'movie' : 'series';

  if (tmdbKey) {
    const page = cursor + 1;
    const res = await fetchTmdbDiscover({ key: tmdbKey, lang, kind, anime, mode: resolvedMode, genre, year, page });
    return { items: res.items, hasMore: page < res.totalPages && res.items.length > 0, nextCursor: page };
  }

  return fetchCinemetaDiscover({ lang, kind, anime, mode: resolvedMode, genre, year, skip: cursor });
}

async function fetchForYouPage(
  type: DiscoverType,
  genre: string,
  year: string,
  cursor: number,
): Promise<DiscoverPageResult> {
  if (type === 'collections') return { items: [], hasMore: false, nextCursor: cursor };
  const state = getState();
  const profile = buildProfile(state);
  const page = cursor;
  const tasks: Promise<DiscoverPageResult>[] = [];

  if (genre) {
    tasks.push(fetchStandardPage(type, 'popular', genre, year, page));
    tasks.push(fetchStandardPage(type, 'top', genre, year, page));
  } else {
    const favGenres = profile.signals >= 2
      ? topGenres(profile, 3).filter((g) => genresForType(type).includes(g)).slice(0, 2)
      : [];
    for (const g of favGenres) tasks.push(fetchStandardPage(type, 'popular', g, year, page));
    tasks.push(fetchStandardPage(type, 'popular', '', year, page));
    tasks.push(fetchStandardPage(type, 'top', '', year, page));
  }

  const settled = await Promise.all(tasks.map((p) => p.catch(() => ({ items: [] as DiscoverItem[], hasMore: false, nextCursor: page + 1 }))));
  let pool: Item[] = settled.flatMap((r) => r.items);

  if (cursor === 0) {
    const known = knownItems().filter((it) =>
      it.poster && matchesType(it, type) && matchesGenre(it, genre) && (!year || it.year === year),
    );
    pool = [...pool, ...known];
  }

  pool = dedupeById(pool);
  // real IMDb vote counts, so a 9.7 from 2K fan votes is not a "top pick"
  const votes = await imdbVotes(pool.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id))).catch(() => new Map<string, number>());
  pool = withRecommendationVotes(pool, votes).filter(wellKnownEnough);
  let ranked: Item[];
  if (profile.signals >= 2) {
    ranked = recommend(profile, pool, 48);
    if (ranked.length < 12 && pool.length > ranked.length) {
      const picked = new Set(ranked.map((x) => x.id));
      const rest = pool
        .filter((it) => !picked.has(it.id) && !profile.disliked.has(it.imdbId || it.id))
        .sort((a, b) => affinity(profile, b) - affinity(profile, a));
      ranked = [...ranked, ...rest].slice(0, 48);
    }
  } else {
    ranked = [...pool].sort((a, b) => {
      const sa = (a.imdbRating || a.tmdbRating || 6.2) * 2 + Math.log10((a.popularity || 10) + 1);
      const sb = (b.imdbRating || b.tmdbRating || 6.2) * 2 + Math.log10((b.popularity || 10) + 1);
      return sb - sa;
    });
  }

  const hasMore = settled.some((r) => r.hasMore) && (state.settings.tmdbKey ? cursor < 12 : cursor < 400);
  const nextCursor = state.settings.tmdbKey ? cursor + 1 : Math.max(...settled.map((r) => r.nextCursor), cursor + 50);
  return { items: ranked, hasMore, nextCursor };
}

/** Add-on catalogs that recommend (Watchly "Top Picks for You", "Recommended", "Because you…") follow the
 *  app's rule; plain add-on catalogs (new releases, a language the user chose) are left as they are. */
export function isRecommendationCatalog(catalog: Pick<DiscoverCatalog, 'id' | 'label'>): boolean {
  return /pick|for ?you|recommend|because|similar|watchly|\brec\b/i.test(`${catalog.label} ${catalog.id}`);
}

async function wellKnownOnly<T extends Item>(items: T[]): Promise<T[]> {
  const votes = await imdbVotes(items.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id))).catch(() => new Map<string, number>());
  return (withRecommendationVotes(items, votes) as T[]).filter(wellKnownEnough);
}

/** The big new films (in cinemas, or out in the next three weeks) have too few votes for any popular list,
 *  yet people look for them: the most popular few go on top of the first page; their posters say there is no stream yet. */
async function newBigFilms(genre: string): Promise<Item[]> {
  const { tmdbKey: key, lang } = getState().settings;
  if (!key) return [];
  const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
  const j = await tmdbReq('/discover/movie', key, {
    language: lang === 'he' ? 'he-IL' : 'en-US', page: 1, include_adult: 'false',
    with_genres: genre ? genreToTmdb('movie', genre) : undefined, sort_by: 'popularity.desc',
    'primary_release_date.gte': day(-45), 'primary_release_date.lte': day(21),
  }).catch(() => null);
  // world-wide releases only: TMDB popularity is inflated by local hits (Indian, Turkish...), which the user never wants here
  const res = ((j?.results || []) as any[]).filter((r) => r.poster_path && r.original_language === 'en');
  // only real crowd-pullers: well above the median of the coming/new films
  const pops = res.map((r) => Number(r.popularity) || 0).sort((a, b) => a - b);
  const bar = Math.max(40, (pops[pops.length >> 1] || 0) * 2.5);
  const out = res.filter((r) => Number(r.popularity) >= bar).slice(0, 6).map((r) => fromTmdb(r, 'movie'));
  addToSearchIndex(out);
  return out;
}

/** Main entry point for loading a Discover page. */
export async function fetchDiscoverPage(opts: {
  type: DiscoverType;
  catalog: DiscoverCatalog;
  genre: string;
  year: string;
  cursor: number;
}): Promise<DiscoverPageResult> {
  const { type, catalog, genre, year, cursor } = opts;
  const page = await fetchDiscoverPageRaw(opts);
  if (type !== 'movie' || cursor !== 0 || year || !/popular|trending|\btop\b/i.test(`${catalog.label} ${catalog.id} ${catalog.builtinKind || ''}`) || /rated/i.test(catalog.label)) return page;
  const fresh = await newBigFilms(genre).catch(() => [] as Item[]);
  const keyOf = (it: Item) => `${(it.name || '').toLowerCase().replace(/[^a-z0-9\u0590-\u05ff]+/g, '')}|${it.year || ''}`;
  const have = new Set(page.items.flatMap((it) => [it.id, it.imdbId, keyOf(it)].filter(Boolean)));
  const add = fresh.filter((it) => !have.has(it.id) && !(it.imdbId && have.has(it.imdbId)) && !have.has(keyOf(it)));
  return { ...page, items: [...add, ...page.items] as typeof page.items };
}

async function fetchDiscoverPageRaw(opts: Parameters<typeof fetchDiscoverPage>[0]): Promise<DiscoverPageResult> {
  const { type, catalog, genre, year, cursor } = opts;
  if (catalog.source === 'addon') {
    const res = await fetchAddonCatalogPage(catalog, genre, year, cursor);
    if (!isRecommendationCatalog(catalog)) return res;
    // an add-on's own picks come ordered by rating; they are ordered by your taste here, like the app's own list
    const known = await wellKnownOnly(res.items);
    const profile = buildProfile(getState());
    const items = profile.signals >= 2 && profile.sigs.length ? recommend(profile, known, known.length) as typeof known : known;
    return { ...res, items };
  }
  const kind = catalog.builtinKind || 'popular';
  if (kind === 'forYou') {
    return fetchForYouPage(type, genre, year, cursor);
  }
  return fetchStandardPage(type, kind, genre, year, cursor);
}

// ---------- Collection detail loader (addon /meta/collections/{id}.json first -> videos & links) ----------

function yearSpanFromMovies(movies: Item[]): string | undefined {
  const ys = movies
    .map((m) => Number(m.year))
    .filter((y) => Number.isFinite(y) && y > 1880)
    .sort((a, b) => a - b);
  if (!ys.length) return undefined;
  return ys[0] === ys[ys.length - 1] ? String(ys[0]) : `${ys[0]}–${ys[ys.length - 1]}`;
}

function parseAddonCollectionVideo(v: any): Item | null {
  if (!v) return null;
  const rawId = String(v.imdb_id || v.id || '').trim();
  const imdbMatch = /^(tt\d+)/.exec(rawId);
  const tmdbMatch = /^tmdb:(?:(movie|series|tv):)?(\d+)$/i.exec(rawId);
  const numTmdb = typeof v.tmdb_id === 'number' ? v.tmdb_id : typeof v.moviedb_id === 'number' ? v.moviedb_id : undefined;
  const baseKind: Kind = mapMetaKind(v.type || 'movie');

  let id: string;
  let type: Kind = baseKind;
  let imdbId: string | undefined;
  let tmdbId: number | undefined;

  if (imdbMatch) {
    id = imdbMatch[1];
    imdbId = imdbMatch[1];
  } else if (tmdbMatch) {
    type = tmdbMatch[1]?.toLowerCase() === 'series' || tmdbMatch[1]?.toLowerCase() === 'tv' ? 'series' : 'movie';
    tmdbId = Number(tmdbMatch[2]);
    id = `tmdb:${type}:${tmdbId}`;
  } else if (numTmdb) {
    tmdbId = numTmdb;
    id = `tmdb:${type}:${tmdbId}`;
  } else {
    return null;
  }

  const poster = fixTmdbImg(v.poster)
    || (imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : undefined)
    || fixTmdbImg(v.thumbnail);

  return {
    id,
    type,
    name: unescapeHtml(String(v.title || v.name || '')),
    poster,
    background: fixTmdbImg(v.background || v.thumbnail),
    year: parseYear(v.released || v.releaseInfo || v.year),
    description: v.overview || v.description,
    imdbRating: parseRating(v.imdbRating),
    imdbId,
    tmdbId,
  };
}

const SKIP_LINK_CATEGORIES = new Set([
  'genre', 'genres', 'cast', 'actor', 'actors', 'director', 'directors', 'writer', 'writers', 'share', 'imdb',
]);

function parseAddonCollectionLink(link: any): Item | null {
  if (!link || typeof link.url !== 'string') return null;
  const cat = String(link.category || '').trim().toLowerCase();
  if (cat && SKIP_LINK_CATEGORIES.has(cat)) return null;

  const rawUrl = link.url.trim();
  const label = unescapeHtml(String(link.name || '').trim());
  if (!label || /^\d+(?:\.\d+)?$/.test(label)) return null;

  let type: Kind = 'movie';
  let id: string | null = null;
  let imdbId: string | undefined;
  let tmdbId: number | undefined;

  // Stremio deep link: stremio:///detail/{type}/{id}[/{videoId}] or stremio:///meta/{type}/{id}
  const stremio = /^stremio:\/\/\/(?:detail|meta)\/([^/?#]+)\/([^/?#]+)/i.exec(rawUrl);
  if (stremio) {
    const rawType = decodeURIComponent(stremio[1]).toLowerCase();
    const decodedId = decodeURIComponent(stremio[2]).trim();
    type = rawType === 'series' || rawType === 'tv' || rawType === 'anime' ? 'series' : 'movie';
    const im = /^(tt\d+)/.exec(decodedId);
    const tm = /^tmdb:(?:(movie|series|tv):)?(\d+)$/i.exec(decodedId);
    if (im) {
      id = im[1];
      imdbId = im[1];
    } else if (tm) {
      type = tm[1]?.toLowerCase() === 'series' || tm[1]?.toLowerCase() === 'tv' ? 'series' : type;
      tmdbId = Number(tm[2]);
      id = `tmdb:${type}:${tmdbId}`;
    }
  }

  // External IMDb or TMDB URL fallback
  if (!id) {
    const im = /imdb\.com\/title\/(tt\d+)/i.exec(rawUrl);
    if (im) {
      id = im[1];
      imdbId = im[1];
    } else {
      const tm = /themoviedb\.org\/(movie|tv)\/(\d+)/i.exec(rawUrl);
      if (tm) {
        type = tm[1].toLowerCase() === 'tv' ? 'series' : 'movie';
        tmdbId = Number(tm[2]);
        id = `tmdb:${type}:${tmdbId}`;
      }
    }
  }

  if (!id) return null;

  return {
    id,
    type,
    name: label,
    poster: imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : undefined,
    imdbId,
    tmdbId,
  };
}

async function hydrateMissingTmdbPosters(items: Item[], tmdbKey: string, lang: Lang): Promise<Item[]> {
  if (!tmdbKey) return items;
  const need = items.filter((it) => !it.poster && it.tmdbId);
  if (!need.length) return items;
  const language = lang === 'he' ? 'he-IL' : 'en-US';
  const filled = new Map<string, Partial<Item>>();
  await Promise.all(need.slice(0, 20).map(async (it) => {
    try {
      const path = it.type === 'movie' ? `/movie/${it.tmdbId}` : `/tv/${it.tmdbId}`;
      const j = await tmdbReq(path, tmdbKey, { language });
      filled.set(it.id, {
        poster: tmdbImg(j.poster_path, 'w342') || it.poster,
        background: tmdbImg(j.backdrop_path, 'w1280') || it.background,
        year: parseYear(j.release_date || j.first_air_date) || it.year,
        name: j.title || j.name || it.name,
      });
    } catch { /* keep as-is */ }
  }));
  return items.map((it) => (filled.has(it.id) ? { ...it, ...filled.get(it.id)! } : it));
}

async function fetchTmdbCollectionFallback(tmdbKey: string, lang: Lang, colId: number, col: DiscoverItem): Promise<CollectionDetail | null> {
  const language = lang === 'he' ? 'he-IL' : 'en-US';
  const j = await tmdbReq(`/collection/${colId}`, tmdbKey, { language });
  if (!j || !Array.isArray(j.parts) || !j.parts.length) return null;

  const sortedParts = [...j.parts].sort((a: any, b: any) => {
    const da = a.release_date || '9999-99-99';
    const db = b.release_date || '9999-99-99';
    return da.localeCompare(db);
  });
  const movies: Item[] = sortedParts.map((p: any) => fromTmdb(p, 'movie'));
  addToSearchIndex(movies);

  const name = j.name || col.name;
  return {
    id: col.id,
    name,
    originalName: j.name && col.name && j.name.toLowerCase() !== col.name.toLowerCase() ? col.name : undefined,
    description: j.overview || col.description,
    poster: tmdbImg(j.poster_path, 'w500') || col.poster,
    background: tmdbImg(j.backdrop_path, 'w1280') || col.background || movies[0]?.background,
    genres: col.genres,
    year: yearSpanFromMovies(movies) || col.year,
    imdbRating: col.imdbRating,
    movies,
  };
}

/** Loads a collection's details via the addon's own /meta/collections/{id}.json (videos & links) first. */
export async function fetchCollectionDetail(col: DiscoverItem, installedAddons: string[]): Promise<CollectionDetail> {
  const { tmdbKey, lang } = getState().settings;
  const rawType = col.rawType || 'collections';
  const candidates: string[] = [];
  if (col.addonUrl) candidates.push(col.addonUrl);
  for (const u of installedAddons) {
    if (!candidates.includes(u)) candidates.push(u);
  }

  for (const url of candidates) {
    try {
      if (url !== col.addonUrl) {
        const m = await withTimeout(loadManifest(url), 6000);
        if (!supports(m, 'meta', rawType, col.id)) continue;
      }
      const metaUrl = `${addonBase(url)}/meta/${encodeURIComponent(rawType)}/${encodeURIComponent(col.id)}.json`;
      const j = await withTimeout(getJson(metaUrl, { ttl: 3600 }), 12000);
      const m = j?.meta;
      if (!m) continue;

      const rawList: any[] = Array.isArray(m.videos) && m.videos.length
        ? m.videos
        : Array.isArray(m.parts) && m.parts.length
          ? m.parts
          : Array.isArray(m.items) && m.items.length
            ? m.items
            : [];

      const fromVideos = rawList.map(parseAddonCollectionVideo).filter(Boolean) as Item[];
      const fromLinks = Array.isArray(m.links)
        ? (m.links.map(parseAddonCollectionLink).filter(Boolean) as Item[])
        : [];

      let movies = dedupeById([...fromVideos, ...fromLinks]);

      // Last resort only if addon meta returned no usable videos/links
      const nestedTmdbId = typeof m.moviedb_id === 'number' ? m.moviedb_id
        : typeof m.tmdb_id === 'number' ? m.tmdb_id
          : col.tmdbCollectionId ?? extractTmdbCollectionId(col.id);
      if (!movies.length && tmdbKey && nestedTmdbId) {
        const fromApi = await fetchTmdbCollectionFallback(tmdbKey, lang, nestedTmdbId, col).catch(() => null);
        if (fromApi && fromApi.movies.length) return fromApi;
      }

      if (movies.length) {
        movies = await hydrateMissingTmdbPosters(movies, tmdbKey, lang);
        movies = await localizeHebrewItems(movies, lang);
        addToSearchIndex(movies);
      }

      return {
        id: col.id,
        name: unescapeHtml(String(m.name || col.name)),
        description: m.description || col.description,
        poster: fixTmdbImg(m.poster) || col.poster,
        background: fixTmdbImg(m.background) || col.background || movies[0]?.background,
        genres: Array.isArray(m.genres) ? m.genres : Array.isArray(m.genre) ? m.genre : col.genres,
        year: yearSpanFromMovies(movies) || (m.releaseInfo ? String(m.releaseInfo) : col.year),
        imdbRating: parseRating(m.imdbRating) ?? col.imdbRating,
        movies,
      };
    } catch { /* try next candidate */ }
  }

  // Fallback to TMDB collection only if no addon meta succeeded
  const colTmdbId = col.tmdbCollectionId ?? extractTmdbCollectionId(col.id);
  if (tmdbKey && colTmdbId) {
    try {
      const fromApi = await fetchTmdbCollectionFallback(tmdbKey, lang, colTmdbId, col);
      if (fromApi && fromApi.movies.length) return fromApi;
    } catch { /* fall through */ }
  }

  return {
    id: col.id,
    name: col.name,
    description: col.description,
    poster: col.poster,
    background: col.background,
    genres: col.genres,
    year: col.year,
    imdbRating: col.imdbRating,
    movies: [],
  };
}
