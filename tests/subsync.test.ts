import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { align, alignTimingCandidate, applyAlignment, pickTimingShift, worthApplying } from '../src/lib/subsync.ts';

// real Interstellar subtitle timings (start/end only, no text)
const fx: Record<string, [number, number][]> = JSON.parse(readFileSync(new URL('./fixtures/interstellar-timing.json', import.meta.url), 'utf8'));
const cues = (k: string) => fx[k].map(([s, e]) => ({ s, e, t: '' }));
const HDA = cues('heb|Interstellar.2014.1080p.BluRay.DTS.x264-HDA');
const DAA = cues('heb|Interstellar.2014.1080p.BluRay.x264-DAA');
const RARBG = cues('heb|Interstellar.2014.1080p.BluRay.H264.AAC-RARBG');
const ENG = cues('eng|Interstellar.2014.DVDSCR.XviD-EVO.srt');

function inSync(a: { s: number }[], ref: { s: number }[], tol = 0.15) {
  const r = ref.map((c) => c.s);
  let ok = 0;
  for (const c of a) if (r.some((x) => Math.abs(x - c.s) < tol)) ok++;
  return ok / a.length;
}

test('recovers a shift of 3.2 s', () => {
  const moved = HDA.map((c) => ({ ...c, s: c.s + 3.2, e: c.e + 3.2 }));
  const a = align(moved, HDA)!;
  assert.ok(Math.abs(a.offset + 3.2) < 0.06, `offset ${a.offset}`);
  assert.equal(a.ratio, 1);
  assert.ok(worthApplying(a, moved, HDA));
  assert.ok(inSync(applyAlignment(moved, a), HDA) > 0.95);
});

test('recovers a 25 fps / 23.976 fps speed difference plus a shift', () => {
  const r = 25 / 23.976;
  const moved = HDA.map((c) => ({ ...c, s: c.s * r - 1.5, e: c.e * r - 1.5 }));
  const a = align(moved, HDA)!;
  assert.ok(Math.abs(a.ratio - 1 / r) < 0.001, `ratio ${a.ratio}`);
  assert.ok(inSync(applyAlignment(moved, a), HDA) > 0.9);
});

test('two Hebrew subtitles of different releases: finds the 0.2 s between them', () => {
  const a = align(RARBG, DAA)!;
  assert.ok(Math.abs(a.offset - 0.2) < 0.06, `offset ${a.offset}`);
  assert.equal(a.ratio, 1);
});

test('Hebrew aligned to an English reference (timing only, across languages)', () => {
  const moved = DAA.map((c) => ({ ...c, s: c.s + 7, e: c.e + 7 }));
  const base = align(DAA, ENG)!;
  const a = align(moved, ENG)!;
  assert.ok(a.confidence > 0.25, `confidence ${a.confidence}`);
  assert.ok(Math.abs((a.offset - base.offset) + 7) < 0.15, `moved ${a.offset} base ${base.offset}`);
});

test('a subtitle already in sync is left alone', () => {
  const a = align(DAA, cues('heb|Interstellar.2014.1080p.BluRay.x264-YIFY'))!;
  assert.equal(worthApplying(a, DAA, cues('heb|Interstellar.2014.1080p.BluRay.x264-YIFY')), false);
});

test('cached partial-reference alignment preserves the winning timing family', () => {
  const shifted = HDA.map((c) => ({ ...c, s: c.s + 11, e: c.e + 11 }));
  const candidates = [
    { cues: HDA.slice(0, 500), release: 1000 },
    { cues: shifted, release: 0 },
  ];
  const cached = candidates.map((c) => ({ ...c, alignment: alignTimingCandidate(shifted, c.cues) }));
  assert.deepEqual(pickTimingShift(shifted, cached), pickTimingShift(shifted, candidates));
  assert.ok(Math.abs(pickTimingShift(shifted, cached)!.offset + 11) < 0.06);
});


