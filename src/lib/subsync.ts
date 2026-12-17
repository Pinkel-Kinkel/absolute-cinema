// Aligns a subtitle to a reference subtitle that is known to match the video (same file hash or
// same release). Works across languages: only the timing of the lines is compared.
// Finds a shift (seconds) and a speed ratio (for 23.976 / 24 / 25 fps releases).
import type { Cue } from '../types';

export interface Alignment {
  offset: number; ratio: number; matched: number; confidence: number;
  /** when the timing jumps part-way (an opening or a scene cut in one release): from target time `from` on, use `offset` */
  segments?: { from: number; offset: number }[];
}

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

function lowerBound(sorted: number[], x: number) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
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
      for (let i = lowerBound(ref, t - 300); i < ref.length; i++) {
        const r = ref[i];
        const d = r - t;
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
  if (best && best.confidence < 0.97) {
    const segments = findSegments(target.map((c) => c.s).sort((a, b) => a - b), ref, best);
    if (segments) {
      const tgtAll = sample(target.map((c) => c.s), 600);
      const hits = tgtAll.filter((t0) => {
        const t = t0 * best!.ratio + offsetAt(segments, t0);
        return Math.abs(nearest(ref, t) - t) < 0.35;
      }).length;
      if (hits >= best.matched + Math.max(10, tgtAll.length * 0.05)) best = { ...best, segments, matched: hits, confidence: hits / tgtAll.length };
    }
  }
  return best;
}

const WINDOW = 120; // seconds of target per local check

function localShift(starts: number[], ref: number[], ratio: number, around: number) {
  const votes = new Map<number, number>();
  for (const t0 of starts) {
    const t = t0 * ratio + around;
    for (let i = lowerBound(ref, t - 30); i < ref.length && ref[i] - t <= 30; i++) {
      const bin = Math.round((ref[i] - t) * 10);
      votes.set(bin, (votes.get(bin) || 0) + 1);
    }
  }
  let bestBin = 0, bestVotes = -1;
  for (const [bin, v] of votes) {
    const v3 = v + (votes.get(bin - 1) || 0) + (votes.get(bin + 1) || 0);
    if (v3 > bestVotes || (v3 === bestVotes && Math.abs(bin) < Math.abs(bestBin))) { bestVotes = v3; bestBin = bin; }
  }
  let off = around + bestBin / 10;
  const gaps: number[] = [];
  for (const t0 of starts) {
    const t = t0 * ratio + off;
    const g = nearest(ref, t) - t;
    if (Math.abs(g) < 0.5) gaps.push(g);
  }
  if (gaps.length) { gaps.sort((a, b) => a - b); off += gaps[gaps.length >> 1]; }
  const hits = starts.filter((t0) => Math.abs(nearest(ref, t0 * ratio + off) - (t0 * ratio + off)) < 0.35).length;
  return { off, hits };
}

