import test from 'node:test';
import assert from 'node:assert/strict';
import type { HistoryEntry, Item, StreamInfo } from '../src/types.ts';
import { parseStream } from '../src/lib/streams.ts';
import {
  classifyMovieWatch,
  emptyReleaseAlertsState,
  evaluateSeriesAlertCandidate,
  formatAlertDate,
  formatAlertMessage,
  hasReliableSourceTag,
  isReliableReleaseCopy,
  mergeReleaseAlertsState,
  movieAlertId,
  pickReliableCopy,
  runReleaseCheckSweep,
  syncWatchesWithMyList,
  type ReleaseCheckDeps,
  type ReleaseAlertsState,
} from '../src/lib/releaseWatch.ts';

function makeRawStream(raw: {
  name?: string;
  title?: string;
  filename?: string;
  url?: string;
  infoHash?: string;
  sizeBytes?: number;
}, opts: { anime?: boolean; originalLang?: string } = {}): StreamInfo {
  const s = parseStream(
    {
      name: raw.name ?? 'Torrentio\n1080p',
      title: raw.title ?? '',
      url: raw.url ?? 'https://cdn.example/video.mp4',
      infoHash: raw.infoHash,
      behaviorHints: {
        filename: raw.filename,
        videoSize: raw.sizeBytes,
      },
    },
    'Torrentio',
    opts.originalLang ?? 'en',
    !!opts.anime,
  );
  return s;
}

const NOW_ISO = '2026-12-05T12:00:00Z';
const NOW_MS = Date.parse(NOW_ISO);
const NOW_DATE = new Date(NOW_MS);

// ---------- 1. Reliable copy rules ----------

test('reliable copy rejects CAM, TS, extras, foreign hardsubs, untagged sources, and low-seeder torrents', () => {
  const gb = 1024 ** 3;
  const cam = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Film.2026.1080p.HDCAM.WEB-DL.x264\n👤 400 💾 2.1 GB',
  });
  assert.equal(isReliableReleaseCopy(cam, { type: 'movie', title: 'Film' }), false);

  const ts = makeRawStream({
    name: 'Torrentio 1080p',
    title: 'Jujutsu Kaisen Execution 2025 1080p TELESYNC x264-RGB\n👤 320 💾 4.56 GB',
    sizeBytes: 4.56 * gb,
  });
  const untaggedSibling = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Jujutsu Kaisen Execution 2025 1080p WEB-DL\n👤 90 💾 4.561 GB',
    sizeBytes: 4.561 * gb,
  });
  // Untagged reupload within 0.2% size of TELESYNC sibling is caught by qualityGateReason
  assert.equal(
    isReliableReleaseCopy(untaggedSibling, { type: 'movie', title: 'JUJUTSU KAISEN: Execution', siblings: [ts, untaggedSibling] }),
    false,
  );

  const extra = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Extras/Opening Day Stage Greeting BluRay 1080p.mkv\n👤 80',
  });
  assert.equal(isReliableReleaseCopy(extra, { type: 'movie', title: 'JUJUTSU KAISEN: Execution' }), false);

  const arabicHardSub = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Film.2026.1080p.WEB-DL.Arabic.Subbed.EgyBest.mkv\n👤 120',
  });
  assert.equal(isReliableReleaseCopy(arabicHardSub, { type: 'movie', title: 'Film' }), false);

  const arabicDub = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Film.2026.1080p.WEB-DL.Arabic.mkv\n🇸🇦 👤 150',
  });
  assert.equal(isReliableReleaseCopy(arabicDub, { type: 'movie', title: 'Film' }), false);

  // No WEB-DL / BluRay / WEBRip source tag
  const noSourceTag = makeRawStream({
    name: 'Torrentio 1080p',
    title: 'Film.2026.1080p.x264.mkv\n👤 500 💾 2.5 GB',
  });
  assert.equal(isReliableReleaseCopy(noSourceTag, { type: 'movie', title: 'Film' }), false);

  // Proper WEB-DL but fewer than 20 seeders and not RD cached
  const lowSeeders = makeRawStream({
    name: 'Torrentio 1080p',
    title: 'Film.2026.1080p.WEB-DL.DDP5.1.H.264\n👤 12 💾 3.4 GB',
  });
  assert.equal(isReliableReleaseCopy(lowSeeders, { type: 'movie', title: 'Film' }), false);

  // Known uncached RD or debrid placeholder URL
  const placeholder = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Film.2026.1080p.WEB-DL\n👤 80',
    url: 'https://torrentio.strem.fun/videos/downloading_v2.mp4',
  });
  assert.equal(isReliableReleaseCopy(placeholder, { type: 'movie', title: 'Film' }), false);

  // Low resolution (480p)
  const sd = makeRawStream({
    name: 'Torrentio [RD⚡] 480p',
    title: 'Film.2026.480p.WEBRip.x264\n👤 60',
  });
  assert.equal(isReliableReleaseCopy(sd, { type: 'movie', title: 'Film' }), false);
});

