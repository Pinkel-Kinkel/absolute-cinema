import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runAutoTranslate, type CachedTranslation, type TranslationCache } from '../src/lib/autoTranslateCore.ts';
import type { Cue } from '../src/types.ts';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('i18n has Hebrew and English strings for auto-translate menu, tag, progress, and errors', () => {
  const src = read('src/i18n.ts');
  const heBlock = src.slice(src.indexOf('const he = {'), src.indexOf('type Dict = typeof he;'));
  const enBlock = src.slice(src.indexOf('const en: Dict = {'), src.indexOf('const dicts:'));

  assert.match(heBlock, /subAutoTranslate:\s*'עברית \(תרגום אוטומטי\)'/);
  assert.match(heBlock, /subAutoTranslatedTag:\s*'מתורגם אוטומטית'/);
  assert.match(heBlock, /subAutoTranslating:\s*'מתרגם כתוביות…'/);
  assert.match(heBlock, /subAutoTranslateFailed:\s*'לא הצלחתי לתרגם את הכתוביות'/);
  assert.match(heBlock, /subAutoTranslateRetry:\s*'[^']*לא הצלחתי לתרגם[^']*'/);
  assert.match(heBlock, /subSearching:\s*'[^']*מחפש[^']*'/);

  for (const key of [
    'subAutoTranslate',
    'subAutoTranslatedTag',
    'subAutoTranslating',
    'subAutoTranslateFailed',
    'subAutoTranslateRetry',
    'subSearching',
  ]) {
    const enMatch = new RegExp(`\\b${key}:\\s*['"]([^'"]+)['"]`).exec(enBlock);
    assert.ok(enMatch && enMatch[1].trim().length > 0, `missing en key: ${key}`);
  }
});

