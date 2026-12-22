import test from 'node:test';
import assert from 'node:assert/strict';
import { clearProfileBlobHistory, mergeProfileBlob, watchLogKey } from '../src/api/accountSyncCore.ts';

test('history cleared in a second profile stays cleared when the cloud still holds the old copy', () => {
  const item = { id: 'tt1', type: 'movie', name: 'Made Up' };
  const entry = { item, lastVideoId: 'tt1', position: 10, duration: 100, updatedAt: 1000, finished: false, videos: { tt1: { position: 10, duration: 100, finished: false, updatedAt: 1000 } } };
  const log = { date: '2026-01-01', at: 1000, itemId: 'tt1', videoId: 'tt1', type: 'movie', name: 'Made Up' };
  const cloud = { ...mergeProfileBlob(null, null), history: { entries: { tt1: entry }, clearedAt: 0 }, watchLog: { [watchLogKey(log as any)]: { entry: log, deleted: false, updatedAt: 1000 } } } as any;
  const merged = mergeProfileBlob(clearProfileBlobHistory(cloud, 2000), cloud, 3000);
  assert.deepEqual(merged.history.entries, {});
  assert.equal(merged.history.clearedAt, 2000);
  assert.equal(Object.values(merged.watchLog).filter((e: any) => !e.deleted).length, 0);
});
