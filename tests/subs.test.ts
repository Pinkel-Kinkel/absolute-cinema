import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addonSubLabel, normLang, parseAddonSubtitles, pickAnimeSub, pickImmediateSub, pickMenuSubTrack, shouldKeepCurrentSub, shouldSwitchToEmbedded,
  isDubSub, isDubMatch, isSignsSub, isSparseSub, orderSubs, titleOriginalLang, filterAudioMenu, pickAppTitle,
} from '../src/lib/subs.ts';

const tr = (id: string, lang: string, label: string, score = 1) => ({ id, lang, url: id, label, synced: false, score });
const emb = (idx: number, lang: string, label: string, extra: Partial<{ forced: boolean; score: number }> = {}) => ({
  id: `embedded-${idx}`, lang, url: `/api/subextract?s=${idx}`, label, synced: true, embedded: true, score: 100, ...extra,
});
const tracks = [
  tr('he1', 'heb', 'Show S01E01 Heb'),
  tr('en1', 'eng', '[SubsPlease] Show - 01 (1080p).srt'),
  tr('en2', 'eng', 'Show.S01E01.DUBBED_Version.srt'),
  tr('en3', 'eng', 'Show.S01E01.English.CC.srt'),
];

test('embedded full dub captions beat online dub captions and forced-only captions', () => {
  const embedded = { ...tr('embedded', 'eng', 'English SDH', 1), embedded: true };
  const forced = { ...embedded, id: 'forced', forced: true };
  const online = tr('online', 'eng', 'English Dubtitles', 1000);
  assert.equal(orderSubs([online, forced, tracks[1], embedded], 'en')[0].id, 'embedded');
  assert.equal(orderSubs([online, forced, tracks[1], embedded], 'ja')[0].id, 'en1');
  assert.equal(pickAnimeSub([online, embedded], 'en', { lang: 'eng', dub: false }, 'eng', 'en')?.id, 'embedded');
});

test('recognises subtitles written for the dub and avoids false positives', () => {
  assert.ok(isDubSub(tracks[2]));
  assert.ok(isDubSub(tracks[3]));
  assert.ok(isDubSub(emb(1, 'eng', 'English (Dub)')));
  assert.ok(isDubSub(emb(2, 'eng', 'Full (Dub)')));
  assert.ok(isDubSub(emb(3, 'eng', 'English Closed Captions')));
  assert.ok(isDubSub(emb(4, 'eng', 'Hearing Impaired')));
  assert.ok(!isDubSub(tracks[1]));
  assert.ok(!isDubSub(tr('x', 'eng', 'Dubai.Bling.S01E01.srt')));
  assert.ok(!isDubSub(tr('y', 'eng', 'Chihiro.2001.srt')));
  assert.ok(!isDubSub(tr('hi10', 'eng', '[Hi10]_Fullmetal_Alchemist_01.srt')));
  assert.ok(!isDubSub(tr('undub', 'eng', 'Show.Undubbed.srt')));
  assert.ok(!isDubSub(emb(5, 'eng', 'English Dub (Signs & Songs)')));
});

test('detects signs/songs-only tracks by name and sparse cue count', () => {
  assert.ok(isSignsSub(emb(0, 'eng', 'Signs & Songs')));
  assert.ok(isSignsSub(emb(1, 'eng', 'Signs/Songs')));
  assert.ok(isSignsSub(emb(2, 'eng', 'English Signs')));
  assert.ok(isSignsSub(emb(3, 'eng', 'Songs')));
  assert.ok(isSignsSub(emb(4, 'eng', 'English Forced')));
  assert.ok(isSignsSub(emb(5, 'eng', 'English', { forced: true })));
  assert.ok(isSignsSub(tr('on1', 'eng', 'Show.S01E01.Signs.and.Songs.srt')));
  assert.ok(!isSignsSub(tr('movie', 'eng', 'Signs.2002.1080p.BluRay.srt')));
  assert.ok(!isSignsSub(emb(6, 'eng', 'English (Dub)')));

  assert.ok(isSparseSub(0, 1440));
  assert.ok(isSparseSub(18, 1440));
  assert.ok(!isSparseSub(280, 1440));
  assert.ok(isSparseSub(40, 7200));
  assert.ok(!isSparseSub(900, 7200));
  assert.ok(!isSparseSub(10, 120));
});

