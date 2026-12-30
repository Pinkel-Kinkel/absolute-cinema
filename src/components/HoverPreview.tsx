import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import type { Item, Kind, Lang } from '../types';
import { getMeta } from '../api/meta';
import { formatRuntime, genreLabel, useLang, useT } from '../i18n';
import { navigate, titleHref } from '../router';
import { toggleMyList, useStore } from '../store';
import { Img } from './ui';
import { IconCheck, IconInfo, IconMute, IconPlay, IconPlus } from './Icons';
import { backgroundTrailerUrl, useBackgroundTrailer } from '../lib/ytPlayer';
import { lockedPlayText } from '../lib/release';
import { sameTitle } from '../lib/historyIndex';
import { readQualityGate } from '../lib/qualityGate';
import './preview.css';

const HOVER_DELAY_MS = 900;
const SCROLL_COOLDOWN_MS = 260;
const PANEL_MIN_W = 340;
const PANEL_MAX_W = 416;
const VIEWPORT_PAD_X = 16;
const VIEWPORT_PAD_TOP = 76;
const VIEWPORT_PAD_BOTTOM = 16;

// ---------- singleton hover controller (only one preview at a time) ----------
export interface ActiveHover {
  id: string;
  rect: { left: number; top: number; width: number; height: number };
  pointer: { x: number; y: number };
}

interface PendingHover {
  id: string;
  el: HTMLElement;
  pointer: { x: number; y: number };
  timer: ReturnType<typeof setTimeout>;
}

let active: ActiveHover | null = null;
let pending: PendingHover | null = null;
let lastScrollAt = 0;
let listenersBound = false;
const subs = new Set<() => void>();

function emit() {
  subs.forEach((fn) => fn());
}

function isTouchOnly(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(hover: none)').matches || window.matchMedia('(pointer: coarse)').matches;
}

function clearPending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending = null;
}

function closeAll() {
  clearPending();
  if (!active) return;
  active = null;
  emit();
}

function bindGlobalListeners() {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  const onScroll = () => {
    lastScrollAt = performance.now();
    closeAll();
  };
  const onDismiss = () => closeAll();
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (active || pending)) closeAll();
  };
  const onVis = () => {
    if (document.hidden) closeAll();
  };
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('wheel', onScroll, { passive: true });
  window.addEventListener('touchstart', onDismiss, { passive: true });
  window.addEventListener('hashchange', onDismiss);
  window.addEventListener('blur', onDismiss);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVis);
  document.documentElement.addEventListener('mouseleave', onDismiss);
}

export function scheduleHoverPreview(id: string, el: HTMLElement, pointer: { x: number; y: number }) {
  bindGlobalListeners();
  if (typeof document === 'undefined' || document.hidden || isTouchOnly()) return;
  if (performance.now() - lastScrollAt < SCROLL_COOLDOWN_MS) return;
  if (active?.id === id) return;
  if (pending?.id === id) {
    pending.pointer = pointer;
    return;
  }
  clearPending();
  const entry: PendingHover = {
    id,
    el,
    pointer,
    timer: setTimeout(() => {
      if (pending !== entry) return;
      pending = null;
      if (document.hidden || !entry.el.isConnected || isTouchOnly()) return;
      if (performance.now() - lastScrollAt < SCROLL_COOLDOWN_MS) return;
      const r = entry.el.getBoundingClientRect();
      if (
        r.width < 60 ||
        r.height < 60 ||
        r.bottom < 70 ||
        r.top > window.innerHeight - 20 ||
        r.right < 20 ||
        r.left > window.innerWidth - 20
      ) {
        return;
      }
      active = {
        id,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        pointer: { ...entry.pointer },
      };
      emit();
    }, HOVER_DELAY_MS),
  };
  pending = entry;
}

export function updateHoverPointer(id: string, el: HTMLElement | null, x: number, y: number) {
  if (pending?.id === id) {
    pending.pointer = { x, y };
    return;
  }
  if (!pending && !active && el) {
    scheduleHoverPreview(id, el, { x, y });
  }
}

export function cancelPendingHover(id?: string) {
  if (pending && (!id || pending.id === id)) clearPending();
}

export function closeHoverPreview(id?: string) {
  if (!id) {
    closeAll();
    return;
  }
  cancelPendingHover(id);
  if (active?.id === id) {
    active = null;
    emit();
  }
}

export function useHoverPreviewActive(id: string): ActiveHover | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => (active?.id === id ? active : null),
  );
}

// ---------- lazy metadata + trailer cache ----------
interface PreviewMeta {
  trailer: string | null;
  runtime?: string;
  background?: string;
  genres?: string[];
  year?: string;
  seasons?: number[];
  releaseDate?: string;
  digitalDate?: string;
}

