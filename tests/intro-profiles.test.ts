import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('splash-figure.png asset exists and index.html sets an inline black background', () => {
  assert.ok(existsSync(resolve(root, 'public/splash-figure.png')), 'public/splash-figure.png must exist');
  const html = read('index.html');
  assert.match(html, /background:\s*#000/i, 'index.html should set inline black background to avoid white flash');
});

test('intro i18n and profile gate keys exist in both Hebrew and English dictionaries', () => {
  const src = read('src/i18n.ts');
  const heBlock = src.slice(src.indexOf('const he = {'), src.indexOf('type Dict = typeof he;'));
  const enBlock = src.slice(src.indexOf('const en: Dict = {'), src.indexOf('const dicts:'));
  assert.ok(heBlock.length > 100 && enBlock.length > 100);

  const keys = ['whoIsWatching', 'manageProfiles', 'addProfile', 'skipIntro', 'askEveryLaunch', 'profileColor', 'profileActive'];
  for (const k of keys) {
    const heMatch = new RegExp(`\\b${k}:\\s*(['"])((?:\\\\.|(?!\\1).)+)\\1`).exec(heBlock);
    const enMatch = new RegExp(`\\b${k}:\\s*(['"])((?:\\\\.|(?!\\1).)+)\\1`).exec(enBlock);
    assert.ok(heMatch && heMatch[2].trim().length > 0, `missing he key: ${k}`);
    assert.ok(enMatch && enMatch[2].trim().length > 0, `missing en key: ${k}`);
    assert.match(heMatch[2], /[\u0590-\u05FF]/, `he key ${k} should contain Hebrew text`);
  }
});

test('IntroSplash draws the vector A ident, ABSOLUTE CINEMA wordmark, <=2.5s cap, skip, and once-per-launch storage', () => {
  const src = read('src/components/IntroSplash.tsx');

  // All vector: the A drawn by a line of light, no raster image with a box behind it
  assert.match(src, /className="intro-a-line"/);
  assert.match(src, /className="intro-a-fill"/);
  assert.doesNotMatch(src, /splash-figure\.png/);
  assert.match(src, /ABSOLUTE CINEMA/);
  assert.match(src, /import '\.\/intro\.css';/);

  // Timing constraints: ~2.2s total, hard ceiling <= 5000ms (a slow network)
  const exitMatch = /export const INTRO_EXIT_START_MS = (\d+);/.exec(src);
  const fadeMatch = /export const INTRO_FADE_MS = (\d+);/.exec(src);
  const maxMatch = /export const INTRO_MAX_MS = (\d+);/.exec(src);
  assert.ok(exitMatch && fadeMatch && maxMatch);
  const totalMs = Number(exitMatch[1]) + Number(fadeMatch[1]);
  assert.ok(totalMs >= 1900 && totalMs <= 2400, `expected ~2.2s total intro, got ${totalMs}ms`);
  assert.ok(Number(maxMatch[1]) <= 5000, `hard ceiling must be <= 5000ms, got ${maxMatch[1]}ms`);

  // Once per launch via sessionStorage, skipping direct deep-links
  assert.match(src, /sessionStorage\.getItem\(INTRO_SEEN_KEY\)/);
  assert.match(src, /sessionStorage\.setItem\(INTRO_SEEN_KEY,\s*'1'\)/);
  assert.match(src, /head === 'pair'/);
  assert.match(src, /head === 'watch'/);

  // Skip via tap/click and keyboard/TV OK keys
  assert.match(src, /onClick=\{\(\) => beginExit\(true\)\}/);
  assert.match(src, /key === 'Enter'/);
  assert.match(src, /key === 'Escape'/);
  assert.match(src, /key === 'Select'/);

  // Respects prefers-reduced-motion and app reduceMotion
  assert.match(src, /prefers-reduced-motion: reduce/);
  assert.match(src, /reduced = false/);
});

test('intro.css draws, ignites and flies through the A with transform/opacity only, and honors reduced motion', () => {
  const css = read('src/components/intro.css');
  assert.match(css, /@keyframes intro-draw/);
  assert.match(css, /@keyframes intro-ignite/);
  assert.match(css, /@keyframes intro-fly/);
  // Smooth on Android TV: no blur/filter/backdrop-filter in intro.css
  assert.ok(!/backdrop-filter\s*:/.test(css), 'intro.css should avoid heavy backdrop-filter');
  assert.ok(!/filter\s*:\s*blur/.test(css), 'intro.css should avoid heavy blur filters');
  // Reduced motion static fade support
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.intro-overlay\.reduced/);
});