test('full online subtitles beat embedded signs-only tracks for both audio languages', () => {
  const forced = { ...tr('signs', 'eng', 'English Dub', 100), embedded: true, forced: true };
  const full = tr('full', 'eng', 'English SDH', 1);
  for (const audio of ['en', 'ja']) assert.equal(orderSubs([forced, full], audio)[0].id, 'full');
});

test('English audio ranks embedded dub > secondary unlabeled embedded > online dub > regular > signs', () => {
  const signs = emb(0, 'eng', 'Signs & Songs');
  const fullSub = emb(1, 'eng', 'Full Subtitles');
  const unlabeledSecond = emb(2, 'eng', 'English');
  const explicitDub = emb(3, 'eng', 'Full (Dub)');
  const onlineDub = tr('on-dub', 'eng', 'FMA.S01E01.English.SDH.srt', 90);
  const onlineSub = tr('on-sub', 'eng', '[SubsPlease] FMA - 01.srt', 80);

  // 1) Explicit embedded dub wins over everything
  const r1 = orderSubs([onlineSub, onlineDub, fullSub, signs, unlabeledSecond, explicitDub], 'en');
  assert.equal(r1[0].id, 'embedded-3');
  assert.equal(r1[r1.length - 1].id, 'embedded-0');

  // 2) Several unlabeled embedded tracks (no clear dub label): prefer non-first full track on English, first full on Japanese
  const noExplicit = [signs, fullSub, unlabeledSecond, onlineDub, onlineSub];
  assert.equal(orderSubs(noExplicit, 'en')[0].id, 'embedded-2');
  assert.equal(pickAnimeSub(noExplicit, 'en', undefined, 'heb', 'he')?.id, 'embedded-2');
  assert.ok(isDubMatch(unlabeledSecond, noExplicit));
  assert.ok(!isDubMatch(fullSub, noExplicit));
  // Returning to Japanese goes back to the first regular full track
  assert.equal(orderSubs(noExplicit, 'ja')[0].id, 'embedded-1');
  assert.equal(pickAnimeSub(noExplicit, 'ja', { lang: 'eng', dub: true }, 'eng', 'he')?.id, 'embedded-1');

  // 3) Only one full embedded track (SUB) + signs: online dub/cc/sdh beats the single regular embedded track on English audio
  const singleEmb = [signs, fullSub, onlineDub, onlineSub];
  assert.equal(orderSubs(singleEmb, 'en')[0].id, 'on-dub');
  assert.equal(pickAnimeSub(singleEmb, 'en', undefined, 'heb', 'he')?.id, 'on-dub');
  assert.ok(isDubMatch(onlineDub, singleEmb));
  assert.ok(!isDubMatch(fullSub, singleEmb));
  // Returning to Japanese picks the regular embedded full track again
  assert.equal(orderSubs(singleEmb, 'ja')[0].id, 'embedded-1');
});

test('Japanese audio gets a translation, not dub captions', () => {
  assert.equal(pickAnimeSub(tracks, 'ja', undefined, 'heb', 'he')?.id, 'he1');
  assert.equal(pickAnimeSub(tracks, 'ja', undefined, 'eng', 'he')?.id, 'en1');
});

test('English audio prefers dub captions but retains a translation when none exist', () => {
  assert.equal(pickAnimeSub(tracks, 'en', undefined, 'heb', 'he')?.id, 'en2');
  assert.equal(pickAnimeSub(tracks.slice(0, 2), 'en', undefined, 'heb', 'he')?.id, 'en1');
  assert.equal(pickAnimeSub(tracks, 'en', undefined, 'off', 'he'), null);
  assert.equal(pickAnimeSub(tracks, 'ja', undefined, 'off', 'he'), null);
});

