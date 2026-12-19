// Skip intro / jump to the next episode, done carefully: times come from sources validated against
// this copy (file chapters > AniSkip > TheIntroDB), and skipping is always the viewer's tap — never
// automatic — so no part of the show is ever skipped by guesswork.
import type { Episode } from '../types';
import { fetchIntroDb } from '../api/introdb.ts';

export interface SkipTimes {
  /** opening to offer skipping (seconds, file time) */
  intro?: { start: number; end: number };
  /** recap at the start ('previously on…') */
  recap?: { start: number; end: number };
  /** when the end credits begin: a "next episode" button is offered from here */
  credits?: number;
  /** when the end credits end; anything after them (a closing scene, a preview) is still the episode */
  creditsEnd?: number;
  source?: 'chapters' | 'aniskip' | 'introdb';
}

export interface Chapter { start: number; end: number; title: string }

// 'Opening'/'OP' is the opening song; a chapter named only 'Intro' is often the cold open before it,
// so it counts only when it is as long as an opening song (60-130 s) and no 'Opening' chapter exists
const OPENING_RE = /^(?:op|op\s*\d*|opening(?:\s+(?:credits|song|theme))?|title\s*sequence|オープニング)$/i;
const INTRO_WORD_RE = /^intro(?:duction)?$/i;
const CREDITS_RE = /^(?:ed|ed\s*\d*|ending(?:\s+(?:credits|song|theme))?|end\s*credits|credits|outro|エンディング)$/i;
const RECAP_RE = /^(?:recap|previously(?:\s+on)?|前回)$/i;

/** Chapters of the file itself. Titles must say what they are; generic 'Chapter 1' never counts. */
export function chaptersToSkips(chapters: Chapter[] | undefined, duration: number): SkipTimes {
  const out: SkipTimes = {};
  if (!chapters?.length || !(duration > 0)) return out;
  const early = (c: Chapter) => c.start < Math.min(600, duration * 0.4);
  const opening = chapters.find((c) => OPENING_RE.test(c.title.trim()) && early(c) && c.end - c.start >= 15 && c.end - c.start <= 200)
    || chapters.find((c) => INTRO_WORD_RE.test(c.title.trim()) && early(c) && c.end - c.start >= 60 && c.end - c.start <= 130);
  if (opening) out.intro = { start: opening.start, end: opening.end };
  for (const c of chapters) {
    const title = c.title.trim();
    const len = c.end - c.start;
    if (!out.recap && RECAP_RE.test(title) && c.start < 300 && len >= 5 && len <= 240) {
      out.recap = { start: c.start, end: c.end };
    } else if (out.credits === undefined && CREDITS_RE.test(title) && c.start > duration * 0.6) {
      out.credits = c.start;
      out.creditsEnd = c.end;
    }
  }
  if (out.intro || out.recap || out.credits !== undefined) out.source = 'chapters';
  return out;
}

export interface AniSkipResult { interval: { startTime: number; endTime: number }; skipType: string; episodeLength: number }

/** Max difference between AniSkip's episode length and this file for its times to be trusted. */
export const ANISKIP_MATCH_SEC = 2.5;
/** Up to this length difference the times are used with a safety margin of the difference. */
export const SAFE_RANGE_SEC = 12;

/**
 * AniSkip times are measured on one particular release. They are used only when that release is as
 * long as this file (same cut); credits may also be placed relative to the end when the file only
 * differs by a few seconds, since a different length almost always comes from the very start.
 */
export function aniskipToSkips(results: AniSkipResult[] | undefined, duration: number): SkipTimes {
  const out: SkipTimes = {};
  if (!results?.length || !(duration > 0)) return out;
  for (const r of results) {
    const len = r.episodeLength;
    if (!(len > 0)) continue;
    const diff = Math.abs(len - duration);
    const { startTime: s, endTime: e } = r.interval || ({} as AniSkipResult['interval']);
    if (!(e > s) || s < 0) continue;
    const type = r.skipType.replace(/^mixed-/, '');
    // A copy up to SAFE_RANGE_SEC longer/shorter may be shifted by up to that much either way: the
    // button then lands that much EARLY (a few seconds of the opening may show, never the story).
    const pad = diff <= ANISKIP_MATCH_SEC ? 0 : diff <= SAFE_RANGE_SEC ? Math.ceil(diff) : -1;
    const safe = pad >= 0 && e - s - 2 * pad >= 20 ? { start: s + pad, end: Math.min(e - pad, duration - 5) } : undefined;
    if (type === 'op' && safe && !out.intro && e - s <= 200) out.intro = safe;
    else if (type === 'recap' && safe && !out.recap) out.recap = safe;
    else if (type === 'ed' && out.credits === undefined) {
      if (diff <= ANISKIP_MATCH_SEC) { out.credits = s; out.creditsEnd = e; }
      else if (diff <= 15) { out.credits = duration - (len - s); out.creditsEnd = duration - (len - e); } // measured from the end
    }
  }
  if (out.intro || out.recap || out.credits !== undefined) out.source = 'aniskip';
  return out;
}