test('ProfilePicker uses Google-account device profiles, legacy sub-profile cleanup, ask-every-launch, session memory, and TV D-pad focus', () => {
  const src = read('src/components/Profiles.tsx');

  assert.match(src, /import '\.\/profileGate\.css';/);
  assert.match(src, /from '\.\.\/store'/);
  assert.match(src, /useDeviceProfiles/);
  assert.match(src, /switchDeviceProfile/);
  assert.match(src, /removeDeviceProfile/);
  assert.match(src, /switchProfile/);
  assert.match(src, /removeProfile/);
  // Local profile creation is removed: profiles are Google accounts
  assert.doesNotMatch(src, /\baddProfile\s*\(/);
  assert.doesNotMatch(src, /import[^;]*\baddProfile\b/);
  assert.doesNotMatch(src, /\bupdateProfile\b/);

  // Keeps all existing exports intact for Nav, Settings, MobileTabs, App
  assert.match(src, /export function Avatar\b/);
  assert.match(src, /export function ProfilePicker\b/);
  assert.match(src, /export function ProfileMenu\b/);
  assert.match(src, /export function AddProfileDialog\b/);
  assert.match(src, /export function useActiveProfileDisplay\b/);
  assert.match(src, /export function useTotalProfileCount\b/);
  assert.match(src, /export function shouldShowProfileGate\b/);

  // Session choice memory + ask every launch setting
  assert.match(src, /PROFILE_CHOSEN_KEY = 'ac-profile-chosen'/);
  assert.match(src, /ASK_PROFILE_LAUNCH_KEY = 'ac-ask-profile-launch'/);
  assert.match(src, /t\('whoIsWatching'\)/);
  assert.match(src, /t\('addProfile'\)/);
  assert.match(src, /t\('manageProfiles'\)/);
  assert.match(src, /t\('askEveryLaunch'\)/);

  // TV D-pad focus management and Escape/Back handling
  assert.match(src, /autoFocus = true/);
  assert.match(src, /target\.focus\(\{ preventScroll: true \}\)/);
  assert.match(src, /e\.key !== 'Escape'/);
});

test('profileGate.css uses Absolute Cinema warm dark gradient, 2-col phone layout, and TV focus rings', () => {
  const css = read('src/components/profileGate.css');

  assert.match(css, /\.pg-screen\b/);
  assert.match(css, /radial-gradient\(/);
  assert.ok(!css.includes('#e50914'), 'profileGate.css should use Absolute Cinema warm colors, not Netflix red');

  // Phone 2-column grid isolated from TV
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(css, /:root:not\(\.tv\) \.pg-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

  // TV focus styles
  assert.match(css, /:root\.tv \.pg-tile:focus\b/);
  assert.match(css, /:root\.tv \.pg-manage-btn:focus\b/);
});

test('main.tsx and App.tsx wire IntroSplash once at launch and ProfilePicker gate right after', () => {
  const main = read('src/main.tsx');
  const app = read('src/App.tsx');

  assert.match(main, /import \{ IntroSplash, shouldPlayIntro \} from '\.\/components\/IntroSplash';/);
  assert.match(main, /<IntroSplash\b/);
  assert.match(main, /<App introActive=\{showIntro\} \/>/);

  assert.match(app, /shouldShowProfileGate\(\{ profileCount, picked, askEveryLaunch, head \}\)/);
  assert.match(app, /<ProfilePicker autoFocus=\{!introActive\}/);
});