const previewMetaCache = new Map<string, PreviewMeta>();
const previewMetaInFlight = new Map<string, Promise<PreviewMeta>>();

export function extractYoutubeId(raw?: string): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^[a-zA-Z0-9_-]{8,20}$/.test(s)) return s;
  const m = /(?:youtu\.be\/|[?&]v=|\/embed\/)([a-zA-Z0-9_-]{8,20})/.exec(s);
  return m ? m[1] : null;
}

export function buildTrailerEmbedUrl(videoId: string, lang: Lang): string {
  return backgroundTrailerUrl(videoId, { start: 10, lang });
}

function cacheKey(lang: Lang, type: Kind, id: string) {
  return `${lang}|${type}|${id}`;
}

function fetchPreviewMeta(type: Kind, id: string, lang: Lang): Promise<PreviewMeta> {
  const key = cacheKey(lang, type, id);
  const hit = previewMetaCache.get(key);
  if (hit) return Promise.resolve(hit);
  const inflight = previewMetaInFlight.get(key);
  if (inflight) return inflight;
  const p = getMeta(type, id)
    .then((m) => {
      let trailer: string | null = null;
      for (const t of m.trailers || []) {
        const yt = extractYoutubeId(t);
        if (yt) {
          trailer = yt;
          break;
        }
      }
      const res: PreviewMeta = {
        trailer,
        runtime: m.runtime,
        background: m.background,
        genres: m.genres,
        year: m.year,
        seasons: m.seasons,
        releaseDate: m.releaseDate || m.released,
        digitalDate: m.digitalDate,
      };
      previewMetaCache.set(key, res);
      previewMetaInFlight.delete(key);
      return res;
    })
    .catch(() => {
      const fallback: PreviewMeta = { trailer: null };
      previewMetaCache.set(key, fallback);
      previewMetaInFlight.delete(key);
      return fallback;
    });
  previewMetaInFlight.set(key, p);
  return p;
}

// ---------- viewport-safe placement ----------
export interface PreviewPlacement {
  left: number;
  top: number;
  width: number;
  originX: number;
  originY: number;
  initialScale: number;
}

export function computePreviewPlacement(
  rect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number },
  pointer?: { x: number; y: number },
): PreviewPlacement {
  const padX = Math.min(VIEWPORT_PAD_X, Math.max(8, Math.floor(viewport.width * 0.02)));
  const maxW = Math.max(260, viewport.width - padX * 2);
  const width = Math.round(Math.min(Math.max(rect.width * 1.56, PANEL_MIN_W), PANEL_MAX_W, maxW));
  const mediaH = Math.round((width * 9) / 16);
  const estH = mediaH + 166;

  const cardCenterX = rect.left + rect.width / 2;
  const cardCenterY = rect.top + rect.height / 2;

  const idealLeft = cardCenterX - width / 2;
  const left = Math.round(Math.max(padX, Math.min(viewport.width - padX - width, idealLeft)));

  const minTop = VIEWPORT_PAD_TOP;
  const maxTop = Math.max(minTop, viewport.height - VIEWPORT_PAD_BOTTOM - estH);
  let top = Math.round(Math.max(minTop, Math.min(maxTop, cardCenterY - estH / 2)));

  if (pointer) {
    if (pointer.y > top + estH - 14) {
      top = Math.round(Math.max(minTop, Math.min(maxTop, pointer.y - estH + 24)));
    } else if (pointer.y < top + 14) {
      top = Math.round(Math.max(minTop, Math.min(maxTop, pointer.y - 24)));
    }
  }

  const originX = Math.round(Math.max(12, Math.min(88, ((cardCenterX - left) / width) * 100)));
  const originY = Math.round(Math.max(12, Math.min(88, ((cardCenterY - top) / estH) * 100)));
  const initialScale = Math.max(0.55, Math.min(0.9, rect.width / width));

  return { left, top, width, originX, originY, initialScale };
}

