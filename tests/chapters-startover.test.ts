import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { pickHorizontalCandidate } from '../src/lib/tvnav.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

/** Extracts named exported functions from a TSX page and compiles them so tests run the real production code. */
function loadExportedFunctions<T extends Record<string, (...args: any[]) => any>>(rel: string, names: readonly string[]): T {
  const src = read(rel);
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const want = new Set(names);
  const snippets: string[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && want.has(stmt.name.text)) {
      const text = src.slice(stmt.getStart(sf), stmt.getEnd()).replace(/^export\s+/, '');
      snippets.push(text);
    }
  }
  assert.equal(snippets.length, names.length, `expected to extract [${names.join(', ')}] from ${rel}`);
  const combined = `${snippets.join('\n\n')}\nreturn { ${names.join(', ')} };`;
  const { outputText } = ts.transpileModule(combined, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  });
  return new Function(outputText)() as T;
}

const playerFns = loadExportedFunctions<{
  normalizeChapters: (chapters: any, duration: number) => Array<{ start: number; end: number; title: string }>;
  computeChapterTicks: (chapters: any, duration: number) => Array<{ time: number; ratio: number; title: string }>;
  chapterAtTime: (chapters: any, time: number, duration: number) => { chapter: { start: number; end: number; title: string }; index: number } | null;
  chapterJumpTarget: (chapters: any, currentTime: number, duration: number, dir: -1 | 1, restartThresholdSec?: number) => { chapter: { start: number; end: number; title: string }; index: number } | null;
  parseStartOverParam: (hash: string) => boolean;
  resolveResumeStartSec: (opts: { savedPos?: number; finished?: boolean; duration?: number; forceStartOver?: boolean; isDirect?: boolean }) => number;
  shouldOfferPlayerStartOver: (opts: { autoResumedSec: number; forceStartOver?: boolean }) => boolean;
}>('src/pages/Player.tsx', [
  'normalizeChapters',
  'computeChapterTicks',
  'chapterAtTime',
  'chapterJumpTarget',
  'parseStartOverParam',
  'resolveResumeStartSec',
  'shouldOfferPlayerStartOver',
]);

const detailFns = loadExportedFunctions<{
  shouldOfferDetailStartOver: (opts: {
    type: 'movie' | 'series';
    target: { showId: string; videoId: string } | null;
    history: any;
    spinHistory?: any;
    isSpin?: boolean;
    locked?: boolean;
    gateBlocked?: boolean;
  }) => boolean;
}>('src/pages/Detail.tsx', ['shouldOfferDetailStartOver']);

const SAMPLE_CHAPTERS = [
  { start: 0, end: 90, title: 'Prologue' },
  { start: 90, end: 180, title: 'Opening' },
  { start: 180, end: 1300, title: 'Main Story' },
  { start: 1300, end: 1390, title: 'Ending' },
  { start: 1390, end: 1420, title: 'Preview' },
];

test('chapter ticks: requires >= 2 real chapters and returns interior ratios in (0, 1)', () => {
  // Missing, single, degenerate, or out-of-range chapters produce no ticks
  assert.deepEqual(playerFns.computeChapterTicks(undefined, 1420), []);
  assert.deepEqual(playerFns.computeChapterTicks([], 1420), []);
  assert.deepEqual(playerFns.computeChapterTicks([{ start: 0, end: 1420, title: 'Whole' }], 1420), []);
  assert.deepEqual(playerFns.computeChapterTicks([{ start: 10, end: 1420, title: 'Only one' }], 1420), []);
  assert.deepEqual(playerFns.computeChapterTicks([
    { start: 0, end: 1420, title: '' },
    { start: 0.4, end: 1420, title: 'Dup start' },
  ], 1420), []);
  assert.deepEqual(playerFns.computeChapterTicks([
    { start: 0, end: 1000, title: 'A' },
    { start: 1005, end: 1100, title: 'Past end' },
  ], 1000), []);
  assert.deepEqual(playerFns.computeChapterTicks(SAMPLE_CHAPTERS, 0), []);
  assert.deepEqual(playerFns.computeChapterTicks(SAMPLE_CHAPTERS, Number.NaN), []);

  // 5 real chapters: start=0 is omitted at the left cap, 4 interior ticks are positioned accurately
  const ticks = playerFns.computeChapterTicks(SAMPLE_CHAPTERS, 1420);
  assert.equal(ticks.length, 4);
  assert.deepEqual(ticks.map((x) => x.time), [90, 180, 1300, 1390]);
  assert.deepEqual(ticks.map((x) => x.title), ['Opening', 'Main Story', 'Ending', 'Preview']);
  for (const tk of ticks) {
    assert.ok(Math.abs(tk.ratio - tk.time / 1420) < 1e-9);
    assert.ok(tk.ratio > 0 && tk.ratio < 1);
  }

  // Unsorted input & non-zero first chapter: sorted, both interior starts kept
  const unsorted = playerFns.computeChapterTicks([
    { start: 500, end: 1000, title: 'Act 2' },
    { start: 20, end: 500, title: 'Act 1' },
  ], 1000);
  assert.deepEqual(unsorted, [
    { time: 20, ratio: 0.02, title: 'Act 1' },
    { time: 500, ratio: 0.5, title: 'Act 2' },
  ]);
});

