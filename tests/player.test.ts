import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDecodingConfig, debridPlaceholderKind, detectTranscodeCodec,
  isDebridPlaceholder, isDebridPlaceholderUrl, isRdCached, nextSource,
  parseStream, rankStreams, shouldTranscodeVideoToH264,
} from '../src/lib/streams.ts';
import { evaluateFrameDrops } from '../src/lib/playerTime.ts';
import {
  ffmpegRoute,
  H264_ENCODERS,
  isDebridPlaceholderUrl as serverIsDebridPlaceholderUrl,
  pickH264Encoder,
  remuxArgs,
  subextractArgs,
  summarise,
} from '../server/ffmpeg.mjs';

const mkStream = (name: string, title: string, url: string, quality = 1080) => ({
  ...parseStream({ name, title, url }, 'Torrentio', 'ja', true),
  quality,
  qualityLabel: `${quality}p`,
});

test('detects debrid placeholder URLs (downloading, failed, denied, limit)', () => {
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/downloading_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/download_failed_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/access_denied_v2.mp4'), true);
  assert.equal(isDebridPlaceholderUrl('https://torrentio.strem.fun/videos/debrid_limit.mp4'), true);
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/downloading_v2.mp4'), 'downloading');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/access_denied_v2.mp4'), 'error');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/download_failed.mp4'), 'error');
  assert.equal(debridPlaceholderKind('https://torrentio.strem.fun/videos/limit_reached.mp4'), 'error');

  assert.equal(isDebridPlaceholderUrl('https://cdn.real-debrid.com/d/ABC123/Demon.Slayer.1080p.mkv'), false);
  assert.equal(isDebridPlaceholderUrl('https://example.com/videos/movie_1080p.mp4'), false);
  assert.equal(isDebridPlaceholderUrl(null), false);

  assert.equal(serverIsDebridPlaceholderUrl('https://torrentio.strem.fun/videos/downloading_v2.mp4'), true);
  assert.equal(serverIsDebridPlaceholderUrl('https://cdn.real-debrid.com/d/XYZ/film.mkv'), false);
});

test('detects debrid placeholder on loadedmetadata duration (< 120 s when runtime > 10 min)', () => {
  // ~30 s green downloading clip on a 2 h movie or 24 min episode
  assert.equal(isDebridPlaceholder({ duration: 30.2, expectedRuntimeSec: 7200, url: 'https://rd.example/stream.mp4' }), true);
  assert.equal(isDebridPlaceholder({ duration: 119, expectedRuntimeSec: 1440, url: 'https://rd.example/ep.mp4' }), true);

  // Boundaries & non-placeholders
  assert.equal(isDebridPlaceholder({ duration: 120, expectedRuntimeSec: 1440, url: 'https://rd.example/ep.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 600, url: 'https://rd.example/short.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 0, url: 'https://rd.example/unknown.mp4' }), false);
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 7200, url: 'https://rd.example/remux.mp4', isRemux: true }), false);

  // URL match still triggers even if runtime is unknown or remux flag is set
  assert.equal(isDebridPlaceholder({ duration: 30, expectedRuntimeSec: 0, url: 'https://torrentio.strem.fun/videos/downloading_v2.mp4' }), true);
});

test('nextSource with preferCached switches straight to [RD⚡] cached sources first', () => {
  const uncached1 = mkStream('[RD download] Torrentio 1080p', 'Movie.1080p.mkv', 'https://t/1');
  const uncached2 = mkStream('[RD download] Torrentio 1080p', 'Movie.1080p.v2.mkv', 'https://t/2');
  const cached720 = mkStream('[RD⚡] Torrentio 720p', 'Movie.720p.mkv', 'https://t/3', 720);
  const cached1080 = mkStream('[RD+] Torrentio 1080p', 'Movie.1080p.cached.mkv', 'https://t/4', 1080);

  assert.equal(isRdCached(cached720), true);
  assert.equal(isRdCached(cached1080), true);
  assert.equal(isRdCached(uncached1), false);

  const ranked = [uncached1, uncached2, cached720, cached1080];
  assert.equal(nextSource(uncached1, ranked, [uncached1.url!], { preferCached: true })?.url, 'https://t/4');
  assert.equal(nextSource(cached1080, ranked, [uncached1.url!, cached1080.url!], { preferCached: true })?.url, 'https://t/3');
  assert.equal(nextSource(cached720, ranked, [uncached1.url!, cached1080.url!, cached720.url!], { preferCached: true })?.url, 'https://t/2');
  assert.equal(nextSource(uncached2, ranked, [uncached1.url!, cached1080.url!, cached720.url!, uncached2.url!], { preferCached: true }), null);
});

