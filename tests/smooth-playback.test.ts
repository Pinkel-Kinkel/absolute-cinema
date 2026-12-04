// Mission 58: prevent stutter by preferring H.264 8-bit via parallel probe, switch stream on frame drops
// (high-quality transcode only as fallback + honest quality badge), and keep subtitles synced across remux/switches.
// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
import {
  isHardVideoProbe, isLikelyHardVideo, isSmoothH264Probe, isTenBitPixFmt,
  isUncachedRd, parseStream, rankStreams, shouldTranscodeVideoToH264,
} from '../src/lib/streams.ts';
import {
  beginRemuxClock, chooseBestProbedCandidate, directClock, formatQualityBadge,
  hasCueDurationMismatch, nextSmoothSource, parseReleaseMeta, pickProbeCandidates,
  readSyncOffset, realFilmTime, releaseFilename, scoreSubtitlesForRelease,
  settleRemuxClock, streamReleaseId, subtitleCueTime, writeSyncOffset,
} from '../src/lib/failover.ts';
import { H264_HIGH_QUALITY, remuxArgs } from '../server/ffmpeg.mjs';
import type { SubtitleTrack } from '../src/types.ts';

const mk = (name: string, title: string, url: string, opts?: { filename?: string; infoHash?: string; orig?: string; anime?: boolean }) =>
  parseStream(
    {
      name,
      title,
      url,
      infoHash: opts?.infoHash,
      behaviorHints: opts?.filename ? { filename: opts.filename } : undefined,
    },
    'Torrentio',
    opts?.orig ?? 'en',
    opts?.anime ?? false,
  );

test('detects 10-bit pixel formats, underscore codec names, smooth H.264 8-bit probes and uncached RD streams', async () => {
  assert.equal(isTenBitPixFmt('yuv420p10le'), true);
  assert.equal(isTenBitPixFmt('yuv422p10be'), true);
  assert.equal(isTenBitPixFmt('p010le'), true);
  assert.equal(isTenBitPixFmt('yuv420p'), false);
  assert.equal(isTenBitPixFmt('nv12'), false);
  assert.equal(isTenBitPixFmt(undefined), false);

  assert.equal(isSmoothH264Probe({ codec: 'h264', pix_fmt: 'yuv420p' }), true);
  assert.equal(isSmoothH264Probe({ codec: 'avc1', pix_fmt: 'nv12' }), true);
  assert.equal(isSmoothH264Probe({ codec: 'h264', pix_fmt: 'yuv420p10le' }), false);
  assert.equal(isSmoothH264Probe({ codec: 'hevc', pix_fmt: 'yuv420p' }), false);
  assert.equal(isSmoothH264Probe({ codec: 'av1', pix_fmt: 'yuv420p' }), false);

  assert.equal(isHardVideoProbe({ codec: 'hevc', pix_fmt: 'yuv420p' }), true);
  assert.equal(isHardVideoProbe({ codec: 'h264', pix_fmt: 'yuv420p10le' }), true);
  assert.equal(isHardVideoProbe({ codec: 'h264', pix_fmt: 'yuv420p' }), false);

  // Underscore-delimited filenames like Movie_1080p_x265_10bit.mkv are parsed accurately.
  const u265 = mk('[RD⚡] Torrentio\n1080p', 'The_Wolf_of_Wall_Street_1080p_x265_10bit.mkv', 'https://rd/1');
  const u264 = mk('[RD⚡] Torrentio\n1080p', 'The_Wolf_of_Wall_Street_1080p_x264.mkv', 'https://rd/2');
  assert.equal(u265.codec, 'HEVC');
  assert.equal(u264.codec, 'H.264');
  assert.equal(isLikelyHardVideo(u265), true);
  assert.equal(isLikelyHardVideo(u264), false);

  // H.264 10-bit (Hi10P) needs transcode fallback when no 8-bit copy exists.
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'h264', pix_fmt: 'yuv420p10le', width: 1920, height: 1080 },
    }),
    true,
  );

  const rdCached = mk('[RD⚡] Torrentio\n1080p', 'Film.1080p.mkv', 'https://rd/cached');
  const rdUncached = mk('[RD download] Torrentio\n1080p', 'Film.1080p.mkv', 'https://rd/uncached');
  const plain = mk('Addon\n1080p', 'Film.1080p.mkv', 'https://cdn.example/film.mp4');
  assert.equal(isUncachedRd(rdCached), false);
  assert.equal(isUncachedRd(rdUncached), true);
  assert.equal(isUncachedRd(plain), false);
});

