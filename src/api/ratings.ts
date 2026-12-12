// IMDb + Rotten Tomatoes for many cards at once: requests are gathered for a moment and sent together.
import { useEffect, useState } from 'react';
import { getState, useStore } from '../store';
import type { Item } from '../types';
import { api } from './backendClient';

export interface CardRatings { imdb?: number | null; rt?: number; rta?: number; mc?: number; imdbId?: string }

const cache = new Map<string, CardRatings>();
const priorityChecked = new Set<string>();
const queued = new Map<string, { p: Promise<CardRatings>; resolve: (r: CardRatings) => void }>();
const inflight = new Map<string, Promise<CardRatings>>();
const priorityInflight = new Map<string, Promise<CardRatings>>();
let timer: ReturnType<typeof setTimeout> | undefined;
let lastKeySig = '';

function currentKeySig() {
  const s = getState().settings;
  return `${s.mdblistKey}|${s.omdbKey}|${s.tmdbKey}`;
}

function syncKeys() {
  const sig = currentKeySig();
  if (sig !== lastKeySig) {
    lastKeySig = sig;
    cache.clear();
    priorityChecked.clear();
  }
}

function ratingHeaders(): Record<string, string> {
  const { mdblistKey, omdbKey, tmdbKey } = getState().settings;
  const h: Record<string, string> = {};
  if (mdblistKey) h['x-mdblist'] = mdblistKey;
  if (omdbKey) h['x-omdb'] = omdbKey;
  if (tmdbKey) h['x-tmdb'] = tmdbKey;
  return h;
}

export function ratingKey(it: Item): string | null {
  const type = it.type === 'movie' ? 'movie' : 'show';
  const imdb = it.imdbId || (it.id.startsWith('tt') ? it.id : undefined);
  if (imdb) return `imdb:${type}:${imdb}`;
  if (it.tmdbId) return `tmdb:${type}:${it.tmdbId}`;
  return null;
}

function mirrorCache(id: string, r: CardRatings, extraTmdbId?: number) {
  cache.set(id, r);
  const parts = id.split(':');
  const type = parts[1];
  if (r.imdbId && parts[0] !== 'imdb') cache.set(`imdb:${type}:${r.imdbId}`, r);
  if (extraTmdbId && parts[0] !== 'tmdb') cache.set(`tmdb:${type}:${extraTmdbId}`, r);
}

function flush() {
  timer = undefined;
  syncKeys();
  const entries = [...queued.entries()];
  queued.clear();
  if (!entries.length) return;
  for (const [id, entry] of entries) inflight.set(id, entry.p);
  const headers = ratingHeaders();
  for (let i = 0; i < entries.length; i += 40) {
    const chunk = entries.slice(i, i + 40);
    const ids = chunk.map(([id]) => id);
    api(`/api/ratings?ids=${ids.join(',')}`, { headers })
      .then((r) => r.json())
      .catch(() => ({}))
      .then((j: Record<string, CardRatings>) => {
        for (const [id, entry] of chunk) {
          const r = j[id] || {};
          if (j[id]) mirrorCache(id, r);
          inflight.delete(id);
          entry.resolve(r);
        }
      });
  }
}

export function ratingsFor(it: Item, opts?: { priority?: boolean }): Promise<CardRatings> {
  syncKeys();
  const k = ratingKey(it);
  const { mdblistKey, omdbKey } = getState().settings;
  if (!k || (!mdblistKey && !omdbKey)) return Promise.resolve({});

  if (opts?.priority) {
    const cached = cache.get(k);
    if (cached && (typeof cached.rt === 'number' || !omdbKey || priorityChecked.has(k))) {
      return Promise.resolve(cached);
    }
    const existing = priorityInflight.get(k);
    if (existing) return existing;
    const p = api(`/api/ratings?ids=${encodeURIComponent(k)}&priority=1`, { headers: ratingHeaders() })
      .then((r) => r.json())
      .catch(() => ({}))
      .then((j: Record<string, CardRatings>) => {
        const r = j[k] || {};
        if (j[k]) {
          mirrorCache(k, r, it.tmdbId);
          priorityChecked.add(k);
        }
        return r;
      })
      .finally(() => { priorityInflight.delete(k); });
    priorityInflight.set(k, p);
    return p;
  }

  if (cache.has(k)) return Promise.resolve(cache.get(k)!);
  if (inflight.has(k)) return inflight.get(k)!;
  if (queued.has(k)) return queued.get(k)!.p;

  let resolve!: (r: CardRatings) => void;
  const p = new Promise<CardRatings>((res) => { resolve = res; });
  queued.set(k, { p, resolve });
  if (!timer) timer = setTimeout(flush, 80);
  return p;
}

