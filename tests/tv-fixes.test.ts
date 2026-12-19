// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { computeTrackScrollDx, pickAdjacentRow } from '../src/lib/tvnav.ts';
import { viaImageProxy } from '../src/store.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './http') {
      return { url: 'data:text/javascript,export function getJson(){throw new Error("no network in unit tests")}', shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const { img, proxyTmdbImg } = await import('../src/api/tmdb.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Item 5: pickAdjacentRow steps between loaded rows and falls back on edges, skeletons, or intervening stops', () => {
  const rows = [
    { id: 'r0', loaded: true },
    { id: 'r1', loaded: true },
    { id: 'r2', loaded: false },
    { id: 'r3', loaded: true },
  ];
  const hasItems = (r: { loaded: boolean }) => r.loaded;
  const noneBlocked = () => false;

  // Normal adjacent moves
  assert.equal(pickAdjacentRow(rows, rows[0], 'down', hasItems, noneBlocked), rows[1]);
  assert.equal(pickAdjacentRow(rows, rows[1], 'up', hasItems, noneBlocked), rows[0]);

  // Edges -> null so spatial pickVertical handles hero / top / bottom
  assert.equal(pickAdjacentRow(rows, rows[0], 'up', hasItems, noneBlocked), null);
  assert.equal(pickAdjacentRow(rows, rows[3], 'down', hasItems, noneBlocked), null);

  // Skeleton (not yet loaded) row -> null so moveFocus can scroll pending row into view
  assert.equal(pickAdjacentRow(rows, rows[1], 'down', hasItems, noneBlocked), null);
  assert.equal(pickAdjacentRow(rows, rows[3], 'up', hasItems, noneBlocked), null);

  // Focusable control between rows -> null so spatial picker lands on it
  assert.equal(pickAdjacentRow(rows, rows[0], 'down', hasItems, (a, b) => a === rows[0] && b === rows[1]), null);

  // Unknown row -> null
  assert.equal(pickAdjacentRow(rows, { id: 'missing', loaded: true }, 'down', hasItems, noneBlocked), null);
});

test('Item 10: computeTrackScrollDx aligns focused cards to track padding in RTL and LTR without clipping focus rings', () => {
  // RTL: trackRight = 1452, padStart = 64 -> cardRight aligned to 1388
  assert.equal(
    computeTrackScrollDx({ rtl: true, cardLeft: 1212, cardRight: 1388, trackLeft: 0, trackRight: 1452, padStart: 64 }),
    0,
  );
  assert.equal(
    computeTrackScrollDx({ rtl: true, cardLeft: 1022, cardRight: 1198, trackLeft: 0, trackRight: 1452, padStart: 64 }),
    -190,
  );

  // LTR: trackLeft = 148, padStart = 64 -> cardLeft aligned to 212
  assert.equal(
    computeTrackScrollDx({ rtl: false, cardLeft: 212, cardRight: 388, trackLeft: 148, trackRight: 1600, padStart: 64 }),
    0,
  );
  assert.equal(
    computeTrackScrollDx({ rtl: false, cardLeft: 402, cardRight: 578, trackLeft: 148, trackRight: 1600, padStart: 64 }),
    190,
  );

  // Zero/small padding still keeps >= 16px safety clearance for scale(1.05) + 5px focus ring
  assert.equal(
    computeTrackScrollDx({ rtl: false, cardLeft: 100, cardRight: 276, trackLeft: 100, trackRight: 1600, padStart: 0 }),
    -16,
  );
  assert.equal(
    computeTrackScrollDx({ rtl: true, cardLeft: 1424, cardRight: 1600, trackLeft: 0, trackRight: 1600, padStart: 4 }),
    16,
  );
});

test('Item 8: proxyTmdbImg & img() append &output=webp without double-appending, skipping SVGs and preserving w-sizes', () => {
  // Direct TMDB URL -> wsrv.nl + &output=webp, w-size preserved
  assert.equal(
    proxyTmdbImg('https://image.tmdb.org/t/p/w342/poster.jpg', { tv: false }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/poster.jpg&output=webp',
  );
  assert.equal(
    proxyTmdbImg('http://image.tmdb.org/t/p/w780/season.jpg', { tv: false }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w780/season.jpg&output=webp',
  );

  // Legacy wsrv.nl URL gets &output=webp once; already-webp URL is never double-appended
  const legacy = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/poster.jpg';
  const webp = proxyTmdbImg(legacy, { tv: false });
  assert.equal(webp, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/poster.jpg&output=webp');
  assert.equal(proxyTmdbImg(webp, { tv: false }), webp);

  // Existing output= parameter is respected
  assert.equal(
    proxyTmdbImg('https://wsrv.nl/?url=image.tmdb.org/t/p/w500/logo.png&output=png', { tv: false }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/logo.png&output=png',
  );

  // SVGs are never forced to WebP
  assert.equal(
    proxyTmdbImg('https://image.tmdb.org/t/p/original/logo.svg', { tv: false }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/original/logo.svg',
  );
  assert.equal(img('/logo.svg', 'original'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/original/logo.svg');

  // Non-TMDB URLs stay untouched
  assert.equal(
    proxyTmdbImg('https://images.metahub.space/poster/medium/tt0133093/img', { tv: true }),
    'https://images.metahub.space/poster/medium/tt0133093/img',
  );

  // TV downgrades /original/ to /w1280/ and keeps w342/w500/w780 intact
  assert.equal(
    proxyTmdbImg('https://image.tmdb.org/t/p/original/bg.jpg', { tv: true }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w1280/bg.jpg&output=webp',
  );
  assert.equal(
    proxyTmdbImg('https://wsrv.nl/?url=image.tmdb.org/t/p/w342/p.jpg', { tv: true }),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/p.jpg&output=webp',
  );
});

test('Item 8: store.ts viaImageProxy migrates TMDB & legacy wsrv URLs to WebP idempotently without double-appending', () => {
  const input = {
    myList: [
      {
        id: 'tt0133093',
        poster: 'https://image.tmdb.org/t/p/w342/direct.jpg',
        background: 'https://wsrv.nl/?url=image.tmdb.org/t/p/w1280/legacy.jpg',
        logo: 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/already.png&output=webp',
      },
      {
        id: 'tt0000002',
        poster: 'https://images.metahub.space/poster/medium/tt0000002/img',
        logo: 'https://image.tmdb.org/t/p/original/vec.svg',
      },
    ],
  };

  const once = viaImageProxy(input);
  assert.equal(once.myList[0].poster, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/direct.jpg&output=webp');
  assert.equal(once.myList[0].background, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w1280/legacy.jpg&output=webp');
  assert.equal(once.myList[0].logo, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/already.png&output=webp');
  assert.equal(once.myList[1].poster, 'https://images.metahub.space/poster/medium/tt0000002/img');
  assert.equal(once.myList[1].logo, 'https://wsrv.nl/?url=image.tmdb.org/t/p/original/vec.svg');

  // Running migration a second time returns the exact same object reference and never double-appends
  const twice = viaImageProxy(once);
  assert.equal(twice, once);
  assert.doesNotMatch(JSON.stringify(twice), /&output=webp&output=webp/);
});

test('Part D regression guards: TV menus, MotionConfig, CSS overrides, overscan, hero debounce, and Claude down-hero filter', () => {
  const tvnav = read('src/lib/tvnav.ts');
  // Keep Claude's pickVertical 'down' hero filter intact
  assert.match(tvnav, /if \(dir === 'down' && !document\.activeElement\?\.closest\('\.hero'\)\) \{[\s\S]{0,80}!el\.closest\('\.hero'\)/);
  assert.match(tvnav, /fastVerticalRowMove/);
  assert.doesNotMatch(tvnav, /:is\(/);

  // Item 1 & 2 & 3: Player/SubtitleMenu TV remote fixes
  const player = read('src/pages/Player.tsx');
  assert.match(player, /const menuStepBack =/);
  assert.match(player, /if \(inNext && nextBtns\.length\)/);
  assert.match(player, /else if \(onPrompt\)/);
  assert.match(player, /--pl-next-dur/);

  const subMenu = read('src/components/SubtitleMenu.tsx');
  assert.match(subMenu, /sm-link/);
  assert.match(subMenu, /if \(isTv\)/);

  // Item 4: MyListRow :focus-within (no :has() for TV)
  const mlCss = read('src/components/mylistRow.css');
  assert.match(mlCss, /\.tv \.mlcard:focus-within \.mlcard-frame/);
  assert.doesNotMatch(mlCss, /\.tv \.mlcard-frame:has\(/);

  // Item 6: Player routes wrapped in MotionConfig; SourcesSheet plain elements on TV
  const app = read('src/App.tsx');
  const motionConfigs = app.match(/<MotionConfig reducedMotion=\{reduce \? 'always' : 'user'\}>/g) || [];
  assert.equal(motionConfigs.length, 5, 'All 5 App return paths (including /watch and /torrent-play) must wrap in MotionConfig');
  const sources = read('src/components/Sources.tsx');
  assert.match(sources, /if \(isTv\)/);

  // Item 7 & 10: CSS countdown whitelist, idle will-change reset, shadow/filter resets, TV overscan
  const styles = read('src/styles.css');
  assert.match(styles, /:root\.tv \.pl-next \.bar\s*\{[\s\S]{0,140}pl-next-count/);
  assert.match(styles, /:root\.tv \.player\.idle \.pl-buf/);
  assert.match(styles, /:root\.tv \.load-bg\s*\{[\s\S]{0,80}filter:\s*none\s*!important/);
  assert.match(styles, /:root\.tv \.player \.pl-episodes select:focus/);
  assert.match(styles, /:root\.tv\s*\{\s*--gutter:\s*clamp\(48px, 4vw, 64px\);/);

  assert.match(read('src/components/profileGate.css'), /:root\.tv[\s\S]{0,80}\.pg-dialog-card[\s\S]{0,40}box-shadow:\s*none/);
  assert.match(read('src/components/searchSuggest.css'), /:root\.tv \.search-suggest-menu[\s\S]{0,60}box-shadow:\s*none/);
  assert.match(read('src/pages/settings.css'), /:root\.tv \.set-choice-sheet[\s\S]{0,60}box-shadow:\s*none/);
  assert.match(read('src/components/discover/discover.css'), /:root\.tv \.discover-col-modal[\s\S]{0,120}box-shadow:\s*none/);
  assert.match(read('src/components/discover/discover.css'), /:root\.tv \.discover-col-bg img[\s\S]{0,80}filter:\s*none\s*!important/);

  // Item 8: Hero follow-focus debounce ~300ms
  const hero = read('src/components/Hero.tsx');
  assert.match(hero, /TV_HERO_FOCUS_DEBOUNCE_MS = 300/);
});
