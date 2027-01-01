import { test } from 'node:test';
import assert from 'node:assert/strict';
import { continueList, nextUp, stillFollowed } from '../src/lib/nextUp.ts';
import { historyEntries, historyFor, historyIds, markedByHand, setTmdbLookup } from '../src/lib/historyIndex.ts';
import { watchedFakeCopy } from '../src/lib/qualityGate.ts';

const NOW = new Date('2026-12-30T12:00:00Z');
const at = NOW.getTime() - 864e5;
const vid = (n: number, s = 1) => `tt100:${s}:${n}`;
const seen = { position: 3000, duration: 3000, finished: true, updatedAt: at };
const show = (eps: number[], extra: any = {}): any => ({
  item: { id: 'tt100', type: 'series', name: 'Show', year: '2026' }, lastVideoId: vid(eps[eps.length - 1]), season: 1, episode: eps[eps.length - 1],
  position: 3000, duration: 3000, finished: true, updatedAt: at, videos: Object.fromEntries(eps.map((n) => [vid(n), seen])), ...extra,
});
const running = { lastEpisodeToAir: { season: 1, episode: 2, airDate: '2026-12-27' }, nextEpisodeToAir: { season: 1, episode: 3, airDate: '2027-01-03' }, seasons: [{ season: 1, episodeCount: 8 }] };

test('every aired episode watched, more to come: not done, stays in Continue Watching with the date', () => {
  const h = show([1, 2]);
  const n = nextUp(h, running, NOW)!;
  assert.deepEqual(n, { kind: 'soon', season: 1, episode: 3, airDate: '2027-01-03' });
  const [c] = continueList([{ ...h, finished: false }], new Map([['tt100', n]]), NOW.getTime());
  assert.equal(c.entry.lastVideoId, vid(3));
  assert.equal(c.next!.kind, 'soon');
});
test('an episode that is out and not watched is offered next, also across seasons', () => {
  assert.deepEqual(nextUp(show([1]), running, NOW), { kind: 'episode', season: 1, episode: 2, airDate: '2026-12-27' });
  const two = { lastEpisodeToAir: { season: 2, episode: 1, airDate: '2026-12-20' }, seasons: [{ season: 1, episodeCount: 2 }, { season: 2, episodeCount: 6 }] };
  const n = nextUp(show([1, 2]), two, NOW)!;
  assert.equal(n.kind, 'episode');
  assert.deepEqual([(n as any).season, (n as any).episode], [2, 1]);
});
test('a finished series is done and leaves the row', () => {
  const n = nextUp(show([1, 2]), { lastEpisodeToAir: { season: 1, episode: 2, airDate: '2026-01-01' }, seasons: [{ season: 1, episodeCount: 2 }], ended: true }, NOW)!;
  assert.equal(n.kind, 'done');
  assert.equal(continueList([show([1, 2])], new Map([['tt100', n]])).length, 0);
});
test('nothing is claimed without air dates', () => {
  assert.equal(nextUp(show([1]), null, NOW), null);
  assert.equal(nextUp(undefined, running, NOW), null);
});
test('stored series entries carry finished from their last episode: that must not hide the next one', () => {
  const h = show([1]);
  assert.equal(h.finished, true);
  assert.ok(stillFollowed({ ...h, updatedAt: Date.now() }));
  assert.equal(continueList([h], new Map([['tt100', nextUp(h, running, NOW)!]]), NOW.getTime()).length, 1);
});
test('one title under two ids is one history', () => {
  setTmdbLookup((id) => (id === 'tt1' ? 'tmdb:movie:7' : undefined));
  const e = (item: any, updatedAt: number, finished: boolean): any => ({ item, lastVideoId: item.id, position: 100, duration: 1000, finished, updatedAt, videos: { [item.id]: { position: 100, duration: 1000, finished, updatedAt } } });
  const history = { tt1: e({ id: 'tt1', type: 'movie', name: 'A', year: '2020' }, 1, true), 'tmdb:movie:7': e({ id: 'tmdb:movie:7', tmdbId: 7, type: 'movie', name: 'B' }, 2, false) };
  assert.equal(historyEntries(history).length, 1);
  assert.equal(historyFor(history, { id: 'tmdb:movie:7', type: 'movie' })!.finished, true);
  assert.deepEqual(historyIds(history, { id: 'tt1', type: 'movie' }).sort(), ['tmdb:movie:7', 'tt1']);
  assert.equal(historyFor(history, { id: 'tmdb:series:7', type: 'series' }), undefined);
  setTmdbLookup(() => undefined);
});
test('a film marked by hand while in cinemas counts as watched; a few minutes of a fake copy do not', () => {
  const released = '2026-12-20';
  const base = { item: { id: 'tt5', type: 'movie', name: 'C', released }, lastVideoId: 'tt5', updatedAt: at };
  const hand: any = { ...base, position: 0, duration: 0, finished: true, videos: { tt5: { position: 0, duration: 0, finished: true, updatedAt: at } } };
  const played: any = { ...base, position: 60, duration: 6000, finished: false, videos: { tt5: { position: 60, duration: 6000, finished: false, updatedAt: at } } };
  assert.ok(markedByHand(hand));
  assert.equal(watchedFakeCopy(hand), false);
  assert.equal(markedByHand(played), false);
  assert.equal(watchedFakeCopy(played), true);
});
test('Continue Watching: the last thing watched comes first, a new episode of another series does not pass it', () => {
  const H = 36e5;
  const one = (id: string, updatedAt: number, extra: any = {}): any => ({ ...show([1, 2]), item: { id, type: 'series', name: id, year: '2026' }, updatedAt, lastVideoId: `${id}:1:2`, videos: { [`${id}:1:1`]: seen, [`${id}:1:2`]: seen }, ...extra });
  const t = NOW.getTime();
  const waiting = one('tt1', t - H), older = one('tt2', t - 50 * H), film = one('tt3', t - 9 * H, { item: { id: 'tt3', type: 'movie', name: 'F' }, lastVideoId: 'tt3', finished: false, position: 900, duration: 6000, videos: {} });
  const next = new Map<string, any>([['tt1', { kind: 'soon', season: 1, episode: 3, airDate: '2027-01-05' }], ['tt2', { kind: 'episode', season: 1, episode: 3, airDate: '2026-12-30' }]]);
  assert.deepEqual(continueList([older, film, waiting], next, t).map((c) => c.entry.item.id), ['tt1', 'tt3', 'tt2']);
});
test('a season watched to its end leaves the row until the next season is out', () => {
  const t = NOW.getTime(), h = show([1, 2]);
  const row = (n: any) => continueList([h], new Map([['tt100', n]]), t).length;
  assert.equal(row({ kind: 'soon', season: 2, episode: 1, airDate: '2027-01-10' }), 0);
  assert.equal(row({ kind: 'soon', season: 1, episode: 3, airDate: '2027-07-01' }), 0);
  assert.equal(row({ kind: 'episode', season: 2, episode: 1, airDate: '2026-12-29' }), 1);
});