test('parallel probe selection pulls H.264 candidates and picks smooth H.264 8-bit over HEVC/10-bit without degrading resolution', () => {
  const hevcTop = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.mp4\n👤 200 💾 2.5 GB', 'https://rd/hevc-untagged');
  const hevc2 = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x265.10bit-RBG.mp4\n👤 150 💾 2.2 GB', 'https://rd/hevc2');
  const uncachedH264 = mk('[RD download] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x264-YIFY.mp4\n👤 300 💾 2 GB', 'https://rd/uncached');
  const camH264 = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.HDCAM.x264.mp4\n👤 100 💾 2 GB', 'https://rd/cam');
  const h264Good = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x264-SPARKS.mkv\n👤 90 💾 11 GB', 'https://rd/h264-sparks');
  const h264720 = mk('[RD⚡] Torrentio\n720p', 'Wolf.2013.720p.BluRay.x264-SPARKS.mkv\n👤 120 💾 5 GB', 'https://rd/h264-720');

  const ranked = [hevcTop, hevc2, uncachedH264, camH264, h264Good, h264720];
  const picks = pickProbeCandidates(ranked, { max: 3 });
  assert.equal(picks[0].url, hevcTop.url);
  assert.ok(picks.some((s) => s.url === h264Good.url), 'pulls RD-cached 1080p H.264 into parallel probe');
  assert.ok(!picks.some((s) => s.url === uncachedH264.url), 'skips uncached RD when top is cached');
  assert.ok(!picks.some((s) => s.url === camH264.url), 'skips CAM');
  assert.ok(!picks.some((s) => s.url === h264720.url), 'does not pull lower-res 720p');

  // Probe reveals top is actually HEVC 10-bit while h264Good is H.264 8-bit cinema 1920x800 (1080p).
  const win = chooseBestProbedCandidate(
    [
      {
        stream: hevcTop,
        probe: { container: 'mp4', duration: 10800, video: { codec: 'hevc', pix_fmt: 'yuv420p10le', width: 1920, height: 800, fps: 23.976 }, audio: [{ index: 0, lang: 'eng', codec: 'aac', default: true }] },
      },
      {
        stream: h264Good,
        probe: { container: 'mkv', duration: 10800, video: { codec: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 800, fps: 23.976 }, audio: [{ index: 0, lang: 'eng', codec: 'dts', default: true }] },
      },
    ],
    { originalLang: 'en', expectedRuntimeSec: 10800, targetQuality: 1080 },
  );
  assert.equal(win?.stream.url, h264Good.url);
  assert.equal(win?.smooth, true);

  // If only a 720p H.264 copy exists alongside a playable 1080p HEVC copy, never degrade resolution.
  const keep1080 = chooseBestProbedCandidate(
    [
      {
        stream: hevcTop,
        probe: { container: 'mp4', duration: 10800, video: { codec: 'hevc', pix_fmt: 'yuv420p10le', width: 1920, height: 1080 }, audio: [{ index: 0, lang: 'eng', codec: 'aac', default: true }] },
      },
      {
        stream: h264720,
        probe: { container: 'mkv', duration: 10800, video: { codec: 'h264', pix_fmt: 'yuv420p', width: 1280, height: 720 }, audio: [{ index: 0, lang: 'eng', codec: 'aac', default: true }] },
      },
    ],
    { originalLang: 'en', expectedRuntimeSec: 10800, targetQuality: 1080 },
  );
  assert.equal(keep1080?.stream.url, hevcTop.url);
  assert.equal(keep1080?.smooth, false);
});

