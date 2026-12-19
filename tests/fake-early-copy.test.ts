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
  const more = [fake, { ...fake, title: 'Dune Part Three 2026 2160p AMZN WEB-DL' }, { ...fake, title: 'Dune Part Three 2026 720p WEBRip' }];
  const later = qualityGateDecision(more, 'Dune: Part Three', more, new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10));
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

test('in its cinema run, a copy that does not say where it came from is taken for a recording', () => {
  const real = new Date();
  const day = (n: number) => new Date(real.getTime() - n * 864e5).toISOString().slice(0, 10);
  const mk = (title: string) => ({ name: 'EXT', title });
  const cams = [mk('Ebenezer.2026 mp4 1080p'), mk('Ebenezer.2026.D.TS.1080p'), mk('Ebenezer 2026 HC 1080p WEB-DL AAC5 1 H 264-DUDU')];
  const d = qualityGateDecision(cams, 'Ebenezer', cams, day(37));
  assert.equal(d.blocked, true);
  const withWeb = [mk('Ebenezer.2026 mp4 1080p'), mk('Ebenezer.2026.1080p.AMZN.WEB-DL.DDP5.1.H.264'), mk('Ebenezer.2026.2160p.WEB-DL'), mk('Ebenezer.2026.720p.WEBRip')];
  const d2 = qualityGateDecision(withWeb, 'Ebenezer', withWeb, day(37));
  assert.equal(d2.blocked, false);
  assert.match(d2.selected.title, /WEB-DL/);
  const other = [mk('Ebenezer.2026 mp4 1080p'), mk('Der Medicus 2 (2025) [720p] [BRRip] [XviD]')];
  assert.equal(qualityGateDecision(other, 'Ebenezer', other, day(37)).blocked, true); // a different film is not a real copy
  // an old film: untagged copies are fine
  assert.equal(qualityGateDecision([mk('Old.Film.1999 mp4 1080p')], 'Old Film', undefined, day(400)).blocked, false);
  // a streaming film already out digitally: untagged is fine
  assert.equal(qualityGateDecision([mk('Proxies 2026 1080p')], 'Proxies', undefined, day(37), day(37)).blocked, false);
});

test('the player may not fall back to an untagged copy in the cinema run, even when a real copy exists', () => {
  const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const mk = (title: string) => ({ name: 'EXT', title });
  const untagged = mk('Ebenezer.2026 mp4 1080p');
  const web = mk('Ebenezer.2026.1080p.AMZN.WEB-DL.DDP5.1.H.264');
  const all = [untagged, web, mk('Ebenezer.2026.2160p.WEB-DL'), mk('Ebenezer.2026.720p.WEBRip')];
  const d = qualityGateDecision(all, 'Ebenezer', all, day(37));
  assert.equal(d.blocked, false);
  assert.equal(d.ok(web), true);
  assert.equal(d.ok(untagged), false); // the player shows the gate instead of playing it (failover included)
  // too early for any digital copy: nothing may play without asking
  const early = qualityGateDecision([web], 'Ebenezer', [web], day(3));
  assert.equal(early.ok(web), false);
  // an old film: untagged is fine
  assert.equal(qualityGateDecision([untagged], 'Ebenezer', [untagged], day(400)).ok(untagged), true);
});
