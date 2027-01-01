// TMDB: localized titles, descriptions, posters and logos (needs the owner's free key).
import { getJson } from './http';
import { idleSave } from '../lib/idleSave.ts';
import { rankTrailerVideos } from '../lib/trailers.ts';
import { DAILY_TV_GENRES, isNicheLocal } from '../lib/nicheLocal.ts';
import { isGenericEpisodeTitle, pickEpisodeTitle } from './seasons';
import type { Item, Kind, Meta, Episode, Lang, CastMember, SeasonMeta } from '../types';

const API = 'https://api.themoviedb.org/3';
// image.tmdb.org does not answer on some networks (it times out here), so TMDB images come through the
// wsrv.nl image proxy, which fetches the same file.
const IMG = 'https://wsrv.nl/?url=image.tmdb.org/t/p/';
const IMG_WEBP = '&output=webp';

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

function req(path: string, key: string, params: Record<string, string | number | undefined> = {}, ttl?: number) {
  const bearer = key.startsWith('eyJ');
  const qs = new URLSearchParams();
  if (!bearer) qs.set('api_key', key);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
  return getJson(`${API}${path}?${qs}`, { auth: bearer ? `Bearer ${key}` : undefined, ttl });
}

/** 'The Hunger Games (Prequel) Collection' -> 'hunger games': two collections of one series share it. */
export function collectionBase(name?: string): string {
  return (name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\(?\b(?:prequels?|sequels?|original|collection|saga|trilogy|series|the)\b\)?/g, ' ')
    .replace(/[^\p{L}\p{N}()]+/gu, ' ').trim();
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
  // TMDB sometimes keeps one series in two collections ('The Hunger Games' and its 'Prequel Collection'): join them
  const enName = lang === 'en' ? full.belongs_to_collection.name : (await req(`/collection/${cid}`, key, { language: 'en-US' }).catch(() => null))?.name;
  const base = collectionBase(enName);
  const twins: number[] = base.length < 4 ? [] : await req('/search/collection', key, { query: base, language: 'en-US' })
    .then((j: any) => (j?.results || []).filter((c: any) => c?.id !== cid && collectionBase(c?.name) === base).slice(0, 3).map((c: any) => c.id))
    .catch(() => []);
  const cols = await Promise.all([cid, ...twins].map((c) => req(`/collection/${c}`, key, { language: tmdbLang(lang) }).catch((e) => { if (c === cid) throw e; return null; })));
  const partIds = new Set<number>();
  const parts: any[] = cols.flatMap((c: any) => c?.parts || []).filter((p: any) => p?.id && !partIds.has(p.id) && partIds.add(p.id));
  let enById: Map<number, any> | null = null;
  if (lang === 'he' && parts.some((p) => hasCjk(p.title || p.original_title))) {
    const enCols = await Promise.all([cid, ...twins].map((c) => req(`/collection/${c}`, key, { language: 'en-US' }).catch(() => null)));
    enById = new Map(enCols.flatMap((c: any) => c?.parts || []).map((p: any) => [p.id, p]));
  }
  const withIds = await Promise.all(parts.map(async (p) => {
    // one lost answer must not drop a film from its series: ask again, then go by its TMDB id
    const ext = await req(`/movie/${p.id}/external_ids`, key).catch(() => req(`/movie/${p.id}/external_ids`, key)).catch(() => null);
    const enP = enById?.get(p.id);
    const title = pickReadableTitle({ primary: p.title || p.original_title, en: enP?.title || enP?.original_title, lang }) || p.title || p.original_title || '';
    const rawOrig = p.original_title || p.title || '';
    const original = isReadableText(rawOrig, 'en')
      ? rawOrig
      : (pickReadableTitle({ primary: enP?.title, en: enP?.original_title, lang: 'en' }) || title);
    return { imdb: String(ext?.imdb_id || (p.release_date || !ext ? `tmdb:movie:${p.id}` : '')), title, original, date: p.release_date || '' };
  }));
  const seen = new Set<string>();
  return withIds
    .filter((p) => /^(tt\d+|tmdb:movie:\d+)$/.test(p.imdb) && !seen.has(p.imdb) && seen.add(p.imdb))
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
}

export async function testTmdbKey(key: string) {
  try { await req('/configuration', key); return true; } catch { return false; }
}

export function proxyTmdbImg(src?: string, opts?: { tv?: boolean }): string | undefined {
  if (!src) return src;
  let u = /^https?:\/\/image\.tmdb\.org\//i.test(src)
    ? 'https://wsrv.nl/?url=' + src.replace(/^https?:\/\//i, '')
    : src;
  if (u.startsWith('https://wsrv.nl/?url=') && !/[?&]output=/i.test(u) && !/\.svg(?:$|[?&])/i.test(u)) {
    u += IMG_WEBP;
  }
  const tvMode = opts?.tv ?? (typeof document !== 'undefined' && document.documentElement.classList.contains('tv'));
  if (tvMode && u.includes('image.tmdb.org/t/p/original/')) {
    u = u.replace('/t/p/original/', '/t/p/w1280/');
  }
  return u;
}

export function img(path: string | null | undefined, size: string) {
  // TV: cap huge TMDB image sizes so slow TV GPUs/CPUs don't stall decoding multi-MB bitmaps
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv')) {
    if (size === 'original') size = 'w1280';
    else if (size === 'w500') size = 'w342';
  }
  if (!path) return undefined;
  const url = IMG + size + path;
  return /\.svg(?:$|\?)/i.test(path) ? url : url + IMG_WEBP;
}

const stripWebp = (u: string) => u.replace(/&output=webp(?=&|$)/i, '');

const HE_LANGS = new Set(['he', 'iw']);
const hePosterUrls = new Set<string>();
// Keep verified language tags across reloads; saved logos must not change language by losing provenance.
function loadLogoUrls(lang: Lang): Set<string> {
  try {
    const urls = JSON.parse(localStorage.getItem('tmdb-logo-language-' + lang) || '[]');
    return new Set(Array.isArray(urls) ? urls.filter((u) => typeof u === 'string').slice(-2000).map(stripWebp) : []);
  } catch { return new Set(); }
}
const heLogoUrls = loadLogoUrls('he');
const enLogoUrls = loadLogoUrls('en');
function persistLogoLanguages() {
  idleSave('tmdb-logo-language-he', () => JSON.stringify([...heLogoUrls]));
  idleSave('tmdb-logo-language-en', () => JSON.stringify([...enLogoUrls]));
}
const HAS_HEB = /[\u0590-\u05FF]/;
const HAS_LATIN = /[A-Za-z]/;
const PURE_LATIN = /^[A-Za-z\u00C0-\u024F\u1E00-\u1EFF0-9\s.'’\-:,!&()]+$/;

/** Matches Japanese (Hiragana, Katakana, Kanji), Chinese (Han), and Korean (Hangul) scripts. */
export const CJK_RE = /[\u1100-\u11FF\u3005-\u3007\u3040-\u30FF\u3100-\u312F\u3130-\u318F\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF65-\uFF9F\u{20000}-\u{2FA1F}]/u;

export function hasCjk(s?: string | null): boolean {
  return !!s && CJK_RE.test(s);
}

/** True when text is non-empty, contains no CJK script, and (in English mode) no Hebrew script. */
export function isReadableText(s: string | null | undefined, lang: Lang): s is string {
  const t = s?.trim();
  if (!t || CJK_RE.test(t)) return false;
  if (lang === 'en' && HAS_HEB.test(t)) return false;
  return true;
}

const KANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo', ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho', しぇ: 'she',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo', じぇ: 'je',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho', ちぇ: 'che',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo', ふゅ: 'fyu',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo', ゔゅ: 'vyu',
  てぃ: 'ti', でぃ: 'di', てゅ: 'tyu', でゅ: 'dyu',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  つぁ: 'tsa', つぃ: 'tsi', つぇ: 'tse', つぉ: 'tso',
};

