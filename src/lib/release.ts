// A film that is not out yet has no sources anywhere: its play button says when it comes out instead.
import type { Lang } from '../types';

/** "יוצא ב-18 בדצמבר" / "Out December 18" for a release date still ahead, else null. */
export function releaseLabel(date: string | undefined, lang: Lang, now = new Date()): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  const d = new Date(date.slice(0, 10) + 'T12:00:00');
  if (isNaN(+d) || d <= now) return null;
  const sameYear = d.getFullYear() === now.getFullYear();
  const when = d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
  return lang === 'he' ? `יוצא ב-${when}` : `Out ${when}`;
}
