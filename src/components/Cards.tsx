import { memo, useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { whenRemoteQuiet } from '../lib/remoteQuiet';
import { tvSized, TV_POSTER_PX, TV_WIDE_PX } from '../lib/tvRow';
import { proxyTmdbImg } from '../api/tmdb';
import { motion } from 'framer-motion';
import type { Item, HistoryEntry } from '../types';
import type { NextUp } from '../lib/nextUp';
import { navigate, titleHref, watchHref } from '../router';
import { Img } from './ui';
import { IconCheck, IconPlay, IconX, TomatoIcon } from './Icons';

function IconInfo() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><circle cx="12" cy="7.6" r="1.1" fill="currentColor" stroke="none" /></svg>;
}
import { useCardRatings } from '../api/ratings';
import { usePoster } from '../api/heposters';
import { useSeasonArt } from '../api/seasonArt';
import { getState, useStore } from '../store';
import { buildProfile, matchPercent } from '../lib/recommend';
import { historyFor, markedByHand } from '../lib/historyIndex';
import { airDateText } from '../lib/aired';
import { readQualityGate, watchedFakeCopy } from '../lib/qualityGate';
import { onlyInCinemas } from '../lib/release';
import { isStorySeries, storyWatched } from '../lib/stories';
import { useLang, useT } from '../i18n';
import { getJson } from '../api/http';
import { cleanCjkText, fetchDigitalOut, hasCjk, isTmdbImageUrl, peekDigitalOut, peekHebrewCard, tmdbFindImdb, tmdbHebrewCard, tmdbLocalize, type TmdbHeCard } from '../api/tmdb';
import {
  HoverPreviewPortal,
  cancelPendingHover,
  closeHoverPreview,
  scheduleHoverPreview,
  updateHoverPointer,
  useHoverPreviewActive,
} from './HoverPreview';
import { NhCardMark, useInNativeHome } from './NativeHome';
import './preview.css';

