import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('phone player i18n keys exist in both Hebrew and English dictionaries', () => {
  const src = read('src/i18n.ts');
  const heBlock = src.slice(src.indexOf('const he = {'), src.indexOf('type Dict = typeof he;'));
  const enBlock = src.slice(src.indexOf('const en: Dict = {'), src.indexOf('const dicts:'));
  assert.ok(heBlock.length > 100 && enBlock.length > 100);

  const keys = [
    'subsAndAudio', 'pause', 'episodes', 'nextEpisode', 'speed', 'showMore',
    'quality', 'engineStats', 'watchTogether', 'fillScreen', 'fitScreen', 'fullscreen',
  ];
  for (const k of keys) {
    const heMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(heBlock);
    const enMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(enBlock);
    assert.ok(heMatch && heMatch[1].trim().length > 0, `missing he key: ${k}`);
    assert.ok(enMatch && enMatch[1].trim().length > 0, `missing en key: ${k}`);
    assert.match(heMatch[1], /[\u0590-\u05FF]/, `he key ${k} should contain Hebrew text`);
  }
});

test('Player.tsx implements phone center overlay, seek row, labeled bottom row, More menu, and double-tap seek while preserving desktop/TV', () => {
  const src = read('src/pages/Player.tsx');

  // Phone detection helper excludes TV and desktop while covering phone portrait & landscape
  assert.match(src, /export function isPhonePlayer\(/);
  assert.match(src, /if \(tv\) return false;/);
  assert.match(src, /className=\{`player\$\{phoneUi \? ' pl-phone' : ''\}/);

  // Center overlay with -10 | play/pause | +10
  const centerStart = src.indexOf('<div className="pl-center-controls">');
  assert.ok(centerStart > 0, 'missing .pl-center-controls overlay');
  const centerBlock = src.slice(centerStart, centerStart + 900);
  assert.match(centerBlock, /seekBy\(-10\)/);
  assert.match(centerBlock, /pl-center-play/);
  assert.match(centerBlock, /togglePlay/);
  assert.match(centerBlock, /seekBy\(10\)/);

  // Phone bottom bar: seek row + labeled action row (no play / -10 / +10) + fullscreen at end
  const phoneRowStart = src.indexOf('<div className="pl-seek-row">');
  const desktopRowStart = src.indexOf('<div className="pl-controls">');
  assert.ok(phoneRowStart > 0 && desktopRowStart > phoneRowStart, 'phone bottom branch must precede desktop/TV .pl-controls');
  const phoneBottom = src.slice(phoneRowStart, desktopRowStart);

  assert.match(phoneBottom, /<TimeDisplay mode="current"/);
  assert.match(phoneBottom, /<ProgressBar /);
  assert.match(phoneBottom, /className="pl-time pl-time-dur"/);
  assert.match(phoneBottom, /className="pl-phone-row"/);
  assert.match(phoneBottom, /data-menu-btn[^>]*onClick=\{\(\) => setMenu\(menu === 'episodes'/);
  assert.match(phoneBottom, /onClick=\{goNext\}[\s\S]{0,80}t\('nextEpisode'\)/);
  assert.match(phoneBottom, /data-menu-btn[^>]*onClick=\{\(\) => setMenu\(menu === 'subs'[\s\S]{0,120}t\('subsAndAudio'\)/);
  assert.match(phoneBottom, /data-menu-btn[^>]*onClick=\{\(\) => setMenu\(menu === 'speed'[\s\S]{0,120}t\('speed'\)/);
  assert.match(phoneBottom, /data-menu-btn[^>]*onClick=\{\(\) => setMenu\(moreMenuOpen \? null : 'more'\)[\s\S]{0,120}t\('showMore'\)/);
  assert.match(phoneBottom, /className="icon-btn pl-phone-fs"[^>]*onClick=\{toggleFs\}/);
  assert.doesNotMatch(phoneBottom, /seekBy\(/, 'phone bottom row must not contain -10/+10 seek buttons');
  assert.doesNotMatch(phoneBottom, /togglePlay/, 'phone bottom row must not contain play/pause button');

  // More menu exposes Quality, Fill/Fit, Watch together, and Engine stats
  const moreStart = src.indexOf("{menu === 'more' && (");
  assert.ok(moreStart > 0, 'missing More menu panel');
  const moreBlock = src.slice(moreStart, moreStart + 1800);
  assert.match(moreBlock, /setMenu\('quality'\)/);
  assert.match(moreBlock, /setFill\(\(f\) => !f\)/);
  assert.match(moreBlock, /setMenu\('party'\)/);
  assert.match(moreBlock, /setMenu\('engine'\)/);

  // Double-tap left/right = -10/+10 with zone match & propagation guard
  assert.match(src, /const zone: 'left' \| 'center' \| 'right' = third < 0\.35 \? 'left' : third > 0\.65 \? 'right' : 'center';/);
  assert.match(src, /if \(now - prev\.at < 300 && prev\.zone === zone\)/);
  assert.match(src, /seekBy\(zone === 'left' \? -10 : 10\)/);
});

test('styles.css styles phone player with 56-72px center targets, >=44px labeled buttons, >=13px time, RTL logical properties, and TV/desktop isolation', () => {
  const css = read('src/styles.css');
  const start = css.indexOf('/* ---------- phone player controls ---------- */');
  const end = css.indexOf('/* ---------- profiles ---------- */');
  assert.ok(start > 0 && end > start, 'phone player controls CSS section missing');
  const block = css.slice(start, end);

  // Scoped away from TV and desktop via :root:not(.tv) .player.pl-phone
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-center-controls/);
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-center-btn\s*\{[^}]*width:\s*58px;\s*height:\s*58px;/);
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-center-play\s*\{[^}]*width:\s*72px;\s*height:\s*72px;/);
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-seek-row \.pl-time\s*\{[^}]*font-size:\s*13\.5px;/);
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-phone-btn\s*\{[^}]*min-height:\s*44px;/);
  assert.match(block, /:root:not\(\.tv\) \.player\.pl-phone \.pl-phone-fs\s*\{[^}]*width:\s*44px;\s*height:\s*44px;[^}]*margin-inline-start:\s*auto;/);

  // Uses logical properties for RTL correctness
  assert.match(block, /inset-inline-end:/);
  assert.match(block, /inset-inline-start:/);
  assert.match(block, /padding-inline:/);
  assert.match(block, /margin-inline-start:/);
});
