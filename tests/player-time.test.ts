import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackTime, playbackDuration } from '../src/lib/playerTime.ts';

test('audio replacement ignores the outgoing clock until the new source is ready', () => {
  assert.equal(playbackTime(811, 811, 811, 1476), 811);
  assert.equal(playbackTime(0, 811, null, 1476), 811);
  assert.equal(playbackTime(4, 811, null, 1476), 815);
  // A nonzero MP4 origin is subtracted once, also on repeated switches and seeks.
  assert.equal(playbackTime(103, 811 - 100, null, 1476), 814);
  assert.equal(playbackTime(103, 814, 814, 1476), 814);
  assert.equal(playbackTime(0, 814, null, 1476), 814);
  assert.equal(playbackTime(814, 0, 814, 1476), 814);
  assert.equal(playbackTime(820, 0, null, 1476), 820);
});

test('full probe duration wins over fragment length and inaccurate runtime', () => {
  assert.equal(playbackDuration(1476, 20, 1622, 1800), 1476);
  assert.equal(playbackDuration(0, Infinity, 1476, 0), 1476);
  assert.equal(playbackDuration(0, 0, 0, 1440), 1440);
  assert.equal(playbackTime(900, 811, null, 1476), 1476);
  assert.equal(playbackTime(NaN, 811, null), 811);
});