test('reliable copy accepts WEB-DL/BluRay/WEBRip with >=20 seeders or Real-Debrid cached, plus anime WEB groups', () => {
  const webDlSeeded = makeRawStream({
    name: 'Torrentio 1080p',
    title: 'Film.2026.1080p.AMZN.WEB-DL.H.264\n👤 25 💾 4.1 GB',
    url: undefined,
    infoHash: 'a'.repeat(40),
  });
  assert.equal(isReliableReleaseCopy(webDlSeeded, { type: 'movie', title: 'Film' }), true);

  const rdCachedZeroPeers = makeRawStream({
    name: 'Personal Cinema [RD⚡] 1080p',
    title: 'Film.2026.1080p.BluRay.x264\n💾 8.2 GB',
  });
  assert.equal(isReliableReleaseCopy(rdCachedZeroPeers, { type: 'movie', title: 'Film' }), true);

  const animeWebGroup = makeRawStream(
    {
      name: 'Torrentio 1080p',
      title: '[SubsPlease] Dandadan - 12 (1080p) [9A1B2C3D].mkv\n👤 85 💾 1.3 GB',
    },
    { anime: true, originalLang: 'ja' },
  );
  assert.equal(isReliableReleaseCopy(animeWebGroup, { type: 'series', title: 'Dandadan', anime: true }), true);

  const picked = pickReliableCopy([webDlSeeded, rdCachedZeroPeers], { type: 'movie', title: 'Film' });
  assert.ok(picked);
  assert.equal(picked.qualityLabel, '1080p');
  assert.equal(picked.rdCached, true);
});

// ---------- 2. Watch classification & My List sync ----------

test('classifyMovieWatch watches unreleased, cinema-window, and CAM-blocked movies but skips old or finished films', () => {
  const unreleased: Item = { id: 'tt9000001', type: 'movie', name: 'Future Film', released: '2026-12-25', year: '2026' };
  const c1 = classifyMovieWatch({ item: unreleased, now: NOW_DATE });
  assert.deepEqual(c1, { reason: 'unreleased', confirmedUnavailable: true, releaseDate: '2026-12-25' });

  const oldMovie: Item = { id: 'tt0133093', type: 'movie', name: 'The Matrix', released: '1999-03-31', year: '1999' };
  assert.equal(classifyMovieWatch({ item: oldMovie, now: NOW_DATE }), null);

  // Old release year but Quality Gate blocked as CAM (e.g. delayed Blu-ray release)
  const camBlocked: Item = { id: 'tt38121182', type: 'movie', name: 'JJK Execution', year: '2025' };
  const cCam = classifyMovieWatch({
    item: camBlocked,
    qualityGate: { blocked: true, reason: 'cam' },
    now: NOW_DATE,
  });
  assert.equal(cCam?.reason, 'cam_only');
  assert.equal(cCam?.confirmedUnavailable, true);

  // Current-year movie without `released` (store snapshot strips `released`) -> watched for metadata check
  const currentYearSnapshot: Item = { id: 'tt9000002', type: 'movie', name: 'New 2026 Movie', year: '2026' };
  const cCur = classifyMovieWatch({ item: currentYearSnapshot, now: NOW_DATE });
  assert.equal(cCur?.reason, 'cinema');
  assert.equal(cCur?.confirmedUnavailable, false);

  // Finished movie is never watched
  const finishedHist: HistoryEntry = {
    item: unreleased,
    lastVideoId: 'tt9000001',
    position: 7000,
    duration: 7200,
    updatedAt: NOW_MS,
    finished: true,
    videos: {},
  };
  assert.equal(classifyMovieWatch({ item: unreleased, history: finishedHist, now: NOW_DATE }), null);
});

