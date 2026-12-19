// Playable check (browser-safe audio, container detection, anime English subs, Phone/TV compatible audio, >8 s silence escalation).
// @ts-ignore node:test types are not part of the app's tsconfig
import test from 'node:test';
// @ts-ignore
import assert from 'node:assert/strict';
// @ts-ignore
import { readFileSync } from 'node:fs';
import {
  isBrowserSafeAudio, isRawAnime, isUndecodableCodec, isWebmContainer,
  likelyCompatibleAudio, likelyHasEnglishSubs, likelyUnsupportedAudio,
  parseStream, rankStreams,
} from '../src/lib/streams.ts';
import {
  audioLangCode, checkPlayable, evaluateSilence, hasEmbeddedEngSub, judgeProbe, nextBetter,
} from '../src/lib/failover.ts';
import { summarise } from '../server/ffmpeg.mjs';

const mk = (title: string, url: string, opts?: { name?: string; filename?: string; orig?: string; anime?: boolean }) =>
  parseStream(
    {
      name: opts?.name || 'Torrentio\n1080p',
      title,
      url,
      behaviorHints: opts?.filename ? { filename: opts.filename } : undefined,
    },
    'Torrentio',
    opts?.orig ?? 'en',
    opts?.anime ?? false,
  );

test('browser-safe audio whitelist: aac/mp3 everywhere, opus/vorbis only in WebM', () => {
  assert.equal(isBrowserSafeAudio('aac'), true);
  assert.equal(isBrowserSafeAudio('AAC', { container: 'mkv' }), true);
  assert.equal(isBrowserSafeAudio('mp3', { container: 'mp4' }), true);

  // Opus & Vorbis: safe ONLY in WebM, never in MKV/MP4/unknown
  assert.equal(isBrowserSafeAudio('opus', { container: 'webm' }), true);
  assert.equal(isBrowserSafeAudio('vorbis', { format: 'webm' }), true);
  assert.equal(isBrowserSafeAudio('opus', { format: 'matroska,webm', filename: 'clip.webm' }), true);
  assert.equal(isBrowserSafeAudio('vorbis', { url: 'https://cdn.example/video.webm?k=1' }), true);
  assert.equal(isBrowserSafeAudio('opus'), false);
  assert.equal(isBrowserSafeAudio('opus', { container: 'mkv' }), false);
  assert.equal(isBrowserSafeAudio('opus', { format: 'matroska,webm' }), false);
  assert.equal(isBrowserSafeAudio('opus', { format: 'matroska,webm', filename: 'episode.mkv' }), false);
  assert.equal(isBrowserSafeAudio('vorbis', { container: 'mkv' }), false);
  assert.equal(isBrowserSafeAudio('opus', { container: 'mp4' }), false);

  // Surround / lossless / PCM codecs are never browser-safe
  for (const codec of ['eac3', 'ec-3', 'ac3', 'dts', 'dca', 'truehd', 'mlp', 'flac', 'pcm_s16le', 'pcm_bluray', 'alac']) {
    assert.equal(isBrowserSafeAudio(codec, { container: 'mkv' }), false, codec);
    assert.equal(isBrowserSafeAudio(codec, { container: 'webm' }), false, codec);
    assert.equal(isUndecodableCodec(codec, { container: 'mkv' }), true, codec);
  }
  assert.equal(isUndecodableCodec(undefined), false);
  assert.equal(isWebmContainer({ format: 'matroska,webm', filename: 'movie.mkv' }), false);
  assert.equal(isWebmContainer({ format: 'matroska,webm', filename: 'clip.webm' }), true);
});

