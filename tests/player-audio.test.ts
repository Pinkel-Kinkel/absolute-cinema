import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseStream, pickAltAudioStreams } from '../src/lib/streams.ts';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

const mkAnime = (title: string, url: string, opts?: { name?: string; filename?: string }) =>
  parseStream(
    {
      name: opts?.name || 'Torrentio\n1080p',
      title,
      url,
      behaviorHints: opts?.filename ? { filename: opts.filename } : undefined,
    },
    'Torrentio',
    'ja',
    true,
  );

test('parseStream detects ENG/English dubs and JPN+ENG dual-audio on anime without mistaking English subs', () => {
  const eng = mkAnime('Fullmetal Alchemist Brotherhood S01E02 1080p ENG x264 AAC', 'https://x/eng.mp4');
  assert.equal(eng.audio, 'dub');
  assert.deepEqual(eng.audioLangs, ['en']);

  const jpnEng = mkAnime('Fullmetal Alchemist Brotherhood S01E02 1080p JPN ENG x264', 'https://x/dual1.mkv');
  assert.equal(jpnEng.audio, 'dual');
  assert.deepEqual(jpnEng.audioLangs, ['ja', 'en']);

  const flagsDual = mkAnime('Fullmetal Alchemist Brotherhood S01E02 1080p 🇯🇵 🇬🇧', 'https://x/dual2.mkv');
  assert.equal(flagsDual.audio, 'dual');
  assert.deepEqual(flagsDual.audioLangs, ['ja', 'en']);

  const engSubs = mkAnime('Fullmetal Alchemist Brotherhood S01E02 1080p Eng Subs', 'https://x/sub1.mkv');
  assert.equal(engSubs.audio, 'original');
  assert.deepEqual(engSubs.audioLangs, ['ja']);

  const subEng = mkAnime('Fullmetal Alchemist Brotherhood S01E02 1080p Sub Eng', 'https://x/sub2.mkv');
  assert.equal(subEng.audio, 'original');
  assert.deepEqual(subEng.audioLangs, ['ja']);

  const koDub = parseStream(
    { name: 'Torrentio\n1080p', title: 'Squid.Game.S01E01.1080p.English.Dub.x264', url: 'https://x/ko-dub.mp4' },
    'Torrentio',
    'ko',
    false,
  );
  assert.equal(koDub.audio, 'dub');
  assert.deepEqual(koDub.audioLangs, ['en']);
});

