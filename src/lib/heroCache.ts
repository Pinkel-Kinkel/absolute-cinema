import { idleSave } from './idleSave.ts';
import type { Item } from '../types';

/** The banner opens with last time's films instead of a grey box while its catalogs load (about 10 s on a TV). */
const KEY = 'ac-hero-cache';
/** Within this time the saved films stay for the visit (the banner does not change under the remote); older ones are replaced. */
export const HERO_KEEP_MS = 12 * 3600_000;
const MAX_AGE_MS = 7 * 86400_000;
export interface HeroHit { lists: Item[][]; keep: boolean }
type Store = Record<string, { at: number; lists: Item[][] }>;
let mem: Store | null = null;

function store(): Store {
  if (!mem) { try { mem = (JSON.parse(localStorage.getItem(KEY) || '{}') || {}) as Store; } catch { mem = {}; } }
  return mem;
}
export function readHero(id: string, now = Date.now()): HeroHit | null {
  const hit = store()[id];
  if (!hit || !Array.isArray(hit.lists) || !hit.lists.some((l) => l?.length) || now - hit.at > MAX_AGE_MS) return null;
  return { lists: hit.lists, keep: now - hit.at < HERO_KEEP_MS };
}
export function writeHero(id: string, lists: Item[][], now = Date.now()) {
  if (!lists.some((l) => l.length)) return;
  const all = { ...store(), [id]: { at: now, lists: lists.map((l) => l.slice(0, 12)) } };
  mem = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 8));
  idleSave(KEY, () => JSON.stringify(mem));
}