function useReducedMotion(): boolean {
  const appReduce = useStore((s) => s.settings.reduceMotion);
  const [osReduce, setOsReduce] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setOsReduce(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return appReduce || osReduce;
}

// ---------- preview panel ----------
export interface HoverPreviewProps {
  instanceId: string;
  activeHover: ActiveHover | null;
  item: Item;
  shownName: string;
  poster?: string;
  match: number | null;
}

export function HoverPreviewPortal({ instanceId, activeHover, item, shownName, poster, match }: HoverPreviewProps) {
  const [mounted, setMounted] = useState(false);
  const lastHover = useRef<ActiveHover | null>(null);

  if (activeHover) {
    lastHover.current = activeHover;
  }

  useEffect(() => {
    if (activeHover) setMounted(true);
  }, [activeHover]);

  useEffect(() => () => closeHoverPreview(instanceId), [instanceId]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence onExitComplete={() => setMounted(false)}>
      {activeHover ? (
        <HoverPreviewCard
          key={instanceId}
          instanceId={instanceId}
          hover={activeHover}
          item={item}
          shownName={shownName}
          poster={poster}
          match={match}
        />
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function HoverPreviewCard({
  instanceId,
  hover,
  item,
  shownName,
  poster,
  match,
}: {
  instanceId: string;
  hover: ActiveHover;
  item: Item;
  shownName: string;
  poster?: string;
  match: number | null;
}) {
  const t = useT();
  const lang = useLang();
  const reduced = useReducedMotion();
  const inList = useStore((s) => s.myList.some((x) => sameTitle(x, item)));
  // Live store subscription ensures the iframe unmounts synchronously on leave, even during exit animation.
  const isLive = !!useHoverPreviewActive(instanceId);

  const panelRef = useRef<HTMLDivElement>(null);
  const [placement] = useState<PreviewPlacement>(() =>
    computePreviewPlacement(
      hover.rect,
      { width: window.innerWidth, height: window.innerHeight },
      hover.pointer,
    ),
  );
  const [topPos, setTopPos] = useState(placement.top);

  const cached = previewMetaCache.get(cacheKey(lang, item.type, item.id)) || null;
  const [meta, setMeta] = useState<PreviewMeta | null>(cached);
  const [iframeReady, setIframeReady] = useState(false);

  // Lazy fetch on hover only
  useEffect(() => {
    if (!isLive) return;
    let alive = true;
    const hit = previewMetaCache.get(cacheKey(lang, item.type, item.id));
    if (hit) {
      setMeta(hit);
      return;
    }
    fetchPreviewMeta(item.type, item.id, lang).then((m) => {
      if (alive) setMeta(m);
    });
    return () => {
      alive = false;
    };
  }, [isLive, item.type, item.id, lang]);

  // Adjust vertical position if rendered content height would clip the bottom edge
  useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const h = el.offsetHeight;
    const maxTop = Math.max(VIEWPORT_PAD_TOP, window.innerHeight - VIEWPORT_PAD_BOTTOM - h);
    if (topPos > maxTop) setTopPos(maxTop);
  }, [topPos, meta]);

  // Fallback reveal timer in case YouTube iframe onLoad fires early/late
  const trailerId = meta?.trailer || null;
  const trailerFrame = useRef<HTMLIFrameElement>(null);
  const trailerState = useBackgroundTrailer(trailerFrame, isLive && trailerId ? trailerId : null, { revealDelayMs: 300, loopFrom: 10 });
  useEffect(() => { setIframeReady(trailerState.playing && !trailerState.error); }, [trailerState.playing, trailerState.error]);

  // Guard against fast pointer exits or pointer already outside unscaled bounds
  useEffect(() => {
    if (!isLive) return;
    const onMove = (e: PointerEvent) => {
      const el = panelRef.current;
      if (!el) return;
      const h = el.offsetHeight || Math.round((placement.width * 9) / 16) + 166;
      const pad = 6;
      if (
        e.clientX < placement.left - pad ||
        e.clientX > placement.left + placement.width + pad ||
        e.clientY < topPos - pad ||
        e.clientY > topPos + h + pad
      ) {
        closeHoverPreview(instanceId);
      }
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [isLive, instanceId, placement.left, placement.width, topPos]);

  const onLeave = (e: ReactPointerEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && panelRef.current?.contains(next)) return;
    const el = panelRef.current;
    if (el) {
      const h = el.offsetHeight || Math.round((placement.width * 9) / 16) + 166;
      if (
        e.clientX > placement.left + 2 &&
        e.clientX < placement.left + placement.width - 2 &&
        e.clientY > topPos + 2 &&
        e.clientY < topPos + h - 2
      ) {
        return;
      }
    }
    closeHoverPreview(instanceId);
  };

  const backdrop = meta?.background || item.background || poster;
  const usingPoster = !meta?.background && !item.background && !!poster;
  const year = meta?.year || item.year;
  const runtime = meta?.runtime ? formatRuntime(meta.runtime, lang) : '';
  const lockedPlay = item.type === 'movie' ? lockedPlayText(meta?.releaseDate || item.released, lang, new Date(), meta?.digitalDate, readQualityGate('movie', item.imdbId || item.id)) : null;
  const seasonCount = item.type === 'series' ? (meta?.seasons || []).filter((n) => n > 0).length : 0;
  const durationLabel = runtime || (seasonCount > 0 ? `${seasonCount} ${seasonCount === 1 ? t('season') : t('seasons')}` : '');
  const genres = (meta?.genres?.length ? meta.genres : item.genres || []).slice(0, 3);

  const openInfo = () => {
    closeHoverPreview(instanceId);
    navigate(titleHref(item.type, item.id));
  };

  const openPlay = () => {
    closeHoverPreview(instanceId);
    navigate(titleHref(item.type, item.id) + '?play=1');
  };

  const metaParts: Array<{ key: string; node: ReactNode }> = [];
  if (match) metaParts.push({ key: 'match', node: <span className="hp-match">{match}% {t('match')}</span> });
  if (year) metaParts.push({ key: 'year', node: <span className="hp-meta-item">{year}</span> });
  if (durationLabel) metaParts.push({ key: 'dur', node: <span className="hp-meta-item">{durationLabel}</span> });

  const showIframe = isLive && !!trailerId;
  const shouldZoomBackdrop = !reduced && (!trailerId || !iframeReady);

  return (
    <motion.div
      ref={panelRef}
      className={`hp-panel${reduced ? ' reduced' : ''}`}
      role="dialog"
      aria-label={shownName}
      style={{
        left: placement.left,
        top: topPos,
        width: placement.width,
        transformOrigin: `${placement.originX}% ${placement.originY}%`,
      }}
      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: placement.initialScale }}
      animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
      transition={reduced ? { duration: 0.1 } : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      onPointerLeave={onLeave}
    >
      <div className="hp-media" onClick={openInfo}>
        {backdrop ? (
          <Img
            className={`hp-backdrop${usingPoster ? ' is-poster' : ''}${shouldZoomBackdrop ? ' zoom' : ''}`}
            src={backdrop}
            fallbacks={[item.background !== backdrop ? item.background : undefined, poster !== backdrop ? poster : undefined]}
            mediaType={item.type}
            alt={shownName}
          />
        ) : (
          <div className="card-fallback">{shownName}</div>
        )}
        {showIframe ? (
          <div className={`hp-video-wrap${iframeReady ? ' ready' : ''}`} aria-hidden="true">
            <iframe
              className="hp-video"
              src={buildTrailerEmbedUrl(trailerId, lang)}
              title={`${shownName} ${t('trailer')}`}
              allow="autoplay; encrypted-media; picture-in-picture"
              tabIndex={-1}
              ref={trailerFrame}
            />
          </div>
        ) : null}
        <div className="hp-shade" />
        {showIframe && iframeReady ? (
          <button
            type="button"
            className={`hp-muted${trailerState.muted ? '' : ' on'}`}
            aria-label={trailerState.muted ? t('unmute') : t('mute')}
            onClick={(e) => { e.stopPropagation(); trailerState.setMuted(!trailerState.muted); }}
          >
            {trailerState.muted ? <IconMute /> : <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></svg>}
          </button>
        ) : null}
      </div>

      <div className="hp-body">
        <h3 className="hp-title" dir="auto" onClick={openInfo}>{shownName}</h3>

        {metaParts.length > 0 ? (
          <div className="hp-meta">
            {metaParts.map((p, idx) => (
              <span key={p.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {idx > 0 ? <span className="hp-dot" /> : null}
                {p.node}
              </span>
            ))}
          </div>
        ) : null}

        {genres.length > 0 ? (
          <div className="hp-genres">
            {genres.map((g) => (
              <span key={g} className="hp-genre">{genreLabel(g, lang)}</span>
            ))}
          </div>
        ) : null}

        <div className="hp-actions">
          {lockedPlay ? (
            // not out, or only in cinemas: no real copy to play
            <button type="button" className="hp-btn hp-btn-play hp-btn-locked" disabled title={lockedPlay}>
              <span>{/^(Not out yet|עוד לא יצא)/.test(lockedPlay) ? lockedPlay.split(' · ').pop() : lockedPlay.split(' · ')[0]}</span>
            </button>
          ) : (
            <button type="button" className="hp-btn hp-btn-play" onClick={openPlay}>
              <IconPlay />
              <span>{t('play')}</span>
            </button>
          )}
          <button
            type="button"
            className={`hp-btn hp-btn-ghost hp-btn-list${inList ? ' on' : ''}`}
            onClick={() => toggleMyList(meta ? { ...item, background: meta.background || item.background, genres: meta.genres || item.genres, year: meta.year || item.year } : item)}
            aria-pressed={inList}
            title={inList ? t('inList') : t('addList')}
          >
            {inList ? <IconCheck /> : <IconPlus />}
            <span>{inList ? t('inList') : t('addList')}</span>
          </button>
          <button
            type="button"
            className="hp-btn hp-btn-ghost hp-btn-info"
            onClick={openInfo}
            title={t('moreInfo')}
          >
            <IconInfo />
            <span>{t('moreInfo')}</span>
          </button>
        </div>
      </div>
    </motion.div>
  );
}
