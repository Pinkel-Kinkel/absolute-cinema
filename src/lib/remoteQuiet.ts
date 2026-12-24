import { startTransition } from 'react';

/**
 * TV: work that only refreshes what is already on screen (ratings, names, a newer copy of a row) waits until the
 * remote rests, then lands together. Arriving between presses, each piece redrew the row under the moving focus.
 */
export const QUIET_MS = 280;
const MAX_WAIT_MS = 3000;
let lastKeyAt = -Infinity;
let firstAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let queue: (() => void)[] = [];

/** Pure: how long the waiting work still waits (0 = run now). */
export function quietDelay(now: number, lastKey: number, queuedSince: number): number {
  if (now - queuedSince >= MAX_WAIT_MS) return 0;
  return Math.max(0, Math.min(lastKey + QUIET_MS - now, queuedSince + MAX_WAIT_MS - now));
}

function run() {
  timer = undefined;
  const wait = quietDelay(performance.now(), lastKeyAt, firstAt);
  if (wait > 0) { timer = setTimeout(run, wait); return; }
  const jobs = queue;
  queue = [];
  startTransition(() => { for (const job of jobs) job(); });
}

export function whenRemoteQuiet(job: () => void) {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains('tv')) { job(); return; }
  if (!queue.length) firstAt = performance.now();
  queue.push(job);
  timer ??= setTimeout(run, quietDelay(performance.now(), lastKeyAt, firstAt));
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', () => { lastKeyAt = performance.now(); }, true);
}
