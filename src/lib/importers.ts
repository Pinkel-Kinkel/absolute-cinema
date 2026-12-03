// Reads watch history exported from Netflix (CSV/ZIP) and Stremio (library JSON) into one plain shape.
import { strFromU8, unzipSync } from 'fflate';

export interface RawWatch {
  title: string; // series or movie name as the service wrote it
  kind: 'movie' | 'series' | 'unknown';
  season?: number;
  episode?: number;
  episodeTitle?: string;
  imdbId?: string; // Stremio knows it
  videoId?: string; // Stremio: tt:season:episode
  at: number; // ms
  finished: boolean;
}
export interface RawRating { title: string; value: 1 | -1 | 2; imdbId?: string; kind?: 'movie' | 'series' }
export interface RawSavedItem {
  imdbId: string;
  kind: 'movie' | 'series';
  title: string;
  poster?: string;
  background?: string;
  logo?: string;
  year?: string;
  addedAt?: number;
}
export interface ParsedImport { watches: RawWatch[]; ratings: RawRating[]; saved?: RawSavedItem[]; profiles: string[]; source: string }

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const SEASON_WORD = /^(season|series|part|volume|vol\.|book|chapter|collection|limited series|miniseries|עונה|חלק|ספר|פרק|סדרה מוגבלת|מיני-סדרה|מיני סדרה)(?=[\s\d]|$)/i;

