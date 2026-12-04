// Aligns a subtitle to a reference subtitle that is known to match the video (same file hash or
// same release). Works across languages: only the timing of the lines is compared.
// Finds a shift (seconds) and a speed ratio (for 23.976 / 24 / 25 fps releases).
import type { Cue } from '../types';

export interface Alignment { offset: number; ratio: number; matched: number; confidence: number }

const RATIOS = [1, 25 / 23.976, 23.976 / 25, 24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25];

function nearest(sorted: number[], x: number) {
  let lo = 0, hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1; else hi = mid;
  }
  const a = sorted[lo], b = sorted[lo - 1];
  return b !== undefined && Math.abs(b - x) < Math.abs(a - x) ? b : a;
}

function sample<T>(list: T[], n: number) {
  if (list.length <= n) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

export function align(target: Cue[], reference: Cue[]): Alignment | null {
  if (target.length < 20 || reference.length < 20) return null;
  const ref = reference.map((c) => c.s).sort((a, b) => a - b);
  const tgt = sample(target.map((c) => c.s), 600);
  const tgtFirst = Math.min(...target.map((c) => c.s));
  let best: Alignment | null = null;
  for (const ratio of RATIOS) {
    // Files that start hours off (03:26:39 on the first line of a 1:42 film) are first moved so their
    // first lines meet; the ±5 minute vote below then finds the exact shift.
    const base = Math.abs(ref[0] - tgtFirst * ratio) > 240 ? ref[0] - tgtFirst * ratio : 0;
    // vote: every pair of starts within 5 minutes suggests a shift, in 0.1 s bins
    const votes = new Map<number, number>();
    for (const t0 of tgt) {
      const t = t0 * ratio + base;
      for (const r of ref) {
        const d = r - t;
        if (d < -300) continue;
        if (d > 300) break;
        const bin = Math.round(d * 10);
        votes.set(bin, (votes.get(bin) || 0) + 1);
      }
    }
    let bestBin = 0, bestVotes = -1;
    for (const [bin, v] of votes) {
      const v3 = v + (votes.get(bin - 1) || 0) + (votes.get(bin + 1) || 0);
      if (v3 > bestVotes) { bestVotes = v3; bestBin = bin; }
    }
    // refine: the median gap of the lines that now meet a reference line
    let offset = base + bestBin / 10;
    const gaps: number[] = [];
    for (const t0 of tgt) {
      const t = t0 * ratio + offset;
      const g = nearest(ref, t) - t;
      if (Math.abs(g) < 0.5) gaps.push(g);
    }
    if (gaps.length) {
      gaps.sort((a, b) => a - b);
      offset += gaps[gaps.length >> 1];
    }
    let matched = 0;
    for (const t0 of tgt) if (Math.abs(nearest(ref, t0 * ratio + offset) - (t0 * ratio + offset)) < 0.35) matched++;
    const confidence = matched / tgt.length;
    if (!best || matched > best.matched) best = { offset: Math.round(offset * 100) / 100, ratio, matched, confidence };
  }
  return best;
}

/** Use an alignment only when it is clearly better than leaving the subtitle alone. */
export function worthApplying(a: Alignment | null, target: Cue[], reference: Cue[]): a is Alignment {
  if (!a || a.confidence < 0.3 || a.matched < 25) return false;
  if (a.ratio === 1 && Math.abs(a.offset) < 0.2) return false; // already in sync
  const untouched = (() => {
    const ref = reference.map((c) => c.s).sort((x, y) => x - y);
    const tgt = sample(target.map((c) => c.s), 600);
    return tgt.filter((t) => Math.abs(nearest(ref, t) - t) < 0.35).length;
  })();
  return a.matched > untouched * 1.3 + 5;
}

export function applyAlignment(cues: Cue[], a: Alignment): Cue[] {
  return cues.map((c) => ({ ...c, s: c.s * a.ratio + a.offset, e: c.e * a.ratio + a.offset }));
}
