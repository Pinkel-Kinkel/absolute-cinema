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

export function moveFocus(dir: 'up' | 'down' | 'left' | 'right', scope: ParentNode = document): boolean {
  const cur = document.activeElement as HTMLElement | null;
  // only items within about two screens of here are candidates (measured once each)
  const margin = innerHeight * 1.5;
  const all: { el: HTMLElement; r: DOMRect }[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (el === cur || el.tabIndex < 0) continue;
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
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const { el, r: b } of all) {
    const cb = center(b);
    const dx = cb.x - ca.x;
    const dy = cb.y - ca.y;
    let along: number, across: number;
    if (dir === 'right') { if (b.left < a.right - 4 && dx <= 4) continue; along = dx; across = Math.abs(dy); }
    else if (dir === 'left') { if (b.right > a.left + 4 && dx >= -4) continue; along = -dx; across = Math.abs(dy); }
    else if (dir === 'down') { if (b.top < a.bottom - 4 && dy <= 4) continue; along = dy; across = Math.abs(dx); }
    else { if (b.bottom > a.top + 4 && dy >= -4) continue; along = -dy; across = Math.abs(dx); }
    if (along <= 0) continue;
    // stay in the same row / column when possible
    const score = along + across * (dir === 'left' || dir === 'right' ? 3 : 1.2);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (!best) return false;
  focusItem(best);
  // instant scrolling: smooth scrolling on a TV piles up frames and feels laggy
  const row = best.closest('.row-track');
  best.scrollIntoView({ block: row ? 'center' : 'nearest', inline: 'nearest', behavior: 'auto' });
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
  fitTvScreen();
  window.addEventListener('resize', fitTvScreen);
  // a locked field gets its own state back when the remote leaves it
  document.addEventListener('focusout', (e) => {
    const t = e.target as HTMLElement;
    if (isTextField(t) && t.dataset.tvLock) { delete t.dataset.tvLock; t.readOnly = false; }
  }, true);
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
    // the player handles the arrows itself (seek / volume) unless one of its menus is open
    if (document.querySelector('.player') && !document.querySelector('.pl-menu')) return;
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
    if (moveFocus(dir)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}
