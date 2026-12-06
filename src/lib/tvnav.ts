// Remote-control navigation for Android TV: the arrow keys move focus to the nearest item in that
// direction (by position on screen), OK presses it, and the focused item is clearly highlighted.
const TV_UA = /\b(Android TV|GoogleTV|Google TV|AFT\w*|BRAVIA|SmartTV|SMART-TV|Tizen|WebOS|HbbTV|Chromecast)\b/i;

export function isTV() {
  try { if (localStorage.getItem('ac-tv') === '1') return true; } catch { /* ignore */ }
  if (TV_UA.test(navigator.userAgent) || new URLSearchParams(location.search).has('tv')) return true;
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

// shown on the TV but not stops for the remote: ratings, cast and crew names, outside links
const TV_SKIP = '.rating.link, .person-link, a[target="_blank"], [data-tv-skip]';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

// cheap checks only: this runs on every remote press over hundreds of posters (TV CPUs are slow)
function visible(el: HTMLElement, r: DOMRect) {
  if (r.width < 4 || r.height < 4) return false;
  return el.offsetParent !== null || getComputedStyle(el).position === 'fixed';
}

// Passing over a text field with the remote must not open the keyboard (or jump to the search page):
// it is focused read-only, and OK unlocks it.
const TEXT_INPUT = /^(text|search|email|url|password|tel|number)$/;
function isTextField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_INPUT.test((el as HTMLInputElement).type || 'text')));
}
function focusItem(el: HTMLElement) {
  if (isTextField(el) && !el.readOnly) { el.readOnly = true; el.dataset.tvLock = '1'; }
  el.focus({ preventScroll: true });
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
// each row remembers the poster you were on, so coming back up/down lands on it (Netflix)
const rowMemory = new WeakMap<Element, HTMLElement>();

function rowEntry(el: HTMLElement): HTMLElement {
  const track = el.closest('.row-track');
  if (!track) return el;
  const remembered = rowMemory.get(track);
  if (remembered && remembered.isConnected && track.contains(remembered)) return remembered;
  // first time: the first poster at the row's start that is on screen
  const rtl = document.documentElement.dir === 'rtl';
  const tr = track.getBoundingClientRect();
  const cards = [...track.querySelectorAll<HTMLElement>('a.card, .wcard-inner, .mlcard, [data-row-item]')].filter((c) => {
    const r = c.getBoundingClientRect();
    return r.width > 4 && r.right > tr.left - 2 && r.left < tr.right + 2;
  });
  if (!cards.length) return el;
  cards.sort((a, b) => (rtl ? b.getBoundingClientRect().right - a.getBoundingClientRect().right : a.getBoundingClientRect().left - b.getBoundingClientRect().left));
  return cards[0];
}

function pickVertical(dir: 'up' | 'down', a: DOMRect, ca: { x: number; y: number }, all: { el: HTMLElement; r: DOMRect }[]): HTMLElement | null {
  const gapOf = (b: DOMRect) => (dir === 'down' ? b.top - a.bottom : a.top - b.bottom);
  // only items fully past this one (an item beside it, e.g. the side rail, is not the next row)
  const inRail = !!document.activeElement?.closest('.tv-rail');
  const ahead = all.filter(({ el, r: b }) => !!el.closest('.tv-rail') === inRail && (dir === 'down' ? b.top >= a.bottom - 8 : b.bottom <= a.top + 8));
  if (!ahead.length) return null;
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
    return best.closest('.hero')!.querySelector<HTMLElement>('.btn-primary') || best;
  }
  return best ? rowEntry(best) : best;
}

function pickHorizontal(dir: 'left' | 'right', a: DOMRect, ca: { x: number; y: number }, all: { el: HTMLElement; r: DOMRect }[]): HTMLElement | null {
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const { el, r: b } of all) {
    const cb = center(b);
    const dx = cb.x - ca.x;
    if (dir === 'right' ? (b.left < a.right - 4 && dx <= 4) : (b.right > a.left + 4 && dx >= -4)) continue;
    const along = Math.abs(dx);
    // same row first: items overlapping this one vertically
    const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    const sameRow = overlap > Math.min(a.height, b.height) * 0.4;
    // the end of a row is the end: never jump to another row sideways
    if (!sameRow) continue;
    const score = along + Math.abs(cb.y - ca.y) * 3;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) return best;
  // into or out of the side rail: the nearest item on that side, whatever its height
  const inRail = !!document.activeElement?.closest('.tv-rail');
  for (const { el, r: b } of all) {
    const cb = center(b);
    const dx = cb.x - ca.x;
    if (dir === 'right' ? dx <= 4 : dx >= -4) continue;
    if (!!el.closest('.tv-rail') === inRail) continue;
    const score = Math.abs(cb.y - ca.y) + Math.abs(dx) * 0.2 + (b.top < 0 || b.bottom > innerHeight ? 5000 : 0);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}