test('chapterAtTime resolves chapter title on hover / seek preview', () => {
  assert.equal(playerFns.chapterAtTime([{ start: 0, end: 1000, title: 'Only' }], 50, 1000), null);
  assert.equal(playerFns.chapterAtTime(SAMPLE_CHAPTERS, 0, 1420)?.chapter.title, 'Prologue');
  assert.equal(playerFns.chapterAtTime(SAMPLE_CHAPTERS, 89.5, 1420)?.chapter.title, 'Prologue');
  assert.equal(playerFns.chapterAtTime(SAMPLE_CHAPTERS, 90, 1420)?.chapter.title, 'Opening');
  assert.equal(playerFns.chapterAtTime(SAMPLE_CHAPTERS, 600, 1420)?.chapter.title, 'Main Story');
  assert.equal(playerFns.chapterAtTime(SAMPLE_CHAPTERS, 1419, 1420)?.chapter.title, 'Preview');

  // Gap between chapters returns null
  const gapped = [
    { start: 0, end: 60, title: 'Intro' },
    { start: 200, end: 600, title: 'Part 2' },
  ];
  assert.equal(playerFns.chapterAtTime(gapped, 120, 600), null);
  assert.equal(playerFns.chapterAtTime(gapped, 250, 600)?.chapter.title, 'Part 2');
});

test('chapterJumpTarget computes next (+1) and prev (-1) chapter targets cleanly', () => {
  // Single chapter: no jumps
  assert.equal(playerFns.chapterJumpTarget([{ start: 0, end: 1000, title: 'Only' }], 500, 1000, 1), null);
  assert.equal(playerFns.chapterJumpTarget([{ start: 0, end: 1000, title: 'Only' }], 500, 1000, -1), null);

  // Next (+1): walks forward across chapters and stops at the last chapter
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 0, 1420, 1)?.chapter.start, 90);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 89.7, 1420, 1)?.chapter.start, 180); // keyframe snap before 90 doesn't stall
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 180, 1420, 1)?.chapter.start, 1300);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 1390, 1420, 1), null);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 1415, 1420, 1), null);

  // Prev (-1): > 3 s into chapter restarts it; <= 3 s goes to previous chapter
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 500, 1420, -1)?.chapter.start, 180);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 182.5, 1420, -1)?.chapter.start, 90);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 179.7, 1420, -1)?.chapter.start, 90); // keyframe snap before 180 steps back
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 91, 1420, -1)?.chapter.start, 0);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 45, 1420, -1)?.chapter.start, 0);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 2, 1420, -1)?.chapter.start, 0);
  assert.equal(playerFns.chapterJumpTarget(SAMPLE_CHAPTERS, 0.2, 1420, -1), null); // already at 0:00
});