test('probe summarise detects container (mkv vs webm vs mp4) without leaking URLs', () => {
  const mkv = summarise({
    format: { format_name: 'matroska,webm', filename: 'https://cdn.example/SECRET-TOKEN/Movie.2025.mkv', duration: '6000' },
    streams: [{ index: 0, codec_type: 'audio', codec_name: 'OPUS', tags: { language: 'jpn' } }],
  });
  assert.equal(mkv.container, 'mkv');
  assert.equal(mkv.audio[0].codec, 'opus');
  assert.ok(!JSON.stringify(mkv).includes('SECRET-TOKEN'));

  const webm = summarise({
    format: { format_name: 'matroska,webm', filename: 'https://cdn.example/clip.webm?sig=SECRET' },
    streams: [{ index: 0, codec_type: 'audio', codec_name: 'opus' }],
  });
  assert.equal(webm.container, 'webm');
  assert.ok(!JSON.stringify(webm).includes('SECRET'));

  const mp4 = summarise({
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', filename: 'https://cdn.example/resolve/12345' },
    streams: [{ index: 0, codec_type: 'audio', codec_name: 'eac3' }],
  });
  assert.equal(mp4.container, 'mp4');
});

test('checkPlayable routes non-browser-safe codecs to AAC remux and rejects missing/foreign audio', () => {
  const opts = { originalLang: 'en', expectedRuntimeSec: 6000 };

  // Safe AAC MP4 -> direct play
  const aac = checkPlayable(
    { container: 'mp4', duration: 6050, video: { height: 1080 }, audio: [{ index: 0, lang: 'eng', codec: 'aac', default: true }] },
    opts,
  );
  assert.equal(aac.ok, true);
  assert.equal(aac.needAudioRemux, false);
  assert.equal(aac.audioIndex, 0);

  // EAC3 / DTS / TrueHD / FLAC / Opus-in-MKV -> ok, but must remux to AAC
  for (const codec of ['eac3', 'ac3', 'dts', 'truehd', 'flac', 'opus']) {
    const res = checkPlayable(
      { container: 'mkv', duration: 6000, video: { height: 1080 }, audio: [{ index: 0, lang: 'eng', codec, default: true }] },
      opts,
    );
    assert.equal(res.ok, true, codec);
    assert.equal(res.needAudioRemux, true, codec);
  }

  // Opus in WebM -> direct play
  const webmOpus = checkPlayable(
    { container: 'webm', duration: 6000, video: { height: 1080 }, audio: [{ index: 0, lang: 'eng', codec: 'opus', default: true }] },
    opts,
  );
  assert.equal(webmOpus.ok, true);
  assert.equal(webmOpus.needAudioRemux, false);

  // Zero audio tracks -> failover
  const silent = checkPlayable({ container: 'mp4', duration: 6000, video: { height: 1080 }, audio: [] }, opts);
  assert.equal(silent.ok, false);
  assert.equal(silent.reason, 'audio');

  // Foreign-only audio -> failover
  const arabicOnly = checkPlayable(
    { container: 'mkv', duration: 6000, video: { height: 1080 }, audio: [{ index: 0, lang: 'ara', codec: 'aac', default: true }] },
    opts,
  );
  assert.equal(arabicOnly.ok, false);
  assert.equal(arabicOnly.reason, 'audio');

  // Dual-audio with foreign default track 0 and English track 1 -> picks track 1 (needTrackSwitch: true)
  const rusDefault = checkPlayable(
    {
      container: 'mkv',
      duration: 6000,
      video: { height: 1080 },
      audio: [
        { index: 0, lang: 'rus', codec: 'aac', default: true },
        { index: 1, lang: 'eng', codec: 'eac3' },
      ],
    },
    opts,
  );
  assert.equal(rusDefault.ok, true);
  assert.equal(rusDefault.audioIndex, 1);
  assert.equal(rusDefault.defaultAudioIndex, 0);
  assert.equal(rusDefault.needTrackSwitch, true);
  assert.equal(rusDefault.needAudioRemux, true);
});

