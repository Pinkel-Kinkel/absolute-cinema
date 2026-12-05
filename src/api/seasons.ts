// Per-season name, description and poster (anthologies, seasons that are separate stories).
import type { Lang } from '../types';

export interface SeasonInfo { he: string | null; en: string | null; heText?: string | null; enText?: string | null; image?: string | null; year?: string | null }
export type Seasons = Record<number, SeasonInfo>;

const cache = new Map<string, Promise<Seasons>>();
const resolved = new Map<string, Seasons>();
export function peekSeasons(imdb: string): Seasons | undefined { return resolved.get(imdb); }
export function getSeasons(imdb: string): Promise<Seasons> {
  if (!cache.has(imdb)) {
    const p = import('./backendClient')
      .then(({ api }) => api(`/api/seasons?imdb=${imdb}`))
      .then((r) => r.json())
      .then((j) => (j.error ? Promise.reject(j.error) : j))
      .then((s: Seasons) => { resolved.set(imdb, s); return s; });
    cache.set(imdb, p);
    p.catch(() => setTimeout(() => cache.delete(imdb), 60000));
  }
  return cache.get(imdb)!;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

const EN_UNIT = '(?:season|series|part|stage|cour|vol\\.?|volume|batch|cycle|phase|round)';
const HE_UNIT = '(?:עונה|העונה|חלק|שלב)';
const NUM_OR_RANGE = '\\d+(?:\\s*[-–—/&]\\s*\\d+)?';
const ROMAN = '(?:i{1,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xv|xvi{0,3}|xix|xx)';
const EN_ORD = '(?:\\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|final|last)';
const EN_ORD_RANGE = `${EN_ORD}(?:\\s*[-–—/&]\\s*${EN_ORD})?`;
const HE_ORD = '(?:\\d+(?:\\s*[-–—/]\\s*\\d+)?|ראשונה|שנייה|שניה|שלישית|רביעית|חמישית|שישית|שביעית|שמינית|תשיעית|עשירית|אחרונה|האחרונה|ראשון|שני|שלישי|רביעי|חמישי|אחרון|האחרון)';

const UNIT_ATOM = `(?:` +
  `(?:the\\s+)?${EN_UNIT}\\s+(?:${NUM_OR_RANGE}|${ROMAN}|${EN_ORD_RANGE})` +
  `|(?:the\\s+)?${EN_ORD_RANGE}\\s+${EN_UNIT}` +
  `|${HE_UNIT}\\s+${HE_ORD}` +
  `|(?:specials?|extras?|ovas?|מיוחדים)` +
`)`;

const ALL_GENERIC_SEASON = new RegExp(
  `^\\(?\\s*${UNIT_ATOM}(?:(?:\\s*[,:–—/|·()-]+\\s*|\\s+)${UNIT_ATOM})*\\s*\\)?$`,
  'i',
);

const TRAILING_SEASON_NUM = /[\s,–—:-](?:season|series)\s*\d+\s*$|\bעונה\s*\d*\s*$|\(\s*(?:season\s*)?\d+\s*\)$/i;
const PLAIN_SEASON_NUM = /^(?:season|series|עונה)\s*\d+\s*$|^(?:specials?|מיוחדים)$/i;

function showPrefixes(showNames: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of showNames) {
    const s = raw?.trim();
    if (!s) continue;
    out.push(s);
    const colon = s.indexOf(':');
    if (colon >= 4) out.push(s.slice(0, colon).trim());
  }
  // longest first so full title strips before a shorter prefix
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}

function stripShowPrefix(name: string, showNames: (string | undefined)[]): string {
  const lower = name.toLowerCase();
  for (const p of showPrefixes(showNames)) {
    const pl = p.toLowerCase();
    if (lower === pl) return '';
    if (lower.startsWith(pl)) {
      const rest = name.slice(p.length);
      if (/^[\s,:–—/-]+/.test(rest)) return rest.replace(/^[\s,:–—/-]+/, '').trim();
    }
  }
  return name;
}

/** True when a season title is a distinct story/arc name (not "Season 1", "1st STAGE", "Part 2", "Final Season", "Dexter, season 3", or the show name itself). */
export function isOwnSeasonName(name: string | null | undefined, showNames: (string | undefined)[]): name is string {
  const trimmed = name?.trim();
  if (!trimmed) return false;
  if (ALL_GENERIC_SEASON.test(trimmed) || TRAILING_SEASON_NUM.test(trimmed)) return false;
  if (showNames.some((x) => x && norm(x) === norm(trimmed))) return false;
  const stripped = stripShowPrefix(trimmed, showNames);
  if (!stripped) return false;
  if (ALL_GENERIC_SEASON.test(stripped) || TRAILING_SEASON_NUM.test(stripped)) return false;
  return !showNames.some((x) => x && norm(x) === norm(stripped));
}

