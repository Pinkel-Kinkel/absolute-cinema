import { dropHypedObscure } from '../lib/obscure';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Item } from '../types';
import { PosterCard, SkeletonRow } from './Cards';
import { IconBack, IconFwd } from './Icons';
import { useLang } from '../i18n';
import { closeHoverPreview } from './HoverPreview';
import './preview.css';

export function RowShell({ title, sub, children, count }: { title: string; sub?: string; children: ReactNode; count: number }) {
  const track = useRef<HTMLDivElement>(null);
  const lang = useLang();
  const rtl = lang === 'he';
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const [edges, setEdges] = useState({ start: true, end: false });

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
      <div className="row-track" ref={track} onScroll={isTv ? undefined : update}>{children}</div>
      {!isTv ? (
        <button className="row-arrow end" hidden={edges.end} onClick={() => scroll(1)} aria-label="next">
          {rtl ? <IconBack /> : <IconFwd />}
        </button>
      ) : null}
    </section>
  );
}

export function Row({ title, sub, load, deps = [], items: given }: { title: string; sub?: string; load?: () => Promise<Item[]>; deps?: unknown[]; items?: Item[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Item[] | null>(given || null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (given) { setItems(given); return; }
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { setVisible(true); io.disconnect(); } }, { rootMargin: document.documentElement.classList.contains('tv') ? '400px 0px' : '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [given]);

  useEffect(() => {
    if (given || !visible || !load) return;
    let live = true;
    setItems(null);
    setFailed(false);
    load().then((x) => dropHypedObscure(x)).then((x) => live && setItems(x)).catch(() => live && setFailed(true));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, ...deps]);

  if (failed || (items && !items.length)) return <div ref={ref} />;
  return (
    <div ref={ref}>
      {items ? (
        <RowShell title={title} sub={sub} count={items.length}>
          {items.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
        </RowShell>
      ) : (
        <section className="row">
          <div className="row-head"><h2 className="row-title">{title}</h2></div>
          <SkeletonRow />
        </section>
      )}
    </div>
  );
}
