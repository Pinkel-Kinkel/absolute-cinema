// A copy that keeps stopping for a few seconds was never replaced: only one stop of 25 s in a row was.
// (A film on a weak copy stopped again and again, 2027-01-02.)
import type { StreamInfo } from '../types';
import { nextBetter } from './failover.ts';
import { isRdCached } from './streams.ts';

export interface Stall { from: number; to: number }
export const STALL_WINDOW_MS = 4 * 60_000;
export const STALL_MIN_MS = 1500;
export const STALL_COUNT = 3;
export const STALL_TOTAL_MS = 12_000;

/** Adds a finished (or still running) stop and drops what is too old or too short to notice. */
export function addStall(list: Stall[], stall: Stall): Stall[] {
  return [...list, stall].filter((s) => s.to - s.from >= STALL_MIN_MS && stall.to - s.to < STALL_WINDOW_MS);
}

/** Three stops and 12 seconds of waiting within four minutes: this copy does not keep up. */
export function stallsTooOften(list: Stall[]): boolean {
  return list.length >= STALL_COUNT && list.reduce((n, s) => n + (s.to - s.from), 0) >= STALL_TOTAL_MS;
}

/** Less data per second, or (for the app's own torrent engine) far more people sharing it. */
function easier(s: StreamInfo, cur: StreamInfo): boolean {
  if (s.quality && s.quality < 480) return false;
  if (cur.torrentId && !s.torrentId && isRdCached(s)) return true;
  const known = !!s.sizeBytes && !!cur.sizeBytes;
  if (known && s.sizeBytes! <= cur.sizeBytes! * 0.75) return !s.torrentId || (s.seeders ?? 5) >= Math.min(10, cur.seeders ?? 5);
  if (!known) return !!s.quality && !!cur.quality && s.quality < cur.quality;
  return !!s.torrentId && s.sizeBytes! <= cur.sizeBytes! * 1.2 && (s.seeders ?? 0) >= Math.max(20, (cur.seeders ?? 0) * 3);
}

/** The best-ranked copy that is easier to keep up with than the one that stops; null when there is none. */
export function steadierCopy(current: StreamInfo, ranked: StreamInfo[], failed: string[], bad: string[], ok: (s: StreamInfo) => boolean = () => true): StreamInfo | null {
  return nextBetter(current, ranked.filter((s) => ok(s) && easier(s, current)), failed, bad);
}
