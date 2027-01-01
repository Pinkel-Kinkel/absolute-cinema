// A film that is not out yet has no sources anywhere: its play button says when it comes out instead.
import type { Lang } from '../types';
import { CINEMA_RUN_DAYS, tooEarlyForDigital } from './qualityGate.ts';

/** "יוצא ב-18 בדצמבר" / "Out December 18" for a release date still ahead, else null. */
export function releaseLabel(date: string | undefined, lang: Lang, now = new Date()): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  const d = new Date(date.slice(0, 10) + 'T12:00:00');
  if (isNaN(+d) || d <= now) return null;
  const sameYear = d.getFullYear() === now.getFullYear();
  const when = d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
  return lang === 'he' ? `יוצא ב-${when}` : `Out ${when}`;
}

/**
 * "בקולנוע עכשיו" for a film that opened less than three weeks ago: no real digital copy exists yet,
 * so its play button is locked like a film that is not out (anything found is a fake or a cinema recording).
 */
export function inCinemaLabel(date: string | undefined, lang: Lang, now = new Date(), digitalDate?: string, gate?: { blocked: boolean } | null): string | null {
  // its copies were looked at and real ones were found
  if (gate && !gate.blocked) return null;
  if (releaseLabel(date, lang, now) || !tooEarlyForDigital(date, now, digitalDate)) return null;
  return lang === 'he' ? 'בקולנוע עכשיו' : 'In cinemas now';
}

/** With no digital date known, a film this many days old is still taken for cinema-only until its copies were checked. */
const UNCHECKED_DAYS = 40;
/**
 * The one answer every screen shows (banner, posters, preview, title page): is this film still only in cinemas?
 * `gate`: what the last look at its copies found (null when they were not checked).
 */
export function onlyInCinemas(date: string | undefined, digitalDate?: string, gate?: { blocked: boolean } | null, now = new Date()): boolean {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return false;
  const today = now.toISOString().slice(0, 10);
  if (date.slice(0, 10) > today || (digitalDate && digitalDate.slice(0, 10) <= today)) return false;
  if (gate && !gate.blocked) return false;
  if (tooEarlyForDigital(date, now, digitalDate)) return true;
  const days = (now.getTime() - Date.parse(date.slice(0, 10) + 'T00:00:00Z')) / 864e5;
  if (gate) return days < CINEMA_RUN_DAYS;
  return days <= UNCHECKED_DAYS;
}
export function cinemaNow(lang: Lang): string {
  return lang === 'he' ? 'בקולנוע עכשיו' : 'In cinemas now';
}

export function noDigitalYet(lang: Lang): string {
  return lang === 'he' ? 'אין עדיין עותק דיגיטלי' : 'No digital copy yet';
}

/** Full text of a locked play button, or null when the film can be played. */
export function lockedPlayText(date: string | undefined, lang: Lang, now = new Date(), digitalDate?: string, gate?: { blocked: boolean } | null): string | null {
  const up = releaseLabel(date, lang, now);
  if (up) return `${lang === 'he' ? 'עוד לא יצא' : 'Not out yet'} · ${up}`;
  const cin = inCinemaLabel(date, lang, now, digitalDate, gate) || (gate !== undefined && onlyInCinemas(date, digitalDate, gate, now) ? cinemaNow(lang) : null);
  return cin ? `${cin} · ${noDigitalYet(lang)}` : null;
}