// ---------- the title's name in the app's language ----------
// Addons (and names saved while the app was in Hebrew) can hand over a Hebrew title while the app is in English:
// then the English name comes from the item itself or from Cinemeta, once per title.
// Titles TMDB has no Hebrew name for come back in their original script (Japanese, Chinese, Korean): those, in
// either language, show the English name instead.
const englishNames = new Map<string, Promise<string | null>>();
const HEBREW = /[\u0590-\u05FF]/;
const readable = (n?: string | null) => !!n && !HEBREW.test(n) && !hasCjk(n);
function englishName(it: Item): Promise<string | null> {
  const tt = it.imdbId || (it.id.startsWith('tt') ? it.id : '');
  const key = tt || (it.tmdbId ? `tmdb:${it.type}:${it.tmdbId}` : '');
  if (!key) return Promise.resolve(null);
  if (!englishNames.has(key)) {
    const tmdbKey = getState().settings.tmdbKey;
    const viaTmdb = async (): Promise<string | null> => {
      if (!tmdbKey) return null;
      if (it.tmdbId) {
        const x = await tmdbLocalize(tmdbKey, 'en', it.type, it.tmdbId).catch(() => null);
        return readable(x?.name) ? x!.name! : null;
      }
      if (tt) {
        const f = await tmdbFindImdb(tmdbKey, 'en', tt, it.type).catch(() => null);
        if (readable(f?.name)) return f!.name;
        if (f?.tmdbId) {
          const x = await tmdbLocalize(tmdbKey, 'en', f.type, f.tmdbId).catch(() => null);
          return readable(x?.name) ? x!.name! : null;
        }
      }
      return null;
    };
    englishNames.set(key, (tt
      ? getJson(`https://v3-cinemeta.strem.io/meta/${it.type === 'movie' ? 'movie' : 'series'}/${tt}.json`, { ttl: 7 * 86400 })
        .then((j: any) => (readable(j?.meta?.name) ? String(j.meta.name) : null))
        .catch(() => null)
      : Promise.resolve(null)).then((n) => n || viaTmdb()));
  }
  return englishNames.get(key)!;
}
/** The name to show for a title in the app's language: never Hebrew in English, never a CJK original. */
export function useNameInLang(it: Item, active = true) {
  const lang = useLang();
  const foreign = hasCjk(it.name) || (lang === 'en' && HEBREW.test(it.name));
  const local = foreign ? [it.originalName, it.searchName].find((n) => readable(n)) : undefined;
  const reqKey = `${it.id}|${it.imdbId || ''}|${it.tmdbId || ''}|${it.name}`;
  const [fetched, setFetched] = useState<{ key: string; name: string | null }>({ key: '', name: null });
  const need = foreign && !local;
  useEffect(() => {
    if (!need || !active) return;
    let live = true;
    englishName(it).then((n) => live && setFetched({ key: reqKey, name: n }));
    return () => { live = false; };
  }, [need, active, reqKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (local) return local;
  if (need) {
    if (fetched.key === reqKey && fetched.name) return fetched.name;
    const cleaned = cleanCjkText(it.name, lang);
    if (cleaned) return cleaned;
  }
  return it.name;
}

/** In Hebrew mode with a TMDB key, prefer TMDB's Hebrew poster (and Hebrew title) for non-TMDB cards (Discover/Spotlight/Addons). */
function useHebrewCardArt(it: Item, active: boolean): TmdbHeCard | null {
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const alreadyTmdbHe = it.id.startsWith('tmdb:') && isTmdbImageUrl(it.poster);
  const hasLookupId = Boolean(it.imdbId || /^tt\d+$/.test(it.id) || it.tmdbId);
  const need = lang === 'he' && !!tmdbKey && !alreadyTmdbHe && hasLookupId;
  const reqKey = need ? `${tmdbKey.slice(-6)}|${it.type}|${it.imdbId || it.id}|${it.tmdbId || ''}` : '';
  const cached = need ? peekHebrewCard(tmdbKey, it) : undefined;
  const [fetched, setFetched] = useState<{ key: string; art: TmdbHeCard | null }>({ key: '', art: null });

  useEffect(() => {
    if (!need || !active || cached !== undefined) return;
    let live = true;
    tmdbHebrewCard(tmdbKey, it).then((art) => {
      if (live) setFetched({ key: reqKey, art });
    });
    return () => { live = false; };
  }, [need, active, reqKey, cached]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!need) return null;
  if (cached !== undefined) return cached;
  return fetched.key === reqKey ? fetched.art : null;
}

let profileCache: { history: unknown; ratings: unknown; myList: unknown; items: unknown; value: ReturnType<typeof buildProfile> } | undefined;
export function useProfile() {
  const history = useStore((s) => s.history);
  const ratings = useStore((s) => s.ratings);
  const myList = useStore((s) => s.myList);
  const items = useStore((s) => s.items);
  if (!profileCache || profileCache.history !== history || profileCache.ratings !== ratings || profileCache.myList !== myList || profileCache.items !== items) {
    profileCache = { history, ratings, myList, items, value: buildProfile({ history, ratings, myList, items } as any) };
  }
  return profileCache.value;
}

// one observer for all poster cards: off-screen cards don't spend OMDb's daily quota until scrolled near
const cardCallbacks = new WeakMap<Element, () => void>();
let cardObserver: IntersectionObserver | null = null;
export function observeCard(el: Element, cb: () => void) {
  if (typeof IntersectionObserver === 'undefined') { cb(); return () => {}; }
  cardObserver ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const fn = cardCallbacks.get(e.target);
      if (fn) { cardCallbacks.delete(e.target); cardObserver?.unobserve(e.target); fn(); }
    }
  }, { rootMargin: '250px' });
  cardCallbacks.set(el, cb);
  cardObserver.observe(el);
  return () => { cardCallbacks.delete(el); cardObserver?.unobserve(el); };
}

function PosterCardHover({
  instanceId,
  innerRef,
  item,
  shownName,
  poster,
  match,
  onOpenChange,
}: {
  instanceId: string;
  innerRef: React.RefObject<HTMLDivElement>;
  item: Item;
  shownName: string;
  poster?: string;
  match: number | null;
  onOpenChange: (open: boolean) => void;
}) {
  const activeHover = useHoverPreviewActive(instanceId);
  const isPreviewOpen = !!activeHover;
  useEffect(() => {
    onOpenChange(isPreviewOpen);
    if (isPreviewOpen && innerRef.current) innerRef.current.style.transform = '';
  }, [isPreviewOpen, innerRef, onOpenChange]);
  return (
    <HoverPreviewPortal
      instanceId={instanceId}
      activeHover={activeHover}
      item={item}
      shownName={shownName}
      poster={poster}
      match={match}
    />
  );
}

