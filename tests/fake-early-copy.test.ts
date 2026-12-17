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
