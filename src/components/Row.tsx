import { dropHypedObscure } from '../lib/obscure';
import { getState } from '../store';
import { startTransition, useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import type { Item } from '../types';
import { PosterCard, SkeletonRow } from './Cards';
import { IconBack, IconFwd } from './Icons';
import { useLang } from '../i18n';
import { closeHoverPreview } from './HoverPreview';
import { TV_ROW_FIRST, tvRowLimit } from '../lib/tvRow';
import { whenRemoteQuiet } from '../lib/remoteQuiet';
import { idleSave } from '../lib/idleSave';
import { useInNativeHome } from './NativeHome';
import { watchRowNear } from '../lib/nativeHome';
import './preview.css';

// how far each row was opened, per screen: Back from a title page finds the same poster again
const tvRowOpened = new Map<string, number>();

/** The row as the APK's Home reads it: hidden markers, more of them as the remote moves along the row. */
export function NativeRow({ title, sub, kind, children, count }: { title: string; sub?: string; kind: 'poster' | 'wide' | 'list'; children: ReactNode; count: number }) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  const [limit, setLimit] = useState(TV_ROW_FIRST);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = (e: Event) => { const at = (e as CustomEvent<number>).detail; startTransition(() => setLimit((l) => tvRowLimit(l, at + 4, count))); };
    el.addEventListener('nh-row-focus', on);
    return () => el.removeEventListener('nh-row-focus', on);
  }, [count]);
  return <section hidden ref={ref} data-nh-row={id} data-nh-title={title} data-nh-sub={sub} data-nh-kind={kind}>{Array.isArray(children) ? children.slice(0, limit) : children}</section>;
}

export function RowShell(props: { title: string; sub?: string; children: ReactNode; count: number; kind?: 'poster' | 'wide' }) {
  return useInNativeHome() ? <NativeRow {...props} kind={props.kind || 'poster'} /> : <WebRow {...props} />;
}

function WebRow({ title, sub, children, count }: { title: string; sub?: string; children: ReactNode; count: number }) {
  const track = useRef<HTMLDivElement>(null);
  const lang = useLang();
  const rtl = lang === 'he';
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const [edges, setEdges] = useState({ start: true, end: false });

  const openKey = `${typeof location !== 'undefined' ? location.hash : ''}|${title}`;
  const [limit, setLimit] = useState(() => tvRowOpened.get(openKey) || TV_ROW_FIRST);
  const shown = isTv && Array.isArray(children) && children.length > limit ? children.slice(0, limit) : children;
  const onTvFocus = (e: FocusEvent<HTMLDivElement>) => {
    let card = e.target as HTMLElement | null;
    while (card && card.parentElement !== e.currentTarget) card = card.parentElement;
    if (!card) return;
    const next = tvRowLimit(limit, Array.prototype.indexOf.call(e.currentTarget.children, card), count);
    if (next > limit) { tvRowOpened.set(openKey, next); setLimit(next); }
  };

  const prevLang = useRef(lang);
  const update = () => {
    if (isTv) return;
    const el = track.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const pos = Math.abs(el.scrollLeft);
    const start = pos < 8;
    const end = max <= 8 || pos > max - 8;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  };
  useEffect(() => {
    if (isTv) return;
    const el = track.current;
    if (prevLang.current !== lang) {
      prevLang.current = lang;
      if (el) el.scrollLeft = 0;
    }
    update();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count, isTv, lang]);

  const scroll = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    closeHoverPreview();
    const amount = el.clientWidth * 0.85 * dir * (rtl ? -1 : 1);
    el.scrollBy({ left: amount, behavior: 'smooth' });
  };

  return (
    <section className="row">
      <div className="row-head">
        <h2 className="row-title">{title}</h2>
        {sub ? <span className="row-sub">{sub}</span> : null}
      </div>
      {!isTv ? (
        <button className="row-arrow start" hidden={edges.start} onClick={() => scroll(-1)} aria-label="previous">
          {rtl ? <IconFwd /> : <IconBack />}
        </button>
      ) : null}
      <div className="row-track" ref={track} onScroll={isTv ? undefined : update} onFocus={isTv ? onTvFocus : undefined}>{shown}</div>
      {!isTv ? (
        <button className="row-arrow end" hidden={edges.end} onClick={() => scroll(1)} aria-label="next">
          {rtl ? <IconBack /> : <IconFwd />}
        </button>
      ) : null}
    </section>
  );
}