test('syncWatchesWithMyList adds eligible titles and tombstones removed titles', () => {
  const movie: Item = { id: 'tt9000001', type: 'movie', name: 'Upcoming Movie', released: '2026-12-20', year: '2026' };
  const series: Item = { id: 'tt8000001', type: 'series', name: 'Weekly Show', year: '2026' };

  // a series counts only once the user started it
  const started = { [series.id]: { item: series, lastVideoId: 'tt8000001:1:1', position: 900, duration: 1400, updatedAt: NOW_MS, videos: { 'tt8000001:1:1': { position: 900, duration: 1400, finished: false, updatedAt: NOW_MS } } } } as any;
  const s1 = syncWatchesWithMyList(emptyReleaseAlertsState(), {
    myList: [movie, series],
    history: started,
    readGate: () => null,
    now: NOW_DATE,
  });
  assert.equal(s1.changed, true);
  assert.equal(s1.state.watches[movie.id]?.reason, 'unreleased');
  assert.equal(s1.state.watches[series.id]?.reason, 'series');

  // Removing movie tombstones its watch entry
  const s2 = syncWatchesWithMyList(s1.state, {
    myList: [series],
    history: started,
    readGate: () => null,
    now: new Date(NOW_MS + 1000),
  });
  assert.equal(s2.changed, true);
  assert.equal(s2.state.watches[movie.id]?.deleted, true);
  assert.equal(s2.state.watches[series.id]?.deleted, undefined);
});

// ---------- 3. End-to-end sweep tests (movies & series) ----------

test('movie sweep waits through CAM-only period, fires Hebrew alert once WEB-DL arrives, and never duplicates', async () => {
  const movie: Item = {
    id: 'tt9100001',
    imdbId: 'tt9100001',
    type: 'movie',
    name: 'הסרט החדש',
    poster: 'https://img.example/poster.jpg',
    released: '2026-11-10',
    year: '2026',
  };

  let currentStreams: StreamInfo[] = [
    makeRawStream({ name: 'Torrentio 1080p', title: 'Movie.2026.1080p.HDCAM.x264\n👤 90' }),
  ];
  const gateWrites: Array<{ videoId: string; blocked: boolean }> = [];
  let clock = NOW_MS;

  const deps: ReleaseCheckDeps = {
    getMyList: () => [movie],
    getHistory: () => ({}),
    getLang: () => 'he',
    getTmdbKey: () => '',
    fetchStreams: async () => currentStreams,
    fetchSeriesInfo: async () => null,
    readGate: () => null,
    writeGate: (_type, videoId, dec) => { gateWrites.push({ videoId, blocked: dec.blocked }); },
    now: () => clock,
  };

  // Sweep 1: only CAM exists -> no alert, watch becomes confirmedUnavailable + cam_only
  const r1 = await runReleaseCheckSweep(emptyReleaseAlertsState(), deps, { cooldownMs: 0 });
  assert.equal(r1.newAlerts.length, 0);
  assert.equal(r1.nextState.watches[movie.id]?.confirmedUnavailable, true);
  assert.equal(r1.nextState.watches[movie.id]?.reason, 'cam_only');

  // Sweep 2 (1 hour later, within 2h auto cooldown): skipped
  clock += 60 * 60 * 1000;
  const webdl = (gb: string) => makeRawStream({ name: 'Torrentio 1080p', title: `Movie.2026.1080p.WEB-DL.x264\n👤 65 💾 ${gb} GB` });
  currentStreams = [webdl('3.8')];
  const r2 = await runReleaseCheckSweep(r1.nextState, deps);
  assert.equal(r2.checkedCount, 0);
  assert.equal(r2.newAlerts.length, 0);

  // A lone copy with a proper name, while no digital release is known, is a relabelled recording: no alert
  const lone = await runReleaseCheckSweep(r2.nextState, { ...deps, now: () => clock + 3 * 60 * 60 * 1000 }, { cooldownMs: 0 });
  assert.equal(lone.newAlerts.length, 0);
  currentStreams = [webdl('3.8'), webdl('5.1'), webdl('8.4')];

  // Sweep 3 (3 hours later): reliable 1080p WEB-DL found -> alert posted + quality gate cleared!
  clock += 3 * 60 * 60 * 1000;
  const r3 = await runReleaseCheckSweep(r2.nextState, deps);
  assert.equal(r3.newAlerts.length, 1);
  const alert = r3.newAlerts[0];
  assert.equal(alert.id, movieAlertId(movie.id));
  assert.equal(alert.qualityLabel, '1080p');
  assert.equal(formatAlertMessage(alert, 'he'), 'יצא! הסרט החדש זמין עכשיו באיכות 1080p');
  assert.equal(formatAlertMessage(alert, 'en'), 'Out now! הסרט החדש is now available in 1080p');
  assert.equal(r3.nextState.watches[movie.id]?.resolved, true);
  assert.deepEqual(gateWrites, [{ videoId: 'tt9100001', blocked: false }]);

  // Sweep 4 (next day, forced): resolved movie is not checked or alerted again
  clock += 24 * 60 * 60 * 1000;
  const r4 = await runReleaseCheckSweep(r3.nextState, deps, { cooldownMs: 0 });
  assert.equal(r4.checkedCount, 0);
  assert.equal(r4.newAlerts.length, 0);
});

