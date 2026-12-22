import test from 'node:test';
import assert from 'node:assert/strict';
import { dropList, freeBytes, pickStore } from '../server/torrentStore.mjs';

const GB = 1024 ** 3;

test('torrents go to the drive with room, not to a nearly full system drive', () => {
  const room: Record<string, number> = { temp: 4 * GB, data: 900 * GB };
  assert.equal(pickStore(['temp', 'data'], (d: string) => room[d]), 'data');
  room.temp = 200 * GB;
  assert.equal(pickStore(['temp', 'data'], (d: string) => room[d]), 'temp');
  assert.equal(pickStore(['temp', 'data'], (d: string) => ({ temp: 9 * GB, data: 5 * GB })[d]!), 'temp');
  assert.ok(freeBytes(process.cwd() + '/no/such/folder') > 0);
});

test('a film being read is never dropped; an abandoned copy goes soon after another one plays', () => {
  const min = 60_000, now = 100 * min;
  const film = { streams: 1, lastUse: now - 90 * min }, dead = { streams: 0, lastUse: now - 3 * min }, fresh = { streams: 0, lastUse: now - min };
  assert.deepEqual(dropList([film, dead, fresh], now, 10 * min, 2 * min), [dead]);
  assert.deepEqual(dropList([dead], now, 10 * min, 2 * min), []); // paused, nothing else playing
  assert.deepEqual(dropList([{ ...dead, lastUse: now - 11 * min }], now, 10 * min, 2 * min).length, 1);
});
