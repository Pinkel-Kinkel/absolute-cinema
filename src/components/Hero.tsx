import { dropHypedObscure } from '../lib/obscure';
import { startTransition, useMemo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Item } from '../types';
import { navigate, titleHref } from '../router';
import { IconCheck, IconFilm, IconInfo, IconPlay, IconPlus, TomatoIcon } from './Icons';
import { TrailerModal } from './TrailerModal';
import { toast, viaProxy } from './ui';
import { getMeta, isPartialMeta } from '../api/meta';
import { selectDisplayLogo } from '../api/tmdb';
import { useLocalDescription } from '../api/translate';
import { lockedPlayText } from '../lib/release';
import { formatRuntime, genreLabel, useLang, useT } from '../i18n';
import { toggleMyList, useStore } from '../store';
import { useNameInLang, useProfile } from './Cards';
import { matchPercent } from '../lib/recommend';
import { useCardRatings } from '../api/ratings';
import { api } from '../api/backendClient';
import { interleaveSpotlight, SPOTLIGHT_MAX_ITEMS, SPOTLIGHT_PER_CATALOG } from './SpotlightPicker';
import { usePhoneLayout } from './MobileTabs';
import { restoreTvFocus } from '../lib/tvnav';
import { useInNativeHome } from './NativeHome';
import { tvLogo, tvSized } from '../lib/tvRow';
import { peekDigitalOut, proxyTmdbImg } from '../api/tmdb';
import { sameTitle } from '../lib/historyIndex';
import { readQualityGate } from '../lib/qualityGate';
import { artAt, wholeArtWidth } from '../lib/heroArt';
import { idleSave } from '../lib/idleSave';
import { markFirstScreen, picturesReady } from '../lib/firstScreen';
import './hero.css';

const SLIDE_MS = 9000;
const MAX_FEATURED = 4;
const HAS_HEBREW = /[\u0590-\u05FF]/;
// longer than the pause between presses, so the banner is redrawn after the remote stops and not under the next press
const TV_HERO_FOCUS_DEBOUNCE_MS = 550;
// the APK's own banner is cheap to redraw
const NATIVE_HERO_DEBOUNCE_MS = 200;

interface HeroMeta {
  name?: string;
  originalName?: string;
  logo?: string;
  poster?: string;
  genres?: string[];
  description?: string;
  runtime: string;
  release: string | null;
  background?: string;
}

// kept on the device: opening the app or coming back to Home shows the logo at once; what an earlier visit left is asked for again
const HERO_KEY = 'ac-hero-v1';
const heroMeta = new Map<string, HeroMeta>();
try { for (const [k, v] of JSON.parse(localStorage.getItem(HERO_KEY) || '[]')) heroMeta.set(k, v); } catch { /* first run */ }
const askedNow = new Set<string>();
function keepHeroMeta(k: string, m: HeroMeta) {
  heroMeta.delete(k);
  heroMeta.set(k, m);
  askedNow.add(k);
  idleSave(HERO_KEY, () => JSON.stringify([...heroMeta].slice(-16)));
}
const TITLE_WAIT_MS = 3500;