const KANA_SINGLES: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo', ゃ: 'ya', ゅ: 'yu', ょ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'i', ゑ: 'e', を: 'o', ん: 'n', ゔ: 'vu',
};

const HANGUL_LEAD = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const HANGUL_VOWEL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const HANGUL_TAIL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];

function titleCaseWords(s: string): string {
  return s.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** Romanize Japanese Hiragana/Katakana and Korean Hangul; leaves Han/Kanji untouched. */
export function romanizeCjkPhonetic(input: string): string {
  const norm = input
    .normalize('NFKC')
    .replace(/[\u30FB\u3000]/g, ' ')
    .replace(/[\u30A1-\u30F6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  let out = '';
  let doubleNext = false;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === 'ー') continue;
    if (ch === 'っ') {
      doubleNext = true;
      continue;
    }
    const pair = norm.slice(i, i + 2);
    let rom = KANA_DIGRAPHS[pair];
    if (rom) {
      i++;
    } else if (KANA_SINGLES[ch]) {
      rom = KANA_SINGLES[ch];
    } else {
      const code = ch.charCodeAt(0);
      if (code >= 0xAC00 && code <= 0xD7A3) {
        const idx = code - 0xAC00;
        rom = HANGUL_LEAD[Math.floor(idx / 588)]
          + HANGUL_VOWEL[Math.floor((idx % 588) / 28)]
          + HANGUL_TAIL[idx % 28];
      }
    }
    if (rom !== undefined) {
      if (doubleNext && rom.length) {
        out += rom.startsWith('ch') ? 't' : rom[0];
        doubleNext = false;
      }
      out += rom;
    } else {
      doubleNext = false;
      out += ch;
    }
  }
  const cleaned = out.replace(/\s+/g, ' ').trim();
  return !HAS_LATIN.test(input) && HAS_LATIN.test(cleaned) ? titleCaseWords(cleaned) : cleaned;
}

/**
 * Extracts a clean non-CJK string from mixed strings (e.g. "Haruo Sotozaki (外崎春雄)") or
 * romanizes pure Kana/Hangul. Returns undefined when unromanizable Kanji/Han remain.
 */
export function cleanCjkText(s?: string | null, lang: Lang = 'he'): string | undefined {
  const raw = s?.trim();
  if (!raw) return undefined;
  if (!CJK_RE.test(raw)) return isReadableText(raw, lang) ? raw : undefined;

  // Strip parenthetical/bracketed segments containing CJK
  const strippedParens = raw
    .replace(/\s*[(\[（【][^)\]）】]*[\)\]）】]/g, (seg) => (CJK_RE.test(seg) ? '' : seg))
    .replace(/\s+/g, ' ')
    .trim();
  if (strippedParens && !CJK_RE.test(strippedParens) && (HAS_LATIN.test(strippedParens) || (lang === 'he' && HAS_HEB.test(strippedParens)))) {
    return isReadableText(strippedParens, lang) ? strippedParens : undefined;
  }

  // Split multi-script labels ("外崎春雄 / Haruo Sotozaki") and keep the readable part
  if (/[\/|·・]/.test(raw)) {
    const parts = raw.split(/[\/|·・]/).map((p) => p.trim()).filter((p) => isReadableText(p, lang) && (HAS_LATIN.test(p) || (lang === 'he' && HAS_HEB.test(p))));
    if (parts.length) return parts[0];
  }

  // Pure Kana or Hangul can be romanized cleanly without losing meaning
  const rom = romanizeCjkPhonetic(raw);
  if (rom && !CJK_RE.test(rom) && isReadableText(rom, lang)) return rom;
  return undefined;
}

/** Pick the best non-CJK title from TMDB primary, en-US, translations and alternative_titles. */
export function pickReadableTitle(opts: {
  primary?: string | null;
  en?: string | null;
  translations?: any[] | null;
  altTitles?: any[] | null;
  lang: Lang;
}): string | undefined {
  const { primary, en, translations, altTitles, lang } = opts;
  if (isReadableText(primary, lang)) return primary.trim();
  if (isReadableText(en, 'en')) return en.trim();

  if (Array.isArray(translations) && translations.length) {
    const trTitle = (tr: any) => String(tr?.data?.title || tr?.data?.name || '').trim();
    if (lang === 'he') {
      const heHit = translations.find((tr) => isHeIso(tr?.iso_639_1) && isReadableText(trTitle(tr), 'he'));
      if (heHit) return trTitle(heHit);
    }
    const enList = translations.filter((tr) => String(tr?.iso_639_1 || '').toLowerCase() === 'en' && isReadableText(trTitle(tr), 'en'));
    const enHit = enList.find((tr) => tr?.iso_3166_1 === 'US') || enList.find((tr) => tr?.iso_3166_1 === 'GB') || enList[0];
    if (enHit) return trTitle(enHit);
    const latinHit = translations.find((tr) => {
      const t = trTitle(tr);
      return HAS_LATIN.test(t) && isReadableText(t, 'en');
    });
    if (latinHit) return trTitle(latinHit);
  }

  if (Array.isArray(altTitles) && altTitles.length) {
    const regions = lang === 'he' ? ['US', 'GB', 'IL', 'JP'] : ['US', 'GB', 'JP'];
    for (const r of regions) {
      const hit = altTitles.find((a) => a?.iso_3166_1 === r && isReadableText(a?.title, lang) && (HAS_LATIN.test(a.title) || (lang === 'he' && HAS_HEB.test(a.title))));
      if (hit) return String(hit.title).trim();
    }
    const anyLatin = altTitles.find((a) => isReadableText(a?.title, 'en') && HAS_LATIN.test(a.title));
    if (anyLatin) return String(anyLatin.title).trim();
  }

  return cleanCjkText(primary, lang) || cleanCjkText(en, 'en');
}

/** Pick a non-CJK credit name from primary + en-US TMDB credit entries. */
export function pickReadablePersonName(
  primary: { name?: string | null; original_name?: string | null } | null | undefined,
  en: { name?: string | null; original_name?: string | null } | null | undefined,
  lang: Lang,
): string | undefined {
  const cands = lang === 'he'
    ? [primary?.name, en?.name, en?.original_name, primary?.original_name]
    : [primary?.name, en?.name, primary?.original_name, en?.original_name];
  for (const c of cands) {
    if (isReadableText(c, lang)) return c.trim();
  }
  for (const c of [en?.name, primary?.name, en?.original_name, primary?.original_name]) {
    const cleaned = cleanCjkText(c, lang);
    if (cleaned) return cleaned;
  }
  return undefined;
}