// Rows open with what they showed last time (kept on the device), then refresh from the network.
const ROW_CACHE_KEY = 'ac-row-cache';
type RowCache = Record<string, { at: number; items: Item[] }>;
function hashStr(v: string): string {
  let h = 2166136261;
  for (let i = 0; i < v.length; i++) { h ^= v.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36) + v.length.toString(36);
}
export function rowCacheId(title: string, deps: unknown[]): string | null {
  // per profile: "For you" rows of one family member never show on another's screen
  // hashed: the deps can hold API keys, which do not belong in a cache key
  try { return `${getState().activeProfile}|${hashStr(`${title}|${JSON.stringify(deps)}`)}`; } catch { return null; }
}
let rowCache: RowCache | null = null; // parsed once: it is hundreds of KB
function readRowCache(): RowCache {
  if (!rowCache) {
    try { rowCache = (JSON.parse(localStorage.getItem(ROW_CACHE_KEY) || '{}') || {}) as RowCache; } catch { rowCache = {}; }
  }
  return rowCache;
}
function readRow(id: string | null): Item[] | null {
  if (!id) return null;
  const hit = readRowCache()[id];
  return hit && Date.now() - hit.at < 3 * 86400_000 && hit.items?.length ? hit.items : null;
}
function writeRow(id: string | null, items: Item[]) {
  if (!id || !items.length) return;
  const all = readRowCache();
  all[id] = { at: Date.now(), items: items.slice(0, 20) };
  rowCache = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 30));
  idleSave(ROW_CACHE_KEY, () => JSON.stringify(rowCache));
}

export function Row({ title, sub, load, deps = [], items: given }: { title: string; sub?: string; load?: () => Promise<Item[]>; deps?: unknown[]; items?: Item[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Item[] | null>(given || null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const native = useInNativeHome();

  useEffect(() => {
    if (given) { setItems(given); return; }
    const el = ref.current;
    if (!el) return;
    if (native) return watchRowNear(el, () => setVisible(true));
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { setVisible(true); io.disconnect(); } }, { rootMargin: document.documentElement.classList.contains('tv') ? '1000px 0px' : '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [given]);

  useEffect(() => {
    if (given || !visible || !load) return;
    let live = true;
    const cacheId = rowCacheId(title, deps);
    const cached = readRow(cacheId);
    startTransition(() => setItems(cached));
    setFailed(false);
    load().then((x) => dropHypedObscure(x)).then((x) => {
      if (!live) return;
      // unchanged titles keep their object, so their posters are not drawn a second time
      const before = new Map((cached || []).map((it) => [it.id, it]));
      const fresh = x.map((it) => { const was = before.get(it.id); return was && JSON.stringify(was) === JSON.stringify(it) ? was : it; });
      // a row that already shows last time's titles is refreshed when the remote rests; an empty one fills right away
      if (cached) whenRemoteQuiet(() => { if (live) setItems(fresh); });
      else startTransition(() => setItems(fresh));
      writeRow(cacheId, x);
    }).catch(() => { if (live && !cached) setFailed(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, ...deps]);

  if (failed || (items && !items.length)) return <div ref={ref} data-nh-slot={native ? '' : undefined} />;
  return (
    <div ref={ref} data-nh-slot={native ? '' : undefined}>
      {items ? (
        <RowShell title={title} sub={sub} count={items.length}>
          {items.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
        </RowShell>
      ) : native ? null : (
        <section className="row">
          <div className="row-head"><h2 className="row-title">{title}</h2></div>
          <SkeletonRow />
        </section>
      )}
    </div>
  );
}