test('cinema-window movie that already has a reliable copy on first check resolves quietly without false alert', async () => {
  const alreadyOut: Item = {
    id: 'tt9200001',
    imdbId: 'tt9200001',
    type: 'movie',
    name: 'Already On Netflix',
    released: '2026-11-10',
    year: '2026',
  };
  const deps: ReleaseCheckDeps = {
    getMyList: () => [alreadyOut],
    getHistory: () => ({}),
    getLang: () => 'he',
    getTmdbKey: () => '',
    fetchStreams: async () => ['3.1', '4.6', '7.9'].map((gb) =>
      makeRawStream({ name: 'Torrentio [RD⚡] 1080p', title: `Already.On.Netflix.2026.1080p.NF.WEB-DL.x264\n👤 210 💾 ${gb} GB` })),
    fetchSeriesInfo: async () => null,
    readGate: () => null,
    writeGate: () => {},
    now: () => NOW_MS,
  };

  const res = await runReleaseCheckSweep(emptyReleaseAlertsState(), deps, { cooldownMs: 0 });
  assert.equal(res.newAlerts.length, 0);
  assert.equal(res.nextState.watches[alreadyOut.id]?.resolved, true);
});

test('current-year movie released >120 days ago retires via fetchMovieMeta without querying streams', async () => {
  const early2026: Item = { id: 'tt9300001', imdbId: 'tt9300001', type: 'movie', name: 'January Film', year: '2026' };
  let streamCalls = 0;
  const deps: ReleaseCheckDeps = {
    getMyList: () => [early2026],
    getHistory: () => ({}),
    getLang: () => 'he',
    getTmdbKey: () => '',
    fetchStreams: async () => { streamCalls++; return []; },
    fetchSeriesInfo: async () => null,
    fetchMovieMeta: async () => ({ imdbId: 'tt9300001', releaseDate: '2026-01-15' }),
    readGate: () => null,
    writeGate: () => {},
    now: () => NOW_MS,
  };

  const res = await runReleaseCheckSweep(emptyReleaseAlertsState(), deps, { cooldownMs: 0 });
  assert.equal(streamCalls, 0);
  assert.equal(res.newAlerts.length, 0);
  assert.equal(res.nextState.watches[early2026.id]?.resolved, true);
});

