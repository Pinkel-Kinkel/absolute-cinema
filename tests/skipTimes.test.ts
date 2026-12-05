import test from 'node:test';
import assert from 'node:assert/strict';
import { aniskipToSkips, chaptersToSkips, episodeEndPlan, locateMalEpisode, mergeSkips } from '../src/lib/skipTimes.ts';

test('file chapters: named opening and ending are used, generic chapters never', () => {
  const s = chaptersToSkips([
    { start: 0, end: 92, title: 'Prologue' },
    { start: 92, end: 182, title: 'Opening' },
    { start: 182, end: 1300, title: 'Part A' },
    { start: 1300, end: 1390, title: 'Ending' },
    { start: 1390, end: 1420, title: 'Preview' },
  ], 1420);
  assert.deepEqual(s.intro, { start: 92, end: 182 });
  assert.equal(s.credits, 1300);
  assert.deepEqual(chaptersToSkips([{ start: 0, end: 90, title: 'Chapter 1' }, { start: 90, end: 1400, title: 'Chapter 2' }], 1420), {});
});

test('AniSkip opening is used only when the file has the same length (same cut)', () => {
  const r = [
    { interval: { startTime: 60, endTime: 150 }, skipType: 'op', episodeLength: 1421 },
    { interval: { startTime: 1317, endTime: 1414 }, skipType: 'ed', episodeLength: 1421 },
  ];
  assert.deepEqual(aniskipToSkips(r, 1420.2).intro, { start: 60, end: 150 });
  assert.equal(aniskipToSkips(r, 1420.2).credits, 1317);
  // 8 s longer file: the opening is offered with an 8 s safety margin on both sides, so whichever way
  // the copy is shifted the skip lands inside the opening and never past it; credits from the end
  const longer = aniskipToSkips(r, 1429);
  assert.deepEqual(longer.intro, { start: 68, end: 142 });
  assert.equal(longer.credits, 1429 - (1421 - 1317));
  for (const shift of [-8, 0, 8]) assert.ok(longer.intro!.end <= 150 + shift, 'never skips past the real end of the opening');
  // very different file: nothing at all
  assert.deepEqual(aniskipToSkips(r, 1500), {});
});

test('chapters win over AniSkip', () => {
  const m = mergeSkips({ intro: { start: 10, end: 100 }, source: 'chapters' }, { intro: { start: 0, end: 90 }, credits: 1300, source: 'aniskip' });
  assert.deepEqual(m.intro, { start: 10, end: 100 });
  assert.equal(m.credits, 1300);
});

test('an episode maps to the MyAnimeList entry that was airing then, with its own number', () => {
  const entries = [{ id: 1, from: '2012-10-06', episodes: 26 }, { id: 2, from: '2014-04-05', episodes: 24 }, { id: 3, from: '2014-09-20', episodes: 24 }];
  const all = [
    ...Array.from({ length: 26 }, (_, i) => ({ id: `s1e${i + 1}`, season: 1, episode: i + 1, released: `2013-0${1 + (i % 9)}-01` })),
    ...Array.from({ length: 48 }, (_, i) => ({ id: `s2e${i + 1}`, season: 2, episode: i + 1, released: new Date(Date.UTC(2014, 3, 5 + i * 7)).toISOString() })),
  ] as any[];
  const ep25 = all.find((e) => e.id === 's2e25');
  const loc = locateMalEpisode(entries, all, ep25);
  assert.equal(loc?.malId, 3);
  assert.equal(loc?.number, 1);
  assert.equal(locateMalEpisode(entries, all, all.find((e) => e.id === 's2e3'))?.number, 3);
});

test("a short 'Intro' chapter (cold open) is not the opening; the 'Opening' chapter is", () => {
  const s = chaptersToSkips([
    { start: 0, end: 34, title: 'Intro' },
    { start: 34, end: 124, title: 'Opening' },
    { start: 124, end: 1350, title: 'Episode' },
  ], 1474);
  assert.deepEqual(s.intro, { start: 34, end: 124 });
  assert.equal(chaptersToSkips([{ start: 0, end: 34, title: 'Intro' }, { start: 34, end: 1474, title: 'Episode' }], 1474).intro, undefined);
});

test('the next-episode countdown waits for the real end, not the end credits (JoJo: credits 21:44, ends 23:44)', () => {
  const plan = episodeEndPlan({ credits: 1303.9, creditsEnd: 1406.6 }, 1424);
  assert.equal(plan.offerAt, 1303.9); // a button to tap from the credits on
  assert.equal(plan.countdownAt, 1416); // the countdown only in the last 8 s
  const noInfo = episodeEndPlan({}, 2600);
  assert.equal(noInfo.offerAt, 2555);
  assert.equal(noInfo.countdownAt, 2592);
});
