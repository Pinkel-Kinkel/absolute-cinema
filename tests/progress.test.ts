import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearHistory,
  getState,
  isWatchFinished,
  mergePlayedRanges,
  parseRuntimeSeconds,
  recordProgress,
  sumPlayedRanges,
} from '../src/store.ts';
import { isUndecodableCodec, likelyUnsupportedAudio, parseStream, rankStreams } from '../src/lib/streams.ts';
import type { Meta } from '../src/types';

function makeTimeRanges(pairs: Array<[number, number]>) {
  return {
    length: pairs.length,
    start: (i: number) => pairs[i][0],
    end: (i: number) => pairs[i][1],
  };
}

const movie = (id: string, name: string, runtime?: string): Meta => ({
  id,
  type: 'movie',
  name,
  runtime,
});

const series = (id: string, name: string, runtime?: string): Meta => ({
  id,
  type: 'series',
  name,
  runtime,
});

test('parseRuntimeSeconds handles minutes, hours+minutes, Hebrew strings and invalid values', () => {
  assert.equal(parseRuntimeSeconds('180 min'), 10800);
  assert.equal(parseRuntimeSeconds('1h 42m'), 6120);
  assert.equal(parseRuntimeSeconds('2h'), 7200);
  assert.equal(parseRuntimeSeconds('45'), 2700);
  assert.equal(parseRuntimeSeconds('2 שע׳ 59 דק׳'), 10740);
  assert.equal(parseRuntimeSeconds('24 דק׳'), 1440);
  assert.equal(parseRuntimeSeconds(''), 0);
  assert.equal(parseRuntimeSeconds(undefined), 0);
});

test('mergePlayedRanges and sumPlayedRanges deduplicate overlapping TimeRanges', () => {
  const tr = makeTimeRanges([[0, 300], [250, 600], [1000, 1200]]);
  assert.deepEqual(mergePlayedRanges(tr), [[0, 600], [1000, 1200]]);
  assert.equal(sumPlayedRanges(tr), 800);
  // Repeated saves with overlapping ranges never double-count
  assert.equal(sumPlayedRanges(mergePlayedRanges([[0, 100]], [[0, 200]], [[150, 300]])), 300);
});

test('short 5-min test play with truncated el.duration never logs to Diary', () => {
  clearHistory();
  const wolf = movie('tt0993846', 'The Wolf of Wall Street', '180 min');
  // Streamed/remuxed file reports buffered length (305s) as el.duration after 5 min test play
  recordProgress({
    item: wolf,
    videoId: wolf.id,
    position: 300,
    duration: 305,
    playedRanges: makeTimeRanges([[0, 300]]),
  });
  const s = getState();
  assert.equal(s.watchLog.length, 0);
  assert.equal(s.history[wolf.id]?.finished, false);
  assert.equal(s.history[wolf.id]?.duration, 10800); // max(el.duration, meta runtime)
  assert.equal(s.history[wolf.id]?.position, 300); // kept for Continue Watching
});

test('seeking straight to credits after 5 min or <20% watched never logs to Diary', () => {
  clearHistory();
  const psycho = movie('tt0144084', 'American Psycho', '102 min');
  // Watched 5 min, then jumped to the last minute
  recordProgress({
    item: psycho,
    videoId: psycho.id,
    position: 6060,
    duration: 6120,
    playedRanges: makeTimeRanges([[0, 300], [6040, 6060]]),
  });
  assert.equal(getState().watchLog.length, 0);
  assert.equal(getState().history[psycho.id]?.finished, false);

  // Watched 15 min of a 3-hour movie (8.3% < 20%) and jumped to end
  const wolf = movie('tt0993846', 'The Wolf of Wall Street', '180 min');
  recordProgress({
    item: wolf,
    videoId: wolf.id,
    position: 10700,
    duration: 10800,
    playedRanges: [[0, 900], [10650, 10700]],
  });
  assert.equal(getState().watchLog.length, 0);
  assert.equal(getState().history[wolf.id]?.finished, false);
});

test('never logs under 10 min even when duration is unknown/short', () => {
  clearHistory();
  const mystery = movie('tt9990001', 'Short Test');
  recordProgress({
    item: mystery,
    videoId: mystery.id,
    position: 295,
    duration: 300,
    playedRanges: [[0, 295]],
  });
  assert.equal(getState().watchLog.length, 0);
  assert.equal(getState().history[mystery.id]?.finished, false);

  // Without played ranges / watchedSec, playhead position alone never finishes
  assert.equal(isWatchFinished({ type: 'movie', position: 5900, duration: 6000, watchedSec: 0 }), false);
});