test('series sweep alerts for a new episode only once a reliable copy exists, and ignores old completed shows', async () => {
  const activeShow: Item = {
    id: 'tt7100001',
    imdbId: 'tt7100001',
    type: 'series',
    name: 'סדרה חדשה',
    poster: 'https://img.example/show.jpg',
  };
  const oldShow: Item = {
    id: 'tt0903747',
    imdbId: 'tt0903747',
    type: 'series',
    name: 'Breaking Bad',
  };

  const history: Record<string, HistoryEntry> = {
    [activeShow.id]: {
      item: activeShow,
      lastVideoId: 'tt7100001:1:4',
      season: 1,
      episode: 4,
      position: 2400,
      duration: 2500,
      updatedAt: Date.parse('2026-11-28T20:00:00Z'),
      finished: false,
      videos: {
        'tt7100001:1:4': { position: 2400, duration: 2500, finished: true, updatedAt: Date.parse('2026-11-28T20:00:00Z') },
      },
    },
  };

  let epStreams: StreamInfo[] = [
    // Low-seeder non-cached stream: not reliable yet
    makeRawStream({ name: 'Torrentio 1080p', title: 'Show.S01E05.1080p.WEB-DL.x264\n👤 4' }),
  ];
  const requestedVideoIds: string[] = [];

  const deps: ReleaseCheckDeps = {
    getMyList: () => [activeShow, oldShow],
    getHistory: () => history,
    getLang: () => 'he',
    getTmdbKey: () => '',
    fetchStreams: async (_type, videoId) => {
      requestedVideoIds.push(videoId);
      return epStreams;
    },
    fetchSeriesInfo: async (it) => {
      if (it.id === activeShow.id) {
        return {
          imdbId: 'tt7100001',
          airInfo: { lastEpisodeToAir: { season: 1, episode: 5, airDate: '2026-12-05' } },
        };
      }
      return {
        imdbId: 'tt0903747',
        airInfo: { lastEpisodeToAir: { season: 5, episode: 16, airDate: '2013-09-29' } },
      };
    },
    readGate: () => null,
    writeGate: () => {},
    now: () => NOW_MS,
  };

  // Pass 1: S01E05 has only 4 seeders -> no alert yet; oldShow never fetches streams
  const r1 = await runReleaseCheckSweep(emptyReleaseAlertsState(), deps, { cooldownMs: 0 });
  assert.equal(r1.newAlerts.length, 0);
  assert.deepEqual(requestedVideoIds, ['tt7100001:1:5']);

  // Pass 2: RD-cached 1080p WEB-DL arrives -> alert fires!
  epStreams = [
    makeRawStream({ name: 'Personal Cinema [RD⚡] 1080p', title: 'Show.S01E05.1080p.WEB-DL.H.264\n👤 140' }),
  ];
  const r2 = await runReleaseCheckSweep(r1.nextState, deps, { cooldownMs: 0 });
  assert.equal(r2.newAlerts.length, 1);
  const a = r2.newAlerts[0];
  assert.equal(a.kind, 'new_episode');
  assert.equal(a.season, 1);
  assert.equal(a.episode, 5);
  assert.equal(a.videoId, 'tt7100001:1:5');
  assert.equal(formatAlertMessage(a, 'he'), 'פרק חדש! סדרה חדשה · עונה 1 פרק 5 זמין עכשיו באיכות 1080p');
  assert.equal(formatAlertMessage(a, 'en'), 'New episode! סדרה חדשה S1E5 is now available in 1080p');

  // Pass 3: same episode is not re-alerted
  const r3 = await runReleaseCheckSweep(r2.nextState, deps, { cooldownMs: 0 });
  assert.equal(r3.newAlerts.length, 0);
});

test('unwatched saved series alerts when S1E1 airs on or after the day it was added to My List', () => {
  const show: Item = { id: 'tt7200001', imdbId: 'tt7200001', type: 'series', name: 'Premiere Show' };
  const candidate = evaluateSeriesAlertCandidate({
    item: show,
    airInfo: { lastEpisodeToAir: { season: 1, episode: 1, airDate: '2026-12-05' } },
    watch: {
      itemId: show.id,
      type: 'series',
      title: show.name,
      reason: 'series',
      addedAt: Date.parse('2026-12-01T10:00:00Z'),
      lastCheckedAt: 0,
      updatedAt: Date.parse('2026-12-01T10:00:00Z'),
    },
    alerts: {},
    now: NOW_DATE,
  });
  assert.deepEqual(candidate, { season: 1, episode: 1, airDate: '2026-12-05' });
});

// ---------- 4. Sync merge & formatting ----------

