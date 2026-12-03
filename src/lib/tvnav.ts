// Remote-control navigation for Android TV: the arrow keys move focus to the nearest item in that
// direction (by position on screen), OK presses it, and the focused item is clearly highlighted.
const TV_UA = /\b(Android TV|GoogleTV|Google TV|AFT\w*|BRAVIA|SmartTV|SMART-TV|Tizen|WebOS|HbbTV|Chromecast)\b/i;

export function isTV() {
  try { if (localStorage.getItem('marquee-tv') === '1') return true; } catch { /* ignore */ }
  return TV_UA.test(navigator.userAgent) || new URLSearchParams(location.search).has('tv');
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

function visible(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
}

function center(r: DOMRect) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

export function moveFocus(dir: 'up' | 'down' | 'left' | 'right', scope: ParentNode = document): boolean {
  const cur = document.activeElement as HTMLElement | null;
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e !== cur && e.tabIndex >= 0 && visible(e));
  if (!all.length) return false;
  if (!cur || cur === document.body) {
    const first = all.find((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }) || all[0];
    first.focus();
    return true;
  }
  const a = cur.getBoundingClientRect();
  const ca = center(a);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of all) {
    const b = el.getBoundingClientRect();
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
  best.focus({ preventScroll: true });
  best.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  // rows scroll sideways: keep the whole poster in view
  const row = best.closest('.row-track');
  if (row) best.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  return true;
}

export function startTvNav() {
  if (!isTV()) return;
  document.documentElement.classList.add('tv');
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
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