/**
 * Keep the screen calm, like a TV app: a row's poster slides the row so it sits at the row's start, and
 * the focused row is put at the same height every time (the banner at the top scrolls fully up).
 */
function placeOnScreen(el: HTMLElement) {
  const track = el.closest<HTMLElement>('.row-track');
  if (track) {
    rowMemory.set(track, el);
    const rtl = getComputedStyle(track).direction === 'rtl';
    const tr = track.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pad = 4;
    const dx = rtl ? r.right - (tr.right - pad) : r.left - (tr.left + pad);
    if (Math.abs(dx) > 1) track.scrollBy({ left: dx, behavior: 'auto' });
    const section = el.closest<HTMLElement>('section.row, .row') || track;
    const top = section.getBoundingClientRect().top;
    // with the banner pinned at the top (home), the row sits right under it
    const pinned = document.querySelector<HTMLElement>('.tv-pinned-hero .hero');
    const at = pinned ? pinned.getBoundingClientRect().height + 8 : window.innerHeight * 0.34;
    window.scrollTo({ top: Math.max(0, window.scrollY + top - at), behavior: 'auto' });
    return;
  }
  if (el.closest('.hero')) { window.scrollTo({ top: 0, behavior: 'auto' }); return; }
  if (el.closest('.tv-rail')) return;
  const r = el.getBoundingClientRect();
  if (r.top < 80 || r.bottom > window.innerHeight - 40) {
    window.scrollTo({ top: Math.max(0, window.scrollY + r.top - window.innerHeight * 0.34), behavior: 'auto' });
  }
}

export function moveFocus(dir: 'up' | 'down' | 'left' | 'right', scope: ParentNode = document): boolean {
  const cur = document.activeElement as HTMLElement | null;
  // only items within about two screens of here are candidates (measured once each)
  const margin = innerHeight * 1.5;
  const all: { el: HTMLElement; r: DOMRect }[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (el === cur || el.tabIndex < 0) continue;
    if (el.tagName === 'BUTTON' && el.closest('.wcard, .card') && !el.classList.contains('wcard-inner')) continue;
    if (el.matches(TV_SKIP)) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < -margin || r.top > innerHeight + margin) continue;
    if (visible(el, r)) all.push({ el, r });
  }
  if (!all.length) return false;
  if (!cur || cur === document.body) {
    const first = all.find(({ r }) => r.top >= 0 && r.top < innerHeight) || all[0];
    focusItem(first.el);
    return true;
  }
  const a = cur.getBoundingClientRect();
  const ca = center(a);
  const best = dir === 'up' || dir === 'down' ? pickVertical(dir, a, ca, all) : pickHorizontal(dir, a, ca, all);
  if (dir === 'left' || dir === 'right') stickyX = null;
  if (!best) return false;
  focusItem(best);
  // instant scrolling: smooth scrolling on a TV piles up frames and feels laggy
  placeOnScreen(best);
  return true;
}

/**
 * TVs report a small CSS width (a 4K panel is often ~960 px), which makes the app giant: 3 posters a
 * row, the top bar overlapping the banner. Zoom the page so it lays out like a 1600 px wide screen.
 */
export function fitTvScreen() {
  // no zoom while the player is open: old TV webviews do not zoom video, it shrank into a corner
  if (document.querySelector('.player')) { document.documentElement.style.zoom = ''; return; }
  const w = window.innerWidth; // CSS zoom does not change innerWidth
  const zoom = w < 1500 ? Math.max(0.5, w / 1600) : 1;
  document.documentElement.style.zoom = zoom === 1 ? '' : zoom.toFixed(3);
}

