import type { StreamInfo } from '../types';
import { hasProperSource, isCamRip, isExtra, isForeignHardSub, isHardCodedSub } from './streams.ts';

export type QualityGateReason = 'cam' | 'extra' | 'hardsub';
type Source = Pick<StreamInfo, 'name' | 'title' | 'filename'> & Partial<Pick<StreamInfo, 'sizeBytes' | 'infoHash' | 'fileIdx' | 'qualityLabel'>>;
/** A full-file probe much shorter than the film is a clip; debrid placeholders are handled separately. */
export function isProbedClip(duration?: number, expectedRuntimeSec?: number): boolean {
  return !!duration && Number.isFinite(duration) && duration > 0
    && !!expectedRuntimeSec && Number.isFinite(expectedRuntimeSec) && expectedRuntimeSec > 600
    && duration < expectedRuntimeSec * 0.75;
}
/** A fake under a real release group's name: 'Film.2026.1080p.WEB.h264-KOGi' that holds only 'readme/readme.mkv'. */
const FAKE_FILE = /(?:^|[\s/\\])(?:readme|read[\s._-]me|password|instructions?|setup|install)\.(?:mkv|mp4|avi|exe|zip|rar|iso)\b/im;
/** New films only: cinema sound under a clean name ('LiNE'), a local dub laid over a recording ('WEB-DL [Ukr Dub]'), 280 MB of '1080p'. */
const RELABELLED = /(?:^|[\s._-])LiNE(?=$|[\s._-])|\[[^\]]*\b[Dd]ub\]/;
function relabelled(s: Source): boolean {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  return RELABELLED.test(text) || (!!s.sizeBytes && s.sizeBytes < 6e8 && /\b(?:2160p|1080p|4k|uhd)\b/i.test(text));
}
function ownReason(s: Source, title: string): QualityGateReason | null {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  if (FAKE_FILE.test(text)) return 'extra';
  if (isExtra(text, title)) return 'extra';
  if (isForeignHardSub(text) || isHardCodedSub(text)) return 'hardsub';
  if (isCamRip(text, title) || (s.qualityLabel === 'CAM' && !(title && isCamRip(title)))) return 'cam';
  return null;
}

/**
 * Re-uploads drop the tags: 'Jujutsu Kaisen Execution 2025 1080p' (4.56 GB) is the same file as the
 * 'TELESYNC x264-RGB' copy (4.56 GB). An untagged copy within 0.2% of the size of a flagged one
 * inherits its reason.
 */
export function qualityGateReason(s: Source, title = '', siblings: Source[] = []): QualityGateReason | null {
  const own = ownReason(s, title);
  if (own) return own;
  const sHash = s.infoHash?.trim().toLowerCase() || '';
  for (const o of siblings) {
    if (o === s) continue;
    const oHash = o.infoHash?.trim().toLowerCase() || '';
    const sameHash = !!sHash && !!oHash && sHash === oHash
      && (s.fileIdx === undefined || o.fileIdx === undefined || s.fileIdx === o.fileIdx);
    const sameSize = !!s.sizeBytes && !!o.sizeBytes && Math.abs(o.sizeBytes - s.sizeBytes) <= s.sizeBytes * 0.002;
    if (!sameHash && !sameSize) continue;
    const r = ownReason(o, title);
    if (r) return r;
  }
  return null;
}

/** Days after the cinema release before a real digital copy (WEB-DL / Blu-ray) can exist. */
export const EARLIEST_DIGITAL_DAYS = 21;

/**
 * A film that opened in cinemas less than three weeks ago (or hasn't opened) has no real digital copy:
 * a '1080p WEB-DL' of it is a fake (another film, a still image for two hours) or a relabelled cinema recording.
 */
export function tooEarlyForDigital(releaseDate?: string, now = new Date(), digitalDate?: string): boolean {
  // already released digitally (a streaming film): real copies exist
  if (digitalDate && /^\d{4}-\d{2}-\d{2}/.test(digitalDate) && Date.parse(digitalDate.slice(0, 10) + 'T00:00:00Z') <= now.getTime()) return false;
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}/.test(releaseDate)) return false;
  const rel = Date.parse(releaseDate.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(rel)) return false;
  return now.getTime() - rel < EARLIEST_DIGITAL_DAYS * 864e5;
}

