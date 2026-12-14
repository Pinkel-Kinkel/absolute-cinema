import test from 'node:test';
import assert from 'node:assert/strict';
import { isOldManualMark } from '../src/store.ts';
import type { AppState, WatchLogEntry } from '../src/types.ts';

const entry = (date: string, videoId = 'v'): WatchLogEntry => ({ date, at: Date.parse(date), itemId: 'tt1', videoId, type: 'series', name: 'x' });
const history = (v: { position: number; duration: number }) =>
  ({ tt1: { videos: { v: { ...v, finished: true, updatedAt: 1 } } } }) as unknown as AppState['history'];

test('old manual marks (no playback, March..Dec 14 2026) are recognised', () => {
  assert.equal(isOldManualMark(entry('2026-12-05'), history({ position: 0, duration: 0 })), true);
  assert.equal(isOldManualMark(entry('2026-06-26'), history({ position: 0, duration: 0 })), true);
});

test('real viewings, the Stremio import and later entries stay', () => {
  assert.equal(isOldManualMark(entry('2026-12-05'), history({ position: 1400, duration: 1440 })), false);
  assert.equal(isOldManualMark(entry('2021-05-01'), history({ position: 0, duration: 0 })), false);
  assert.equal(isOldManualMark(entry('2026-02-23'), history({ position: 0, duration: 0 })), false);
  assert.equal(isOldManualMark(entry('2026-12-20'), history({ position: 0, duration: 0 })), false);
  assert.equal(isOldManualMark(entry('2026-07-01', 'other'), history({ position: 0, duration: 0 })), false);
});
