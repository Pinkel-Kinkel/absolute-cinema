import { useCallback, useMemo } from 'react';
import { useStore } from '../store';
import { useLang } from '../i18n';
import type { HistoryEntry, Item } from '../types';
import { historyFor } from './historyIndex';
import { peekAir, useNextUp } from './airStore';
import { stillAiring } from './nextUp';

/**
 * Which saved titles are behind the viewer: films watched, and series with nothing left to watch. They step out of
 * My List but stay saved, so a new season brings them back (and still sends an alert).
 */
export function useListWatched(list: Item[]): (it: Item) => boolean {
  const history = useStore((s) => s.history);
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const lang = useLang();
  const series = useMemo(() => list.filter((x) => x.type === 'series').map((x) => historyFor(history, x)).filter((h): h is HistoryEntry => !!h), [list, history]);
  const next = useNextUp(series, lang, tmdbKey);
  return useCallback((it: Item) => {
    const h = historyFor(history, it);
    if (!h) return false;
    if (it.type === 'movie') return h.finished;
    const n = next.get(h.item.id);
    return n ? n.kind !== 'episode' && !stillAiring(n, peekAir(h.item.id)) : !!h.allWatched;
  }, [history, next]);
}
