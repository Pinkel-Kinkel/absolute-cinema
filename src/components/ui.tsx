import { useEffect, useState, useSyncExternalStore, type ImgHTMLAttributes, type ReactNode, type SyntheticEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Kind, Ratings } from '../types';
import { TomatoIcon } from './Icons';
import { parseMetahubUrl } from '../api/seasons';
import {
  FALLBACK_STAGES,
  isImageFailed,
  markImageFailed,
  markImageLoaded,
  peekImageFallback,
  resolveMetahubStage,
} from '../api/heposters';

// ---------- toasts ----------
type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
let toasts: Toast[] = [];
const tsubs = new Set<() => void>();
export function toast(text: string, action?: Toast['action'], ms = 3600) {
  const id = Date.now() + Math.random();
  toasts = [...toasts, { id, text, action }];
  tsubs.forEach((f) => f());
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); tsubs.forEach((f) => f()); }, ms);
}
export function Toasts() {
  const list = useSyncExternalStore((cb) => { tsubs.add(cb); return () => tsubs.delete(cb); }, () => toasts);
  return (
    <div className="toasts">
      <AnimatePresence>
        {list.map((t) => (
          <motion.div key={t.id} className="toast" initial={{ opacity: 0, y: 20, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10, scale: 0.95 }} transition={{ type: 'spring', stiffness: 400, damping: 30 }}>
            {t.text}
            {t.action && <button onClick={t.action.run}>{t.action.label}</button>}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

// ---------- image that fades in ----------
// Saved items still carry image.tmdb.org addresses, which time out on some networks; they go through the
// same wsrv.nl proxy as new ones (see api/tmdb.ts).
// Metahub URLs that 404 automatically fall back through TMDB (find by IMDb id) -> TVmaze -> Cinemeta.
const viaProxy = (src?: string) => {
  if (!src) return src;
  let u = src.startsWith('https://image.tmdb.org/') ? 'https://wsrv.nl/?url=' + src.slice(8) : src;
  // On TV, downgrade any cached/addon /original/ TMDB artwork to w1280 so it never stalls the decoder
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv')) {
    if (u.includes('image.tmdb.org/t/p/original/')) u = u.replace('/t/p/original/', '/t/p/w1280/');
  }
  return u;
};

interface ImgState {
  key: string;
  cur?: string;
  rest: string[];
  stageRest: string[];
  expanding?: string;
  nextStage: number;
  resolving: boolean;
  tried: string[];
  status: 'loading' | 'ok' | 'err';
}

function advanceFromRest(key: string, restIn: string[], triedIn: string[]): ImgState {
  const rest = [...restIn];
  const tried = [...triedIn];
  while (rest.length) {
    const rawNext = rest.shift()!;
    const cached = peekImageFallback(rawNext);
    if (cached) {
      const p = viaProxy(cached)!;
      if (!isImageFailed(p) && !tried.includes(p)) {
        return { key, cur: p, rest, stageRest: [], expanding: undefined, nextStage: 0, resolving: false, tried: [...tried, p], status: 'loading' };
      }
    }
    const p = viaProxy(rawNext)!;
    if (tried.includes(p)) continue;
    if (isImageFailed(p)) {
      if (parseMetahubUrl(rawNext)) {
        return { key, cur: undefined, rest, stageRest: [], expanding: rawNext, nextStage: 0, resolving: true, tried: [...tried, p], status: 'loading' };
      }
      continue;
    }
    return { key, cur: p, rest, stageRest: [], expanding: undefined, nextStage: 0, resolving: false, tried: [...tried, p], status: 'loading' };
  }
  return { key, cur: undefined, rest: [], stageRest: [], expanding: undefined, nextStage: FALLBACK_STAGES.length, resolving: false, tried, status: 'err' };
}

function initImgState(key: string, raw?: string, fallbacks?: (string | undefined)[]): ImgState {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const u of [raw, ...(fallbacks || [])]) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    list.push(u);
  }
  return advanceFromRest(key, list, []);
}

export function Img({
  src: raw,
  fallbacks,
  mediaType,
  fallback,
  className,
  onLoad,
  onError,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & {
  fallback?: ReactNode;
  fallbacks?: (string | undefined)[];
  mediaType?: Kind;
}) {
  const key = [raw || '', ...(fallbacks || []).map((x) => x || '')].join('\0');
  const [st, setSt] = useState<ImgState>(() => initImgState(key, raw, fallbacks));
  const active = st.key === key ? st : initImgState(key, raw, fallbacks);

  useEffect(() => {
    if (!active.resolving || !active.expanding) return;
    let live = true;
    const expandUrl = active.expanding;
    const startStage = active.nextStage;
    const snapshotKey = active.key;
    const triedSet = new Set(active.tried);

    (async () => {
      for (let s = startStage; s < FALLBACK_STAGES.length; s++) {
        const urls = await resolveMetahubStage(expandUrl, FALLBACK_STAGES[s], { type: mediaType }).catch(() => [] as string[]);
        if (!live) return;
        const found: string[] = [];
        for (const u of urls) {
          const p = viaProxy(u);
          if (!p || triedSet.has(p) || isImageFailed(p)) continue;
          triedSet.add(p);
          found.push(p);
        }
        if (found.length) {
          setSt((prev) => {
            const base = prev.key === snapshotKey ? prev : active;
            return {
              ...base,
              cur: found[0],
              stageRest: found.slice(1),
              nextStage: s + 1,
              resolving: false,
              tried: [...base.tried, ...found],
              status: 'loading',
            };
          });
          return;
        }
      }
      if (!live) return;
      setSt((prev) => {
        const base = prev.key === snapshotKey ? prev : active;
        return advanceFromRest(snapshotKey, base.rest, base.tried);
      });
    })();

    return () => { live = false; };
  }, [active.key, active.resolving, active.expanding, active.nextStage, mediaType]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleLoad = (loadedSrc: string) => {
    if (active.expanding && loadedSrc !== active.expanding) markImageLoaded(active.expanding, loadedSrc);
    else if (raw && loadedSrc !== viaProxy(raw) && parseMetahubUrl(raw)) markImageLoaded(raw, loadedSrc);
    setSt((prev) => {
      const base = prev.key === key ? prev : active;
      return base.cur === loadedSrc && base.status === 'ok' ? base : { ...base, cur: loadedSrc, status: 'ok' };
    });
  };

  const handleError = (failedSrc: string, e?: SyntheticEvent<HTMLImageElement>) => {
    markImageFailed(failedSrc);
    setSt((prev) => {
      const base = prev.key === key ? prev : active;
      if (base.cur !== failedSrc) return base;
      if (base.stageRest.length) {
        return { ...base, cur: base.stageRest[0], stageRest: base.stageRest.slice(1), status: 'loading' };
      }
      if (base.expanding && base.nextStage < FALLBACK_STAGES.length) {
        return { ...base, cur: undefined, resolving: true, status: 'loading' };
      }
      if (!base.expanding && parseMetahubUrl(failedSrc)) {
        return { ...base, cur: undefined, expanding: failedSrc, nextStage: 0, resolving: true, status: 'loading' };
      }
      const next = advanceFromRest(key, base.rest, base.tried);
      if (next.status === 'err' && e) onError?.(e);
      return next;
    });
  };

  if (active.status === 'err') return <>{fallback ?? null}</>;
  if (!active.cur) return null;

  const curSrc = active.cur;
  return (
    <img
      {...rest}
      key={curSrc}
      src={curSrc}
      ref={(el) => { if (el && el.complete && el.naturalWidth && active.status === 'loading') handleLoad(curSrc); }}
      className={`${className || ''} ${active.status === 'loading' ? 'loading' : ''}`}
      onLoad={(e) => { handleLoad(curSrc); onLoad?.(e); }}
      onError={(e) => handleError(curSrc, e)}
      decoding="async"
    />
  );
}

// ---------- ratings ----------
export function RatingBadges({ r, match, matchLabel, imdbId, title, type }: { r: Ratings; match?: number | null; matchLabel: string; imdbId?: string; title?: string; type?: 'movie' | 'series' }) {
  const q = encodeURIComponent(title || '');
  const hasImdb = typeof r.imdb === 'number' && !Number.isNaN(r.imdb) && r.imdb > 0;
  const hasRt = typeof r.rt === 'number' && !Number.isNaN(r.rt);
  return (
    <div className="ratings">
      {match ? <span className="rating match">{match}% {matchLabel}</span> : null}
      {hasImdb ? <a className="rating link" href={imdbId ? `https://www.imdb.com/title/${imdbId}/` : `https://www.imdb.com/find/?q=${q}`} target="_blank" rel="noreferrer" title="IMDb"><span className="logo-imdb">IMDb</span>{r.imdb!.toFixed(1)}</a> : null}
      {hasRt ? <a className="rating link" href={`https://www.rottentomatoes.com/search?search=${q}`} target="_blank" rel="noreferrer" title="Rotten Tomatoes"><TomatoIcon fresh={r.rt! >= 60} />{r.rt}%</a> : null}
      {!hasImdb && r.tmdb ? <span className="rating"><small>TMDB</small>{r.tmdb.toFixed(1)}</span> : null}
    </div>
  );
}

export function Spinner() { return <div className="spinner" />; }

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />;
}

export function Segmented<T extends string>({ value, options, onChange, id }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; id: string }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.value === value && <motion.span layoutId={`seg-${id}`} className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
