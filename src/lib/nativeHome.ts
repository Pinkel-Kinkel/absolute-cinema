// TV experiment: Home is drawn by the APK with real Android views (like Stremio) instead of the web view.
// The web Home still does all the thinking; it renders tiny hidden markers whose attributes are the state,
// and this file sends them to the APK and brings the remote's actions back.
import { registerPlugin } from '@capacitor/core';
import { activeOverlayScope } from './tvnav.ts';

interface NativeHomePlugin {
  homeState(o: { json: string }): Promise<void>;
  homeHero(o: { json: string }): Promise<void>;
  homeVisible(o: { visible: boolean }): Promise<void>;
}
const KEY = 'ac-native-home';
let plugin: NativeHomePlugin | null = null;

/** The installed APK can draw Home (2.2 and up), and this is a TV. */
export function nativeHomeSupported(): boolean {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains('tv')) return false;
  const headers = (window as any).Capacitor?.PluginHeaders as { name: string; methods?: { name: string }[] }[] | undefined;
  return !!headers?.find((p) => p.name === 'CinemaNative')?.methods?.some((m) => m.name === 'homeState');
}
const subs = new Set<() => void>();
let on: boolean | null = null;
export function nativeHomeOn(): boolean {
  if (on === null) {
    let want = false;
    try { want = localStorage.getItem(KEY) === '1'; } catch { /* off */ }
    on = want && nativeHomeSupported();
  }
  return on;
}
export function setNativeHome(want: boolean) {
  try { localStorage.setItem(KEY, want ? '1' : '0'); } catch { /* this visit only */ }
  on = want && nativeHomeSupported();
  subs.forEach((f) => f());
}
export function subscribeNativeHome(cb: () => void) { subs.add(cb); return () => { subs.delete(cb); }; }

// ---------- markers ----------
export interface NhCard {
  id: string; title: string; sub?: string; img?: string; alt?: string[]; badge?: string; low?: boolean; imdb?: string; star?: string;
  progress?: number; check?: boolean; note?: string; logo?: string; newEp?: string; top?: boolean;
}
export interface NhHandlers { open?: () => void; focus?: () => void }
const handlers = new WeakMap<Element, NhHandlers>();
export function setNhHandlers(el: Element | null, h: NhHandlers) { if (el) handlers.set(el, h); }

/** Pure: the state as JSON; card markers already hold JSON, so they are joined as they are. */
export function joinState(head: Record<string, unknown>, hero: string | null, rows: { key: string; title: string; sub?: string; kind: string; cards: string[] }[]): string {
  const rowsJson = rows.filter((r) => r.cards.length).map((r) => {
    const { cards, ...meta } = r;
    return `${JSON.stringify(meta).slice(0, -1)},"cards":[${cards.join(',')}]}`;
  });
  return `${JSON.stringify({ v: 1, ...head }).slice(0, -1)},"hero":${hero || 'null'},"rows":[${rowsJson.join(',')}]}`;
}

/** Pure: rows are loaded a few ahead of the remote; `slotsBefore` = rows that load themselves up to the current one. */
export const NH_ROWS_AHEAD = 4;
export const nhRowNear = (slot: number, slotsBefore: number) => slot < slotsBefore + NH_ROWS_AHEAD;

// ---------- which rows may load ----------
let slotsBefore = 0;
const nearSubs = new Set<() => void>();
export function watchRowNear(el: Element, cb: () => void): () => void {
  const check = () => {
    const slot = [...document.querySelectorAll('[data-nh-slot]')].indexOf(el);
    if (slot < 0 || !nhRowNear(slot, slotsBefore)) return;
    nearSubs.delete(check);
    cb();
  };
  nearSubs.add(check);
  check();
  return () => { nearSubs.delete(check); };
}

// ---------- the host: publishing and the remote ----------
let root: HTMLElement | null = null;
let wanted = false; // Home is the page on screen
let shown = false;
let head: Record<string, unknown> = {};
let lastRows = '', lastHero = '';
let timer: ReturnType<typeof setTimeout> | undefined;
let focusTimer: ReturnType<typeof setTimeout> | undefined;