export const PosterCard = memo(function PosterCard({ item, index = 0, showMatch = true }: { item: Item; index?: number; showMatch?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const instanceId = useId();
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const [isPreviewOpen, setPreviewOpen] = useState(false);
  const native = useInNativeHome();
  const [near, setNear] = useState(() => native || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    return observeCard(ref.current, () => whenRemoteQuiet(() => setNear(true)));
  }, [near]);
  const profile = useProfile();
  const h = useStore((s) => historyFor(s.history, item));
  const storySeen = useStore((s) => storyWatched(s.history, item));
  const match = showMatch ? matchPercent(profile, item) : null;
  const tid = cardTmdbId(item);
  const noStream = useNoStreamLabel(item);
  // progress from a fake copy watched while the film was only in cinemas is not shown (the history entry may lack the date)
  const hDated = h && !h.item.released && item.released ? { ...h, item: { ...h.item, released: item.released } } : h;
  const partly = h && !h.finished && !h.hiddenAt && h.duration && !noStream && !watchedFakeCopy(hDated, !!(tid && peekDigitalOut(tid))) ? h.position / h.duration : 0;
  const t = useT();
  const lang = useLang();
  const baseName = useNameInLang(item, near);
  const heArt = useHebrewCardArt(item, near);
  const shownName = lang === 'he' && heArt?.name && !HEBREW.test(baseName) && HEBREW.test(heArt.name) && !hasCjk(heArt.name) ? heArt.name : baseName;
  const r = useCardRatings(item, near);
  const basePoster = usePoster(item);
  const poster = heArt?.poster || basePoster;
  const hasRt = typeof r.rt === 'number' && !Number.isNaN(r.rt);
  const showTmdb = r.imdb === undefined && !hasRt && item.tmdbRating;

  const finished = (h?.finished && item.type === 'movie' && (markedByHand(h) || !noStream) && !watchedFakeCopy(hDated, !!(tid && peekDigitalOut(tid)))) || (h?.allWatched && item.type !== 'movie') || storySeen;
  const progress = finished ? 0 : partly; // a watched title has a check mark, not a half-full bar
  if (native) return (
    <NhCardMark
      card={{
        id: item.id, title: shownName, sub: item.year ? String(item.year) : undefined,
        img: tvSized(proxyTmdbImg(poster), TV_POSTER_PX), alt: [poster, basePoster].filter((x): x is string => !!x),
        badge: match ? `${match}%` : undefined, low: !!match && match < 70,
        imdb: r.imdb ? r.imdb.toFixed(1) : r.imdb === null ? t('imdbNew') : undefined,
        star: showTmdb ? item.tmdbRating!.toFixed(1) : undefined,
        progress: progress > 0.02 ? Math.round(progress * 100) / 100 : undefined, check: finished || undefined, note: noStream ? t(noStream) : undefined,
      }}
      open={() => navigate(titleHref(item.type, item.id))}
      focus={() => window.dispatchEvent(new CustomEvent('nh-focus-item', { detail: item }))}
    />
  );

  const onEnter = isTv ? undefined : (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const el = ref.current;
    if (el) scheduleHoverPreview(instanceId, el, { x: e.clientX, y: e.clientY });
  };
  const onMove = isTv ? undefined : (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const el = ref.current;
    if (!el) return;
    updateHoverPointer(instanceId, el, e.clientX, e.clientY);
  };
  const onLeave = isTv ? undefined : () => {
    const el = ref.current;
    if (el) el.style.transform = '';
    cancelPendingHover(instanceId);
  };

  return (
    <>
      <a
        href={'#' + titleHref(item.type, item.id)}
        className={`card${isPreviewOpen ? ' card-preview-open' : ''}`}
        onPointerEnter={onEnter}
        onPointerMove={onMove}
        onPointerLeave={onLeave}
        onFocus={isTv ? () => window.dispatchEvent(new CustomEvent('tv-focus-item', { detail: item })) : undefined}
        onClick={isTv ? undefined : () => closeHoverPreview()}
      >
        <div className="card-inner" ref={ref}>
          <Img src={isTv ? tvSized(proxyTmdbImg(poster), TV_POSTER_PX) : poster} fallbacks={isTv ? [poster] : undefined} alt={shownName} loading="lazy" fallback={<div className="card-fallback">{shownName}</div>} />
          {!isTv ? <div className="card-shine" /> : null}
          {/* same match as on the title page; low matches in a quieter colour */}
          {match && !noStream ? <span className={`card-badge${match < 70 ? ' low' : ''}`}>{match}%</span> : null}
          {r.imdb !== undefined || hasRt || showTmdb ? (
            <div className={`card-ratings ${progress > 0.02 ? 'up' : ''}`}>
              {r.imdb ? <span className="cr"><span className="imdb">IMDb</span>{r.imdb.toFixed(1)}</span>
                : r.imdb === null ? <span className="cr muted-cr"><span className="imdb">IMDb</span>{t('imdbNew')}</span> : null}
              {/* Rotten Tomatoes shows on the title page only; posters keep just IMDb */}
              {showTmdb ? <span className="cr"><b style={{ color: 'var(--gold)' }}>★</b>{item.tmdbRating!.toFixed(1)}</span> : null}
            </div>
          ) : null}
          {noStream ? <span className="card-nostream">{t(noStream)}</span> : null}
          {progress > 0.02 ? <div className="card-progress"><span style={{ width: `${progress * 100}%` }} /></div> : null}
          {finished ? <span className="card-check"><IconCheck /></span> : null}
        </div>
        <div className="card-label" dir="auto">{shownName}</div>
        {item.year ? <div className="card-year">{item.year}</div> : null}
      </a>
      {!isTv ? (
        <PosterCardHover
          instanceId={instanceId}
          innerRef={ref}
          item={item}
          shownName={shownName}
          poster={poster}
          match={match}
          onOpenChange={setPreviewOpen}
        />
      ) : null}
    </>
  );
});

