import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityGateDecision } from '../src/lib/qualityGate.ts';

const day = 864e5;
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * day).toISOString().slice(0, 10);
const copy = (name: string, gb: number) => ({ name: 'Add-on 1080p', title: name, sizeBytes: gb * 1e9 });

test('a new film with only two properly named copies and no digital release is held as a recording', () => {
  const d = qualityGateDecision([copy('Some.Film.2026.1080p.WEB-DL.x264', 2.1), copy('Some.Film.2026.1080p.WEB-DL.H264-X', 4.4)], 'Some Film', undefined, iso(120));
  assert.equal(d.blocked, true);
  assert.equal(d.reason, 'cam');
  assert.equal(d.ok(copy('Some.Film.2026.1080p.WEB-DL.x264', 2.1)), false);
});

test('the same copy of one file counted once (same size)', () => {
  const d = qualityGateDecision([copy('Some.Film.2026.1080p.WEB-DL', 2.1), copy('Some Film 2026 1080p WEB-DL', 2.1), copy('Some.Film.2026.1080p.WEB-DL.mkv', 2.1)], 'Some Film', undefined, iso(120));
  assert.equal(d.blocked, true);
});

test('three distinct proper copies pass', () => {
  const d = qualityGateDecision([copy('Some.Film.2026.1080p.WEB-DL', 2.1), copy('Some.Film.2026.1080p.AMZN.WEB-DL', 8.3), copy('Some.Film.2026.2160p.WEB-DL', 20)], 'Some Film', undefined, iso(120));
  assert.equal(d.blocked, false);
});

test('a scarce film already out digitally, or an older film, is not held', () => {
  const one = [copy('Some.Film.2026.1080p.WEB-DL', 2.1)];
  assert.equal(qualityGateDecision(one, 'Some Film', undefined, iso(120), iso(10)).blocked, false);
  assert.equal(qualityGateDecision(one, 'Some Film', undefined, iso(400)).blocked, false);
  assert.equal(qualityGateDecision(one, 'Some Film').blocked, false);
});
