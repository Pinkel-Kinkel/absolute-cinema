import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { extractNetflixZip, parseNetflixFile, splitNetflixTitle, parseStremioLibrary, parseCsv } from '../src/lib/importers.ts';

test('splits Netflix episode titles in English and Hebrew', () => {
  assert.deepEqual(splitNetflixTitle('Breaking Bad: Season 1: Pilot'), { name: 'Breaking Bad', kind: 'series', season: 1, episodeTitle: 'Pilot', episode: undefined });
  assert.equal(splitNetflixTitle('שובר שורות: עונה 2: פרק 3').episode, 3);
  assert.equal(splitNetflixTitle('שובר שורות: עונה 2: פרק 3').season, 2);
  assert.equal(splitNetflixTitle('Mission: Impossible').kind, 'unknown');
  assert.equal(splitNetflixTitle('Baby Reindeer: Limited Series: Episode 1').season, 1);
  assert.equal(splitNetflixTitle('Stranger Things: Stranger Things 4: Chapter One').name, 'Stranger Things');
  const st = splitNetflixTitle('Stranger Things: Stranger Things 4: Chapter One: The Hellfire Club');
  assert.equal(st.season, 4);
  assert.equal(st.episodeTitle, 'Chapter One: The Hellfire Club');
});

test('reads the simple Netflix history with Israeli day-first dates', () => {
  const csv = 'Title,Date\n"Breaking Bad: Season 1: Pilot",25/12/2023\n"Inception",3/1/2024\n';
  const r = parseNetflixFile(csv);
  assert.equal(r.watches.length, 2);
  assert.equal(new Date(r.watches[0].at).getMonth(), 11);
  assert.equal(new Date(r.watches[1].at).getMonth(), 0);
  assert.equal(r.watches[1].kind, 'unknown');
});

test('reads US month-first dates', () => {
  const r = parseNetflixFile('Title,Date\nA,12/25/23\nB,1/3/24\n');
  assert.equal(new Date(r.watches[0].at).getDate(), 25);
  assert.equal(new Date(r.watches[1].at).getMonth(), 0);
});

test('reads ViewingActivity and Ratings from the full Netflix data request', () => {
  const va = 'Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type,Bookmark,Latest Bookmark,Country\n'
    + 'Me,2024-02-01 20:00:00,00:45:00,,"Dark: Season 1: Secrets",,TV,00:45:00,00:45:00,IL\n'
    + 'Me,2024-02-01 19:00:00,00:01:30,,"Dark: Season 1 (Trailer)",TRAILER,TV,,,IL\n'
    + 'Other,2024-02-02 20:00:00,01:45:00,,"Up",,TV,,,IL\n';
  const all = parseNetflixFile(va);
  assert.deepEqual(all.profiles, ['Me', 'Other']);
  const mine = parseNetflixFile(va, 'Me');
  assert.equal(mine.watches.length, 1);
  assert.equal(mine.watches[0].title, 'Dark');
  const rt = parseNetflixFile('Profile Name,Title Name,Rating Type,Star Value,Thumbs Value,Device Model,Event Utc Ts,Region View Date\nMe,Dark,thumb,,3,TV,2024-01-01,\nMe,Bad Show,thumb,,1,TV,2024-01-01,\n');
  assert.deepEqual(rt.ratings.map((x) => x.value), [2, -1]); // two thumbs up = love
});

test('reads a Stremio library and skips items never played', () => {
  const r = parseStremioLibrary([
    { _id: 'tt0903747', type: 'series', name: 'Breaking Bad', state: { lastWatched: '2024-03-01T20:00:00Z', video_id: 'tt0903747:2:4', timesWatched: 0 } },
    { _id: 'tt0816692', type: 'movie', name: 'Interstellar', state: { lastWatched: '2024-03-02T20:00:00Z', timesWatched: 1 } },
    { _id: 'tt1375666', type: 'movie', name: 'Inception', state: { lastWatched: null } },
  ]);
  assert.equal(r.watches.length, 2);
  assert.equal(r.watches[0].videoId, 'tt0903747:2:4');
  assert.equal(r.watches[1].finished, true);
});

test('reads a wrapped stremioExport.json and keeps played removed/temp items', () => {
  const exported = {
    addons: [],
    user: { _id: 'redacted', email: 'never@store.example' },
    library: [
      {
        __id: 'tt9813792',
        _id: '6a102008e396766824416d20',
        _mtime: '2026-06-29T17:40:31.181218370Z',
        d: {
          _id: 'tt9813792',
          name: 'From',
          type: 'series',
          removed: true,
          temp: true,
          state: {
            duration: 2952512,
            episode: 0,
            flaggedWatched: 1,
            lastWatched: '2026-06-29T17:40:27.433393476Z',
            season: 0,
            timeOffset: 0,
            timeWatched: 2683271,
            timesWatched: 8,
            video_id: 'tt9813792:4:10',
          },
        },
        user_id: '69c71329122f7c23b5005688',
      },
      // duplicate entry with identical id/video/timestamp should be deduped
      {
        __id: 'tt9813792',
        _id: '6a102008e396766824416d20',
        d: {
          _id: 'tt9813792',
          name: 'From',
          type: 'series',
          removed: true,
          temp: true,
          state: {
            lastWatched: '2026-06-29T17:40:27.433393476Z',
            video_id: 'tt9813792:4:10',
            timesWatched: 8,
          },
        },
      },
      {
        __id: 'tt0137523',
        _id: '6a102008e396766824416d21',
        d: {
          _id: 'tt0137523',
          name: 'Fight Club',
          type: 'movie',
          removed: true,
          temp: true,
          state: {
            duration: 8340000,
            timeOffset: 0,
            timeWatched: 8000000,
            timesWatched: 1,
            flaggedWatched: 1,
            lastWatched: '2026-06-20T21:00:00.123456789Z',
          },
        },
      },
      {
        __id: 'tt0111161',
        _id: '6a102008e396766824416d22',
        d: {
          _id: 'tt0111161',
          name: 'Unplayed Removed',
          type: 'movie',
          removed: true,
          temp: true,
          state: { lastWatched: '' },
        },
      },
    ],
  };
  const r = parseStremioLibrary(exported);
  assert.equal(r.watches.length, 2);
  assert.equal(r.watches[0].imdbId, 'tt9813792');
  assert.equal(r.watches[0].title, 'From');
  assert.equal(r.watches[0].season, 4);
  assert.equal(r.watches[0].episode, 10);
  assert.equal(r.watches[0].videoId, 'tt9813792:4:10');
  assert.equal(r.watches[1].imdbId, 'tt0137523');
  assert.equal(r.watches[1].finished, true);
  assert.equal(r.saved.length, 0);
});

