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
  if (replace) subs.forEach((f) => f());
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