export function startTvNav() {
  if (!isTV()) {
    // a TV the browser checks missed: Android says so; reload once so every screen starts in TV mode
    void confirmTvNatively().then((tv) => { if (tv) location.reload(); });
    return;
  }
  document.documentElement.classList.add('tv');
  // APK 1.6+: lay the page out 1600 px wide through the viewport (no CSS zoom needed). Older APKs
  // ignore it and keep innerWidth small, so fitTvScreen still zooms there.
  if (window.innerWidth < 1500) {
    const meta = document.querySelector('meta[name="viewport"]');
    // a fixed scale too, or the web view keeps its 1:1 zoom and shows a corner of the page
    const scale = (window.innerWidth / 1600).toFixed(4);
    meta?.setAttribute('content', `width=1600, initial-scale=${scale}, minimum-scale=${scale}, maximum-scale=${scale}, user-scalable=no, viewport-fit=cover`);
  }
  fitTvScreen();
  window.setTimeout(fitTvScreen, 300);
  window.addEventListener('resize', fitTvScreen);
  // a locked field gets its own state back when the remote leaves it
  document.addEventListener('focusout', (e) => {
    const t = e.target as HTMLElement;
    if (isTextField(t) && t.dataset.tvLock) { delete t.dataset.tvLock; t.readOnly = false; }
  }, true);
  // a new screen starts on its main action (Play on a title page), like Stremio and Netflix
  // each screen remembers the title you were on: Back from a title page lands on the same poster (Netflix TV)
  const lastFocus = new Map<string, string>();
  document.addEventListener('focusin', (e) => {
    const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (a && a.closest('.row-track, .grid') && !location.hash.startsWith('#/watch')) lastFocus.set(location.hash || '#/', a.getAttribute('href') || '');
  });
  const focusMain = () => {
    let tries = 0;
    const pick = () => {
      const cur = document.activeElement as HTMLElement | null;
      if (cur && cur !== document.body && cur.offsetParent !== null && !cur.closest('.tv-rail')) return;
      const back = lastFocus.get(location.hash || '#/');
      const again = back ? document.querySelector<HTMLElement>(`a[href="${CSS.escape(back)}"]`) : null;
      if (again) { focusItem(again); placeOnScreen(again); return; }
      // Play first; a row's first title only when the screen has no main action (after ~3 s)
      const target = document.querySelector<HTMLElement>('.detail-actions .btn-primary') || document.querySelector<HTMLElement>('.hero .btn-primary')
        || (tries >= 12 ? document.querySelector<HTMLElement>('.row-track .card') : null);
      if (target) { target.focus({ preventScroll: true }); return; }
      if (++tries < 80) window.setTimeout(pick, 250);
    };
    window.setTimeout(pick, 300);
  };
  window.addEventListener('hashchange', focusMain);
  window.addEventListener('ac-back', (e) => {
    if (document.querySelector('.player, .modal, .pl-menu')) return;
    const cur = document.activeElement as HTMLElement | null;
    const listScreen = /^#\/(?:movies|series|anime|list|search)?(?:\?.*)?$/.test(location.hash || '#/');
    if (!listScreen) return; // a title page: Back goes back to where you came from
    if (window.scrollY > 40 && !cur?.closest('.tv-rail')) {
      // deep in the rows: Back brings you to the top
      window.scrollTo({ top: 0, behavior: 'auto' });
      const top = document.querySelector<HTMLElement>('.hero .btn-primary') || document.querySelector<HTMLElement>('.row-track a.card, .row-track .wcard-inner');
      if (top) focusItem(top);
      e.preventDefault();
      return;
    }
    if (!cur?.closest('.tv-rail')) {
      // at the top: Back opens the side menu on this screen's item
      const here = document.querySelector<HTMLElement>('.tv-rail a.active') || document.querySelector<HTMLElement>('.tv-rail a');
      if (here) { here.focus({ preventScroll: true }); e.preventDefault(); }
    }
  });
  window.setTimeout(focusMain, 1500);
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
    // the web player, the TV way: left/right seek and OK pauses (the player's own keys); Down goes into the
    // button bar, where left/right move between buttons and OK presses one; Up leaves the bar again
    const player = document.querySelector('.player');
    if (player && !document.querySelector('.pl-menu')) {
      const bar = player.querySelector<HTMLElement>('.pl-controls');
      const inBar = !!bar && !!document.activeElement && bar.contains(document.activeElement);
      if (inBar && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        moveFocus(e.key === 'ArrowLeft' ? 'left' : 'right', bar);
        e.preventDefault(); e.stopPropagation();
        return;
      }
      if (inBar && e.key === 'ArrowUp') {
        (document.activeElement as HTMLElement).blur();
        e.preventDefault(); e.stopPropagation();
        return;
      }
      if (inBar && e.key === 'Enter') return; // the focused button's own click
      if (!inBar && e.key === 'ArrowDown' && bar) {
        player.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); // show the controls
        bar.querySelector<HTMLElement>('button:not(.tv-hide)')?.focus({ preventScroll: true });
        e.preventDefault(); e.stopPropagation();
        return;
      }
      return;
    }
    const dir = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : null;
    if (!dir) return;
    // on the featured banner, left / right change the film (up / down still move between rows)
    const hero = (document.activeElement as HTMLElement | null)?.closest?.('.hero');
    if ((dir === 'left' || dir === 'right') && hero) {
      // first between the banner's own buttons; past the last one, the next / previous film
      if (moveFocus(dir, hero)) { e.preventDefault(); e.stopPropagation(); return; }
      const rtl = document.documentElement.dir === 'rtl';
      window.dispatchEvent(new CustomEvent('hero-step', { detail: (dir === 'left') === rtl ? 1 : -1 }));
      e.preventDefault(); e.stopPropagation();
      return;
    }
    // always ours: if nothing is in that direction the focus stays put (the web view would jump anywhere)
    moveFocus(dir);
    e.preventDefault(); e.stopPropagation();
  }, true);
}
