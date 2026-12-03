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
