import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryEntry, Item } from '../src/types.ts';
import {
  checkNewEpisode,
  episodeVideoId,
  findHistoryForItem,
  getLastWatchedEpisode,
  normalizeAirDate,
  parseVideoIdEpisode,
} from '../src/lib/newEpisode.ts';

const NOW = new Date('2026-12-04T15:00:00');

function makeSeries(overrides: Partial<Item> = {}): Item {
  return {
    id: 'tt1000001',
    imdbId: 'tt1000001',
    tmdbId: 555,
    type: 'series',
    name: 'Test Show',
    ...overrides,
  };
}

function makeHistory(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    item: makeSeries(),
    lastVideoId: 'tt1000001:1:4',
    season: 1,
    episode: 4,
    position: 1400,
    duration: 1440,
    updatedAt: new Date('2026-11-27T20:00:00').getTime(),
    finished: false,
    videos: {
      'tt1000001:1:4': {
        position: 1400,
        duration: 1440,
        finished: true,
        updatedAt: new Date('2026-11-27T20:00:00').getTime(),
      },
    },
    ...overrides,
  };
}

test('flags a series when a newer episode aired since the user last watched it', () => {
  const res = checkNewEpisode({
    type: 'series',
    history: makeHistory(),
    airInfo: {
      lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' },
    },
    now: NOW,
  });
  assert.equal(res.hasNew, true);
  assert.deepEqual(res.nextEpisode, { season: 1, episode: 5 });
  assert.deepEqual(res.lastWatched, { season: 1, episode: 4 });
});

test('picks the immediate next episode when multiple new episodes have aired', () => {
  const res = checkNewEpisode({
    type: 'series',
    history: makeHistory(),
    airInfo: {
      lastEpisodeToAir: { season: 1, episode: 7, airDate: '2026-12-04' },
    },
    now: NOW,
  });
  assert.equal(res.hasNew, true);
  assert.deepEqual(res.nextEpisode, { season: 1, episode: 5 });
});

test('does not flag when the user already watched or started the latest episode', () => {
  const caughtUp = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      lastVideoId: 'tt1000001:1:5',
      season: 1,
      episode: 5,
      updatedAt: new Date('2026-12-04T12:00:00').getTime(),
      videos: {
        'tt1000001:1:5': {
          position: 1400,
          duration: 1440,
          finished: true,
          updatedAt: new Date('2026-12-04T12:00:00').getTime(),
        },
      },
    }),
    airInfo: {
      lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' },
    },
    now: NOW,
  });
  assert.equal(caughtUp.hasNew, false);

  const inProgress = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      lastVideoId: 'tt1000001:1:5',
      season: 1,
      episode: 5,
      position: 420,
      videos: {
        'tt1000001:1:4': { position: 1440, duration: 1440, finished: true, updatedAt: new Date('2026-11-27T20:00:00').getTime() },
        'tt1000001:1:5': { position: 420, duration: 1440, finished: false, updatedAt: new Date('2026-12-04T13:00:00').getTime() },
      },
    }),
    airInfo: {
      lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' },
    },
    now: NOW,
  });
  assert.equal(inProgress.hasNew, false);
});

test('ignores future-dated episodes and old finished series', () => {
  const future = checkNewEpisode({
    type: 'series',
    history: makeHistory(),
    airInfo: {
      lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-10' },
    },
    now: NOW,
  });
  assert.equal(future.hasNew, false);

  // Old ended show (e.g. ended 2015), user watched S1E4 yesterday in 2026
  const oldFinishedShow = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      updatedAt: new Date('2026-12-03T21:00:00').getTime(),
      videos: {
        'tt1000001:1:4': { position: 2600, duration: 2600, finished: true, updatedAt: new Date('2026-12-03T21:00:00').getTime() },
      },
    }),
    airInfo: {
      lastEpisodeToAir: { season: 7, episode: 13, airDate: '2015-02-18' },
    },
    now: NOW,
  });
  assert.equal(oldFinishedShow.hasNew, false);
});

