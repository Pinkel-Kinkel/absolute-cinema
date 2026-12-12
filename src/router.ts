import { useSyncExternalStore } from 'react';

function current() {
  const h = location.hash.replace(/^#/, '') || '/';
  return h;
}

const subs = new Set<() => void>();
window.addEventListener('hashchange', () => subs.forEach((f) => f()));

export function useRoute() {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, current);
}

export function navigate(path: string, replace = false) {
  if (replace) history.replaceState(null, '', '#' + path);
  else location.hash = path;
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

export const titleHref = (type: string, id: string) => `/title/${type}/${encodeURIComponent(id)}`;
export const watchHref = (type: string, id: string, videoId: string, extra = '') =>
  `/watch/${type}/${encodeURIComponent(id)}/${encodeURIComponent(videoId)}${extra}`;

/**
 * The Android back button/gesture asks here first (MainActivity). Open panels listen for 'ac-back' and
 * call preventDefault() to close themselves; returning true means handled, false lets Android go back.
 */
if (typeof window !== 'undefined') {
  (window as any).__acBack = () => !window.dispatchEvent(new CustomEvent('ac-back', { cancelable: true }));
}
