import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWatchOrder, episodesWatched, orderWatchEntries } from '../src/lib/watchOrder.ts';
import type { Episode, HistoryEntry, Meta } from '../src/types';
import type { FItem, Franchise } from '../src/api/franchise';

const ep = (season: number, released?: string, episode = 1): Episode => ({ id: `show:${season}:${episode}`, season, episode, title: 'Episode', released });
const film = (imdb: string, date: string, en = imdb): FItem => ({ imdb, date, year: date.slice(0, 4), en, he: null, type: 'movie' });
const franchise = (films: FItem[] = [], related: FItem[] = []): Franchise => ({ films, related, collection: [], next: null, prev: null });
const show: Meta = { id: 'show', imdbId: 'tt1', type: 'series', name: 'Demon Slayer', seasons: [0, 1, 2, 3, 4],
  episodes: [ep(0, '2018-01-01'), ep(1, '2019-04-06'), ep(2, '2021-12-05'), ep(2, '2022-02-13', 2), ep(3, '2023-04-09'), ep(4, '2024-05-12')] };

test('Demon Slayer-like seasons interleave with films, using full dates and air-year ranges', () => {
  const result = buildWatchOrder({ meta: show, lang: 'en', selectedSeason: 2,
    franchise: franchise([film('castle', '2025-07-18', 'Infinity Castle'), film('train', '2020-10-16', 'Mugen Train')]),
    seasons: { 2: { he: 'רובע הבידור', en: 'Entertainment District' } } });
  assert.deepEqual(result.map((e) => e.season ?? e.id), [1, 'train', 2, 3, 4, 'castle', 0]);
  assert.equal(result[2].years, '2021–2022');
  assert.equal(result[2].name, 'Entertainment District');
  assert.deepEqual(result.filter((e) => e.current).map((e) => e.season), [2]);
});

test('Dexter-like franchise follows release order, not prequel story chronology', () => {
  const meta: Meta = { ...show, name: 'Dexter', seasons: [1, 2, 3, 4, 5, 6, 7, 8],
    episodes: Array.from({ length: 8 }, (_, i) => ep(i + 1, `${2006 + i}-09-01`)) };
  const related = [film('resurrection', '2025-07-11'), film('original-sin', '2024-12-13'), film('new-blood', '2021-11-07')]
    .map((f) => ({ ...f, type: 'series' as const }));
  const result = buildWatchOrder({ meta, lang: 'en', franchise: franchise([], related) });
  assert.deepEqual(result.map((e) => e.season ?? e.id), [1, 2, 3, 4, 5, 6, 7, 8, 'new-blood', 'original-sin', 'resurrection']);
});

test('season zero and OVAs always come after ordinary entries, including unknown dates', () => {
  const result = buildWatchOrder({ meta: show, lang: 'en', franchise: franchise([
    film('ova', '2010-01-01', 'Demon Slayer OVA'), { ...film('unknown', ''), year: null },
  ]) });
  assert.deepEqual(result.slice(-3).map((e) => e.season ?? e.id), ['unknown', 'ova', 0]);
  const snapshot = result.map((e) => e.key);
  orderWatchEntries(result);
  assert.deepEqual(result.map((e) => e.key), snapshot, 'ordering never mutates inputs');
});

test('duplicates and current franchise title are omitted; movie date breaks same-year ties', () => {
  const meta: Meta = { id: 'tmdb:movie:1', imdbId: 'tt1', type: 'movie', name: 'Current', releaseDate: '2020-06-01', year: '2020' };
  const fr = franchise([film('later', '2020-09-01')]);
  fr.collection = [film('later', '2020-09-01'), film('tt1', '2020-06-01'), film('earlier', '2020-02-01')];
  const result = buildWatchOrder({ meta, lang: 'en', franchise: fr });
  assert.deepEqual(result.map((e) => e.id), ['earlier', meta.id, 'later']);
  assert.equal(result.filter((e) => e.current).length, 1);
});

test('season metadata supplies missing dates and Hebrew titles with English fallback', () => {
  const result = buildWatchOrder({ meta: { ...show, episodes: [], seasons: [1, 2] }, lang: 'he',
    seasons: { 1: { he: 'התחלה', en: 'Beginning', year: '2019' }, 2: { he: null, en: 'District', year: '2021' } } });
  assert.deepEqual(result.map((e) => [e.name, e.years]), [['התחלה', '2019'], ['District', '2021']]);
});

test('watched requires all known episodes, never just the latest finished episode', () => {
  const progress = { finished: true, position: 1200, duration: 1200, updatedAt: 1 };
  const h: HistoryEntry = { item: show, finished: true, lastVideoId: 'show:2:2', position: 1200, duration: 1200, updatedAt: 1,
    videos: { 'show:2:2': progress } };
  const result = buildWatchOrder({ meta: show, lang: 'en', history: { show: h } });
  assert.equal(result.find((e) => e.season === 2)?.watched, false);
  h.videos['show:2:1'] = progress;
  assert.equal(episodesWatched(show.episodes!.filter((e) => e.season === 2), h), true);
  assert.equal(episodesWatched([], h), false);
  const movie: Meta = { id: 'movie', type: 'movie', name: 'Film' };
  assert.equal(buildWatchOrder({ meta: movie, lang: 'en', history: { movie: { ...h, item: movie } } })[0].watched, true);
});

test('a spin-off with only one loaded season is not marked fully watched', () => {
  const other: Meta = { ...show, id: 'other', seasons: [1, 2], episodes: [ep(1, '2020-01-01')] };
  const h: HistoryEntry = { item: other, finished: true, lastVideoId: 'show:1:1', position: 1, duration: 1, updatedAt: 1,
    videos: { 'show:1:1': { finished: true, position: 1, duration: 1, updatedAt: 1 } } };
  const result = buildWatchOrder({ meta: show, lang: 'en', history: { other: h }, relatedMeta: { other },
    franchise: franchise([], [{ ...film('other', '2020'), type: 'series' }]) });
  assert.equal(result.find((e) => e.id === 'other')?.watched, false);
});
