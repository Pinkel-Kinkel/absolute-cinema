// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import {
  ACTIVE_OVERLAY_SELECTORS,
  computeTvZoom,
  isFocusableControl,
  isHomeHash,
  pickHorizontalCandidate,
  pickRailTarget,
  railDirection,
  resolveTvBackAction,
  triggerTvBack,
} from '../src/lib/tvnav.ts';
import {
  buildTrailerPlayerVars,
  nextTrailerTimeState,
  resolveDetailTrailerKeys,
  resolveTrailerRemoteAction,
} from '../src/lib/trailers.ts';
import { backgroundTrailerUrl } from '../src/lib/ytPlayer.ts';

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

const { img } = await import('../src/api/tmdb.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

test('computeTvZoom never zooms while player is open or layout is already >= 1500px', () => {
  assert.equal(computeTvZoom(960, 960, true), '');
  assert.equal(computeTvZoom(1600, 1600, true), '');
  assert.equal(computeTvZoom(960, 1600, false), ''); // meta viewport already widened layout to 1600px
  assert.equal(computeTvZoom(1920, 1920, false), '');
  assert.equal(computeTvZoom(3840, 3840, false), '');
  assert.equal(computeTvZoom(960, 960, false), '0.600'); // legacy WebView without wide viewport
  assert.equal(computeTvZoom(640, 640, false), '0.500'); // clamped at 0.5
});

test('ACTIVE_OVERLAY_SELECTORS covers every modal, sheet, dropdown and player menu', () => {
  for (const sel of [
    '.quality-gate',
    '.modal',
    '.discover-col-modal',
    '.set-choice-sheet',
    '.spot-modal',
    '.sheet',
    '.pl-menu',
    '.discover-menu',
    '.discover-filter-panel',
    '.profile-dropdown',
    '.search-suggest-menu',
  ]) {
    assert.ok((ACTIVE_OVERLAY_SELECTORS as readonly string[]).includes(sel), `missing overlay selector ${sel}`);
  }
});

test('tmdb img() caps poster and backdrop sizes in TV mode without affecting phone/desktop', () => {
  assert.equal(img('/abc.jpg', 'original'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/original/abc.jpg&output=webp');
  assert.equal(img('/abc.jpg', 'w500'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/abc.jpg&output=webp');

  const prevDoc = (globalThis as any).document;
  try {
    (globalThis as any).document = {
      documentElement: { classList: { contains: (c: string) => c === 'tv' } },
    };
    assert.equal(img('/abc.jpg', 'original'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w1280/abc.jpg&output=webp');
    assert.equal(img('/abc.jpg', 'w500'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w342/abc.jpg&output=webp');
  } finally {
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
});

test('TV performance: no 1.5s stremio polling, no eager TV search crawl, no row re-renders on scroll', () => {
  const stremio = read('src/api/stremioAccount.ts');
  assert.doesNotMatch(stremio, /setInterval\s*\(\s*checkStoreChanges/);
  assert.match(stremio, /onStoreChange\s*\(/);

  const app = read('src/App.tsx');
  assert.match(app, /classList\.contains\('tv'\)[\s\S]{0,80}warmSearchIndex/);

  const row = read('src/components/Row.tsx');
  assert.doesNotMatch(row, /2400px 0px/);
  assert.match(row, /prev\.start === start && prev\.end === end/);
  assert.match(row, /onScroll=\{isTv \? undefined : update\}/);

  const mylist = read('src/components/MyListRow.tsx');
  assert.match(mylist, /memo\(function MyListCard/);
  assert.match(mylist, /prev\.start === start && prev\.end === end/);
  assert.match(mylist, /tv-focus-item/);

  const cards = read('src/components/Cards.tsx');
  assert.match(cards, /export const PosterCard = memo\(/);
  assert.match(cards, /export const ContinueCard = memo\(/);

  const hero = read('src/components/Hero.tsx');
  assert.match(hero, /if \(isTv \|\| paused \|\| tvItem \|\| list\.length < 2\) return;/);

  const css = read('src/styles.css');
  assert.doesNotMatch(css, /:root\.tv \*.*animation-duration:\s*0s\s*!important/);
  assert.match(css, /:root\.tv \*, :root\.tv \*::before, :root\.tv \*::after[\s\S]{0,200}animation:\s*none\s*!important/);
  assert.match(css, /:root\.tv \.skel::after\s*\{\s*display:\s*none\s*!important/);
  assert.match(css, /:root\.tv \.row\s*\{\s*content-visibility:\s*auto/);
});

test('TV remote navigation: every modal, sheet, dropdown and player listens to ac-back', () => {
  for (const file of [
    'src/pages/Player.tsx',
    'src/pages/Settings.tsx',
    'src/pages/settings/controls.tsx',
    'src/pages/Detail.tsx',
    'src/components/AccountPrompt.tsx',
    'src/components/ConfirmDialog.tsx',
    'src/components/Sources.tsx',
    'src/components/TrailerModal.tsx',
    'src/components/Hero.tsx',
    'src/components/Nav.tsx',
    'src/components/SpotlightPicker.tsx',
    'src/components/discover/DiscoverPill.tsx',
    'src/components/discover/FilterPanel.tsx',
    'src/components/discover/CollectionModal.tsx',
  ]) {
    assert.match(read(file), /ac-back/, `${file} must listen to ac-back for Android TV Back button`);
  }

  const tvnav = read('src/lib/tvnav.ts');
  assert.match(tvnav, /\.mlcard-link/);
  assert.match(tvnav, /fastRowMove/);
  assert.match(tvnav, /activeOverlayScope/);
  assert.match(tvnav, /triggerTvBack/);
  assert.match(tvnav, /\.mylist-row-link/);

  const settings = read('src/pages/Settings.tsx');
  assert.match(settings, /behavior:\s*tv \? 'auto' : 'smooth'/);
});

test('O1/O2/O3/O6: TV Back state machine, browser Escape parity, AccountPrompt dismiss & focus return', () => {
  assert.equal(isHomeHash(''), true);
  assert.equal(isHomeHash('#'), true);
  assert.equal(isHomeHash('#/'), true);
  assert.equal(isHomeHash('#/title/movie/tt0133093'), false);

  // Title/Detail page always steps back one page
  assert.equal(
    resolveTvBackAction({ hash: '#/title/movie/tt0133093', scrollY: 0, inRail: false, now: 1000, lastExitBackAt: 0 }),
    'history-back',
  );
  // Home scrolled down -> scroll to top
  assert.equal(
    resolveTvBackAction({ hash: '#/', scrollY: 320, inRail: false, now: 1000, lastExitBackAt: 0 }),
    'scroll-top',
  );
  // Home at top not in rail -> focus rail
  assert.equal(
    resolveTvBackAction({ hash: '#/', scrollY: 0, inRail: false, now: 1000, lastExitBackAt: 0 }),
    'focus-rail',
  );
  // Home in rail: first Back asks for confirmation (never exits silently); second within 2.5s allows exit
  assert.equal(
    resolveTvBackAction({ hash: '#/', scrollY: 0, inRail: true, now: 1000, lastExitBackAt: 0 }),
    'confirm-exit',
  );
  assert.equal(
    resolveTvBackAction({ hash: '#/', scrollY: 0, inRail: true, now: 2800, lastExitBackAt: 1000 }),
    'allow-exit',
  );
  assert.equal(
    resolveTvBackAction({ hash: '#/', scrollY: 0, inRail: true, now: 5000, lastExitBackAt: 1000 }),
    'confirm-exit',
  );
  // Non-home list screen while already on rail -> step back one page
  assert.equal(
    resolveTvBackAction({ hash: '#/movies', scrollY: 0, inRail: true, now: 1000, lastExitBackAt: 0 }),
    'history-back',
  );

  // triggerTvBack: overlay handled -> no history.back; Detail unhandled -> history.back; Home unhandled -> no history.back
  const g = globalThis as any;
  const prevWin = g.window;
  const prevLoc = g.location;
  const prevHist = g.history;
  try {
    let backed = 0;
    let acHandled = true;
    g.window = {
      __acBack: () => acHandled,
      setTimeout: () => 0,
    };
    g.location = { hash: '#/title/movie/tt0133093', href: 'http://localhost/#title/movie/tt0133093' };
    g.history = { back: () => { backed += 1; } };

    assert.equal(triggerTvBack(), true);
    assert.equal(backed, 0);

    acHandled = false;
    assert.equal(triggerTvBack(), true);
    assert.equal(backed, 1);

    g.location = { hash: '#/', href: 'http://localhost/#/' };
    assert.equal(triggerTvBack(), false);
    assert.equal(backed, 1);
  } finally {
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
    if (prevLoc === undefined) delete g.location; else g.location = prevLoc;
    if (prevHist === undefined) delete g.history; else g.history = prevHist;
  }

  // AccountPrompt: hooks before early return, persists dismissal, restores TV focus to main control
  const prompt = read('src/components/AccountPrompt.tsx');
  const firstReturnIdx = prompt.indexOf('if (!isOpen) return null;');
  const acBackIdx = prompt.indexOf("window.addEventListener('ac-back'");
  assert.ok(firstReturnIdx > 0 && acBackIdx > 0 && acBackIdx < firstReturnIdx, 'AccountPrompt hooks must run before early return');
  assert.match(prompt, /PROMPT_DISMISSED_KEY/);
  assert.match(prompt, /restoreTvFocus\(/);
});

test('O4/O5/O7: pinned hero spacing, MyList heading skipped on TV, focus never lands on passive containers', () => {
  const css = read('src/styles.css');
  assert.match(css, /:root\.tv \.tv-pinned-hero \.rows\s*\{\s*margin-top:\s*0;\s*padding-top:\s*12px;\s*\}/);

  const mylist = read('src/components/MyListRow.tsx');
  assert.match(mylist, /className="mylist-row-link"[\s\S]{0,120}data-tv-skip=\{isTv \? '1' : undefined\}/);

  const mkEl = (tag: string, props: Record<string, any> = {}) => ({
    tagName: tag.toUpperCase(),
    tabIndex: props.tabIndex ?? 0,
    disabled: Boolean(props.disabled),
    type: props.type || '',
    focus: () => {},
    hasAttribute: (k: string) => k in (props.attrs || {}),
    getAttribute: (k: string) => (props.attrs || {})[k] ?? null,
  });

  // Passive containers must NEVER be considered focusable controls
  assert.equal(isFocusableControl(mkEl('nav') as any), false);
  assert.equal(isFocusableControl(mkEl('div') as any), false);
  assert.equal(isFocusableControl(mkEl('section') as any), false);
  assert.equal(isFocusableControl(mkEl('main') as any), false);
  assert.equal(isFocusableControl(mkEl('button', { disabled: true }) as any), false);
  assert.equal(isFocusableControl(mkEl('a') as any), false);
  assert.equal(isFocusableControl(mkEl('input', { type: 'hidden' }) as any), false);
  assert.equal(isFocusableControl(mkEl('button', { tabIndex: -1 }) as any), false);

  // Real interactive controls ARE focusable
  assert.equal(isFocusableControl(mkEl('button') as any), true);
  assert.equal(isFocusableControl(mkEl('a', { attrs: { href: '#/list' } }) as any), true);
  assert.equal(isFocusableControl(mkEl('input', { type: 'text' }) as any), true);
  assert.equal(isFocusableControl(mkEl('select') as any), true);
  assert.equal(isFocusableControl(mkEl('div', { attrs: { role: 'slider' }, tabIndex: 0 }) as any), true);

  // Detail TV actions use plain <button type="button"> (no motion whileTap synthetic pointer events on TV)
  const detail = read('src/pages/Detail.tsx');
  assert.match(detail, /isTv \? \(\s*<button type="button" className=\{`btn btn-glass btn-round/);
});

test('O8: resolveDetailTrailerKeys is deterministic and never shows a ghost button while seasonTrailers loads', () => {
  // Later season while seasonTrailers is still loading (undefined): must NOT show a ghost Trailer button
  assert.deepEqual(
    resolveDetailTrailerKeys({
      metaTrailers: ['abcdefghijk'],
      seasonTrailers: undefined,
      isSpin: false,
      laterSeason: true,
      failed: false,
    }),
    [],
  );
  // Later season with actual season trailer
  assert.deepEqual(
    resolveDetailTrailerKeys({
      metaTrailers: ['abcdefghijk'],
      seasonTrailers: ['lmnopqrstuv'],
      isSpin: false,
      laterSeason: true,
      failed: false,
    }),
    ['lmnopqrstuv'],
  );
  // Movie / Season 1 merges season, meta, and fallback trailers cleanly (deduped)
  assert.deepEqual(
    resolveDetailTrailerKeys({
      metaTrailers: [],
      seasonTrailers: undefined,
      fallbackTrailers: ['abcdefghijk', 'https://youtu.be/abcdefghijk', 'lmnopqrstuv'],
      isSpin: false,
      laterSeason: false,
      failed: false,
    }),
    ['abcdefghijk', 'lmnopqrstuv'],
  );
  // Failed scope hides trailer consistently
  assert.deepEqual(
    resolveDetailTrailerKeys({
      metaTrailers: ['abcdefghijk'],
      seasonTrailers: ['lmnopqrstuv'],
      isSpin: false,
      laterSeason: false,
      failed: true,
    }),
    [],
  );
});

test('TV player: fullscreen sizing and remote controls in both web player and NativePlayerActivity', () => {
  const player = read('src/pages/Player.tsx');
  assert.match(player, /useLayoutEffect\(/);
  assert.match(player, /setTvPlayerViewport\(true\)/);
  assert.match(player, /enterImmersive\(\{ el: wrap\.current, landscape: false \}\)/);
  assert.match(player, /data-tv-tracks="1"/);

  const css = read('src/styles.css');
  assert.match(css, /:root\.tv \.player\s*\{[\s\S]{0,140}width:\s*100%\s*!important;\s*height:\s*100%\s*!important;/);

  const nativePlayer = read('android/app/src/main/java/app/cinema/player/NativePlayerActivity.java');
  assert.match(nativePlayer, /FLAG_FULLSCREEN/);
  assert.match(nativePlayer, /LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES/);
  assert.match(nativePlayer, /AspectRatioFrameLayout\.RESIZE_MODE_FIT/);
  assert.match(nativePlayer, /VIDEO_SCALING_MODE_SCALE_TO_FIT/);
  assert.match(nativePlayer, /onConfigurationChanged\(/);
  assert.match(nativePlayer, /controlsVisible \? 250 : 1000/);
  assert.match(nativePlayer, /KEYCODE_ESCAPE/);
  assert.match(nativePlayer, /KEYCODE_MEDIA_FAST_FORWARD/);

  const mainActivity = read('android/app/src/main/java/app/cinema/player/MainActivity.java');
  assert.match(mainActivity, /getPropertyValue/);

  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /NativePlayerActivity[\s\S]{0,300}density/);
});

test('P1: TV trailer player is fullscreen, chromeless, remote-driven, and shared with Hero', () => {
  const tvVars = buildTrailerPlayerVars('he', true, 'https://example.com');
  assert.equal(tvVars.controls, 0);
  assert.equal(tvVars.disablekb, 1);
  assert.equal(tvVars.fs, 0);
  assert.equal(tvVars.iv_load_policy, 3);
  assert.equal(tvVars.modestbranding, 1);
  assert.equal(tvVars.rel, 0);
  assert.equal(tvVars.autoplay, 1);

  // Phone/desktop keep standard YouTube controls untouched
  const webVars = buildTrailerPlayerVars('he', false, 'https://example.com');
  assert.equal(webVars.controls, undefined);
  assert.equal(webVars.disablekb, undefined);
  assert.equal(webVars.autoplay, 1);

  // Remote key mapping
  assert.equal(resolveTrailerRemoteAction('Enter'), 'toggle-play');
  assert.equal(resolveTrailerRemoteAction(' '), 'toggle-play');
  assert.equal(resolveTrailerRemoteAction('MediaPlayPause'), 'toggle-play');
  assert.equal(resolveTrailerRemoteAction('ArrowLeft'), 'seek-back');
  assert.equal(resolveTrailerRemoteAction('MediaRewind'), 'seek-back');
  assert.equal(resolveTrailerRemoteAction('ArrowRight'), 'seek-fwd');
  assert.equal(resolveTrailerRemoteAction('MediaFastForward'), 'seek-fwd');
  assert.equal(resolveTrailerRemoteAction('Escape'), 'close');
  assert.equal(resolveTrailerRemoteAction('GoBack'), 'close');
  assert.equal(resolveTrailerRemoteAction('BrowserBack'), 'close');
  assert.equal(resolveTrailerRemoteAction('ArrowUp'), 'show-hud');
  assert.equal(resolveTrailerRemoteAction('ArrowDown'), 'show-hud');

  const modal = read('src/components/TrailerModal.tsx');
  assert.match(modal, /tv-trailer-modal/);
  assert.match(modal, /setTvPlayerViewport\(true\)/);
  assert.match(modal, /createPortal\(/);
  assert.match(modal, /iframe\.setAttribute\('tabindex', '-1'\)/);

  const hero = read('src/components/Hero.tsx');
  assert.match(hero, /<TrailerModal/);

  const tvnav = read('src/lib/tvnav.ts');
  assert.match(tvnav, /\.tv-trailer-modal/);

  const css = read('src/styles.css');
  assert.match(css, /:root\.tv \.modal\.tv-trailer-modal[\s\S]{0,160}padding:\s*0/);
  assert.match(css, /:root\.tv \.modal-frame\.tv-trailer-frame[\s\S]{0,160}width:\s*100%;\s*height:\s*100%/);
  assert.match(css, /:root\.tv \.tv-trailer-host iframe[\s\S]{0,120}pointer-events:\s*none/);
});

test('P2/P3/P4: web player transparent poster, error-panel TV focus ring, and post-player Detail focus restoration', () => {
  const player = read('src/pages/Player.tsx');
  assert.match(player, /export const BLANK_VIDEO_POSTER = 'data:image\/gif;base64,/);
  assert.match(player, /<video[\s\S]{0,120}poster=\{BLANK_VIDEO_POSTER\}/);
  assert.match(player, /const statusOpen =/);
  assert.match(player, /\.pl-status \.btn-primary:not\(\[disabled\]\), \.pl-status button:not\(\[disabled\]\)/);
  assert.match(player, /restoreTvFocus\(null/);

  assert.ok((ACTIVE_OVERLAY_SELECTORS as readonly string[]).includes('.pl-status'), '.pl-status must be trapped as an overlay on TV');

  const router = read('src/router.ts');
  assert.match(router, /dispatchEvent\(new CustomEvent\('ac-route'\)\)/);

  const tvnav = read('src/lib/tvnav.ts');
  assert.match(tvnav, /addEventListener\('ac-route'/);
  assert.match(tvnav, /!hash\.startsWith\('#\/title\/'\)/);

  const css = read('src/styles.css');
  assert.match(css, /:root\.tv \.player \.pl-status \.btn:focus[\s\S]{0,180}outline:\s*4px solid #fff/);
  assert.match(css, /:root\.tv \.detail-actions \.btn:focus[\s\S]{0,180}outline:\s*4px solid #fff/);
});

test('P5: side rail is reachable with the arrow toward its side on every page in both RTL and LTR', () => {
  assert.equal(railDirection('rtl'), 'right');
  assert.equal(railDirection('ltr'), 'left');

  const mkRect = (left: number, top: number, width: number, height: number) => ({
    left, top, width, height, right: left + width, bottom: top + height,
  });

  // RTL layout (1600x900): rail on RIGHT (x = 1486..1554), Detail actions on x = 1012..1412
  const rtlRail = [
    { el: 'rail-home', r: mkRect(1486, 120, 68, 68), inRail: true, active: false },
    { el: 'rail-movies', r: mkRect(1486, 280, 68, 68), inRail: true, active: true },
    { el: 'rail-list', r: mkRect(1486, 500, 68, 68), inRail: true, active: false },
    { el: 'rail-settings', r: mkRect(1486, 580, 68, 68), inRail: true, active: false },
  ];
  const rtlPlay = mkRect(1012, 510, 400, 58);
  const rtlRateDislike = mkRect(1354, 700, 58, 58);
  const rtlRateLike = mkRect(1286, 700, 58, 58);
  const rtlRateLove = mkRect(1218, 700, 58, 58);
  const rtlPageCands = [
    { el: 'play', r: rtlPlay, inRail: false },
    { el: 'rate-dislike', r: rtlRateDislike, inRail: false },
    { el: 'rate-like', r: rtlRateLike, inRail: false },
    { el: 'rate-love', r: rtlRateLove, inRail: false },
    ...rtlRail,
  ];

  // RTL: pressing RIGHT from Play enters the rail (nearest vertically = rail-list)
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'rtl', curRect: rtlPlay, inRail: false,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    'rail-list',
  );
  // RTL: pressing LEFT from Play stays put (nothing to the left on same row)
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'rtl', curRect: rtlPlay, inRail: false,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    null,
  );
  // RTL: rate group steps right across siblings first (love -> like -> dislike -> rail)
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'rtl', curRect: rtlRateLove, inRail: false,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    'rate-like',
  );
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'rtl', curRect: rtlRateDislike, inRail: false,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    'rail-settings',
  );
  // RTL: pressing LEFT from rail returns to page content; pressing RIGHT stays in rail
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'rtl', curRect: rtlRail[2].r, inRail: true,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    'play',
  );
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'rtl', curRect: rtlRail[2].r, inRail: true,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900,
    }),
    null,
  );

  // LTR layout (1600x900): rail on LEFT (x = 46..114), Detail actions on x = 188..588
  const ltrRail = [
    { el: 'rail-home', r: mkRect(46, 120, 68, 68), inRail: true, active: false },
    { el: 'rail-list', r: mkRect(46, 500, 68, 68), inRail: true, active: false },
  ];
  const ltrPlay = mkRect(188, 510, 400, 58);
  const ltrRateDislike = mkRect(188, 700, 58, 58);
  const ltrRateLike = mkRect(256, 700, 58, 58);
  const ltrPageCands = [
    { el: 'play', r: ltrPlay, inRail: false },
    { el: 'rate-dislike', r: ltrRateDislike, inRail: false },
    { el: 'rate-like', r: ltrRateLike, inRail: false },
    ...ltrRail,
  ];
  // LTR: pressing LEFT from Play enters rail; from rate-like steps to rate-dislike first, then rail
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'ltr', curRect: ltrPlay, inRail: false,
      candidates: ltrPageCands, railCandidates: ltrRail, viewportHeight: 900,
    }),
    'rail-list',
  );
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'ltr', curRect: ltrRateLike, inRail: false,
      candidates: ltrPageCands, railCandidates: ltrRail, viewportHeight: 900,
    }),
    'rate-dislike',
  );
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'ltr', curRect: ltrRateDislike, inRail: false,
      candidates: ltrPageCands, railCandidates: ltrRail, viewportHeight: 900,
    }),
    'rail-list',
  );
  // LTR: pressing RIGHT from rail returns to page; pressing LEFT stays in rail
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'ltr', curRect: ltrRail[1].r, inRail: true,
      candidates: ltrPageCands, railCandidates: ltrRail, viewportHeight: 900,
    }),
    'play',
  );
  assert.equal(
    pickHorizontalCandidate({
      dir: 'left', docDir: 'ltr', curRect: ltrRail[1].r, inRail: true,
      candidates: ltrPageCands, railCandidates: ltrRail, viewportHeight: 900,
    }),
    null,
  );

  // Overlay trap: allowRail=false never escapes into the rail
  assert.equal(
    pickHorizontalCandidate({
      dir: 'right', docDir: 'rtl', curRect: rtlPlay, inRail: false,
      candidates: rtlPageCands, railCandidates: rtlRail, viewportHeight: 900, allowRail: false,
    }),
    null,
  );
  assert.equal(pickRailTarget(null, rtlRail), 'rail-movies');
});

test('T1: TV trailer player never enters a destroy/reload loop on time ticks or re-renders', () => {
  // Valid Android/Web origins are forwarded; opaque/non-HTTP origins are dropped
  assert.equal(buildTrailerPlayerVars('he', true, 'https://localhost').origin, 'https://localhost');
  assert.equal(buildTrailerPlayerVars('he', true, 'https://pinkel-kinkel.github.io').origin, 'https://pinkel-kinkel.github.io');
  assert.equal(buildTrailerPlayerVars('he', true, 'http://127.0.0.1:7171').origin, 'http://127.0.0.1:7171');
  assert.equal(buildTrailerPlayerVars('he', true, '').origin, undefined);
  assert.equal(buildTrailerPlayerVars('he', true, 'null').origin, undefined);
  assert.equal(buildTrailerPlayerVars('he', true, 'file://').origin, undefined);
  assert.equal(buildTrailerPlayerVars('he', true, 'capacitor://localhost').origin, undefined);

  // ytPlayer backgroundTrailerUrl also guards against opaque/non-HTTP location.origin
  const g = globalThis as any;
  const prevLoc = g.location;
  try {
    g.location = { origin: 'https://pinkel-kinkel.github.io' };
    assert.match(backgroundTrailerUrl('abcdefghijk'), /origin=https%3A%2F%2Fpinkel-kinkel\.github\.io/);
    g.location = { origin: 'null' };
    assert.doesNotMatch(backgroundTrailerUrl('abcdefghijk'), /origin=/);
    g.location = { origin: 'file://' };
    assert.doesNotMatch(backgroundTrailerUrl('abcdefghijk'), /origin=/);
  } finally {
    if (prevLoc === undefined) delete g.location; else g.location = prevLoc;
  }

  // Time polling returns the exact same reference when time is unchanged or non-finite (zero idle re-renders)
  const t0 = { cur: 0, dur: 0 };
  assert.equal(nextTrailerTimeState(t0, 0, 0), t0);
  assert.equal(nextTrailerTimeState(t0, Number.NaN, 120), t0);
  const t1 = nextTrailerTimeState(t0, 1.5, 120);
  assert.notEqual(t1, t0);
  assert.deepEqual(t1, { cur: 1.5, dur: 120 });
  assert.equal(nextTrailerTimeState(t1, 1.5, 120), t1);

  // Android TV DPAD_CENTER ('Select') also toggles play/pause
  assert.equal(resolveTrailerRemoteAction('Select'), 'toggle-play');

  // Regression guard: TrailerModal player lifecycle effect MUST depend ONLY on [candidates, lang, isTv]
  // (never on `t` from useT(), `showHud`, or any per-render callback/state that causes a destroy/reload loop)
  const modal = read('src/components/TrailerModal.tsx');
  const playerEffectStart = modal.indexOf('new api.Player(');
  assert.ok(playerEffectStart > 0);
  const afterPlayer = modal.slice(playerEffectStart);
  const playerDepsMatch = afterPlayer.match(/\}\s*,\s*\[([^\]]+)\]\s*\);/);
  assert.ok(playerDepsMatch, 'Could not locate TrailerModal player useEffect dependency array');
  assert.equal(playerDepsMatch[1].replace(/\s+/g, ''), 'candidates,lang,isTv');
  assert.match(modal, /tFor\(lang,\s*'trailer'\)/);
  assert.match(modal, /nextTrailerTimeState\(prev,\s*cur,\s*dur\)/);

  // Keyboard & focus effect MUST depend ONLY on [isTv] so time ticks never re-run focus restore
  const keyEffectStart = modal.indexOf("window.addEventListener('keydown', onKey, true)");
  assert.ok(keyEffectStart > 0);
  const keyDepsMatch = modal.slice(keyEffectStart).match(/\}\s*,\s*\[([^\]]+)\]\s*\);/);
  assert.ok(keyDepsMatch, 'Could not locate TrailerModal key/focus useEffect dependency array');
  assert.equal(keyDepsMatch[1].replace(/\s+/g, ''), 'isTv');

  // useT() itself must return a stable translator function per language (not a fresh closure per render)
  const i18n = read('src/i18n.ts');
  assert.match(i18n, /const translators:\s*Record<Lang,\s*\(k:\s*TKey\)\s*=>\s*string>/);
  assert.match(i18n, /export function useT\(\)\s*\{[\s\S]{0,100}return translators\[lang\];/);
});