/** "Breaking Bad: Season 1: Pilot" → series Breaking Bad, season 1, episode title Pilot. */
export function splitNetflixTitle(t: string): { name: string; kind: RawWatch['kind']; season?: number; episode?: number; episodeTitle?: string } {
  const parts = t.split(/:\s+/);
  // "Stranger Things: Stranger Things 4: Chapter One: The Hellfire Club" — the season is the name plus a number
  if (parts.length >= 3) {
    const own = new RegExp('^' + parts[0].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+(\\d+)$', 'i').exec(parts[1].trim());
    if (own) return { name: parts[0].trim(), kind: 'series', season: Number(own[1]), episodeTitle: parts.slice(2).join(': ').trim(), episode: undefined };
  }
  if (parts.length >= 3) {
    // the season is in the middle; the last part is the episode (which may itself say "Chapter One")
    const idx = parts.findIndex((p, i) => i > 0 && i < parts.length - 1 && SEASON_WORD.test(p.trim()));
    if (idx > 0) {
      const name = parts.slice(0, idx).join(': ').trim();
      const seasonPart = parts[idx];
      const n = /(\d+)/.exec(seasonPart);
      const season = /limited|miniseries|מוגבלת|מיני/i.test(seasonPart) ? 1 : n ? Number(n[1]) : 1;
      const episodeTitle = parts.slice(idx + 1).join(': ').trim();
      const en = /^(?:episode|פרק|ep\.?)\s*(\d+)$/i.exec(episodeTitle);
      return { name, kind: 'series', season, episodeTitle, episode: en ? Number(en[1]) : undefined };
    }
    // "Stranger Things: Stranger Things 4: Chapter One"
    const mid = parts.length === 3 ? /(\d+)\s*$/.exec(parts[1]) : null;
    return { name: parts[0].trim(), kind: 'series', season: mid ? Number(mid[1]) : undefined, episodeTitle: parts[parts.length - 1].trim() };
  }
  return { name: t.trim(), kind: 'unknown' };
}

/** Netflix's simple export writes dates the way the account's country does: decide day/month order from all rows. */
export function parseNetflixDates(dates: string[]): number[] {
  const parts = dates.map((d) => d.split(/[/.-]/).map(Number));
  const firstBig = parts.some((p) => p[0] > 12);
  const secondBig = parts.some((p) => p[1] > 12);
  const dayFirst = firstBig || !secondBig; // Israel and most countries: day first
  return parts.map((p) => {
    let [a, b, y] = p;
    if (!y || isNaN(y)) return NaN;
    if (y < 100) y += 2000;
    const day = dayFirst ? a : b;
    const month = dayFirst ? b : a;
    return new Date(y, month - 1, day, 21, 0).getTime();
  });
}

export function parseNetflixFile(text: string, profile?: string): ParsedImport {
  const rows = parseCsv(text);
  if (!rows.length) return { watches: [], ratings: [], profiles: [], source: 'netflix' };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.indexOf(name);

  // Ratings.csv (full data request): thumbs up / down / two thumbs up
  if (col('title name') >= 0 && col('thumbs value') >= 0) {
    const profiles = uniq(rows.slice(1).map((r) => r[col('profile name')]).filter(Boolean));
    const ratings: RawRating[] = [];
    for (const r of rows.slice(1)) {
      if (profile && col('profile name') >= 0 && r[col('profile name')] !== profile) continue;
      const v = Number(r[col('thumbs value')]);
      if (!v) continue;
      ratings.push({ title: splitNetflixTitle(r[col('title name')]).name, value: v === 1 ? -1 : v === 3 ? 2 : 1 });
    }
    return { watches: [], ratings, profiles, source: 'netflix' };
  }

  // ViewingActivity.csv (full data request)
  if (col('start time') >= 0 && col('title') >= 0) {
    const profiles = uniq(rows.slice(1).map((r) => r[col('profile name')]).filter(Boolean));
    const watches: RawWatch[] = [];
    for (const r of rows.slice(1)) {
      if (profile && col('profile name') >= 0 && r[col('profile name')] !== profile) continue;
      const supp = col('supplemental video type') >= 0 ? r[col('supplemental video type')] : '';
      if (supp) continue; // trailers, teasers, recaps
      const dur = (r[col('duration')] || '0:0:0').split(':').map(Number);
      const secs = (dur[0] || 0) * 3600 + (dur[1] || 0) * 60 + (dur[2] || 0);
      if (secs < 5 * 60) continue; // a peek, not a watch
      const at = Date.parse((r[col('start time')] || '').replace(' ', 'T') + 'Z');
      const s = splitNetflixTitle(r[col('title')]);
      watches.push({ title: s.name, kind: s.kind, season: s.season, episode: s.episode, episodeTitle: s.episodeTitle, at, finished: secs > 15 * 60 });
    }
    return { watches, ratings: [], profiles, source: 'netflix' };
  }

  // NetflixViewingHistory.csv (Account → Profile → Viewing activity → Download all)
  if (col('title') >= 0 && col('date') >= 0) {
    const data = rows.slice(1);
    const dates = parseNetflixDates(data.map((r) => r[col('date')]));
    const watches: RawWatch[] = data.map((r, i) => {
      const s = splitNetflixTitle(r[col('title')]);
      return { title: s.name, kind: s.kind, season: s.season, episode: s.episode, episodeTitle: s.episodeTitle, at: dates[i], finished: true };
    }).filter((w) => !isNaN(w.at));
    return { watches, ratings: [], profiles: [], source: 'netflix' };
  }
  throw new Error('unknown file');
}

function isNetflixZipCsv(path: string): boolean {
  if (/(^|[\\/])__MACOSX[\\/]/i.test(path)) return false;
  const base = path.split(/[\\/]/).pop() || '';
  if (base.startsWith('._')) return false;
  return /^(viewingactivity|ratings)\.csv$/i.test(base);
}

/** Picks ViewingActivity.csv and Ratings.csv out of a Netflix personal-data ZIP. */
export function extractNetflixZip(bytes: Uint8Array): { name: string; text: string }[] {
  const entries = unzipSync(bytes, { filter: (f) => isNetflixZipCsv(f.name) });
  const out: { name: string; text: string }[] = [];
  for (const [path, data] of Object.entries(entries)) {
    if (!data.length) continue;
    const base = path.split(/[\\/]/).pop() || path;
    out.push({ name: base, text: strFromU8(data) });
  }
  return out;
}

/** Stremio library items (from the account, or a saved stremioExport.json). */
export function parseStremioLibrary(input: any): ParsedImport & { saved: RawSavedItem[] } {
  const list: any[] = Array.isArray(input)
    ? input
    : input && typeof input === 'object'
      ? input.library || input.result || input.items || []
      : [];
  const watches: RawWatch[] = [];
  const saved: RawSavedItem[] = [];
  const seenWatch = new Set<string>();
  const seenSaved = new Set<string>();
  const byId = new Map<string, { title: string; kind: 'movie' | 'series' }>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw.d && typeof raw.d === 'object' ? raw.d : raw;
    const id = String(it._id || raw.__id || '');
    if (!/^tt\d+/.test(id)) continue;
    const kind = it.type === 'series' ? 'series' : it.type === 'movie' ? 'movie' : null;
    if (!kind) continue;
    const title = String(it.name || id);
    if (!byId.has(id)) byId.set(id, { title, kind });

    // Saved in Stremio library (not removed, not temporary watch-only entry) → My List even if never played
    if (!it.removed && !it.temp && !seenSaved.has(id)) {
      seenSaved.add(id);
      const poster = typeof it.poster === 'string' && /^https?:\/\//.test(it.poster)
        ? it.poster.replace('/poster/small/', '/poster/medium/')
        : `https://images.metahub.space/poster/medium/${id}/img`;
      const background = typeof it.background === 'string' && /^https?:\/\//.test(it.background) ? it.background : undefined;
      const logo = typeof it.logo === 'string' && /^https?:\/\//.test(it.logo) ? it.logo : undefined;
      const year = typeof it.year === 'string' && /^\d{4}/.test(it.year) ? it.year.slice(0, 4) : undefined;
      const addedAt = Date.parse(String(it._ctime || it._mtime || raw._mtime || '').replace(/(\.\d{3})\d+/, '$1')) || undefined;
      saved.push({ imdbId: id, kind, title, poster, background, logo, year, addedAt });
    }

    const st = it.state || {};
    const at = Date.parse(String(st.lastWatched || '').replace(/(\.\d{3})\d+/, '$1')) || 0;
    if (!at || at < Date.parse('2000-01-01')) continue; // never played
    const timesWatched = Number(st.timesWatched || 0);
    const progress = st.duration ? Math.max(Number(st.timeOffset || 0), Number(st.timeWatched || 0)) / Number(st.duration) : 0;
    let season: number | undefined, episode: number | undefined;
    const vid = String(st.video_id || '');
    const m = /^tt\d+:(\d+):(\d+)$/.exec(vid);
    if (m) { season = Number(m[1]); episode = Number(m[2]); }
    else if (kind === 'series' && Number(st.season) > 0 && Number(st.episode) > 0) {
      season = Number(st.season);
      episode = Number(st.episode);
    }
    const videoId = kind === 'movie' ? id : m ? vid : season && episode ? `${id}:${season}:${episode}` : undefined;
    const key = `${id}|${videoId || ''}|${at}`;
    if (seenWatch.has(key)) continue;
    seenWatch.add(key);
    watches.push({
      title,
      kind,
      imdbId: id,
      videoId,
      season, episode,
      at,
      finished: kind === 'movie' ? timesWatched > 0 || !!st.flaggedWatched || progress > 0.9 : true,
    });
  }

  const ratings: RawRating[] = [];
  const rawRatings = input && typeof input === 'object' && Array.isArray(input.ratings) ? input.ratings : [];
  const seenRating = new Set<string>();
  for (const r of rawRatings) {
    if (!r || typeof r !== 'object') continue;
    const imdbId = String(r.imdbId || r.mediaId || r.id || '');
    if (!/^tt\d+/.test(imdbId) || seenRating.has(imdbId)) continue;
    const status = typeof r.status === 'string' ? r.status.toLowerCase() : '';
    const value: 1 | -1 | 2 | null = r.value === 2 || status === 'loved' ? 2
      : r.value === 1 || status === 'liked' ? 1
      : r.value === -1 ? -1
      : null;
    if (!value) continue;
    const info = byId.get(imdbId);
    const rawKind = r.kind || r.mediaType || r.type;
    const kind: 'movie' | 'series' | undefined = rawKind === 'series' ? 'series' : rawKind === 'movie' ? 'movie' : info?.kind;
    seenRating.add(imdbId);
    ratings.push({ title: String(r.title || r.name || info?.title || imdbId), value, imdbId, kind });
  }

  return { watches, ratings, saved, profiles: [], source: 'stremio' };
}

function uniq<T>(a: T[]) { return [...new Set(a)]; }
