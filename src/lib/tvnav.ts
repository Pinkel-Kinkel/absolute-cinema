// Remote-control navigation for Android TV: arrow keys move focus cleanly (fast O(1) inside rows/rail,
// spatial across sections, trapped inside open modals/menus), OK presses, Back closes overlays or steps back.
import { exitTizenApp, isTizenApp } from './tizen.ts';
import { skipRepeat } from './tvRow.ts';
import { startDecodeAhead } from './decodeAhead.ts';

const TV_UA = /\b(Android TV|GoogleTV|Google TV|AFT\w*|BRAVIA|SmartTV|SMART-TV|Tizen|WebOS|HbbTV|Chromecast)\b/i;

export function isTV() {
  try { if (localStorage.getItem('ac-tv') === '1') return true; } catch { /* ignore */ }
  if (isTizenApp() || TV_UA.test(navigator.userAgent) || new URLSearchParams(location.search).has('tv')) return true;
  // many Android TV boxes (e.g. GO700FR) do not say "TV" in their browser name: an Android device
  // without a touch screen is a TV (phones and tablets always report touch points)
  return /Android/i.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) === 0 && !matchMedia('(pointer: fine)').matches;
}

/** Ask Android itself (UI mode / leanback) and remember it, in case the browser checks above missed. */
export async function confirmTvNatively(): Promise<boolean> {
  try {
    const cap = (window as any).Capacitor;
    if (!cap?.isNativePlatform?.() || !cap.isPluginAvailable?.('CinemaNative')) return false;
    const info = await cap.Plugins.CinemaNative.getAppInfo();
    if (info?.isTv) {
      try { localStorage.setItem('ac-tv', '1'); } catch { /* ignore */ }
      return true;
    }
  } catch { /* old APK */ }
  return false;
}

// shown on the TV but not stops for the remote: ratings, cast and crew names, outside links, row-heading links
// (.sm-link: the subtitle menu's small Reset / Retry links stay reachable)
const TV_SKIP = '.rating.link, .person-link:not(.sm-link), a[target="_blank"], .mylist-row-link, [data-tv-skip]';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'menuitem', 'option', 'tab', 'switch',
  'checkbox', 'radio', 'slider', 'combobox', 'listbox', 'textbox',
]);

/** Only real interactive controls may receive TV focus — never passive containers like <nav>, <div>, <section>. */
export function isFocusableControl(el: Element | null): boolean {
  if (!el || typeof (el as HTMLElement).focus !== 'function') return false;
  const h = el as HTMLElement;
  if (typeof h.tabIndex === 'number' && h.tabIndex < 0) return false;
  const tag = h.tagName;
  if (tag === 'A') return h.hasAttribute('href');
  if (tag === 'BUTTON') return !(h as HTMLButtonElement).disabled;
  if (tag === 'INPUT') return (h as HTMLInputElement).type !== 'hidden' && !(h as HTMLInputElement).disabled;
  if (tag === 'SELECT') return !(h as HTMLSelectElement).disabled;
  if (tag === 'TEXTAREA') return !(h as HTMLTextAreaElement).disabled;
  if (tag === 'SUMMARY') return true;
  const role = (h.getAttribute('role') || '').toLowerCase();
  return Boolean(role && INTERACTIVE_ROLES.has(role));
}

export function isHomeHash(hash: string): boolean {
  const h = hash || '#/';
  return h === '#/' || h === '#' || h === '';
}

export type TvBackAction = 'scroll-top' | 'focus-rail' | 'confirm-exit' | 'allow-exit' | 'history-back';

export const TV_EXIT_CONFIRM_MS = 2500;

/** Pure decision logic for TV Back when no overlay or player is open. */
export function resolveTvBackAction(opts: {
  hash: string;
  scrollY: number;
  inRail: boolean;
  now: number;
  lastExitBackAt: number;
  exitWindowMs?: number;
}): TvBackAction {
  const hash = opts.hash || '#/';
  const listScreen = /^#\/(?:movies|series|anime|list|search)?(?:\?.*)?$/.test(hash);
  if (!listScreen) return 'history-back';
  if (opts.scrollY > 40 && !opts.inRail) return 'scroll-top';
  if (!opts.inRail) return 'focus-rail';
  if (!isHomeHash(hash)) return 'history-back';
  const windowMs = opts.exitWindowMs ?? TV_EXIT_CONFIRM_MS;
  if (opts.lastExitBackAt > 0 && opts.now - opts.lastExitBackAt <= windowMs) return 'allow-exit';
  return 'confirm-exit';
}

const ROW_ITEM_SEL = 'a.card, .wcard-inner, .mlcard-link, [data-row-item]';

/** Topmost active overlay/dialog selectors in priority order; D-pad focus stays trapped inside when open. */
export const ACTIVE_OVERLAY_SELECTORS = [
  '.quality-gate',
  '.pl-status',
  '.modal',
  '.discover-col-modal',
  '.set-choice-sheet',
  '.spot-modal',
  '.acct-prompt-card',
  '.sheet',
  '.pl-menu',
  '.discover-menu',
  '.discover-filter-panel',
  '.profile-dropdown',
  '.search-suggest-menu',
  '.fs-pop',
] as const;

// cheap checks only: this runs on remote presses (TV CPUs are slow)
function visible(el: HTMLElement, r: DOMRect) {
  if (r.width < 4 || r.height < 4) return false;
  if (el.offsetParent !== null) return true;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return style.position === 'fixed' || !!el.closest('.tv-rail');
}