test('real movie watch (>= 90% watched) finishes and logs once to Diary', () => {
  clearHistory();
  const joker = movie('tt7286456', 'Joker', '122 min');
  // Watch 90 min of 122 min (73.8%)
  recordProgress({
    item: joker,
    videoId: joker.id,
    position: 6700,
    duration: 7320,
    playedRanges: makeTimeRanges([[0, 6700]]),
  });
  assert.equal(getState().history[joker.id]?.finished, true);
  assert.equal(getState().watchLog.length, 1);
  assert.equal(getState().watchLog[0].itemId, joker.id);

  // Subsequent save doesn't duplicate diary entry
  recordProgress({
    item: joker,
    videoId: joker.id,
    position: 7000,
    duration: 7320,
    playedRanges: makeTimeRanges([[0, 7000]]),
  });
  assert.equal(getState().watchLog.length, 1);
});

test('multi-session movie watch merges played ranges across sessions and finishes', () => {
  clearHistory();
  const m = movie('tt0133093', 'The Matrix', '136 min'); // 8160s
  // Session 1: watched first 65 min (47.8%) -> not finished yet
  recordProgress({
    item: m,
    videoId: m.id,
    position: 3900,
    duration: 8160,
    playedRanges: [[0, 3900]],
  });
  assert.equal(getState().history[m.id]?.finished, false);
  assert.equal(getState().watchLog.length, 0);

  // Session 2: resumed at 65 min and watched to 125 min (total 125/136 = 91.9%)
  recordProgress({
    item: m,
    videoId: m.id,
    position: 7500,
    duration: 8160,
    playedRanges: [[3897, 7500]],
  });
  assert.equal(getState().history[m.id]?.finished, true);
  assert.equal(getState().watchLog.length, 1);
});

test('anime/series episode >= 90% watched finishes, logs to Diary and preserves epThumb', () => {
  clearHistory();
  const jojo = series('tt2359704', "JoJo's Bizarre Adventure", '24 min'); // 1440s
  // 5-min test play on episode -> not logged
  recordProgress({
    item: jojo,
    videoId: 'tt2359704:1:1',
    season: 1,
    episode: 1,
    epTitle: 'Dio the Invader',
    epThumb: 'https://img/ep1.jpg',
    position: 300,
    duration: 1440,
    playedRanges: [[0, 300]],
  });
  assert.equal(getState().watchLog.length, 0);
  assert.equal(getState().history[jojo.id]?.epThumb, 'https://img/ep1.jpg');
  assert.equal(getState().history[jojo.id]?.videos['tt2359704:1:1']?.finished, false);

  // Full watch (19 min of 24 min = 79%) -> finishes and logs
  recordProgress({
    item: jojo,
    videoId: 'tt2359704:1:1',
    season: 1,
    episode: 1,
    epTitle: 'Dio the Invader',
    epThumb: 'https://img/ep1.jpg',
    position: 1320,
    duration: 1440,
    playedRanges: [[0, 1320]],
  });
  assert.equal(getState().history[jojo.id]?.videos['tt2359704:1:1']?.finished, true);
  assert.equal(getState().watchLog.length, 1);
  assert.equal(getState().watchLog[0].season, 1);
  assert.equal(getState().watchLog[0].episode, 1);
});

test('streams: anime EN prefers EN-only dub when no ffmpeg, and ranks unsupported 4K audio lower without ffmpeg', () => {
  const dual = parseStream({ name: 'A\n1080p', title: 'JoJo.S01E01.1080p.Dual.Audio\n👤 50 💾 1 GB', url: 'https://x/dual.mkv' }, 'A', 'ja', true);
  const enDub = parseStream({ name: 'A\n1080p', title: 'JoJo.S01E01.1080p.English.Dub\n👤 50 💾 1 GB', url: 'https://x/dub.mkv' }, 'A', 'ja', true);
  assert.equal(rankStreams([dual, enDub], { audio: 'en', hasFfmpeg: false })[0].url, enDub.url);
  assert.equal(rankStreams([dual, enDub], { audio: 'en', hasFfmpeg: true })[0].url, dual.url);

  const eac3 = parseStream({ name: 'A\n2160p', title: 'Martian.2160p.HDR.DDP5.1.Atmos\n👤 80 💾 12 GB', url: 'https://x/4k-eac3.mkv' }, 'A', 'en', false);
  const aac = parseStream({ name: 'A\n2160p', title: 'Martian.2160p.HDR.AAC\n👤 50 💾 12 GB', url: 'https://x/4k-aac.mkv' }, 'A', 'en', false);
  assert.equal(likelyUnsupportedAudio(eac3), true);
  assert.equal(likelyUnsupportedAudio(aac), false);
  assert.equal(isUndecodableCodec('eac3'), true);
  assert.equal(isUndecodableCodec('dts'), true);
  assert.equal(isUndecodableCodec('truehd'), true);
  assert.equal(isUndecodableCodec('aac'), false);
  assert.equal(rankStreams([eac3, aac], { quality: 2160, hasFfmpeg: false })[0].url, aac.url);
});