test('SubtitleMenu offers auto-translate Hebrew when no Hebrew track exists, shows tag and retryable error', () => {
  const src = read('src/components/SubtitleMenu.tsx');

  // Auto-translate option shown in the Hebrew slot when no real Hebrew tracks exist
  assert.match(src, /if \(!list\.length && auto\?\.available && \(auto\.targets \|\| \['he'\]\)\.includes\(target\)\)/);
  assert.match(src, /t\('subAutoTranslate'\)/);
  assert.match(src, /className="sm-auto-badge"[^>]*>\{t\('subAutoTranslatedTag'\)\}/);
  assert.match(src, /t\('subAutoTranslating'\)/);

  // Clear error state with role="alert" and retry button + click-to-retry
  assert.match(src, /role="alert"/);
  assert.match(src, /auto!\.error \|\| t\('subAutoTranslateFailed'\)/);
  assert.match(src, /onClick=\{\(\) => auto!\.onRetry\(\)\}>\{t\('retry'\)\}/);
  assert.match(src, /if \(autoError && [^;]+auto!\.onRetry\(\); else auto!\.onSelect\(target\);/);

  // Off checkmark and Sync tool account for active auto-translated subtitles
  assert.match(src, /const hasActiveSubs = !!selected \|\| autoActive;/);
  assert.match(src, /!hasActiveSubs \? <IconCheck \/> : null/);
  assert.match(src, /const on = !autoActive && selected\?\.lang === L;/);
  assert.match(src, /className=\{`sm-tools \$\{hasActiveSubs \? 'cols-3' : ''\}`\}/);
});

test('Player wires useAutoTranslate progressively from current time on best English or original track with tag and error toast', () => {
  const src = read('src/pages/Player.tsx');

  // Imports and calls useAutoTranslate with dynamic priorityTime from getRealTime
  assert.match(src, /import \{ useAutoTranslate \} from '\.\.\/lib\/autoTranslate';/);
  assert.match(src, /useAutoTranslate\(\{[\s\S]*?sourceCues: autoTrSourceCues,[\s\S]*?from: autoTrFrom,[\s\S]*?to: autoTrTarget,[\s\S]*?priorityTime: getRealTime\(\),[\s\S]*?getPriorityTime: getRealTime,/);

  // Candidate selection: English first, fallback to original-language tracks (online + embedded)
  assert.match(src, /export function pickAutoTranslateCandidates\(/);
  assert.match(src, /origOnlineSubs/);
  assert.match(src, /origEmbeddedSubs/);
  assert.match(src, /const engTracks = [^;]+opts\.target === 'en' \? 'heb' : 'eng'/);

  // Displays translated cues with RTL + HUD 'מתורגם אוטומטית' tag + error toast
  assert.match(src, /const displayedCues = autoTrEnabled \? \(autoTr\.cues \|\| \[\]\) : cues;/);
  assert.match(src, /const rtlSub = autoTrEnabled \? autoTrTarget === 'he' : subSel\?\.lang === 'heb';/);
  assert.match(src, /className=\{`tag sub-auto-tag/);
  assert.match(src, /toast\(t\('subAutoTranslateFailed'\)\)/);
  // lines stay hidden (NO_CUES) while their timing is being matched to the sound
  assert.match(src, /<SubtitleOverlay[\s\S]*?cues=\{\(subSyncPending && \(holding \|\| \(runMode === 'server' && !direct\)\)\)[^}]+\? NO_CUES : displayedCues\}[\s\S]*?rtl=\{rtlSub\}[\s\S]*?autoTranslated=\{autoTrEnabled\}/);

  // Selecting Off/Hebrew/English cleanly turns off auto-translate; auto-pick does not clobber active auto-translate
  assert.match(src, /if \(!allSubTracks \|\| autoTrEnabledRef\.current\) return;/);
  assert.match(src, /if \(autoTrEnabledRef\.current\) return;/);
});

test('autoTranslate.ts memoizes cacheKey and keeps server routes relative with zero console logging', () => {
  const src = read('src/lib/autoTranslate.ts');
  assert.match(src, /const cacheKey = useMemo\(/);
  assert.match(src, /'\.\/api\/translate-subs'/);
  assert.ok(!/\bconsole\.(log|info|debug|warn|error)\b/.test(src));
});

test('auto-translate engine surfaces clear failure when both primary and fallback fail, and resumes cached batches on retry', async () => {
  const cues: Cue[] = Array.from({ length: 80 }, (_, i) => ({
    s: i * 5,
    e: i * 5 + 4,
    t: `Line ${i}`,
  }));
  const map = new Map<string, CachedTranslation>();
  const cache: TranslationCache = {
    async get(k) { return map.get(k) ?? null; },
    async set(e) { map.set(e.key, e); },
  };

  let attempt = 0;
  // First run: batch at current time (t=220s -> batch 1) succeeds, batch 0 fails on both primary & fallback -> rejects cleanly
  await assert.rejects(
    runAutoTranslate(cues, {
      from: 'en',
      to: 'he',
      priorityTime: 220,
      concurrency: 1,
      titleId: 'tt999',
      release: '1080p.WEB-DL',
      sourceTrackId: 'eng-1',
      cache,
      engineName: 'gemini',
      fallbackEngineName: 'google',
      translateBatch: async (input) => {
        attempt++;
        if (attempt === 1) return input.texts.map((t) => `עברית ${t}`);
        throw new Error('gemini 503');
      },
      fallbackTranslateBatch: async () => {
        throw new Error('google 503');
      },
    }),
    /google 503/,
  );

  // Retry resumes using cached batch 1 and only translates the remaining batch 0
  let retryCalls = 0;
  const completed = await runAutoTranslate(cues, {
    from: 'en',
    to: 'he',
    priorityTime: 220,
    concurrency: 1,
    titleId: 'tt999',
    release: '1080p.WEB-DL',
    sourceTrackId: 'eng-1',
    cache,
    engineName: 'gemini',
    translateBatch: async (input) => {
      retryCalls++;
      return input.texts.map((t) => `ניסיון2 ${t}`);
    },
  });
  assert.equal(retryCalls, 1);
  assert.equal(completed.length, 80);
  assert.ok(completed[45].t.startsWith('עברית '));
  assert.ok(completed[0].t.startsWith('ניסיון2 '));
});

test('Player handles phone landscape re-layout, subtitle rect tracking, fullscreen + orientation lock, and cleanup', () => {
  const src = read('src/pages/Player.tsx');

  // Phone device detector excludes TV and desktop
  assert.match(src, /export function isPhoneDevice\(/);
  assert.match(src, /if \(tv\) return false;/);

  // Picture rect helper keeps subtitle viewport aligned to object-fit: contain after rotation
  assert.match(src, /export function computePictureRect\(/);
  assert.match(src, /window\.addEventListener\('orientationchange', scheduleSettle\)/);
  assert.match(src, /window\.addEventListener\('resize', scheduleSettle\)/);
  assert.match(src, /vv\?\.addEventListener\('resize', scheduleSettle\)/);
  assert.match(src, /orient\?\.addEventListener\?\.\('change', scheduleSettle\)/);

  // Player root locks pure black document background & re-lays out on viewport/orientation events without stale px sizes
  assert.match(src, /root\.classList\.add\('player-open'\)/);
  assert.match(src, /root\.classList\.remove\('player-open'\)/);
  assert.match(src, /themeMeta\.setAttribute\('content', '#000000'\)/);
  assert.match(src, /el\.style\.removeProperty\('--player-vw'\)/);
  assert.match(src, /el\.style\.removeProperty\('--player-vh'\)/);
  assert.match(src, /window\.addEventListener\('orientationchange', onViewportChange\)/);
  assert.match(src, /vv\?\.addEventListener\('resize', onViewportChange\)/);

  // Phone playback requests fullscreen + screen.orientation.lock('landscape') and unlocks/exits on leave/unmount
  assert.match(src, /requestFullscreen\(\{ navigationUI: 'hide' \}/);
  assert.match(src, /orient\.lock\('landscape'\)/);
  assert.match(src, /orient\?\.unlock\?\.\(\)/);
  assert.match(src, /document\.exitFullscreen/);
  assert.match(src, /if \(isPhoneDevice\(\)\) exitPhoneImmersive\(\);/);
});

test('styles.css enforces pure-black full-screen player with dvw/dvh fallbacks, cutout-safe controls, and phone landscape subtitles', () => {
  const css = read('src/styles.css');

  // Pure black behind letterbox/pillarbox with zero grey strip
  assert.match(css, /html\.player-open,\s*html\.player-open body,\s*html\.player-open #root\s*\{[^}]*background:\s*#000\s*!important;/);
  assert.match(css, /\.player\s*\{[^}]*width:\s*var\(--player-vw,\s*100%\);[^}]*height:\s*var\(--player-vh,\s*100%\);[^}]*padding:\s*0;[^}]*background:\s*#000;/);
  assert.match(css, /@supports \(width: 100dvw\) and \(height: 100dvh\)\s*\{\s*\.player\s*\{\s*width:\s*var\(--player-vw,\s*100dvw\);\s*height:\s*var\(--player-vh,\s*100dvh\);\s*\}\s*\}/);
  assert.match(css, /\.player video\s*\{[^}]*position:\s*absolute;\s*inset:\s*0;[^}]*width:\s*100%;\s*height:\s*100%;[^}]*object-fit:\s*contain;[^}]*background:\s*#000;/);

  // Safe-area insets apply to player controls, not the video container
  assert.match(css, /\.pl-top\s*\{[^}]*var\(--safe-top[^}]*var\(--safe-right[^}]*var\(--safe-left/);
  assert.match(css, /\.pl-bottom\s*\{[^}]*var\(--safe-right[^}]*var\(--safe-bottom[^}]*var\(--safe-left/);

  // Phone landscape media query scoped away from TV keeps subtitles near bottom of picture and controls compact
  const landIdx = css.indexOf('@media (orientation: landscape) and (max-height: 540px)');
  assert.ok(landIdx > 0, 'phone landscape player media query missing');
  const landBlock = css.slice(landIdx, landIdx + 2200);
  assert.match(landBlock, /:root:not\(\.tv\) \.pl-top/);
  assert.match(landBlock, /:root:not\(\.tv\) \.pl-bottom/);
  assert.match(landBlock, /:root:not\(\.tv\) \.subtitle-viewport \.subtitle-layer/);
  assert.match(landBlock, /:root:not\(\.tv\) \.player:not\(\.idle\) \.subtitle-viewport \.subtitle-layer/);

  // Auto-translate tag/badge & error row styling present
  assert.match(css, /\.sub-auto-tag\s*\{/);
  assert.match(css, /\.sm-auto-badge\s*\{/);
  assert.match(css, /\.sm-err-row\s*\{/);
});