test('what was chosen for this series and this audio wins', () => {
  assert.equal(pickAnimeSub(tracks, 'ja', { lang: 'eng', dub: false }, 'heb', 'he')?.id, 'en1');
  assert.equal(pickAnimeSub(tracks, 'en', { lang: 'off' }, 'heb', 'he'), null);
  assert.equal(pickAnimeSub(tracks, 'en', { lang: 'heb', dub: false }, 'heb', 'he')?.id, 'he1');
});

test('audio menu keeps ONLY original language + English and hides all other languages and commentary', () => {
  assert.equal(titleOriginalLang({ anime: true, originalLanguage: 'en', country: 'USA' }), 'ja');
  assert.equal(titleOriginalLang({ originalLanguage: 'ko', country: 'South Korea' }), 'ko');
  assert.equal(titleOriginalLang({ country: 'France, Belgium' }), 'fr');
  assert.equal(titleOriginalLang({ country: 'United States' }), 'en');

  const animeAudio = [
    { i: 0, lang: 'jpn', label: 'Japanese 5.1', default: true },
    { i: 1, lang: 'eng', label: 'English Dub' },
    { i: 2, lang: 'spa', label: 'Spanish' },
    { i: 3, lang: 'fre', label: 'French' },
    { i: 4, lang: 'eng', label: "Director's Commentary", commentary: true },
  ];
  assert.deepEqual(filterAudioMenu(animeAudio, 0, 'ja').map((a) => a.lang), ['jpn', 'eng']);

  // Only one of original / English exists -> show just that
  assert.deepEqual(filterAudioMenu([animeAudio[0], animeAudio[2], animeAudio[3]], 0, 'ja').map((a) => a.lang), ['jpn']);

  // English title -> ONLY English (no Spanish/French/commentary)
  const enMovie = [
    { i: 0, lang: 'eng', label: 'English 5.1', default: true },
    { i: 1, lang: 'eng', label: 'Director Commentary' },
    { i: 2, lang: 'spa', label: 'Spanish' },
    { i: 3, lang: 'rus', label: 'Russian' },
  ];
  assert.deepEqual(filterAudioMenu(enMovie, 0, 'en').map((a) => a.i), [0]);

  // Korean title -> Korean + English only
  const koMovie = [
    { i: 0, lang: 'kor', label: 'Korean', default: true },
    { i: 1, lang: 'ger', label: 'German' },
    { i: 2, lang: 'eng', label: 'English' },
  ];
  assert.deepEqual(filterAudioMenu(koMovie, 0, 'ko').map((a) => a.lang), ['kor', 'eng']);
});

// ---------- core/subtitles: cleanText, Hebrew punctuation, parser ----------
import { parseSubtitles, fixHebrewPunctuation, fixHebrewLine, subtitleCues, createProgressiveVttParser } from '../src/core/subtitles.ts';

const one = (srt: string) => parseSubtitles(srt)[0]?.t;

test('<br> becomes a newline, ASS tags and font tags are stripped, i/b/u normalised', () => {
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\nשלום<br>עולם'), 'שלום\nעולם');
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\nhello<BR />world'), 'hello\nworld');
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Top {\\i1}text{\\i0}'), 'Top text');
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\n<I>a</I> <B>b</B> <U>c</U>'), '<i>a</i> <b>b</b> <u>c</u>');
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\n<font color="#ff0">hi</font> <i class="x">y</i>'), 'hi <i>y</i>');
  assert.equal(one('1\n00:00:01,000 --> 00:00:02,000\nI <3 you'), 'I <3 you');
});