/** Priority merge (chapters > AniSkip > TheIntroDB): earlier sources win; later ones fill missing fields. */
export function mergeSkips(...layers: Array<SkipTimes | null | undefined>): SkipTimes {
  const out: SkipTimes = {};
  for (const layer of layers) {
    if (!layer) continue;
    const hasAny = Boolean(layer.intro || layer.recap || layer.credits !== undefined);
    if (!out.intro && layer.intro) out.intro = layer.intro;
    if (!out.recap && layer.recap) out.recap = layer.recap;
    if (out.credits === undefined && layer.credits !== undefined) {
      out.credits = layer.credits;
      if (layer.creditsEnd !== undefined) out.creditsEnd = layer.creditsEnd;
    }
    if (!out.source && hasAny && layer.source) out.source = layer.source;
  }
  return out;
}

// ---------- AniSkip lookup: IMDb series + episode -> MyAnimeList entry + its episode number ----------

interface MalEntry { id: number; from: string; episodes: number | null }

const cacheGet = <T,>(k: string): T | null => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : null; } catch { return null; } };
const cacheSet = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };

async function getJson(url: string, timeoutMs = 8000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

async function malEntries(imdb: string): Promise<MalEntry[]> {
  const key = `ac-mal-${imdb}`;
  const hit = cacheGet<{ at: number; list: MalEntry[] }>(key);
  if (hit && Date.now() - hit.at < 7 * 86400e3) return hit.list;
  const arm = await getJson(`https://arm.haglund.dev/api/v2/imdb?id=${encodeURIComponent(imdb)}&include=myanimelist`);
  const ids: number[] = [...new Set<number>((Array.isArray(arm) ? arm : []).map((x: any) => Number(x?.myanimelist)).filter((n: number) => n > 0))];
  // airing start + episode count of every entry in one AniList request (TV/ONA only: films and OVAs are separate)
  const list: MalEntry[] = [];
  if (ids.length) {
    try {
      const r = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: 'query($ids:[Int]){Page(perPage:50){media(idMal_in:$ids,type:ANIME){idMal format episodes startDate{year month day}}}}',
          variables: { ids: ids.slice(0, 50) },
        }),
      });
      const j = r.ok ? await r.json() : null;
      for (const m of j?.data?.Page?.media || []) {
        const d = m.startDate;
        if (!m.idMal || !d?.year || !(m.format === 'TV' || m.format === 'ONA')) continue;
        const from = `${d.year}-${String(d.month || 1).padStart(2, '0')}-${String(d.day || 1).padStart(2, '0')}`;
        list.push({ id: m.idMal, from, episodes: Number(m.episodes) || null });
      }
    } catch { /* no skip data */ }
  }
  list.sort((x, y) => x.from.localeCompare(y.from));
  if (list.length) cacheSet(key, { at: Date.now(), list });
  return list;
}

/**
 * Which MyAnimeList entry (and its own episode number) an episode belongs to: the entry whose airing
 * started last on or before the episode's air date; the number counts that entry's aired episodes.
 */
export function locateMalEpisode(entries: MalEntry[], all: Episode[], ep: Episode): { malId: number; number: number } | null {
  const day = ep.released?.slice(0, 10);
  if (!day || !entries.length) return null;
  const sorted = [...entries].sort((a, b) => a.from.localeCompare(b.from));
  let idx = -1;
  for (let i = 0; i < sorted.length; i++) if (sorted[i].from <= addDays(day, 2)) idx = i;
  if (idx < 0) return null;
  const from = addDays(sorted[idx].from, -2);
  const until = sorted[idx + 1] ? addDays(sorted[idx + 1].from, -2) : '9999';
  const inEntry = all.filter((e) => e.season > 0 && e.released && e.released.slice(0, 10) >= from && e.released.slice(0, 10) < until)
    .sort((a, b) => (a.released!).localeCompare(b.released!) || a.season - b.season || a.episode - b.episode);
  const n = inEntry.findIndex((e) => e.id === ep.id) + 1;
  const max = sorted[idx].episodes;
  return n > 0 && (!max || n <= max) ? { malId: sorted[idx].id, number: n } : null;
}