/** Pick the best readable alias from a TMDB /person/{id} response (prefers Hebrew in he, then clean Latin over Cyrillic/Arabic). */
export function pickPersonAlias(
  person: { name?: string | null; also_known_as?: unknown } | null | undefined,
  lang: Lang,
): string | undefined {
  if (!person) return undefined;
  const aliases = Array.isArray(person.also_known_as)
    ? person.also_known_as.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
    : [];
  if (lang === 'he') {
    if (person.name && HAS_HEB.test(person.name) && isReadableText(person.name, 'he')) return person.name.trim();
    const heAlias = aliases.find((a) => HAS_HEB.test(a) && isReadableText(a, 'he'));
    if (heAlias) return heAlias;
  }
  if (person.name && PURE_LATIN.test(person.name.trim()) && HAS_LATIN.test(person.name)) return person.name.trim();
  const pureLatin = aliases.find((a) => PURE_LATIN.test(a) && HAS_LATIN.test(a));
  if (pureLatin) return pureLatin;
  if (isReadableText(person.name, lang) && HAS_LATIN.test(person.name)) return person.name.trim();
  const latinAlias = aliases.find((a) => isReadableText(a, lang) && HAS_LATIN.test(a));
  if (latinAlias) return latinAlias;
  if (isReadableText(person.name, lang)) return person.name.trim();
  for (const a of [person.name, ...aliases]) {
    const cleaned = cleanCjkText(a, lang);
    if (cleaned) return cleaned;
  }
  return undefined;
}

/** Merge primary and en-US TMDB credit arrays by person id, returning non-CJK names where available. */
export function resolveCreditEntries(
  primaryList: any[] | undefined,
  enList: any[] | undefined,
  lang: Lang,
  limit = 15,
): { id?: number; name?: string; rawName?: string; character?: string; photo?: string }[] {
  const prim = Array.isArray(primaryList) ? primaryList.slice(0, limit) : [];
  const enArr = Array.isArray(enList) ? enList : [];
  const enById = new Map<number, any>();
  for (const e of enArr) {
    if (typeof e?.id === 'number' && !enById.has(e.id)) enById.set(e.id, e);
  }
  return prim.map((c, idx) => {
    const enMatch = (typeof c?.id === 'number' ? enById.get(c.id) : undefined) || enArr[idx];
    const name = pickReadablePersonName(c, enMatch, lang);
    const rawChar = c?.character;
    const enChar = enMatch?.character;
    const character = isReadableText(rawChar, lang)
      ? rawChar.trim()
      : (isReadableText(enChar, 'en') ? enChar.trim() : cleanCjkText(rawChar || enChar, lang));
    return {
      id: typeof c?.id === 'number' ? c.id : undefined,
      name,
      rawName: typeof c?.name === 'string' ? c.name : undefined,
      character,
      photo: img(c?.profile_path || enMatch?.profile_path, 'w185'),
    };
  });
}

/** Filter and deduplicate a list of people names so CJK script is never shown in he/en mode. */
export function sanitizePeopleNames(names: readonly (string | null | undefined)[] | undefined, lang: Lang): string[] {
  if (!names?.length) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const clean = isReadableText(raw, lang) ? raw.trim() : cleanCjkText(raw, lang);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/** Compute Detail page headline, subtitle/original line and search title with zero CJK leakage. */
export function resolveDetailTitles(opts: {
  readableName: string;
  curName: string;
  curOriginalName?: string;
  seasonArtName?: string;
  seasonArtSubtitle?: string;
  seasonEnName?: string | null;
  isSpin: boolean;
  lang: Lang;
}): { title: string; seasonName: string | null; seasonSub: string | null; origLine: string | null; searchTitle: string } {
  const { readableName, curName, curOriginalName, seasonArtName, seasonArtSubtitle, seasonEnName, isSpin, lang } = opts;
  const rawSName = !isSpin && seasonArtName && seasonArtName !== curName ? seasonArtName : null;
  let seasonName: string | null = null;
  if (rawSName) {
    if (isReadableText(rawSName, lang)) seasonName = rawSName.trim();
    else if (isReadableText(seasonEnName, 'en')) seasonName = seasonEnName.trim();
    else seasonName = cleanCjkText(rawSName, lang) || null;
  }

  const baseTitle = isReadableText(readableName, lang)
    ? readableName.trim()
    : (cleanCjkText(readableName, lang) || readableName);
  // the series' real name is always the title; a season's own name ('Purgatorio', 'Stardust Crusaders')
  // is the line under it
  const title = baseTitle;

  const seasonSub = !isSpin
    ? (seasonName || (isReadableText(seasonArtSubtitle, lang) ? seasonArtSubtitle.trim() : null))
    : null;

  let origLine: string | null = null;
  if (
    curOriginalName
    && curOriginalName.trim() !== curName.trim()
    && curOriginalName.trim() !== title.trim()
    && isReadableText(curOriginalName, lang)
  ) {
    origLine = curOriginalName.trim();
  }

  const searchTitle = (curOriginalName && isReadableText(curOriginalName, 'en') ? curOriginalName.trim() : '') || title;
  return { title, seasonName, seasonSub, origLine, searchTitle };
}

const personNameCache = new Map<string, Promise<string | undefined>>();
function tmdbPersonName(key: string, personId: number, lang: Lang): Promise<string | undefined> {
  const k = `${key.slice(-6)}|${lang}|${personId}`;
  if (!personNameCache.has(k)) {
    const p = req(`/person/${personId}`, key, { language: 'en-US' })
      .then((d) => pickPersonAlias(d, lang))
      .catch(() => undefined);
    if (personNameCache.size > 2000) personNameCache.delete(personNameCache.keys().next().value!);
    personNameCache.set(k, p);
  }
  return personNameCache.get(k)!;
}

function markHebrewPoster(url?: string) {
  if (!url) return;
  const key = stripWebp(url);
  if (hePosterUrls.size > 2000) hePosterUrls.delete(hePosterUrls.values().next().value!);
  hePosterUrls.add(key);
}

function markHebrewLogo(url?: string) {
  if (!url) return;
  const key = stripWebp(url);
  if (heLogoUrls.has(key)) return;
  if (heLogoUrls.size > 2000) heLogoUrls.delete(heLogoUrls.values().next().value!);
  enLogoUrls.delete(key);
  heLogoUrls.add(key);
  persistLogoLanguages();
}

function markEnglishLogo(url?: string) {
  if (!url) return;
  const key = stripWebp(url);
  if (enLogoUrls.has(key)) return;
  if (enLogoUrls.size > 2000) enLogoUrls.delete(enLogoUrls.values().next().value!);
  heLogoUrls.delete(key);
  enLogoUrls.add(key);
  persistLogoLanguages();
}

/** True when a URL points at TMDB's image host (directly or via the wsrv.nl proxy). */
export function isTmdbImageUrl(url?: string | null): boolean {
  return !!url && /(?:^|\/\/|url=)image\.tmdb\.org\//i.test(url);
}

/** True when TMDB explicitly tagged this poster URL with Hebrew (iso_639_1 = he/iw). */
export function isHebrewPosterUrl(url?: string | null): boolean {
  return !!url && hePosterUrls.has(stripWebp(url));
}

/** True when pickLogo verified this TMDB logo as Hebrew (iso_639_1 = he/iw). */
export function isHebrewLogoUrl(url?: string | null): boolean {
  return !!url && heLogoUrls.has(stripWebp(url));
}

/** True when pickLogo verified this TMDB logo as English (iso_639_1 = en). */
export function isEnglishLogoUrl(url?: string | null): boolean {
  return !!url && enLogoUrls.has(stripWebp(url));
}

function isHeIso(iso: unknown): boolean {
  return typeof iso === 'string' && HE_LANGS.has(iso.toLowerCase());
}

/**
 * Choose which logo URL (if any) to display for a title.
 * Only official TMDB logos are allowed (Hebrew in he, English in en) — never metahub/Cinemeta/TVmaze/addon
 * or generated logos. Callers render clean plain-text title typography when this returns undefined.
 */
export function selectDisplayLogo(opts: {
  lang: Lang;
  hasTmdbKey: boolean;
  metaLogo?: string;
  itemLogo?: string;
  failed?: Record<string, true>;
}): string | undefined {
  const { lang, metaLogo, itemLogo, failed } = opts;
  const okTmdb = (u?: string) => (u && isTmdbImageUrl(u) && !failed?.[u] ? u : undefined);
  const m = okTmdb(metaLogo);
  const it = okTmdb(itemLogo);
  if (lang === 'he') {
    if (m && (isHebrewLogoUrl(m))) return m;
    if (it && isHebrewLogoUrl(it)) return it;
    return undefined;
  }
  // Fresh English metadata is supplied by the language-keyed API; saved item logos require a verified tag.
  if (m && !isHebrewLogoUrl(m)) return m;
  if (it && isEnglishLogoUrl(it)) return it;
  return undefined;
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
    released: date.slice(0, 10) || undefined,
    description: r.overview || undefined,
    genres: [...new Set(genres as string[])],
    tmdbRating: r.vote_average ? Math.round(r.vote_average * 10) / 10 : undefined,
    votes: typeof r.vote_count === 'number' ? r.vote_count : undefined,
    votesSource: typeof r.vote_count === 'number' ? 'tmdb' : undefined,
    originalLanguage: r.original_language || undefined,
    anime,
    popularity: r.popularity,
    country: (r.origin_country || []).join(', ') || undefined,
  };
}