test('subextractArgs uses small probesize/analyzeduration, subtitle-only mapping and immediate packet flushing', () => {
  const args = subextractArgs('https://cdn.example/film.mkv', 3);
  assert.equal(args[args.indexOf('-probesize') + 1], '5M');
  assert.equal(args[args.indexOf('-analyzeduration') + 1], '5M');
  assert.ok(args.indexOf('-probesize') < args.indexOf('-i'));
  assert.ok(args.indexOf('-analyzeduration') < args.indexOf('-i'));
  assert.ok(args.includes('-vn'));
  assert.ok(args.includes('-an'));
  assert.ok(args.includes('-dn'));
  assert.equal(args[args.indexOf('-map') + 1], '0:s:3');
  assert.equal(args[args.indexOf('-c:s') + 1], 'webvtt');
  assert.equal(args[args.indexOf('-flush_packets') + 1], '1');
  assert.equal(args[args.indexOf('-f') + 1], 'webvtt');
  assert.equal(args[args.length - 1], 'pipe:1');
});

test('probe summarise returns video {codec, pix_fmt, width, height, fps} and skips attached cover art', () => {
  const out = summarise({
    format: { duration: '10792.4' },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 900, disposition: { attached_pic: 1 } },
      {
        index: 1,
        codec_type: 'video',
        codec_name: 'HEVC',
        pix_fmt: 'yuv420p10le',
        width: 1920,
        height: 1080,
        avg_frame_rate: '24000/1001',
        r_frame_rate: '24000/1001',
      },
      { index: 2, codec_type: 'audio', codec_name: 'aac', tags: { language: 'eng' } },
    ],
  });
  assert.deepEqual(out.video, {
    codec: 'hevc',
    pix_fmt: 'yuv420p10le',
    width: 1920,
    height: 1080,
    fps: 23.976,
  });

  // Falls back from avg_frame_rate 0/0 to r_frame_rate
  const av1 = summarise({
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'av1',
        pix_fmt: 'yuv420p10le',
        width: 3840,
        height: 2160,
        avg_frame_rate: '0/0',
        r_frame_rate: '24/1',
      },
    ],
  });
  assert.deepEqual(av1.video, {
    codec: 'av1',
    pix_fmt: 'yuv420p10le',
    width: 3840,
    height: 2160,
    fps: 24,
  });
});

test('pickH264Encoder tests encoders in priority order: qsv -> nvenc -> amf -> libx264', async () => {
  assert.deepEqual(H264_ENCODERS.map((e) => e.name), ['h264_qsv', 'h264_nvenc', 'h264_amf', 'libx264']);

  const tried1: string[] = [];
  assert.equal(await pickH264Encoder(async (e) => { tried1.push(e.name); return e.name === 'h264_qsv'; }), 'h264_qsv');
  assert.deepEqual(tried1, ['h264_qsv']);

  const tried2: string[] = [];
  assert.equal(await pickH264Encoder(async (e) => { tried2.push(e.name); return e.name === 'h264_amf'; }), 'h264_amf');
  assert.deepEqual(tried2, ['h264_qsv', 'h264_nvenc', 'h264_amf']);

  const tried3: string[] = [];
  assert.equal(await pickH264Encoder(async (e) => { tried3.push(e.name); return e.name === 'libx264'; }), 'libx264');
  assert.deepEqual(tried3, ['h264_qsv', 'h264_nvenc', 'h264_amf', 'libx264']);

  assert.equal(await pickH264Encoder(async () => false), null);
});

