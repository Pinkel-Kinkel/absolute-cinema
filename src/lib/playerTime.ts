/** A replacement source has no usable media clock until its metadata/buffer arrives. */
export function playbackTime(mediaTime: number, shift: number, pending: number | null, duration = 0) {
  const time = pending ?? shift + (Number.isFinite(mediaTime) ? mediaTime : 0);
  return Math.max(0, duration > 0 ? Math.min(duration, time) : time);
}

/** Probe is the full file; a fragmented MP4's duration is only the current fragment. */
export function playbackDuration(probe: number, direct: number, known: number, runtime: number) {
  if (Number.isFinite(probe) && probe > 0) return probe;
  return Math.max(...[direct, known, runtime].map((n) => Number.isFinite(n) && n > 0 ? n : 0));
}

export interface FrameDropWindow {
  startedAt: number;
  dropped: number;
  total: number;
}

export interface FrameDropSample {
  now: number;
  dropped: number;
  total: number;
}

/**
 * Evaluates getVideoPlaybackQuality over continuous 6-second playing windows.
 * Triggers when dropped/total > 8% with at least minFrames rendered in the window.
 */
export function evaluateFrameDrops(
  win: FrameDropWindow | null,
  sample: FrameDropSample,
  opts: { windowMs?: number; threshold?: number; minFrames?: number } = {},
): { trigger: boolean; nextWindow: FrameDropWindow } {
  const windowMs = opts.windowMs ?? 6000;
  const threshold = opts.threshold ?? 0.08;
  const minFrames = opts.minFrames ?? 60;
  const fresh: FrameDropWindow = { startedAt: sample.now, dropped: sample.dropped, total: sample.total };
  if (!win || sample.total < win.total || sample.dropped < win.dropped || sample.now < win.startedAt) {
    return { trigger: false, nextWindow: fresh };
  }
  if (sample.now - win.startedAt < windowMs) {
    return { trigger: false, nextWindow: win };
  }
  const deltaTotal = sample.total - win.total;
  const deltaDropped = sample.dropped - win.dropped;
  if (deltaTotal >= minFrames && deltaDropped / deltaTotal > threshold) {
    return { trigger: true, nextWindow: fresh };
  }
  return { trigger: false, nextWindow: fresh };
}