export type TmdbList = 'trending' | 'popular' | 'top' | 'new' | 'genre' | 'anime';

// Indian regional cinema: TMDB ranks many of these near the top on a few hundred local votes.
// Only the ones that became hits abroad (2000+ votes, e.g. RRR) stay in the general rows.
const REGIONAL_LANGS = new Set(['hi', 'ta', 'te', 'ml', 'kn', 'mr', 'bn', 'pa', 'gu', 'or', 'as', 'ur']);
export function isNicheRegional(r: { original_language?: string; vote_count?: number }): boolean {
  return !!r.original_language && REGIONAL_LANGS.has(r.original_language) && Number(r.vote_count || 0) < 2000;
}

export async function tmdbList(key: string, lang: Lang, type: Kind, list: TmdbList, opts: { genre?: string; page?: number } = {}): Promise<Item[]> {
  const language = tmdbLang(lang);
  const t = tv(type);
  const page = opts.page || 1;
  let j: any;
  if (list === 'trending') j = await req(`/trending/${t}/week`, key, { language, page });
  // TMDB's raw 'popular' / 'now playing' lists are flooded with regional releases that have a few
  // dozen votes; ask for titles enough people have actually rated instead.
  else if (list === 'popular') j = await req(`/discover/${t}`, key, { language, page, sort_by: 'popularity.desc', 'vote_count.gte': type === 'movie' ? 300 : 400, ...(type === 'series' ? { without_genres: DAILY_TV_GENRES } : {}) });
  // "best of all time" needs many votes: a film rated 9 by a few dozen people is not among them
  else if (list === 'top') j = await req(`/discover/${t}`, key, { language, page, sort_by: 'vote_average.desc', 'vote_count.gte': type === 'movie' ? 3000 : 800 });
  else if (list === 'new') {
    const day = (d: number) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
    j = await req(`/discover/${t}`, key, type === 'movie'
      ? { language, page, sort_by: 'popularity.desc', 'primary_release_date.gte': day(150), 'primary_release_date.lte': day(0), 'vote_count.gte': 60 }
      : { language, page, sort_by: 'popularity.desc', 'first_air_date.gte': day(240), 'first_air_date.lte': day(0), 'vote_count.gte': 25 });
  }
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
  const items = (j.results || [])
    .filter((r: any) => r.poster_path && !isNicheRegional(r) && !isNicheLocal(r))
    .map((r: any) => fromTmdb(r, type));
  if (lang === 'he' && items.some((it: Item) => hasCjk(it.name))) {
    const enItems = await tmdbList(key, 'en', type, list, opts).catch(() => [] as Item[]);
    const enById = new Map(enItems.map((it) => [it.tmdbId, it]));
    return items.map((it: Item) => {
      const en = it.tmdbId ? enById.get(it.tmdbId) : undefined;
      const name = hasCjk(it.name) && en && isReadableText(en.name, 'en') ? en.name : it.name;
      const originalName = hasCjk(it.originalName) && en && isReadableText(en.name, 'en') ? en.name : it.originalName;
      return name !== it.name || originalName !== it.originalName ? { ...it, name, originalName } : it;
    });
  }
  return items;
}

const seasonAlias = new Map<string, { tmdbId: number; season: number }>();
export function getTmdbSeasonAlias(imdbId: string | undefined) {
  return imdbId ? seasonAlias.get(imdbId) : undefined;
}

function tmdbResultScore(r: any): number {
  if (!r) return -1;
  let s = 0;
  if (r.poster_path) s += 4;
  if (r.backdrop_path) s += 3;
  if (r.overview) s += 2;
  if (r.release_date || r.first_air_date) s += 2;
  if ((r.vote_count || 0) > 0) s += 4;
  if ((r.popularity || 0) > 1) s += 3;
  return s;
}

function bestOf(list: any[] | undefined): any {
  if (!Array.isArray(list) || !list.length) return undefined;
  let best = list[0];
  let bestScore = tmdbResultScore(best);
  for (let i = 1; i < list.length; i++) {
    const sc = tmdbResultScore(list[i]);
    if (sc > bestScore || (sc === bestScore && (list[i]?.vote_count || 0) > (best?.vote_count || 0))) {
      best = list[i];
      bestScore = sc;
    }
  }
  return best;
}

/**
 * Pick the real title when TMDB /find returns both movie_results and tv_results for an IMDb id
 * (e.g. tt8014982 "The Body" has an empty stub movie alongside the real 2026 series).
 */