test('when to offer Start over on Detail (movies, series episodes, spin-offs, locked/gated)', () => {
  // Movie: offered only when unfinished and saved position > 60 s
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'movie',
    target: { showId: 'tt1', videoId: 'tt1' },
    history: { finished: false, position: 420, duration: 7200, videos: { tt1: { position: 420, duration: 7200, finished: false } } },
  }), true);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'movie',
    target: { showId: 'tt1', videoId: 'tt1' },
    history: { finished: false, position: 45, duration: 7200, videos: { tt1: { position: 45, duration: 7200, finished: false } } },
  }), false);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'movie',
    target: { showId: 'tt1', videoId: 'tt1' },
    history: { finished: true, position: 7100, duration: 7200, videos: { tt1: { position: 7100, duration: 7200, finished: true } } },
  }), false);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'movie',
    target: { showId: 'tt1', videoId: 'tt1' },
    history: { finished: false, position: 420, duration: 7200, videos: { tt1: { position: 420, duration: 7200, finished: false } } },
    locked: true,
  }), false);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'movie',
    target: { showId: 'tt1', videoId: 'tt1' },
    history: { finished: false, position: 420, duration: 7200, videos: { tt1: { position: 420, duration: 7200, finished: false } } },
    gateBlocked: true,
  }), false);

  // Series: offered when target episode itself is mid-watch (> 30 s, unfinished), NOT for next unstarted episode
  const seriesHistory = {
    finished: false,
    position: 1400,
    duration: 1440,
    videos: {
      'tt2:1:1': { position: 1400, duration: 1440, finished: true },
      'tt2:1:2': { position: 640, duration: 1440, finished: false },
      'tt2:1:3': { position: 20, duration: 1440, finished: false },
    },
  };
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'series',
    target: { showId: 'tt2', videoId: 'tt2:1:2' },
    history: seriesHistory,
  }), true);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'series',
    target: { showId: 'tt2', videoId: 'tt2:1:4' }, // next unwatched ep
    history: seriesHistory,
  }), false);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'series',
    target: { showId: 'tt2', videoId: 'tt2:1:3' }, // <= 30 s
    history: seriesHistory,
  }), false);
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'series',
    target: { showId: 'tt2', videoId: 'tt2:1:1' }, // already finished
    history: seriesHistory,
  }), false);

  // Spin-off uses spinHistory when isSpin is true
  assert.equal(detailFns.shouldOfferDetailStartOver({
    type: 'series',
    target: { showId: 'tt9', videoId: 'tt9:1:1' },
    history: seriesHistory,
    spinHistory: { finished: false, videos: { 'tt9:1:1': { position: 300, duration: 1400, finished: false } } },
    isSpin: true,
  }), true);
});

test('Player Start over param, resume resolution, and 8s chip offer predicate', () => {
  assert.equal(playerFns.parseStartOverParam('#/watch/movie/tt1/tt1?start=0'), true);
  assert.equal(playerFns.parseStartOverParam('#/watch/series/tt2/tt2%3A1%3A2?foo=1&start=0'), true);
  assert.equal(playerFns.parseStartOverParam('#/watch/movie/tt1/tt1'), false);
  assert.equal(playerFns.parseStartOverParam('#/watch/movie/tt1/tt1?start=1'), false);

  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 300, finished: false }), 297);
  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 300, finished: false, forceStartOver: true }), 0);
  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 300, finished: true }), 0);
  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 30, finished: false }), 0);
  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 960, duration: 1000, isDirect: true }), 0);
  assert.equal(playerFns.resolveResumeStartSec({ savedPos: 500, duration: 1000, isDirect: true }), 497);

  assert.equal(playerFns.shouldOfferPlayerStartOver({ autoResumedSec: 297, forceStartOver: false }), true);
  assert.equal(playerFns.shouldOfferPlayerStartOver({ autoResumedSec: 297, forceStartOver: true }), false);
  assert.equal(playerFns.shouldOfferPlayerStartOver({ autoResumedSec: 0, forceStartOver: false }), false);
  assert.equal(playerFns.shouldOfferPlayerStartOver({ autoResumedSec: Number.NaN, forceStartOver: false }), false);
});