test('Hebrew leading punctuation and dialogue dashes', () => {
  assert.equal(fixHebrewLine('.שלום'), 'שלום.');
  assert.equal(fixHebrewLine('לא, סליחה.-'), '-לא, סליחה.');
  assert.equal(fixHebrewLine('.לא, סליחה-'), '-לא, סליחה.');
  assert.equal(fixHebrewLine('-.לא, סליחה'), '-לא, סליחה.');
  assert.equal(fixHebrewLine('-לא, סליחה.'), '-לא, סליחה.'); // already right
  assert.equal(fixHebrewLine('<i>.שלום</i>'), '<i>שלום.</i>');
  assert.equal(fixHebrewLine('<i>לא, סליחה.-</i>'), '<i>-לא, סליחה.</i>');
  assert.equal(fixHebrewLine('<i>- בהמשך אותו ערב -</i>'), '<i>- בהמשך אותו ערב -</i>');
  assert.equal(fixHebrewLine('.Hello'), '.Hello'); // not Hebrew
  const [c] = fixHebrewPunctuation([{ s: 0, e: 1, t: '.אחד\nלא, סליחה.-' }]);
  assert.equal(c.t, 'אחד.\n-לא, סליחה.');
});

test('parser: colon milliseconds, missing blank lines, no hours', () => {
  const colon = parseSubtitles('1\n00:00:01:500 --> 00:00:03:250\nHi');
  assert.deepEqual(colon, [{ s: 1.5, e: 3.25, t: 'Hi' }]);
  const joined = parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nOne\n2\n00:00:03,000 --> 00:00:04,000\nTwo\nline\n3\n00:00:05,000 --> 00:00:06,000\n10\n');
  assert.deepEqual(joined.map((c) => c.t), ['One', 'Two\nline', '10']);
  assert.equal(parseSubtitles('WEBVTT\n\n01:02.500 --> 01:04.000\nvtt')[0].s, 62.5);
});

test('parser: MicroDVD .sub with frame rate line and italics', () => {
  const sub = '{1}{1}25\n{25}{75}Hello|world\n{100}{150}{y:i}Slanted';
  assert.deepEqual(parseSubtitles(sub), [{ s: 1, e: 3, t: 'Hello\nworld' }, { s: 4, e: 6, t: '<i>Slanted</i>' }]);
  const noFps = parseSubtitles('{0}{24}x');
  assert.ok(Math.abs(noFps[0].e - 24 / 23.976) < 1e-9);
});

test('subtitleCues: HTML or garbage gives no cues (the server must not cache that)', () => {
  assert.equal(subtitleCues(new TextEncoder().encode('<html><body>blocked</body></html>'), 'en').length, 0);
});

test('createProgressiveVttParser emits early WebVTT cues across split chunks and fixes Hebrew', () => {
  const p = createProgressiveVttParser('heb');
  assert.deepEqual(p.push('WEBVTT\n\n00:00:01.000 --> 00:00:03.0'), []);
  const first = p.push('00\n.שלום עולם\n\n00:00:05.000 --> ');
  assert.deepEqual(first, [{ s: 1, e: 3, t: 'שלום עולם.' }]);
  const second = p.push('00:00:07.500\n<i>לא, סליחה.-</i>\n\n00:00:10.000 --> 00:00:12.000\nסוף');
  assert.deepEqual(second, [{ s: 5, e: 7.5, t: '<i>-לא, סליחה.</i>' }]);
  assert.deepEqual(p.flush(), [{ s: 10, e: 12, t: 'סוף' }]);
  assert.deepEqual(p.flush(), []);
});

