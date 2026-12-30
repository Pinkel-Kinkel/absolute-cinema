// Air dates of the series the viewer follows: read from the device at once, refreshed every six hours.
import { useEffect, useMemo, useState } from 'react';
import type { HistoryEntry, Item, Lang } from '../types';
import type { SeriesAirInfo } from './newEpisode';
import { fetchMyListCardData } from './newEpisodeFetch';
import { idleSave } from './idleSave';
import { whenRemoteQuiet } from './remoteQuiet';
import { nextUp, type NextUp } from './nextUp';

const KEY = 'ac-air-v1';
const TTL = 6 * 3600e3;
type Store = Record<string, { at: number; air: SeriesAirInfo }>;
let mem: Store | null = null;
let version = 0;
const subs = new Set<() => void>();
const failed = new Map<string, number>();

function store(): Store {
  if (!mem) { try { mem = (JSON.parse(localStorage.getItem(KEY) || '{}') || {}) as Store; } catch { mem = {}; } }
  return mem;
}
export function peekAir(id: string): SeriesAirInfo | undefined { return store()[id]?.air; }

let notifyTimer: ReturnType<typeof setTimeout> | undefined;
function save(id: string, air: SeriesAirInfo) {
  // Cinemeta lists every episode ever: the last ones are enough to know what comes next
  const slim = air.episodes ? { ...air, episodes: air.episodes.map(({ season, episode, released }) => ({ season, episode, released })) } : air;
  store()[id] = { at: Date.now(), air: slim };
  const ids = Object.keys(store());
  if (ids.length > 120) for (const k of ids.sort((a, b) => store()[a].at - store()[b].at).slice(0, ids.length - 120)) delete store()[k];
  idleSave(KEY, () => JSON.stringify(store()));
  // answers that arrive together redraw the row once
  notifyTimer ??= setTimeout(() => { notifyTimer = undefined; version++; subs.forEach((f) => f()); }, 250);
}

/** What comes next in each series (by history id); series whose air dates are not known yet are missing. */
export function useNextUp(entries: HistoryEntry[], lang: Lang, tmdbKey: string): Map<string, NextUp> {
  const [v, setV] = useState(version);
  useEffect(() => {
    const f = () => setV(version);
    subs.add(f);
    return () => { subs.delete(f); };
  }, []);
  const ids = entries.map((h) => h.item.id).join('|');
  useEffect(() => {
    let live = true;
    const now = Date.now();
    const need = entries.filter((h) => now - (store()[h.item.id]?.at || 0) > TTL && now - (failed.get(h.item.id) || 0) > 10 * 60e3);
    if (need.length) whenRemoteQuiet(() => {
      if (!live) return;
      for (const h of need) {
        failed.set(h.item.id, Date.now());
        void fetchMyListCardData(h.item as Item, lang, tmdbKey).then((d) => { if (d?.airInfo) { failed.delete(h.item.id); save(h.item.id, d.airInfo); } });
      }
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, lang, tmdbKey]);
  return useMemo(() => {
    const out = new Map<string, NextUp>();
    for (const h of entries) { const n = nextUp(h, peekAir(h.item.id)); if (n) out.set(h.item.id, n); }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, v]);
}