/** Copied from the files cinemas are sent: these only go round while a film is in cinemas and not out at home. */
const CINEMA_LEAK = /(?:^|[\s._\-[(])(?:dcp(?:[\s._-]?rip)?|dcrip)(?=$|[\s._\-\])])/im;
/** A film in its cinema run with more of those than of real home copies is not out: its few 'WEBRip' ones are relabelled. */
function cinemaLeaks(sources: Source[]): number {
  const seen = new Set<string>();
  for (const s of sources) {
    const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
    if (CINEMA_LEAK.test(text) && !hasProperSource(text)) seen.add(s.sizeBytes ? 'sz' + Math.round(s.sizeBytes / 1e7) : 'nm' + (s.filename || s.title).toLowerCase());
  }
  return seen.size;
}

/** Input is ranked: preserve that order when choosing the least-bad copy. */
export function qualityGateDecision<T extends Source>(sources: T[], title = '', siblings: Source[] = sources, releaseDate?: string, digitalDate?: string, now = new Date()) {
  const own = title.toLowerCase().replace(/[^a-z0-9]+/g, '');
  // add-ons sometimes slip in a different film; only checked for Latin titles (a Hebrew name never appears in file names)
  const hasName = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(own);
  // many clean copies of that year and not one under this name: the film is shared under another one
  // (its own country's name, another spelling), so the name says nothing here
  const year = /^\d{4}/.exec(releaseDate || '')?.[0];
  const textOf = (s: Source) => `${s.name}\n${s.title}\n${s.filename || ''}`;
  const otherName = !!year && !sources.some((s) => hasName(textOf(s)))
    && properCopies(sources, title, siblings, (text) => text.includes(year)) >= FEW_COPIES;
  const sameFilm = (text: string) => own.length < 3 || /[^\x00-\x7f]/.test(title) || (otherName ? text.includes(year!) : hasName(text));
  const copies = properCopies(sources, title, siblings, sameFilm);
  // no copies at all during the cinema run: the same answer, asked again next time
  if (!sources.length && inCinemaRun(releaseDate, now, digitalDate)) return { blocked: true, selected: sources[0], reason: 'cam' as QualityGateReason, early: true, ok: (_s: Source) => false };
  const leaked = inCinemaRun(releaseDate, now, digitalDate) ? cinemaLeaks(siblings) : 0;
  const notOutYet = leaked >= FEW_COPIES && leaked >= copies;
  if (sources.length && (notOutYet || (tooEarlyForDigital(releaseDate, now, digitalDate) && copies < EARLY_COPIES))) {
    // every copy is suspect this early: the gate shows 'still looking for a real copy'
    return { blocked: true, selected: sources[0], reason: (qualityGateReason(sources[0], title, siblings) || 'cam') as QualityGateReason, early: true, ok: (_s: Source) => false };
  }
  // still in its cinema run: a copy whose name does not say where it came from (WEB-DL, Blu-ray, a streaming
  // service) is almost always a recording with the tags dropped ('Ebenezer.2026 mp4 1080p', 'Clean-NoADS')
  // (out digitally too: the recordings from its cinema weeks are still around, so once there are real copies only those count)
  const recent = inCinemaRun(releaseDate, now, digitalDate) || (copies >= FEW_COPIES && inCinemaRun(releaseDate, now));
  const named = (s: Source) => {
    if (!recent) return true;
    const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
    return hasProperSource(text) && sameFilm(text) && !relabelled(s);
  };
  // a new film with only one or two properly named copies (no digital release yet) is almost always
  // a cinema recording relabelled: real WEB-DL / Blu-ray releases come in many copies at once
  const scarce = !!sources.length && recentRelease(releaseDate, now, digitalDate)
    && copies < FEW_COPIES;
  const passes = (s: Source) => !scarce && !qualityGateReason(s, title, siblings) && named(s);
  const proper = sources.find(passes);
  const selected = proper || sources[0];
  const reason = selected ? qualityGateReason(selected, title, siblings) || (proper ? null : 'cam') : null;
  // ok: may this copy play without asking? (the player checks every copy it switches to, failover included)
  const ok = (s: Source) => passes(s);
  return { blocked: !!selected && !proper, selected, reason, ok };
}

/** Fewer distinct properly named copies than this, on a new film with no digital release, reads as a recording. */
export const FEW_COPIES = 3;
/** In a film's first three weeks: this many distinct real copies can only mean it is out at home, whatever TMDB says
 *  (checked 2027-01-01: films only in cinemas had 0-2 left after the fakes, films out at home 16 and more). */