test('anime MKV: default is Hebrew > English (never Chinese/Thai), online starts first, embedded upgrades only on dub', () => {
  const mkvEmbedded = [
    emb(0, 'chi', 'Chinese'),
    emb(1, 'eng', 'English'),
    emb(2, 'tha', 'Thai'),
    emb(3, 'vie', 'Vietnamese'),
  ];
  const onlineHe = tr('wiz-1', 'heb', 'Wizdom · Demon.Slayer.Mugen.Train.1080p', 40);
  const onlineEn = tr('os-1', 'eng', 'Demon.Slayer.Mugen.Train.English.srt', 30);

  // Hebrew online wins immediately over embedded English and ignores Chinese/Thai/Vietnamese
  const picked1 = pickImmediateSub([...mkvEmbedded, onlineHe, onlineEn], {
    audio: 'ja', anime: true, preferred: 'heb', uiLang: 'he',
  });
  assert.equal(picked1?.id, 'wiz-1');

  // Without Hebrew, online English starts immediately over embedded English
  const picked2 = pickImmediateSub([...mkvEmbedded, onlineEn], {
    audio: 'ja', anime: true, preferred: 'heb', uiLang: 'he',
  });
  assert.equal(picked2?.id, 'os-1');
  // Non-dub Japanese audio must NOT switch away from working online English to embedded English
  assert.equal(shouldSwitchToEmbedded(picked2, mkvEmbedded[1], 'ja', [...mkvEmbedded, onlineEn], 'heb'), false);

  // No online subs at all -> embedded English (never Chinese!)
  const picked3 = pickImmediateSub(mkvEmbedded, {
    audio: 'ja', anime: true, preferred: 'heb', uiLang: 'he',
  });
  assert.equal(picked3?.id, 'embedded-1');

  // Dub case: online English shows immediately, and embedded dub track IS a better match -> switches in background
  const embDub = emb(4, 'eng', 'English (Dub)');
  const embSigns = emb(5, 'eng', 'Signs & Songs');
  const allDub = [embSigns, mkvEmbedded[1], embDub, onlineEn];
  const immediateDub = pickImmediateSub(allDub, {
    audio: 'en', anime: true, preferred: 'heb', uiLang: 'he',
  });
  assert.equal(immediateDub?.id, 'os-1');
  assert.equal(shouldSwitchToEmbedded(immediateDub, embDub, 'en', allDub, 'heb'), true);
  assert.equal(shouldSwitchToEmbedded(immediateDub, embSigns, 'en', allDub, 'heb'), false);
});

test('unnamed audio tracks inherit original language and player title uses app language (never Japanese original)', () => {
  assert.equal(titleOriginalLang({ name: '鬼滅の刃 浅草編' }), 'ja');
  const unnamed = [{ i: 0, label: '#1', default: true }];
  assert.deepEqual(filterAudioMenu(unnamed, 0, 'ja').map((a) => a.i), [0]);

  // Hebrew mode with TMDB Japanese fallback in metaName -> uses Hebrew if present, else English, never Japanese
  assert.equal(
    pickAppTitle({ lang: 'he', metaName: '鬼滅の刃 浅草編', enName: 'Demon Slayer: Asakusa Arc', originalName: '鬼滅の刃 浅草編' }),
    'Demon Slayer: Asakusa Arc',
  );
  assert.equal(
    pickAppTitle({ lang: 'he', metaName: '鬼滅の刃 浅草編', heName: 'קוטל השדים: קשת אסקוסה', enName: 'Demon Slayer: Asakusa Arc' }),
    'קוטל השדים: קשת אסקוסה',
  );
  // English mode -> English name, never Hebrew or Japanese
  assert.equal(
    pickAppTitle({ lang: 'en', metaName: 'קוטל השדים', enName: 'Demon Slayer: Mugen Train', originalName: '劇場版 鬼滅の刃 無限列車編' }),
    'Demon Slayer: Mugen Train',
  );
});

