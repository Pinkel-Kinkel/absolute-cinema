import { useMemo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Item } from '../types';
import { navigate, titleHref } from '../router';
import { IconFilm, IconInfo, IconPlay, IconX, TomatoIcon } from './Icons';
import { getMeta } from '../api/meta';
import { useLocalDescription } from '../api/translate';
import { releaseLabel } from '../lib/release';
import { formatRuntime, genreLabel, useLang, useT } from '../i18n';
import { useProfile } from './Cards';
import { matchPercent } from '../lib/recommend';
import { useCardRatings } from '../api/ratings';
import { api } from '../api/backendClient';
import { interleaveSpotlight, SPOTLIGHT_MAX_ITEMS, SPOTLIGHT_PER_CATALOG } from './SpotlightPicker';
import './hero.css';

const SLIDE_MS = 9000;
const MAX_FEATURED = 4;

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
  const profile = useProfile();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [trailer, setTrailer] = useState<string | null>(null);
  const [failedLogos, setFailedLogos] = useState<Record<string, true>>({});
  const list = useMemo(() => {
    if (catalogs !== undefined) {
      if (!catalogs) return [];
      return interleaveSpotlight(catalogs, SPOTLIGHT_PER_CATALOG, maxItems ?? SPOTLIGHT_MAX_ITEMS);
    }
    return (items || []).filter((x) => x.background).slice(0, maxItems ?? MAX_FEATURED);
  }, [items, catalogs, maxItems]);

  useEffect(() => { setI(0); }, [items, catalogs]);
  useEffect(() => {
    if (paused || list.length < 2) return;
    const id = setTimeout(() => setI((x) => (x + 1) % list.length), SLIDE_MS);
    return () => clearTimeout(id);
  }, [i, paused, list.length]);

  // preload the next backdrop
  useEffect(() => {
    const next = list[(i + 1) % Math.max(1, list.length)];
    if (next?.background) { const im = new Image(); im.src = next.background; }
  }, [i, list]);

  const go = (d: number) => setI((x) => (x + d + list.length) % Math.max(1, list.length));
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const rtl = lang === 'he';
  // arrow keys move the banner while the page is at the top
  useEffect(() => {
    const onStep = (e: Event) => {
      go((e as CustomEvent<number>).detail);
      // the banner's buttons are redrawn for the new film: keep the remote's focus on them
      setTimeout(() => document.querySelector<HTMLElement>('.hero-actions .btn')?.focus(), 60);
    };
    window.addEventListener('hero-step', onStep);
    return () => window.removeEventListener('hero-step', onStep);
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (window.scrollY > 200 || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'ArrowLeft') go(rtl ? 1 : -1);
      if (e.key === 'ArrowRight') go(rtl ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const idx = list.length ? (i < list.length ? i : 0) : 0;
  const cur = list[idx];
  // The same IMDb + Rotten Tomatoes lookup as the cards (OMDb, through the core's cache).
  const heroRatings = useCardRatings(cur || ({ id: '' } as Item), !!cur);
  const heroImdb = heroRatings.imdb || undefined;
  const heroImdbId = cur?.imdbId || heroRatings.imdbId || (cur?.id.startsWith('tt') ? cur.id : undefined);
  const heroRt = typeof heroRatings.rt === 'number' && isFinite(heroRatings.rt) ? heroRatings.rt : undefined;
  const desc = useHebrewDescription(cur, lang);
  const shownDesc = useLocalDescription(desc || cur?.description, lang);
  // catalog items carry no running time: it comes from the title's details (the same fetch the trailer uses)
  const [runtimes, setRuntimes] = useState<Record<string, string>>({});
  const [releases, setReleases] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!cur || runtimes[cur.id] !== undefined) return;
    getMeta(cur.type, cur.id).then((m) => {
      setRuntimes((r) => ({ ...r, [cur.id]: m.runtime || '' }));
      if (cur.type === 'movie') setReleases((r) => ({ ...r, [cur.id]: releaseLabel(m.releaseDate, lang) }));
    }).catch(() => {});
  }, [cur?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list.length) return <div className="hero"><div className="skel" style={{ position: 'absolute', inset: 0, borderRadius: 0 }} /></div>;
  const it = list[idx];
  const match = matchPercent(profile, it);
  // English logos would contradict a Hebrew title, so in Hebrew we show the name in text
  const showLogo = Boolean(it.logo && !failedLogos[it.id] && !(lang === 'he' && it.originalName));

  return (
    <div
      className="hero"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(!!trailer)}
      onPointerDown={(e) => { if (e.pointerType !== 'mouse') swipe.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={(e) => {
        const s0 = swipe.current;
        swipe.current = null;
        if (!s0) return;
        const dx = e.clientX - s0.x;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s0.y)) go((dx > 0) === rtl ? 1 : -1);
      }}
    >
      <AnimatePresence mode="sync">
        <motion.div
          key={it.id}
          className="hero-bg"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 1.1, ease: 'easeInOut' }}
        >
          <motion.img
            src={it.background}
            alt=""
            initial={{ scale: 1.12 }}
            animate={{ scale: 1.0 }}
            transition={{ duration: SLIDE_MS / 1000 + 2, ease: 'linear' }}
          />
        </motion.div>
      </AnimatePresence>
      <div className="hero-shade" />
      <div className="hero-content">
        <motion.div
            key={it.id}
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.25, ease: [0.22, 1, 0.36, 1] }}
          >
            {showLogo ? (
              <img
                className="hero-logo"
                src={it.logo}
                alt={it.name}
                onError={() => setFailedLogos((m) => (m[it.id] ? m : { ...m, [it.id]: true }))}
              />
            ) : (
              <h1 className="hero-title">{it.name}</h1>
            )}
            <div className="hero-meta">
              {match ? <span className="hero-match">{match}% {t('match')}</span> : null}
              {/* both scores open their own site, as on the title page */}
              {heroImdb ? <a className="hero-imdb" href={heroImdbId ? `https://www.imdb.com/title/${heroImdbId}/` : `https://www.imdb.com/find/?q=${encodeURIComponent(it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="IMDb"><span className="imdb">IMDb</span>{heroImdb.toFixed(1)}</a> : null}
              {heroRt !== undefined ? <a className="hero-imdb" href={`https://www.rottentomatoes.com/search?search=${encodeURIComponent(it.originalName || it.name)}`} target="_blank" rel="noreferrer" title="Rotten Tomatoes"><TomatoIcon fresh={heroRt >= 60} />{heroRt}%</a> : null}
              {it.year ? <span className="hero-year">{it.year}</span> : null}
              {runtimes[it.id] ? <span className="hero-year">{formatRuntime(runtimes[it.id], lang)}</span> : null}
              {(it.genres || []).slice(0, 3).map((g) => <span key={g} className="chip">{genreLabel(g, lang)}</span>)}
            </div>
            {shownDesc ? <p className="hero-desc" dir="auto">{shownDesc}</p> : null}
            <div className="hero-actions">
              {releases[it.id] ? (
                <button className="btn btn-primary" disabled title={releases[it.id]!}>{lang === 'he' ? 'עוד לא יצא' : 'Not out yet'} · {releases[it.id]}</button>
              ) : (
                <button className="btn btn-primary" onClick={() => navigate(titleHref(it.type, it.id) + '?play=1')}><IconPlay />{t('play')}</button>
              )}
              <button className="btn btn-glass" onClick={() => navigate(titleHref(it.type, it.id))}><IconInfo />{t('moreInfo')}</button>
              {/* the trailer comes from the title's details, fetched only when asked for */}
              <button className="btn btn-glass" onClick={() => {
                setPaused(true);
                getMeta(it.type, it.id).then((m) => { if (m.trailers?.[0]) setTrailer(m.trailers[0]); else navigate(titleHref(it.type, it.id)); }).catch(() => {});
              }}><IconFilm />{t('trailer')}</button>
            </div>
          </motion.div>
      </div>
      <AnimatePresence>
        {trailer && (
          <div className="modal">
            <motion.div className="scrim" onClick={() => { setTrailer(null); setPaused(false); }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
            <motion.div className="modal-frame" initial={{ opacity: 0, scale: 0.9, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
              <iframe src={`https://www.youtube-nocookie.com/embed/${trailer}?autoplay=1&rel=0&modestbranding=1&hl=${lang}&cc_lang_pref=${lang}`} allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen title="trailer" />
              <button className="icon-btn" style={{ position: 'absolute', top: 10, insetInlineEnd: 10, background: 'rgba(0,0,0,.6)' }} onClick={() => { setTrailer(null); setPaused(false); }} aria-label={t('back')}><IconX /></button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {list.length > 1 && (
        <>
          {/* the banner's edges: a click or a tap moves to the next / previous film (no arrows) */}
          <div className="hero-edge left" onClick={() => go(rtl ? 1 : -1)} aria-hidden />
          <div className="hero-edge right" onClick={() => go(rtl ? -1 : 1)} aria-hidden />
        </>
      )}
      {list.length > 1 && (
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
