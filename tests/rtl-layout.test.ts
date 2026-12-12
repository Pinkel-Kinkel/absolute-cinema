import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

function extractRuleBodies(css: string, selectorPattern: RegExp): string[] {
  const bodies: string[] = [];
  const re = new RegExp(`(${selectorPattern.source})\\s*\\{([^}]*)\\}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) bodies.push(m[m.length - 1]);
  return bodies;
}

test('poster IMDb rating badge uses logical inset and direction-aware phone transform-origin', () => {
  const styles = read('src/styles.css');
  const discover = read('src/components/discover/discover.css');

  // Logical top-end placement (replaces physical 4-value inset + inverted RTL justify-content)
  assert.match(
    styles,
    /\.card-ratings,\s*\.card-ratings\.up\s*\{[^}]*inset-block-start:\s*8px;[^}]*inset-inline-end:\s*8px;[^}]*justify-content:\s*flex-end;/,
  );
  assert.doesNotMatch(
    styles,
    /\[dir=['"]rtl['"]\]\s*\.card-ratings,\s*\[dir=['"]rtl['"]\]\s*\.card-ratings\.up/,
    'card-ratings should not rely on physical [dir=rtl] inset overrides',
  );

  // Phone 3-column grids must scale toward the corner where the badge is anchored (top right in LTR, top left in RTL)
  assert.match(
    styles,
    /:root:not\(\.tv\)\s+\.grid\s+\.card-ratings\s*\{[^}]*transform:\s*scale\(\.78\);[^}]*transform-origin:\s*top right;/,
  );
  assert.match(
    styles,
    /:root:not\(\.tv\)\[dir=['"]rtl['"]\]\s+\.grid\s+\.card-ratings\s*\{[^}]*transform-origin:\s*top left;/,
  );
  assert.match(
    discover,
    /\.discover-grid\s+\.card-ratings\s*\{[^}]*transform:\s*scale\(\.78\);[^}]*transform-origin:\s*top right;/,
  );
  assert.match(
    discover,
    /\[dir=['"]rtl['"]\]\s+\.discover-grid\s+\.card-ratings\s*\{[^}]*transform-origin:\s*top left;/,
  );
});

test('fixed CSS rules use logical properties instead of physical left/right', () => {
  const styles = read('src/styles.css');
  const detail = read('src/pages/detail.css');
  const settings = read('src/pages/settings.css');
  const intro = read('src/components/intro.css');

  const checkNoPhysicalLR = (css: string, label: string, selectorPattern: RegExp) => {
    const bodies = extractRuleBodies(css, selectorPattern);
    assert.ok(bodies.length > 0, `expected to find rule for ${label}`);
    for (const body of bodies) {
      assert.doesNotMatch(
        body,
        /(?:^|[;\s])(left|right|margin-left|margin-right|padding-left|padding-right|border-left|border-right)\s*:/,
        `${label} must use logical properties instead of physical left/right`,
      );
    }
  };

  checkNoPhysicalLR(styles, '.subtitle-layer', /\.subtitle-layer/);
  checkNoPhysicalLR(styles, '.sub-position-guide', /\.sub-position-guide/);
  checkNoPhysicalLR(styles, '.profile-dropdown', /\.profile-dropdown/);
  checkNoPhysicalLR(styles, '.party-count', /\.party-count/);
  checkNoPhysicalLR(styles, '.sm-err', /\.sm-err/);
  checkNoPhysicalLR(detail, '.dp-tab-bar', /:root:not\(\.tv\)\s+\.detail-phone\s+\.dp-tab-bar/);
  checkNoPhysicalLR(settings, '.set-profile-pick', /\.set-profile-pick/);
  checkNoPhysicalLR(intro, '.intro-flare', /\.intro-flare/);

  // Explicit logical property checks on converted padding/alignment rules
  assert.match(styles, /\.sub-position-guide\s*\{[^}]*inset-inline:\s*6%;[^}]*text-align:\s*start;/);
  assert.match(styles, /\.sm-more\s*\{[^}]*text-align:\s*start;/);
  assert.match(styles, /\.sm-err\s*\{[^}]*padding-inline:\s*38px 12px;/);
  assert.match(styles, /\.sm-ver small\s*\{[^}]*text-align:\s*start;/);
  assert.match(settings, /\.set-profile-pick\s*\{[^}]*padding-inline:\s*16px 24px;/);
  assert.doesNotMatch(styles, /\[dir=['"]rtl['"]\]\s*\.profile-dropdown/);
  assert.doesNotMatch(styles, /\[dir=['"]rtl['"]\]\s*\.sm-err/);
  assert.doesNotMatch(styles, /\[dir=['"]ltr['"]\]\s*\.sm-more/);
});

test('dir="auto" text-align overrides cover both RTL and LTR symmetrically', () => {
  const styles = read('src/styles.css');
  const detail = read('src/pages/detail.css');
  const discover = read('src/components/discover/discover.css');
  const diary = read('src/pages/diary.css');
  const settings = read('src/pages/settings.css');

  // styles.css
  assert.match(styles, /\[dir=['"]rtl['"]\]\s*\.source-title\s*\{\s*text-align:\s*right;\s*\}/);
  assert.match(styles, /\[dir=['"]ltr['"]\]\s*\.source-title\s*\{\s*text-align:\s*left;\s*\}/);
  assert.match(styles, /\[dir=['"]rtl['"]\]\s*\.card-label,\s*\[dir=['"]rtl['"]\]\s*\.hero-title[\s\S]*?text-align:\s*right;/);
  assert.match(styles, /\[dir=['"]ltr['"]\]\s*\.card-label,\s*\[dir=['"]ltr['"]\]\s*\.hero-title[\s\S]*?text-align:\s*left;/);

  // detail.css
  assert.match(detail, /\[dir=['"]rtl['"]\]\s*\.detail\s+\.detail-name[\s\S]*?text-align:\s*right;/);
  assert.match(detail, /\[dir=['"]ltr['"]\]\s*\.detail\s+\.detail-name[\s\S]*?text-align:\s*left;/);
  assert.match(detail, /\[dir=['"]rtl['"]\]\s*\.spinoff-title\s*\{\s*text-align:\s*right;\s*\}/);
  assert.match(detail, /\[dir=['"]ltr['"]\]\s*\.spinoff-title\s*\{\s*text-align:\s*left;\s*\}/);
  assert.match(detail, /:root:not\(\.tv\)\[dir=['"]rtl['"]\]\s*\.detail-phone\s+\.dp-title[\s\S]*?text-align:\s*right;/);
  assert.match(detail, /:root:not\(\.tv\)\[dir=['"]ltr['"]\]\s*\.detail-phone\s+\.dp-title[\s\S]*?text-align:\s*left;/);

  // discover.css, diary.css, settings.css
  assert.match(discover, /\[dir=['"]rtl['"]\]\s*\.discover-col-title,\s*\[dir=['"]rtl['"]\]\s*\.discover-col-desc\s*\{\s*text-align:\s*right;\s*\}/);
  assert.match(discover, /\[dir=['"]ltr['"]\]\s*\.discover-col-title,\s*\[dir=['"]ltr['"]\]\s*\.discover-col-desc\s*\{\s*text-align:\s*left;\s*\}/);
  assert.match(diary, /\[dir=['"]rtl['"]\]\s*\.diary-row-title\s*\{\s*text-align:\s*right;\s*\}/);
  assert.match(diary, /\[dir=['"]ltr['"]\]\s*\.diary-row-title\s*\{\s*text-align:\s*left;\s*\}/);
  assert.match(settings, /\[dir=['"]rtl['"]\]\s*\.set-mob-row-val\s*\{\s*text-align:\s*left;\s*\}/);
  assert.match(settings, /\[dir=['"]ltr['"]\]\s*\.set-mob-row-val\s*\{\s*text-align:\s*right;\s*\}/);
});

test('media player controls and progress bars remain strictly LTR', () => {
  const styles = read('src/styles.css');

  assert.match(styles, /\.pl-progress\s*\{[^}]*direction:\s*ltr;/);
  assert.match(styles, /\.pl-controls\s*\{[^}]*direction:\s*ltr;/);
  assert.match(styles, /\.pl-buf\s*\{[^}]*transform-origin:\s*left center;/);
  assert.match(styles, /\.pl-played\s*\{[^}]*transform-origin:\s*left center;/);
});

test('runtime language switching updates document dir, rows, menus, player, and TV nav without reload', () => {
  const app = read('src/App.tsx');
  const main = read('src/main.tsx');
  const row = read('src/components/Row.tsx');
  const myListRow = read('src/components/MyListRow.tsx');
  const subMenu = read('src/components/SubtitleMenu.tsx');
  const sources = read('src/components/Sources.tsx');
  const player = read('src/pages/Player.tsx');
  const tvnav = read('src/lib/tvnav.ts');

  // Synchronous dir/lang update before paint & child effects
  assert.match(app, /useLayoutEffect\(\(\)\s*=>\s*\{\s*document\.documentElement\.lang\s*=\s*lang;\s*document\.documentElement\.dir\s*=\s*lang === 'he' \? 'rtl' : 'ltr';/);
  assert.match(main, /loadFromServer\(\)\.finally\(\(\)\s*=>\s*\{\s*applyDocumentLang\(getState\(\)\.settings\.lang\);/);

  // Horizontal rows reset scroll & recompute arrows on runtime lang switch
  assert.match(row, /if \(prevLang\.current !== lang\)/);
  assert.match(row, /el\.scrollLeft = 0/);
  assert.match(row, /\}, \[count, isTv, lang\]\)/);

  assert.match(myListRow, /if \(prevLang\.current !== lang\)/);
  assert.match(myListRow, /el\.scrollLeft = 0/);
  assert.match(myListRow, /\}, \[list\.length, isTv, lang\]\)/);

  // SubtitleMenu & SourcesSheet derive direction reactively from useLang()
  assert.doesNotMatch(subMenu, /document\.documentElement\.dir/);
  assert.match(subMenu, /const rtl = uiLang === 'he';/);
  assert.match(subMenu, /x:\s*\(rtl \? -1 : 1\)\s*\*\s*\(view === 'main' \? -12 : 12\)/);

  assert.match(sources, /const lang = useLang\(\);/);
  assert.match(sources, /sheetFrom\(lang\)/);

  // Player speed items align with the menu direction instead of hardcoding LTR start
  assert.doesNotMatch(player, /dir="ltr"\s+style=\{\{\s*textAlign:\s*'start'\s*\}\}>\{r\}×/);
  assert.match(player, /<span className="grow"><bdi>\{r\}×<\/bdi><\/span>/);

  // TV navigation clears sticky horizontal column when document dir flips
  assert.match(tvnav, /if \(curDir !== lastDir\)\s*\{\s*stickyX = null;/);
});
