// Where torrent data is written, and which torrents may be dropped. Kept apart from the engine so it can be tested.
import fs from 'node:fs';
import path from 'node:path';

const ROOMY = 30 * 1024 ** 3; // enough for a couple of big films

/** Free bytes on the drive holding this path (its nearest existing parent), or 0 when unknown. */
export function freeBytes(p) {
  for (let d = path.resolve(p); ; d = path.dirname(d)) {
    try { const s = fs.statfsSync(d); return s.bavail * s.bsize; } catch { if (d === path.dirname(d)) return 0; }
  }
}

/** The first folder whose drive is roomy, else the one with the most room: a small system drive is never filled up. */
export function pickStore(candidates, free = freeBytes) {
  const sized = candidates.map((dir) => ({ dir, room: free(dir) }));
  return (sized.find((c) => c.room >= ROOMY) || sized.reduce((a, b) => (b.room > a.room ? b : a))).dir;
}

/**
 * Torrents to drop now. One being read is never dropped. Unused ones go after idleMs, and sooner (switchMs)
 * once something else is playing: a copy the player gave up on would keep taking bandwidth and disk.
 */
export function dropList(entries, now, idleMs, switchMs) {
  return entries.filter((e) => {
    if (e.streams > 0) return false;
    const unused = now - e.lastUse;
    return unused > idleMs || (unused > switchMs && entries.some((o) => o !== e && o.streams > 0));
  });
}