/** `next`: nothing is in the middle; the card offers the episode after the last one watched (or says when it comes out). */
export const ContinueCard = memo(function ContinueCard({ entry, onRemove, index = 0, next }: { entry: HistoryEntry; onRemove: () => void; index?: number; next?: NextUp }) {
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const t = useT();
  const it = entry.item;
  const season = entry.season ?? (it.type === 'series' && entry.lastVideoId ? (() => {
    const parts = entry.lastVideoId.split(':');
    const n = parts.length >= 3 ? Number(parts[1]) : NaN;
    return Number.isFinite(n) ? n : undefined;
  })() : undefined);
  const art = useSeasonArt(it, it.type === 'series' ? season : undefined, entry.episode);
  const ownName = useNameInLang(it);
  const name = (isStorySeries(it) && art.name !== it.name && art.name) || ownName; // each season a series by itself
  const wide = entry.epThumb || art.background || art.poster || it.background || it.poster;
  // a 330 px card on a TV: a 1280 px picture only costs memory and decoding time
  const bg = isTv ? tvSized(proxyTmdbImg(wide?.replace('/t/p/w1280/', '/t/p/w780/')), TV_WIDE_PX) : wide;
  const isPoster = !entry.epThumb && !!wide && !!art.poster && wide === art.poster;
  const pct = entry.duration ? entry.position / entry.duration : 0;
  const left = entry.duration ? Math.max(1, Math.round((entry.duration - entry.position) / 60)) : 0;
  const lang = useLang();
  const safeEpTitle = entry.epTitle && !hasCjk(entry.epTitle) ? entry.epTitle : cleanCjkText(entry.epTitle, lang);
  const when = next && next.kind !== 'done' && next.airDate ? airDateText(next.airDate, lang) : '';
  const soon = next?.kind === 'soon';
  const sub = next && next.kind !== 'done'
    ? `${t('season')} ${next.season} · ${t('episode')} ${next.episode} · ${soon ? (when ? `${t('outOn')}${when}` : t('comingSoonEp')) : t('nextEpisode')}`
    : it.type === 'series' && entry.season !== undefined
    ? `${t('season')} ${entry.season} · ${t('episode')} ${entry.episode}${safeEpTitle ? ' · ' + safeEpTitle : ''}`
    : left ? `${left} ${t('minutesLeft')}` : '';
  // an episode still to come has nothing to play: its series page
  const play = () => navigate(soon ? titleHref(it.type, it.id) : watchHref(it.type, it.id, entry.lastVideoId));
  const native = useInNativeHome();
  if (native) return (
    <NhCardMark
      card={{ id: it.id, title: name, sub: sub || undefined, img: bg, alt: wide ? [wide] : undefined, top: isPoster || undefined, progress: next ? undefined : Math.max(0.02, Math.round(pct * 100) / 100) }}
      open={play}
      focus={() => window.dispatchEvent(new CustomEvent('nh-focus-item', { detail: it }))}
    />
  );
  const body = (
    <>
      <button className="wcard-inner" style={{ width: '100%' }} onClick={play} onFocus={isTv ? () => window.dispatchEvent(new CustomEvent('tv-focus-item', { detail: it })) : undefined} aria-label={name}>
        <Img src={bg} fallbacks={isTv ? [wide] : undefined} alt="" loading="lazy" style={isPoster ? { objectPosition: 'center 22%' } : undefined} />
        <div className="wcard-shade" />
        {!isTv ? <span className="wcard-play">{soon ? <IconInfo /> : <IconPlay />}</span> : null}
        <div className="wcard-text" style={{ textAlign: 'start' }}>
          <div className="wcard-title">{name}</div>
          {sub ? <div className="wcard-sub">{sub}</div> : null}
        </div>
        {next ? null : <div className="card-progress"><span style={{ width: `${Math.max(2, pct * 100)}%` }} /></div>}
      </button>
      {!isTv ? <button className="wcard-x" onClick={onRemove} aria-label={t('removeFromRow')} title={t('removeFromRow')}><IconX /></button> : null}
      {/* (i): open the title page instead of playing (Netflix-like) */}
      {!isTv ? <button className="wcard-info" onClick={() => navigate(titleHref(it.type, it.id))} aria-label={t('moreInfo')} title={t('moreInfo')}><IconInfo /></button> : null}
    </>
  );
  if (isTv) return <div className="wcard">{body}</div>;
  return (
    <motion.div
      className="wcard"
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ duration: 0.45, delay: index * 0.05 }}
      layout
    >
      {body}
    </motion.div>
  );
});