test('on stutter: nextSmoothSource switches to RD-cached same-res H.264 and returns null when none exists', () => {
  const cur = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x265.10bit-RBG.mp4', 'https://rd/cur');
  const hevcAlt = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.HEVC-QxR.mkv', 'https://rd/hevc');
  const untaggedActuallyHevc = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.mp4', 'https://rd/secret-hevc');
  const lower720 = mk('[RD⚡] Torrentio\n720p', 'Wolf.2013.720p.BluRay.x264.mp4', 'https://rd/720');
  const uncached = mk('[RD download] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x264-YTS.mp4', 'https://rd/uncached');
  const smooth1080 = mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x264-SPARKS.mkv', 'https://rd/sparks');
  const smooth4k = mk('[RD⚡] Torrentio\n4K', 'Wolf.2013.2160p.BluRay.x264.mkv', 'https://rd/4k-h264');

  const knownProbes = new Map([
    [untaggedActuallyHevc.url!, { video: { codec: 'hevc', pix_fmt: 'yuv420p10le', width: 1920, height: 1080 } }],
  ]);

  const ranked = [cur, hevcAlt, untaggedActuallyHevc, lower720, uncached, smooth4k, smooth1080];
  const next = nextSmoothSource(cur, ranked, [], [], { knownProbes });
  assert.equal(next?.url, smooth1080.url, 'prefers same-res RD-cached H.264 over 4K, 720p, HEVC, probed-HEVC and uncached');

  // If 1080p H.264 already failed, can upgrade to 4K H.264 (never downgrade to 720p).
  const next2 = nextSmoothSource(cur, ranked, [smooth1080.url!], [], { knownProbes });
  assert.equal(next2?.url, smooth4k.url);

  // If no smooth same-or-higher-res copy remains, return null so Player falls back to high-quality transcode.
  const none = nextSmoothSource(cur, [cur, hevcAlt, untaggedActuallyHevc, lower720, uncached], [], [], { knownProbes });
  assert.equal(none, null);
});

test('high-quality H.264 transcode keeps source resolution and uses 10 Mbps (QSV) or cq/crf 18-20; badge stays honest', () => {
  for (const [name, expectedFlag, expectedVal] of [
    ['h264_qsv', '-b:v', '10M'],
    ['h264_nvenc', '-cq', '19'],
    ['h264_amf', '-qp_i', '19'],
    ['libx264', '-crf', '18'],
  ] as const) {
    const args = remuxArgs('https://rd/wolf.mp4', 0, 120, name, { highQuality: true });
    assert.equal(args[args.indexOf(expectedFlag) + 1], expectedVal, name);
    assert.ok(!args.includes('-s'), `${name} never passes -s scale down`);
    assert.ok(!args.some((a: string) => /scale=/i.test(a)), `${name} never uses scale= filter`);
    assert.ok(H264_HIGH_QUALITY[name]);
  }

  // Honest quality badge: uses probed/cinema resolution and strips HDR/DV when transcoded to 8-bit SDR H.264.
  assert.equal(
    formatQualityBadge({
      stream: { qualityLabel: '4K', hdr: 'HDR' },
      probedVideo: { width: 3840, height: 1608 },
      transcodedH264: false,
    }),
    '4K · HDR',
  );
  assert.equal(
    formatQualityBadge({
      stream: { qualityLabel: '4K', hdr: 'HDR' },
      probedVideo: { width: 3840, height: 1608 },
      transcodedH264: true,
    }),
    '4K',
  );
  assert.equal(
    formatQualityBadge({
      stream: { qualityLabel: '1080p', hdr: undefined },
      probedVideo: { width: 1280, height: 720 },
      transcodedH264: false,
    }),
    '720p',
  );
  assert.equal(
    formatQualityBadge({
      stream: { qualityLabel: 'CAM', hdr: undefined },
      probedVideo: { width: 1920, height: 1080 },
    }),
    'CAM',
  );
});