test('rolls over cleanly to next season when prior season is complete, or continues current season', () => {
  const rolledOver = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      lastVideoId: 'tt1000001:1:12',
      season: 1,
      episode: 12,
      updatedAt: new Date('2026-06-10T20:00:00').getTime(),
      videos: {
        'tt1000001:1:12': { position: 1440, duration: 1440, finished: true, updatedAt: new Date('2026-06-10T20:00:00').getTime() },
      },
    }),
    airInfo: {
      lastEpisodeToAir: { season: 2, episode: 1, airDate: '2026-12-01' },
      seasons: [
        { season: 1, episodeCount: 12 },
        { season: 2, episodeCount: 12 },
      ],
    },
    now: NOW,
  });
  assert.equal(rolledOver.hasNew, true);
  assert.deepEqual(rolledOver.nextEpisode, { season: 2, episode: 1 });

  const midPriorSeason = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      lastVideoId: 'tt1000001:1:10',
      season: 1,
      episode: 10,
      updatedAt: new Date('2026-11-01T20:00:00').getTime(),
      videos: {
        'tt1000001:1:10': { position: 1440, duration: 1440, finished: true, updatedAt: new Date('2026-11-01T20:00:00').getTime() },
      },
    }),
    airInfo: {
      lastEpisodeToAir: { season: 2, episode: 1, airDate: '2026-12-01' },
      seasons: [
        { season: 1, episodeCount: 12 },
        { season: 2, episodeCount: 12 },
      ],
    },
    now: NOW,
  });
  assert.equal(midPriorSeason.hasNew, true);
  assert.deepEqual(midPriorSeason.nextEpisode, { season: 1, episode: 11 });
});

test('handles movies, unwatched series, specials (S0), and same-day releases', () => {
  const movie = checkNewEpisode({
    type: 'movie',
    history: makeHistory(),
    airInfo: { lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' } },
    now: NOW,
  });
  assert.equal(movie.hasNew, false);

  const unwatched = checkNewEpisode({
    type: 'series',
    history: undefined,
    airInfo: { lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' } },
    now: NOW,
  });
  assert.equal(unwatched.hasNew, false);

  const special = checkNewEpisode({
    type: 'series',
    history: makeHistory(),
    airInfo: { lastEpisodeToAir: { season: 0, episode: 3, airDate: '2026-12-04' } },
    now: NOW,
  });
  assert.equal(special.hasNew, false);

  const sameDay = checkNewEpisode({
    type: 'series',
    history: makeHistory({
      updatedAt: new Date('2026-12-04T09:00:00').getTime(),
      videos: {
        'tt1000001:1:4': { position: 1400, duration: 1440, finished: true, updatedAt: new Date('2026-12-04T09:00:00').getTime() },
      },
    }),
    airInfo: { lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-04' } },
    now: NOW,
  });
  assert.equal(sameDay.hasNew, true);
  assert.deepEqual(sameDay.nextEpisode, { season: 1, episode: 5 });
});

test('falls back cleanly to Cinemeta episode lists when TMDB last_episode_to_air is absent', () => {
  const res = checkNewEpisode({
    type: 'series',
    history: makeHistory(),
    airInfo: {
      episodes: [
        { season: 1, episode: 4, released: '2026-11-20T00:00:00.000Z' },
        { season: 1, episode: 5, released: '2026-11-29T00:00:00.000Z' },
        { season: 1, episode: 6, released: '2026-12-03T00:00:00.000Z' },
        { season: 1, episode: 7, released: '2026-12-10T00:00:00.000Z' },
      ],
    },
    now: NOW,
  });
  assert.equal(res.hasNew, true);
  assert.deepEqual(res.latest, { season: 1, episode: 6, airDate: '2026-12-03' });
  assert.deepEqual(res.nextEpisode, { season: 1, episode: 5 });
});

test('cross-ID history matching, videoId parsing and date normalization work reliably', () => {
  const histEntry = makeHistory({
    item: makeSeries({ id: 'tt9876543', imdbId: 'tt9876543', tmdbId: 777 }),
    lastVideoId: 'tt9876543:2:3',
    season: undefined,
    episode: undefined,
    videos: {},
  });
  const historyMap = { tt9876543: histEntry };

  const viaTmdb = findHistoryForItem(historyMap, { id: 'tmdb:series:777', tmdbId: 777 });
  assert.equal(viaTmdb, histEntry);

  const last = getLastWatchedEpisode(histEntry);
  assert.deepEqual(last.episode, { season: 2, episode: 3 });

  assert.deepEqual(parseVideoIdEpisode('tmdb:series:777:3:9'), { season: 3, episode: 9 });
  assert.equal(parseVideoIdEpisode('tt12345'), null);

  assert.equal(normalizeAirDate('2026-12-04T10:00:00Z'), '2026-12-04');
  assert.equal(normalizeAirDate('2026-02-31'), undefined);
  assert.equal(normalizeAirDate('invalid'), undefined);

  assert.equal(episodeVideoId({ id: 'tmdb:series:777' }, { season: 2, episode: 4 }, 'tt9876543'), 'tt9876543:2:4');
  assert.equal(episodeVideoId({ id: 'tt9876543' }, { season: 2, episode: 4 }), 'tt9876543:2:4');
  assert.equal(episodeVideoId({ id: 'tmdb:series:777' }, { season: 2, episode: 4 }), undefined);
});