test('remuxArgs builds H.264 transcode args with -g 48, fragmented MP4 and AAC audio', () => {
  const qsv = remuxArgs('https://cdn.example/wolf.mp4', 0, 120, 'h264_qsv');
  assert.equal(qsv[qsv.indexOf('-vf') + 1], 'format=nv12');
  assert.equal(qsv[qsv.indexOf('-c:v') + 1], 'h264_qsv');
  assert.equal(qsv[qsv.indexOf('-global_quality') + 1], '22');
  assert.equal(qsv[qsv.indexOf('-preset') + 1], 'faster');
  assert.equal(qsv[qsv.indexOf('-g') + 1], '48');
  assert.equal(qsv[qsv.indexOf('-c:a') + 1], 'aac');
  assert.equal(qsv[qsv.indexOf('-f') + 1], 'mp4');
  assert.ok(qsv.includes('frag_keyframe+empty_moov+default_base_moof'));

  const nvenc = remuxArgs('https://cdn.example/wolf.mp4', 1, 0, 'h264_nvenc');
  assert.equal(nvenc[nvenc.indexOf('-c:v') + 1], 'h264_nvenc');
  assert.equal(nvenc[nvenc.indexOf('-preset') + 1], 'p4');
  assert.equal(nvenc[nvenc.indexOf('-cq') + 1], '21');
  assert.equal(nvenc[nvenc.indexOf('-pix_fmt') + 1], 'yuv420p');
  assert.equal(nvenc[nvenc.indexOf('-g') + 1], '48');

  const x264 = remuxArgs('https://cdn.example/wolf.mp4', 0, 0, 'libx264');
  assert.equal(x264[x264.indexOf('-c:v') + 1], 'libx264');
  assert.equal(x264[x264.indexOf('-preset') + 1], 'veryfast');
  assert.equal(x264[x264.indexOf('-crf') + 1], '20');
  assert.equal(x264[x264.indexOf('-pix_fmt') + 1], 'yuv420p');
  assert.equal(x264[x264.indexOf('-g') + 1], '48');

  const copy = remuxArgs('https://cdn.example/wolf.mp4', 0, 0);
  assert.equal(copy[copy.indexOf('-c:v') + 1], 'copy');
  assert.equal(copy.includes('-g'), false);
});

test('/api/remux rejects unsupported v parameter with 400', async () => {
  let status = 0;
  const res = { headersSent: false, writeHead(code: number) { status = code; }, end() {} };
  assert.equal(ffmpegRoute({ method: 'GET' }, res, new URL('http://localhost/api/remux?url=https://example.invalid/a.mp4&v=vp9')), true);
  await Promise.resolve();
  assert.equal(status, 400);
});