function publish() {
  timer = undefined;
  if (!root || !plugin || !wanted) return;
  const hero = root.querySelector('[data-nh-hero]')?.getAttribute('data-nh-hero') || null;
  const rows = [...root.querySelectorAll<HTMLElement>('[data-nh-row]')].map((r) => ({
    key: r.dataset.nhRow!, title: r.dataset.nhTitle || '', sub: r.dataset.nhSub || '', kind: r.dataset.nhKind || 'poster',
    cards: [...r.children].map((c) => c.getAttribute('data-nh-card')).filter((x): x is string => !!x),
  }));
  const rest = joinState(head, null, rows);
  if (rest !== lastRows) {
    lastRows = rest;
    lastHero = hero || '';
    void plugin.homeState({ json: joinState(head, hero, rows) }).catch((e) => {
      // the APK's Home crashed the last time it was on screen: back to the regular one
      if (String(e?.message || e).includes('home-crashed')) setNativeHome(false);
    });
  } else if (hero && hero !== lastHero) {
    lastHero = hero;
    void plugin.homeHero({ json: hero }).catch(() => {});
  }
}
/** Changes that arrive together leave together; the first one does not wait long. */
function later(ms = 120) { timer ??= setTimeout(publish, ms); }

function covered(): boolean {
  // the opening animation, a dialog or the trailer is web: Home steps aside for it
  return !!document.querySelector('.intro-overlay, .tv-trailer-modal') || !!activeOverlayScope();
}
export function refreshNativeHome() {
  if (!plugin) return;
  const next = wanted && !covered();
  if (next === shown) return;
  shown = next;
  if (next) publish();
  void plugin.homeVisible({ visible: next }).catch(() => {});
}
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
export function setNativeHomeWanted(v: boolean) {
  clearTimeout(leaveTimer);
  if (v) { wanted = true; refreshNativeHome(); return; }
  wanted = false;
  // the next screen is drawn under Home before Home goes away
  leaveTimer = setTimeout(refreshNativeHome, 90);
}

function cardAt(rowKey: string, index: number): Element | null {
  const row = root?.querySelector(`[data-nh-row="${CSS.escape(rowKey)}"]`);
  return row?.children[index] || null;
}
function onRemote(type: string, a?: unknown, b?: unknown) {
  if (!root) return;
  if (type === 'focus') {
    clearTimeout(focusTimer);
    const key = String(a), index = Number(b) || 0;
    focusTimer = setTimeout(() => {
      const row = root?.querySelector(`[data-nh-row="${CSS.escape(key)}"]`);
      if (!row) return;
      const slots = [...document.querySelectorAll('[data-nh-slot]')];
      const before = slots.filter((s) => s.contains(row) || !!(s.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)).length;
      if (before !== slotsBefore) { slotsBefore = before; for (const f of [...nearSubs]) f(); }
      row.dispatchEvent(new CustomEvent('nh-row-focus', { detail: index }));
      const card = cardAt(key, index);
      if (card) handlers.get(card)?.focus?.();
    }, 60);
    return;
  }
  if (type === 'open') { const c = cardAt(String(a), Number(b) || 0); if (c) handlers.get(c)?.open?.(); return; }
  if (type === 'hero' || type === 'step') { window.dispatchEvent(new CustomEvent('nh-hero', { detail: { type, value: a } })); return; }
  if (type === 'rail') { location.hash = String(a); return; }
  if (type === 'profile') location.hash = '/profiles';
}

export function setNativeHomeHead(next: Record<string, unknown>) { head = next; later(); }

export function startNativeHome(el: HTMLElement): () => void {
  plugin ??= registerPlugin<NativeHomePlugin>('CinemaNative');
  root = el;
  (window as any).__nativeHome = onRemote;
  const state = new MutationObserver(() => { later(); refreshNativeHome(); });
  state.observe(el, { childList: true, subtree: true, attributes: true });
  // dialogs are added next to the pages, the opening animation next to the app
  const around = new MutationObserver(() => { refreshNativeHome(); });
  around.observe(document.body, { childList: true });
  const appRoot = document.getElementById('root');
  if (appRoot) around.observe(appRoot, { childList: true });
  const app = document.querySelector('.app');
  if (app) around.observe(app, { childList: true });
  later(0);
  refreshNativeHome();
  return () => {
    state.disconnect();
    around.disconnect();
    clearTimeout(timer); timer = undefined;
    clearTimeout(focusTimer);
    root = null;
    lastRows = lastHero = '';
    slotsBefore = 0;
    if (shown) { shown = false; void plugin?.homeVisible({ visible: false }).catch(() => {}); }
  };
}