test('remux clock and subtitle time mapping follow exact real film time across start, nonzero origin settle, and seeks', () => {
  const dur = 10800; // 3 hours

  // 1. Direct playback
  const direct = directClock();
  assert.equal(realFilmTime(612.5, direct, dur), 612.5);
  assert.equal(subtitleCueTime(612.5, direct, 0, dur), 612.5);
  assert.equal(subtitleCueTime(612.5, direct, 1.5, dur), 611);

  // 2. Start remux at 600.7 s -> pinned at 600 while loading (subtitles never jump back to 0:00)
  const pending = beginRemuxClock(600.7, dur);
  assert.equal(pending.requestedStart, 600);
  assert.equal(realFilmTime(0, pending, dur), 600);
  assert.equal(subtitleCueTime(0, pending, 0.25, dur), 599.75);

  // 3. First fragmented MP4 arrives with nonzero origin 4.2 s while mediaCurrentTime is 0
  const s1 = settleRemuxClock(pending, 4.2, 0);
  assert.equal(s1.settled, true);
  assert.ok(s1.seekMediaTo !== null && Math.abs(s1.seekMediaTo - 4.201) < 1e-9);
  assert.equal(s1.clock.shift, 600 - 4.2);
  assert.equal(s1.clock.pending, null);
  assert.ok(Math.abs(realFilmTime(4.201, s1.clock, dur) - 600.001) < 1e-6);
  assert.ok(Math.abs(subtitleCueTime(14.201, s1.clock, 0.5, dur) - 609.501) < 1e-6);

  // 4. Settling a second time is a no-op (origin is normalized strictly once)
  const again = settleRemuxClock(s1.clock, 4.2, 14.201);
  assert.equal(again.settled, false);
  assert.equal(again.clock.shift, s1.clock.shift);

  // 5. In-buffer seek to real time 605.0 s -> el.currentTime = 605.0 - shift
  const inBufMedia = 605.0 - s1.clock.shift;
  assert.ok(Math.abs(realFilmTime(inBufMedia, s1.clock, dur) - 605.0) < 1e-6);
  assert.ok(Math.abs(subtitleCueTime(inBufMedia, s1.clock, 0, dur) - 605.0) < 1e-6);

  // 6. Out-of-buffer seek to 1800 s where browser already starts at origin 1.75 s (no seeked event!)
  const seek2 = beginRemuxClock(1800, dur);
  const s2 = settleRemuxClock(seek2, 1.75, 1.75);
  assert.equal(s2.settled, true);
  assert.equal(s2.seekMediaTo, null);
  assert.ok(Math.abs(realFilmTime(1.75, s2.clock, dur) - 1800) < 1e-6);
  assert.ok(Math.abs(subtitleCueTime(23.75, s2.clock, -0.5, dur) - 1822.5) < 1e-6);
});

