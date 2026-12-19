import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  qualityGateDecision,
  qualityGateReason,
  isProbedClip,
  cacheQualityGate,
  readQualityGate,
  isQualityGateFresh,
  QUALITY_GATE_PROBE_TTL,
} from '../src/lib/qualityGate.ts';
import {
  isMovieInCinemaWindow,
  shouldProbeMovieQualityGate,
  probeMovieQualityGate,
} from '../src/lib/releaseWatch.ts';
import { isCamRip, parseStream } from '../src/lib/streams.ts';
import { formatQualityBadge } from '../src/lib/failover.ts';

const source = (filename: string) => ({ name: 'Addon 1080p', title: '', filename });
test('all cinema recording and screener tags require consent despite resolution', () => {
  for (const tag of ['TELESYNC', 'TS', 'HDTS', 'TC', 'CAM', 'HQCAM', 'SCR', 'SCREENER']) {
    const decision = qualityGateDecision([source(`Film.1080p.${tag}.mkv`)]);
    assert.equal(decision.blocked, true, tag);
    assert.equal(decision.reason, 'cam', tag);
  }
});
test('bonus clips and Extras path segments are never silently selected', () => {
  for (const filename of ['Opening Day Stage Greeting.mkv', 'Featurette.mkv', 'Trailer.mkv', 'Sample.mkv', 'Disc/Extras/01.mkv', 'Disc\\Extras\\01.mkv']) {
    assert.equal(qualityGateDecision([source(filename)], 'Jujutsu Kaisen: Execution').reason, 'extra', filename);
  }
  assert.equal(qualityGateReason(source('The Interview.2014.WEB-DL.mkv'), 'The Interview'), null);
});
test('proper copy wins; empty sources do not falsely claim CAM; mixed unsafe sources stay gated', () => {
  const cam = source('Film.TS.mkv'), proper = source('Film.WEB-DL.mkv');
  assert.equal(qualityGateDecision([cam, proper]).selected, proper);
  assert.equal(qualityGateDecision([cam, proper]).blocked, false);
  assert.equal(qualityGateDecision([]).blocked, false);
  assert.equal(qualityGateDecision([cam, source('Stage Greeting.mkv')]).blocked, true);
  assert.equal(qualityGateDecision([source('Film.KORSUB.mkv')]).reason, 'hardsub');
});
test('probe catches short clips without treating missing/invalid runtime as evidence', () => {
  assert.equal(isProbedClip(1200, 7200), true);
  for (const duration of [undefined, NaN, Infinity, 0, 7000]) assert.equal(isProbedClip(duration, 7200), false);
  assert.equal(isProbedClip(1200), false);
});
test('bad-copy badges survive probe dimensions and transcoding', () => {
  for (const qualityLabel of ['CAM', 'EXTRA', 'HC']) assert.equal(formatQualityBadge({ stream: { qualityLabel }, probedVideo: { height: 2160 }, transcodedH264: true }), qualityLabel);
});
test('cache is scoped by type and episode, expires, and clears when a proper copy appears', () => {
  const values = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => values.set(key, value) } });
  try {
    cacheQualityGate('movie', 'tt1', { blocked: true, reason: 'cam' });
    assert.equal(readQualityGate('movie', 'tt1')?.blocked, true);
    assert.equal(readQualityGate('series', 'tt1'), null);
    assert.equal(readQualityGate('movie', 'tt1:1:1'), null);
    cacheQualityGate('movie', 'tt1', { blocked: false, reason: null });
    assert.equal(readQualityGate('movie', 'tt1')?.blocked, false);
    const key = [...values.keys()][0];
    values.set(key, JSON.stringify({ blocked: true, reason: 'cam', checkedAt: Date.now() - 86400001 }));
    assert.equal(readQualityGate('movie', 'tt1'), null);
    values.set(key, '{');
    assert.equal(readQualityGate('movie', 'tt1'), null);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete (globalThis as any).localStorage;
  }
});

test('an untagged re-upload the same size as a TELESYNC copy is gated as CAM', async () => {
  const { qualityGateDecision, qualityGateReason } = await import('../src/lib/qualityGate.ts');
  const gb = 1024 ** 3;
  const untagged = { name: 'Torrentio 1080p', title: 'Jujutsu Kaisen Execution 2025 1080p', filename: 'Jujutsu Kaisen Execution 2025 1080p.mp4', sizeBytes: 4.56 * gb };
  const ts = { name: 'Torrentio TeleSync', title: 'Jujutsu Kaisen Execution 2025 1080p TELESYNC x264-RGB', sizeBytes: 4.561 * gb };
  const extra = { name: 'Play', title: 'Extras/Shibuya Incident x Culling Game - Opening Day Stage Greeting.mkv', sizeBytes: 3.8 * gb };
  assert.equal(qualityGateReason(untagged, 'JUJUTSU KAISEN: Execution'), null);
  assert.equal(qualityGateReason(untagged, 'JUJUTSU KAISEN: Execution', [untagged, ts, extra]), 'cam');
  const gate = qualityGateDecision([untagged, extra, ts], 'JUJUTSU KAISEN: Execution');
  assert.equal(gate.blocked, true);
  // A different-size untagged copy is still treated as proper.
  const web = { name: 'Torrentio 1080p', title: 'Jujutsu Kaisen Execution 2025 1080p', sizeBytes: 2.1 * gb };
  assert.equal(qualityGateDecision([web, ts], 'JUJUTSU KAISEN: Execution').blocked, false);
});

