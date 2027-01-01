// Single pre-first-frame loading budget per title visit: caps total wait time and automatic
// torrent-engine switches across the slow-source watchdog, source errors and torrent stats polling.

export const LOAD_BUDGET_MS = 60_000;
export const LOAD_BUDGET_EXTENDED_MS = 120_000;
export const MAX_TORRENT_SWITCHES = 3;
export const TORRENT_DOWNLOADING_BPS = 150_000;
export const TORRENT_DEAD_BPS = 20_000;
export const TORRENT_DEAD_POLLS = 3;
export const TORRENT_SLOW_POLLS = 5;

export interface LoadBudgetConfig {
  baseMs?: number;
  extendedMs?: number;
  maxTorrentSwitches?: number;
  downloadingBps?: number;
  deadBps?: number;
  deadPolls?: number;
  slowPolls?: number;
}

export interface LoadBudget {
  started: boolean;
  done: boolean;
  exhausted: boolean;
  elapsedMs: number;
  runningSince: number | null;
  paused: boolean;
  torrentSwitches: number;
  lastDownBps: number;
  deadPolls: number;
  slowPolls: number;
  switchToastShown: boolean;
}

export interface LoadProgress {
  buffered?: boolean;
}

export function createLoadBudget(): LoadBudget {
  return {
    started: false,
    done: false,
    exhausted: false,
    elapsedMs: 0,
    runningSince: null,
    paused: false,
    torrentSwitches: 0,
    lastDownBps: 0,
    deadPolls: 0,
    slowPolls: 0,
    switchToastShown: false,
  };
}

export function elapsedBudgetMs(b: LoadBudget, now: number): number {
  if (!b.started || b.runningSince === null) return b.elapsedMs;
  return b.elapsedMs + Math.max(0, now - b.runningSince);
}

/** Starts the visit budget once streams arrived and a first copy is set. */
export function startLoadBudget(b: LoadBudget, now: number, paused = false): LoadBudget {
  if (b.started || b.done || b.exhausted) return b;
  return { ...b, started: true, paused, runningSince: paused ? null : now };
}

/** Pauses or resumes elapsed counting (page hidden, quality gate, sources sheet, debrid preparing). */
export function setBudgetPaused(b: LoadBudget, paused: boolean, now: number): LoadBudget {
  if (b.done || b.exhausted) return b;
  if (!b.started) return b.paused === paused ? b : { ...b, paused };
  if (paused) {
    if (b.paused && b.runningSince === null) return b;
    return { ...b, elapsedMs: elapsedBudgetMs(b, now), runningSince: null, paused: true };
  }
  if (!b.paused && b.runningSince !== null) return b;
  return { ...b, runningSince: now, paused: false };
}

/** Resets per-copy torrent stats without resetting the visit's elapsed time or switch count. */
export function onCopyChanged(b: LoadBudget): LoadBudget {
  if (b.lastDownBps === 0 && b.deadPolls === 0 && b.slowPolls === 0) return b;
  return { ...b, lastDownBps: 0, deadPolls: 0, slowPolls: 0 };
}

/** Freezes the budget once the first frame is shown; post-first-frame playback is unaffected. */
export function markFirstFrame(b: LoadBudget, now: number): LoadBudget {
  if (b.done) return b;
  return { ...b, elapsedMs: elapsedBudgetMs(b, now), runningSince: null, done: true };
}

export function exhaustLoadBudget(b: LoadBudget, now: number): LoadBudget {
  if (b.done) return b;
  return { ...b, elapsedMs: elapsedBudgetMs(b, now), runningSince: null, exhausted: true };
}

/** True when the current copy is downloading at >= 150 KB/s or the video already buffered data. */
export function hasRealProgress(b: LoadBudget, progress?: LoadProgress, cfg?: LoadBudgetConfig): boolean {
  const downloadingBps = cfg?.downloadingBps ?? TORRENT_DOWNLOADING_BPS;
  return b.lastDownBps >= downloadingBps || Boolean(progress?.buffered);
}

export function budgetLimitMs(b: LoadBudget, progress?: LoadProgress, cfg?: LoadBudgetConfig): number {
  return hasRealProgress(b, progress, cfg)
    ? (cfg?.extendedMs ?? LOAD_BUDGET_EXTENDED_MS)
    : (cfg?.baseMs ?? LOAD_BUDGET_MS);
}