test('release-matched subtitle scoring re-picks matching release group, source, edition, fps and flags duration mismatches', () => {
  const sBluRay = mk('[RD⚡] Torrentio\n1080p', 'The.Wolf.of.Wall.Street.2013.1080p.BluRay.x264-SPARKS.mkv\n👤 100 💾 12 GB', 'https://rd/sparks');
  const sWebDl = mk('[RD⚡] Torrentio\n1080p', 'The.Wolf.of.Wall.Street.2013.1080p.WEB-DL.x264-EVO.mkv\n👤 100 💾 8 GB', 'https://rd/evo');

  assert.equal(releaseFilename(sBluRay), 'The.Wolf.of.Wall.Street.2013.1080p.BluRay.x264-SPARKS.mkv');
  assert.equal(parseReleaseMeta(releaseFilename(sBluRay)).group, 'sparks');
  assert.equal(parseReleaseMeta(releaseFilename(sBluRay)).source, 'bluray');
  assert.equal(parseReleaseMeta(releaseFilename(sWebDl)).group, 'evo');
  assert.equal(parseReleaseMeta(releaseFilename(sWebDl)).source, 'web');

  const subs: SubtitleTrack[] = [
    { id: 'w1', lang: 'heb', url: 'https://s/1', label: 'Wizdom · The.Wolf.of.Wall.Street.2013.1080p.BluRay.x264-SPARKS.srt', synced: false, score: 40 },
    { id: 'w2', lang: 'heb', url: 'https://s/2', label: 'Wizdom · The.Wolf.of.Wall.Street.2013.1080p.WEB-DL.x264-EVO.srt', synced: false, score: 40 },
    { id: 'w3', lang: 'heb', url: 'https://s/3', label: 'Wizdom · The.Wolf.of.Wall.Street.2013.BluRay.25fps.srt', synced: false, score: 40 },
    { id: 'w4', lang: 'heb', url: 'https://s/4', label: 'Wizdom · The.Wolf.of.Wall.Street.2013.Extended.1080p.BluRay.srt', synced: false, score: 40 },
  ];

  // Playing BluRay-SPARKS at 23.976 fps -> picks SPARKS BluRay, penalizes 25fps & Extended mismatch.
  const forSparks = scoreSubtitlesForRelease(subs, { releaseName: releaseFilename(sBluRay), fps: 23.976, quality: 1080 });
  assert.equal(forSparks[0].id, 'w1');
  assert.ok(forSparks[0].score > forSparks.find((x) => x.id === 'w3')!.score + 50);
  assert.ok(forSparks[0].score > forSparks.find((x) => x.id === 'w4')!.score + 50);

  // Switching to WEB-DL-EVO -> re-picks EVO WEB-DL over SPARKS BluRay!
  const forEvo = scoreSubtitlesForRelease(subs, { releaseName: releaseFilename(sWebDl), fps: 23.976, quality: 1080 });
  assert.equal(forEvo[0].id, 'w2');

  // Re-scoring is idempotent.
  const forEvo2 = scoreSubtitlesForRelease(forEvo, { releaseName: releaseFilename(sWebDl), fps: 23.976, quality: 1080 });
  assert.deepEqual(forEvo2.map((x) => x.score), forEvo.map((x) => x.score));

  // Duration mismatch detection catches extended-cut / 25fps overrun and truncated subs, allows normal credits tail.
  const mkCues = (end: number) => Array.from({ length: 30 }, (_, i) => ({ s: i * 10, e: i === 29 ? end : i * 10 + 4 }));
  assert.equal(hasCueDurationMismatch(mkCues(10200), 10800), false, 'normal credits tail ok');
  assert.equal(hasCueDurationMismatch(mkCues(11500), 10800), true, 'cues running >3.5%+30s past movie end');
  assert.equal(hasCueDurationMismatch(mkCues(6000), 10800), true, 'cues ending far too early');
});

test('manual subtitle sync offset stays scoped to the exact release and keeps marquee-sync numeric', () => {
  const vid = 'tt0993846';
  const relA = streamReleaseId(mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x265-RBG.mp4', 'https://rd/a'));
  const relB = streamReleaseId(mk('[RD⚡] Torrentio\n1080p', 'Wolf.2013.1080p.BluRay.x264-SPARKS.mkv', 'https://rd/b'));
  assert.notEqual(relA, relB);

  const savedA = writeSyncOffset(null, vid, relA, 2.25);
  assert.equal(savedA.value, '2.25', 'marquee-sync-<videoId> stays a plain numeric string for accountSync');
  assert.equal(readSyncOffset(savedA.value, relA, savedA.metaRaw, vid), 2.25, 'restored for same release');
  assert.equal(readSyncOffset(savedA.value, relB, savedA.metaRaw, vid), 0, 'reset to 0 for different release');

  const savedB = writeSyncOffset(savedA.metaRaw, vid, relB, -0.75);
  assert.equal(savedB.value, '-0.75');
  assert.equal(readSyncOffset(savedB.value, relB, savedB.metaRaw, vid), -0.75);
  assert.equal(readSyncOffset(savedB.value, relA, savedB.metaRaw, vid), 2.25, 'previous release offset preserved when switching back');

  // Legacy untagged plain number does not leak onto a named release.
  assert.equal(readSyncOffset('3.5', relB, null, vid), 0);
  assert.equal(readSyncOffset('3.5', undefined, null, vid), 3.5);
});

test('switchingSmoother toast is localized and Player SubtitleOverlay reacts to remuxGen settling', () => {
  const i18n = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');
  const player = readFileSync(new URL('../src/pages/Player.tsx', import.meta.url), 'utf8');
  assert.ok(i18n.includes("switchingSmoother: 'עובר למקור חלק יותר…'"));
  assert.ok(i18n.includes("switchingSmoother: 'Switching to a smoother source…'"));
  assert.ok(player.includes("t('switchingSmoother')"));
  assert.ok(!player.includes('עובר למקור חלק יותר…'));
  assert.ok(player.includes('remuxGen={remuxGen}'));
});