test('mergeReleaseAlertsState merges alerts across devices, propagates readAt, respects dismiss tombstones, and preserves resolved movies', () => {
  const local: ReleaseAlertsState = {
    alerts: {
      'movie:tt1': {
        id: 'movie:tt1',
        kind: 'movie_release',
        itemId: 'tt1',
        type: 'movie',
        title: 'Film One',
        qualityLabel: '1080p',
        createdAt: NOW_MS - 10_000,
        updatedAt: NOW_MS - 10_000,
      },
      'movie:tt2': {
        id: 'movie:tt2',
        kind: 'movie_release',
        itemId: 'tt2',
        type: 'movie',
        title: 'Film Two',
        qualityLabel: '4K',
        createdAt: NOW_MS - 20_000,
        updatedAt: NOW_MS - 20_000,
      },
    },
    watches: {
      tt1: {
        itemId: 'tt1',
        type: 'movie',
        title: 'Film One',
        reason: 'unreleased',
        addedAt: NOW_MS - 100_000,
        lastCheckedAt: NOW_MS - 5_000,
        resolved: false,
        updatedAt: NOW_MS - 5_000,
      },
    },
    lastSweepAt: NOW_MS - 5_000,
  };

  const remote: ReleaseAlertsState = {
    alerts: {
      // Read on another device
      'movie:tt1': {
        id: 'movie:tt1',
        kind: 'movie_release',
        itemId: 'tt1',
        type: 'movie',
        title: 'Film One',
        qualityLabel: '1080p',
        createdAt: NOW_MS - 10_000,
        readAt: NOW_MS - 2_000,
        updatedAt: NOW_MS - 2_000,
      },
      // Dismissed on another device
      'movie:tt2': {
        id: 'movie:tt2',
        kind: 'movie_release',
        itemId: 'tt2',
        type: 'movie',
        title: 'Film Two',
        qualityLabel: '4K',
        createdAt: NOW_MS - 20_000,
        deleted: true,
        updatedAt: NOW_MS - 1_000,
      },
      // New alert from another device
      'ep:tt3:2:1': {
        id: 'ep:tt3:2:1',
        kind: 'new_episode',
        itemId: 'tt3',
        type: 'series',
        title: 'Show Three',
        season: 2,
        episode: 1,
        qualityLabel: '1080p',
        createdAt: NOW_MS - 3_000,
        updatedAt: NOW_MS - 3_000,
      },
    },
    watches: {
      tt1: {
        itemId: 'tt1',
        type: 'movie',
        title: 'Film One',
        reason: 'unreleased',
        addedAt: NOW_MS - 100_000,
        lastCheckedAt: NOW_MS - 2_000,
        resolved: true,
        updatedAt: NOW_MS - 8_000,
      },
    },
    lastSweepAt: NOW_MS - 1_000,
  };

  const merged = mergeReleaseAlertsState(local, remote, NOW_MS);
  assert.equal(merged.alerts['movie:tt1']?.readAt, NOW_MS - 2_000);
  assert.equal(merged.alerts['movie:tt2']?.deleted, true);
  assert.equal(merged.alerts['ep:tt3:2:1']?.title, 'Show Three');
  assert.equal(merged.watches.tt1?.resolved, true);
  assert.equal(merged.lastSweepAt, NOW_MS - 1_000);
});

test('formatAlertDate handles just now, today, yesterday, and older dates cleanly in he and en', () => {
  assert.equal(formatAlertDate(NOW_MS - 30_000, 'he', NOW_MS), 'ממש עכשיו');
  assert.equal(formatAlertDate(NOW_MS - 30_000, 'en', NOW_MS), 'Just now');
  assert.ok(formatAlertDate(NOW_MS - 3600_000, 'he', NOW_MS).startsWith('היום'));
  assert.ok(formatAlertDate(NOW_MS - 3600_000, 'en', NOW_MS).startsWith('Today'));
  assert.ok(formatAlertDate(NOW_MS - 24 * 3600_000, 'he', NOW_MS).startsWith('אתמול'));
  assert.ok(formatAlertDate(NOW_MS - 24 * 3600_000, 'en', NOW_MS).startsWith('Yesterday'));
});