export function pickFindResult(j: any, preferredType?: Kind): { raw: any; type: Kind } | null {
  const movie = bestOf(j?.movie_results);
  const tvHit = bestOf(j?.tv_results);
  if (movie && !tvHit) return { raw: movie, type: 'movie' };
  if (tvHit && !movie) return { raw: tvHit, type: 'series' };
  if (!movie && !tvHit) return null;

  const mScore = tmdbResultScore(movie);
  const tScore = tmdbResultScore(tvHit);
  if (preferredType === 'series' && (tScore > 0 || mScore === 0)) return { raw: tvHit, type: 'series' };
  if (preferredType === 'movie' && (mScore > 0 || tScore === 0)) return { raw: movie, type: 'movie' };
  if (tScore !== mScore) return tScore > mScore ? { raw: tvHit, type: 'series' } : { raw: movie, type: 'movie' };
  if ((tvHit.vote_count || 0) !== (movie.vote_count || 0)) {
    return (tvHit.vote_count || 0) > (movie.vote_count || 0) ? { raw: tvHit, type: 'series' } : { raw: movie, type: 'movie' };
  }
  if ((tvHit.popularity || 0) > (movie.popularity || 0)) return { raw: tvHit, type: 'series' };
  return { raw: movie, type: 'movie' };
}

const IMDB_TMDB_KEY = 'ac-imdb-tmdb-v1';
const imdbTmdbMap = new Map<string, string>();
let imdbTmdbLoaded = false;
function loadImdbTmdbMap() {
  if (imdbTmdbLoaded) return;
  imdbTmdbLoaded = true;
  try {
    const raw = JSON.parse(localStorage.getItem(IMDB_TMDB_KEY) || '{}');
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (/^tt\d+$/.test(k) && typeof v === 'string' && /^tmdb:(movie|series):\d+$/.test(v)) imdbTmdbMap.set(k, v);
      }
    }
  } catch { /* storage unavailable */ }
}
export function rememberImdbTmdb(imdbId: string | undefined, type: Kind, tmdbId: number | undefined) {
  if (!imdbId || !/^tt\d+$/.test(imdbId) || !tmdbId) return;
  loadImdbTmdbMap();
  const val = `tmdb:${type}:${tmdbId}`;
  if (imdbTmdbMap.get(imdbId) === val) return;
  if (imdbTmdbMap.size >= 800) imdbTmdbMap.delete(imdbTmdbMap.keys().next().value!);
  imdbTmdbMap.set(imdbId, val);
  idleSave(IMDB_TMDB_KEY, () => JSON.stringify(Object.fromEntries(imdbTmdbMap)));
}
/** Learned IMDb -> 'tmdb:type:id' pairs, used to match IMDb-only history against TMDB recommendations. */
export function peekImdbTmdbMap(): ReadonlyMap<string, string> {
  loadImdbTmdbMap();
  return imdbTmdbMap;
}