test('keeps saved Stremio library items (removed=false, temp=false) for My List even when never played', () => {
  const payload = {
    items: [
      // saved, never played (wrapped .d)
      {
        __id: 'tt1375666',
        d: {
          _id: 'tt1375666',
          type: 'movie',
          name: 'Inception',
          poster: 'https://images.metahub.space/poster/small/tt1375666/img',
          background: '',
          logo: '',
          year: '2010',
          removed: false,
          temp: false,
          state: { lastWatched: null },
        },
      },
      // duplicate saved entry should be deduplicated
      {
        _id: 'tt1375666',
        type: 'movie',
        name: 'Inception',
        removed: false,
        temp: false,
        state: { lastWatched: '' },
      },
      // saved AND played (unwrapped datastoreGet shape) -> both saved and watches
      {
        _id: 'tt0903747',
        type: 'series',
        name: 'Breaking Bad',
        removed: false,
        temp: false,
        state: { lastWatched: '2025-02-10T20:00:00Z', video_id: 'tt0903747:1:2', timesWatched: 1 },
      },
      // temp-only watch history -> NOT saved to My List, still in watches
      {
        _id: 'tt0816692',
        type: 'movie',
        name: 'Interstellar',
        removed: false,
        temp: true,
        state: { lastWatched: '2025-02-11T20:00:00Z', timesWatched: 1 },
      },
      // removed from library -> NOT saved to My List
      {
        _id: 'tt0133093',
        type: 'movie',
        name: 'The Matrix',
        removed: true,
        temp: false,
        state: { lastWatched: null },
      },
    ],
    ratings: [
      { mediaId: 'tt1375666', mediaType: 'movie', status: 'loved' },
      { imdbId: 'tt0903747', status: 'liked' },
      { imdbId: 'tt0816692', status: null },
    ],
  };

  const r = parseStremioLibrary(payload);
  assert.deepEqual(r.saved.map((x) => x.imdbId), ['tt1375666', 'tt0903747']);
  assert.equal(r.saved[0].poster, 'https://images.metahub.space/poster/medium/tt1375666/img');
  assert.equal(r.saved[0].background, undefined);
  assert.equal(r.saved[0].year, '2010');
  assert.deepEqual(r.watches.map((x) => x.imdbId), ['tt0903747', 'tt0816692']);
  assert.deepEqual(r.ratings, [
    { title: 'Inception', value: 2, imdbId: 'tt1375666', kind: 'movie' },
    { title: 'Breaking Bad', value: 1, imdbId: 'tt0903747', kind: 'series' },
  ]);
});

test('extracts ViewingActivity.csv and Ratings.csv from a Netflix personal-data ZIP', () => {
  const va = 'Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type,Bookmark,Latest Bookmark,Country\n'
    + 'Me,2024-02-01 20:00:00,00:45:00,,"Dark: Season 1: Secrets",,TV,00:45:00,00:45:00,IL\n';
  const rt = 'Profile Name,Title Name,Rating Type,Star Value,Thumbs Value,Device Model,Event Utc Ts,Region View Date\n'
    + 'Me,Dark,thumb,,3,TV,2024-01-01,\n';
  const zipped = zipSync({
    'CONTENT_INTERACTION/ViewingActivity.csv': strToU8(va),
    'CONTENT_INTERACTION/Ratings.csv': strToU8(rt),
    'CONTENT_INTERACTION/Clickstream.csv': strToU8('ignored,data\n1,2\n'),
    '__MACOSX/CONTENT_INTERACTION/._Ratings.csv': strToU8('junk'),
  });
  const picked = extractNetflixZip(zipped);
  assert.deepEqual(picked.map((f) => f.name).sort(), ['Ratings.csv', 'ViewingActivity.csv']);
  const parsed = picked.map((f) => parseNetflixFile(f.text));
  assert.equal(parsed.flatMap((p) => p.watches).length, 1);
  assert.equal(parsed.flatMap((p) => p.ratings)[0].value, 2);
});

test('CSV with quotes and commas', () => {
  assert.deepEqual(parseCsv('a,"b, c","d ""e"""\n'), [['a', 'b, c', 'd "e"']]);
});