test('combined dub + signs & songs tracks and addon title/HI dub markers are recognized as dub subtitles', () => {
  // Combined dialogue/dub + signs & songs tracks contain full dialogue
  for (const label of [
    'Dub + Signs & Songs',
    'English (Dub) + Signs & Songs',
    'Full (Dub) + Signs & Songs',
    'Dubtitles + Signs',
    'Dubtitles + Signs & Songs',
    'Signs & Songs + Dub',
  ]) {
    const t = emb(1, 'eng', label);
    assert.equal(isSignsSub(t), false, `not signs-only: ${label}`);
    assert.equal(isDubSub(t), true, `is dub sub: ${label}`);
  }
  // Signs-only tracks remain rejected even when mentioning dub or full
  assert.equal(isSignsSub(emb(2, 'eng', 'English Dub (Signs & Songs)')), true);
  assert.equal(isDubSub(emb(2, 'eng', 'English Dub (Signs & Songs)')), false);
  assert.equal(isSignsSub(emb(3, 'eng', 'Full Signs & Songs')), true);
  assert.equal(isSignsSub(emb(4, 'eng', 'Dub + Signs & Songs', { forced: true })), true);

  // Addon subtitle metadata (title, name, hearing_impaired, hi, dub) flows into label for dub detection
  const fromTitle = addonSubLabel({ id: '99', title: 'English (Dub)', subtitleFileName: 'fmab.s01e02.srt' }, 'eng');
  assert.equal(isDubSub({ label: fromTitle }), true);
  const fromNameOnly = addonSubLabel({ id: '100', name: 'Dubtitles' }, 'eng');
  assert.equal(isDubSub({ label: fromNameOnly }), true);
  const fromHi = addonSubLabel({ id: '101', subtitleFileName: 'fmab.s01e02.srt', hi: true }, 'eng');
  assert.equal(isDubSub({ label: fromHi }), true);
  const fromFlag = addonSubLabel({ id: '102', subtitleFileName: 'fmab.s01e02.srt', dub: true }, 'eng');
  assert.equal(isDubSub({ label: fromFlag }), true);
});

test('anime subtitles re-pick on audio change (online <-> online and embedded <-> embedded) unless hand-picked', () => {
  const onSub = tr('on-sub', 'eng', '[SubsPlease] FMAB - 02.srt', 80);
  const onDub = tr('on-dub', 'eng', 'FMAB.S01E02.Dubtitles.srt', 70);
  const embSub = emb(1, 'eng', 'Full Subtitles');
  const embDub = emb(2, 'eng', 'Dub + Signs & Songs');
  const embHe = emb(3, 'heb', 'Hebrew');
  const baseOpts = {
    preferredLang: 'eng' as const,
    sameStreamManual: false,
    playbackStarted: true,
    cueLangReady: true,
    curFailedOrSparse: false,
    curLatestScore: 80,
    curLatestSynced: false,
  };

  // Online <-> online: switching ja -> en switches regular to dub even after playback started and lower score
  const onlineAll = [onSub, onDub];
  assert.equal(shouldKeepCurrentSub(onSub, onDub, onlineAll, { ...baseOpts, audio: 'en' }), false);
  // Switching back en -> ja switches dub back to regular
  assert.equal(shouldKeepCurrentSub(onDub, onSub, onlineAll, { ...baseOpts, audio: 'ja' }), false);

  // Embedded <-> embedded: switching ja -> en and en -> ja updates both in auto-pick and background embedded check
  const embAll = [embSub, embDub];
  assert.equal(shouldKeepCurrentSub(embSub, embDub, embAll, { ...baseOpts, audio: 'en' }), false);
  assert.equal(shouldKeepCurrentSub(embDub, embSub, embAll, { ...baseOpts, audio: 'ja' }), false);
  assert.equal(shouldSwitchToEmbedded(embSub, embDub, 'en', embAll, 'eng'), true);
  assert.equal(shouldSwitchToEmbedded(embDub, embSub, 'ja', embAll, 'eng'), true);
  assert.equal(shouldSwitchToEmbedded(embDub, embDub, 'en', embAll, 'eng'), false);

  // Hand-picked subtitle on this stream is NOT overridden when audio switches
  assert.equal(
    shouldKeepCurrentSub(onSub, onDub, onlineAll, {
      ...baseOpts, audio: 'en', sameStreamManual: true, manualLang: 'eng', manualTrackId: onSub.id,
    }),
    true,
  );
  assert.equal(
    shouldKeepCurrentSub(null, onDub, onlineAll, {
      ...baseOpts, audio: 'en', sameStreamManual: true, manualLang: 'off',
    }),
    true,
  );

  // Embedded Hebrew must not hijack English dub subtitles; English dub menu picks rank-0 embedded dub over online non-dub
  const mixed = [embHe, embSub, embDub, onSub];
  assert.equal(shouldSwitchToEmbedded(onSub, embHe, 'en', mixed, 'heb'), false);
  assert.equal(shouldSwitchToEmbedded(onSub, embDub, 'en', mixed, 'heb'), true);
  assert.equal(orderSubs(mixed, 'en')[0].id, embDub.id);
  const engForDub = orderSubs([embSub, embDub, onSub], 'en');
  assert.equal(pickMenuSubTrack(engForDub, 'eng', 'en', mixed)?.id, embDub.id);
  const engForJa = orderSubs([embSub, embDub, onSub], 'ja');
  assert.equal(pickMenuSubTrack(engForJa, 'eng', 'ja', mixed)?.id, onSub.id);
});