test('isQualityGateFresh enforces the 6h probe cooldown', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(QUALITY_GATE_PROBE_TTL, 6 * 60 * 60 * 1000);
  assert.equal(isQualityGateFresh(null, now), false);
  assert.equal(isQualityGateFresh({ blocked: true, reason: 'cam', checkedAt: now - 5 * 60 * 60 * 1000 }, now), true);
  assert.equal(isQualityGateFresh({ blocked: false, reason: null, checkedAt: now - 6 * 60 * 60 * 1000 }, now), false);
  assert.equal(isQualityGateFresh({ blocked: true, reason: 'cam', checkedAt: now + 1000 }, now), false);
});

test('isMovieInCinemaWindow and shouldProbeMovieQualityGate filter recent released movies and skip series/upcoming/fresh', () => {
  const nowMs = Date.parse('2026-12-16T12:00:00Z');
  const nowDate = new Date(nowMs);
  assert.equal(isMovieInCinemaWindow({ releaseDate: '2026-12-16' }, nowDate), true);
  assert.equal(isMovieInCinemaWindow({ releaseDate: '2026-10-15' }, nowDate), true);
  assert.equal(isMovieInCinemaWindow({ releaseDate: '2026-12-20' }, nowDate), false);
  assert.equal(isMovieInCinemaWindow({ releaseDate: '2026-06-01' }, nowDate), false);
  assert.equal(isMovieInCinemaWindow({ year: '2026' }, nowDate), true);
  assert.equal(isMovieInCinemaWindow({ year: '2024' }, nowDate), false);
  assert.equal(isMovieInCinemaWindow({}, nowDate), false);

  assert.equal(shouldProbeMovieQualityGate({ type: 'series', releaseDate: '2026-12-01', cachedGate: null, now: nowMs }), false);
  assert.equal(shouldProbeMovieQualityGate({ type: 'movie', releaseDate: '2026-12-01', upcoming: true, cachedGate: null, now: nowMs }), false);
  assert.equal(shouldProbeMovieQualityGate({ type: 'movie', releaseDate: '2026-12-01', cachedGate: null, now: nowMs }), true);
  assert.equal(shouldProbeMovieQualityGate({
    type: 'movie',
    releaseDate: '2026-12-01',
    cachedGate: { blocked: false, reason: null, checkedAt: nowMs - 60_000 },
    now: nowMs,
  }), false);
  assert.equal(shouldProbeMovieQualityGate({
    type: 'movie',
    releaseDate: '2026-12-01',
    cachedGate: { blocked: true, reason: 'cam', checkedAt: nowMs - 7 * 60 * 60 * 1000 },
    now: nowMs,
  }), true);
});

test('probeMovieQualityGate detects CAM-only copies, clears on proper copies, and skips caching on error', async () => {
  const writes: Array<{ type: string; videoId: string; blocked: boolean; reason: string | null }> = [];
  const writeGate = (type: string, videoId: string, d: { blocked: boolean; reason: any }) => {
    writes.push({ type, videoId, blocked: d.blocked, reason: d.reason });
  };
  const camStream = parseStream({ name: 'Torrentio 1080p', title: 'Movie.2026.1080p.CAM.mkv', url: 'https://x/cam.mp4' }, 'Torrentio', 'en', false);
  const webStream = parseStream({ name: 'Torrentio 1080p', title: 'Movie.2026.1080p.WEB-DL.mkv', url: 'https://x/web.mp4' }, 'Torrentio', 'en', false);
  // a real digital release comes in several copies (one or two alone on a new film read as a relabelled recording)
  const webStream2 = parseStream({ name: 'Torrentio 2160p', title: 'Movie.2026.2160p.AMZN.WEB-DL.mkv', url: 'https://x/web2.mp4' }, 'Torrentio', 'en', false);
  const webStream3 = parseStream({ name: 'Torrentio 720p', title: 'Movie.2026.720p.WEBRip.x264.mkv', url: 'https://x/web3.mp4' }, 'Torrentio', 'en', false);

  const camRes = await probeMovieQualityGate(
    { videoId: 'tt100', title: 'Movie', releaseDate: '2026-10-01' },
    { fetchStreams: async () => [camStream], writeGate },
  );
  assert.equal(camRes?.blocked, true);
  assert.equal(camRes?.reason, 'cam');
  assert.deepEqual(writes[0], { type: 'movie', videoId: 'tt100', blocked: true, reason: 'cam' });

  const webRes = await probeMovieQualityGate(
    { videoId: 'tt100', title: 'Movie', releaseDate: '2026-10-01' },
    { fetchStreams: async () => [camStream, webStream, webStream2, webStream3], writeGate },
  );
  assert.equal(webRes?.blocked, false);
  assert.deepEqual(writes[1], { type: 'movie', videoId: 'tt100', blocked: false, reason: null });

  const errRes = await probeMovieQualityGate(
    { videoId: 'tt101', title: 'Movie', releaseDate: '2026-10-01' },
    { fetchStreams: async () => { throw new Error('offline'); }, writeGate },
  );
  assert.equal(errRes, null);
  assert.equal(writes.length, 2);
});