/** Arrow direction pointing toward the side rail (right in RTL, left in LTR). */
export function railDirection(docDir?: string): 'left' | 'right' {
  return (docDir || 'rtl') === 'rtl' ? 'right' : 'left';
}

export interface NavRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface NavCandidate<T = HTMLElement> {
  el: T;
  r: NavRect;
  inRail: boolean;
  active?: boolean;
}

/** Pick the best side-rail control vertically nearest to `curRect` (or active/first rail link). */
export function pickRailTarget<T>(
  curRect: { top: number; height: number } | null,
  railItems: { el: T; r: { top: number; height: number }; active?: boolean }[],
): T | null {
  if (!railItems.length) return null;
  if (!curRect) return (railItems.find((it) => it.active) || railItems[0]).el;
  const curY = curRect.top + curRect.height / 2;
  let best = railItems[0];
  let bestScore = Infinity;
  for (const it of railItems) {
    const y = it.r.top + it.r.height / 2;
    const score = Math.abs(y - curY) - (it.active ? 16 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return best.el;
}

/** Pure horizontal focus picker: stays in-row first, deterministically enters/exits `.tv-rail` in both RTL and LTR. */
export function pickHorizontalCandidate<T>(opts: {
  dir: 'left' | 'right';
  docDir: string;
  curRect: NavRect;
  inRail: boolean;
  candidates: NavCandidate<T>[];
  railCandidates: NavCandidate<T>[];
  viewportHeight: number;
  allowRail?: boolean;
}): T | null {
  const { dir, docDir, curRect: a, inRail, candidates, railCandidates, viewportHeight, allowRail = true } = opts;
  const ca = { x: a.left + a.width / 2, y: a.top + a.height / 2 };
  const toRail = railDirection(docDir);

  if (inRail) {
    if (dir === toRail) return null;
    let best: T | null = null;
    let bestScore = Infinity;
    for (const { el, r: b, inRail: candInRail } of candidates) {
      if (candInRail) continue;
      const cb = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      const dx = cb.x - ca.x;
      if (dir === 'right' ? dx <= 4 : dx >= -4) continue;
      const offscreen = b.top < 0 || b.bottom > viewportHeight ? 5000 : 0;
      const score = Math.abs(cb.y - ca.y) + Math.abs(dx) * 0.2 + offscreen;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    return best;
  }

  // Same-row non-rail items first (horizontal action groups, season tabs, poster grids)
  let best: T | null = null;
  let bestScore = Infinity;
  for (const { el, r: b, inRail: candInRail } of candidates) {
    if (candInRail) continue;
    const cb = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    const dx = cb.x - ca.x;
    if (dir === 'right' ? (b.left < a.right - 4 && dx <= 4) : (b.right > a.left + 4 && dx >= -4)) continue;
    const along = Math.abs(dx);
    const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const sameRow = overlap > Math.min(a.height, b.height) * 0.4;
    if (!sameRow) continue;
    const score = along + Math.abs(cb.y - ca.y) * 3;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) return best;

  // Rail-side edge of any row/column on any page: always reach `.tv-rail` in both RTL and LTR
  if (allowRail && dir === toRail) {
    return pickRailTarget(a, railCandidates);
  }
  return null;
}

function getRailItems(root: ParentNode = document): NavCandidate<HTMLElement>[] {
  const rail = root.querySelector('.tv-rail');
  if (!rail) return [];
  const out: NavCandidate<HTMLElement>[] = [];
  for (const el of rail.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')) {
    if (!isFocusableControl(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    out.push({ el, r, inRail: true, active: el.classList.contains('active') });
  }
  return out;
}

export function activeOverlayScope(root: ParentNode = document): HTMLElement | null {
  for (const sel of ACTIVE_OVERLAY_SELECTORS) {
    const matches = root.querySelectorAll<HTMLElement>(sel);
    for (let i = matches.length - 1; i >= 0; i--) {
      const el = matches[i];
      const r = el.getBoundingClientRect();
      if (r.width >= 4 && r.height >= 4) return el;
    }
  }
  return null;
}

// Passing over a text field with the remote must not open the keyboard (or jump to the search page):
// it is focused read-only, and OK unlocks it.
const TEXT_INPUT = /^(text|search|email|url|password|tel|number)$/;
function isTextField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_INPUT.test((el as HTMLInputElement).type || 'text')));
}
export function focusItem(el: HTMLElement) {
  let target: HTMLElement | null = isFocusableControl(el) ? el : null;
  if (!target) {
    for (const child of el.querySelectorAll<HTMLElement>(FOCUSABLE)) {
      if (isFocusableControl(child) && child.offsetParent !== null) { target = child; break; }
    }
  }
  if (!target) return;
  if (isTextField(target) && !target.readOnly) { target.readOnly = true; target.dataset.tvLock = '1'; }
  target.focus({ preventScroll: true });
}
function unlockField(el: HTMLInputElement | HTMLTextAreaElement) {
  delete el.dataset.tvLock;
  el.readOnly = false;
  el.blur();
  el.focus(); // focused again, now editable: the keyboard opens
}

function center(r: DOMRect) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

// Like Stremio: up / down go to the next row and keep the same column (remembered across short rows),
// left / right stay in the row.
let stickyX: number | null = null;
let lastDir = '';
// each row remembers the poster you were on, so coming back up/down lands on it (Netflix)
const rowMemory = new WeakMap<Element, HTMLElement>();

function rowEntry(el: HTMLElement): HTMLElement {
  const track = el.closest<HTMLElement>('.row-track');
  if (!track) return el;
  const remembered = rowMemory.get(track);
  if (remembered && remembered.isConnected && track.contains(remembered)) return remembered;
  // unscrolled row: the first item in DOM order is already at the row's start (no layout reads across every card)
  if (Math.abs(track.scrollLeft) < 2) {
    return track.querySelector<HTMLElement>(ROW_ITEM_SEL) || el;
  }
  // scrolled row without memory: the first poster at the row's start that is on screen
  const rtl = document.documentElement.dir === 'rtl';
  const tr = track.getBoundingClientRect();
  const measured: { el: HTMLElement; r: DOMRect }[] = [];
  for (const c of track.querySelectorAll<HTMLElement>(ROW_ITEM_SEL)) {
    const r = c.getBoundingClientRect();
    if (r.width > 4 && r.right > tr.left - 2 && r.left < tr.right + 2) measured.push({ el: c, r });
  }
  if (!measured.length) return el;
  measured.sort((a, b) => (rtl ? b.r.right - a.r.right : a.r.left - b.r.left));
  return measured[0].el;
}

function pickVertical(dir: 'up' | 'down', a: DOMRect, ca: { x: number; y: number }, all: { el: HTMLElement; r: DOMRect }[]): HTMLElement | null {
  const gapOf = (b: DOMRect) => (dir === 'down' ? b.top - a.bottom : a.top - b.bottom);
  // only items fully past this one (an item beside it, e.g. the side rail, is not the next row)
  const inRail = !!document.activeElement?.closest('.tv-rail');
  let ahead = all.filter(({ el, r: b }) => !!el.closest('.tv-rail') === inRail && (dir === 'down' ? b.top >= a.bottom - 8 : b.bottom <= a.top + 8));
  // on TV the banner stays put at the top while the rows scroll under it, so its buttons are always 'just above':
  // going up from a row, the row above comes first (even scrolled out of view) and the banner only after the first row
  if (dir === 'up' && !document.activeElement?.closest('.hero')) {
    const rows = ahead.filter(({ el }) => !el.closest('.hero'));
    if (rows.length) ahead = rows;
  }
  // the pinned banner is always the top of the page: going down from a row never lands in it, even when the row
  // has slid partly under the banner and the banner's buttons measure as 'below' the poster
  if (dir === 'down' && !document.activeElement?.closest('.hero')) {
    ahead = ahead.filter(({ el }) => !el.closest('.hero'));
  }
  // Settings: the group list is a column of its own, never the next stop below or above a setting
  const list = document.activeElement?.closest('.set-nav-list') || null;
  ahead = ahead.filter(({ el }) => el.closest('.set-nav-list') === list);
  if (!ahead.length) return null;
  // series page: down from the buttons goes to the open season, not to 'mark season as watched' (one OK marks it all)
  if (dir === 'down' && document.activeElement?.closest('.detail-actions')) {
    const tab = ahead.find(({ el }) => el.matches('.season-tabs .active'));
    if (tab) return tab.el;
  }
  const nearest = Math.min(...ahead.map(({ r }) => Math.max(0, gapOf(r))));
  // the next line: everything starting within a short distance of the nearest item
  const line = ahead.filter(({ r }) => Math.max(0, gapOf(r)) <= nearest + 40);
  const x = stickyX ?? ca.x;
  let best: HTMLElement | null = null, bestD = Infinity;
  for (const { el, r } of line) {
    const d = r.left <= x && x <= r.right ? 0 : Math.min(Math.abs(r.left - x), Math.abs(r.right - x));
    if (d < bestD) { bestD = d; best = el; }
  }
  stickyX = x;
  // coming up into the banner from the rows: its main button (Play), like Netflix TV
  if (best && dir === 'up' && best.closest('.hero') && !document.activeElement?.closest('.hero')) {
    return best.closest('.hero')!.querySelector<HTMLElement>('.btn-primary:not([disabled])') || best;
  }
  // entering the seasons line lands on the open season
  const tabs = best?.closest('.season-tabs');
  if (best && tabs && !tabs.contains(document.activeElement)) {
    const open = ahead.find(({ el }) => tabs.contains(el) && el.classList.contains('active'));
    if (open) return open.el;
  }
  return best ? rowEntry(best) : best;
}

function pickHorizontal(
  dir: 'left' | 'right',
  a: DOMRect,
  all: { el: HTMLElement; r: DOMRect }[],
  allowRail: boolean,
): HTMLElement | null {
  const docDir = document.documentElement.dir || 'rtl';
  const inRail = !!document.activeElement?.closest('.tv-rail');
  const candidates: NavCandidate<HTMLElement>[] = all.map(({ el, r }) => ({
    el,
    r,
    inRail: !!el.closest('.tv-rail'),
    active: el.classList.contains('active'),
  }));
  const railCandidates = allowRail ? getRailItems(document) : [];
  const picked = pickHorizontalCandidate({
    dir,
    docDir,
    curRect: a,
    inRail,
    candidates,
    railCandidates,
    viewportHeight: innerHeight,
    allowRail,
  });
  if (picked) return picked;
  if (inRail && dir !== railDirection(docDir)) {
    return pickMainFocusTarget(document, true);
  }
  return null;
}

/** Pure: horizontal scroll delta to align a focused row card with the track's start padding (never clipping its focus ring). */
export function computeTrackScrollDx(opts: {
  rtl: boolean;
  cardLeft: number;
  cardRight: number;
  trackLeft: number;
  trackRight: number;
  padStart: number;
}): number {
  const pad = Math.max(16, opts.padStart || 0);
  return opts.rtl
    ? opts.cardRight - (opts.trackRight - pad)
    : opts.cardLeft - (opts.trackLeft + pad);
}

/**
 * Keep the screen calm, like a TV app: all geometry reads happen before any scroll writes
 * to avoid layout thrashing on Android TV WebViews.
 */
export function placeOnScreen(el: HTMLElement) {
  const track = el.closest<HTMLElement>('.row-track');
  if (track) {
    rowMemory.set(track, el);
    const rtl = document.documentElement.dir === 'rtl';
    const tr = track.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const section = el.closest<HTMLElement>('section.row, .row') || track;
    const top = section.getBoundingClientRect().top;
    const pinned = document.querySelector<HTMLElement>('.tv-pinned-hero .hero');
    const at = pinned ? pinned.getBoundingClientRect().height + 12 : window.innerHeight * 0.34;
    const curY = window.scrollY;
    const cs = getComputedStyle(track);
    const padStart = parseFloat(rtl ? cs.paddingRight : cs.paddingLeft) || 0;
    const dx = computeTrackScrollDx({
      rtl,
      cardLeft: r.left,
      cardRight: r.right,
      trackLeft: tr.left,
      trackRight: tr.right,
      padStart,
    });
    const targetY = Math.max(0, curY + top - at);
    // Writes after all reads
    if (Math.abs(dx) > 1) track.scrollBy({ left: dx, behavior: 'auto' });
    if (Math.abs(targetY - curY) > 2) window.scrollTo({ top: targetY, behavior: 'auto' });
    return;
  }
  if (el.closest('.hero')) {
    if (window.scrollY > 2) window.scrollTo({ top: 0, behavior: 'auto' });
    return;
  }
  if (el.closest('.tv-rail')) return;
  const scrollBox = el.closest<HTMLElement>('.pl-menu, .sheet-body, .discover-menu, .discover-year-list, .set-choice-list, .spot-modal-body, .discover-col-body');
  if (scrollBox) {
    el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    return;
  }
  const r = el.getBoundingClientRect();
  if (r.top < 80 || r.bottom > window.innerHeight - 40) {
    window.scrollTo({ top: Math.max(0, window.scrollY + r.top - window.innerHeight * 0.34), behavior: 'auto' });
  }
}

/** Fast O(1) horizontal move within a .row-track without scanning 400+ DOM nodes. */
function fastRowMove(cur: HTMLElement, dir: 'left' | 'right'): 'moved' | 'edge-start' | 'edge-end' | 'none' {
  const track = cur.closest('.row-track');
  if (!track) return 'none';
  const items = [...track.querySelectorAll<HTMLElement>(ROW_ITEM_SEL)];
  const idx = items.indexOf(cur);
  if (idx < 0) return 'none';
  const rtl = document.documentElement.dir === 'rtl';
  const step = (dir === 'left') === rtl ? 1 : -1;
  const nextIdx = idx + step;
  if (nextIdx >= 0 && nextIdx < items.length) {
    stickyX = null;
    focusItem(items[nextIdx]);
    placeOnScreen(items[nextIdx]);
    return 'moved';
  }
  return step < 0 ? 'edge-start' : 'edge-end';
}

/** Pure: the row next to `cur` in `dir`, or null when the spatial picker must decide (no row there, it is still
 *  loading, or some other control sits between the two rows). */
export function pickAdjacentRow<R>(
  rows: readonly R[],
  cur: R,
  dir: 'up' | 'down',
  hasItems: (row: R) => boolean,
  blocked: (from: R, to: R) => boolean,
): R | null {
  const i = rows.indexOf(cur);
  if (i < 0) return null;
  const next = rows[i + (dir === 'down' ? 1 : -1)];
  if (next === undefined || !hasItems(next)) return null;
  return blocked(cur, next) ? null : next;
}

// a remote stop between two rows in document order (no layout reads: TV CPUs are slow)
function stopBetween(a: Element, b: Element): boolean {
  const [first, last] = a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? [a, b] : [b, a];
  const rowsBox = first.closest('.rows');
  if (rowsBox && rowsBox === last.closest('.rows')) {
    let start: Element | null = first;
    while (start && start.parentElement !== rowsBox) start = start.parentElement;
    let end: Element | null = last;
    while (end && end.parentElement !== rowsBox) end = end.parentElement;
    if (start && end) {
      for (let sib = start.nextElementSibling; sib && sib !== end; sib = sib.nextElementSibling) {
        for (const el of sib.querySelectorAll<HTMLElement>(FOCUSABLE)) {
          if (!isFocusableControl(el) || el.matches(TV_SKIP) || el.closest('.tv-rail')) continue;
          return true;
        }
      }
      return false;
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (first.contains(el) || last.contains(el)) continue;
    if (!(first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (!(el.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    if (!isFocusableControl(el) || el.matches(TV_SKIP) || el.closest('.tv-rail')) continue;
    return true;
  }
  return false;
}

/** Fast vertical move from a poster to the row above/below without measuring every card on the page. */
function fastVerticalRowMove(cur: HTMLElement, dir: 'up' | 'down'): HTMLElement | null {
  const row = cur.closest('.row');
  if (!row) return null;
  const firstItem = (r: Element) => r.querySelector('.row-track')?.querySelector<HTMLElement>(ROW_ITEM_SEL) || null;
  const next = pickAdjacentRow([...document.querySelectorAll('.row')], row, dir, (r) => !!firstItem(r), stopBetween);
  if (!next || (dir === 'down' && next.closest('.hero'))) return null;
  const item = firstItem(next);
  if (!item || item.offsetParent === null) return null;
  const curTrack = cur.closest('.row-track');
  if (curTrack) rowMemory.set(curTrack, cur);
  // keep the column for later moves into non-row content, like pickVertical
  if (stickyX === null) { const r = cur.getBoundingClientRect(); stickyX = r.left + r.width / 2; }
  return rowEntry(item);
}

/** Fast O(1) vertical move inside .tv-rail. */
function fastRailMove(cur: HTMLElement, dir: 'up' | 'down'): boolean {
  const rail = cur.closest('.tv-rail');
  if (!rail) return false;
  const items = getRailItems(document).map((it) => it.el);
  if (!items.length) return false;
  const idx = items.indexOf(cur);
  if (idx < 0) {
    const active = rail.querySelector<HTMLElement>('a.active');
    const fallback = (active && items.includes(active) ? active : items[0]);
    focusItem(fallback);
    return true;
  }
  const next = items[idx + (dir === 'down' ? 1 : -1)]
    // below the side menu: the app update bar
    || (dir === 'down' ? document.querySelector<HTMLElement>('.native-update button:not([disabled])') : null);
  if (!next) return false;
  focusItem(next);
  return true;
}

/** Pick the primary real focusable control for the current screen (e.g. Play button on Home / Detail). */
export function pickMainFocusTarget(root: ParentNode = document, allowRowFallback = false): HTMLElement | null {
  const selectors = [
    '.detail-actions .btn-primary:not([disabled])',
    '.detail-actions button:not([disabled])',
    '.hero .btn-primary:not([disabled])',
    '.hero .hero-actions button:not([disabled])',
    '.set-nav-btn.on',
    '.diary-today-btn',
    '.tv-search-bar input',
    '.grid a.card, .discover-grid a.card, .discover-pill',
  ];
  if (allowRowFallback) {
    selectors.push('.row-track a.card, .row-track .wcard-inner, .row-track .mlcard-link');
  }
  for (const sel of selectors) {
    const el = root.querySelector<HTMLElement>(sel);
    if (el && isFocusableControl(el) && el.offsetParent !== null) return el;
  }
  return null;
}

export function moveFocus(dir: 'up' | 'down' | 'left' | 'right', scope?: ParentNode): boolean {
  const curDir = document.documentElement.dir || 'rtl';
  if (curDir !== lastDir) {
    stickyX = null;
    lastDir = curDir;
  }
  const cur = document.activeElement as HTMLElement | null;
  const activeOverlay = scope ? null : activeOverlayScope();
  const effectiveScope: ParentNode = scope || activeOverlay || document;

  // Fast O(1) paths when no modal is open
  if (!scope && !activeOverlay && cur && cur !== document.body && cur.isConnected) {
    if ((dir === 'left' || dir === 'right') && cur.closest('.row-track')) {
      const res = fastRowMove(cur, dir);
      if (res === 'moved') return true;
      if (res === 'edge-end') return false; // end of row: never jump to another row sideways
      // edge-start: enter .tv-rail deterministically
      const railTarget = pickRailTarget(cur.getBoundingClientRect(), getRailItems(document));
      if (railTarget) {
        stickyX = null;
        focusItem(railTarget);
        return true;
      }
      return false;
    }
    if ((dir === 'up' || dir === 'down') && cur.closest('.tv-rail')) {
      return fastRailMove(cur, dir);
    }
    // row to row: remembered poster (or the row's first on-screen one); spatial pickVertical stays the fallback
    if ((dir === 'up' || dir === 'down') && cur.closest('.row-track')) {
      const next = fastVerticalRowMove(cur, dir);
      if (next) {
        focusItem(next);
        placeOnScreen(next);
        return true;
      }
    }
  }

  // only items within about two screens of here are candidates (measured once each)
  const margin = innerHeight * 1.5;
  const all: { el: HTMLElement; r: DOMRect }[] = [];
  // up / down: a row is one stop (rowEntry picks the poster), so it is measured once. Measuring each poster made the
  // browser lay out every row waiting off screen: 200 ms for the first press after the app opened
  const curTrack = cur?.closest('.row-track') || null;
  const rowsSeen = new Set<Element>();
  for (const el of effectiveScope.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (el === cur || !isFocusableControl(el)) continue;
    if (el.tagName === 'BUTTON' && el.closest('.wcard, .card') && !el.classList.contains('wcard-inner')) continue;
    if (el.matches(TV_SKIP)) continue;
    // the update bar floats over the page: reached from the bottom of the side menu, never on the way between two controls
    if (el.closest('.native-update')) continue;
    const track = dir === 'up' || dir === 'down' ? el.closest('.row-track') : null;
    if (track && track !== curTrack && el.matches(ROW_ITEM_SEL)) {
      if (rowsSeen.has(track)) continue;
      rowsSeen.add(track);
      const box = (track.closest('.row') || track).getBoundingClientRect();
      if (box.height < 4 || box.bottom < -margin || box.top > innerHeight + margin) continue;
      // off screen the row's own box is enough; its inside is not laid out yet
      all.push({ el, r: box.bottom > 0 && box.top < innerHeight ? track.getBoundingClientRect() : box });
      continue;
    }
    const r = el.getBoundingClientRect();
    if (r.bottom < -margin || r.top > innerHeight + margin) continue;
    if (visible(el, r)) all.push({ el, r });
  }
  if (!all.length) return false;
  const curInScope = !!cur && cur !== document.body && cur.isConnected && isFocusableControl(cur)
    && (effectiveScope === document || (effectiveScope instanceof Node && effectiveScope.contains(cur)));
  if (!curInScope) {
    if (effectiveScope === document) {
      const mainTarget = pickMainFocusTarget(document, true);
      if (mainTarget) {
        focusItem(mainTarget);
        placeOnScreen(mainTarget);
        return true;
      }
      const nonRail = all.find(({ el, r }) => !el.closest('.tv-rail') && r.top >= 0 && r.top < innerHeight)
        || all.find(({ el }) => !el.closest('.tv-rail'));
      if (nonRail) {
        focusItem(nonRail.el);
        placeOnScreen(nonRail.el);
        return true;
      }
    }
    const first = all.find(({ r }) => r.top >= 0 && r.top < innerHeight) || all[0];
    focusItem(first.el);
    placeOnScreen(first.el);
    return true;
  }
  const a = cur.getBoundingClientRect();
  const ca = center(a);
  const allowRail = !scope && !activeOverlay;
  const best = dir === 'up' || dir === 'down' ? pickVertical(dir, a, ca, all) : pickHorizontal(dir, a, all, allowRail);
  if (dir === 'left' || dir === 'right') stickyX = null;
  if (!best && dir === 'down' && !scope && !activeOverlay) {
    // the next row is still loading (a grey placeholder can't take focus): bring it on screen so it loads,
    // rather than swallowing the press; the next Down lands on it
    const pending = [...document.querySelectorAll<HTMLElement>('.row')].find((row) => row.getBoundingClientRect().top > a.bottom - 4 && !row.querySelector(FOCUSABLE));
    if (pending) {
      // on Home the banner is pinned: centring the loading row would push the focused poster up under the banner,
      // so keep the focused row just below the banner (the loading row sits right under it, on screen)
      if (cur.closest('.row-track') && document.querySelector('.tv-pinned-hero .hero')) placeOnScreen(cur);
      else pending.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      return true;
    }
  }
  if (!best) return false;
  focusItem(best);
  // instant scrolling: smooth scrolling on a TV piles up frames and feels laggy
  placeOnScreen(best);
  return true;
}

/** Pure helper so TV zoom rules can be unit-tested: never zoom while player is open or viewport is already >= 1500px. */
export function computeTvZoom(innerWidth: number, clientWidth: number, playerOpen: boolean): string {
  if (playerOpen) return '';
  const effectiveWidth = Math.max(innerWidth || 0, clientWidth || 0);
  if (effectiveWidth <= 0 || effectiveWidth >= 1500) return '';
  return Math.max(0.5, effectiveWidth / 1600).toFixed(3);
}

let tvPlayerActive = false;

/**
 * TVs report a small CSS width (a 4K panel is often ~960 px), which makes the app giant: 3 posters a
 * row, the top bar overlapping the banner. Zoom only when viewport meta did NOT already widen layout to >=1500px,
 * and NEVER while the player is open (video shrinks or mismatches display size under CSS zoom).
 */
export function fitTvScreen() {
  const playerOpen = tvPlayerActive || Boolean(document.querySelector('.player, .tv-trailer-modal'));
  const zoom = computeTvZoom(window.innerWidth, document.documentElement.clientWidth, playerOpen);
  if (document.documentElement.style.zoom !== zoom) {
    document.documentElement.style.zoom = zoom;
  }
}

/** Synchronously toggle TV player fullscreen viewport state before Player measures its box. */
export function setTvPlayerViewport(active: boolean) {
  tvPlayerActive = active;
  if (!document.documentElement.classList.contains('tv')) return;
  if (active) {
    document.documentElement.style.zoom = '';
  } else {
    fitTvScreen();
  }
}

let focusMainTimer = 0;
let focusMainGen = 0;
const lastFocusByHash = new Map<string, string>();

/**
 * Restore focus after closing an overlay or switching screens in TV mode.
 * Prefers `prev` if it is a valid, visible focusable control (outside overlays and, unless
 * `allowRail` is true, outside `.tv-rail`), otherwise lands on the page's primary control
 * (e.g. the banner's Play button on Home or Play on Detail).
 */
export function restoreTvFocus(prev?: HTMLElement | null, opts: { allowRail?: boolean; immediate?: boolean; useLastFocus?: boolean } = {}) {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains('tv')) return;
  window.clearTimeout(focusMainTimer);
  const myGen = ++focusMainGen;
  let tries = 0;

  const pick = () => {
    if (myGen !== focusMainGen) return;
    const hash = location.hash || '#/';
    if (hash.startsWith('#/watch') || hash.startsWith('#/torrent-play')) return;
    if (document.querySelector('.player')) {
      // Player is still unmounting after replaceState navigation back to Detail: retry shortly
      if (++tries < 60) focusMainTimer = window.setTimeout(pick, 80);
      return;
    }
    if (activeOverlayScope()) return;

    if (
      prev &&
      prev.isConnected &&
      prev.offsetParent !== null &&
      isFocusableControl(prev) &&
      (opts.allowRail || !prev.closest('.tv-rail'))
    ) {
      focusItem(prev);
      return;
    }

    const cur = document.activeElement as HTMLElement | null;
    if (cur && cur !== document.body && cur.isConnected && cur.offsetParent !== null && isFocusableControl(cur) && !cur.closest('.tv-rail')) return;

    if (opts.useLastFocus) {
      const back = lastFocusByHash.get(location.hash || '#/');
      const again = back ? document.querySelector<HTMLElement>(`a[href="${CSS.escape(back)}"]`) : null;
      if (again && again.offsetParent !== null && isFocusableControl(again)) {
        focusItem(again);
        placeOnScreen(again);
        return;
      }
    }

    const target = pickMainFocusTarget(document, tries >= 10);
    if (target) {
      focusItem(target);
      return;
    }
    if (++tries < 60) focusMainTimer = window.setTimeout(pick, 150);
  };

  if (opts.immediate) {
    focusMainTimer = window.setTimeout(pick, 0);
  } else {
    focusMainTimer = window.setTimeout(pick, 220);
  }
}

/**
 * Unified TV Back runner used by browser Escape/GoBack/BrowserBack so browser TV mode
 * matches Android MainActivity.java's Back behavior: dispatch ac-back first, otherwise step back one page.
 */
export function triggerTvBack(): boolean {
  if (typeof window === 'undefined') return false;
  const acBack = (window as any).__acBack;
  const handled = typeof acBack === 'function'
    ? Boolean(acBack())
    : !window.dispatchEvent(new CustomEvent('ac-back', { cancelable: true }));
  if (handled) return true;
  if (isHomeHash(location.hash || '#/')) return false;
  const before = location.href;
  history.back();
  window.setTimeout(() => { if (location.href === before) location.hash = '#/'; }, 250);
  return true;
}

export function startTvNav() {
  if (!isTV()) {
    // a TV the browser checks missed: Android says so; reload once so every screen starts in TV mode
    void confirmTvNatively().then((tv) => { if (tv) location.reload(); });
    return;
  }
  document.documentElement.classList.add('tv');
  startDecodeAhead();
  // APK 1.6+: lay the page out 1600 px wide through the viewport (no CSS zoom needed). Older APKs
  // ignore it and keep innerWidth small, so fitTvScreen zooms only after checking layout width.
  if (window.innerWidth < 1500) {
    const meta = document.querySelector('meta[name="viewport"]');
    const scale = (window.innerWidth / 1600).toFixed(4);
    meta?.setAttribute('content', `width=1600, initial-scale=${scale}, minimum-scale=${scale}, maximum-scale=${scale}, user-scalable=no, viewport-fit=cover`);
  }
  // Defer zoom fallback slightly so WebView can apply the meta viewport first without double-shrinking
  window.setTimeout(fitTvScreen, 120);
  window.setTimeout(fitTvScreen, 400);
  window.addEventListener('resize', fitTvScreen);
  // a locked field gets its own state back when the remote leaves it
  document.addEventListener('focusout', (e) => {
    const t = e.target as HTMLElement;
    if (isTextField(t) && t.dataset.tvLock) { delete t.dataset.tvLock; t.readOnly = false; }
  }, true);
  // each screen remembers the title you were on: Back from a title page lands on the same poster (Netflix TV)
  // Also guard against focus ever landing on a non-control container (e.g. <nav class="tv-rail">, <div>).
  let redirectingFocus = false;
  document.addEventListener('focusin', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      !redirectingFocus &&
      target !== document.body &&
      target !== document.documentElement &&
      target.tagName !== 'IFRAME' &&
      !isFocusableControl(target)
    ) {
      redirectingFocus = true;
      try {
        const rail = target.closest('.tv-rail');
        if (rail) {
          const railBtn = rail.querySelector<HTMLElement>('a.active, a[href], button:not([disabled])');
          if (railBtn && isFocusableControl(railBtn)) { focusItem(railBtn); return; }
        }
        const overlay = activeOverlayScope();
        if (overlay) {
          for (const el of overlay.querySelectorAll<HTMLElement>(FOCUSABLE)) {
            if (isFocusableControl(el) && el.offsetParent !== null) { focusItem(el); return; }
          }
        }
        for (const el of target.querySelectorAll<HTMLElement>(FOCUSABLE)) {
          if (isFocusableControl(el) && el.offsetParent !== null) { focusItem(el); return; }
        }
        restoreTvFocus(null, { immediate: true });
      } finally {
        redirectingFocus = false;
      }
      return;
    }
    const a = target.closest?.('a[href]') as HTMLAnchorElement | null;
    if (a && a.closest('.row-track, .grid, .discover-grid') && !location.hash.startsWith('#/watch')) {
      lastFocusByHash.set(location.hash || '#/', a.getAttribute('href') || '');
    }
  });
  const focusMain = () => {
    const hash = location.hash || '#/';
    restoreTvFocus(null, { useLastFocus: !hash.startsWith('#/title/') });
  };
  let lastExitBackAt = 0;
  let lastMoveAt = 0;
  const onRouteChange = () => {
    lastExitBackAt = 0;
    focusMain();
  };
  window.addEventListener('hashchange', onRouteChange);
  window.addEventListener('ac-route', onRouteChange);
  window.addEventListener('ac-back', (e) => {
    if (e.defaultPrevented) return;
    // Open overlays/player handle ac-back themselves; never hijack them here
    if (document.querySelector('.player')) return;
    const overlay = activeOverlayScope();
    if (overlay) {
      // ProfileMenu (.profile-dropdown) closes on outside mousedown; close it cleanly on Back without touching Profiles.tsx
      if (overlay.matches('.profile-dropdown')) {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        const btn = document.querySelector<HTMLElement>('.tv-rail-profile .profile-menu-btn');
        if (btn && isFocusableControl(btn)) focusItem(btn);
        e.preventDefault();
      }
      return;
    }
    const cur = document.activeElement as HTMLElement | null;
    const inRail = !!cur?.closest('.tv-rail');
    const now = Date.now();
    const action = resolveTvBackAction({
      hash: location.hash || '#/',
      scrollY: window.scrollY,
      inRail,
      now,
      lastExitBackAt,
    });
    if (action === 'scroll-top') {
      lastExitBackAt = 0;
      window.scrollTo({ top: 0, behavior: 'auto' });
      const top = pickMainFocusTarget(document, true);
      if (top) focusItem(top);
      e.preventDefault();
      return;
    }
    if (action === 'focus-rail') {
      lastExitBackAt = 0;
      const here = document.querySelector<HTMLElement>('.tv-rail a.active') || document.querySelector<HTMLElement>('.tv-rail a[href]');
      if (here && isFocusableControl(here)) { focusItem(here); e.preventDefault(); }
      return;
    }
    if (action === 'confirm-exit') {
      lastExitBackAt = now;
      window.dispatchEvent(new CustomEvent('tv-exit-prompt'));
      e.preventDefault();
      return;
    }
    lastExitBackAt = 0;
  });
  window.setTimeout(focusMain, 1200);
  // Browser TV mode: Escape / GoBack / BrowserBack behave identically to Android TV remote Back.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented) return;
    if (e.key !== 'Escape' && e.key !== 'GoBack' && e.key !== 'BrowserBack') return;
    if (document.querySelector('.player')) return; // Player.tsx handles its own Escape / fullscreen exit
    if (document.querySelector('.pg-screen .pg-tile.managing')) return; // ProfilePicker exits manage mode
    if (!triggerTvBack()) exitTizenApp();
    e.preventDefault();
    e.stopImmediatePropagation();
  }, false);
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (isTextField(t) && t.dataset.tvLock && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); e.stopPropagation();
      unlockField(t);
      return;
    }
    if (isTextField(t) && t.dataset.tvLock && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      if (moveFocus(e.key === 'ArrowLeft' ? 'left' : 'right')) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;

    const dir = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : null;
    if (!dir) return;
    if (!document.querySelector('.player, .tv-trailer-modal')) {
      const now = performance.now();
      if (skipRepeat({ repeat: e.repeat, now, stamp: e.timeStamp, lastMoveAt })) { e.preventDefault(); e.stopPropagation(); return; }
      lastMoveAt = now;
    }

    // Web player: trap focus inside open player overlays (.pl-menu / .sheet / .quality-gate);
    // otherwise let Player.tsx own TV remote controls (OK play/pause, Left/Right seek, Up/Down controls & tracks).
    const player = document.querySelector('.player');
    if (player) {
      const playerOverlay = activeOverlayScope(player);
      if (playerOverlay) {
        // a closed <select> (Episodes season) never keeps Up/Down: OK opens its picker, arrows leave it
        moveFocus(dir, playerOverlay);
        e.preventDefault(); e.stopPropagation();
      }
      return;
    }

    // TV fullscreen trailer player owns remote Left/Right/Up/Down/OK/Back itself
    if (document.querySelector('.tv-trailer-modal')) return;

    // on the featured banner (when no modal is open), left / right change the film
    const overlay = activeOverlayScope();
    if (!overlay) {
      const hero = (document.activeElement as HTMLElement | null)?.closest?.('.hero');
      if ((dir === 'left' || dir === 'right') && hero) {
        if (moveFocus(dir, hero)) { e.preventDefault(); e.stopPropagation(); return; }
        // At start edge of hero actions: allow entering .tv-rail before stepping banner
        const docDir = document.documentElement.dir || 'rtl';
        const rtl = docDir === 'rtl';
        if (dir === railDirection(docDir)) {
          const activeEl = document.activeElement as HTMLElement | null;
          const here = pickRailTarget(activeEl ? activeEl.getBoundingClientRect() : null, getRailItems(document));
          if (here) { focusItem(here); e.preventDefault(); e.stopPropagation(); return; }
        }
        window.dispatchEvent(new CustomEvent('hero-step', { detail: (dir === 'left') === rtl ? 1 : -1 }));
        e.preventDefault(); e.stopPropagation();
        return;
      }
    }

    // always ours: if nothing is in that direction the focus stays put (the web view would jump anywhere)
    moveFocus(dir, overlay || undefined);
    e.preventDefault(); e.stopPropagation();
  }, true);
}