test('i18n, Player/Detail wiring, and TV remote navigation for Start over & chapters', () => {
  const i18nSrc = read('src/i18n.ts');
  const heBlock = i18nSrc.slice(i18nSrc.indexOf('const he = {'), i18nSrc.indexOf('type Dict = typeof he;'));
  const enBlock = i18nSrc.slice(i18nSrc.indexOf('const en: Dict = {'), i18nSrc.indexOf('const dicts:'));
  assert.match(heBlock, /\bstartOver:\s*'התחל מההתחלה'/);
  assert.match(enBlock, /\bstartOver:\s*'Start over'/);
  assert.match(heBlock, /\bchapter:\s*'[^']*[\u0590-\u05FF][^']*'/);
  assert.match(enBlock, /\bchapter:\s*'Chapter'/);

  // Player: ticks on seek rail (no new bar buttons), Shift+ArrowLeft/Right, Start over chip + TV focusable
  const playerSrc = read('src/pages/Player.tsx');
  assert.match(playerSrc, /className="pl-ch-tick"/);
  assert.match(playerSrc, /className="pl-hover-ch"/);
  assert.match(playerSrc, /e\.shiftKey[\s\S]{0,280}chapterJumpTarget\(/);
  assert.match(playerSrc, /const START_OVER_CHIP_MS = 8000;/);
  assert.match(playerSrc, /className="pl-startover"/);
  assert.match(playerSrc, /querySelector<HTMLElement>\('\.pl-startover'\)/);
  const controlsStart = playerSrc.indexOf('<div className="pl-controls">');
  const controlsEnd = playerSrc.indexOf('</div>', controlsStart + 500);
  const controlsBlock = playerSrc.slice(controlsStart, controlsEnd);
  assert.doesNotMatch(controlsBlock, /pl-startover|chapterJumpTarget|startOver/);

  // CSS: desktop, phone, and TV styles present for chapter ticks and Start over
  const stylesCss = read('src/styles.css');
  assert.match(stylesCss, /\.pl-ch-tick\s*\{/);
  assert.match(stylesCss, /\.pl-startover\s*\{/);
  assert.match(stylesCss, /:root\.tv \.player \.pl-startover:focus\s*\{/);
  assert.match(stylesCss, /:root:not\(\.tv\) \.player\.pl-phone \.pl-startover\s*\{/);

  // Detail: desktop/TV + phone Start over buttons navigate with ?start=0
  const detailSrc = read('src/pages/Detail.tsx');
  assert.match(detailSrc, /className="btn btn-glass dp-startover"/);
  assert.match(detailSrc, /className="btn btn-glass detail-startover"/);
  assert.match(detailSrc, /watchHref\(type, target\.showId, target\.videoId, '\?start=0'\)/);

  // TV remote horizontal navigation steps cleanly Resume -> Start over -> Trailer in both RTL and LTR
  const mkRect = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height,
  });
  const railRtl = [{ el: 'rail', r: mkRect(1486, 400, 68, 68), inRail: true, active: true }];
  const candsRtl = [
    { el: 'resume', r: mkRect(1200, 410, 210, 54), inRail: false },
    { el: 'startOver', r: mkRect(1018, 412, 170, 50), inRail: false },
    { el: 'trailer', r: mkRect(886, 412, 120, 50), inRail: false },
    ...railRtl,
  ];
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: candsRtl[0].r, inRail: false, candidates: candsRtl, railCandidates: railRtl, viewportHeight: 900 }), 'startOver');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: candsRtl[1].r, inRail: false, candidates: candsRtl, railCandidates: railRtl, viewportHeight: 900 }), 'trailer');
  assert.equal(pickHorizontalCandidate({ dir: 'right', docDir: 'rtl', curRect: candsRtl[1].r, inRail: false, candidates: candsRtl, railCandidates: railRtl, viewportHeight: 900 }), 'resume');

  const railLtr = [{ el: 'rail', r: mkRect(44, 400, 68, 68), inRail: true, active: true }];
  const candsLtr = [
    { el: 'resume', r: mkRect(200, 410, 210, 54), inRail: false },
    { el: 'startOver', r: mkRect(422, 412, 170, 50), inRail: false },
    { el: 'trailer', r: mkRect(604, 412, 120, 50), inRail: false },
    ...railLtr,
  ];
  assert.equal(pickHorizontalCandidate({ dir: 'right', docDir: 'ltr', curRect: candsLtr[0].r, inRail: false, candidates: candsLtr, railCandidates: railLtr, viewportHeight: 900 }), 'startOver');
  assert.equal(pickHorizontalCandidate({ dir: 'right', docDir: 'ltr', curRect: candsLtr[1].r, inRail: false, candidates: candsLtr, railCandidates: railLtr, viewportHeight: 900 }), 'trailer');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'ltr', curRect: candsLtr[1].r, inRail: false, candidates: candsLtr, railCandidates: railLtr, viewportHeight: 900 }), 'resume');
});

test('chapter ticks: numbered scene chapters (Chapter 1, 2…) get no marks; named ones do', () => {
  const numbered = Array.from({ length: 16 }, (_, i) => ({ start: i * 400, end: (i + 1) * 400, title: `Chapter ${String(i + 1).padStart(2, '0')}` }));
  assert.deepEqual(playerFns.computeChapterTicks(numbered, 6400), []);
  const stamps = Array.from({ length: 6 }, (_, i) => ({ start: i * 600, end: (i + 1) * 600, title: `00:${String(i * 10).padStart(2, '0')}:00.000` }));
  assert.deepEqual(playerFns.computeChapterTicks(stamps, 3600), []);
  const mixed = [{ start: 0, end: 90, title: 'Chapter 1' }, { start: 90, end: 1300, title: 'Opening Credits' }, { start: 1300, end: 1420, title: 'Chapter 3' }];
  assert.deepEqual(playerFns.computeChapterTicks(mixed, 1420).map((x) => x.title), ['Opening Credits']);
});
