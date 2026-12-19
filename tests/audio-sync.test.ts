// Subtitle sync from the film's sound: find the shift that puts the lines on the speech.
// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
import { bestSpeechShift, type EnergySample } from '../src/lib/audioSync.ts';

function scene(shift: number) {
  // lines every 3-9 s; the actual speech in the film is `shift` seconds later than the file says
  const cues: { s: number; e: number; t: string }[] = [];
  let t = 600;
  for (let i = 0; i < 60; i++) { const d = 1.2 + ((i * 37) % 20) / 10; cues.push({ s: t, e: t + d, t: 'x' }); t += d + 1.5 + ((i * 53) % 50) / 10; }
  const samples: EnergySample[] = [];
  for (let x = 600; x < 760; x += 0.1) {
    const talking = cues.some((c) => x >= c.s + shift && x <= c.e + shift);
    const noise = (Math.sin(x * 13.7) + 1) * 0.01;
    samples.push({ t: x, e: (talking ? 0.2 : 0.03) + noise });
  }
  return { cues, samples };
}

test('finds an 11 s lag between subtitles and speech', () => {
  const { cues, samples } = scene(11.1);
  const r = bestSpeechShift(samples, cues);
  assert.ok(r && Math.abs(r.offset - 11.1) <= 0.2, `offset ${r?.offset}`);
});

test('in-sync subtitles give a shift near zero, and silence gives no answer', () => {
  const { cues, samples } = scene(0);
  const r = bestSpeechShift(samples, cues);
  assert.ok(r && Math.abs(r.offset) <= 0.2, `offset ${r?.offset}`);
  const quiet = samples.map((s) => ({ t: s.t, e: 0.03 }));
  assert.equal(bestSpeechShift(quiet, cues), null);
});

test('falls back to global speech peak when candidate timing families miss the audio', () => {
  const { cues, samples } = scene(11.1);
  // Two wrong candidate families [0, 4.2] must not hide the real 11.1 s speech peak
  const globalHit = bestSpeechShift(samples, cues, 25, [0, 4.2]);
  assert.ok(globalHit && Math.abs(globalHit.offset - 11.1) <= 0.2, `offset ${globalHit?.offset}`);
  // When a candidate family does match, it is still picked cleanly
  const candHit = bestSpeechShift(samples, cues, 25, [0, 11.0]);
  assert.ok(candHit && Math.abs(candHit.offset - 11.1) <= 0.2, `offset ${candHit?.offset}`);
});

test('bestSpeechShift scores timing-family candidates beyond +-25 s (recap/OP offset)', () => {
  // Positive +90.2 s shift (e.g. 90 s recap/OP added) with cues spanning 450..850 s
  const cues: { s: number; e: number; t: string }[] = [];
  let t = 450;
  for (let i = 0; i < 120; i++) {
    const d = 1.2 + ((i * 37) % 20) / 10;
    cues.push({ s: t, e: t + d, t: 'x' });
    t += d + 1.5 + ((i * 53) % 50) / 10;
  }
  const makeSamples = (shift: number) => {
    const samples: EnergySample[] = [];
    for (let x = 600; x < 760; x += 0.1) {
      const talking = cues.some((c) => x >= c.s + shift && x <= c.e + shift);
      const noise = (Math.sin(x * 13.7) + 1) * 0.01;
      samples.push({ t: x, e: (talking ? 0.2 : 0.03) + noise });
    }
    return samples;
  };

  const pos = bestSpeechShift(makeSamples(90.2), cues, 25, [0, 90.0]);
  assert.ok(pos && Math.abs(pos.offset - 90.2) <= 0.2, `expected ~90.2, got ${pos?.offset}`);

  const neg = bestSpeechShift(makeSamples(-59.8), cues, 25, [0, -60.0]);
  assert.ok(neg && Math.abs(neg.offset - -59.8) <= 0.2, `expected ~-59.8, got ${neg?.offset}`);
});