export function isBudgetExpired(
  b: LoadBudget,
  now: number,
  progress?: LoadProgress,
  cfg?: LoadBudgetConfig,
): boolean {
  if (!b.started || b.done) return false;
  if (b.exhausted) return true;
  return elapsedBudgetMs(b, now) >= budgetLimitMs(b, progress, cfg);
}

/** Milliseconds until the current deadline, or null when inactive/paused/done. */
export function remainingBudgetMs(
  b: LoadBudget,
  now: number,
  progress?: LoadProgress,
  cfg?: LoadBudgetConfig,
): number | null {
  if (!b.started || b.done || b.exhausted || b.paused || b.runningSince === null) return null;
  return Math.max(0, budgetLimitMs(b, progress, cfg) - elapsedBudgetMs(b, now));
}

/**
 * Authorizes an automatic switch to another copy before the first frame.
 * Stops once 60 s elapsed or after 3 automatic switches on the torrent engine, whichever comes first.
 */
export function recordAutoSwitch(
  b: LoadBudget,
  now: number,
  opts: { isTorrent: boolean },
  cfg?: LoadBudgetConfig,
): { allowed: boolean; reason?: 'time' | 'switches'; next: LoadBudget } {
  if (b.done) return { allowed: true, next: b };
  if (b.exhausted) return { allowed: false, reason: 'time', next: b };
  const baseMs = cfg?.baseMs ?? LOAD_BUDGET_MS;
  const elapsed = elapsedBudgetMs(b, now);
  if (b.started && elapsed >= baseMs) {
    return {
      allowed: false,
      reason: 'time',
      next: { ...b, elapsedMs: elapsed, runningSince: null, exhausted: true },
    };
  }
  const maxSwitches = cfg?.maxTorrentSwitches ?? MAX_TORRENT_SWITCHES;
  if (opts.isTorrent && b.torrentSwitches >= maxSwitches) {
    return {
      allowed: false,
      reason: 'switches',
      next: { ...b, elapsedMs: elapsed, runningSince: null, exhausted: true },
    };
  }
  return {
    allowed: true,
    next: {
      ...b,
      torrentSwitches: b.torrentSwitches + (opts.isTorrent ? 1 : 0),
      lastDownBps: 0,
      deadPolls: 0,
      slowPolls: 0,
    },
  };
}

/**
 * Records one 5 s torrent stats poll. Gives up after 3 dead polls (< 20 KB/s, 15 s)
 * or 5 slow polls (< 150 KB/s, 25 s), or stops immediately if the visit budget expired.
 */
export function recordTorrentPoll(
  b: LoadBudget,
  downBps: number,
  now: number,
  progress?: LoadProgress,
  cfg?: LoadBudgetConfig,
): { action: 'continue' | 'switch' | 'stop'; reason?: 'dead' | 'slow' | 'time'; next: LoadBudget } {
  if (b.done) return { action: 'continue', next: b };
  if (b.exhausted) return { action: 'stop', reason: 'time', next: b };
  if (b.paused) return { action: 'continue', next: b };
  const down = Number.isFinite(downBps) && downBps > 0 ? downBps : 0;
  const downloadingBps = cfg?.downloadingBps ?? TORRENT_DOWNLOADING_BPS;
  const deadBps = cfg?.deadBps ?? TORRENT_DEAD_BPS;
  const deadLimit = cfg?.deadPolls ?? TORRENT_DEAD_POLLS;
  const slowLimit = cfg?.slowPolls ?? TORRENT_SLOW_POLLS;
  const deadPolls = down < deadBps ? b.deadPolls + 1 : 0;
  const slowPolls = down < downloadingBps ? b.slowPolls + 1 : 0;
  const updated: LoadBudget = { ...b, lastDownBps: down, deadPolls, slowPolls };
  if (isBudgetExpired(updated, now, progress, cfg)) {
    return {
      action: 'stop',
      reason: 'time',
      next: { ...updated, elapsedMs: elapsedBudgetMs(updated, now), runningSince: null, exhausted: true },
    };
  }
  if (deadPolls >= deadLimit) return { action: 'switch', reason: 'dead', next: updated };
  if (slowPolls >= slowLimit) return { action: 'switch', reason: 'slow', next: updated };
  return { action: 'continue', next: updated };
}

/** Allows at most one 'switching' toast per visit before the first frame. */
export function consumeSwitchToast(b: LoadBudget): { show: boolean; next: LoadBudget } {
  if (b.done) return { show: true, next: b };
  if (b.switchToastShown) return { show: false, next: b };
  return { show: true, next: { ...b, switchToastShown: true } };
}