test('anime playable check requires English subtitles (embedded text or addon) and prefers subbed streams on failover', () => {
  const animeOpts = { originalLang: 'ja', anime: true, expectedRuntimeSec: 1440 };

  // Image PGS and forced/signs-only tracks do NOT count as usable embedded English subtitles
  assert.equal(hasEmbeddedEngSub([{ lang: 'eng', codec: 'hdmv_pgs_subtitle' }]), false);
  assert.equal(hasEmbeddedEngSub([{ lang: 'eng', codec: 'ass', forced: true }]), false);
  assert.equal(hasEmbeddedEngSub([{ lang: 'eng', codec: 'ass', title: 'Signs & Songs' }]), false);
  assert.equal(hasEmbeddedEngSub([{ lang: 'chi', codec: 'ass' }]), false);
  assert.equal(hasEmbeddedEngSub([{ lang: 'eng', codec: 'ass', title: 'Full Subtitles' }]), true);
  assert.equal(hasEmbeddedEngSub([{ lang: 'eng', codec: 'subrip' }]), true);

  // No embedded English sub + addon subs finished without English -> fail with 'subtitles'
  assert.equal(
    judgeProbe(
      { duration: 1440, audio: [{ index: 0, lang: 'jpn', codec: 'aac' }], subtitles: [{ lang: 'eng', codec: 'hdmv_pgs_subtitle' }] },
      { ...animeOpts, hasAddonEngSubs: false },
    ),
    'subtitles',
  );

  // Embedded ASS English sub satisfies anime even when addon has none
  const withEmb = checkPlayable(
    {
      container: 'mkv',
      duration: 1440,
      audio: [{ index: 0, lang: 'jpn', codec: 'opus' }],
      subtitles: [{ index: 0, lang: 'eng', codec: 'ass', title: 'Dialogue' }],
    },
    { ...animeOpts, hasAddonEngSubs: false },
  );
  assert.equal(withEmb.ok, true);
  assert.equal(withEmb.hasEmbeddedEngSub, true);
  assert.equal(withEmb.needAudioRemux, true); // opus in mkv still remuxes to AAC!

  // Addon English subs satisfy anime even when stream has no embedded subs
  const withAddon = checkPlayable(
    { container: 'mp4', duration: 1440, audio: [{ index: 0, lang: 'jpn', codec: 'aac' }], subtitles: [] },
    { ...animeOpts, hasAddonEngSubs: true },
  );
  assert.equal(withAddon.ok, true);
  assert.equal(withAddon.hasEmbeddedEngSub, false);

  // Failover with preferEngSubs prefers explicitly English-subbed release over RAW/untagged
  const cur = mk('[Ohys-Raws] Anime - 01 (1080p).mp4\n👤 50', 'https://x/cur.mp4', { orig: 'ja', anime: true });
  const raw2 = mk('[Leopard-Raws] Anime - 01 RAW (1080p).mp4\n👤 200', 'https://x/raw2.mp4', { orig: 'ja', anime: true });
  const plainMp4 = mk('Anime.01.1080p.WEB-DL.mp4\n👤 150', 'https://x/plain.mp4', { orig: 'ja', anime: true });
  const subsPlease = mk('[SubsPlease] Anime - 01 (1080p).mkv\n👤 20', 'https://x/sp.mkv', { orig: 'ja', anime: true });
  const erai = mk('[Erai-raws] Anime - 01 [1080p][Multiple Subtitle].mkv\n👤 15', 'https://x/erai.mkv', { orig: 'ja', anime: true });

  assert.equal(isRawAnime(cur), true);
  assert.equal(isRawAnime(erai), false);
  assert.equal(likelyHasEnglishSubs(subsPlease), true);
  assert.equal(likelyHasEnglishSubs(erai), true);

  assert.equal(nextBetter(cur, [cur, raw2, plainMp4, subsPlease], [], [], { preferEngSubs: true })?.url, subsPlease.url);
  // Ranking with anime: true prefers subbed over RAW
  assert.equal(rankStreams([raw2, subsPlease], { audio: 'ja', anime: true, hasFfmpeg: true })[0].url, subsPlease.url);
});

