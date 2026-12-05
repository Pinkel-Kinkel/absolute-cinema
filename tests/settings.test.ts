import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { mergeSettingsLedger } from '../src/api/accountSyncCore.ts';
import type { Settings } from '../src/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Loads pure exports from src/pages/settings/groups.tsx via TypeScript transpilation (no DOM needed). */
async function loadSettingsGroupsModule() {
  const srcPath = path.join(ROOT, 'src/pages/settings/groups.tsx');
  const raw = fs.readFileSync(srcPath, 'utf8');
  const { outputText } = ts.transpileModule(raw, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

test('SETTINGS_GROUPS defines all 9 clear groups and resolves canonical & legacy URL slugs', async () => {
  const mod = await loadSettingsGroupsModule();
  const ids = mod.SETTINGS_GROUPS.map((g: any) => g.id);
  assert.deepEqual(ids, [
    'account',
    'profiles',
    'display',
    'playback',
    'subtitles',
    'sources',
    'data',
    'shortcuts',
    'about',
  ]);

  assert.equal(mod.resolveSettingsGroup('account'), 'account');
  assert.equal(mod.resolveSettingsGroup('SOURCES'), 'sources');
  assert.equal(mod.resolveSettingsGroup('  subtitles  '), 'subtitles');
  // Legacy tab names map cleanly to the new merged groups
  assert.equal(mod.resolveSettingsGroup('stremio'), 'account');
  assert.equal(mod.resolveSettingsGroup('home'), 'display');
  assert.equal(mod.resolveSettingsGroup('language'), 'display');
  assert.equal(mod.resolveSettingsGroup('brand'), 'display');
  assert.equal(mod.resolveSettingsGroup('addons'), 'sources');
  assert.equal(mod.resolveSettingsGroup('services'), 'sources');
  assert.equal(mod.resolveSettingsGroup('import'), 'data');
  assert.equal(mod.resolveSettingsGroup(''), null);
  assert.equal(mod.resolveSettingsGroup('nonexistent'), null);
});

test('getActiveSettingsGroup shows iOS index on phone and defaults to account on PC/TV', async () => {
  const mod = await loadSettingsGroupsModule();
  assert.equal(mod.getActiveSettingsGroup(undefined, true), null);
  assert.equal(mod.getActiveSettingsGroup('', true), null);
  assert.equal(mod.getActiveSettingsGroup('unknown', true), null);
  assert.equal(mod.getActiveSettingsGroup('sources', true), 'sources');

  assert.equal(mod.getActiveSettingsGroup(undefined, false), 'account');
  assert.equal(mod.getActiveSettingsGroup('unknown', false), 'account');
  assert.equal(mod.getActiveSettingsGroup('playback', false), 'playback');
});

test('isExtraSourcesEnabled is on by default for everyone and respects explicit toggles', async () => {
  const mod = await loadSettingsGroupsModule();
  assert.equal(mod.isExtraSourcesEnabled({ rdKey: '' }), true);
  assert.equal(mod.isExtraSourcesEnabled({ rdKey: '   ' }), true);
  assert.equal(mod.isExtraSourcesEnabled({}), true);
  assert.equal(mod.isExtraSourcesEnabled({ rdKey: 'RD_TOKEN_123' }), true);
  assert.equal(mod.isExtraSourcesEnabled({ rdKey: 'RD_TOKEN_123', extraSources: false }), false);
  assert.equal(mod.isExtraSourcesEnabled({ rdKey: '', extraSources: true }), true);

  // Also verify settings.extraSources syncs cleanly across devices via mergeSettingsLedger
  const defaults = { lang: 'he', tmdbKey: '', omdbKey: '', mdblistKey: '', addons: [] } as unknown as Settings;
  const merged = mergeSettingsLedger(
    { settings: { ...defaults }, fieldTimes: {} },
    { settings: { ...defaults, rdKey: 'RD_KEY', extraSources: false }, fieldTimes: { rdKey: 2000, extraSources: 2000 } },
    defaults,
    { initialMerge: true },
  );
  assert.equal(merged.settings.extraSources, false);
  assert.equal(merged.settings.rdKey, 'RD_KEY');
});

test('stepSliderValue rounds cleanly and clamps to bounds', async () => {
  const mod = await loadSettingsGroupsModule();
  assert.equal(mod.stepSliderValue(0.7, 1, 0.7, 1.6, 0.05), 0.75);
  assert.equal(mod.stepSliderValue(1.55, 2, 0.7, 1.6, 0.05), 1.6);
  assert.equal(mod.stepSliderValue(0.75, -5, 0.7, 1.6, 0.05), 0.7);
  assert.equal(mod.stepSliderValue(8, 1, 2, 30, 2), 10);
  assert.equal(mod.stepSliderValue(2, -1, 2, 30, 2), 2);
});

test('resolveBackAction and input guards handle TV D-pad Back, modals, and phone subpages', async () => {
  const mod = await loadSettingsGroupsModule();
  // Modal always wins
  assert.equal(mod.resolveBackAction({ modalOpen: true, isTv: true, isPhone: false, inContent: true, hasGroup: true }), 'close-modal');
  assert.equal(mod.resolveBackAction({ modalOpen: true, isTv: false, isPhone: true, inContent: true, hasGroup: true }), 'close-modal');
  // TV Back returns focus from content to sidebar; from sidebar it leaves Settings
  assert.equal(mod.resolveBackAction({ modalOpen: false, isTv: true, isPhone: false, inContent: true, hasGroup: true }), 'focus-sidebar');
  assert.equal(mod.resolveBackAction({ modalOpen: false, isTv: true, isPhone: false, inContent: false, hasGroup: true }), 'leave');
  // Phone subpage returns to group index; at index it leaves Settings
  assert.equal(mod.resolveBackAction({ modalOpen: false, isTv: false, isPhone: true, inContent: true, hasGroup: true }), 'phone-index');
  assert.equal(mod.resolveBackAction({ modalOpen: false, isTv: false, isPhone: true, inContent: false, hasGroup: false }), 'leave');
  // Desktop leaves
  assert.equal(mod.resolveBackAction({ modalOpen: false, isTv: false, isPhone: false, inContent: true, hasGroup: true }), 'leave');

  assert.equal(mod.isBackKey('Escape'), true);
  assert.equal(mod.isBackKey('Backspace'), true);
  assert.equal(mod.isBackKey('GoBack'), true);
  assert.equal(mod.isBackKey('BrowserBack'), true);
  assert.equal(mod.isBackKey('Enter'), false);

  assert.equal(mod.isTextInputElement({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(mod.isTextInputElement({ tagName: 'INPUT', type: 'password' }), true);
  assert.equal(mod.isTextInputElement({ tagName: 'INPUT', type: 'search' }), true);
  assert.equal(mod.isTextInputElement({ tagName: 'TEXTAREA' }), true);
  assert.equal(mod.isTextInputElement({ tagName: 'INPUT', type: 'range' }), false);
  assert.equal(mod.isTextInputElement({ tagName: 'BUTTON' }), false);
});

test('all Settings i18n keys exist in both he and en and every existing setting is preserved', async () => {
  const mod = await loadSettingsGroupsModule();
  const i18nSrc = fs.readFileSync(path.join(ROOT, 'src/i18n.ts'), 'utf8');
  const heIdx = i18nSrc.indexOf('const he = {');
  const enIdx = i18nSrc.indexOf('const en: Dict = {');
  const heBlock = i18nSrc.slice(heIdx, enIdx);
  const enBlock = i18nSrc.slice(enIdx);

  for (const g of mod.SETTINGS_GROUPS) {
    assert.ok(new RegExp(`\\b${g.titleKey}:`).test(heBlock), `he missing ${g.titleKey}`);
    assert.ok(new RegExp(`\\b${g.titleKey}:`).test(enBlock), `en missing ${g.titleKey}`);
    assert.ok(new RegExp(`\\b${g.descKey}:`).test(heBlock), `he missing ${g.descKey}`);
    assert.ok(new RegExp(`\\b${g.descKey}:`).test(enBlock), `en missing ${g.descKey}`);
  }
  assert.ok(/\bextraSources:\s*'חיפוש מקורות נוסף'/.test(heBlock), 'he extraSources label must match spec');
  assert.ok(/\bextraSources:/.test(enBlock), 'en must include extraSources');

  // Verify all existing settings and new extraSources toggle are present across Settings files
  const settingsDir = path.join(ROOT, 'src/pages/settings');
  const allSettingsSrc = [
    fs.readFileSync(path.join(ROOT, 'src/pages/Settings.tsx'), 'utf8'),
    ...fs.readdirSync(settingsDir).map((f) => fs.readFileSync(path.join(settingsDir, f), 'utf8')),
  ].join('\n');

  // Branding (app name, logo, colour, font) was removed on purpose: the app is always 'Absolute Cinema'.
  const requiredTokens = [
    'AccountSection',
    'StremioAccount',
    'manageProfiles',
    'getAskProfileEveryLaunch',
    'spotlightOn',
    'spotlightCatalogs',
    'spotlightRows',
    'SpotlightPicker',
    'SpotlightPreview',
    'reduceMotion',
    'defaultQuality',
    'animeAudio',
    'autoplayNext',
    '/torrent',
    'preferredSub',
    'subtitleSize',
    'setSubPos',
    'subColor',
    'subBackground',
    'geminiKey',
    'extraSources',
    'RealDebrid',
    'tmdbKey',
    'mdblistKey',
    'omdbKey',
    'ImportHistory',
    'exportBackup',
    'restoreBackup',
    'clearHistory',
    'clearCache',
    'version.json',
  ];
  for (const tok of requiredTokens) {
    assert.ok(allSettingsSrc.includes(tok), `Redesigned Settings must preserve "${tok}"`);
  }

  // Verify App.tsx passes group slug to Settings
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes("case 'settings': page = <Settings group={parts[1]} />; break;"));
});

test('an Android device without a touch screen counts as a TV (boxes like GO700FR do not say "TV")', () => {
  const src = readFileSync(resolve(import.meta.dirname, '../src/lib/tvnav.ts'), 'utf8');
  assert.match(src, /maxTouchPoints \|\| 0\) === 0/);
  assert.match(src, /getAppInfo\(\)/);
});