/** Small subtitle for generic but informative season labels ("1st STAGE", "Part 2", "Final Season", "Cour 2", "2nd Season"), null for own names or plain "Season N". */
export function seasonSubtitle(name: string | null | undefined, showNames: (string | undefined)[]): string | null {
  const trimmed = name?.trim();
  if (!trimmed || isOwnSeasonName(trimmed, showNames)) return null;
  const stripped = stripShowPrefix(trimmed, showNames);
  if (!stripped) return null;
  if (PLAIN_SEASON_NUM.test(stripped) || TRAILING_SEASON_NUM.test(stripped)) return null;
  if (showNames.some((x) => x && norm(x) === norm(stripped))) return null;
  return stripped;
}

/** The season's own name, when it is a story of its own (not "Dexter, season 3" or "1st STAGE"). */
export function seasonOwnName(s: SeasonInfo | undefined, lang: Lang, showNames: (string | undefined)[]): string | null {
  if (!s) return null;
  const name = (lang === 'he' ? s.he || s.en : s.en) || '';
  return isOwnSeasonName(name, showNames) ? name.trim() : null;
}

export function seasonText(s: SeasonInfo | undefined, lang: Lang) {
  if (!s) return null;
  return (lang === 'he' ? s.heText || s.enText : s.enText) || null;
}

// ---------- Metahub URL parsing & episode title preference (pure, testable) ----------

export type MetahubTarget =
  | { kind: 'poster' | 'background' | 'logo'; imdbId: string }
  | { kind: 'episode'; imdbId: string; season: number; episode: number };

export function parseMetahubUrl(url: string | undefined): MetahubTarget | null {
  if (!url) return null;
  const m1 = /^https?:\/\/(?:images|live)\.metahub\.space\/(poster|background|logo)\/[^/]+\/(tt\d+)(?:\/|$)/i.exec(url);
  if (m1) return { kind: m1[1].toLowerCase() as 'poster' | 'background' | 'logo', imdbId: m1[2] };
  const m2 = /^https?:\/\/episodes\.metahub\.space\/(tt\d+)\/(\d+)\/(\d+)(?:\/|$)/i.exec(url);
  if (m2) return { kind: 'episode', imdbId: m2[1], season: Number(m2[2]), episode: Number(m2[3]) };
  return null;
}

export function isMetahubUrl(url: string | undefined): boolean {
  return parseMetahubUrl(url) !== null;
}

const GENERIC_EP_TITLE = /^(?:(?:episode|ep\.?|פרק)\s*\d+|#?\d+|第\s*\d+\s*話)\s*$/i;
const HAS_HEBREW = /[\u0590-\u05FF]/;
const HAS_CJK = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;
const HAS_ROMAJI_MACRON = /[āēīōūĀĒĪŌŪ]/;

export function isGenericEpisodeTitle(title: string | undefined): boolean {
  const t = title?.trim();
  return !t || GENERIC_EP_TITLE.test(t);
}

/** Prefer TMDB (he, then en) -> TVmaze -> Cinemeta, skipping generic placeholders ("פרק 1", "Episode 1") and untranslated CJK/romaji when a cleaner title exists. */
export function pickEpisodeTitle(opts: {
  tmdbHe?: string;
  tmdbEn?: string;
  tvmaze?: string;
  cinemeta?: string;
  lang: Lang;
}): string {
  const he = opts.tmdbHe?.trim() || '';
  const en = opts.tmdbEn?.trim() || '';
  const tv = opts.tvmaze?.trim() || '';
  const ci = opts.cinemeta?.trim() || '';

  const goodEn = !!en && !isGenericEpisodeTitle(en) && !HAS_CJK.test(en);
  const goodTv = !!tv && !isGenericEpisodeTitle(tv);
  const goodCi = !!ci && !isGenericEpisodeTitle(ci);

  if (opts.lang === 'he') {
    if (he && !isGenericEpisodeTitle(he)) {
      if (HAS_HEBREW.test(he)) return he;
      const romajiWithBetterEn = HAS_ROMAJI_MACRON.test(he) && goodEn && !HAS_ROMAJI_MACRON.test(en);
      if (!HAS_CJK.test(he) && !romajiWithBetterEn) return he;
    }
  }
  if (goodEn) return en;
  if (goodTv) return tv;
  if (goodCi) return ci;
  if (opts.lang === 'he' && he && !isGenericEpisodeTitle(he)) return he;
  if (en && !isGenericEpisodeTitle(en)) return en;
  return (opts.lang === 'he' ? he || en : en || he) || tv || ci || '';
}