/** Local shifts per two-minute stretch; a lasting jump (kept for 2+ stretches) becomes a new segment. */
function findSegments(tgt: number[], ref: number[], a: Alignment): { from: number; offset: number }[] | null {
  if (tgt.length < 40) return null;
  const wins: { from: number; off: number; ok: boolean; hits: number }[] = [];
  for (let i = 0; i < tgt.length;) {
    const from = tgt[i];
    let j = i;
    while (j < tgt.length && tgt[j] < from + WINDOW) j++;
    const part = tgt.slice(i, j);
    const { off, hits } = localShift(part, ref, a.ratio, a.offset);
    wins.push({ from, off, hits, ok: part.length >= 6 && hits >= part.length * 0.5 });
    i = j;
  }
  const good = wins.filter((w) => w.ok);
  if (good.length < 3) return null;
  // group runs of similar shifts; a run must hold two stretches to count (one odd stretch is noise)
  const runs: { from: number; offs: number[]; hits: number }[] = [];
  for (const w of good) {
    const last = runs[runs.length - 1];
    if (last && Math.abs(median(last.offs) - w.off) < 0.4) { last.offs.push(w.off); last.hits += w.hits; }
    else runs.push({ from: w.from, offs: [w.off], hits: w.hits });
  }
  const kept = runs.filter((r) => r.offs.length >= 2 || r.hits >= 20); // a short piece before the opening still counts
  if (kept.length < 2) return null;
  const merged: { from: number; offset: number }[] = [];
  for (const r of kept) {
    const offset = Math.round(median(r.offs) * 100) / 100;
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.offset - offset) < 0.4) continue;
    merged.push({ from: merged.length ? r.from : -Infinity, offset });
  }
  if (merged.length < 2) return null;
  // the jump sits somewhere inside a two-minute stretch: move each border to the line where it really happens
  const fits = (t0: number, off: number) => { const t = t0 * a.ratio + off; return Math.abs(nearest(ref, t) - t) < 0.35; };
  for (let k = 1; k < merged.length; k++) {
    const lo = merged[k].from - WINDOW, hi = merged[k].from + WINDOW;
    const near = tgt.filter((t) => t >= lo && t <= hi);
    let bestCut = merged[k].from, bestScore = -1;
    for (const cut of near) {
      let sc = 0;
      for (const t of near) sc += fits(t, t < cut ? merged[k - 1].offset : merged[k].offset) ? 1 : 0;
      if (sc > bestScore) { bestScore = sc; bestCut = cut; }
    }
    merged[k].from = bestCut;
  }
  return merged;
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function offsetAt(segments: { from: number; offset: number }[], t: number) {
  let off = segments[0].offset;
  for (const sg of segments) if (t >= sg.from) off = sg.offset;
  return off;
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
  if (a.segments?.length) {
    const segs = a.segments;
    return cues.map((c) => { const o = offsetAt(segs, c.s); return { ...c, s: c.s * a.ratio + o, e: c.e * a.ratio + o }; });
  }
  return cues.map((c) => ({ ...c, s: c.s * a.ratio + a.offset, e: c.e * a.ratio + a.offset }));
}

/**
 * Subtitle files for one film often come in a few timing families (releases with and without a
 * studio logo differ by ~11 s). Without a hash-matched file we let the candidates vote: each one is
 * aligned against `target`, alignments that agree (same ratio, offsets within 0.6 s) form a family,
 * and the family with the best release match (then the most members) wins. Returns the shift to apply
 * to `target`, or null when it already sits in the winning family or nothing is conclusive.
 */
export function alignTimingCandidate(target: Cue[], reference: Cue[]): Alignment | null {
  if (!reference.length) return null;
  const lo = reference[0].s - 400, hi = reference[reference.length - 1].e + 400;
  const part = target.filter((x) => x.s >= lo && x.s <= hi);
  return align(part.length >= 20 ? part : target, reference);
}

export function pickTimingShift(target: Cue[], candidates: { cues: Cue[]; release: number; alignment?: Alignment | null }[]): Alignment | null {
  const votes: { a: Alignment; release: number }[] = [];
  for (const c of candidates) {
    if (!c.cues.length) continue;
    // a partial reference (the first minutes of an embedded track still being extracted) is compared
    // with the same stretch of the target only, give or take a few minutes of shift
    const a = c.alignment === undefined ? alignTimingCandidate(target, c.cues) : c.alignment;
    if (a && a.confidence >= 0.3 && a.matched >= 25) votes.push({ a, release: c.release });
  }
  if (!votes.length) return null;
  const families: { members: typeof votes; release: number }[] = [];
  for (const v of votes) {
    const fam = families.find((f) => f.members[0].a.ratio === v.a.ratio && Math.abs(f.members[0].a.offset - v.a.offset) < 0.6);
    if (fam) { fam.members.push(v); fam.release = Math.max(fam.release, v.release); } else families.push({ members: [v], release: v.release });
  }
  families.sort((x, y) => y.release - x.release || y.members.length - x.members.length);
  const best = families[0].members.sort((x, y) => y.a.confidence - x.a.confidence)[0].a;
  if (best.ratio === 1 && Math.abs(best.offset) < 0.3) return null;
  return best;
}