test('Phone/TV (no ffmpeg): prefers compatible audio (AAC/MP3/WebM-Opus) over EAC3/DD+/FLAC/Opus-in-MKV', () => {
  const ddp = mk('Movie.2025.1080p.WEB-DL.DD+ 5.1.x264.mkv\n👤 300 💾 3 GB', 'https://x/ddp.mkv');
  const flac = mk('Movie.2025.1080p.BluRay.FLAC.2.0.x264.mkv\n👤 250 💾 3 GB', 'https://x/flac.mkv');
  const opusMkv = mk('Movie.2025.1080p.BluRay.Opus.x264.mkv\n👤 250 💾 3 GB', 'https://x/opus.mkv');
  const untagged = mk('Movie.2025.1080p.WEB-DL.x264.mkv\n👤 100 💾 3 GB', 'https://x/untagged.mkv');
  const aac = mk('Movie.2025.1080p.WEB-DL.AAC2.0.x264.mkv\n👤 25 💾 3 GB', 'https://x/aac.mkv');
  const webmOpus = mk('Movie.2025.1080p.VP9.Opus.webm\n👤 25 💾 3 GB', 'https://x/clip.webm');

  assert.equal(likelyUnsupportedAudio(ddp), true);
  assert.equal(likelyUnsupportedAudio(flac), true);
  assert.equal(likelyUnsupportedAudio(opusMkv), true);
  assert.equal(likelyCompatibleAudio(aac), true);
  assert.equal(likelyUnsupportedAudio(aac), false);
  assert.equal(likelyCompatibleAudio(webmOpus), true);
  assert.equal(likelyUnsupportedAudio(webmOpus), false);

  // Without ffmpeg: AAC wins over untagged and unsupported audio
  const ranked = rankStreams([ddp, flac, opusMkv, untagged, aac], { hasFfmpeg: false, quality: 1080 });
  assert.equal(ranked[0].url, aac.url);
  assert.equal(ranked[1].url, untagged.url);

  // Silence failover on Phone/TV jumps straight to compatible audio
  assert.equal(
    nextBetter(untagged, [untagged, ddp, flac, aac], [], [], { preferCompatibleAudio: true })?.url,
    aac.url,
  );
});

test('silence detector: > 8 s with zero decoded audio escalates to remux-AAC, then failover', () => {
  // Stage 1 (PC direct play): starts window at t=1000, pos=0
  let r = evaluateSilence(null, { now: 1000, pos: 0, audioDecodedBytes: 0, videoDecodedBytes: 50_000, canRemux: true, alreadyRemux: false });
  assert.equal(r.action, 'none');
  const win = r.nextWindow;

  // At 7.5 s elapsed -> still under 8 s, no action
  r = evaluateSilence(win, { now: 8500, pos: 7.5, audioDecodedBytes: 0, videoDecodedBytes: 400_000, canRemux: true, alreadyRemux: false });
  assert.equal(r.action, 'none');

  // Stalled video (> 8 s elapsed, pos did not advance) -> no false trigger
  r = evaluateSilence(win, { now: 10_000, pos: 1.0, audioDecodedBytes: 0, videoDecodedBytes: 400_000, canRemux: true, alreadyRemux: false });
  assert.equal(r.action, 'none');

  // Actively playing > 8 s with zero audio -> switch to remux-AAC
  r = evaluateSilence(win, { now: 9200, pos: 8.2, audioDecodedBytes: 0, videoDecodedBytes: 500_000, canRemux: true, alreadyRemux: false });
  assert.equal(r.action, 'remux');
  assert.equal(r.nextWindow, null);

  // Stage 2 (already remuxing, still silent > 8 s) -> failover
  let r2 = evaluateSilence(null, { now: 20_000, pos: 0, audioDecodedBytes: 0, videoDecodedBytes: 50_000, canRemux: true, alreadyRemux: true });
  r2 = evaluateSilence(r2.nextWindow, { now: 28_500, pos: 8.5, audioDecodedBytes: 0, videoDecodedBytes: 500_000, canRemux: true, alreadyRemux: true });
  assert.equal(r2.action, 'failover');

  // Phone/TV (no ffmpeg / canRemux: false) -> failover directly after > 8 s
  let r3 = evaluateSilence(null, { now: 30_000, pos: 0, audioDecodedBytes: 0, videoDecodedBytes: 50_000, canRemux: false, alreadyRemux: false });
  r3 = evaluateSilence(r3.nextWindow, { now: 38_500, pos: 8.5, audioDecodedBytes: 0, videoDecodedBytes: 500_000, canRemux: false, alreadyRemux: false });
  assert.equal(r3.action, 'failover');

  // Healthy audio -> 'ok'
  const ok = evaluateSilence(win, { now: 3000, pos: 2, audioDecodedBytes: 12_000, videoDecodedBytes: 200_000, canRemux: true, alreadyRemux: false });
  assert.equal(ok.action, 'ok');

  // Unsupported browser (no webkit/moz stats) -> never false-triggers
  const noop = evaluateSilence(null, { now: 1000, pos: 0, canRemux: true, alreadyRemux: false });
  assert.equal(noop.action, 'none');
  assert.equal(noop.nextWindow, null);
});