test('a film counts as watched only when really watched (90%, or 80% with the credits reached)', () => {
  assert.equal(isWatchFinished({ type: 'movie', position: 5400, duration: 7200, watchedSec: 5400 }), false); // 75%
  assert.equal(isWatchFinished({ type: 'movie', position: 7100, duration: 7200, watchedSec: 1200 }), false); // jumped to the end
  assert.equal(isWatchFinished({ type: 'movie', position: 6900, duration: 7200, watchedSec: 6000 }), true); // 83% + credits
  assert.equal(isWatchFinished({ type: 'movie', position: 6600, duration: 7200, watchedSec: 6600 }), true); // 92%
});

test('marking a whole season watched marks every episode and can be undone', async () => {
  const { markManyWatched } = await import('../src/store.ts');
  const show = { id: 'tt7777777', type: 'series', name: 'Show' } as any;
  const eps = [1, 2, 3].map((e) => ({ id: `tt7777777:1:${e}`, season: 1, episode: e }));
  markManyWatched(show, eps, true);
  assert.ok(eps.every((e) => getState().history[show.id]?.videos[e.id]?.finished));
  markManyWatched(show, eps, false);
  assert.ok(eps.every((e) => !getState().history[show.id]?.videos[e.id]));
});

test('Play button: a finished season never says continue; a finished series says watch again', async () => {
  const { pickSeasonTarget } = await import('../src/lib/playTarget.ts');
  const t = ((k: string) => k) as any;
  const eps = [1, 2, 3, 4].map((e) => ({ id: `x:2:${e}`, season: 2, episode: e })) as any[];
  const fin = (ids: string[], last: string, extra: Record<string, any> = {}) => ({
    lastVideoId: last, videos: { ...Object.fromEntries(ids.map((id, i) => [id, { finished: true, position: 0, duration: 0, updatedAt: 100 + i }])), ...extra },
  }) as any;
  // all watched, last record on episode 3 -> watch again (not 'continue episode 4' when 4 is watched)
  assert.equal(pickSeasonTarget(eps, fin(eps.map((e) => e.id), 'x:2:3'), 'x', 'he', t)!.label, 'watchAgain');
  // watched 1-2 -> continue at 3
  assert.equal(pickSeasonTarget(eps, fin(['x:2:1', 'x:2:2'], 'x:2:2'), 'x', 'he', t)!.videoId, 'x:2:3');
  // watched 1,2,4 (skipped 3), last = 4 -> continue at 3
  assert.equal(pickSeasonTarget(eps, fin(['x:2:1', 'x:2:2', 'x:2:4'], 'x:2:4'), 'x', 'he', t)!.videoId, 'x:2:3');
  // half-way through 3 after finishing 2 -> resume 3
  const h = fin(['x:2:1', 'x:2:2'], 'x:2:3', { 'x:2:3': { finished: false, position: 600, duration: 1400, updatedAt: 999 } });
  assert.equal(pickSeasonTarget(eps, h, 'x', 'he', t)!.videoId, 'x:2:3');
});

test('unmarking a series takes the copies saved under its other id and its check mark', async () => {
  const { getState, markManyWatched, setSeriesAllWatched, setState } = await import('../src/store.ts');
  const f = { finished: true, position: 0, duration: 0, updatedAt: 1 };
  const it = (id: string): any => ({ id, type: 'series', name: 'Two ids', imdbId: 'tt777', tmdbId: 777 });
  const h = (id: string): any => ({ item: it(id), lastVideoId: `${id}:1:1`, position: 0, duration: 0, updatedAt: 1, finished: false, videos: { [`${id}:1:1`]: f } });
  setState((s) => ({ ...s, history: { tt777: h('tt777'), 'tmdb:series:777': h('tmdb:series:777') } }));
  setSeriesAllWatched(it('tt777'), true);
  assert.ok(Object.values(getState().history).every((x) => x.allWatched));
  markManyWatched(it('tt777'), [{ id: 'tt777:1:1', season: 1, episode: 1 }], false);
  for (const x of Object.values(getState().history)) assert.deepEqual([x.allWatched, Object.keys(x.videos)], [false, []]);
});
