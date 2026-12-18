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

test('pickAltAudioStreams supports non-anime multi-language copies (e.g. Korean + English, English + Hebrew)', () => {
  const ko = parseStream({ name: 'T\n1080p', title: 'Show.S01E01.1080p.WEB-DL.KOR.x264', url: 'https://x/ko.mp4' }, 'T', 'ko', false);
  const en = parseStream({ name: 'T\n1080p', title: 'Show.S01E01.1080p.WEB-DL.English.Dub.x264', url: 'https://x/en.mp4' }, 'T', 'ko', false);
  assert.deepEqual(
    pickAltAudioStreams([ko, en], ko, { anime: false, origLang: 'ko', hasFfmpeg: false }).map((o) => [o.lang, o.stream.url]),
    [['ko', 'https://x/ko.mp4'], ['en', 'https://x/en.mp4']],
  );

  const enOrig = parseStream({ name: 'T\n1080p', title: 'Movie.2024.1080p.WEB-DL.x264', url: 'https://x/m-en.mp4' }, 'T', 'en', false);
  const heDub = parseStream({ name: 'T\n1080p', title: 'Movie.2024.1080p.Hebrew.Dub.x264', url: 'https://x/m-he.mp4' }, 'T', 'en', false);
  assert.deepEqual(
    pickAltAudioStreams([enOrig, heDub], enOrig, { anime: false, origLang: 'en', hasFfmpeg: false }).map((o) => [o.lang, o.stream.url]),
    [['en', 'https://x/m-en.mp4'], ['he', 'https://x/m-he.mp4']],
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