function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** AniSkip times for an anime episode, checked against this file's length (null when not trustworthy). */
export async function fetchAniSkip(imdb: string, all: Episode[], ep: Episode, duration: number): Promise<SkipTimes> {
  const entries = await malEntries(imdb);
  const loc = locateMalEpisode(entries, all, ep);
  if (!loc) return {};
  const key = `ac-aniskip-${loc.malId}-${loc.number}`;
  let results = cacheGet<AniSkipResult[]>(key);
  if (!results) {
    const j = await getJson(`https://api.aniskip.com/v2/skip-times/${loc.malId}/${loc.number}?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=0`);
    results = j?.found ? (j.results as AniSkipResult[]) : [];
    cacheSet(key, results);
  }
  return aniskipToSkips(results, duration);
}

export interface SkipLookupInput {
  type: 'movie' | 'series';
  imdbId?: string;
  tmdbId?: number;
  season?: number;
  episode?: number;
  duration: number;
  chapters?: Chapter[];
  anime?: boolean;
  allEpisodes?: Episode[];
  currentEpisode?: Episode;
}

export interface SkipFetchDeps {
  fetchAniSkip?: typeof fetchAniSkip;
  fetchIntroDb?: typeof fetchIntroDb;
}

/**
 * Resolves skip times for any movie or series with strict priority:
 * file chapters > AniSkip (anime series) > TheIntroDB (live-action & fallback).
 */
export async function fetchSkipTimes(input: SkipLookupInput, deps: SkipFetchDeps = {}): Promise<SkipTimes> {
  const fromChapters = chaptersToSkips(input.chapters, input.duration);
  if (!(input.duration > 0)) return fromChapters;
  if (fromChapters.intro && fromChapters.recap && fromChapters.credits !== undefined) return fromChapters;

  const aniFn = deps.fetchAniSkip ?? fetchAniSkip;
  const introFn = deps.fetchIntroDb ?? fetchIntroDb;

  const imdbId = typeof input.imdbId === 'string' && /^tt\d+$/.test(input.imdbId.trim()) ? input.imdbId.trim() : undefined;
  const season = input.season ?? input.currentEpisode?.season;
  const episode = input.episode ?? input.currentEpisode?.episode;

  const canAniSkip = Boolean(
    input.anime && input.type === 'series' && imdbId && input.allEpisodes?.length && input.currentEpisode,
  );
  const canIntroDb = Boolean(
    (imdbId || (typeof input.tmdbId === 'number' && Number.isInteger(input.tmdbId) && input.tmdbId > 0))
    && (input.type === 'movie' || (season !== undefined && episode !== undefined)),
  );

  const [fromAniSkip, fromIntroDb] = await Promise.all([
    canAniSkip
      ? aniFn(imdbId!, input.allEpisodes!, input.currentEpisode!, input.duration).catch(() => ({} as SkipTimes))
      : Promise.resolve({} as SkipTimes),
    canIntroDb
      ? introFn({
          type: input.type,
          imdbId,
          tmdbId: input.tmdbId,
          season,
          episode,
          duration: input.duration,
        }).catch(() => ({} as SkipTimes))
      : Promise.resolve({} as SkipTimes),
  ]);

  return mergeSkips(fromChapters, fromAniSkip, fromIntroDb);
}

/**
 * Where the episode really ends, for the next-episode countdown. The end credits are not the end: a
 * closing scene or a preview often follows them (JoJo: credits 21:44–23:27, then the story goes on to
 * 23:35), and some endings play over the last scene. So the countdown starts only in the last seconds
 * of the file; from the credits on there is just a "next episode" button to tap.
 */
export function episodeEndPlan(skips: SkipTimes, duration: number): { offerAt: number; countdownAt: number } {
  const d = duration;
  const credits = skips.credits !== undefined && skips.credits > d * 0.6 ? skips.credits : undefined;
  const countdownAt = Math.max(0, d - 8);
  return { offerAt: Math.min(credits ?? d - 45, countdownAt), countdownAt };
}