test('switchingSource toast text is localized in src/i18n.ts and used in Player.tsx', () => {
  const i18n = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');
  const player = readFileSync(new URL('../src/pages/Player.tsx', import.meta.url), 'utf8');
  assert.ok(i18n.includes("switchingSource: 'עובר למקור אחר…'"));
  assert.ok(i18n.includes("switchingSource: 'Switching to another source…'"));
  assert.ok(player.includes("t('switchingSource')"));
  assert.ok(!player.includes('עובר למקור אחר…'));
});

test('failover maps tam->ta and tel->te and checkPlayable prefers originalLang over English-default dub', () => {
  assert.equal(audioLangCode('tam'), 'ta');
  assert.equal(audioLangCode('tel'), 'te');
  assert.equal(
    judgeProbe({ duration: 7200, audio: [{ index: 0, lang: 'tam', codec: 'aac', default: true }] }, { originalLang: 'ta' }),
    null,
  );
  assert.equal(
    judgeProbe({ duration: 7200, audio: [{ index: 0, lang: 'tel', codec: 'aac', default: true }] }, { originalLang: 'te' }),
    null,
  );
  // Hindi dub on a Tamil film must still be rejected as foreign audio
  assert.equal(
    judgeProbe({ duration: 7200, audio: [{ index: 0, lang: 'hin', codec: 'aac', default: true }] }, { originalLang: 'ta' }),
    'audio',
  );

  // Dual-audio anime/foreign film with English marked default: prefer originalLang when wantAudioLang is unset
  const enDefAnime = checkPlayable(
    {
      container: 'mkv',
      duration: 1440,
      audio: [
        { index: 0, lang: 'eng', title: 'English Dub', codec: 'aac', default: true },
        { index: 1, lang: 'jpn', title: 'Japanese', codec: 'aac' },
      ],
      subtitles: [{ index: 0, lang: 'eng', codec: 'ass', title: 'Full' }],
    },
    { originalLang: 'ja', anime: true, expectedRuntimeSec: 1440 },
  );
  assert.equal(enDefAnime.ok, true);
  assert.equal(enDefAnime.audioIndex, 1);
  assert.equal(enDefAnime.needTrackSwitch, true);

  // Explicit wantAudioLang='en' still picks English dub
  const wantEn = checkPlayable(
    {
      container: 'mkv',
      duration: 1440,
      audio: [
        { index: 0, lang: 'eng', title: 'English Dub', codec: 'aac', default: true },
        { index: 1, lang: 'jpn', title: 'Japanese', codec: 'aac' },
      ],
      subtitles: [{ index: 0, lang: 'eng', codec: 'ass', title: 'Full' }],
    },
    { originalLang: 'ja', anime: true, wantAudioLang: 'en', expectedRuntimeSec: 1440 },
  );
  assert.equal(wantEn.audioIndex, 0);
  assert.equal(wantEn.needTrackSwitch, false);

  // Non-anime Korean film with English default -> picks Korean original
  const koFilm = checkPlayable(
    {
      container: 'mkv',
      duration: 6000,
      audio: [
        { index: 0, lang: 'eng', codec: 'aac', default: true },
        { index: 1, lang: 'kor', codec: 'aac' },
      ],
    },
    { originalLang: 'ko', expectedRuntimeSec: 6000 },
  );
  assert.equal(koFilm.ok, true);
  assert.equal(koFilm.audioIndex, 1);
});