test('a saved series the user never started gets no new-episode alerts; an unreleased one is still watched', () => {
  const unseen: Item = { id: 'tt8000002', type: 'series', name: 'Fire Force', year: '2019', released: '2019-07-06' };
  const upcoming: Item = { id: 'tt8000003', type: 'series', name: 'Future Show', released: '2027-03-01' };
  const prev = { ...emptyReleaseAlertsState(), watches: { [unseen.id]: { itemId: unseen.id, type: 'series', title: 'Fire Force', reason: 'series', addedAt: 1, lastCheckedAt: 1, updatedAt: 1 } }, alerts: { [`ep:${unseen.id}:3:25`]: { id: `ep:${unseen.id}:3:25` } } } as any;
  const r = syncWatchesWithMyList(prev, { myList: [unseen, upcoming], history: {}, readGate: () => null, now: NOW_DATE });
  assert.equal(r.state.watches[unseen.id]?.deleted, true);
  assert.equal(r.state.alerts[`ep:${unseen.id}:3:25`], undefined);
  assert.equal(r.state.watches[upcoming.id]?.reason, 'series');
});

test('releaseWatch uses hasProperSource (no bare ma/web false positives) and honors digitalDate for day-1 streaming alerts', async () => {
  // Bare 'MA' (DTS-HD MA) and bare 'Web' in film title must NOT qualify as proper sources
  assert.equal(hasReliableSourceTag('Film.2026.1080p.DTS-HD.MA.5.1.x264', 'movie'), false);
  assert.equal(hasReliableSourceTag('Madame.Web.2024.1080p.x264-GRP', 'movie'), false);
  const dtsMaUntagged = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Film.2026.1080p.DTS-HD.MA.5.1.x264\n👤 200',
  });
  assert.equal(isReliableReleaseCopy(dtsMaUntagged, { type: 'movie', title: 'Film' }), false);
  // Real scene WEB / WEB-DL still passes
  assert.equal(hasReliableSourceTag('Film.2026.1080p.WEB.H.264-FLUX', 'movie'), true);

  // Day-1 streaming film (releaseDate === digitalDate === today) alerts immediately instead of waiting 21 days
  const streamingMovie: Item = {
    id: 'tt9400001',
    imdbId: 'tt9400001',
    type: 'movie',
    name: 'Netflix Premiere',
    released: '2026-12-05',
    year: '2026',
  };
  const preState = {
    ...emptyReleaseAlertsState(),
    watches: {
      [streamingMovie.id]: {
        itemId: streamingMovie.id,
        imdbId: streamingMovie.imdbId,
        type: 'movie' as const,
        title: streamingMovie.name,
        releaseDate: '2026-12-05',
        reason: 'unreleased' as const,
        confirmedUnavailable: true,
        addedAt: NOW_MS - 3 * 86_400_000,
        lastCheckedAt: 0,
        updatedAt: NOW_MS - 3 * 86_400_000,
      },
    },
  };
  const stream = makeRawStream({
    name: 'Torrentio [RD⚡] 1080p',
    title: 'Netflix.Premiere.2026.1080p.NF.WEB-DL.DDP5.1.H.264\n👤 180',
  });
  const baseDeps: ReleaseCheckDeps = {
    getMyList: () => [streamingMovie],
    getHistory: () => ({}),
    getLang: () => 'en',
    getTmdbKey: () => '',
    fetchStreams: async () => [stream],
    fetchSeriesInfo: async () => null,
    readGate: () => null,
    writeGate: () => {},
    now: () => NOW_MS,
  };

  // Without digitalDate -> held back as too early (< 21 days)
  const blockedRes = await runReleaseCheckSweep(preState, baseDeps, { cooldownMs: 0 });
  assert.equal(blockedRes.newAlerts.length, 0);

  // With digitalDate <= today -> fires immediately on Day 1!
  const day1Res = await runReleaseCheckSweep(
    preState,
    {
      ...baseDeps,
      fetchMovieMeta: async () => ({ imdbId: 'tt9400001', releaseDate: '2026-12-05', digitalDate: '2026-12-05' }),
    },
    { cooldownMs: 0 },
  );
  assert.equal(day1Res.newAlerts.length, 1);
  assert.equal(day1Res.newAlerts[0].id, movieAlertId(streamingMovie.id));
  assert.equal(day1Res.nextState.watches[streamingMovie.id]?.digitalDate, '2026-12-05');
});
