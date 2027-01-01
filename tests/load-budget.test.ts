import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOAD_BUDGET_EXTENDED_MS,
  LOAD_BUDGET_MS,
  MAX_TORRENT_SWITCHES,
  TORRENT_DEAD_BPS,
  TORRENT_DOWNLOADING_BPS,
  consumeSwitchToast,
  createLoadBudget,
  elapsedBudgetMs,
  exhaustLoadBudget,
  hasRealProgress,
  isBudgetExpired,
  markFirstFrame,
  onCopyChanged,
  recordAutoSwitch,
  recordTorrentPoll,
  remainingBudgetMs,
  setBudgetPaused,
  startLoadBudget,
} from '../src/lib/loadBudget.ts';

test('budget stays inactive until started, then expires at 60 s', () => {
  let b = createLoadBudget();
  assert.equal(isBudgetExpired(b, 999_000), false);
  assert.equal(remainingBudgetMs(b, 1000), null);

  b = startLoadBudget(b, 10_000);
  assert.equal(elapsedBudgetMs(b, 10_000), 0);
  assert.equal(isBudgetExpired(b, 69_999), false);
  assert.equal(remainingBudgetMs(b, 69_999), 1);
  assert.equal(isBudgetExpired(b, 10_000 + LOAD_BUDGET_MS), true);
  assert.equal(remainingBudgetMs(b, 10_000 + LOAD_BUDGET_MS), 0);
});

test('time while paused (hidden, quality gate, sources sheet) does not count', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  b = setBudgetPaused(b, true, 20_000);
  assert.equal(elapsedBudgetMs(b, 500_000), 20_000);
  assert.equal(isBudgetExpired(b, 500_000), false);
  assert.equal(remainingBudgetMs(b, 500_000), null);

  b = setBudgetPaused(b, false, 500_000);
  assert.equal(remainingBudgetMs(b, 500_000), 40_000);
  assert.equal(isBudgetExpired(b, 539_999), false);
  assert.equal(isBudgetExpired(b, 540_000), true);

  // Starting while paused holds the clock until resumed.
  let p = startLoadBudget(createLoadBudget(), 1000, true);
  assert.equal(elapsedBudgetMs(p, 90_000), 0);
  p = setBudgetPaused(p, false, 90_000);
  assert.equal(remainingBudgetMs(p, 90_000), LOAD_BUDGET_MS);
});

test('automatic switching stops after 3 torrent switches or 60 s, whichever comes first', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  for (let i = 1; i <= MAX_TORRENT_SWITCHES; i++) {
    const r = recordAutoSwitch(b, i * 5000, { isTorrent: true });
    assert.equal(r.allowed, true);
    b = r.next;
    assert.equal(b.torrentSwitches, i);
  }
  const blocked = recordAutoSwitch(b, 20_000, { isTorrent: true });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'switches');
  assert.equal(blocked.next.exhausted, true);

  // Non-torrent switches do not burn torrent switches, but still stop at 60 s.
  let h = startLoadBudget(createLoadBudget(), 0);
  for (let i = 1; i <= 5; i++) {
    const r = recordAutoSwitch(h, i * 10_000, { isTorrent: false });
    assert.equal(r.allowed, true);
    h = r.next;
  }
  assert.equal(h.torrentSwitches, 0);
  const late = recordAutoSwitch(h, LOAD_BUDGET_MS, { isTorrent: false });
  assert.equal(late.allowed, false);
  assert.equal(late.reason, 'time');
});

test('real progress extends the current copy up to 120 s, but never allows new switches past 60 s', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  const p = recordTorrentPoll(b, TORRENT_DOWNLOADING_BPS, 55_000);
  assert.equal(p.action, 'continue');
  b = p.next;
  assert.equal(hasRealProgress(b), true);
  assert.equal(isBudgetExpired(b, 60_000), false);
  assert.equal(isBudgetExpired(b, 119_999), false);
  assert.equal(isBudgetExpired(b, LOAD_BUDGET_EXTENDED_MS), true);

  // Switching is still disallowed once 60 s elapsed.
  assert.equal(recordAutoSwitch(b, 65_000, { isTorrent: true }).allowed, false);

  // Dropping below 150 KB/s after 60 s without video buffer stops immediately.
  const stalled = recordTorrentPoll(b, 10_000, 65_000, { buffered: false });
  assert.equal(stalled.action, 'stop');
  assert.equal(stalled.reason, 'time');
  assert.equal(stalled.next.exhausted, true);

  // Video element buffering also extends up to 120 s even with 0 torrent speed.
  let v = startLoadBudget(createLoadBudget(), 0);
  assert.equal(isBudgetExpired(v, 90_000, { buffered: true }), false);
  assert.equal(isBudgetExpired(v, 120_000, { buffered: true }), true);
});