test('qualityGate honors qualityLabel CAM unless the film title itself triggers CAM', () => {
  const labeledCam = { name: 'Addon 1080p', title: 'NewFilm 2026 1080p', filename: 'NewFilm.2026.1080p.mkv', qualityLabel: 'CAM' };
  assert.equal(qualityGateReason(labeledCam, 'NewFilm'), 'cam');

  // A real movie titled 'Cam' or 'Webcam' with a proper WEB-DL must NOT be blocked even if parseStream tagged qualityLabel='CAM'
  const camFilmWeb = parseStream({ name: 'Torrentio 1080p', title: 'Cam.2018.1080p.NF.WEB-DL.x264', url: 'https://x/c.mp4' }, 'Torrentio', 'en', false);
  assert.equal(qualityGateReason(camFilmWeb, 'Cam'), null);
  const webcamFilmWeb = parseStream({ name: 'Torrentio 1080p', title: 'Webcam.2024.1080p.WEB-DL.x264', url: 'https://x/w.mp4' }, 'Torrentio', 'en', false);
  assert.equal(qualityGateReason(webcamFilmWeb, 'Webcam'), null);
  const webcamParenWeb = parseStream({ name: 'Torrentio 1080p', title: 'Webcam (2024) 1080p BluRay x264', url: 'https://x/wp.mp4' }, 'Torrentio', 'en', false);
  assert.equal(qualityGateReason(webcamParenWeb, 'Webcam'), null);

  // Genuine CAM copies of 'Webcam' are still blocked
  const webcamRealCam = parseStream({ name: 'Torrentio 1080p', title: 'Webcam.2024.1080p.WEBCAM.x264', url: 'https://x/wc.mp4' }, 'Torrentio', 'en', false);
  assert.equal(qualityGateReason(webcamRealCam, 'Webcam'), 'cam');
});

test('CAM regex catches underscores, v2 suffixes, HDTELESYNC, WEBCAM, and R5 without false positives', () => {
  for (const name of [
    'Movie_2025_1080p_HDCAM_x264.mkv',
    'Movie_2025_1080p_TS_x264.mkv',
    'Movie_2025_1080p_TELESYNC_x264.mkv',
    'Movie_2025_720p_PreDVD_x264.mkv',
    'Movie_2025_1080p_HC_HDRip.mkv',
    'Movie_2025_CAMRip_x264.mkv',
    'Movie_2025_1080p_Line_Audio.mp4',
    'Movie.2025.1080p.HDTSv2.x264.mkv',
    'Movie.2025.1080p.TelesyncV2.x264.mkv',
    'Movie.2025.1080p.HDCAMv2.x264.mkv',
    'Movie.2025.1080p.HDTELESYNC.x264.mkv',
    'Movie.2025.1080p.WEBCAM.x264.mkv',
    'Movie.2025.1080p.Web-Cam.x264.mkv',
    'Movie.2025.1080p.R5.x264.mkv',
    'Movie_2025_1080p_R5_LINE.mkv',
  ]) {
    assert.equal(isCamRip(name, 'Movie'), true, `should catch CAM: ${name}`);
  }

  // Must NOT false-positive on standalone v2, MPEG-TS with underscores, or real titles named Webcam/Cam
  for (const [name, title] of [
    ['Movie.2025.1080p.v2.WEB-DL.x264.mkv', 'Movie'],
    ['Movie_2025_1080p_MPEG_TS.mkv', 'Movie'],
    ['Movie_2025_1080p_H264_TS_MP4', 'Movie'],
    ['Webcam.2024.1080p.WEB-DL.x264.mkv', 'Webcam'],
    ['Webcam (2024) 1080p BluRay.mkv', 'Webcam'],
  ]) {
    assert.equal(isCamRip(name, title), false, `false positive on: ${name}`);
  }
});
