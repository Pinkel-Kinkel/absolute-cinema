import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualityGateDecision, qualityGateReason, isProbedClip, cacheQualityGate, readQualityGate } from '../src/lib/qualityGate.ts';
import { formatQualityBadge } from '../src/lib/failover.ts';

const source = (filename: string) => ({ name: 'Addon 1080p', title: '', filename });
test('all cinema recording and screener tags require consent despite resolution', () => {
  for (const tag of ['TELESYNC', 'TS', 'HDTS', 'TC', 'CAM', 'HQCAM', 'SCR', 'SCREENER']) {
    const decision = qualityGateDecision([source(`Film.1080p.${tag}.mkv`)]);
    assert.equal(decision.blocked, true, tag);
    assert.equal(decision.reason, 'cam', tag);
  }
});
test('bonus clips and Extras path segments are never silently selected', () => {
  for (const filename of ['Opening Day Stage Greeting.mkv', 'Featurette.mkv', 'Trailer.mkv', 'Sample.mkv', 'Disc/Extras/01.mkv', 'Disc\\Extras\\01.mkv']) {
    assert.equal(qualityGateDecision([source(filename)], 'Jujutsu Kaisen: Execution').reason, 'extra', filename);
  }
  assert.equal(qualityGateReason(source('The Interview.2014.WEB-DL.mkv'), 'The Interview'), null);
});
test('proper copy wins; empty sources do not falsely claim CAM; mixed unsafe sources stay gated', () => {
  const cam = source('Film.TS.mkv'), proper = source('Film.WEB-DL.mkv');
  assert.equal(qualityGateDecision([cam, proper]).selected, proper);
  assert.equal(qualityGateDecision([cam, proper]).blocked, false);
  assert.equal(qualityGateDecision([]).blocked, false);
  assert.equal(qualityGateDecision([cam, source('Stage Greeting.mkv')]).blocked, true);
  assert.equal(qualityGateDecision([source('Film.KORSUB.mkv')]).reason, 'hardsub');
});
test('probe catches short clips without treating missing/invalid runtime as evidence', () => {
  assert.equal(isProbedClip(1200, 7200), true);
  for (const duration of [undefined, NaN, Infinity, 0, 7000]) assert.equal(isProbedClip(duration, 7200), false);
  assert.equal(isProbedClip(1200), false);
});
test('bad-copy badges survive probe dimensions and transcoding', () => {
  for (const qualityLabel of ['CAM', 'EXTRA', 'HC']) assert.equal(formatQualityBadge({ stream: { qualityLabel }, probedVideo: { height: 2160 }, transcodedH264: true }), qualityLabel);
});
test('cache is scoped by type and episode, expires, and clears when a proper copy appears', () => {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value) } });
  try {
    cacheQualityGate('movie', 'tt1', { blocked: true, reason: 'cam' });
    assert.equal(readQualityGate('movie', 'tt1')?.blocked, true);
    assert.equal(readQualityGate('series', 'tt1'), null);
    assert.equal(readQualityGate('movie', 'tt1:1:1'), null);
    cacheQualityGate('movie', 'tt1', { blocked: false, reason: null });
    assert.equal(readQualityGate('movie', 'tt1')?.blocked, false);
    const key = [...values.keys()][0];
    values.set(key, JSON.stringify({ blocked: true, reason: 'cam', checkedAt: Date.now() - 86400001 }));
    assert.equal(readQualityGate('movie', 'tt1'), null);
    values.set(key, '{');
    assert.equal(readQualityGate('movie', 'tt1'), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete (globalThis as any).localStorage;
  }
});

test('an untagged re-upload the same size as a TELESYNC copy is gated as CAM', async () => {
  const { qualityGateDecision, qualityGateReason } = await import('../src/lib/qualityGate.ts');
  const gb = 1024 ** 3;
  const untagged = { name: 'Torrentio 1080p', title: 'Jujutsu Kaisen Execution 2025 1080p', filename: 'Jujutsu Kaisen Execution 2025 1080p.mp4', sizeBytes: 4.56 * gb };
  const ts = { name: 'Torrentio TeleSync', title: 'Jujutsu Kaisen Execution 2025 1080p TELESYNC x264-RGB', sizeBytes: 4.561 * gb };
  const extra = { name: 'Play', title: 'Extras/Shibuya Incident x Culling Game - Opening Day Stage Greeting.mkv', sizeBytes: 3.8 * gb };
  assert.equal(qualityGateReason(untagged, 'JUJUTSU KAISEN: Execution'), null);
  assert.equal(qualityGateReason(untagged, 'JUJUTSU KAISEN: Execution', [untagged, ts, extra]), 'cam');
  const gate = qualityGateDecision([untagged, extra, ts], 'JUJUTSU KAISEN: Execution');
  assert.equal(gate.blocked, true);
  // A different-size untagged copy is still treated as proper.
  const web = { name: 'Torrentio 1080p', title: 'Jujutsu Kaisen Execution 2025 1080p', sizeBytes: 2.1 * gb };
  assert.equal(qualityGateDecision([web, ts], 'JUJUTSU KAISEN: Execution').blocked, false);
});
