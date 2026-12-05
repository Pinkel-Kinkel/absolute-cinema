// Ranking rules for stream choice (CAM, dubs, seeders, cinema window).
// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
import {
  hasUnwantedAudio, inCinemaWindow, isCamRip, isExtra, isForeignHardSub, nextSource, parseSeeders, parseStream, rankStreams,
} from '../src/lib/streams.ts';
import { audioLangCode, demoteBad, judgeProbe, nextBetter, streamKey } from '../src/lib/failover.ts';

const mk = (title: string, file = '', i = Math.random()) =>
  parseStream({ name: 'Torrentio\n1080p', title, url: `https://x/${i}.mp4`, behaviorHints: file ? { filename: file } : undefined }, 'T', 'ja', true);

test('JJK Execution: an Arabic CAM never beats an English / Japanese WEB-DL', () => {
  const arabicCam = mk('Jujutsu.Kaisen.Execution.2025.1080p.HDCAM.Arabic\n👤 900 💾 2 GB');
  const arabicSub = mk('Jujutsu Kaisen Execution 2025 1080p WEB-DL مترجم\n👤 500 💾 2 GB');
  const egybest = mk('Jujutsu.Kaisen.Execution.2025.1080p.WEB-DL.EgyBest\n👤 400 💾 2 GB');
  const web = mk('Jujutsu.Kaisen.Execution.2025.1080p.WEB-DL.x264.JPN\n👤 12 💾 3 GB');
  const dual = mk('Jujutsu.Kaisen.Execution.2025.1080p.BluRay.Dual.Audio\n👤 8 💾 4 GB');
  const ranked = rankStreams([arabicCam, arabicSub, egybest, web, dual], { audio: 'ja', hasFfmpeg: true });
  assert.ok([web.url, dual.url].includes(ranked[0].url), ranked.map((s) => s.title).join(' | '));
  assert.ok(ranked.slice(-3).every((s) => [arabicCam.url, arabicSub.url, egybest.url].includes(s.url)));
});

test('foreign audio is parsed from words and flags', () => {
  const ar = mk('Movie 1080p 🇸🇦');
  assert.equal(ar.audio, 'dub');
  assert.ok(hasUnwantedAudio(ar));
  const hin = parseStream({ name: 'T', title: 'Film.2025.1080p.WEB-DL.Hindi', url: 'https://x/h.mp4' }, 'T', 'en', false);
  assert.ok(hasUnwantedAudio(hin));
  const hinEng = parseStream({ name: 'T', title: 'Film.2025.1080p.WEB-DL.Hindi.English', url: 'https://x/he.mp4' }, 'T', 'ja', false);
  assert.ok(!hasUnwantedAudio(hinEng));
  const lat = parseStream({ name: 'T', title: 'Film 2025 1080p LAT 🇲🇽', url: 'https://x/l.mp4' }, 'T', 'en', false);
  assert.ok(hasUnwantedAudio(lat));
  const multi = parseStream({ name: 'T', title: 'Film 2025 1080p MULTI 🇷🇺 🇬🇧', url: 'https://x/m.mp4' }, 'T', 'en', false);
  assert.ok(!hasUnwantedAudio(multi));
  assert.ok(!hasUnwantedAudio(parseStream({ name: 'T', title: 'Film 2025 1080p ESub English Subs', url: 'https://x/e.mp4' }, 'T', 'en', false)));
});

test('hard-subs, CAM names and extras', () => {
  assert.ok(isForeignHardSub('Film 2025 AR-SUB'));
  assert.ok(isForeignHardSub('[Akwam] Film 2025'));
  assert.ok(!isForeignHardSub('Film.2025.1080p.WEB-DL.x264'));
  for (const n of ['HDCAM', 'CAMRip', 'HQCAM', 'HDTS', 'TELESYNC', 'TELECINE', 'HDTC', 'PDVD', 'PreDVD', 'NEW SOURCE', 'HQ-TS'])
    assert.ok(isCamRip(`Film.2025.1080p.${n}.x264`), n);
  assert.ok(!isCamRip('Film.2025.1080p.WEB-DL.x264'));
  assert.ok(isExtra('Shibuya Incident x Culling Game - Opening Day Stage Greeting.mkv'));
  assert.ok(isExtra('Film.2025.Trailer.1080p'));
  assert.ok(!isExtra('The.Interview.2014.1080p.BluRay', 'The Interview'));
});