test('dead torrent (< 20 KB/s for 3 polls) gives up after 15 s; slow torrent after 25 s', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  let r = recordTorrentPoll(b, 0, 5_000);
  assert.equal(r.action, 'continue');
  r = recordTorrentPoll(r.next, TORRENT_DEAD_BPS - 1, 10_000);
  assert.equal(r.action, 'continue');
  r = recordTorrentPoll(r.next, 5_000, 15_000);
  assert.equal(r.action, 'switch');
  assert.equal(r.reason, 'dead');

  // Slow (>= 20 KB/s, < 150 KB/s) survives 3 polls and gives up on the 5th (25 s).
  let s = startLoadBudget(createLoadBudget(), 0);
  for (let i = 1; i <= 4; i++) {
    const step = recordTorrentPoll(s, 50_000, i * 5_000);
    assert.equal(step.action, 'continue');
    s = step.next;
  }
  const fifth = recordTorrentPoll(s, 50_000, 25_000);
  assert.equal(fifth.action, 'switch');
  assert.equal(fifth.reason, 'slow');

  // A fast poll resets both dead and slow counters; paused polls are ignored.
  let m = startLoadBudget(createLoadBudget(), 0);
  m = recordTorrentPoll(m, 0, 5_000).next;
  m = recordTorrentPoll(m, 0, 10_000).next;
  m = recordTorrentPoll(m, TORRENT_DOWNLOADING_BPS, 15_000).next;
  assert.equal(m.deadPolls, 0);
  assert.equal(m.slowPolls, 0);
  m = setBudgetPaused(m, true, 16_000);
  const ignored = recordTorrentPoll(m, 0, 21_000);
  assert.equal(ignored.action, 'continue');
  assert.equal(ignored.next.deadPolls, 0);
});

test('onCopyChanged clears per-copy stats while keeping visit elapsed time, switches, and toast flag', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  b = recordTorrentPoll(b, 200_000, 10_000).next;
  b = consumeSwitchToast(b).next;
  b = recordAutoSwitch(b, 15_000, { isTorrent: true }).next;
  b = recordTorrentPoll(b, 5_000, 20_000).next;
  b = onCopyChanged(b);
  assert.equal(b.lastDownBps, 0);
  assert.equal(b.deadPolls, 0);
  assert.equal(b.slowPolls, 0);
  assert.equal(b.torrentSwitches, 1);
  assert.equal(b.switchToastShown, true);
  assert.equal(elapsedBudgetMs(b, 20_000), 20_000);
});

test('first frame freezes the budget and leaves post-first-frame playback untouched', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  b = markFirstFrame(b, 12_000);
  assert.equal(b.done, true);
  assert.equal(isBudgetExpired(b, 999_000), false);
  assert.equal(remainingBudgetMs(b, 999_000), null);
  assert.equal(recordAutoSwitch(b, 999_000, { isTorrent: true }).allowed, true);
  assert.equal(recordTorrentPoll(b, 0, 999_000).action, 'continue');
  assert.equal(consumeSwitchToast(b).show, true);
  assert.equal(exhaustLoadBudget(b, 999_000).exhausted, false);
});

test('at most one switching toast is shown per visit before the first frame', () => {
  let b = startLoadBudget(createLoadBudget(), 0);
  const first = consumeSwitchToast(b);
  assert.equal(first.show, true);
  const second = consumeSwitchToast(first.next);
  assert.equal(second.show, false);
  const third = consumeSwitchToast(second.next);
  assert.equal(third.show, false);
});
