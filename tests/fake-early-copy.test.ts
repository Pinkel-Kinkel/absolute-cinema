import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityGateDecision, tooEarlyForDigital } from '../src/lib/qualityGate.ts';

const now = new Date('2026-12-18T15:00:00Z');
test('a film still in cinemas has no real digital copy', () => {
  assert.equal(tooEarlyForDigital('2026-12-18', now), true); // opens today
  assert.equal(tooEarlyForDigital('2026-12-25', now), true); // not out yet
  assert.equal(tooEarlyForDigital('2026-12-05', now), true); // 13 days
  assert.equal(tooEarlyForDigital('2026-11-20', now), false); // 4 weeks: WEB-DLs can exist
  assert.equal(tooEarlyForDigital(undefined, now), false);
});

test('this early, even a 1080p WEB-DL is held back as not real yet', () => {
  const fake = { name: 'Torrentio\n1080p', title: 'Dune Part Three 2026 1080p WEB-DL x264' };
  const d = qualityGateDecision([fake], 'Dune: Part Three', [fake], new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10));
  assert.equal(d.blocked, true);
  const later = qualityGateDecision([fake], 'Dune: Part Three', [fake], new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10));
  assert.equal(later.blocked, false);
});

test('a streaming film (out digitally on day one) is not held back', () => {
  assert.equal(tooEarlyForDigital('2026-12-11', now), true);
  assert.equal(tooEarlyForDigital('2026-12-11', now, '2026-12-11'), false);
  assert.equal(tooEarlyForDigital('2026-12-11', now, '2027-01-20'), true); // digital date still ahead
});

test('locked play button text', async () => {
  const { lockedPlayText } = await import('../src/lib/release.ts');
  assert.match(lockedPlayText('2026-12-16', 'he', now) || '', /בקולנוע/);
  assert.match(lockedPlayText('2027-01-10', 'en', now) || '', /Not out yet/);
  assert.equal(lockedPlayText('2026-10-01', 'en', now), null);
  assert.equal(lockedPlayText('2026-12-11', 'en', now, '2026-12-11'), null);
});

test('progress saved on a fake early copy is not shown as watching', async () => {
  const { watchedFakeCopy } = await import('../src/lib/qualityGate.ts');
  const at = Date.parse('2026-12-17T20:00:00Z');
  assert.equal(watchedFakeCopy({ item: { type: 'movie', released: '2026-12-16' }, updatedAt: at }), true);
  assert.equal(watchedFakeCopy({ item: { type: 'movie', released: '2026-12-16' }, updatedAt: at }, true), false); // streaming film
  assert.equal(watchedFakeCopy({ item: { type: 'movie', released: '2026-10-01' }, updatedAt: at }), false);
  assert.equal(watchedFakeCopy({ item: { type: 'series', released: '2026-12-16' }, updatedAt: at }), false);
});