test('shouldTranscodeVideoToH264 decides based on codec, mediaCapabilities powerEfficient and ffmpeg availability', async () => {
  const seenConfigs: Array<{ contentType: string; width: number; height: number; framerate: number }> = [];
  const softDecode = async (cfg: ReturnType<typeof buildDecodingConfig>) => {
    seenConfigs.push({
      contentType: cfg.video.contentType,
      width: cfg.video.width,
      height: cfg.video.height,
      framerate: cfg.video.framerate,
    });
    return { supported: true, smooth: true, powerEfficient: false };
  };
  const hwDecode = async () => ({ supported: true, smooth: true, powerEfficient: true });
  const unsupported = async () => ({ supported: false, smooth: false, powerEfficient: false });

  // Probed HEVC + software decode (powerEfficient: false) -> transcode
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'hevc', pix_fmt: 'yuv420p', width: 1920, height: 1080, fps: 23.976 },
      decodingInfo: softDecode,
    }),
    true,
  );
  assert.equal(seenConfigs[0].contentType, 'video/mp4; codecs="hvc1.2.4.L120.B0"');
  assert.equal(seenConfigs[0].width, 1920);
  assert.equal(seenConfigs[0].framerate, 23.976);

  // Probed AV1 + software decode -> transcode with AV1 10-bit codec string
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'av1', width: 3840, height: 2160, fps: 24 },
      decodingInfo: softDecode,
    }),
    true,
  );
  assert.equal(seenConfigs[1].contentType, 'video/mp4; codecs="av01.0.08M.10"');

  // Probed HEVC + hardware decode (powerEfficient: true) -> play direct
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'hevc', width: 1920, height: 1080, fps: 24 },
      decodingInfo: hwDecode,
    }),
    false,
  );

  // Probed 10-bit HEVC -> transcode even when the engine claims hardware decode (WebView2 does)
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'hevc', pix_fmt: 'yuv420p10le', width: 1920, height: 800, fps: 24 },
      decodingInfo: hwDecode,
    }),
    true,
  );

  // Unsupported codec -> transcode
  assert.equal(
    await shouldTranscodeVideoToH264({
      hasFfmpeg: true,
      hasH264Encoder: true,
      video: { codec: 'h265' },
      decodingInfo: unsupported,
    }),
    true,
  );

  // Filename says x265/HEVC/AV1 before probe completes -> transcode when software-decoded
  const x265Stream = mkStream('Torrentio 1080p', 'The.Wolf.of.Wall.Street.1080p.BluRay.x265-RBG.mp4', 'https://rd/wolf.mp4');
  assert.equal(detectTranscodeCodec(null, x265Stream), 'hevc');
  assert.equal(
    await shouldTranscodeVideoToH264({ hasFfmpeg: true, hasH264Encoder: true, stream: x265Stream, decodingInfo: softDecode }),
    true,
  );

  // Probed h264 overrides a misleading filename
  assert.equal(detectTranscodeCodec({ codec: 'h264' }, x265Stream), null);
  assert.equal(
    await shouldTranscodeVideoToH264({ hasFfmpeg: true, hasH264Encoder: true, video: { codec: 'h264' }, stream: x265Stream, decodingInfo: softDecode }),
    false,
  );

  // Android/TV (no ffmpeg) or missing H.264 encoder or HLS -> never transcode; ranking stays intact
  assert.equal(
    await shouldTranscodeVideoToH264({ hasFfmpeg: false, video: { codec: 'hevc' }, stream: x265Stream, decodingInfo: softDecode }),
    false,
  );
  assert.equal(
    await shouldTranscodeVideoToH264({ hasFfmpeg: true, hasH264Encoder: false, video: { codec: 'hevc' }, decodingInfo: softDecode }),
    false,
  );
  assert.equal(
    await shouldTranscodeVideoToH264({ hasFfmpeg: true, hasH264Encoder: true, isHls: true, video: { codec: 'hevc' }, decodingInfo: softDecode }),
    false,
  );

  // Android/TV ranking still prefers H.264 over x265/AV1
  const h264Stream = mkStream('Torrentio 1080p', 'Movie.1080p.BluRay.x264.mp4', 'https://rd/h264.mp4');
  const av1Stream = mkStream('Torrentio 1080p', 'Movie.1080p.BluRay.AV1.mp4', 'https://rd/av1.mp4');
  const rankedNoFf = rankStreams([av1Stream, x265Stream, h264Stream], { hasFfmpeg: false, quality: 1080 });
  assert.equal(rankedNoFf[0].url, h264Stream.url);
});

test('evaluateFrameDrops triggers only when dropped/total > 15% in two 6 s windows in a row', () => {
  // Initial baseline
  let r = evaluateFrameDrops(null, { now: 1000, dropped: 2, total: 20 });
  assert.equal(r.trigger, false);
  let win = r.nextWindow;

  // Under 6 s: even with heavy drops, wait for full 6 s window
  r = evaluateFrameDrops(win, { now: 5500, dropped: 30, total: 120 });
  assert.equal(r.trigger, false);
  win = r.nextWindow;

  // At 6 s: 32/150 (~21.3%) dropped > 15%: one bad window (a resume, a busy computer) is not enough...
  r = evaluateFrameDrops(win, { now: 7000, dropped: 34, total: 170 });
  assert.equal(r.trigger, false);
  // ...a second one in a row is
  assert.equal(evaluateFrameDrops(r.nextWindow, { now: 13100, dropped: 70, total: 320 }).trigger, true);
  // and a smooth one in between starts the count again
  let calm = evaluateFrameDrops(r.nextWindow, { now: 13100, dropped: 36, total: 320 });
  assert.equal(calm.trigger, false);
  calm = evaluateFrameDrops(calm.nextWindow, { now: 19200, dropped: 70, total: 470 });
  assert.equal(calm.trigger, false);

  // Smooth playback (<= 15% over 6 s) does not trigger and resets window
  r = evaluateFrameDrops(null, { now: 10000, dropped: 0, total: 100 });
  r = evaluateFrameDrops(r.nextWindow, { now: 16500, dropped: 10, total: 250 }); // 10/150 = 6.67%
  assert.equal(r.trigger, false);
  assert.equal(r.nextWindow.startedAt, 16500);

  // Too few frames (< 60) over 6 s does not false-trigger
  r = evaluateFrameDrops(null, { now: 20000, dropped: 0, total: 0 });
  r = evaluateFrameDrops(r.nextWindow, { now: 26500, dropped: 5, total: 20 });
  assert.equal(r.trigger, false);
});