export async function tmdbFindImdb(key: string, lang: Lang, imdbId: string, preferredType?: Kind): Promise<Item | null> {
  const j = await req(`/find/${imdbId}`, key, { external_source: 'imdb_id', language: tmdbLang(lang) }, 24 * 3600);
  const hit = pickFindResult(j, preferredType);
  if (hit) {
    rememberImdbTmdb(imdbId, hit.type, hit.raw.id);
    return { ...fromTmdb(hit.raw, hit.type), imdbId };
  }
  const s = j.tv_season_results?.[0];
  if (s?.show_id) {
    if (typeof s.season_number === 'number') seasonAlias.set(imdbId, { tmdbId: s.show_id, season: s.season_number });
    rememberImdbTmdb(imdbId, 'series', s.show_id);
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

/** Resolves the TMDB id + kind of a saved/history item, hitting the local IMDb->TMDB cache before TMDB /find. */
export async function resolveItemTmdbId(
  key: string,
  lang: Lang,
  item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>,
): Promise<{ tmdbId: number; type: Kind } | null> {
  if (item.tmdbId) return { tmdbId: item.tmdbId, type: item.type };
  const m = /^tmdb:(movie|series):(\d+)$/.exec(item.id);
  if (m) return { tmdbId: Number(m[2]), type: m[1] as Kind };
  const imdb = item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  if (!imdb) return null;
  loadImdbTmdbMap();
  const cached = imdbTmdbMap.get(imdb);
  if (cached) {
    const cm = /^tmdb:(movie|series):(\d+)$/.exec(cached);
    if (cm) return { tmdbId: Number(cm[2]), type: cm[1] as Kind };
  }
  const found = await tmdbFindImdb(key, lang, imdb, item.type).catch(() => null);
  return found?.tmdbId ? { tmdbId: found.tmdbId, type: found.type } : null;
}

export function pickLogo(logos: any[] | undefined, lang: Lang): string | undefined {
  if (!logos?.length) return undefined;
  const usable = logos.filter((x) => x?.file_path);
  if (!usable.length) return undefined;
  const pickFrom = (matches: any[]) => {
    const hit = matches.find((x) => !/\.svg$/i.test(String(x.file_path))) || matches[0];
    if (!hit) return undefined;
    const size = /\.svg$/i.test(String(hit.file_path)) ? 'original' : 'w500';
    return img(hit.file_path, size);
  };
  // Strictly official TMDB logos in the active language (Hebrew in he, English in en); else plain text typography.
  if (lang === 'he') {
    const he = pickFrom(usable.filter((x) => isHeIso(x.iso_639_1)));
    if (he) markHebrewLogo(he);
    return he;
  }
  const en = pickFrom(usable.filter((x) => typeof x.iso_639_1 === 'string' && x.iso_639_1.toLowerCase() === 'en'));
  if (en) markEnglishLogo(en);
  return en;
}

// ---------- digital release (streaming films are out on day one) ----------
/** Earliest digital release (TMDB type 4) on or before today, across all countries. */
export function earliestDigital(results: any[] | undefined, today = new Date().toISOString().slice(0, 10)): string | undefined {
  let out: string | undefined;
  for (const c of results || []) for (const x of c?.release_dates || []) {
    const day = String(x?.release_date || '').slice(0, 10);
    if ((x?.type === 4 || x?.type === 5) && /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= today && (!out || day < out)) out = day;
  }
  return out;
}
/** One stray listing (a Canadian channel 'streaming' a film in its first week in cinemas) is a mistake in the data:
 *  a film that really is out at home is offered in several countries at once. */
const HOME_COUNTRIES = 3;
/** TMDB often has no digital date for weeks while shops already rent the film: that is a real copy too ('buy' alone can be a pre-order). */
export function digitalEvidence(releaseDates: any[] | undefined, providers: any, released?: string, today = new Date().toISOString().slice(0, 10)): string | undefined {
  const dated = earliestDigital(releaseDates, today);
  if (dated) return dated;
  if (!released || released > today) return undefined;
  const homes = Object.values(providers?.results || {}) as any[];
  return homes.filter((c) => c?.rent?.length || c?.flatrate?.length || c?.free?.length || c?.ads?.length).length >= HOME_COUNTRIES ? today : undefined;
}
const DIGITAL_KEY = 'ac-digital-v3'; // v3: answers taken from a single stray listing are asked again
const DIGITAL_TTL = 12 * 3600e3;
type DigitalStore = Record<string, { d: string | null; at: number }>;
let digitalMem: DigitalStore | null = null; // every poster asks on every draw: parse it once
function digitalStore(): DigitalStore {
  if (!digitalMem) {
    try { digitalMem = (JSON.parse(localStorage.getItem(DIGITAL_KEY) || '{}') || {}) as DigitalStore; } catch { digitalMem = {}; }
  }
  return digitalMem;
}
export function rememberDigital(tmdbId: number, date: string | undefined) {
  try {
    const s = digitalStore();
    s[tmdbId] = { d: date || null, at: Date.now() };
    const keys = Object.keys(s);
    if (keys.length > 400) for (const k of keys.sort((a, b) => s[a].at - s[b].at).slice(0, keys.length - 400)) delete s[k];
    idleSave(DIGITAL_KEY, () => JSON.stringify(digitalStore()));
  } catch { /* storage unavailable */ }
}
/** true/false when known (checked in the last 12h, or already out), undefined when it needs a look. */
export function peekDigitalOut(tmdbId: number): boolean | undefined {
  const e = digitalStore()[tmdbId];
  if (!e) return undefined;
  if (e.d) return true; // once out digitally, stays out
  return Date.now() - e.at < DIGITAL_TTL ? false : undefined;
}
const digitalInFlight = new Map<number, Promise<boolean>>();
export function fetchDigitalOut(key: string, tmdbId: number): Promise<boolean> {
  const known = peekDigitalOut(tmdbId);
  if (known !== undefined) return Promise.resolve(known);
  if (!digitalInFlight.has(tmdbId)) {
    digitalInFlight.set(tmdbId, req(`/movie/${tmdbId}`, key, { append_to_response: 'release_dates,watch/providers' }).then((j: any) => {
      const d = digitalEvidence(j?.release_dates?.results, j?.['watch/providers'], j?.release_date);
      rememberDigital(tmdbId, d);
      return !!d;
    }).catch(() => false).finally(() => digitalInFlight.delete(tmdbId)));
  }
  return digitalInFlight.get(tmdbId)!;
}

export async function tmdbMeta(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Meta> {
  const language = tmdbLang(lang);
  const t = tv(type);
  const d = await req(`/${t}/${tmdbId}`, key, {
    language,
    append_to_response: `external_ids,credits,videos,images,recommendations,${type === 'movie' ? 'release_dates,watch/providers' : 'content_ratings'}`,
    include_image_language: lang === 'he' ? 'he,en,null' : 'en,null',
    include_video_language: lang === 'he' ? 'he,en' : 'en',
  });
  const base = fromTmdb(d, type);
  // poster_path follows TMDB's own default (often the Japanese poster for anime); the image list is
  // already limited to he/en/textless, so pick from it: Hebrew, then English, then textless.
  base.poster = pickPoster(d.images?.posters, lang, 'w342') || base.poster;
  const imdbId: string | undefined = d.external_ids?.imdb_id || d.imdb_id || undefined;
  rememberImdbTmdb(imdbId, type, tmdbId);
  const rawCast: any[] = (d.credits?.cast || []).slice(0, 15);
  const rawDir: any[] = type === 'movie'
    ? (d.credits?.crew || []).filter((c: any) => c.job === 'Director')
    : (d.created_by || []);
  const rawSeasons: any[] = type === 'series' && Array.isArray(d.seasons) ? d.seasons : [];

  const needsEnFallback =
    hasCjk(base.name)
    || hasCjk(base.originalName)
    || hasCjk(d.overview)
    || hasCjk(d.tagline)
    || rawCast.some((c) => hasCjk(c?.name) || hasCjk(c?.character))
    || rawDir.some((c) => hasCjk(c?.name))
    || rawSeasons.some((s) => hasCjk(s?.name) || hasCjk(s?.overview));

  let en: any = null;
  if (needsEnFallback) {
    if (lang === 'he') {
      en = await req(`/${t}/${tmdbId}`, key, {
        language: 'en-US',
        append_to_response: 'credits,alternative_titles,translations',
      }).catch(() => null);
    } else if (hasCjk(base.name) || hasCjk(base.originalName)) {
      en = await req(`/${t}/${tmdbId}`, key, {
        language: 'en-US',
        append_to_response: 'alternative_titles,translations',
      }).catch(() => null);
    }
  }

  const resolvedTitle = pickReadableTitle({
    primary: base.name,
    en: en?.title || en?.name,
    translations: en?.translations?.translations,
    altTitles: en?.alternative_titles?.titles || en?.alternative_titles?.results,
    lang,
  });
  if (resolvedTitle) base.name = resolvedTitle;

  if (hasCjk(base.originalName)) {
    const enTitle = pickReadableTitle({
      primary: en?.title || en?.name,
      translations: en?.translations?.translations,
      altTitles: en?.alternative_titles?.titles || en?.alternative_titles?.results,
      lang: 'en',
    });
    base.originalName = enTitle || cleanCjkText(base.originalName, 'en') || undefined;
  }

  if (hasCjk(base.description)) {
    base.description = isReadableText(en?.overview, lang) ? en.overview.trim() : undefined;
  }

  const enCast: any[] | undefined = en?.credits?.cast;
  const enDir: any[] | undefined = type === 'movie'
    ? (en?.credits?.crew || []).filter((c: any) => c.job === 'Director')
    : en?.created_by;

  const castEntries = resolveCreditEntries(rawCast, enCast, lang, 15);
  const dirEntries = resolveCreditEntries(rawDir, enDir, lang, 8);

  // If any displayed cast/director still has a CJK-only name on TMDB credits, look up their TMDB person aliases
  const unresolvedIds = [...new Set([
    ...dirEntries.slice(0, 4).filter((c) => !c.name && c.id).map((c) => c.id!),
    ...castEntries.slice(0, 8).filter((c) => !c.name && c.id).map((c) => c.id!),
  ])];
  if (unresolvedIds.length) {
    const lookedUp = await Promise.all(unresolvedIds.map(async (pid) => [pid, await tmdbPersonName(key, pid, lang)] as const));
    const aliasMap = new Map(lookedUp);
    for (const c of dirEntries) if (!c.name && c.id) c.name = aliasMap.get(c.id);
    for (const c of castEntries) if (!c.name && c.id) c.name = aliasMap.get(c.id);
  }

  const castFull: CastMember[] = castEntries
    .filter((c): c is typeof c & { name: string } => Boolean(c.name))
    .map((c) => ({ name: c.name, character: c.character, photo: c.photo }));
  const director = sanitizePeopleNames(dirEntries.map((c) => c.name), lang);

  // Fetch English even when a Hebrew trailer exists: it may be region-blocked.
  const enVideos = lang === 'he'
    ? await req(`/${t}/${tmdbId}/videos`, key, { language: 'en-US' }).catch(() => null)
    : null;
  const trailers = rankTrailerVideos([...(d.videos?.results || []), ...(enVideos?.results || [])], lang);
  const runtime = type === 'movie' ? (d.runtime ? `${d.runtime} min` : undefined) : (d.episode_run_time?.[0] ? `${d.episode_run_time[0]} min` : undefined);
  const seasons = type === 'series'
    ? (d.seasons || []).map((s: any) => s.season_number).filter((n: number) => n > 0).concat((d.seasons || []).some((s: any) => s.season_number === 0) ? [0] : [])
    : undefined;
  const enSeasonsByNum = new Map<number, any>(
    Array.isArray(en?.seasons) ? en.seasons.map((s: any) => [s.season_number, s]) : [],
  );
  const seasonMetas: Record<number, SeasonMeta> | undefined = type === 'series' && Array.isArray(d.seasons)
    ? Object.fromEntries(
        d.seasons
          .filter((s: any) => typeof s?.season_number === 'number')
          .map((s: any) => {
            const enS = enSeasonsByNum.get(s.season_number);
            const sName = isReadableText(s.name, lang)
              ? s.name.trim()
              : (isReadableText(enS?.name, 'en') ? enS.name.trim() : cleanCjkText(s.name, lang));
            const sOver = isReadableText(s.overview, lang)
              ? s.overview.trim()
              : (isReadableText(enS?.overview, 'en') ? enS.overview.trim() : undefined);
            return [
              s.season_number,
              {
                season: s.season_number,
                name: sName || undefined,
                poster: img(s.poster_path, 'w780'),
                overview: sOver || undefined,
                year: s.air_date ? String(s.air_date).slice(0, 4) || undefined : undefined,
              } satisfies SeasonMeta,
            ];
          }),
      )
    : undefined;
  let certification: string | undefined;
  let digitalDate: string | undefined;
  if (type === 'movie') {
    // a streaming film (Netflix...) is out digitally from day one: its earliest digital release date
    digitalDate = digitalEvidence(d.release_dates?.results, d['watch/providers'], d.release_date);
    rememberDigital(tmdbId, digitalDate);
    const us = (d.release_dates?.results || []).find((r: any) => r.iso_3166_1 === 'US');
    certification = us?.release_dates?.find((x: any) => x.certification)?.certification;
  } else {
    certification = (d.content_ratings?.results || []).find((r: any) => r.iso_3166_1 === 'US')?.rating;
  }
  // a poster in the chosen language when TMDB has one
  let poster = base.poster;
  const posters: any[] = d.images?.posters || [];
  const hePosterHit = lang === 'he' ? posters.find((p) => p?.file_path && isHeIso(p.iso_639_1)) : undefined;
  const enPosterHit = lang !== 'he' ? posters.find((p) => p?.file_path && p.iso_639_1 === 'en') : undefined;
  if (hePosterHit) {
    poster = img(hePosterHit.file_path, 'w500');
    markHebrewPoster(poster);
  } else if (enPosterHit) {
    poster = img(enPosterHit.file_path, 'w500');
  }
  if (!poster) poster = pickPoster(posters, lang, 'w500');
  const background = img(d.backdrop_path, 'original') || base.background || pickSeasonBackdrop(d.images?.backdrops, lang);
  const tagline = isReadableText(d.tagline, lang)
    ? d.tagline.trim()
    : (isReadableText(en?.tagline, 'en') ? en.tagline.trim() : undefined);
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
    tagline,
    certification,
    releaseDate: (type === 'movie' ? d.release_date : d.first_air_date) || undefined,
    digitalDate,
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

export function pickPoster(posters: any[] | undefined, lang: Lang, size = 'w500'): string | undefined {
  if (!posters?.length) return undefined;
  if (lang === 'he') {
    const he = posters.find((x) => x?.file_path && isHeIso(x.iso_639_1));
    if (he) {
      const url = img(he.file_path, size);
      markHebrewPoster(url);
      return url;
    }
  }
  for (const l of ['en', null] as const) {
    const hit = posters.find((x) => (x.iso_639_1 ?? null) === l && x.file_path);
    if (hit) return img(hit.file_path, size);
  }
  const first = posters.find((x) => x?.file_path);
  return first ? img(first.file_path, size) : undefined;
}

function pickSeasonPoster(posters: any[] | undefined, lang: Lang): string | undefined {
  return pickPoster(posters, lang, 'w780');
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

export async function tmdbSeasonVideos(key: string, lang: Lang, tmdbId: number, season: number): Promise<string[]> {
  const j = await req(`/tv/${tmdbId}/season/${season}/videos`, key, {
    language: tmdbLang(lang),
    include_video_language: lang === 'he' ? 'he,en' : 'en',
  });
  const en = lang === 'he'
    ? await req(`/tv/${tmdbId}/season/${season}/videos`, key, { language: 'en-US' }).catch(() => null)
    : null;
  return rankTrailerVideos([...(j?.results || []), ...(en?.results || [])], lang, true);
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
      (e) => !e?.name || isGenericEpisodeTitle(e.name) || !HAS_HEB.test(e.name) || !e.overview || hasCjk(e.overview) || !e.still_path,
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
      const picked = pickEpisodeTitle({ tmdbHe: heTitle, tmdbEn: enTitle, lang });
      const title = hasCjk(picked) ? (cleanCjkText(picked, lang) || '') : picked;
      const overview = (isReadableText(he?.overview, lang) ? he.overview.trim() : undefined)
        || (isReadableText(en?.overview, 'en') ? en.overview.trim() : undefined);
      return {
        id: `${imdbId}:${season}:${num}`,
        season,
        episode: num,
        title,
        heTitle: hasCjk(heTitle) ? undefined : heTitle,
        enTitle: hasCjk(enTitle) ? cleanCjkText(enTitle, 'en') : enTitle,
        overview,
        thumbnail: img(he?.still_path || en?.still_path, 'w500'),
        released: he?.air_date || en?.air_date || undefined,
      };
    });
}

export async function tmdbSeason(key: string, lang: Lang, tmdbId: number, season: number, imdbId: string): Promise<Episode[]> {
  return tmdbSeasonDetailed(key, lang, tmdbId, season, imdbId);
}

const suggestCache = new Map<string, Promise<Item[]>>();

function mapTmdbSearchResult(r: any, englishName: Map<string, string>): Item {
  const it = fromTmdb(r, r.media_type === 'tv' ? 'series' : 'movie');
  const en = r.english || englishName.get(r.media_type + r.id);
  if (en && isReadableText(en, 'en')) {
    if (hasCjk(it.name)) it.name = en;
    if (hasCjk(it.originalName)) it.originalName = en;
    return { ...it, searchName: en };
  }
  if (hasCjk(it.name)) {
    const clean = cleanCjkText(it.name, 'en');
    if (clean) it.name = clean;
  }
  return it;
}

/** Fast, cached TMDB autocomplete search (no per-item detail lookups) for as-you-type suggestions. */
export function tmdbSuggest(key: string, lang: Lang, q: string): Promise<Item[]> {
  const trimmed = q.trim();
  if (!key || trimmed.length < 2) return Promise.resolve([]);
  const cacheKey = `${key.slice(-6)}|${lang}|${trimmed.toLowerCase()}`;
  const hit = suggestCache.get(cacheKey);
  if (hit) return hit;

  const page = (language: string) => req('/search/multi', key, { query: trimmed, language, include_adult: 'false' })
    .then((j: any) => (j.results || []).filter((r: any) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path))
    .catch(() => [] as any[]);

  const latin = lang === 'he' && /[a-z]/i.test(trimmed) && !/[֐-׿]/.test(trimmed);
  const p = Promise.all([page(tmdbLang(lang)), latin ? page('en-US') : Promise.resolve([] as any[])])
    .then(([local, english]) => {
      const seen = new Set(local.map((r: any) => r.media_type + r.id));
      const extra = english.filter((r: any) => !seen.has(r.media_type + r.id));
      const englishName = new Map<string, string>(english.map((r: any) => [r.media_type + r.id, r.title || r.name]));
      return [...local, ...extra].map((r: any) => mapTmdbSearchResult(r, englishName));
    })
    .catch(() => {
      suggestCache.delete(cacheKey);
      return [] as Item[];
    });

  if (suggestCache.size > 80) suggestCache.delete(suggestCache.keys().next().value!);
  suggestCache.set(cacheKey, p);
  return p;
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
  // Localize the most popular English-only hits first so famous titles always get their Hebrew names.
  const extra = english
    .filter((r: any) => !seen.has(r.media_type + r.id))
    .sort((a: any, b: any) => ((b.popularity || 0) + Math.log10((b.vote_count || 0) + 1) * 10) - ((a.popularity || 0) + Math.log10((a.vote_count || 0) + 1) * 10));
  const named = await Promise.all(extra.slice(0, 8).map(async (r: any) => {
    const t = r.media_type === 'tv' ? 'tv' : 'movie';
    const he = await req(`/${t}/${r.id}`, key, { language: 'he-IL' }).catch(() => null);
    const name = t === 'tv' ? he?.name : he?.title;
    return name && /[֐-׿]/.test(name) ? { ...r, title: r.title && name, name: r.name && name, overview: he.overview || r.overview, english: r.title || r.name } : r;
  }));
  // the English name stays as the search name, so the title still ranks for what was typed ("טפיל" for "parasyte")
  const englishName = new Map<string, string>(english.map((r: any) => [r.media_type + r.id, r.title || r.name]));
  return [...local, ...named, ...extra.slice(8)].map((r: any) => mapTmdbSearchResult(r, englishName));
}

const seedListCache = new Map<string, Promise<Item[]>>();

function fetchTmdbSeedList(
  endpoint: 'recommendations' | 'similar',
  key: string,
  lang: Lang,
  type: Kind,
  tmdbId: number,
): Promise<Item[]> {
  const cacheKey = `${endpoint}|${key.slice(-6)}|${lang}|${type}|${tmdbId}`;
  const hit = seedListCache.get(cacheKey);
  if (hit) return hit;
  const p = (async () => {
    const j = await req(`/${tv(type)}/${tmdbId}/${endpoint}`, key, { language: tmdbLang(lang) }, 24 * 3600);
    const items = (j.results || [])
      .filter((r: any) => r.poster_path && !isNicheRegional(r) && !isNicheLocal(r))
      .map((r: any) => fromTmdb(r, type));
    if (lang === 'he' && items.some((it: Item) => hasCjk(it.name))) {
      const enItems = await fetchTmdbSeedList(endpoint, key, 'en', type, tmdbId).catch(() => [] as Item[]);
      const enById = new Map(enItems.map((it) => [it.tmdbId, it]));
      return items.map((it: Item) => {
        const en = it.tmdbId ? enById.get(it.tmdbId) : undefined;
        const name = hasCjk(it.name) && en && isReadableText(en.name, 'en') ? en.name : it.name;
        const originalName = hasCjk(it.originalName) && en && isReadableText(en.name, 'en') ? en.name : it.originalName;
        return name !== it.name || originalName !== it.originalName ? { ...it, name, originalName } : it;
      });
    }
    return items;
  })();
  p.catch(() => seedListCache.delete(cacheKey));
  if (seedListCache.size >= 240) seedListCache.delete(seedListCache.keys().next().value!);
  seedListCache.set(cacheKey, p);
  return p;
}

export function tmdbRecommendations(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Item[]> {
  return fetchTmdbSeedList('recommendations', key, lang, type, tmdbId);
}

export function tmdbSimilar(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Item[]> {
  return fetchTmdbSeedList('similar', key, lang, type, tmdbId);
}

/** A light localized copy of an item (name + poster) for history/list cards. */
export async function tmdbLocalize(key: string, lang: Lang, type: Kind, tmdbId: number): Promise<Partial<Item>> {
  const d = await req(`/${tv(type)}/${tmdbId}`, key, { language: tmdbLang(lang) });
  let name: string | undefined = d.title || d.name;
  let description: string | undefined = isReadableText(d.overview, lang) ? d.overview : undefined;
  if (hasCjk(name) || hasCjk(d.overview)) {
    const en = await req(`/${tv(type)}/${tmdbId}`, key, {
      language: 'en-US',
      append_to_response: 'alternative_titles,translations',
    }).catch(() => null);
    name = pickReadableTitle({
      primary: name,
      en: en?.title || en?.name,
      translations: en?.translations?.translations,
      altTitles: en?.alternative_titles?.titles || en?.alternative_titles?.results,
      lang,
    }) || name;
    if (!description && isReadableText(en?.overview, 'en')) description = en.overview.trim();
  }
  return { name, poster: img(d.poster_path, 'w342'), background: img(d.backdrop_path, 'w1280'), description };
}

// ---------- Hebrew poster + title lookup for non-TMDB cards (Discover / Spotlight / Addons / My List) ----------
export interface TmdbHeCard {
  poster?: string;
  name?: string;
}

const heCardResolved = new Map<string, TmdbHeCard | null>();
const heCardInflight = new Map<string, Promise<TmdbHeCard | null>>();
const HE_CARD_MAX_CONCURRENCY = 6;
let heCardActive = 0;
const heCardQueue: (() => void)[] = [];

function runHeCardQueued<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      heCardActive++;
      fn().then(resolve, reject).finally(() => {
        heCardActive--;
        const next = heCardQueue.shift();
        if (next) next();
      });
    };
    if (heCardActive < HE_CARD_MAX_CONCURRENCY) start();
    else heCardQueue.push(start);
  });
}

function heCardKey(key: string, item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>): string | null {
  const imdbId = item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  if (imdbId) return `${key.slice(-6)}|${item.type}|${imdbId}`;
  if (item.tmdbId) return `${key.slice(-6)}|${item.type}|tmdb:${item.tmdbId}`;
  return null;
}

export function peekHebrewCard(key: string, item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>): TmdbHeCard | null | undefined {
  if (!key) return undefined;
  const k = heCardKey(key, item);
  return k ? heCardResolved.get(k) : undefined;
}

/**
 * Looks up TMDB's Hebrew poster (and Hebrew title) for a card item in a single cached request.
 * TMDB returns the he-IL poster_path whenever a Hebrew poster exists.
 */
export function tmdbHebrewCard(key: string, item: Pick<Item, 'id' | 'type' | 'imdbId' | 'tmdbId'>): Promise<TmdbHeCard | null> {
  if (!key) return Promise.resolve(null);
  const k = heCardKey(key, item);
  if (!k) return Promise.resolve(null);
  if (heCardResolved.has(k)) return Promise.resolve(heCardResolved.get(k)!);
  const existing = heCardInflight.get(k);
  if (existing) return existing;

  const imdbId = item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  const p = runHeCardQueued<TmdbHeCard | null>(async () => {
    try {
      const hit = imdbId
        ? await tmdbFindImdb(key, 'he', imdbId, item.type)
        : item.tmdbId
          ? await tmdbLocalize(key, 'he', item.type, item.tmdbId)
          : null;
      const res: TmdbHeCard | null = hit && (hit.poster || hit.name)
        ? { poster: hit.poster, name: hit.name }
        : null;
      if (heCardResolved.size > 1500) heCardResolved.delete(heCardResolved.keys().next().value!);
      heCardResolved.set(k, res);
      return res;
    } catch {
      return null;
    } finally {
      heCardInflight.delete(k);
    }
  });
  heCardInflight.set(k, p);
  return p;
}
