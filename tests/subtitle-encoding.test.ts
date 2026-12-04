// Hebrew subtitles that arrive already garbled ('ìà éëåì') are turned back into Hebrew.
// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
import { repairHebrewMojibake, decodeSubtitleBytes } from '../src/core/subtitles.ts';

const hebrew = '1\n00:14:25,000 --> 00:14:28,000\nלא יכול. מצטער. הבאת אותה\nעל "עלובי החיים".\n\n2\n00:14:30,000 --> 00:14:32,000\nאני צריך להחזיר כמה קלטות וידאו, שלום.\n';
const cp1255 = new TextDecoder('windows-1255');
const toCp1255 = (s: string) => {
  const table = new Map<string, number>();
  for (let b = 0; b < 256; b++) table.set(cp1255.decode(new Uint8Array([b])), b);
  return new Uint8Array([...s].map((ch) => table.get(ch) ?? 0x3f));
};

test('Windows-1255 Hebrew read as Windows-1252 is repaired', () => {
  const garbled = new TextDecoder('windows-1252').decode(toCp1255(hebrew));
  assert.match(garbled, /ìà éëåì/);
  assert.equal(repairHebrewMojibake(garbled), hebrew);
  // The same garbled text served as UTF-8 by a subtitle proxy.
  assert.equal(decodeSubtitleBytes(new TextEncoder().encode(garbled), 'eng'), hebrew);
});

test('real Hebrew, English and French subtitles are left alone', () => {
  assert.equal(repairHebrewMojibake(hebrew), hebrew);
  const english = '1\n00:00:01,000 --> 00:00:02,000\nI have to return some videotapes.\n';
  assert.equal(repairHebrewMojibake(english), english);
  const french = '1\n00:00:01,000 --> 00:00:02,000\nJe dois rendre des cassettes vidéo. Ça a été très agréable, à bientôt.\n'.repeat(5);
  assert.equal(repairHebrewMojibake(french), french);
});

test('a subtitle whose lines are hours late is aligned to another subtitle', async () => {
  const { align, worthApplying, applyAlignment } = await import('../src/lib/subsync.ts');
  // Reference lines at irregular times through a 100 minute film; the broken file has every line 12 300 s late.
  const starts: number[] = [];
  let t = 150;
  for (let i = 0; i < 300; i++) { t += 4 + ((i * 7919) % 17); starts.push(t); }
  const reference = starts.map((s) => ({ s, e: s + 2, t: 'ref' }));
  const broken = starts.filter((_, i) => i % 5 !== 0).map((s) => ({ s: s + 12300.4, e: s + 12302.4, t: 'line' }));
  const a = align(broken, reference);
  assert.ok(worthApplying(a, broken, reference));
  const fixed = applyAlignment(broken, a!);
  assert.ok(Math.abs(fixed[0].s - starts[1]) < 0.15, `first line at ${fixed[0].s}, expected ${starts[1]}`);
});

test('timing families: a Hebrew file 11 s late is moved to the family the matching release uses', async () => {
  const { pickTimingShift } = await import('../src/lib/subsync.ts');
  // Real case: 'You Can See Everything' — English files in two families 11.06 s apart, Hebrew in the late one.
  const starts: number[] = [];
  let t = 2.1;
  for (let i = 0; i < 400; i++) { t += 3 + ((i * 7919) % 13); starts.push(t); }
  const famA = starts.map((s) => ({ s, e: s + 2, t: 'a' }));
  const famB = starts.map((s) => ({ s: s + 11.06, e: s + 13.06, t: 'b' }));
  const hebrew = starts.filter((_, i) => i % 3 !== 0).map((s) => ({ s: s + 11.08, e: s + 13.08, t: 'he' }));
  // The file named after the playing copy (release score 5) is in family A.
  const shift = pickTimingShift(hebrew, [{ cues: famA, release: 5 }, { cues: famB, release: 1 }, { cues: famB, release: 1 }]);
  assert.ok(shift && Math.abs(shift.offset + 11.08) < 0.15, `shift ${shift?.offset}`);
  // Already in the winning family -> nothing to do.
  assert.equal(pickTimingShift(famA, [{ cues: famA, release: 5 }, { cues: famB, release: 1 }]), null);
});