test('orderSubs ranks synced hash matches above higher-scoring unsynced tracks', () => {
  const hashMatch = { id: 'os-hash', lang: 'heb', url: 'https://x/h.srt', label: 'OpenSubtitles', synced: true, score: 120 };
  const unsyncedHigh = { id: 'os-meta', lang: 'heb', url: 'https://x/m.srt', label: 'Movie.2025.1080p.WEB-DL-FLUX', synced: false, score: 185 };
  assert.equal(orderSubs([unsyncedHigh, hashMatch], 'orig')[0].id, 'os-hash');
  assert.equal(orderSubs([unsyncedHigh, hashMatch], 'en')[0].id, 'os-hash');
});

test('pickImmediateSub chooses embedded full dialogue before online signs-only', () => {
  const onlineSigns = tr('on-signs', 'eng', 'Show.S01E01.Signs.and.Songs.srt', 90);
  const embFull = emb(1, 'eng', 'Full Subtitles');
  const picked = pickImmediateSub([onlineSigns, embFull], {
    audio: 'ja', anime: true, preferred: 'eng', uiLang: 'en', allowEmbedded: true,
  });
  assert.equal(picked?.id, 'embedded-1');
  // When embedded is not allowed yet, still falls back to online signs
  const onlineOnly = pickImmediateSub([onlineSigns, embFull], {
    audio: 'ja', anime: true, preferred: 'eng', uiLang: 'en', allowEmbedded: false,
  });
  assert.equal(onlineOnly?.id, 'on-signs');
});

test('parseAddonSubtitles normalizes regional/legacy lang codes, skips empty URLs, and wires into addons.ts', () => {
  const parsed = parseAddonSubtitles([
    { id: '1', lang: 'he-IL', url: 'https://s/1.srt', subtitleFileName: 'Film.2025.1080p.WEB-DL.srt' },
    { id: '2', lang: 'iw', url: 'https://s/2.srt', m: 'h', title: 'OpenSubtitles' },
    { id: '3', lang: 'en-US', url: 'https://s/3.srt', title: 'English US' },
    { id: '4', lang: 'en_GB', url: 'https://s/4.srt', title: 'English UK' },
    { id: '5', lang: 'ja-JP', url: 'https://s/5.srt', title: 'Japanese' },
    { id: 'empty-url', lang: 'heb', url: '   ', title: 'Broken' },
    { id: 'missing-url', lang: 'eng', title: 'Missing' },
    { id: 'unsupported', lang: 'fr-FR', url: 'https://s/fr.srt', title: 'French' },
  ], 'Film.2025.1080p.WEB-DL.mkv');
  assert.deepEqual(parsed.map((x) => [x.id, x.lang]), [
    ['2', 'heb'],
    ['1', 'heb'],
    ['3', 'eng'],
    ['4', 'eng'],
    ['5', 'jpn'],
  ]);
  const addonsSrc = readFileSync(new URL('../src/api/addons.ts', import.meta.url), 'utf8');
  assert.ok(addonsSrc.includes('parseAddonSubtitles('));
});

