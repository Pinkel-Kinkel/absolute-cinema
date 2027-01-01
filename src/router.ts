import { useSyncExternalStore } from 'react';
import { storyOf } from './lib/stories.ts';

function current() {
  const h = location.hash.replace(/^#/, '') || '/';
  return h;
}

const subs = new Set<() => void>();

// ---------- scroll memory: Back returns to the same place on the previous screen ----------
// Each screen's scroll position is remembered while it is shown. A hash change that navigate() did not
// start is the browser's / Android's Back (or Forward): then App restores the remembered position.
const scrollByRoute = new Map<string, number>();
let forwardPending = false;
let lastWasBack = false;
let quietUntil = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', () => {
    // after a screen change the old page's height is clamped by the browser: those scrolls are not the user's
    if (Date.now() < quietUntil) return;
    scrollByRoute.set(current(), window.scrollY);
  }, { passive: true });
}
/** True when the screen now shown was reached with Back/Forward, not by opening it. */
export function cameBack() { return lastWasBack; }
/** Where this screen was scrolled to the last time it was shown (0 if never). */
export function rememberedScroll(route: string) { return scrollByRoute.get(route) || 0; }

window.addEventListener('hashchange', () => {
  lastWasBack = !forwardPending;
  forwardPending = false;
  quietUntil = Date.now() + 1500;
  subs.forEach((f) => f());
});

export function useRoute() {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, current);
}

export function navigate(path: string, replace = false) {
  if (replace) { lastWasBack = false; history.replaceState(null, '', '#' + path); }
  else {
    if (('#' + path) !== location.hash) forwardPending = true;
    location.hash = path;
  }
  if (replace) {
    subs.forEach((f) => f());
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ac-route'));
  }
}

export function back(fallback = '/') {
  if (history.length > 1) history.back();
  else navigate(fallback);
}

export function parseRoute(path: string) {
  const [p, qs] = path.split('?');
  const parts = p.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(qs || '');
  return { parts, query, path: p };
}

export const titleHref = (type: string, id: string) => {
  const st = type === 'series' ? storyOf({ id, type }) : undefined; // one story of an anthology: its season of the whole
  return st ? `/title/series/${st.imdb}?season=${st.season}` : `/title/${type}/${encodeURIComponent(id)}`;
};
export const withPlay = (href: string) => href + (href.includes('?') ? '&' : '?') + 'play=1';
export const watchHref = (type: string, id: string, videoId: string, extra = '') =>
  `/watch/${type}/${encodeURIComponent(id)}/${encodeURIComponent(videoId)}${extra}`;

/**
 * The Android back button/gesture asks here first (MainActivity). Open panels listen for 'ac-back' and
 * call preventDefault() to close themselves; returning true means handled, false lets Android go back.
 */
if (typeof window !== 'undefined') {
  (window as any).__acBack = () => !window.dispatchEvent(new CustomEvent('ac-back', { cancelable: true }));
}
