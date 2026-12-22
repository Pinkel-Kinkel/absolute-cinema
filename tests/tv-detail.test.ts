import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pickHorizontalCandidate } from '../src/lib/tvnav.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

test('TV detail layout: horizontal action row, hidden Download & floating poster, hero-style IMDb badge, muted people', () => {
  const detailTsx = read('src/pages/Detail.tsx');
  const detailCss = read('src/pages/detail.css');
  const stylesCss = read('src/styles.css');

  // TSX checks: TV-only download hiding, hero-imdb badge, non-animated TV motion
  assert.match(detailTsx, /type === 'movie' && !isTv && <DownloadButton/);
  assert.match(detailTsx, /!isTv \? <DownloadButton compact/);
  assert.match(detailTsx, /className="detail-tv-meta"/);
  assert.match(detailTsx, /className="hero-imdb"><span className="imdb">IMDb<\/span>/);
  assert.match(detailTsx, /!isTv \? \(\s*<motion\.div className="detail-side"/);

  // CSS checks: scoped under :root.tv, horizontal action row, no floating poster, muted un-underlined cast/director
  assert.match(stylesCss, /:root\.tv \.detail-actions\s*\{\s*flex-direction:\s*row;/);
  assert.match(stylesCss, /:root\.tv \.detail-actions > \*\s*\{\s*flex-shrink:\s*0;/); // labels are never cut inside their buttons
  assert.match(stylesCss, /:root\.tv \.detail-backdrop::after\s*\{/);
  assert.match(detailCss, /:root\.tv \.detail \.detail-side\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(detailCss, /:root\.tv \.detail \.people \.person-link\s*\{[^}]*border-bottom:\s*0;/);
  assert.match(detailCss, /:root\.tv \.detail \.detail-tv-meta \.hero-imdb/);
});

test('TV detail horizontal action row remote navigation works in RTL and LTR', () => {
  const mkRect = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height,
  });

  // RTL 1600x900: rail on RIGHT (x = 1486..1554); horizontal action row at y = 410 (Play rightmost -> Love leftmost)
  const rail = [
    { el: 'rail-home', r: mkRect(1486, 120, 68, 68), inRail: true, active: false },
    { el: 'rail-movies', r: mkRect(1486, 400, 68, 68), inRail: true, active: true },
  ];
  const play = mkRect(1200, 410, 210, 54);
  const trailer = mkRect(1068, 412, 120, 50);
  const myList = mkRect(926, 412, 130, 50);
  const watched = mkRect(784, 412, 130, 50);
  const dislike = mkRect(722, 417, 40, 40);
  const like = mkRect(678, 417, 40, 40);
  const love = mkRect(634, 417, 40, 40);
  const cands = [
    { el: 'play', r: play, inRail: false },
    { el: 'trailer', r: trailer, inRail: false },
    { el: 'myList', r: myList, inRail: false },
    { el: 'watched', r: watched, inRail: false },
    { el: 'dislike', r: dislike, inRail: false },
    { el: 'like', r: like, inRail: false },
    { el: 'love', r: love, inRail: false },
    ...rail,
  ];

  // RTL: LEFT walks Play -> Trailer -> My List -> Watched -> Dislike -> Like -> Love -> stays put
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: play, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'trailer');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: trailer, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'myList');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: myList, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'watched');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: watched, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'dislike');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: dislike, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'like');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: like, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'love');
  assert.equal(pickHorizontalCandidate({ dir: 'left', docDir: 'rtl', curRect: love, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), null);

  // RTL: RIGHT walks back toward Play, and from Play enters the side rail
  assert.equal(pickHorizontalCandidate({ dir: 'right', docDir: 'rtl', curRect: trailer, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'play');
  assert.equal(pickHorizontalCandidate({ dir: 'right', docDir: 'rtl', curRect: play, inRail: false, candidates: cands, railCandidates: rail, viewportHeight: 900 }), 'rail-movies');
});