test('shouldKeepCurrentSub keeps ready embedded subtitles over late unsynced same-lang online tracks', () => {
  const embEn = emb(1, 'eng', 'English');
  const embHe = emb(2, 'heb', 'Hebrew');
  const embSigns = emb(3, 'eng', 'Signs & Songs');
  const onEnUnsynced = tr('on-en', 'eng', 'Show.S01E01.srt', 80);
  const onHeUnsynced = tr('on-he', 'heb', 'Show.S01E01.Heb.srt', 80);
  const onDub = tr('on-dub', 'eng', 'Show.S01E01.Dubtitles.srt', 70);
  const preStartOpts = {
    audio: 'ja',
    preferredLang: 'heb' as const,
    sameStreamManual: false,
    playbackStarted: false,
    cueLangReady: true,
    curFailedOrSparse: false,
    curLatestScore: 100,
    curLatestSynced: true,
  };
  // Ready embedded English / Hebrew is kept when unsynced same-lang online arrives before playback starts
  assert.equal(shouldKeepCurrentSub(embEn, onEnUnsynced, [embEn, onEnUnsynced], preStartOpts), true);
  assert.equal(shouldKeepCurrentSub(embHe, onHeUnsynced, [embHe, onHeUnsynced], preStartOpts), true);
  // Different-language Hebrew still replaces embedded English
  assert.equal(shouldKeepCurrentSub(embEn, onHeUnsynced, [embEn, onHeUnsynced], preStartOpts), false);
  // Dub mismatch on English audio still allows switching from regular embedded English to online dub
  assert.equal(shouldKeepCurrentSub(embEn, onDub, [embEn, onDub], { ...preStartOpts, audio: 'en' }), false);
  // Signs-only embedded track is NOT kept over full online track
  assert.equal(shouldKeepCurrentSub(embSigns, onEnUnsynced, [embSigns, onEnUnsynced], preStartOpts), false);
});

test('normLang matches explicit language before bare dub token and filterAudioMenu includes Hebrew', () => {
  assert.equal(normLang('und', 'Russian Dub'), 'ru');
  assert.equal(normLang(undefined, 'Hebrew Dub'), 'he');
  assert.equal(normLang(undefined, 'French Dubbed'), 'fr');
  assert.equal(normLang(undefined, 'English Dub'), 'en');
  assert.equal(normLang(undefined, 'Dub'), 'en');

  const enWithHe = [
    { i: 0, lang: 'eng', label: 'English 5.1', default: true },
    { i: 1, lang: 'heb', label: 'Hebrew Dub' },
    { i: 2, lang: 'rus', label: 'Russian Dub' },
    { i: 3, lang: 'eng', label: 'Commentary', commentary: true },
  ];
  assert.deepEqual(filterAudioMenu(enWithHe, 0, 'en').map((a) => a.lang), ['eng', 'heb']);

  const animeWithHe = [
    { i: 0, lang: 'jpn', label: 'Japanese', default: true },
    { i: 1, lang: 'eng', label: 'English' },
    { i: 2, lang: 'he', label: 'עברית' },
    { i: 3, lang: 'spa', label: 'Spanish' },
  ];
  assert.deepEqual(filterAudioMenu(animeWithHe, 0, 'ja').map((a) => a.lang), ['jpn', 'eng', 'he']);

  const heOrig = [
    { i: 0, lang: 'eng', label: 'English' },
    { i: 1, lang: 'heb', label: 'Hebrew', default: true },
  ];
  assert.deepEqual(filterAudioMenu(heOrig, 1, 'he').map((a) => a.lang), ['heb', 'eng']);
});
