import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

test('phone detail i18n keys exist in both Hebrew and English dictionaries', () => {
  const src = read('src/i18n.ts');
  const heBlock = src.slice(src.indexOf('const he = {'), src.indexOf('type Dict = typeof he;'));
  const enBlock = src.slice(src.indexOf('const en: Dict = {'), src.indexOf('const dicts:'));
  assert.ok(heBlock.length > 100 && enBlock.length > 100);

  const keys = ['showMore', 'showLess', 'share', 'download', 'rateAction', 'linkCopied', 'downloadSeason', 'trailersMore', 'seasonOverview', 'reminder', 'reminderSaved', 'downloadEpisode', 'qualityGateLooking', 'qualityGateOnlyCam'];
  for (const k of keys) {
    const heMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(heBlock);
    const enMatch = new RegExp(`\\b${k}:\\s*'([^']+)'`).exec(enBlock);
    assert.ok(heMatch && heMatch[1].trim().length > 0, `missing he key: ${k}`);
    assert.ok(enMatch && enMatch[1].trim().length > 0, `missing en key: ${k}`);
    assert.match(heMatch[1], /[\u0590-\u05FF]/, `he key ${k} should contain Hebrew text`);
  }
});

test('Detail.tsx implements Netflix-like phone layout while preserving desktop/TV, quality gate, and not-out-yet', () => {
  const src = read('src/pages/Detail.tsx');

  // Phone layout guard via usePhoneLayout
  assert.match(src, /import \{ usePhoneLayout \} from '\.\.\/components\/MobileTabs';/);
  assert.match(src, /const isPhone = usePhoneLayout\(\);/);
  assert.match(src, /if \(isPhone\)/);

  // Split phone branch vs untouched desktop/TV branch
  const phoneIdx = src.indexOf('if (isPhone)');
  const desktopIdx = src.indexOf('<div className="detail-backdrop">');
  assert.ok(phoneIdx > 0 && desktopIdx > phoneIdx, 'phone branch must precede desktop/TV branch');
  const phoneBranch = src.slice(phoneIdx, desktopIdx);

  // 75a: 16:9 top media (no full-bleed backdrop behind text), Hebrew-safe logo, compact meta, small text genres
  assert.ok(!phoneBranch.includes('detail-backdrop'), 'phone branch must not render full-bleed detail-backdrop behind text');
  assert.match(phoneBranch, /className="dp-media"/);
  assert.match(phoneBranch, /className="dp-logo"/);
  assert.match(phoneBranch, /renderPhoneMeta\(\)/);
  assert.match(phoneBranch, /className="dp-genres"/);
  assert.ok(!phoneBranch.includes('className="chips"'), 'phone genres must be small text, not big pills');
  assert.match(src, /const displayLogo = selectDisplayLogo\(/);

  // 75b: Full-width Play/Resume button with resume progress bar + icon/label action row
  assert.match(phoneBranch, /dp-play/);
  assert.match(phoneBranch, /className="dp-progress"/);
  assert.match(phoneBranch, /className="dp-actions"/);
  assert.match(phoneBranch, /toggleMyList\(meta\)/);
  assert.match(phoneBranch, /className="dp-rate-pop"/);
  assert.match(phoneBranch, /openTrailer/);
  // user decisions: download is an icon (no full-width button), the trailer stays an action button,
  // films/spin-offs sit in the season row instead of a separate watch-order tab
  assert.doesNotMatch(phoneBranch, /variant="full-width"/);
  assert.match(phoneBranch, /<DownloadButton action/);
  assert.match(phoneBranch, /checkReleaseAlertsNow/);
  assert.match(src, /hasOrder: false/);
  assert.match(src, /className="dp-season-row"/);
  assert.match(src, /variant="season"/);
  assert.doesNotMatch(phoneBranch, /onClick={shareTitle}/); // share removed from the phone action row (user)

  // 75c: 3-line clamped description + 1-line collapsed director/cast with More/Less
  assert.match(phoneBranch, /<PhoneDesc text=\{description\} \/>/);
  assert.match(phoneBranch, /<PhonePeople directors=\{directors\} cast=\{castNames\} \/>/);
  assert.match(src, /function PhoneDesc\(/);
  assert.match(src, /function PhonePeople\(/);

  // 75d: Tabs for episodes / similar / collection (instead of stacked sections)
  assert.match(phoneBranch, /className="dp-tabs" role="tablist"/);
  assert.match(phoneBranch, /activePhoneTab !== 'episodes'/);
  assert.match(phoneBranch, /activePhoneTab === 'similar'/);
  assert.match(phoneBranch, /activePhoneTab === 'collection'/);
  assert.match(phoneBranch, /phoneMode/);

  // 75e: Quality gate label ('עדיין מחפשים עותק איכותי') and not-out-yet state kept on phone
  assert.match(phoneBranch, /quality-gate-muted/);
  assert.match(phoneBranch, /gateBlocked \|\| cinemaOnly \? waitText/);
  assert.match(phoneBranch, /t\('notOutYet'\)/);

  // Desktop/TV branch stays intact
  const desktopBranch = src.slice(desktopIdx);
  assert.match(desktopBranch, /className="detail-top"/);
  assert.match(desktopBranch, /className="detail-side"/);
  assert.match(desktopBranch, /<RatingBadges /);
});

test('detail.css puts all phone detail styles strictly inside @media (max-width: 760px) and excludes TV', () => {
  const css = read('src/pages/detail.css');

  const marker = '/* ---------- Phone Detail layout';
  const markerIdx = css.indexOf(marker);
  assert.ok(markerIdx > 0, 'Phone Detail CSS section marker missing');

  // No .detail-phone or .dp-* rules may leak outside the phone media query
  const beforePhoneSection = css.slice(0, markerIdx);
  assert.ok(!/\.detail-phone\b/.test(beforePhoneSection), '.detail-phone must not exist outside phone media query');
  assert.ok(!/\.dp-[a-z]/.test(beforePhoneSection), '.dp-* classes must not exist outside phone media query');

  // Verify the section sits inside @media (max-width: 760px)
  const lastMediaBefore = beforePhoneSection.lastIndexOf('@media (max-width: 760px)');
  assert.ok(lastMediaBefore > 0, 'Phone Detail CSS must be inside @media (max-width: 760px)');

  const phoneSection = css.slice(markerIdx);

  // Scoped to non-TV
  assert.match(phoneSection, /:root:not\(\.tv\) \.detail\.detail-phone/);
  assert.match(phoneSection, /padding-top:\s*calc\(54px \+ var\(--safe-top/);
  assert.match(phoneSection, /padding-bottom:\s*calc\(108px \+ var\(--safe-bottom/);

  // Key Netflix-like phone layout properties
  assert.match(phoneSection, /\.dp-media[\s\S]*?aspect-ratio:\s*16 \/ 9;/);
  assert.match(phoneSection, /\.dp-desc[\s\S]*?-webkit-line-clamp:\s*3;/);
  assert.match(phoneSection, /\.dp-people-line[\s\S]*?white-space:\s*nowrap;/);
  assert.match(phoneSection, /\.dp-grid[\s\S]*?grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(phoneSection, /\.dp-action\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(phoneSection, /\.dp-tab-panel\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(phoneSection, /:root:not\(\.tv\)\[dir='rtl'\] \.detail-phone \.dp-title/);
  assert.match(phoneSection, /:root:not\(\.tv\)\[dir='ltr'\] \.detail-phone \.dp-logo/);
});

test('Detail calls no React hooks after its early returns (that crashes the page)', () => {
  const src = read('src/pages/Detail.tsx');
  const start = src.indexOf('export function Detail(');
  const end = src.indexOf('\nfunction ', start);
  const body = src.slice(start, end);
  const afterReturn = body.slice(body.indexOf('if (err) return'));
  assert.doesNotMatch(afterReturn, /^\s{2}(?:const|let) [^=]+= use[A-Z]\w*\(|^\s{2}use(?:Effect|LayoutEffect)\(/m);
});
