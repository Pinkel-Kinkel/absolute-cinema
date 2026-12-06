// TV home: the title the remote is standing on (the spotlight at the top shows it, like Netflix / Google TV).
import { useEffect, useState } from 'react';
import type { Item } from '../types';

let current: Item | null = null;
const subs = new Set<(i: Item | null) => void>();

export function isTvMode(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
}

export function setTvFocusItem(item: Item | null) {
  if (!isTvMode() || item === current || (item && current && item.id === current.id)) return;
  current = item;
  subs.forEach((f) => f(item));
}

/** The focused title, settled for a moment so fast scrolling does not repaint the spotlight on every press. */
export function useTvFocusItem(delayMs = 180): Item | null {
  const [item, setItem] = useState<Item | null>(current);
  useEffect(() => {
    let t = 0;
    const on = (i: Item | null) => { window.clearTimeout(t); t = window.setTimeout(() => setItem(i), delayMs); };
    subs.add(on);
    return () => { subs.delete(on); window.clearTimeout(t); };
  }, [delayMs]);
  return item;
}