test('pickAltAudioStreams offers distinct audio-language copies and prefers browser-safe audio without ffmpeg', () => {
  const av1Dual = mkAnime('FMAB S01E02 1080p AV1 Opus Dual Audio\n💾 341 MB', 'https://x/av1-dual.mkv');
  const jaOrig = mkAnime('[SubsPlease] FMAB - 02 (1080p) AAC', 'https://x/ja-aac.mp4');
  const enOpus = mkAnime('FMAB S01E02 1080p English Dub Opus', 'https://x/en-opus.mkv');
  const enAac720 = mkAnime('FMAB S01E02 720p ENG AAC', 'https://x/en-aac-720.mp4', { name: 'Torrentio\n720p' });

  // Without ffmpeg (Android WebView): prefers AAC dub over Opus dub even at 720p vs 1080p
  const noFf = pickAltAudioStreams([av1Dual, jaOrig, enOpus, enAac720], av1Dual, { anime: true, hasFfmpeg: false });
  assert.deepEqual(noFf.map((o) => [o.lang, o.stream.url]), [
    ['ja', 'https://x/ja-aac.mp4'],
    ['en', 'https://x/en-aac-720.mp4'],
  ]);

  // With ffmpeg (PC): prefers same-resolution 1080p dub
  const withFf = pickAltAudioStreams([av1Dual, jaOrig, enOpus, enAac720], av1Dual, { anime: true, hasFfmpeg: true });
  assert.deepEqual(withFf.map((o) => [o.lang, o.stream.url]), [
    ['ja', 'https://x/ja-aac.mp4'],
    ['en', 'https://x/en-opus.mkv'],
  ]);

  // Dual-audio current + single-language English dub (no original-only): keeps current for JA and offers EN dub
  const dualPlusDub = pickAltAudioStreams([av1Dual, enAac720], av1Dual, { anime: true, hasFfmpeg: false });
  assert.deepEqual(dualPlusDub.map((o) => [o.lang, o.stream.url]), [
    ['ja', 'https://x/av1-dual.mkv'],
    ['en', 'https://x/en-aac-720.mp4'],
  ]);

  // Japanese original current + Dual-audio alternative (no dub-only): offers JA current and dual copy for EN
  const origPlusDual = pickAltAudioStreams([jaOrig, av1Dual], jaOrig, { anime: true, hasFfmpeg: false });
  assert.deepEqual(origPlusDual.map((o) => [o.lang, o.stream.url]), [
    ['ja', 'https://x/ja-aac.mp4'],
    ['en', 'https://x/av1-dual.mkv'],
  ]);

  // Only dual-audio copies -> no bogus same-URL or dual-to-dual switch
  const av1Dual2 = mkAnime('FMAB S01E02 1080p x264 Dual Audio', 'https://x/x264-dual.mkv');
  assert.deepEqual(pickAltAudioStreams([av1Dual, av1Dual2], av1Dual, { anime: true, hasFfmpeg: false }), []);

  // Skips failed URLs and disqualified copies (CAM / foreign dub)
  const enCam = mkAnime('FMAB S01E02 1080p HDCAM English Dub', 'https://x/en-cam.mp4');
  assert.deepEqual(
    pickAltAudioStreams([jaOrig, enCam, enAac720], jaOrig, {
      anime: true,
      hasFfmpeg: false,
      failedUrls: ['https://x/en-aac-720.mp4'],
    }),
    [],
  );
});

test('pickAltAudioStreams outside anime: original language only, and a way back from a dub', () => {
  const ko = parseStream({ name: 'T\n1080p', title: 'Show.S01E01.1080p.WEB-DL.KOR.x264', url: 'https://x/ko.mp4' }, 'T', 'ko', false);
  const en = parseStream({ name: 'T\n1080p', title: 'Show.S01E01.1080p.WEB-DL.English.Dub.x264', url: 'https://x/en.mp4' }, 'T', 'ko', false);
  // playing the original: no dub copies offered
  assert.deepEqual(pickAltAudioStreams([ko, en], ko, { anime: false, origLang: 'ko', hasFfmpeg: false }), []);
  // stuck on a dub: the original is offered to go back
  assert.deepEqual(
    pickAltAudioStreams([ko, en], en, { anime: false, origLang: 'ko', hasFfmpeg: false }).map((o) => [o.lang, o.stream.url]),
    [['ko', 'https://x/ko.mp4'], ['en', 'https://x/en.mp4']],
  );

  const enOrig = parseStream({ name: 'T\n1080p', title: 'Movie.2024.1080p.WEB-DL.x264', url: 'https://x/m-en.mp4' }, 'T', 'en', false);
  const heDub = parseStream({ name: 'T\n1080p', title: 'Movie.2024.1080p.Hebrew.Dub.x264', url: 'https://x/m-he.mp4' }, 'T', 'en', false);
  assert.deepEqual(
    pickAltAudioStreams([enOrig, heDub], enOrig, { anime: false, origLang: 'en', hasFfmpeg: false }).map((o) => [o.lang, o.stream.url]),
    [],
  );
});