export const EARLY_COPIES = 6;
/** Days after the cinema release during which a scarce film is still suspect. */
export const SCARCE_DAYS = 180;
function recentRelease(releaseDate?: string, now = new Date(), digitalDate?: string): boolean {
  if (digitalDate && /^\d{4}-\d{2}-\d{2}/.test(digitalDate) && Date.parse(digitalDate.slice(0, 10) + 'T00:00:00Z') <= now.getTime()) return false;
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}/.test(releaseDate)) return false;
  const days = (now.getTime() - Date.parse(releaseDate.slice(0, 10) + 'T00:00:00Z')) / 864e5;
  return days >= 0 && days < SCARCE_DAYS;
}
/** Distinct copies (by size, else by name) that are clean and say where they came from. */
function properCopies(sources: Source[], title: string, siblings: Source[], sameFilm: (text: string) => boolean): number {
  const seen = new Set<string>();
  for (const s of sources) {
    const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
    if (qualityGateReason(s, title, siblings) || relabelled(s) || !hasProperSource(text) || !sameFilm(text)) continue;
    seen.add(s.sizeBytes ? 'sz' + Math.round(s.sizeBytes / 1e7) : 'nm' + (s.filename || s.title).toLowerCase());
  }
  return seen.size;
}

/** Days after the cinema release during which an untagged copy is taken for a recording. */
export const CINEMA_RUN_DAYS = 90;
export function inCinemaRun(releaseDate?: string, now = new Date(), digitalDate?: string): boolean {
  if (digitalDate && /^\d{4}-\d{2}-\d{2}/.test(digitalDate) && Date.parse(digitalDate.slice(0, 10) + 'T00:00:00Z') <= now.getTime()) return false;
  if (!releaseDate || !/^\d{4}-\d{2}-\d{2}/.test(releaseDate)) return false;
  const days = (now.getTime() - Date.parse(releaseDate.slice(0, 10) + 'T00:00:00Z')) / 864e5;
  return days >= 0 && days < CINEMA_RUN_DAYS;
}

export interface QualityGateCache { blocked: boolean; reason: QualityGateReason | null; checkedAt: number }
const PREFIX = 'ac-quality-gate:';
const TTL = 24 * 60 * 60 * 1000;
/** Raised whenever the gate's rules change: answers saved under older rules are worked out again. */
const GATE_VERSION = 5;
/** Minimum interval between automatic Detail page background stream probes for the same title. */
export const QUALITY_GATE_PROBE_TTL = 6 * 60 * 60 * 1000;
export function cacheQualityGate(type: string, videoId: string, decision: Pick<QualityGateCache, 'blocked' | 'reason'> & { early?: boolean }) {
  // a block that comes only from the release date is worked out again each time: once a digital copy is out it must lift
  if (decision.early) return;
  try { localStorage.setItem(PREFIX + type + ':' + videoId, JSON.stringify({ blocked: decision.blocked, reason: decision.reason, checkedAt: Date.now(), v: GATE_VERSION })); } catch { /* storage unavailable */ }
}
export function readQualityGate(type: string, videoId: string): QualityGateCache | null {
  try {
    const value = JSON.parse(localStorage.getItem(PREFIX + type + ':' + videoId) || 'null');
    if (!value || value.v !== GATE_VERSION || typeof value.blocked !== 'boolean' || !Number.isFinite(value.checkedAt)
      || Date.now() - value.checkedAt > TTL || value.checkedAt > Date.now()
      || ![null, 'cam', 'extra', 'hardsub'].includes(value.reason)) return null;
    return value;
  } catch { return null; }
}
/** True when a cached gate entry was checked recently enough to skip another background probe. */
export function isQualityGateFresh(cached: QualityGateCache | null, now = Date.now(), maxAgeMs = QUALITY_GATE_PROBE_TTL): boolean {
  if (!cached || !Number.isFinite(cached.checkedAt) || cached.checkedAt > now) return false;
  return now - cached.checkedAt < maxAgeMs;
}

/** Progress saved on a film while it was only in cinemas came from a fake copy: not shown as 'watching'. */
export function watchedFakeCopy(h: { item: { type: string; released?: string }; updatedAt: number; videos?: Record<string, { finished: boolean; position: number; duration: number }> } | undefined, digitalOut = false): boolean {
  // marked by hand: the viewer saw it in a cinema
  if (h && Object.values(h.videos || {}).some((v) => v.finished && !v.duration && !v.position)) return false;
  return !!h && h.item.type === 'movie' && !digitalOut && tooEarlyForDigital(h.item.released, new Date(h.updatedAt));
}