test('seeders: parsed in every addon style; a dead torrent loses to a healthy one', () => {
  assert.equal(parseSeeders('👤 42 💾 2 GB'), 42);
  assert.equal(parseSeeders('Seeders: 17'), 17);
  assert.equal(parseSeeders('1080p | S:9 | 2GB'), 9);
  const mkE = (s: number) => parseStream({ name: 'T\n1080p', title: `Film.2025.1080p.WEB-DL.x264\n👤 ${s} 💾 2 GB`, url: `https://x/${s}.mp4` }, 'T', 'en', false);
  const dead = mkE(1), alive = mkE(60);
  assert.equal(rankStreams([dead, alive])[0].url, alive.url);
});

test('still in cinemas: an untagged copy loses to a WEB-DL, even with more seeders', () => {
  const now = Date.parse('2026-01-10');
  assert.ok(inCinemaWindow('2025-12-05', now));
  assert.ok(!inCinemaWindow('2025-06-01', now));
  const mkE = (t: string) => parseStream({ name: 'T\n1080p', title: t, url: `https://x/${t.length}.mp4` }, 'T', 'en', false);
  const untagged = mkE('Film.2025.1080p.x264-GRP\n👤 800 💾 2 GB');
  const web = mkE('Film.2025.1080p.WEB-DL.x264\n👤 20 💾 3 GB');
  assert.equal(rankStreams([untagged, web], { releaseDate: '2025-12-05', now })[0].url, web.url);
  // long after release the untagged, healthier copy is fine
  assert.equal(rankStreams([web, untagged], { releaseDate: '2025-06-01', now })[0].url, untagged.url);
});

test('failover skips foreign dubs and known bad copies', () => {
  const cur = mk('Film 1080p WEB-DL JPN\n👤 50', 'a.mkv');
  const ar = mk('Film 1080p WEB-DL Arabic\n👤 500', 'b.mkv');
  const en = mk('Film 1080p WEB-DL Dual Audio\n👤 5', 'c.mkv');
  const ranked = [cur, ar, en];
  assert.equal(nextSource(cur, ranked, [])?.url, en.url);
  assert.equal(nextBetter(cur, [cur, en, ar], [], [streamKey(en)]), null, 'never fall back to a known foreign dub');
  assert.deepEqual(demoteBad([cur, en], [streamKey(cur)]).map((s) => s.url), [en.url, cur.url]);
  assert.ok(!streamKey({ url: 'https://addon/SECRET-TOKEN/play', title: 'x' }).includes('SECRET'));
});

test('probe verdicts: foreign audio, tiny picture, wrong length', () => {
  assert.equal(audioLangCode('ara'), 'ar');
  assert.equal(audioLangCode('und', 'Arabic'), 'ar');
  const opts = { originalLang: 'ja', anime: true, expectedRuntimeSec: 5280 };
  assert.equal(judgeProbe({ audio: [{ lang: 'ara' }], duration: 5300, video: { height: 1080 } }, opts), 'audio');
  assert.equal(judgeProbe({ audio: [{ lang: 'ara' }, { lang: 'jpn' }], duration: 5300 }, opts), null);
  assert.equal(judgeProbe({ audio: [{ lang: 'und' }], duration: 5300 }, opts), null);
  assert.equal(judgeProbe({ audio: [{ lang: 'jpn' }], video: { height: 360 }, duration: 5300 }, opts), 'resolution');
  assert.equal(judgeProbe({ audio: [{ lang: 'jpn' }], duration: 1500 }, opts), 'duration');
});