export function SkeletonRow({ wide = false }: { wide?: boolean }) {
  return (
    <div className="row-track" style={{ overflow: 'hidden' }}>
      {Array.from({ length: 9 }).map((_, i) => (
        <div key={i} className={wide ? 'wcard' : 'card'}>
          <div className="skel" style={{ aspectRatio: wide ? '16/9' : '2/3' }} />
          {!wide && <div className="skel" style={{ height: 12, marginTop: 10, width: '70%' }} />}
        </div>
      ))}
    </div>
  );
}

function cardTmdbId(item: Item): number | undefined {
  if (item.tmdbId) return item.tmdbId;
  const m = /^tmdb:(?:movie:)?(\d+)$/.exec(item.id);
  return m ? Number(m[1]) : undefined;
}

/** The 'in cinemas' label, dropped once TMDB says the film is out digitally (a Netflix film is out on day one). */
function useNoStreamLabel(item: Item) {
  const base = noStreamYet(item);
  const id = cardTmdbId(item);
  const [digital, setDigital] = useState<boolean | undefined>(() => (id ? peekDigitalOut(id) : undefined));
  useEffect(() => {
    if (base !== 'cardInCinema' || digital !== undefined) return;
    const key = getState().settings.tmdbKey;
    if (!key) return;
    let live = true;
    (async () => {
      let tid = id;
      if (!tid && item.imdbId) tid = (await tmdbFindImdb(key, 'en', item.imdbId).catch(() => null))?.tmdbId;
      if (!tid && /^tt\d+$/.test(item.id)) tid = (await tmdbFindImdb(key, 'en', item.id).catch(() => null))?.tmdbId;
      if (!tid) return;
      const out = await fetchDigitalOut(key, tid);
      if (live) setDigital(out);
    })();
    return () => { live = false; };
  }, [base, id, item.id, item.imdbId, digital]);
  return base === 'cardInCinema' && digital ? null : base;
}

/** A new film with nothing to watch yet: not out, or still only in cinemas (unless a good copy was already found). */
function noStreamYet(item: Item): 'cardNotOut' | 'cardInCinema' | null {
  if (item.type !== 'movie' || !item.released) return null;
  const today = new Date().toISOString().slice(0, 10);
  if (item.released > today) return 'cardNotOut';
  return onlyInCinemas(item.released, undefined, readQualityGate('movie', item.imdbId || item.id)) ? 'cardInCinema' : null;
}
