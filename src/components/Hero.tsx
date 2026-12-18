import { dropHypedObscure } from '../lib/obscure';
import { useMemo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Item } from '../types';
import { navigate, titleHref } from '../router';
import { IconCheck, IconFilm, IconInfo, IconPlay, IconPlus, TomatoIcon } from './Icons';
import { TrailerModal } from './TrailerModal';
import { toast } from './ui';
import { getMeta } from '../api/meta';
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
import './hero.css';

const SLIDE_MS = 9000;
const MAX_FEATURED = 4;
const HAS_HEBREW = /[\u0590-\u05FF]/;

const viaProxy = (src?: string) => {
  if (!src) return src;
  let u = src.startsWith('https://image.tmdb.org/') ? 'https://wsrv.nl/?url=' + src.slice(8) : src;
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv') && u.includes('image.tmdb.org/t/p/original/')) {
    u = u.replace('/t/p/original/', '/t/p/w1280/');
  }
  return u;
};

interface HeroMeta {
  name?: string;
  originalName?: string;
  logo?: string;
  poster?: string;
  genres?: string[];
  description?: string;
  runtime: string;
  release: string | null;
}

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
  useEffect(() => {
    if (!document.documentElement.classList.contains('tv')) return;
    let t = 0;
    const onFocusItem = (e: Event) => {
      const item = (e as CustomEvent<Item>).detail;
      window.clearTimeout(t);
      // settle first: running along a row does not repaint the banner on every press
      t = window.setTimeout(() => setTvItem((cur) => (cur && cur.id === item.id ? cur : item)), 220);
    };
    window.addEventListener('tv-focus-item', onFocusItem);
    return () => { window.removeEventListener('tv-focus-item', onFocusItem); window.clearTimeout(t); };
  }, []);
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
    const src = isPhone ? viaProxy(next?.poster || next?.background) : next?.background;
    if (src) { const im = new Image(); im.src = src; }
  }, [i, list, isPhone, isTv]);

  const go = (d: number) => setI((x) => (x + d + list.length) % Math.max(1, list.length));
  // Pre-decode adjacent slides on desktop only (TV decodes on demand to avoid main-thread stalls)
  useEffect(() => {
    if (isTv || list.length < 2) return;
    for (const d of [1, -1]) {
      const next = list[(i + d + list.length) % list.length];
      if (!next?.background) continue;
      const pic = new Image();
      pic.decoding = 'async';
      pic.src = next.background;
      pic.decode?.().catch(() => {});
    }
  }, [i, list, isTv]);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const rtl = lang === 'he';
  // arrow keys move the banner while the page is at the top
  useEffect(() => {
    const onStep = (e: Event) => {
      setTvItem(null);
      go((e as CustomEvent<number>).detail);
      // the banner's buttons are redrawn for the new film: keep the remote's focus on them
      setTimeout(() => document.querySelector<HTMLElement>('.hero-actions .btn')?.focus(), 60);
    };
    window.addEventListener('hero-step', onStep);
    return () => window.removeEventListener('hero-step', onStep);
  }, [list.length]);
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
  const inList = useStore((s) => !!cur && s.myList.some((x) => x.id === cur.id));
  // The same IMDb + Rotten Tomatoes lookup as the cards (OMDb, through the core's cache).
  const heroRatings = useCardRatings(cur || ({ id: '' } as Item), !!cur);
  const heroImdb = heroRatings.imdb || undefined;
  const heroImdbId = cur?.imdbId || heroRatings.imdbId || (cur?.id.startsWith('tt') ? cur.id : undefined);
  const heroRt = typeof heroRatings.rt === 'number' && isFinite(heroRatings.rt) ? heroRatings.rt : undefined;
  const desc = useHebrewDescription(cur, lang);
  // catalog/addon items carry no runtime and only English metahub logos: fetch localized meta (TMDB he logo/title/desc + runtime)
  const [metaMap, setMetaMap] = useState<Record<string, HeroMeta>>({});
  const inflightRef = useRef(new Set<string>());
  useEffect(() => {
    const targets = [cur, list.length > 1 ? list[(idx + 1) % list.length] : undefined].filter(Boolean) as Item[];
    let live = true;
    for (const slide of targets) {
      const k = `${lang}|${tmdbKey ? 1 : 0}|${slide.type}|${slide.id}`;
      if (metaMap[k] !== undefined || inflightRef.current.has(k)) continue;
      inflightRef.current.add(k);
      getMeta(slide.type, slide.id).then((m) => {
        inflightRef.current.delete(k);
        if (!live) return;
        setMetaMap((prev) => ({
          ...prev,
          [k]: {
            name: m.name,
            originalName: m.originalName,
            logo: m.logo,
            poster: m.poster,
            genres: m.genres,
            description: m.description,
            runtime: m.runtime || '',
            release: slide.type === 'movie' ? lockedPlayText(m.releaseDate || m.released, lang, new Date(), m.digitalDate) : null,
          },
        }));
      }).catch(() => {
        inflightRef.current.delete(k);
      });
    }
    return () => { live = false; };
  }, [cur?.id, cur?.type, idx, list, lang, tmdbKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const curMetaKey = cur ? `${lang}|${tmdbKey ? 1 : 0}|${cur.type}|${cur.id}` : '';
  const curMeta = curMetaKey ? metaMap[curMetaKey] : undefined;
  // until the details load, the list item's own date already says whether the film is only in cinemas
  const lockedFull = curMeta ? curMeta.release : (cur?.type === 'movie' ? lockedPlayText(cur.released, lang) : null);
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
  const logoUrl = selectDisplayLogo({
    lang,
    hasTmdbKey: !!tmdbKey,
    metaLogo: curMeta?.logo,
    itemLogo: it.logo,
    failed: failedLogos,
  });

  if (isPhone) {
    const bgProxy = viaProxy(it.background);
    const posterCandidates = [curMeta?.poster, it.poster, it.background]
      .map(viaProxy)
      .filter((u): u is string => Boolean(u));
    const cardArt = posterCandidates.find((u) => !failedPosters[u]) || bgProxy || '';
    const isPosterArt = Boolean(cardArt && cardArt !== bgProxy);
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
                <h1 className="hero-phone-title" dir="auto">{displayName}</h1>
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
        <h1 className="hero-title" dir="auto">{displayName}</h1>
      )}
      <div className="hero-meta">
        {match ? <span className="hero-match">{match}% {t('match')}</span> : null}
        {/* both scores open their own site, as on the title page */}
        {heroImdb ? <a className="hero-imdb" href={heroImdbId ? `https://www.imdb.com/title/${heroImdbId}/` : `https://www.imdb.com/find/?q=${encodeURIComponent(curMeta?.originalName || it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="IMDb"><span className="imdb">IMDb</span>{heroImdb.toFixed(1)}</a> : null}
        {heroRt !== undefined ? <a className="hero-imdb" href={`https://www.rottentomatoes.com/search?search=${encodeURIComponent(curMeta?.originalName || it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="Rotten Tomatoes"><TomatoIcon fresh={heroRt >= 60} />{heroRt}%</a> : null}
      </div>
      {/* second line, plain text like a streaming service: 2026 · 2h 25m · Sci-Fi · Action */}
      <div className="hero-facts" dir="auto">
        {[it.year, curMeta?.runtime ? formatRuntime(curMeta.runtime, lang) : '', ...(it.genres || []).slice(0, 3).map((g) => genreLabel(g, lang))]
          .filter(Boolean).map((x, i) => <span key={i}>{x}</span>)}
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
        <button className="btn btn-glass" onClick={() => {
          setPaused(true);
          getMeta(it.type, it.id).then((m) => { if (m.trailers?.length) setTrailer(m.trailers); else { setPaused(false); navigate(titleHref(it.type, it.id)); } }).catch(() => { setPaused(false); });
        }}><IconFilm />{t('trailer')}</button>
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
          {it.background ? <img src={viaProxy(it.background)} alt="" decoding="async" /> : null}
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
            <img
              src={it.background}
              alt=""
            />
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
