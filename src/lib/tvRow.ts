/** TV rows draw only the posters on screen plus a few ahead of the remote; the rest join as the remote gets near. */
export const TV_ROW_FIRST = 10;
export const TV_ROW_AHEAD = 8;

/** How many posters a row draws once the remote is on number `focused` (never fewer than it already draws). */
export function tvRowLimit(current: number, focused: number, total: number): number {
  return Math.min(Math.max(total, 0), Math.max(current, TV_ROW_FIRST, focused < 0 ? 0 : focused + 1 + TV_ROW_AHEAD));
}

/** A held arrow key: skip repeats that queued up behind a slow frame or come faster than the screen can follow. */
export const TV_REPEAT_MS = 90;
export function skipRepeat(opts: { repeat: boolean; now: number; stamp: number; lastMoveAt: number }): boolean {
  if (!opts.repeat) return false;
  return opts.now - opts.lastMoveAt < TV_REPEAT_MS || opts.now - opts.stamp > 150;
}
