import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artAt, artWidth, wholeArtWidth } from '../src/lib/heroArt.ts';
import { isHolidayTitle, likesHolidayTitles } from '../src/lib/holiday.ts';
import { isStorySeries, storyKeysSeen, storyOf, storyShow, storyWatched } from '../src/lib/stories.ts';
import { midSeason } from '../src/lib/aired.ts';
import { nextUp, stillAiring } from '../src/lib/nextUp.ts';
import { qualityGateDecision } from '../src/lib/qualityGate.ts';
import { lockedPlayText } from '../src/lib/release.ts';

test('banner picture: the size the screen needs, and the whole picture', () => {
  assert.equal(artWidth(375, 1), 'w780');
  assert.equal(artWidth(1306, 1), 'w1280');
  assert.equal(artWidth(1306, 1.5), 'w1920');
  assert.equal(artWidth(1916, 2), 'original');
  assert.equal(artAt('https://wsrv.nl/?url=image.tmdb.org/t/p/w1280/a.jpg&output=webp', 1900), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w1920/a.jpg&output=webp');
  assert.equal(artAt('https://images.metahub.space/background/medium/tt1/img', 1900), 'https://images.metahub.space/background/medium/tt1/img');
  assert.ok(Math.abs(wholeArtWidth(1916, 835) - 1306) < 2);
  assert.equal(wholeArtWidth(820, 1180), 820);
});

test('Christmas films are recognised; a thriller set at Christmas is not one', () => {
  assert.ok(isHolidayTitle({ name: 'A Christmas Wish', genres: [] }));
  assert.ok(isHolidayTitle({ name: 'נס חג המולד' }));
  assert.ok(isHolidayTitle({ name: 'Snowed In', description: 'Two strangers meet at Christmas.', genres: ['Romance'] }));
  assert.ok(!isHolidayTitle({ name: 'Die Hard', description: 'A cop visits his wife on Christmas Eve.', genres: ['Action', 'Thriller'] }));
  assert.ok(isHolidayTitle({ id: 'tt4729430', name: 'קלאוס' }));
  assert.ok(isHolidayTitle({ id: 'tmdb:movie:508965', type: 'movie', tmdbId: 508965, name: 'Klaus' }));
  assert.ok(!isHolidayTitle({ id: 'tmdb:series:508965', type: 'series', tmdbId: 508965, name: 'X' }));
  const items = Object.fromEntries([1, 2, 3].map((n) => [`t${n}`, { id: `t${n}`, type: 'movie', name: `Christmas ${n}` }])) as any;
  assert.ok(likesHolidayTitles({ items, ratings: { t1: 1, t2: 1, t3: 2 } as any }));
  assert.ok(!likesHolidayTitles({ items, ratings: { t1: 1, t2: -1, t3: 2 } as any }));
});

test('Monster: each season is a series of its own', () => {
  assert.deepEqual(storyOf({ id: 'tmdb:series:225634', type: 'series' }), { imdb: 'tt13207736', season: 2 });
  assert.equal(storyOf({ id: 'tmdb:movie:225634', type: 'movie' }), undefined);
  assert.equal(storyShow('tt13207736', 3), 286801);
  assert.equal(storyShow('tt2356777', 1), undefined);
  assert.ok(isStorySeries({ id: 'tt2356777', type: 'series' }) && isStorySeries({ id: 'tmdb:series:46648', type: 'series' }));
  assert.ok(!isStorySeries({ id: 'tt2085059', type: 'series' }));
  const videos = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`tt13207736:2:${i + 1}`, { finished: true }]));
  const h = { tt13207736: { item: { id: 'tt13207736', type: 'series', name: 'Monster' }, videos } } as any;
  assert.ok(storyWatched(h, { id: 'tmdb:series:225634', type: 'series' }));
  assert.ok(!storyWatched(h, { id: 'tmdb:series:286801', type: 'series' }));
  assert.deepEqual(storyKeysSeen(h.tt13207736), ['tmdb:series:225634']);
});