/** Ratings to show on a card: IMDb from the catalog right away, RT from MDBList or OMDb fallback. */
export function useCardRatings(it: Item, active = true): CardRatings {
  const sig = useStore((s) => `${s.settings.mdblistKey}|${s.settings.omdbKey}|${s.settings.tmdbKey}`);
  const hasKey = !!(getState().settings.mdblistKey || getState().settings.omdbKey);
  const k = ratingKey(it);
  const [st, setSt] = useState<{ k: string | null; sig: string; r: CardRatings }>(() => ({
    k,
    sig,
    r: (k && cache.get(k)) || {},
  }));
  const r = st.k === k && st.sig === sig ? st.r : ((k && cache.get(k)) || {});
  useEffect(() => {
    syncKeys();
    if (!active || !hasKey || !k) return;
    let live = true;
    ratingsFor(it).then((x) => live && setSt({ k, sig, r: x }));
    return () => { live = false; };
  }, [k, active, sig, hasKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const withImdb = r.imdbId && !it.imdbId ? { ...it, imdbId: r.imdbId } : it;
  const imdb = useImdbFallback(withImdb, r.imdb ?? it.imdbRating);
  return { ...r, imdb: imdb ?? (r.imdb === undefined ? undefined : r.imdb) };
}

export async function testMdblistKey(key: string) {
  try {
    const r = await api(`/api/fetch?url=${encodeURIComponent(`https://api.mdblist.com/imdb/movie/tt0816692?apikey=${encodeURIComponent(key)}`)}&ttl=1`);
    if (!r.ok) return false;
    const j = await r.json();
    return Array.isArray(j.ratings);
  } catch { return false; }
}

// ---------- IMDb rating for titles the catalog has none for (IMDb's daily file, through the core) ----------
const imdbCache = new Map<string, number | null>();
const imdbWaiting = new Map<string, ((v: number | null) => void)[]>();
let imdbTimer: ReturnType<typeof setTimeout> | undefined;
const isImdbPending = () => typeof window !== 'undefined' && (window as any).__acImdbReady === false;

function flushImdb() {
  imdbTimer = undefined;
  const ids = [...imdbWaiting.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    api(`/api/imdb?ids=${chunk.join(',')}`).then((r) => r.json()).catch(() => ({})).then((j: Record<string, number>) => {
      const pending = isImdbPending();
      for (const id of chunk) {
        const hasVal = typeof j[id] === 'number';
        const v = hasVal ? j[id] : null;
        // While imdb-ratings.bin is still loading in the background, don't cache misses as permanent nulls
        if (hasVal || !pending) imdbCache.set(id, v);
        (imdbWaiting.get(id) || []).forEach((cb) => cb(v));
        imdbWaiting.delete(id);
      }
    });
  }
}
/** How many people rated each title on IMDb: how well known it is (used to rank search results). */
const votesCache = new Map<string, number>();
export async function imdbVotes(ids: string[]): Promise<Map<string, number>> {
  const need = [...new Set(ids.filter((x) => /^tt\d+$/.test(x) && !votesCache.has(x)))];
  for (let i = 0; i < need.length; i += 200) {
    const chunk = need.slice(i, i + 200);
    const j: Record<string, number> = await api(`/api/imdb?votes=1&ids=${chunk.join(',')}`).then((r) => r.json()).catch(() => ({}));
    const pending = isImdbPending();
    chunk.forEach((id) => {
      if (typeof j[id] === 'number' || !pending) votesCache.set(id, j[id] || 0);
    });
  }
  return votesCache;
}
export function imdbRating(imdbId: string): Promise<number | null> {
  if (imdbCache.has(imdbId)) return Promise.resolve(imdbCache.get(imdbId)!);
  return new Promise((resolve) => {
    imdbWaiting.set(imdbId, [...(imdbWaiting.get(imdbId) || []), resolve]);
    if (!imdbTimer) imdbTimer = setTimeout(flushImdb, 80);
  });
}
export function useImdbFallback(it: Item, have?: number): number | null | undefined {
  const id = it.imdbId || (it.id.startsWith('tt') ? it.id : undefined);
  const [st, setSt] = useState<{ id?: string; v: number | null | undefined }>(() => ({
    id,
    v: id ? imdbCache.get(id) : undefined,
  }));
  const v = st.id === id ? st.v : (id ? imdbCache.get(id) : undefined);
  useEffect(() => {
    if (have || !id) return;
    let live = true;
    const load = () => {
      imdbRating(id).then((x) => { if (live) setSt({ id, v: x }); });
    };
    load();
    const onReady = () => { if (live) load(); };
    window.addEventListener('ac-imdb-ready', onReady);
    return () => {
      live = false;
      window.removeEventListener('ac-imdb-ready', onReady);
    };
  }, [id, have]);
  return have ?? v;
}
