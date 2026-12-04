import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('phone UI i18n keys exist in both Hebrew and English dictionaries', () => {
  const src = read('src/i18n.ts');
  const heBlock = src.slice(src.indexOf('const he = {'), src.indexOf('type Dict = typeof he;'));
  const enBlock = src.slice(src.indexOf('const en: Dict = {'), src.indexOf('const dicts:'));
  assert.ok(heBlock.length > 100 && enBlock.length > 100);

  const keys = ['movieSingle', 'seriesSingle', 'discoverTab', 'clearCategory', 'notOutYet', 'openDetails'];
  for (const k of keys) {
    const heMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(heBlock);
    const enMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(enBlock);
    assert.ok(heMatch && heMatch[1].trim().length > 0, `missing he key: ${k}`);
    assert.ok(enMatch && enMatch[1].trim().length > 0, `missing en key: ${k}`);
    assert.match(heMatch[1], /[\u0590-\u05FF]/, `he key ${k} should contain Hebrew text`);
  }
});

test('MobileTabs defines phone categories, route helpers, and floating 4-tab bar with avatar & search focus', () => {
  const src = read('src/components/MobileTabs.tsx');

  // Breakpoint + TV guard
  assert.match(src, /export const PHONE_MAX_WIDTH = 760;/);
  assert.match(src, /classList\.contains\('tv'\)\s*\|\|\s*isTV\(\)/);

  // Category chips link to existing routes
  for (const route of ['/movies', '/series', '/anime', '/list', '/search']) {
    assert.ok(src.includes(`href: '${route}'`), `category chip missing route ${route}`);
  }

  // Floating bottom tabs: home, search (focus=1 + FOCUS_SEARCH_EVENT), diary, settings (avatar)
  assert.match(src, /href="#\/"/);
  assert.match(src, /href="#\/search\?focus=1"/);
  assert.match(src, /navigate\('\/search\?focus=1'\)/);
  assert.match(src, /dispatchEvent\(new CustomEvent\(FOCUS_SEARCH_EVENT\)\)/);
  assert.match(src, /href="#\/diary"/);
  assert.match(src, /href="#\/settings"/);
  assert.match(src, /<Avatar profile=\{profile\}/);

  // Absolute Cinema mark uses warm brand gradients, never Netflix red
  assert.match(src, /export function BrandMarkSvg/);
  assert.ok(!src.includes('#e50914'), 'should not hardcode Netflix red in MobileTabs');
});

test('App hides MobileTabs and MobileCategoryChips inside Player and ProfilePicker', () => {
  const src = read('src/App.tsx');
  const watchIdx = src.indexOf("if (head === 'watch')");
  const torrentPlayIdx = src.indexOf("if (head === 'torrent-play')");
  const profilesIdx = src.indexOf("if (head === 'profiles')");
  const mobileTabsIdx = src.indexOf('<MobileTabs path={path} />');
  const chipsIdx = src.indexOf('<MobileCategoryChips path={path} />');

  assert.ok(watchIdx > 0 && torrentPlayIdx > 0 && profilesIdx > 0);
  assert.ok(mobileTabsIdx > watchIdx && mobileTabsIdx > torrentPlayIdx && mobileTabsIdx > profilesIdx);
  assert.ok(chipsIdx > watchIdx && chipsIdx > torrentPlayIdx && chipsIdx > profilesIdx);
  assert.match(src, /<Search initial=\{query\.get\('q'\) \|\| ''\} autoFocus=\{query\.get\('focus'\) === '1'\} \/>/);
  assert.match(src, /has-phone-chips/);
});

test('Nav shows only the bare A mark (no app name) and a route title on the phone', () => {
  const src = read('src/components/Nav.tsx');
  assert.match(src, /export const brandOf/);
  assert.match(src, /className="mark mark-a"/);
  assert.doesNotMatch(src, /className=\{`word /);
  assert.match(src, /<BrandMarkSvg bare \/>/);
  assert.match(src, /className="nav-phone-title"/);
  assert.match(src, /hideBackOnPhone \? ' hide-phone' : ''/);
  assert.match(src, /offsetParent !== null/);
  assert.ok(!src.includes('className="tabbar"'), 'legacy tabbar should be replaced by MobileTabs');
});

test('Hero renders poster-ratio phone card with logo, genre dots, full-width Play and My List', () => {
  const src = read('src/components/Hero.tsx');
  assert.match(src, /const isPhone = usePhoneLayout\(\);/);
  assert.match(src, /if \(isPhone\)/);
  assert.match(src, /className="hero-phone-card"/);
  assert.match(src, /className="hero-phone-logo"/);
  assert.match(src, /className="hero-phone-tags"/);
  assert.match(src, /className="hero-phone-sep"/);
  assert.match(src, /className="btn btn-primary hero-phone-btn"/);
  assert.match(src, /toggleMyList\(heroItem\)/);
  assert.match(src, /inList \? t\('inList'\) : t\('myList'\)/);
  // Hebrew logo rule stays enforced via selectDisplayLogo
  assert.match(src, /const logoUrl = selectDisplayLogo\(/);
  // Desktop Hero path remains intact below the phone branch
  assert.match(src, /className="hero-content"/);
});

test('Search renders mobile inline search input and focuses it on phone only', () => {
  const src = read('src/pages/Search.tsx');
  assert.match(src, /className="mobile-search-box"/);
  assert.match(src, /className="mobile-search-input"/);
  assert.match(src, /FOCUS_SEARCH_EVENT/);
  assert.match(src, /\(max-width: 760px\)/);
  assert.match(src, /classList\.contains\('tv'\)/);
});

test('styles.css scopes phone shell to <= 760px non-TV with safe areas and preserves Settings brand preview', () => {
  const css = read('src/styles.css');

  // Phone-only elements hidden on desktop & TV by default
  assert.match(
    css,
    /\.mark-phone,\s*\.nav-phone-title,\s*\.phone-chips,\s*\.mobile-tabs-wrap,\s*\.mobile-search-box,\s*\.hero-phone\s*\{\s*display:\s*none;\s*\}/,
  );

  // Scoped phone shell block exists and isolates TV
  const shellIdx = css.indexOf('/* ---------- Phone shell');
  assert.ok(shellIdx > 0, 'Phone shell CSS section missing');
  const shell = css.slice(shellIdx);

  assert.match(shell, /@media \(max-width: 760px\)/);
  assert.match(shell, /:root:not\(\.tv\) \.nav \.nav-logo \.word/);
  assert.match(shell, /:root:not\(\.tv\) \.nav-search/);
  assert.match(shell, /:root:not\(\.tv\) \.phone-chips/);
  assert.match(shell, /:root:not\(\.tv\) \.hero-phone-card/);
  assert.match(shell, /:root:not\(\.tv\) \.mobile-tabs-wrap/);
  assert.match(shell, /:root:not\(\.tv\) \.mobile-tabs/);
  assert.match(shell, /backdrop-filter:/);
  assert.match(shell, /env\(safe-area-inset-top/);
  assert.match(shell, /env\(safe-area-inset-bottom/);
  assert.match(shell, /:root:not\(\.tv\) \.app\.has-phone-chips \.rows\.spotlight-off-rows/);
  assert.match(shell, /:root:not\(\.tv\) \.detail \.detail-body/);
  assert.match(shell, /\[dir='ltr'\] \.hero-phone-dot \.dot-fill/);
  // Must not break Settings branding preview by hiding .nav-logo .word globally
  assert.ok(!/:root:not\(\.tv\)\s+\.nav-logo\s+\.word/.test(shell), '.word hide must be scoped under .nav');
});