const heDesc = new Map<string, string | null>();
/** In Hebrew without a TMDB key, catalog descriptions are English: use Hebrew Wikipedia's. */
function useHebrewDescription(it: Item | undefined, lang: string) {
  const [d, setD] = useState<string | null>(null);
  useEffect(() => {
    setD(null);
    if (!it || lang !== 'he' || !it.heArticle) return;
    if (heDesc.has(it.id)) { setD(heDesc.get(it.id) || null); return; }
    let live = true;
    api(`/api/hewiki?article=${encodeURIComponent(it.heArticle)}`).then((r) => r.json()).then((j) => {
      heDesc.set(it.id, j.description || null);
      if (live) setD(j.description || null);
    }).catch(() => {});
    return () => { live = false; };
  }, [it?.id, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return d;
}

/** The address of a banner picture at this screen's size (TVs keep the light one their banner box needs). */
function sizedArt(src: string | undefined, phone = false): string | undefined {
  const url = viaProxy(src);
  if (!url || document.documentElement.classList.contains('tv')) return url;
  return artAt(url, phone ? Math.min(innerWidth, 440) : wholeArtWidth(innerWidth, innerHeight), devicePixelRatio);
}

/** The banner's picture: when one address fails it is asked for once more, then the next one is used. */
function HeroBackdrop({ sources }: { sources: (string | undefined)[] }) {
  const tv = document.documentElement.classList.contains('tv');
  const [, resized] = useState(0);
  useEffect(() => {
    if (tv) return;
    let id = 0;
    const on = () => { clearTimeout(id); id = window.setTimeout(() => resized((x) => x + 1), 300); };
    window.addEventListener('resize', on);
    return () => { clearTimeout(id); window.removeEventListener('resize', on); };
  }, [tv]);
  // the picture at this screen's size first, the plain address if that one is missing
  const urls = [...new Set(sources.flatMap((s) => [sizedArt(s), viaProxy(s)]).filter((u): u is string => !!u))];
  const [failed, setFailed] = useState<Record<string, number>>({});
  const src = urls.find((u) => (failed[u] || 0) < 2);
  if (!src) return null;
  const n = failed[src] || 0;
  const img = <img key={src + n} className="hero-art" src={src} alt="" decoding="async" onError={() => setTimeout(() => setFailed((m) => ({ ...m, [src]: n + 1 })), n ? 0 : 1200)} />;
  if (tv) return img;
  // the whole picture, never cropped; a banner wider than it is filled by its own colours behind it
  return <><img key={'fill' + src} className="hero-fill" src={artAt(src, 300)} alt="" aria-hidden />{img}</>;
}

export function Hero({
  items,
  catalogs,
  maxItems,
}: {
  items?: Item[] | null;
  catalogs?: Item[][] | null;
  maxItems?: number;
}) {
  const t = useT();
  const lang = useLang();
  const isPhone = usePhoneLayout();
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const profile = useProfile();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  // TV (like Netflix TV): the banner shows the poster the remote is on in the rows below it
  const [tvItem, setTvItem] = useState<Item | null>(null);
  const native = useInNativeHome();
  const focusEvent = native ? 'nh-focus-item' : 'tv-focus-item';
  useEffect(() => {
    if (!document.documentElement.classList.contains('tv')) return;
    let t = 0;
    const onFocusItem = (e: Event) => {
      const item = (e as CustomEvent<Item>).detail;
      window.clearTimeout(t);
      // settle first: running along a row does not repaint the banner on every press
      t = window.setTimeout(() => startTransition(() => setTvItem((cur) => (cur && cur.id === item.id ? cur : item))), native ? NATIVE_HERO_DEBOUNCE_MS : TV_HERO_FOCUS_DEBOUNCE_MS);
    };
    window.addEventListener(focusEvent, onFocusItem);
    return () => { window.removeEventListener(focusEvent, onFocusItem); window.clearTimeout(t); };
  }, [focusEvent, native]);
  const [trailer, setTrailer] = useState<string[] | null>(null);
  const [failedLogos, setFailedLogos] = useState<Record<string, true>>({});
  const [failedPosters, setFailedPosters] = useState<Record<string, true>>({});
  const rawList = useMemo(() => {
    // the banner never features something that has not come out yet
    const today = new Date().toISOString().slice(0, 10);
    const out = (x: Item) => !x.released || x.released <= today;
    if (catalogs !== undefined) {
      if (!catalogs) return [];
      return interleaveSpotlight(catalogs.map((c) => c.filter(out)), SPOTLIGHT_PER_CATALOG, maxItems ?? SPOTLIGHT_MAX_ITEMS);
    }
    return (items || []).filter((x) => x.background && out(x)).slice(0, maxItems ?? MAX_FEATURED);
  }, [items, catalogs, maxItems]);
  // the same rule as the rows: no fan-inflated unknowns (9.7 from 2.3K votes) in the banner
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    void dropHypedObscure(rawList).then((kept) => {
      if (!live) return;
      const keep = new Set(kept.map((x) => x.id));
      setHidden(new Set(rawList.filter((x) => !keep.has(x.id)).map((x) => x.id)));
    });
    return () => { live = false; };
  }, [rawList]);
  const list = useMemo(() => rawList.filter((x) => !hidden.has(x.id)), [rawList, hidden]);

  useEffect(() => { setI(0); }, [items, catalogs]);
  useEffect(() => {
    // TV: no auto-rotating hero timer (avoids periodic full-screen repaints and focus surprises)
    if (isTv || paused || tvItem || list.length < 2) return;
    const id = setTimeout(() => setI((x) => (x + 1) % list.length), SLIDE_MS);
    return () => clearTimeout(id);
  }, [i, isTv, paused, tvItem, list.length]);

  // preload the next slide artwork (skipped on TV to save memory/decode bandwidth)
  useEffect(() => {
    if (isTv) return;
    const next = list[(i + 1) % Math.max(1, list.length)];
    const src = isPhone ? sizedArt(next?.poster || next?.background, true) : sizedArt(next?.background);
    if (src) { const im = new Image(); im.src = src; }
  }, [i, list, isPhone, isTv]);

  const go = (d: number) => setI((x) => (x + d + list.length) % Math.max(1, list.length));
  // Pre-decode adjacent slides on desktop only (TV decodes on demand to avoid main-thread stalls)
  useEffect(() => {
    if (isTv || isPhone || list.length < 2) return;
    for (const d of [1, -1]) {
      const next = list[(i + d + list.length) % list.length];
      if (!next?.background) continue;
      const pic = new Image();
      pic.decoding = 'async';
      pic.src = sizedArt(next.background)!;
      pic.decode?.().catch(() => {});
    }
  }, [i, list, isTv, isPhone]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const rtl = lang === 'he';
  // arrow keys move the banner while the page is at the top
  useEffect(() => {
    if (native) return;
    const onStep = (e: Event) => {
      setTvItem(null);
      go((e as CustomEvent<number>).detail);
      // the banner's buttons are redrawn for the new film: keep the remote's focus on them
      setTimeout(() => document.querySelector<HTMLElement>('.hero-actions .btn')?.focus(), 60);
    };
    window.addEventListener('hero-step', onStep);
    return () => window.removeEventListener('hero-step', onStep);
  }, [list.length, native]);
  const nativeAct = useRef<(type: string, value: unknown) => void>(() => {});
  useEffect(() => {
    if (!native) return;
    const on = (e: Event) => { const d = (e as CustomEvent<{ type: string; value: unknown }>).detail; nativeAct.current(d.type, d.value); };
    window.addEventListener('nh-hero', on);
    return () => window.removeEventListener('nh-hero', on);
  }, [native]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // the TV remote is handled by tvnav ('hero-step'); with a keyboard, only when nothing else has focus
      if (document.documentElement.classList.contains('tv')) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && !active.closest('.hero')) return;
      if (window.scrollY > 200 || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'ArrowLeft') go(rtl ? 1 : -1);
      if (e.key === 'ArrowRight') go(rtl ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [list.length, rtl]); // eslint-disable-line react-hooks/exhaustive-deps
  const idx = list.length ? (i < list.length ? i : 0) : 0;
  const cur = tvItem || list[idx];
  const inList = useStore((s) => !!cur && s.myList.some((x) => sameTitle(x, cur)));
  // The same IMDb + Rotten Tomatoes lookup as the cards (OMDb, through the core's cache).
  const heroRatings = useCardRatings(cur || ({ id: '' } as Item), !!cur);
  const heroImdb = heroRatings.imdb || undefined;
  const heroImdbId = cur?.imdbId || heroRatings.imdbId || (cur?.id.startsWith('tt') ? cur.id : undefined);
  const heroRt = typeof heroRatings.rt === 'number' && isFinite(heroRatings.rt) ? heroRatings.rt : undefined;
  const desc = useHebrewDescription(cur, lang);
  // catalog/addon items carry no runtime and only English metahub logos: fetch localized meta (TMDB he logo/title/desc + runtime)
  const [metaMap, setMetaMap] = useState<Record<string, HeroMeta>>(() => Object.fromEntries(heroMeta));
  const [metaTry, setMetaTry] = useState(0);
  const triesRef = useRef<Record<string, number>>({});
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const inflightRef = useRef(new Set<string>());
  useEffect(() => {
    const targets = [cur, list.length > 1 ? list[(idx + 1) % list.length] : undefined].filter(Boolean) as Item[];
    for (const slide of targets) {
      const k = `${lang}|${tmdbKey ? 1 : 0}|${slide.type}|${slide.id}`;
      if (askedNow.has(k) || inflightRef.current.has(k)) continue;
      inflightRef.current.add(k);
      getMeta(slide.type, slide.id).then((m) => {
        inflightRef.current.delete(k);
        // an answer is kept even when the banner has moved on meanwhile (dropping it left the plain title there for good)
        const got: HeroMeta = {
            name: m.name,
            originalName: m.originalName,
            logo: m.logo,
            poster: m.poster,
            genres: m.genres,
            description: m.description,
            runtime: m.runtime || '',
            release: slide.type === 'movie' ? lockedPlayText(m.releaseDate || m.released, lang, new Date(), m.digitalDate, readQualityGate('movie', m.imdbId || slide.id)) : null,
            background: m.background,
        };
        // put together while TMDB did not answer (no logo): ask again first, and settle for it after a few tries
        const n = (triesRef.current[k] = (triesRef.current[k] || 0) + (isPartialMeta(m) ? 1 : 0));
        if (isPartialMeta(m) && n < 4) { setTimeout(() => { if (mounted.current) setMetaTry((x) => x + 1); }, 2000 * n); return; }
        keepHeroMeta(k, got);
        // the next slide's title is there before its turn
        if (!isTv) void picturesReady([logoOf(slide, got)]);
        if (mounted.current) setMetaMap((prev) => ({ ...prev, [k]: got }));
      }).catch(() => {
        inflightRef.current.delete(k);
        // a dropped request at start-up: ask again instead of staying without a logo
        const n = (triesRef.current[k] = (triesRef.current[k] || 0) + 1);
        if (n < 4) setTimeout(() => { if (mounted.current) setMetaTry((x) => x + 1); }, 2000 * n);
      });
    }
  }, [cur?.id, cur?.type, idx, list, lang, tmdbKey, metaTry]); // eslint-disable-line react-hooks/exhaustive-deps

  const curMetaKey = cur ? `${lang}|${tmdbKey ? 1 : 0}|${cur.type}|${cur.id}` : '';
  const curMeta = curMetaKey ? metaMap[curMetaKey] : undefined;
  // until the details load, the list item's own date already says whether the film is only in cinemas
  const lockedFull = curMeta ? curMeta.release : (cur?.type === 'movie' ? lockedPlayText(cur.released, lang, new Date(), cur.tmdbId && peekDigitalOut(cur.tmdbId) ? cur.released : undefined, readQualityGate('movie', cur.imdbId || cur.id)) : null);
  // the title's own logo is on its way: hold its place for a moment instead of flashing plain text
  const [waited, setWaited] = useState('');
  useEffect(() => {
    if (!curMetaKey || curMeta) return;
    const id = setTimeout(() => setWaited(curMetaKey), TITLE_WAIT_MS);
    return () => clearTimeout(id);
  }, [curMetaKey, curMeta]);
  const titleHeld = !!cur && !curMeta && waited !== curMetaKey;
  const logoOf = (slide: Item, m?: HeroMeta) => selectDisplayLogo({ lang, hasTmdbKey: !!tmdbKey, metaLogo: m?.logo, itemLogo: slide.logo, failed: failedLogos });
  // the opening gives way to the app when the first banner can be drawn whole: its title and its picture
  const firstDone = useRef(false);
  useEffect(() => {
    if (firstDone.current || !cur || titleHeld) return;
    firstDone.current = true;
    void picturesReady([logoOf(cur, curMeta), isPhone ? sizedArt(curMeta?.poster || cur.poster || cur.background, true) : sizedArt(cur.background || curMeta?.background)]).then(markFirstScreen);
  }, [cur, titleHeld]); // eslint-disable-line react-hooks/exhaustive-deps
  // short on the button ('In cinemas now'), the whole sentence as its tooltip
  const lockedText = lockedFull && /cinemas|בקולנוע/.test(lockedFull) ? lockedFull.split(' · ')[0] : lockedFull;
  const heroItem = useMemo<Item>(() => {
    if (!cur) return { id: '', type: 'movie', name: '' };
    if (!curMeta) return cur;
    return {
      ...cur,
      name: curMeta.name || cur.name,
      originalName: curMeta.originalName || cur.originalName,
      poster: curMeta.poster || cur.poster,
    };
  }, [cur, curMeta]);
  const displayName = useNameInLang(heroItem, !!cur);
  const rawDesc = lang === 'he' && curMeta?.description && HAS_HEBREW.test(curMeta.description)
    ? curMeta.description
    : (desc || curMeta?.description || cur?.description);
  const shownDesc = useLocalDescription(rawDesc, lang);

  // Fallback Back handler if Hero trailer is open (TrailerModal handles primary ac-back & focus restore)
  useEffect(() => {
    if (!trailer) return;
    const onBack = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      setTrailer(null);
      setPaused(false);
      restoreTvFocus(null, { immediate: true });
    };
    window.addEventListener('ac-back', onBack);
    return () => { window.removeEventListener('ac-back', onBack); };
  }, [trailer]);

  if (!list.length) {
    if (native) return null;
    if (isPhone) {
      return (
        <div className="hero-phone">
          <div className="hero-phone-card">
            <div className="skel" style={{ position: 'absolute', inset: 0, borderRadius: 0 }} />
          </div>
        </div>
      );
    }
    return <div className="hero"><div className="skel" style={{ position: 'absolute', inset: 0, borderRadius: 0 }} /></div>;
  }
  const it = cur || list[idx];
  const match = matchPercent(profile, it);
  // In Hebrew mode only a verified TMDB Hebrew logo is allowed; otherwise render the Hebrew title as styled text
  const logoUrl = logoOf(it, curMeta);

  if (isPhone) {
    const bgProxy = sizedArt(it.background, true);
    const posterCandidates = [sizedArt(curMeta?.poster, true), sizedArt(it.poster, true), viaProxy(it.poster), bgProxy, viaProxy(it.background)]
      .filter((u): u is string => Boolean(u));
    const cardArt = posterCandidates.find((u) => !failedPosters[u]) || bgProxy || '';
    const isPosterArt = Boolean(cardArt && cardArt !== bgProxy && cardArt !== viaProxy(it.background));
    const typeLabel = it.anime ? t('anime') : it.type === 'series' ? t('seriesSingle') : t('movieSingle');
    const genres = (it.genres?.length ? it.genres : curMeta?.genres) || [];
    const phoneTags = [...new Set([typeLabel, ...genres.map((g) => genreLabel(g, lang))].filter(Boolean))].slice(0, 4);

    return (
      <section className="hero-phone" aria-label={displayName}>
        <div
          className="hero-phone-card"
          onPointerDown={(e) => {
            swiped.current = false;
            if (e.pointerType !== 'mouse') swipe.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerUp={(e) => {
            const s0 = swipe.current;
            swipe.current = null;
            if (!s0) return;
            const dx = e.clientX - s0.x;
            if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(e.clientY - s0.y)) {
              swiped.current = true;
              go((dx > 0) === rtl ? 1 : -1);
            }
          }}
          onClick={() => {
            if (swiped.current) { swiped.current = false; return; }
            navigate(titleHref(it.type, it.id));
          }}
        >
          <AnimatePresence mode="sync">
            <motion.div
              key={it.id}
              className="hero-phone-bg"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.75, ease: 'easeInOut' }}
            >
              {cardArt ? (
                <img
                  src={cardArt}
                  alt=""
                  className={isPosterArt ? 'is-poster' : 'is-backdrop'}
                  onError={() => {
                    if (cardArt) setFailedPosters((m) => (m[cardArt] ? m : { ...m, [cardArt]: true }));
                  }}
                />
              ) : null}
            </motion.div>
          </AnimatePresence>
          <div className="hero-phone-shade" />
          <div className="hero-phone-content">
            <motion.div
              key={it.id}
              className="hero-phone-body"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            >
              {logoUrl ? (
                <img
                  className="hero-phone-logo"
                  src={logoUrl}
                  alt={displayName}
                  onError={() => setFailedLogos((m) => (m[logoUrl] ? m : { ...m, [logoUrl]: true }))}
                />
              ) : (
                <h1 className="hero-phone-title" dir="auto" style={titleHeld ? { visibility: 'hidden' } : undefined}>{displayName}</h1>
              )}
              {phoneTags.length ? (
                <div className="hero-phone-tags" aria-label={t('genres')}>
                  {phoneTags.map((tag, k) => (
                    <span key={`${tag}-${k}`} className="hero-phone-tag">
                      {k > 0 ? <span className="hero-phone-sep" aria-hidden="true">•</span> : null}
                      <span>{tag}</span>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="hero-phone-actions">
                {lockedText ? (
                  <button
                    type="button"
                    className="btn btn-primary hero-phone-btn"
                    disabled
                    title={lockedFull || undefined}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {lockedText}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary hero-phone-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(titleHref(it.type, it.id) + '?play=1');
                    }}
                  >
                    <IconPlay />
                    <span>{t('play')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-glass hero-phone-btn${inList ? ' in-list' : ''}`}
                  aria-pressed={inList}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleMyList(heroItem);
                  }}
                >
                  {inList ? <IconCheck /> : <IconPlus />}
                  <span>{inList ? t('inList') : t('myList')}</span>
                </button>
              </div>
            </motion.div>
          </div>
        </div>
        {list.length > 1 ? (
          <div className="hero-phone-dots">
            {list.map((x, k) => {
              const active = k === idx;
              return (
                <button
                  key={x.id}
                  type="button"
                  className={active ? 'hero-phone-dot active' : 'hero-phone-dot'}
                  onClick={() => setI(k)}
                  aria-label={x.name}
                  aria-current={active ? 'true' : undefined}
                >
                  <span className="hero-phone-dot-track">
                    {active ? (
                      <span
                        key={'p' + idx}
                        className="dot-fill"
                        style={{ animationDuration: `${SLIDE_MS}ms`, animationPlayState: paused ? 'paused' : 'running' }}
                      />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </section>
    );
  }


  const openTrailer = () => {
    setPaused(true);
    getMeta(it.type, it.id).then((m) => { if (m.trailers?.length) setTrailer(m.trailers); else { setPaused(false); navigate(titleHref(it.type, it.id)); } }).catch(() => { setPaused(false); });
  };
  const facts = [it.year, curMeta?.runtime ? formatRuntime(curMeta.runtime, lang) : '', ...(it.genres || []).slice(0, 3).map((g) => genreLabel(g, lang))].filter(Boolean);

  if (native) {
    nativeAct.current = (type, value) => {
      if (type === 'step') { setTvItem(null); go(Number(value) || 1); return; }
      if (value === 'play') { if (!lockedText) navigate(titleHref(it.type, it.id) + '?play=1'); } else if (value === 'info') navigate(titleHref(it.type, it.id));
      else if (value === 'trailer') openTrailer();
    };
    const state = {
      id: it.id, title: displayName, logo: tvLogo(proxyTmdbImg(logoUrl || undefined), 528) || null, bg: tvSized(proxyTmdbImg(it.background), 1040) || null,
      match: match ? `${match}% ${t('match')}` : null, imdb: heroImdb ? heroImdb.toFixed(1) : null, rt: heroRt !== undefined ? `${heroRt}%` : null,
      facts: facts.join(' · '), desc: shownDesc || '',
      buttons: [
        { id: 'play', label: lockedText || t('play'), disabled: !!lockedText },
        { id: 'info', label: t('moreInfo'), disabled: false },
        { id: 'trailer', label: t('trailer'), disabled: false },
      ],
    };
    return (
      <>
        <i hidden data-nh-hero={JSON.stringify(state)} />
        {trailer ? (
          <TrailerModal
            videos={trailer}
            lang={lang}
            onClose={() => { setTrailer(null); setPaused(false); }}
            onExhausted={() => { setTrailer(null); setPaused(false); toast(t('trailerUnavailable')); }}
          />
        ) : null}
      </>
    );
  }

  const heroBody = (
    <>
      {logoUrl ? (
        <img
          className="hero-logo"
          src={logoUrl}
          alt={displayName}
          decoding="async"
          onError={() => setFailedLogos((m) => (m[logoUrl] ? m : { ...m, [logoUrl]: true }))}
        />
      ) : (
        <h1 className="hero-title" dir="auto" style={titleHeld ? { visibility: 'hidden' } : undefined}>{displayName}</h1>
      )}
      <div className="hero-meta">
        {match ? <span className="hero-match">{match}% {t('match')}</span> : null}
        {/* both scores open their own site, as on the title page */}
        {heroImdb ? <a className="hero-imdb" href={heroImdbId ? `https://www.imdb.com/title/${heroImdbId}/` : `https://www.imdb.com/find/?q=${encodeURIComponent(curMeta?.originalName || it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="IMDb"><span className="imdb">IMDb</span>{heroImdb.toFixed(1)}</a> : null}
        {heroRt !== undefined ? <a className="hero-imdb" href={`https://www.rottentomatoes.com/search?search=${encodeURIComponent(curMeta?.originalName || it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="Rotten Tomatoes"><TomatoIcon fresh={heroRt >= 60} />{heroRt}%</a> : null}
      </div>
      {/* second line, plain text like a streaming service: 2026 · 2h 25m · Sci-Fi · Action */}
      <div className="hero-facts" dir="auto">
        {facts.map((x, i) => <span key={i}>{x}</span>)}
      </div>
      {shownDesc ? <p className="hero-desc" dir="auto">{shownDesc}</p> : null}
      <div className="hero-actions">
        {lockedText ? (
          <button className="btn btn-primary" disabled title={lockedFull || undefined}>{lockedText}</button>
        ) : (
          <button className="btn btn-primary" onClick={() => navigate(titleHref(it.type, it.id) + '?play=1')}><IconPlay />{t('play')}</button>
        )}
        <button className="btn btn-glass" onClick={() => navigate(titleHref(it.type, it.id))}><IconInfo />{t('moreInfo')}</button>
        {/* the trailer comes from the title's details, fetched only when asked for */}
        <button className="btn btn-glass" onClick={openTrailer}><IconFilm />{t('trailer')}</button>
      </div>
    </>
  );

  return (
    <div
      className="hero"
      onMouseEnter={isTv ? undefined : () => setPaused(true)}
      onMouseLeave={isTv ? undefined : () => setPaused(!!trailer)}
      onPointerDown={isTv ? undefined : (e) => { if (e.pointerType !== 'mouse') swipe.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={isTv ? undefined : (e) => {
        const s0 = swipe.current;
        swipe.current = null;
        if (!s0) return;
        const dx = e.clientX - s0.x;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s0.y)) go((dx > 0) === rtl ? 1 : -1);
      }}
    >
      {isTv ? (
        <div className="hero-bg">
          <HeroBackdrop key={it.id} sources={[it.background, curMeta?.background, it.poster]} />
        </div>
      ) : (
        <AnimatePresence mode="sync">
          <motion.div
            key={it.id}
            className="hero-bg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35, ease: 'easeInOut' }}
          >
            <HeroBackdrop sources={[it.background, curMeta?.background, it.poster]} />
          </motion.div>
        </AnimatePresence>
      )}
      <div className="hero-shade" />
      <div className="hero-content">
        {isTv ? (
          <div>{heroBody}</div>
        ) : (
          <motion.div
            key={it.id}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.25, ease: [0.22, 1, 0.36, 1] }}
          >
            {heroBody}
          </motion.div>
        )}
      </div>
      <AnimatePresence>
        {trailer && (
          <TrailerModal
            videos={trailer}
            lang={lang}
            onClose={() => { setTrailer(null); setPaused(false); }}
            onExhausted={() => { setTrailer(null); setPaused(false); toast(t('trailerUnavailable')); }}
          />
        )}
      </AnimatePresence>
      {!isTv && list.length > 1 && (
        <>
          {/* the banner's edges: a click or a tap moves to the next / previous film (no arrows) */}
          <div className="hero-edge left" onClick={() => go(rtl ? 1 : -1)} aria-hidden />
          <div className="hero-edge right" onClick={() => go(rtl ? -1 : 1)} aria-hidden />
        </>
      )}
      {!isTv && list.length > 1 && (
        <div className="hero-dots">
          {list.map((x, k) => {
            const active = k === idx;
            return (
              <button
                key={x.id}
                type="button"
                className={active ? 'hero-dot active' : 'hero-dot'}
                tabIndex={-1}
                onClick={() => setI(k)}
                aria-label={x.name}
                aria-current={active ? 'true' : undefined}
                title={x.name}
              >
                <span className="hero-dot-track">
                  {active ? (
                    <span
                      key={'a' + idx}
                      className="dot-fill"
                      style={{ animationDuration: `${SLIDE_MS}ms`, animationPlayState: paused ? 'paused' : 'running' }}
                    />
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