test('a season in the middle of its run is not over; a long break is', () => {
  const ep = (season: number, episode: number, released?: string) => ({ id: `x:${season}:${episode}`, season, episode, released, title: '' }) as any;
  const weekly = [ep(1, 1, '2026-12-25'), ep(1, 2, '2026-12-25'), ep(1, 3, '2027-01-03')];
  assert.equal(midSeason(weekly, '2027-01-01')?.episode, 3);
  assert.equal(midSeason([ep(6, 12, '2026-12-04'), ep(6, 13, '2027-06-25')], '2027-01-01'), undefined);
  assert.equal(midSeason([ep(1, 1, '2026-12-25'), ep(2, 1, '2027-01-08')], '2027-01-01'), undefined);
  assert.equal(midSeason([ep(1, 1, '2026-12-28'), ep(1, 2)], '2027-01-01')?.episode, 2);
  assert.equal(midSeason([ep(1, 1, '2026-10-01'), ep(1, 2)], '2027-01-01'), undefined);
  const now = new Date('2027-01-01T12:00:00');
  const air = { lastEpisodeToAir: { season: 1, episode: 2, airDate: '2026-12-25' }, nextEpisodeToAir: { season: 1, episode: 3, airDate: '2027-01-03' } } as any;
  assert.ok(stillAiring({ kind: 'soon', season: 1, episode: 3, airDate: '2027-01-03' } as any, air, now));
  assert.ok(!stillAiring({ kind: 'done' } as any, air, now));
});

test('the end of one story never leads into the next', () => {
  const eps = [[1, 1], [1, 2], [2, 1]].map(([season, episode]) => ({ season, episode, released: '2024-01-01' }));
  const entry = (id: string) => ({ item: { id, type: 'series', name: 'x' }, updatedAt: 1, lastVideoId: `${id}:1:2`, season: 1, episode: 2, finished: true, position: 0, duration: 1,
    videos: { [`${id}:1:1`]: { finished: true }, [`${id}:1:2`]: { finished: true } } }) as any;
  const air = { episodes: eps, lastEpisodeToAir: { season: 2, episode: 1, airDate: '2024-01-01' } } as any;
  assert.equal(nextUp(entry('tt13207736'), air)?.kind, 'done');
  assert.equal(nextUp(entry('tt0903747'), air)?.kind, 'episode');
});

test('a film in cinemas: fakes and recordings are not a copy, real ones are', () => {
  const now = new Date('2027-01-01T12:00:00');
  const s = (title: string, filename = '', sizeBytes = 8e9) => ({ name: 'Torrentio', title, filename, sizeBytes, url: title }) as any;
  const fakes = [
    s('Dune.Part.Three.2026.1080p.WEB.h264-KOGi', 'readme/readme.mkv', 1.2e9), s('Dune Part Three (2026) (1080P)'), s('Dune Part Three 2026 1080p HDCAM'),
    s('Dune Part Three 2026 WEB-DL 1080p [Ukr Dub]'), s('Dune.Part.Three.2026.1080p.WEB-DL.LiNE'), s('Dune.Part.Three.2026.1080p.WEB-DL', '', 2.8e8),
    s('Dune.Part.Three.2026.2160p.WEB.H265-AAA', 'readme.mkv'), s('Dune.Part.Three.2026.720p.WEB.H264-BBB', 'readme.mkv'),
  ];
  const locked = qualityGateDecision(fakes, 'Dune: Part Three', fakes, '2026-12-15', undefined, now);
  assert.ok(locked.blocked);
  assert.ok(lockedPlayText('2026-12-15', 'en', now, undefined, locked));
  const real = ['NTb', 'FLUX', 'CMRG', 'KOGi', 'BYNDR', 'XEBEC', 'EVO'].map((g, i) => s(`Dune.Part.Three.2026.2160p.AMZN.WEB-DL.DDP5.1.H.265-${g}`, '', 2e10 + i * 1e9));
  const open = qualityGateDecision([...fakes, ...real], 'Dune: Part Three', [...fakes, ...real], '2026-12-15', undefined, now);
  assert.ok(!open.blocked);
  assert.ok(open.ok(real[0]) && !open.ok(fakes[0]) && !open.ok(fakes[1]));
  assert.equal(lockedPlayText('2026-12-15', 'en', now, undefined, open), null);
});