test('audio is reachable on phone (own button) and desktop (one subtitles + audio button, Netflix-like)', () => {
  const src = read('src/pages/Player.tsx');
  const phoneRowStart = src.indexOf('<div className="pl-phone-row">');
  const desktopRowStart = src.indexOf('<div className="pl-controls">');
  const menuStart = src.indexOf("{menu === 'audio' && hasAudioOptions && (");
  assert.ok(phoneRowStart > 0 && desktopRowStart > phoneRowStart && menuStart > desktopRowStart);

  const phoneRow = src.slice(phoneRowStart, desktopRowStart);
  const desktopRow = src.slice(desktopRowStart, menuStart);
  assert.match(phoneRow, /hasAudioOptions[\s\S]{0,200}setMenu\(menu === 'audio' \? null : 'audio'\)[\s\S]{0,120}<IconAudio \/>/);
  assert.match(desktopRow, /setMenu\(menu === 'subs' \? null : 'subs'\)[\s\S]{0,160}<IconSubs \/>/);
  // the subtitles menu lists the audio choices too
  assert.match(src.slice(menuStart), /menu === 'subs' && \([\s\S]{0,200}t\('audio'\)/);
});

test('anime audio: unnamed extra voice tracks stay in the menu; dual file prefers single-language copies', async () => {
  const { filterAudioMenu } = await import('../src/lib/subs.ts');
  const two = [{ i: 0, label: '#1', default: true }, { i: 1, label: '#2' }];
  assert.deepEqual(filterAudioMenu(two, 0, 'ja').map((a) => a.i), [0, 1]);
  const tagged = [{ i: 0, lang: 'jpn', label: 'Japanese', default: true }, { i: 1, label: '#2' }];
  assert.deepEqual(filterAudioMenu(tagged, 0, 'ja').map((a) => a.i), [0, 1]);
  const both = [{ i: 0, lang: 'jpn', label: 'Japanese' }, { i: 1, lang: 'eng', label: 'English' }, { i: 2, label: '#3' }];
  assert.deepEqual(filterAudioMenu(both, 0, 'ja').map((a) => a.i), [0, 1]);

  const dual = mkAnime('Show S01E01 1080p Dual Audio x264 AAC', 'http://x/dual.mkv');
  const ja = mkAnime('[SubsPlease] Show - 01 (1080p) AAC', 'http://x/ja.mkv');
  // only a dual file and a Japanese-only copy: Japanese = the sure copy, English = the dual file
  const onlyDual = pickAltAudioStreams([dual, ja], dual, { anime: true, hasFfmpeg: false });
  assert.deepEqual(onlyDual.map((o) => [o.lang, o.stream.url]), [['ja', 'http://x/ja.mkv'], ['en', 'http://x/dual.mkv']]);
});

test('FMAB dual-audio: direct playback plays stream 0 so default on track 1 requires track switch', async () => {
  const { checkPlayable } = await import('../src/lib/failover.ts');
  const probe = {
    container: 'mkv',
    duration: 1440,
    video: { width: 1920, height: 1080, codec: 'h264' },
    audio: [
      { index: 0, lang: 'eng', title: 'English', codec: 'aac' },
      { index: 1, lang: 'jpn', title: 'Japanese', codec: 'aac', default: true },
    ],
    subtitles: [{ index: 0, lang: 'eng', codec: 'ass', title: 'Full Subtitles' }],
  };
  const opts = { originalLang: 'ja', anime: true, expectedRuntimeSec: 1440 };

  // Default preference: wants MKV default (Japanese, index 1), which differs from direct stream 0 -> must switch/remux.
  const defRes = checkPlayable(probe, opts);
  assert.equal(defRes.ok, true);
  assert.equal(defRes.defaultAudioIndex, 0);
  assert.equal(defRes.audioIndex, 1);
  assert.equal(defRes.needTrackSwitch, true);
  assert.equal(defRes.needAudioRemux, false);

  // Saved English preference: wants stream 0 -> direct play matches stream 0 (no track switch).
  const enRes = checkPlayable(probe, { ...opts, wantAudioLang: 'en' });
  assert.equal(enRes.audioIndex, 0);
  assert.equal(enRes.defaultAudioIndex, 0);
  assert.equal(enRes.needTrackSwitch, false);
});

test('mergeNativeAudioTracks maps browser audioTracks to ffprobe indices despite und, skipped codecs, or reordering', async () => {
  const { mergeNativeAudioTracks } = await import('../src/lib/subs.ts');
  const isDecodable = (codec?: string) => !codec || codec === 'aac' || codec === 'mp3';

  // 1) Browser reports 'und' language -> falls back to ffprobe lang/label instead of keeping 'und'
  const probed2 = [
    { i: 0, probeIndex: 0, lang: 'eng', label: 'English', codec: 'aac', source: 'probe' as const },
    { i: 1, probeIndex: 1, lang: 'jpn', label: 'Japanese', codec: 'aac', default: true, source: 'probe' as const },
  ];
  const undMerged = mergeNativeAudioTracks(
    [{ language: 'und', label: '', enabled: true }, { language: 'und', label: '', enabled: false }],
    probed2,
    isDecodable,
  );
  assert.deepEqual(
    undMerged.map((t) => ({ i: t.i, probeIndex: t.probeIndex, nativeIndex: t.nativeIndex, lang: t.lang })),
    [
      { i: 0, probeIndex: 0, nativeIndex: 0, lang: 'eng' },
      { i: 1, probeIndex: 1, nativeIndex: 1, lang: 'jpn' },
    ],
  );

  // 2) Chromium skips undecodable FLAC track 0 -> maps native [0, 1] to probe [1, 2] and keeps FLAC track 0 as probe
  const probed3 = [
    { i: 0, probeIndex: 0, lang: 'eng', label: 'English FLAC', codec: 'flac', source: 'probe' as const },
    { i: 1, probeIndex: 1, lang: 'jpn', label: 'Japanese', codec: 'aac', default: true, source: 'probe' as const },
    { i: 2, probeIndex: 2, lang: 'eng', label: 'English AAC', codec: 'aac', source: 'probe' as const },
  ];
  const skippedMerged = mergeNativeAudioTracks(
    [{ language: 'und', label: '', enabled: true }, { language: 'und', label: '', enabled: false }],
    probed3,
    isDecodable,
  );
  assert.deepEqual(
    skippedMerged.map((t) => ({ i: t.i, probeIndex: t.probeIndex, nativeIndex: t.nativeIndex, lang: t.lang, source: t.source })),
    [
      { i: 0, probeIndex: 0, nativeIndex: undefined, lang: 'eng', source: 'probe' },
      { i: 1, probeIndex: 1, nativeIndex: 0, lang: 'jpn', source: 'native' },
      { i: 2, probeIndex: 2, nativeIndex: 1, lang: 'eng', source: 'native' },
    ],
  );

  // 3) Chromium orders default track first (reordered vs ffprobe) -> matches by language without swapping labels
  const reorderedMerged = mergeNativeAudioTracks(
    [{ language: 'jpn', label: '', enabled: true }, { language: 'eng', label: '', enabled: false }],
    probed2,
    isDecodable,
  );
  assert.deepEqual(
    reorderedMerged.map((t) => ({ i: t.i, probeIndex: t.probeIndex, nativeIndex: t.nativeIndex, lang: t.lang })),
    [
      { i: 0, probeIndex: 0, nativeIndex: 1, lang: 'eng' },
      { i: 1, probeIndex: 1, nativeIndex: 0, lang: 'jpn' },
    ],
  );
});

test('audio menu labels, unnamed track stability, and checkmarks (internal tracks and alt-audio)', async () => {
  const { audioTrackLabel, filterAudioMenu, isAltAudioChecked, isAudioTrackChecked } = await import('../src/lib/subs.ts');
  const strings = { audio: 'Audio', japanese: 'Japanese', english: 'English', hebrew: 'Hebrew' };

  // Active unnamed track 0 must NOT drop explicit Japanese track 1 or be mislabelled as Japanese
  const untaggedAndJa = [
    { i: 0, lang: 'und', label: 'Stereo' },
    { i: 1, lang: 'jpn', label: 'Japanese', default: true },
  ];
  const menuAt0 = filterAudioMenu(untaggedAndJa, 0, 'ja');
  const menuAt1 = filterAudioMenu(untaggedAndJa, 1, 'ja');
  assert.deepEqual(menuAt0.map((a) => a.i), [1, 0]);
  assert.deepEqual(menuAt1.map((a) => a.i), [1, 0]);
  assert.equal(audioTrackLabel(menuAt0[0], { origLang: 'ja', multipleTracks: true, strings }), 'Japanese');
  assert.equal(audioTrackLabel(menuAt0[1], { origLang: 'ja', multipleTracks: true, strings }), 'Audio 1');
  assert.equal(isAudioTrackChecked(menuAt0[0], untaggedAndJa, 0), false);
  assert.equal(isAudioTrackChecked(menuAt0[1], untaggedAndJa, 0), true);
  assert.equal(isAudioTrackChecked(menuAt1[0], untaggedAndJa, 1), true);
  assert.equal(isAudioTrackChecked(menuAt1[1], untaggedAndJa, 1), false);

  // Two unnamed tracks keep stable order across switches and label as Audio 1 / Audio 2
  const twoUnnamed = [{ i: 0, label: '#1', default: true }, { i: 1, label: '#2' }];
  assert.deepEqual(filterAudioMenu(twoUnnamed, 0, 'ja').map((a) => a.i), [0, 1]);
  assert.deepEqual(filterAudioMenu(twoUnnamed, 1, 'ja').map((a) => a.i), [0, 1]);
  assert.equal(audioTrackLabel(twoUnnamed[0], { origLang: 'ja', multipleTracks: true, strings }), 'Audio 1');
  assert.equal(audioTrackLabel(twoUnnamed[1], { origLang: 'ja', multipleTracks: true, strings }), 'Audio 2');
  // Sole unnamed track still inherits origLang
  assert.equal(audioTrackLabel(twoUnnamed[0], { origLang: 'ja', multipleTracks: false, strings }), 'Japanese');

  // Alt-audio checkmark follows the currently playing stream URL, not hardcoded 'ja' for dual
  const dual = mkAnime('Show S01E01 1080p Dual Audio x264 AAC', 'http://x/dual.mkv');
  const ja = mkAnime('[SubsPlease] Show - 01 (1080p) AAC', 'http://x/ja.mkv');
  const alts = pickAltAudioStreams([dual, ja], dual, { anime: true, hasFfmpeg: false });
  assert.equal(isAltAudioChecked(alts[0], alts, dual.url, 'ja'), false); // ja copy is NOT playing
  assert.equal(isAltAudioChecked(alts[1], alts, dual.url, 'ja'), true);  // dual copy IS playing
  // When neither alt matches current URL, falls back to activeAudioLang
  const enOnly = mkAnime('Show S01E01 1080p ENG AAC', 'http://x/en.mkv');
  const bothSingle = pickAltAudioStreams([dual, ja, enOnly], dual, { anime: true, hasFfmpeg: false });
  assert.equal(isAltAudioChecked(bothSingle[0], bothSingle, dual.url, 'ja'), true);
  assert.equal(isAltAudioChecked(bothSingle[1], bothSingle, dual.url, 'ja'), false);
});

test('two tracks in the same language: only the one playing gets the checkmark', async () => {
  const { isAudioTrackChecked } = await import('../src/lib/subs.ts');
  const tracks = [{ i: 0, lang: 'eng', label: 'English AAC' }, { i: 1, lang: 'eng', label: 'English FLAC' }, { i: 2, lang: 'jpn', label: 'Japanese' }];
  assert.equal(isAudioTrackChecked(tracks[0], tracks, 1, tracks), false);
  assert.equal(isAudioTrackChecked(tracks[1], tracks, 1, tracks), true);
  // the playing track was folded away: its language entry is checked
  const menu = [tracks[0], tracks[2]];
  assert.equal(isAudioTrackChecked(tracks[0], tracks, 1, menu), true);
  assert.equal(isAudioTrackChecked(tracks[2], tracks, 1, menu), false);
});

test('untagged browser tracks keep their place when the browser skips an undecodable track in between', async () => {
  const { mergeNativeAudioTracks } = await import('../src/lib/subs.ts');
  // the file: 0 AAC, 1 TrueHD (browser cannot play it), 2 AAC; all untagged
  const probed = [{ i: 0, label: '#1', codec: 'aac' }, { i: 1, label: '#2', codec: 'truehd' }, { i: 2, label: '#3', codec: 'aac' }];
  const raw = [{ language: '', label: '' }, { language: '', label: '' }];
  const out = mergeNativeAudioTracks(raw, probed as any, (c) => c !== 'truehd');
  assert.equal(out.find((a) => a.nativeIndex === 0)?.probeIndex, 0);
  assert.equal(out.find((a) => a.nativeIndex === 1)?.probeIndex, 2); // not 1: that is the skipped TrueHD track
  // counts that fit neither way: no guessed mapping
  const odd = mergeNativeAudioTracks([{ language: '', label: '' }, { language: '', label: '' }], [{ i: 0, label: '#1', codec: 'aac' }, { i: 1, label: '#2', codec: 'truehd' }, { i: 2, label: '#3', codec: 'truehd' }] as any, (c) => c !== 'truehd');
  assert.equal(odd.filter((a) => a.nativeIndex !== undefined && a.probeIndex !== undefined).length, 0);
});

test('mergeNativeAudioTracks does not swap probeIndex or duplicate lang when reordered tracks include und', async () => {
  const { mergeNativeAudioTracks } = await import('../src/lib/subs.ts');
  const probed = [
    { i: 0, probeIndex: 0, label: '#1', codec: 'aac', source: 'probe' as const },
    { i: 1, probeIndex: 1, lang: 'jpn', label: 'Japanese', codec: 'aac', default: true, source: 'probe' as const },
  ];
  const raw = [
    { language: 'jpn', label: '', enabled: true },
    { language: 'und', label: '', enabled: false },
  ];
  const merged = mergeNativeAudioTracks(raw, probed);
  assert.deepEqual(
    merged.map((t) => ({ i: t.i, probeIndex: t.probeIndex, nativeIndex: t.nativeIndex, lang: t.lang })),
    [
      { i: 0, probeIndex: 0, nativeIndex: 1, lang: undefined },
      { i: 1, probeIndex: 1, nativeIndex: 0, lang: 'jpn' },
    ],
  );

  // Symmetric case: [und, jpn] vs [jpn, #2]
  const probedRev = [
    { i: 0, probeIndex: 0, lang: 'jpn', label: 'Japanese', codec: 'aac', source: 'probe' as const },
    { i: 1, probeIndex: 1, label: '#2', codec: 'aac', source: 'probe' as const },
  ];
  const mergedRev = mergeNativeAudioTracks(
    [{ language: 'und', label: '' }, { language: 'jpn', label: '' }],
    probedRev,
  );
  assert.deepEqual(
    mergedRev.map((t) => ({ i: t.i, probeIndex: t.probeIndex, nativeIndex: t.nativeIndex, lang: t.lang })),
    [
      { i: 0, probeIndex: 0, nativeIndex: 1, lang: 'jpn' },
      { i: 1, probeIndex: 1, nativeIndex: 0, lang: undefined },
    ],
  );
});

test('audio menu outside anime: only the original language (plus the track playing now, so there is a way back)', async () => {
  const { filterAudioMenu } = await import('../src/lib/subs.ts');
  const tracks = [
    { i: 0, lang: 'eng', label: 'English', default: true },
    { i: 1, lang: 'heb', label: 'Hebrew' },
    { i: 2, lang: 'tur', label: 'Turkish' },
  ];
  assert.deepEqual(filterAudioMenu(tracks, 0, 'en', false).map((a) => a.i), [0]);
  assert.deepEqual(filterAudioMenu(tracks, 1, 'en', false).map((a) => a.i), [0, 1]);
  assert.deepEqual(filterAudioMenu(tracks, 0, 'en', true).map((a) => a.i), [0, 1]);
});
