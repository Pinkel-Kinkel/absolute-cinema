import { DownloadButton } from './Downloads';
import { readQualityGate } from '../lib/qualityGate';
import '../components/qualityGate.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { getMeta, getRatings, isPartialMeta, searchTitles, seasonEpisodes } from '../api/meta';
import { cinemetaMeta } from '../api/cinemeta';
import { getJson } from '../api/http';
import { cleanCjkText, hasCjk, isHebrewPosterUrl, resolveDetailTitles, sanitizePeopleNames, selectDisplayLogo } from '../api/tmdb';
import { historyFor, sameTitle } from '../lib/historyIndex';
import { markManyWatched, markWatched, rate, rememberItem, setSeriesAllWatched, setSeriesAudio, toggleMyList, useStore } from '../store';
import { formatRuntime, genreLabel, useLang, useT, type TKey } from '../i18n';
import { warmStreams } from '../api/addons';
import { cinemaNow, inCinemaLabel, lockedPlayText, noDigitalYet, onlyInCinemas, releaseLabel } from '../lib/release';
import { useLocalDescription } from '../api/translate';
import type { Episode, HistoryEntry, Item, Kind, Lang, Meta, Ratings, StreamInfo } from '../types';
import { navigate, titleHref, watchHref } from '../router';
import {
  getFranchise,
  fItemName,
  fToItem,
  matchSpinoffSearchResult,
  partitionSpecials,
  type DetectedSpinoff,
  type Franchise,
  type FItem,
} from '../api/franchise';
import { getSeasons, seasonText, type Seasons } from '../api/seasons';
import { isOwnSeasonName, peekSeasons, seasonOwnName } from '../api/seasons';
import { getSeasonTrailers, useSeasonArt, useSeasonTrailers } from '../api/seasonArt';
import { Img, RatingBadges, Spinner, toast, viaProxy } from '../components/ui';
import { artAt } from '../lib/heroArt';
import { useNameInLang, useProfile } from '../components/Cards';
import { matchPercent } from '../lib/recommend';
import { IconBookmark, IconEye, IconFilm, IconPlay, IconPlus, IconSearch, IconThumbDown, IconThumbUp, IconTv, IconX, IconLove, IconStack, IconCheck, TomatoIcon } from '../components/Icons';
import { usePhoneLayout } from '../components/MobileTabs';
import { RowShell } from '../components/Row';
import { PosterCard } from '../components/Cards';
import { SourcesSheet, rememberPick } from '../components/Sources';
import { TrailerModal } from '../components/TrailerModal';
import './detail.css';
import '../components/detailPhone.css';
import { checkReleaseAlertsNow, probeMovieQualityGate, requestSystemNotificationPermission, shouldProbeMovieQualityGate } from '../lib/releaseWatch';
import { WatchOrder } from '../components/WatchOrder';
import { rankTrailerVideos, resolveDetailTrailerKeys, trailerKeys } from '../lib/trailers';
import { backgroundTrailerUrl, useBackgroundTrailer } from '../lib/ytPlayer';
import { buildWatchOrder } from '../lib/watchOrder';
import { pickSeasonTarget } from '../lib/playTarget';
import { airDateText, airedEpisodes, caughtUp, midSeason, nextToAir } from '../lib/aired';
import { peekAir } from '../lib/airStore';
import { nextUp, stillAiring } from '../lib/nextUp';
import { isStorySeries, storyName, storyOf, storyShow } from '../lib/stories';

export type PhoneDetailTab = 'episodes' | 'order' | 'similar' | 'collection' | 'trailers';

// Catalogs sometimes return generic English category names as spin-off titles.
function localSeasonLabel(label: string, t: ReturnType<typeof useT>) {
  const labels: Record<string, TKey> = { series: 'series', specials: 'specials', 'mini-series': 'miniSeries',
    'mini series': 'miniSeries', miniseries: 'miniSeries', shorts: 'shorts',
    'spin-off': 'spinOff', 'spin off': 'spinOff' };
  const key = labels[label.trim().toLowerCase()];
  return key ? t(key) : label;
}

const IconSound = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></svg>
);
const IconMuted = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z" /><path d="m22 9-6 6" /><path d="m16 9 6 6" /></svg>
);
const IconShare = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
    <path d="m16 6-4-4-4 4" />
    <path d="M12 2v13" />
  </svg>
);
const IconRestart = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

export function getResumeProgress(
  type: Kind,
  target: { showId: string; videoId: string } | null,
  history: HistoryEntry | undefined,
  spinHistory: HistoryEntry | undefined,
  isSpin: boolean,
): { ratio: number; remainingMin: number } | null {
  if (!target) return null;
  if (type === 'movie') {
    if (!history || history.finished || !(history.position > 60) || !(history.duration > 0)) return null;
    const ratio = Math.min(0.98, Math.max(0.02, history.position / history.duration));
    const remainingMin = Math.max(1, Math.round((history.duration - history.position) / 60));
    return { ratio, remainingMin };
  }
  const h = isSpin ? spinHistory : history;
  const ep = h?.videos?.[target.videoId];
  if (!ep || ep.finished || !(ep.position > 0) || !(ep.duration > 0)) return null;
  const ratio = Math.min(0.98, Math.max(0.02, ep.position / ep.duration));
  const remainingMin = Math.max(1, Math.round((ep.duration - ep.position) / 60));
  return { ratio, remainingMin };
}

/** True only when the primary button resumes this exact movie or episode from mid-playback (not fresh or next unwatched). */
export function shouldOfferDetailStartOver(opts: {
  type: Kind;
  target: { showId: string; videoId: string } | null;
  history: HistoryEntry | undefined;
  spinHistory?: HistoryEntry | undefined;
  isSpin?: boolean;
  locked?: boolean;
  gateBlocked?: boolean;
}): boolean {
  if (opts.locked || opts.gateBlocked || !opts.target) return false;
  if (opts.type === 'movie') {
    const h = opts.history;
    if (!h || h.finished) return false;
    const v = h.videos?.[opts.target.videoId];
    if (v?.finished) return false;
    const pos = v ? v.position : h.position;
    return Number.isFinite(pos) && pos > 60;
  }
  const h = opts.isSpin ? opts.spinHistory : opts.history;
  const ep = h?.videos?.[opts.target.videoId];
  return Boolean(ep && !ep.finished && Number.isFinite(ep.position) && ep.position > 30);
}

export function buildPhoneDetailTabs(opts: {
  type: Kind;
  hasEpisodes: boolean;
  hasSimilar: boolean;
  hasCollection: boolean;
  hasOrder?: boolean;
  hasTrailers?: boolean;
}): PhoneDetailTab[] {
  const tabs: PhoneDetailTab[] = [];
  if (opts.type === 'series' && opts.hasEpisodes) tabs.push('episodes');
  if (opts.hasOrder) tabs.push('order');
  if (opts.hasTrailers) tabs.push('trailers');
  if (opts.hasSimilar) tabs.push('similar');
  if (opts.hasCollection) tabs.push('collection');
  return tabs;
}

const spinoffSearchCache = new Map<string, Promise<Item | null>>();
function lookupSpinoffItem(name: string, excludeIds: (string | undefined)[], lang: Lang, hasTmdb: boolean): Promise<Item | null> {
  const k = `${lang}|${hasTmdb ? 1 : 0}|${name.toLowerCase()}|${excludeIds.filter(Boolean).join(',')}`;
  if (!spinoffSearchCache.has(k)) {
    const p = searchTitles(name)
      .then((items) => matchSpinoffSearchResult(name, items, excludeIds))
      .catch(() => null);
    spinoffSearchCache.set(k, p);
  }
  return spinoffSearchCache.get(k)!;
}

export function Detail({ type, id, autoplay, season: startSeason }: { type: Kind; id: string; autoplay: boolean; season?: number }) {
  const t = useT();
  const lang = useLang();
  const isPhone = usePhoneLayout();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [err, setErr] = useState(false);
  const [ratings, setRatings] = useState<Ratings>({});
  const [trailer, setTrailer] = useState<string[] | null>(null);
  const [failedTrailers, setFailedTrailers] = useState<string[]>([]);
  const [fr, setFr] = useState<Franchise | null>(null);
  const [spin, setSpin] = useState<Meta | null>(null); // a spin-off show opened from its "season" tab
  const [spinRatings, setSpinRatings] = useState<Ratings>({});
  const [seasonInfo, setSeasonInfo] = useState<Seasons | null>(null);
  const [curSeason, setCurSeason] = useState<number | null>(null);
  const [watchSeason, setWatchSeason] = useState<{ season: number } | null>(null);
  const [extraSpinOpen, setExtraSpinOpen] = useState(false);
  const [resolvedSpinoffs, setResolvedSpinoffs] = useState<Record<string, Item | null>>({});
  const [phoneTab, setPhoneTab] = useState<PhoneDetailTab>(type === 'series' ? 'episodes' : 'similar');
  const [rateOpen, setRateOpen] = useState(false);
  const [phoneEpisodes, setPhoneEpisodes] = useState<Episode[]>([]);
  useEffect(() => {
    setSpinRatings({});
    if (!spin) return;
    let live = true;
    getRatings(spin).then((r) => live && setSpinRatings(r)).catch(() => {});
    return () => { live = false; };
  }, [spin]);
  useEffect(() => {
    if (!rateOpen) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.dp-rate-wrap')) setRateOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault(); e.stopPropagation(); setRateOpen(false);
      }
    };
    const onBack = (e: Event) => { if (e.defaultPrevented) return; e.preventDefault(); setRateOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key, true);
    window.addEventListener('ac-back', onBack);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('ac-back', onBack);
    };
  }, [rateOpen]);
  const [sheetFor, setSheetFor] = useState<{ videoId: string; title: string } | null>(null);
  const [probedGate, setProbedGate] = useState<{ videoId: string; blocked: boolean } | null>(null);
  const omdbKey = useStore((s) => s.settings.omdbKey + '|' + s.settings.mdblistKey);

  useEffect(() => {
    let live = true;
    let again = 0;
    setMeta(null); setPhoneEpisodes([]); setErr(false); setRatings({}); setResolvedSpinoffs({}); setProbedGate(null);
    setPhoneTab(type === 'series' ? 'episodes' : 'similar');
    setRateOpen(false);
    window.scrollTo({ top: 0 });
    getMeta(type, id).then((m) => {
      if (!live) return;
      if (m.type !== type) { navigate(titleHref(m.type, id), true); return; }
      setMeta(m);
      rememberItem(m);
      setRatings({ imdb: m.imdbRating, tmdb: m.tmdbRating });
      getRatings(m).then((r) => live && setRatings(r));
      setFr(null); setSpin(null); setSeasonInfo(null); setCurSeason(null); setExtraSpinOpen(false); setWatchSeason(null);
      if (type === 'series' && m.imdbId) getSeasons(m.imdbId).then((s) => live && setSeasonInfo(s)).catch(() => {});
      if (m.imdbId) getFranchise(m.imdbId, type).then((f) => live && setFr(f)).catch(() => {});
      // TMDB did not answer: the page opens without its logo, which is filled in as soon as TMDB does
      const refill = (n: number) => {
        again = window.setTimeout(() => {
          getMeta(type, id).then((x) => {
            if (!live) return;
            if (!isPartialMeta(x)) { if (x.type === type) { setMeta(x); rememberItem(x); } } else if (n < 4) refill(n + 1);
          }).catch(() => {});
        }, 2500 * n);
      };
      if (isPartialMeta(m)) refill(1);
    }).catch(() => live && setErr(true));
    return () => { live = false; window.clearTimeout(again); };
  }, [type, id, lang, tmdbKey, omdbKey]);

  // If imdb-ratings.bin finishes loading after Detail opened, fill in the IMDb badge
  useEffect(() => {
    const targetMeta = spin || meta;
    if (!targetMeta) return;
    const curImdbRating = spin ? spinRatings.imdb : ratings.imdb;
    if (typeof curImdbRating === 'number' && curImdbRating > 0) return;
    let live = true;
    const onReady = () => {
      getRatings(targetMeta).then((r) => {
        if (!live) return;
        if (spin) setSpinRatings(r);
        else setRatings(r);
      }).catch(() => {});
    };
    window.addEventListener('ac-imdb-ready', onReady);
    return () => { live = false; window.removeEventListener('ac-imdb-ready', onReady); };
  }, [meta, spin, ratings.imdb, spinRatings.imdb]);

  // a story opened by its TMDB id (an old link, a saved title): its season in the series that holds it
  const moved = type === 'series' ? storyOf({ id, type }) : undefined;
  useEffect(() => { if (moved) navigate(titleHref(type, id) + (autoplay ? '&play=1' : ''), true); }, [moved, type, id, autoplay]);

  const history = useStore((s) => historyFor(s.history, { id, type, imdbId: meta?.imdbId, tmdbId: meta?.tmdbId }));
  const spinHistory = useStore((s) => (spin ? historyFor(s.history, spin) : undefined));
  const inList = useStore((s) => s.myList.some((x) => sameTitle(x, meta || { id, type })));
  const myRating = useStore((s) => s.ratings[id]);
  const profile = useProfile();
  const match = meta ? matchPercent(profile, meta) : null;

  // Separate real Season-0 specials from spin-off series stuffed into Season 0
  const specialsSplit = useMemo(() => {
    if (type !== 'series' || !meta) return { realSpecials: [] as Episode[], spinoffs: [] as DetectedSpinoff[] };
    return partitionSpecials(meta.episodes || [], {
      showNames: [meta.name, meta.originalName],
      related: fr?.related,
    });
  }, [type, meta, fr?.related]);

  const extraSpinoffs = useMemo(
    () => specialsSplit.spinoffs.filter((sp) => !sp.related),
    [specialsSplit.spinoffs],
  );

  // Look up real catalog entries for prefix-detected spin-offs so their cards link directly to their series page
  useEffect(() => {
    if (!meta || !extraSpinoffs.length) return;
    let live = true;
    const exclude = [meta.id, meta.imdbId];
    for (const sp of extraSpinoffs) {
      lookupSpinoffItem(sp.name, exclude, lang, !!tmdbKey).then((item) => {
        if (!live) return;
        setResolvedSpinoffs((prev) => (prev[sp.key] === item ? prev : { ...prev, [sp.key]: item }));
      });
    }
    return () => { live = false; };
  }, [meta, extraSpinoffs, lang, tmdbKey]);

  const visibleSeasons = useMemo(() => {
    const raw = meta?.seasons || [];
    if (type !== 'series' || !meta) return raw;
    const hasRawS0 = (meta.episodes || []).some((e) => e.season === 0);
    if (hasRawS0 && specialsSplit.realSpecials.length === 0 && specialsSplit.spinoffs.length > 0) {
      return raw.filter((s) => s !== 0);
    }
    return raw;
  }, [type, meta, specialsSplit]);

  const defaultSeason = useMemo(() => {
    if (type !== 'series' || !visibleSeasons.length) return undefined;
    if (startSeason && visibleSeasons.includes(startSeason)) return startSeason;
    if (history?.season !== undefined && visibleSeasons.includes(history.season)) {
      // finished that whole season: open on the next one
      const eps = (meta?.episodes || []).filter((e) => e.season === history.season);
      const done = eps.length > 0 && eps.every((e) => history.videos?.[e.id]?.finished);
      const next = done && !isStorySeries(meta) ? visibleSeasons.find((s) => s > history.season!) : undefined;
      return next ?? history.season;
    }
    return visibleSeasons.find((s) => s > 0) ?? visibleSeasons[0];
  }, [type, visibleSeasons, history?.season, history?.videos, meta, startSeason]);

  const activeSeason = !spin && type === 'series'
    ? (curSeason !== null && visibleSeasons.includes(curSeason) ? curSeason : defaultSeason)
    : undefined;

  // each season a story of its own: this page is about the chosen one only
  const stories = !spin && isStorySeries(meta) && activeSeason !== undefined && activeSeason > 0;
  const storyTmdb = stories ? storyShow(meta?.imdbId || id, activeSeason) : undefined;
  const [storyMeta, setStoryMeta] = useState<Meta | null>(null);
  useEffect(() => {
    setStoryMeta(null);
    if (!storyTmdb || !tmdbKey) return;
    let live = true;
    getMeta('series', `tmdb:series:${storyTmdb}`).then((m) => { if (live) setStoryMeta(m); }).catch(() => {});
    return () => { live = false; };
  }, [storyTmdb, tmdbKey, lang]);

  // what "Play" means right now (matches the selected season or spin-off)
  const target = useMemo(() => {
    if (!meta) return null;
    if (type === 'movie') {
      const vid = meta.imdbId || id;
      const resume = history && !history.finished && history.position > 60 ? history.position : 0;
      return { showId: id, videoId: vid, label: resume ? t('resume') : t('play'), sub: '' };
    }
    if (spin) {
      const spinEps = (spin.episodes || []).filter((e) => e.season > 0);
      return pickSeasonTarget(spinEps, spinHistory, spin.id, lang, t);
    }
    if (activeSeason !== undefined) {
      const seasonEps = activeSeason === 0
        ? specialsSplit.realSpecials
        : (meta.episodes || []).filter((e) => e.season === activeSeason);
      if (seasonEps.length) {
        const r = pickSeasonTarget(seasonEps, history, id, lang, t);
        // this season is all watched: continue with what is left in the series (or watch it again)
        // a story of its own has no season number to speak of
        if (r && storyTmdb) return { ...r, sub: r.sub.replace(/^.*? · /, '') };
        if (stories || r?.label !== t('watchAgain')) return r;
      }
    }
    const allEps = (meta.episodes || []).filter((e) => e.season > 0);
    return pickSeasonTarget(allEps, history, id, lang, t);
  }, [meta, spin, activeSeason, specialsSplit.realSpecials, history, spinHistory, type, id, lang, t, stories, storyTmdb]);

  // the whole series watched: its poster gets the same check mark as a watched film
  const seriesAllDone = useMemo(() => {
    // Every episode that is out was watched. Whether that makes the series 'watched': see onAir below.
    if (type !== 'series' || !meta || !history) return undefined;
    const listed = (meta.seasons || []).filter((n) => n > 0).every((n) => meta.episodes?.some((e) => e.season === n));
    return listed ? caughtUp(meta.episodes, history) : undefined;
  }, [type, meta, history]);
  // in the middle of a season (a new episode every week) nothing is finished yet, even with all of it so far watched;
  // between seasons, or in a break of months, what is out is the whole of it
  const onAir = useMemo(() => {
    if (type !== 'series' || !meta || !history) return false;
    const air = peekAir(history.item.id);
    return !!midSeason(meta.episodes || []) || stillAiring(nextUp(history, air) || undefined, air);
  }, [type, meta, history]);
  useEffect(() => {
    if (meta && seriesAllDone !== undefined) setSeriesAllWatched(meta, seriesAllDone && !onAir);
  }, [meta, seriesAllDone, onAir]);

  useEffect(() => {
    // a film that is not out or only in cinemas has no real copy: stay on the title page
    if (type === 'movie' && meta && lockedPlayText(meta.releaseDate || meta.released, lang, new Date(), meta.digitalDate, readQualityGate('movie', meta.imdbId || id))) return;
    if (autoplay && target) navigate(watchHref(type, target.showId, target.videoId), true);
  }, [autoplay, target, type, meta, lang]);

  // the story's own name, logo and pictures over the whole series' ids
  const shown = useMemo(() => (meta && storyMeta ? {
    ...meta, name: storyMeta.name, originalName: storyMeta.originalName, logo: storyMeta.logo, poster: storyMeta.poster || meta.poster,
    background: storyMeta.background || meta.background, description: storyMeta.description || meta.description, year: storyMeta.year || meta.year,
    cast: storyMeta.cast, castFull: storyMeta.castFull, director: storyMeta.director, runtime: storyMeta.runtime || meta.runtime,
  } : meta), [meta, storyMeta]);
  const seasonArt = useSeasonArt(spin || shown, activeSeason);
  const seasonTrailers = useSeasonTrailers(meta, activeSeason);
  useEffect(() => { setTrailer(null); }, [id, spin?.id, activeSeason]);

  // Deterministic trailer fallback: if cached meta came back without trailers (e.g. a transient video
  // request failure on an earlier load), retry once via TMDB /videos + Cinemeta so the Trailer button
  // appears consistently across loads of the same title.
  const inlineLater = type === 'series' && !spin && activeSeason !== undefined && activeSeason > 1 && !!tmdbKey;
  const inlineScope = `${id}|${spin?.id || ''}|${activeSeason ?? ''}`;
  const [fallbackTrailers, setFallbackTrailers] = useState<{ scope: string; keys: string[] }>({ scope: '', keys: [] });
  const baseTrailerCount = trailerKeys([
    ...(spin?.trailers || []),
    ...(seasonTrailers || []),
    ...(meta?.trailers || []),
  ]).length;
  useEffect(() => {
    if (!meta || spin || inlineLater || baseTrailerCount > 0) return;
    if (fallbackTrailers.scope === inlineScope) return;
    let live = true;
    const imdbId = meta.imdbId || (/^tt\d+$/.test(meta.id) ? meta.id : undefined);
    const tmdbId = meta.tmdbId || (meta.id.startsWith('tmdb:') ? Number(meta.id.split(':')[2]) || undefined : undefined);
    const fetchTmdbEnVideos = async (): Promise<string[]> => {
      if (!tmdbKey || !tmdbId) return [];
      const bearer = tmdbKey.startsWith('eyJ');
      const qs = new URLSearchParams({ language: 'en-US' });
      if (!bearer) qs.set('api_key', tmdbKey);
      const tPath = meta.type === 'movie' ? 'movie' : 'tv';
      const j = await getJson(`https://api.themoviedb.org/3/${tPath}/${tmdbId}/videos?${qs}`, {
        auth: bearer ? `Bearer ${tmdbKey}` : undefined,
      }).catch(() => null);
      return rankTrailerVideos(j?.results, lang);
    };
    const fetchCineTrailers = async (): Promise<string[]> => {
      if (!imdbId) return [];
      const c = await cinemetaMeta(meta.type, imdbId).catch(() => null);
      return c?.trailers || [];
    };
    void Promise.all([fetchTmdbEnVideos(), fetchCineTrailers()]).then(([tm, ci]) => {
      if (!live) return;
      setFallbackTrailers({ scope: inlineScope, keys: trailerKeys([...tm, ...ci]) });
    });
    return () => { live = false; };
  }, [meta, spin, inlineLater, baseTrailerCount, inlineScope, fallbackTrailers.scope, tmdbKey, lang]);
  const activeFallbackTrailers = fallbackTrailers.scope === inlineScope ? fallbackTrailers.keys : [];

  // Netflix-like: resting at the top of the page plays the trailer muted inside the picture
  const inlineRef = useRef<HTMLIFrameElement>(null);
  const [inlineKey, setInlineKey] = useState<string | null>(null);
  const inlineState = useBackgroundTrailer(inlineRef, trailer ? null : inlineKey, { revealDelayMs: 4600 });
  const inlinePlaying = inlineState.playing && !inlineState.error;
  const resolvedTrailers = resolveDetailTrailerKeys({
    spinTrailers: spin?.trailers,
    metaTrailers: meta?.trailers,
    seasonTrailers,
    fallbackTrailers: activeFallbackTrailers,
    isSpin: !!spin,
    laterSeason: inlineLater,
    failed: failedTrailers.includes(inlineScope),
  });
  const firstInline = resolvedTrailers[0] || null;
  useEffect(() => {
    setInlineKey(null);
    if (!isPhone || !firstInline || failedTrailers.includes(inlineScope)) return;
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      if (window.scrollY > 120 || document.hidden) { setInlineKey(null); return; }
      timer = window.setTimeout(() => setInlineKey(firstInline), 2200);
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    document.addEventListener('visibilitychange', check);
    return () => { window.clearTimeout(timer); window.removeEventListener('scroll', check); document.removeEventListener('visibilitychange', check); };
  }, [isPhone, firstInline, inlineScope]); // eslint-disable-line react-hooks/exhaustive-deps

  // someone who stays on the page is about to press play: ask for its copies now, so they are ready at the press
  const warmId = target?.videoId;
  useEffect(() => {
    if (!warmId || !/^tt\d+/.test(warmId)) return;
    const timer = window.setTimeout(() => { void warmStreams(type, warmId); }, 700);
    return () => window.clearTimeout(timer);
  }, [type, warmId]);

  // Background CAM/TS detection after first render for recent movies without a fresh cached gate
  const movieUpcoming = type === 'movie' && !!meta && !!releaseLabel(meta.releaseDate, lang);
  const movieVideoId = type === 'movie' ? target?.videoId : undefined;
  useEffect(() => {
    if (type !== 'movie' || !meta || !movieVideoId || movieUpcoming) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const cached = readQualityGate('movie', movieVideoId);
    if (!shouldProbeMovieQualityGate({
      type,
      releaseDate: meta.releaseDate,
      released: meta.released,
      year: meta.year,
      cachedGate: cached,
    })) return;
    let live = true;
    const tv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
    void probeMovieQualityGate({
      videoId: movieVideoId,
      title: meta.name || '',
      releaseDate: meta.releaseDate || meta.released,
      digitalDate: meta.digitalDate,
      originalLang: meta.originalLanguage,
      anime: meta.anime,
      imdbId: meta.imdbId || (/^tt\d+$/.test(id) ? id : undefined),
      tv,
    }).then((decision) => {
      if (live && decision) setProbedGate({ videoId: movieVideoId, blocked: decision.blocked });
    });
    return () => { live = false; };
  }, [type, id, meta, movieVideoId, movieUpcoming]);

  // a Japanese/Chinese/Korean original (no Hebrew name on TMDB) shows its English name
  const readableName = useNameInLang((spin || meta || { id: '', type, name: '' }) as Item);
  if (err) return <div className="page-pad center"><p className="muted">{t('error')}</p><button className="btn btn-glass" onClick={() => location.reload()}>{t('retry')}</button></div>;
  if (!meta) return <DetailSkeleton isPhone={isPhone} />;
  const upcoming = type === 'movie' ? releaseLabel(meta.releaseDate, lang) : null;
  // opened in cinemas under three weeks ago: any copy is fake, so the play button is locked too
  const movieGate = probedGate && probedGate.videoId === movieVideoId ? probedGate : readQualityGate('movie', movieVideoId || meta.imdbId || id);
  const inCinema = type === 'movie' && !upcoming ? inCinemaLabel(meta.releaseDate || meta.released, lang, new Date(), meta.digitalDate, movieGate) : null;
  const locked = !!(upcoming || inCinema);
  // three weeks and more, still nothing real found: the same words as on its poster; the button still opens the list of copies
  const cinemaOnly = type === 'movie' && !locked && onlyInCinemas(meta.releaseDate || meta.released, meta.digitalDate, movieGate);
  const waitText = cinemaOnly ? `${cinemaNow(lang)} · ${noDigitalYet(lang)}` : t('qualityGateLooking');

  const cur = spin || shown || meta;
  const sInfo = !spin && activeSeason != null ? seasonInfo?.[activeSeason] : undefined;
  const sMeta = !spin && activeSeason != null ? meta.seasonMetas?.[activeSeason] : undefined;
  const {
    title: wholeTitle,
    seasonName: sName,
    seasonSub: wholeSub,
    origLine,
    searchTitle,
  } = resolveDetailTitles({
    readableName,
    curName: cur.name,
    curOriginalName: cur.originalName,
    seasonArtName: seasonArt.name,
    seasonArtSubtitle: seasonArt.subtitle,
    seasonEnName: sInfo?.en,
    isSpin: !!spin,
    lang,
  });
  const displayTitle = storyMeta && !spin ? storyMeta.name : wholeTitle;
  const sSub = storyMeta && !spin ? null : wholeSub;
  const curImdb = cur.imdbId || (/^tt\d+$/.test(cur.id) ? cur.id : undefined);
  const singleSeason = type === 'series' && !spin && activeSeason === 1 && (cur.seasons || []).filter((s) => s > 0).length <= 1;
  const preferSeriesHePoster = lang === 'he' && singleSeason && isHebrewPosterUrl(cur.poster) && !isHebrewPosterUrl(seasonArt.poster);
  const poster = (preferSeriesHePoster ? cur.poster : seasonArt.poster || cur.poster)
    || (curImdb ? `https://images.metahub.space/poster/medium/${curImdb}/img` : undefined);
  // Selected season always uses a sharp landscape backdrop (TMDB backdrop or episode still, never a blurred poster)
  const backdrop = (activeSeason !== undefined
    ? (seasonArt.background || cur.background)
    : (seasonArt.background || cur.background || cur.poster))
    || (curImdb ? `https://images.metahub.space/background/large/${curImdb}/img` : undefined);
  const bgFromPoster = activeSeason === undefined && !!backdrop && !!poster && backdrop === poster;
  // In Hebrew mode only a verified TMDB Hebrew logo is allowed; never show an English metahub/TVmaze logo over a Hebrew page
  const displayLogo = selectDisplayLogo({ lang, hasTmdbKey: !!tmdbKey, metaLogo: seasonArt.logo, itemLogo: cur.logo });
  const fallbackLogo = selectDisplayLogo({
    lang,
    hasTmdbKey: !!tmdbKey,
    metaLogo: cur.logo && cur.logo !== displayLogo ? cur.logo : undefined,
  });
  const descCandidates = spin
    ? [spin.description]
    : sName
      ? [seasonText(sInfo, lang), sMeta?.overview, meta.description]
      : [sMeta?.overview, seasonText(sInfo, lang), meta.description];
  const description = descCandidates.find((d) => d && !hasCjk(d) && (lang === 'he' || !/[\u0590-\u05FF]/.test(d))) || null;
  const directors = sanitizePeopleNames(cur.director?.length ? cur.director : meta.director, lang);
  const castNames = sanitizePeopleNames(cur.cast?.length ? cur.cast : meta.cast, lang);
  const year = (!spin && (sInfo?.year || sMeta?.year)) || cur.year;
  const isAnime = !!meta.anime;
  const trailerScope = inlineScope;
  const hasTrailer = resolvedTrailers.length > 0;
  const openTrailer = async () => {
    const show = (keys: string[]) => { if (keys.length) setTrailer([...new Set(keys)]); };
    if (resolvedTrailers.length) {
      show(resolvedTrailers);
      return;
    }
    if (type === 'series' && !spin && activeSeason !== undefined && tmdbKey) {
      const vids = seasonTrailers !== undefined ? seasonTrailers : await getSeasonTrailers(meta, activeSeason, tmdbKey, lang);
      if (activeSeason > 1) {
        if (vids.length) show(vids);
        else toast(t('noTrailer'));
        return;
      }
      show([...vids, ...(meta.trailers || []), ...activeFallbackTrailers]);
      return;
    }
    show([...(meta.trailers || []), ...activeFallbackTrailers]);
  };
  const pick = (videoId: string) => (s: StreamInfo) => {
    rememberPick(videoId, s);
    if (meta.anime && s.audio !== 'dual' && s.audioLangs.length === 1 && (s.audioLangs[0] === 'ja' || s.audioLangs[0] === 'en')) setSeriesAudio(id, s.audioLangs[0] as 'ja' | 'en');
    setSheetFor(null);
    navigate(watchHref(type, id, videoId));
  };

  const activeRatings = spin ? spinRatings : ratings;
  // a streaming film already out digitally: an older 'too early' block saved for it no longer applies
  const digitalOut = type === 'movie' && !!meta.digitalDate && meta.digitalDate <= new Date().toISOString().slice(0, 10);
  const cachedGate = target && !digitalOut ? readQualityGate(type, target.videoId) : null;
  const gateBlocked = !!(target && (inCinema || (cachedGate ? cachedGate.blocked : (probedGate?.videoId === target.videoId && probedGate.blocked))));
  const seasonCount = cur.seasons?.filter((x) => x > 0).length || 0;
  const hasEpisodesSection = type === 'series' && (visibleSeasons.length > 0 || (fr?.related?.length ?? 0) > 0 || extraSpinoffs.length > 0);
  const hasSimilarSection = !!(meta.similar && meta.similar.length > 0);
  // series: one button marks every released episode watched (seen elsewhere); pressing again clears them
  // no full episode list (TMDB only): the answer kept from the last time
  const storyEps = stories ? (meta.episodes || []).filter((e) => e.season === activeSeason) : [];
  /** everything out was watched: what the series button clears */
  const upToDate = type === 'series' && (stories ? !!caughtUp(storyEps, history) : seriesAllDone ?? !!history?.allWatched);
  const seriesDone = upToDate && !(stories ? midSeason(storyEps) : onAir);
  const toggleSeriesWatched = async () => {
    const all: Episode[] = [];
    for (const list of await Promise.all((meta.seasons || []).filter((x) => (stories ? x === activeSeason : x > 0)).map((s) => seasonEpisodes(meta, s).catch(() => [] as Episode[])))) all.push(...list);
    // the title's own list too: when one season's request is lost, its episodes are still marked
    const have = new Set(all.map((e) => `${e.season}:${e.episode}`));
    const eps = airedEpisodes([...all, ...(meta.episodes || []).filter((e) => !have.has(`${e.season}:${e.episode}`))].filter((e) => (stories ? e.season === activeSeason : e.season > 0)));
    if (!eps.length) return;
    markManyWatched(meta, eps, !upToDate);
    if (!stories) setSeriesAllWatched(meta, !upToDate && !onAir);
    if (!upToDate) toast(t(!stories && onAir ? 'caughtUpToast' : 'markedAllWatched'));
  };
  const watchedOn = type === 'movie' ? !!history?.finished : seriesDone;
  const toAir = upToDate && !spin ? nextToAir(stories ? storyEps : meta.episodes || []) : undefined;
  const nextOut = toAir ? `${t('season')} ${toAir.season} · ${t('episode')} ${toAir.episode} · ${t('outOn')}${airDateText(toAir.released!, lang)}` : '';
  const onWatchedClick = () => {
    if (type === 'movie') markWatched(meta, meta.imdbId || id, undefined, undefined, !history?.finished);
    // the eye is off because the season goes on, not because something was missed: a press must not clear the marks
    else if (upToDate && !seriesDone) toast(t('caughtUpToast'));
    else void toggleSeriesWatched();
  };
  const hasCollectionSection = type === 'movie' && !!(fr && fr.collection.length >= 2);
  const phoneTabIds = buildPhoneDetailTabs({
    type,
    hasEpisodes: hasEpisodesSection,
    hasSimilar: hasSimilarSection,
    hasCollection: hasCollectionSection,
    // spin-offs and films of a series live in their own 'watch order' tab, not under every season
    hasOrder: false, // films and spin-offs sit in the season row, in release order (user)
    hasTrailers: false, // the trailer is an action button (user)
  });
  const activePhoneTab = phoneTabIds.includes(phoneTab) ? phoneTab : phoneTabIds[0];
  const resumeProgress = getResumeProgress(type, target, history, spinHistory, !!spin);
  const canStartOver = shouldOfferDetailStartOver({ type, target, history, spinHistory, isSpin: !!spin, locked: locked || cinemaOnly, gateBlocked });
  const primaryTrailerKey = resolvedTrailers[0];
  const trailerStill = primaryTrailerKey ? `https://i.ytimg.com/vi/${primaryTrailerKey}/hqdefault.jpg` : undefined;
  const phoneMediaSrc = (!bgFromPoster && backdrop) ? backdrop : (trailerStill || backdrop || poster);
  const shareTitle = async () => {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({ title: displayTitle, url });
        return;
      } catch (e) {
        if ((e as { name?: string })?.name === 'AbortError') return;
      }
    }
    try {
      await nav?.clipboard?.writeText(url);
      toast(t('linkCopied'));
    } catch {
      toast(t('copied'));
    }
  };

  // season row in release order: seasons, the franchise's films and spin-offs between them, specials last
  const franchiseFilmItems = [...(fr?.collection || []), ...(fr?.films || [])].filter((f) => f.type === 'movie');
  const pillOrder = type === 'series' && meta
    ? buildWatchOrder({ meta, franchise: fr, seasons: seasonInfo, lang }).map((e) => (e.season !== undefined && e.id === meta.id ? `s:${e.season}` : `${e.type}:${e.id}`))
    : [];
  const watchOrder = <WatchOrder key={meta.id} meta={meta} franchise={fr} seasons={seasonInfo}
    visibleSeasons={visibleSeasons} realSpecials={specialsSplit.realSpecials}
    selectedSeason={spin || extraSpinOpen ? -1 : curSeason}
    onSeason={(season) => { setPhoneTab('episodes'); setWatchSeason({ season }); }} />;

  const renderPhoneMeta = () => {
    const items: ReactNode[] = [];
    const q = encodeURIComponent(searchTitle || '');
    const hasImdb = typeof activeRatings.imdb === 'number' && !Number.isNaN(activeRatings.imdb) && activeRatings.imdb > 0;
    const hasRt = typeof activeRatings.rt === 'number' && !Number.isNaN(activeRatings.rt);
    if (match) items.push(<span key="match" className="dp-match">{match}% {t('match')}</span>);
    if (year) items.push(<span key="year">{year}</span>);
    if (cur.certification) items.push(<span key="cert" className="dp-cert">{cur.certification}</span>);
    if (cur.runtime) items.push(<span key="rt-dur">{formatRuntime(cur.runtime, lang)}</span>);
    if (type === 'series' && !sName && !stories && seasonCount > 0) items.push(<span key="seasons">{seasonCount} {t('seasons')}</span>);
    // ratings get their own roomy row of chips instead of wrapping onto the year line
    const scores: ReactNode[] = [];
    if (hasImdb) {
      scores.push(
        <a key="imdb" className="dp-score" href={cur.imdbId ? `https://www.imdb.com/title/${cur.imdbId}/` : `https://www.imdb.com/find/?q=${q}`} target="_blank" rel="noreferrer" title="IMDb">
          <span className="dp-imdb-tag">IMDb</span>{activeRatings.imdb!.toFixed(1)}
        </a>,
      );
    }
    if (hasRt) {
      scores.push(
        <a key="rt" className="dp-score" href={`https://www.rottentomatoes.com/search?search=${q}`} target="_blank" rel="noreferrer" title="Rotten Tomatoes">
          <TomatoIcon fresh={activeRatings.rt! >= 60} />{activeRatings.rt}%
        </a>,
      );
    }
    if (!hasImdb && activeRatings.tmdb) {
      scores.push(<span key="tmdb" className="dp-score"><small>TMDB</small>{activeRatings.tmdb.toFixed(1)}</span>);
    }
    if (!items.length && !scores.length) return null;
    return (
      <>
        {items.length ? (
          <div className="dp-meta">
            {items.map((node, idx) => (
              <span key={idx} className="dp-meta-item">
                {idx > 0 ? <span className="dp-sep" aria-hidden="true">·</span> : null}
                {node}
              </span>
            ))}
          </div>
        ) : null}
        {scores.length ? <div className="dp-scores">{scores}</div> : null}
      </>
    );
  };

  const phoneTabLabel = (tab: PhoneDetailTab) =>
    tab === 'trailers' ? t('trailersMore') : tab === 'episodes' ? t('episodes') : tab === 'order' ? t('watchOrder') : tab === 'similar' ? t('similar') : t('inTheSeries');
  const nextEpisode = phoneEpisodes.find(ep => ep.id === target?.videoId) || cur.episodes?.find(ep => ep.id === target?.videoId);
  const episodeCode = nextEpisode ? (lang === 'he' ? `ע${nextEpisode.season}:פ${nextEpisode.episode}` : `S${nextEpisode.season}:E${nextEpisode.episode}`) : target?.sub;
  const genreLine = (meta.genres || []).slice(0, 5).map((g) => genreLabel(g, lang)).join(' · ');
  const rateIcon = myRating === 2 ? <IconLove /> : myRating === -1 ? <IconThumbDown /> : <IconThumbUp />;
  const rateLabel = myRating === 2 ? t('love') : myRating === 1 ? t('like') : myRating === -1 ? t('dislike') : t('rateAction');

  const modals = (
    <>
      <SourcesSheet
        open={!!sheetFor}
        onClose={() => setSheetFor(null)}
        type={type}
        videoId={sheetFor?.videoId || null}
        title={sheetFor?.title || ''}
        anime={isAnime}
        originalLang={meta.originalLanguage}
        onPick={pick(sheetFor?.videoId || '')}
        seriesId={id}
      />

      <AnimatePresence>
        {trailer && (
          <TrailerModal videos={trailer} lang={lang} onClose={() => setTrailer(null)} onExhausted={() => {
            setFailedTrailers((prev) => [...prev, trailerScope]);
            setTrailer(null);
            toast(t('trailerUnavailable'));
          }} />
        )}
      </AnimatePresence>
    </>
  );

  if (isPhone) {
    return (
      <motion.div className="detail detail-phone" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.35 }}>
        <div className="dp-media">
          {phoneMediaSrc ? (
            <Img
              key={phoneMediaSrc}
              src={phoneMediaSrc}
              fallbacks={[
                cur.background !== phoneMediaSrc ? cur.background : undefined,
                trailerStill !== phoneMediaSrc ? trailerStill : undefined,
                poster !== phoneMediaSrc ? poster : undefined,
              ]}
              mediaType={type}
              alt=""
            />
          ) : null}
          {/* one YouTube player at a time: the one in the picture stops when the trailer is opened */}
          {inlineKey && !trailer ? (
            <>
              <iframe
                ref={inlineRef}
                className="dp-media-trailer"
                src={backgroundTrailerUrl(inlineKey)}
                allow="autoplay; encrypted-media"
                title={t('trailer')}
                style={{ opacity: inlinePlaying ? 1 : 0 }}
              />
              {inlinePlaying ? <button type="button" className="dp-media-mute" aria-label={inlineState.muted ? t('unmute') : t('mute')} onClick={() => inlineState.setMuted(!inlineState.muted)}>{inlineState.muted ? <IconMuted /> : <IconSound />}</button> : null}
            </>
          ) : null}
          {hasTrailer && !inlinePlaying ? (
            <button type="button" className="dp-media-play" onClick={openTrailer} aria-label={t('trailer')}>
              <span className="dp-media-play-circle"><IconPlay /></span>
              <span className="dp-media-play-tag">{t('trailer')}</span>
            </button>
          ) : null}
        </div>

        <div className="dp-body">
          <div className="dp-head">
            {displayLogo ? (
              <Img
                className="dp-logo"
                src={displayLogo}
                fallbacks={[fallbackLogo]}
                mediaType={type}
                alt={displayTitle}
                fallback={<h1 className="dp-title" dir="auto">{displayTitle}</h1>}
              />
            ) : (
              <h1 className="dp-title" dir="auto">{displayTitle}</h1>
            )}
            {sSub ? <div className="dp-orig" dir="auto">{sSub}</div> : null}
            {origLine ? <div className="dp-orig" dir="auto">{origLine}</div> : null}
            {nextOut ? <div className="dp-orig" dir="auto">{nextOut}</div> : null}
          </div>

          {renderPhoneMeta()}
          {genreLine ? <div className="dp-genres">{genreLine}</div> : null}

          <div className="dp-play-wrap">
            {locked ? (
              <button className="btn btn-primary dp-play" disabled title={upcoming || noDigitalYet(lang)}>
                <span>{upcoming ? t('notOutYet') : inCinema}</span>
                <span className="detail-play-sub">{upcoming || noDigitalYet(lang)}</span>
              </button>
            ) : (
              <button
                className={`btn btn-primary dp-play${gateBlocked || cinemaOnly ? ' quality-gate-muted' : ''}`}
                disabled={!target}
                onClick={() => target && navigate(watchHref(type, target.showId, target.videoId))}
              >
                <IconPlay />
                <span>{gateBlocked || cinemaOnly ? waitText : (target?.label || t('play'))}</span>
                {target?.sub ? <span className="detail-play-sub">{target.sub}</span> : null}
              </button>
            )}
            {!locked && resumeProgress ? (
              <div className="dp-progress">
                <div className="dp-progress-track" role="progressbar" aria-valuenow={Math.round(resumeProgress.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ width: `${resumeProgress.ratio * 100}%` }} />
                </div>
                <span className="dp-progress-label">{resumeProgress.remainingMin} {t('minutesLeft')}</span>
              </div>
            ) : null}
            {canStartOver && target ? (
              <button
                type="button"
                className="btn btn-glass dp-startover"
                onClick={() => navigate(watchHref(type, target.showId, target.videoId, '?start=0'))}
              >
                <IconRestart />
                <span>{t('startOver')}</span>
              </button>
            ) : null}
          </div>


          {nextEpisode ? <div className="dp-next-episode"><strong dir="auto">{episodeCode} “{nextEpisode.title}”</strong>
            {nextEpisode.overview && !hasCjk(nextEpisode.overview) ? <PhoneDesc text={nextEpisode.overview} /> : null}
          </div> : null}
          <div className="dp-rate-wrap">
            <div className="dp-actions">
              <button
                type="button"
                className={`dp-action${inList ? ' on' : ''}`}
                onClick={() => toggleMyList(meta)}
                aria-pressed={inList}
              >
                <span className="dp-action-icon">{inList ? <IconCheck /> : <IconPlus />}</span>
                <span className="dp-action-label">{inList ? t('inList') : t('myList')}</span>
              </button>

              <button
                type="button"
                className={`dp-action${myRating ? ' on' : ''}${myRating === 2 ? ' love' : ''}`}
                onClick={() => setRateOpen((v) => !v)}
                aria-expanded={rateOpen}
              >
                <span className="dp-action-icon">{rateIcon}</span>
                <span className="dp-action-label">{rateLabel}</span>
              </button>

              {type === 'movie' || type === 'series' ? (
                <button type="button" className={`dp-action${watchedOn ? ' on' : ''}`} aria-pressed={watchedOn} onClick={onWatchedClick}
                  aria-label={type === 'series' ? t('markAllWatched') : t('markWatched')}>
                  <span className="dp-action-icon"><IconEye seen={watchedOn} /></span>
                  <span className="dp-action-label">{t('watched')}</span>
                </button>
              ) : null}

              {type === 'series' || locked || gateBlocked ? <button type="button" className={`dp-action${inList ? ' on' : ''}`} aria-pressed={inList} onClick={() => {
                if (!inList) toggleMyList(meta);
                toast(t('reminderSaved'));
                void requestSystemNotificationPermission().catch(() => {});
                void checkReleaseAlertsNow().catch(() => {});
              }}>
                <span className="dp-action-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg></span>
                <span className="dp-action-label">{t('reminder')}</span>
              </button> : null}
              {hasTrailer ? (
                <button type="button" className="dp-action" onClick={openTrailer}>
                  <span className="dp-action-icon"><IconFilm /></span>
                  <span className="dp-action-label">{t('trailer')}</span>
                </button>
              ) : null}
              {type === 'movie' && <DownloadButton action disabled={locked || gateBlocked} request={{ type, id, videoId: meta.imdbId || id, title: meta.name, poster: meta.poster, runtimeMin: parseInt(meta.runtime || '', 10) || undefined }} />}
            </div>

            <AnimatePresence>
              {rateOpen ? (
                <motion.div
                  className="dp-rate-pop"
                  initial={{ opacity: 0, y: -6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.96 }}
                  transition={{ duration: 0.16 }}
                >
                  <button
                    type="button"
                    className={`dp-rate-choice${myRating === -1 ? ' on' : ''}`}
                    onClick={() => { rate(meta, -1); setRateOpen(false); }}
                  >
                    <IconThumbDown /><span>{t('dislike')}</span>
                  </button>
                  <button
                    type="button"
                    className={`dp-rate-choice${myRating === 1 ? ' on' : ''}`}
                    onClick={() => { rate(meta, 1); setRateOpen(false); }}
                  >
                    <IconThumbUp /><span>{t('like')}</span>
                  </button>
                  <button
                    type="button"
                    className={`dp-rate-choice love${myRating === 2 ? ' on' : ''}`}
                    onClick={() => { rate(meta, 2); setRateOpen(false); }}
                  >
                    <IconLove /><span>{t('love')}</span>
                  </button>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>

          {description ? <PhoneDesc text={description} /> : null}
          <PhonePeople directors={directors} cast={castNames} />
        </div>

        {phoneTabIds.length > 0 ? (
          <div className="dp-tabs-section">
            <div className="dp-tabs" role="tablist">
              {phoneTabIds.map((tab) => {
                const selected = activePhoneTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={`dp-tab${selected ? ' active' : ''}`}
                    onClick={() => setPhoneTab(tab)}
                  >
                    {selected ? <span className="dp-tab-bar" /> : null}
                    <span>{phoneTabLabel(tab)}</span>
                  </button>
                );
              })}
            </div>

            {hasEpisodesSection ? (
              <div className="dp-tab-panel" role="tabpanel" hidden={activePhoneTab !== 'episodes'}>
                <Episodes
                  key={meta.id}
                  meta={meta}
                  seriesDone={upToDate}
                  startSeason={startSeason}
                  onToggleSeries={toggleSeriesWatched}
                  seasons={visibleSeasons}
                  realSpecials={specialsSplit.realSpecials}
                  seasonBackdrop={backdrop}
                  spinoffs={fr?.related || []}
                  order={pillOrder}
                  films={franchiseFilmItems}
                  extraSpinoffs={extraSpinoffs}
                  resolvedSpinoffs={resolvedSpinoffs}
                  onSpin={setSpin}
                  onSeason={setCurSeason}
                  requestedSeason={watchSeason}
                  onExtraSpin={setExtraSpinOpen}
                  onPlay={(ep, showId) => navigate(watchHref(type, showId || id, ep.id))}
                  seasonDetails={seasonInfo}
                  onEpisodes={setPhoneEpisodes}
                  phoneMode
                />
              </div>
            ) : null}

            {activePhoneTab === 'order' ? (
              <div className="dp-tab-panel" role="tabpanel">
                {watchOrder}
                {specialsSplit.spinoffs.length > 0 ? (
                  <div className="spinoff-strip">
                    <div className="spinoff-list">
                      {specialsSplit.spinoffs.map((sp) => (
                        <SpinoffCard key={sp.key} sp={sp} resolved={resolvedSpinoffs[sp.key]} />
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {activePhoneTab === 'trailers' ? <div className="dp-tab-panel" role="tabpanel">
              <button type="button" className="btn btn-glass" onClick={openTrailer}><IconFilm />{t('trailer')}</button>
            </div> : null}
            {activePhoneTab === 'similar' && meta.similar?.length ? (
              <div className="dp-tab-panel" role="tabpanel">
                <div className="dp-grid">
                  {meta.similar.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
                </div>
              </div>
            ) : null}

            {activePhoneTab === 'collection' && fr && fr.collection.length >= 2 ? (
              <div className="dp-tab-panel" role="tabpanel">
                <div className="dp-collection">
                  {fr.collection.map((f, idx) => {
                    const currentImdb = meta.imdbId || id;
                    const here = f.imdb === currentImdb;
                    const next = fr.next?.imdb === f.imdb;
                    const rawFName = fItemName(f, lang);
                    const fName = !hasCjk(rawFName) ? rawFName : ((!hasCjk(f.en) && f.en) || cleanCjkText(rawFName, lang) || rawFName);
                    return (
                      <a
                        key={f.imdb}
                        className={`dp-col-item${here ? ' here' : ''}`}
                        href={here ? undefined : '#' + titleHref('movie', f.imdb)}
                        aria-current={here ? 'page' : undefined}
                      >
                        <span className="dp-col-num">{idx + 1}</span>
                        <div className="dp-col-poster">
                          <Img src={`https://images.metahub.space/poster/small/${f.imdb}/img`} mediaType="movie" alt="" loading="lazy" fallback={<div className="card-fallback">{fName}</div>} />
                        </div>
                        <div className="dp-col-info">
                          <div className="dp-col-name" dir="auto">{fName}</div>
                          <div className="dp-col-sub">
                            {f.year ? <span>{f.year}</span> : null}
                            {here ? <span className="dp-col-tag"><IconCheck width={12} height={12} />{t('thisFilm')}</span> : next ? <span className="dp-col-tag next">{t('nextFilm')}</span> : null}
                          </div>
                        </div>
                      </a>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {modals}
      </motion.div>
    );
  }

  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const backdropInner = backdrop ? (
    isTv ? (
      <div style={{ width: '100%', height: '100%' }}>
        <Img
          className={bgFromPoster ? 'from-poster' : undefined}
          src={backdrop}
          fallbacks={[cur.background !== backdrop ? cur.background : undefined]}
          mediaType={type}
          alt=""
        />
      </div>
    ) : (
      <motion.div
        key={(bgFromPoster ? 's' : '') + backdrop}
        style={{ width: '100%', height: '100%' }}
        initial={bgFromPoster ? { opacity: 0 } : { scale: 1.06, opacity: 0 }}
        animate={bgFromPoster ? { opacity: 1 } : { scale: 1, opacity: 1 }}
        transition={bgFromPoster ? { duration: 0.6 } : { duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
      >
        {bgFromPoster ? null : <img className="detail-fill" src={viaProxy(artAt(backdrop, 300))} alt="" aria-hidden />}
        <Img
          className={bgFromPoster ? 'from-poster' : 'detail-art'}
          src={backdrop}
          fallbacks={[cur.background !== backdrop ? cur.background : undefined]}
          mediaType={type}
          alt=""
        />
      </motion.div>
    )
  ) : null;

  return (
    <motion.div className="detail" initial={isTv ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={isTv ? { duration: 0 } : { duration: 0.5 }}>
      <div className="detail-backdrop">
        {backdropInner}
      </div>
      <div className="detail-body">
        <div className="detail-top" onFocus={isTv ? () => { if (window.scrollY > 2) window.scrollTo({ top: 0, behavior: 'auto' }); } : undefined}>
          <motion.div className="detail-main" initial={isTv ? false : { opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={isTv ? { duration: 0 } : { duration: 0.6, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}>
            <div className="detail-head">
              {displayLogo ? (
                <Img
                  className="detail-logo"
                  src={displayLogo}
                  fallbacks={[fallbackLogo]}
                  mediaType={type}
                  alt={displayTitle}
                  fallback={<h1 className="detail-name" dir="auto">{displayTitle}</h1>}
                />
              ) : (
                <h1 className="detail-name" dir="auto">{displayTitle}</h1>
              )}
              {sSub ? <div className="detail-orig" dir="auto">{sSub}</div> : null}
              {origLine ? <div className="detail-orig" dir="auto">{origLine}</div> : null}
              {nextOut ? <div className="detail-orig" dir="auto">{nextOut}</div> : null}
            </div>
            {isTv ? (() => {
              const hasImdb = typeof activeRatings.imdb === 'number' && !Number.isNaN(activeRatings.imdb) && activeRatings.imdb > 0;
              const hasRt = typeof activeRatings.rt === 'number' && !Number.isNaN(activeRatings.rt);
              return (
                <div className="detail-tv-meta">
                  {match ? <span className="hero-match">{match}% {t('match')}</span> : null}
                  {hasImdb ? <span className="hero-imdb"><span className="imdb">IMDb</span>{activeRatings.imdb!.toFixed(1)}</span> : null}
                  {hasRt ? <span className="hero-imdb"><TomatoIcon fresh={activeRatings.rt! >= 60} />{activeRatings.rt}%</span> : null}
                  {!hasImdb && activeRatings.tmdb ? <span className="hero-imdb"><small>TMDB</small>{activeRatings.tmdb.toFixed(1)}</span> : null}
                  {year ? <span>{year}</span> : null}
                  {cur.certification ? <span className="cert">{cur.certification}</span> : null}
                  {cur.runtime ? <><span className="dot" /><span>{formatRuntime(cur.runtime, lang)}</span></> : null}
                  {type === 'series' && !sName && !stories && seasonCount ? <><span className="dot" /><span>{seasonCount} {t('seasons')}</span></> : null}
                </div>
              );
            })() : (
              <>
                <RatingBadges r={activeRatings} match={match} matchLabel={t('match')} imdbId={cur.imdbId} title={searchTitle} type={type} />
                <div className="detail-meta">
                  {year ? <span>{year}</span> : null}
                  {cur.certification ? <span className="cert">{cur.certification}</span> : null}
                  {cur.runtime ? <><span className="dot" /><span>{formatRuntime(cur.runtime, lang)}</span></> : null}
                  {type === 'series' && !sName && !stories && seasonCount ? <><span className="dot" /><span>{seasonCount} {t('seasons')}</span></> : null}
                </div>
              </>
            )}
            <div className="chips">{(meta.genres || []).slice(0, 5).map((g) => <span className="chip" key={g}>{genreLabel(g, lang)}</span>)}</div>
            {description ? <LocalDesc text={description} /> : null}
            <div className="detail-actions">
              {type === 'movie' && !isTv && <DownloadButton disabled={locked || gateBlocked} request={{ type, id, videoId: meta.imdbId || id, title: meta.name, poster: meta.poster, runtimeMin: parseInt(meta.runtime || '', 10) || undefined }} />}
              {locked ? (
                // not released yet (or only in cinemas): no real copy exists, so say so instead of a play button
                <button type="button" className="btn btn-primary" disabled title={upcoming || noDigitalYet(lang)}>
                  {upcoming ? (lang === 'he' ? 'עוד לא יצא' : 'Not out yet') : inCinema}<span className="detail-play-sub">{upcoming || noDigitalYet(lang)}</span>
                </button>
              ) : (
                <button type="button" className={`btn btn-primary ${gateBlocked || cinemaOnly ? 'quality-gate-muted' : ''}`} disabled={!target} onClick={() => target && navigate(watchHref(type, target.showId, target.videoId))}>
                  <IconPlay />{gateBlocked || cinemaOnly ? waitText : target?.label || t('play')}{target?.sub ? <span className="detail-play-sub">{target.sub}</span> : null}
                </button>
              )}
              {canStartOver && target ? (
                <button type="button" className="btn btn-glass detail-startover" onClick={() => navigate(watchHref(type, target.showId, target.videoId, '?start=0'))}>
                  <IconRestart />{t('startOver')}
                </button>
              ) : null}
              {hasTrailer ? <button type="button" className="btn btn-glass" onClick={openTrailer}><IconFilm />{t('trailer')}</button> : null}
              {isTv ? (
                <button type="button" className={`btn btn-glass btn-round ${inList ? 'on' : ''}`} onClick={() => toggleMyList(meta)} aria-pressed={inList} title={inList ? t('inList') : t('addList')} aria-label={inList ? t('inList') : t('addList')}>
                  <IconBookmark fill={inList ? 'currentColor' : 'none'} />
                </button>
              ) : (
                <motion.button type="button" whileTap={{ scale: 0.85 }} className={`btn btn-glass btn-round ${inList ? 'on' : ''}`} onClick={() => toggleMyList(meta)} aria-pressed={inList} title={inList ? t('inList') : t('addList')} aria-label={inList ? t('inList') : t('addList')}>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span key={String(inList)} initial={{ rotate: -90, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 90, opacity: 0 }} style={{ display: 'grid' }}>
                      <IconBookmark fill={inList ? 'currentColor' : 'none'} />
                    </motion.span>
                  </AnimatePresence>
                </motion.button>
              )}
              <div className="rate-group">
                {isTv ? (
                  <>
                    <button type="button" className={`rate-btn ${myRating === -1 ? 'on' : ''}`} onClick={() => rate(meta, -1)} title={t('dislike')} aria-label={t('dislike')}><IconThumbDown /></button>
                    <button type="button" className={`rate-btn ${myRating === 1 ? 'on' : ''}`} onClick={() => rate(meta, 1)} title={t('like')} aria-label={t('like')}><IconThumbUp /></button>
                    <button type="button" className={`rate-btn love ${myRating === 2 ? 'on' : ''}`} onClick={() => rate(meta, 2)} title={t('love')} aria-label={t('love')}><IconLove /></button>
                  </>
                ) : (
                  <>
                    <motion.button type="button" whileTap={{ scale: 0.8 }} className={`rate-btn ${myRating === -1 ? 'on' : ''}`} onClick={() => rate(meta, -1)} title={t('dislike')} aria-label={t('dislike')}><IconThumbDown /></motion.button>
                    <motion.button type="button" whileTap={{ scale: 0.8 }} className={`rate-btn ${myRating === 1 ? 'on' : ''}`} onClick={() => rate(meta, 1)} title={t('like')} aria-label={t('like')}><IconThumbUp /></motion.button>
                    <motion.button type="button" whileTap={{ scale: 0.8 }} className={`rate-btn love ${myRating === 2 ? 'on' : ''}`} onClick={() => rate(meta, 2)} title={t('love')} aria-label={t('love')}><IconLove /></motion.button>
                  </>
                )}
              </div>
              {type === 'movie' || type === 'series' ? (
                isTv ? (
                  <button type="button" className={`btn btn-glass btn-round detail-watched ${watchedOn ? 'on' : ''}`} title={type === 'series' ? t('markAllWatched') : t('markWatched')} aria-label={watchedOn ? t('watched') : type === 'series' ? t('markAllWatched') : t('markWatched')}
                    onClick={onWatchedClick}><IconEye seen={watchedOn} /></button>
                ) : (
                  <motion.button type="button" whileTap={{ scale: 0.8 }} className={`btn btn-glass btn-round ${watchedOn ? 'on' : ''}`} title={type === 'series' ? t('markAllWatched') : t('markWatched')} aria-label={type === 'series' ? t('markAllWatched') : t('markWatched')}
                    onClick={onWatchedClick}><IconEye seen={watchedOn} /></motion.button>
                )
              ) : null}
              {hasCollectionSection && fr ? <FilmSeries fr={fr} current={meta.imdbId || id} className="fs-inline" /> : null}
            </div>
            {(directors.length || castNames.length) ? (
              <div className="people">
                {directors.length ? <div><b>{t('director')}:</b> <PeopleLinks names={directors.slice(0, 3)} /></div> : null}
                {castNames.length ? <div><b>{t('cast')}:</b> <PeopleLinks names={castNames.slice(0, 6)} /></div> : null}
              </div>
            ) : null}
          </motion.div>
          {!isTv ? (
            <motion.div className="detail-side" initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.7, delay: 0.2 }}>
              {poster ? (
                <Img
                  key={poster}
                  className="detail-poster"
                  src={poster}
                  fallbacks={[cur.poster !== poster ? cur.poster : undefined]}
                  mediaType={type}
                  alt=""
                />
              ) : null}
              {hasCollectionSection && fr ? <FilmSeries fr={fr} current={meta.imdbId || id} className="fs-side" /> : null}
            </motion.div>
          ) : null}
        </div>

        {hasEpisodesSection ? (
          <Episodes
            key={meta.id}
            meta={meta}
            seriesDone={upToDate}
                  startSeason={startSeason}
            onToggleSeries={toggleSeriesWatched}
            seasons={visibleSeasons}
            realSpecials={specialsSplit.realSpecials}
            seasonBackdrop={backdrop}
            spinoffs={fr?.related || []}
            extraSpinoffs={extraSpinoffs}
            resolvedSpinoffs={resolvedSpinoffs}
            onSpin={setSpin}
            onSeason={setCurSeason}
            order={pillOrder}
            films={franchiseFilmItems}
            requestedSeason={watchSeason}
            onExtraSpin={setExtraSpinOpen}
            onPlay={(ep, showId) => navigate(watchHref(type, showId || id, ep.id))}
          />
        ) : null}

        {type === 'series' && !extraSpinOpen && specialsSplit.spinoffs.length > 0 ? (
          <div className="spinoff-strip">
            <div className="spinoff-list">
              {specialsSplit.spinoffs.map((sp) => (
                <SpinoffCard key={sp.key} sp={sp} resolved={resolvedSpinoffs[sp.key]} />
              ))}
            </div>
          </div>
        ) : null}


        {hasSimilarSection && meta.similar ? (
          <div className="section" style={{ marginInline: 'calc(var(--gutter) * -1)' }}>
            <RowShell title={t('similar')} count={meta.similar.length}>
              {meta.similar.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
            </RowShell>
          </div>
        ) : null}
      </div>

      {modals}
    </motion.div>
  );
}

function SpinoffCard({ sp, resolved }: { sp: DetectedSpinoff; resolved?: Item | null }) {
  const t = useT();
  const lang = useLang();
  const relItem = sp.related ? fToItem(sp.related, lang) : null;
  const item = resolved || relItem;
  const rawName = item?.name || sp.name;
  const displayName = !hasCjk(rawName)
    ? rawName
    : ((!hasCjk(sp.related?.en) && sp.related?.en) || (!hasCjk(sp.name) && sp.name) || cleanCjkText(rawName, lang) || rawName);
  const searchHref = '#/search?q=' + encodeURIComponent(sp.name);
  const primaryHref = item ? '#' + titleHref(item.type, item.id) : searchHref;
  const poster = item?.poster;
  const artSrc = poster || sp.thumbnail;
  const year = item?.year || sp.year;

  return (
    <div className="spinoff-card">
      <a className="spinoff-link" href={primaryHref}>
        <div className={`spinoff-art ${!poster && sp.thumbnail ? 'wide' : ''}`}>
          <Img src={artSrc} alt={displayName} loading="lazy" fallback={<div className="card-fallback">{displayName}</div>} />
        </div>
        <div className="spinoff-info">
          <div className="spinoff-title" dir="auto">{displayName}</div>
          <div className="spinoff-meta">
            <span className="spinoff-badge"><IconTv />{t('series')}</span>
            {year ? <span>{year}</span> : null}
            {sp.episodeCount > 0 ? <><span className="dot" /><span>{sp.episodeCount} {t('episodes')}</span></> : null}
          </div>
        </div>
      </a>
      <div className="spinoff-actions">
        <a className="btn btn-glass btn-sm" href={searchHref} title={t('search')}>
          <IconSearch />{t('search')}
        </a>
      </div>
    </div>
  );
}

function Episodes({
  meta,
  seasons,
  realSpecials,
  seasonBackdrop,
  onPlay,
  spinoffs = [],
  order = [],
  films: franchiseFilms = [],
  extraSpinoffs = [],
  resolvedSpinoffs = {},
  onSpin,
  onSeason,
  onExtraSpin,
  phoneMode = false,
  seasonDetails,
  onEpisodes,
  requestedSeason,
  seriesDone,
  startSeason,
  onToggleSeries,
}: {
  meta: Meta;
  seasons: number[];
  realSpecials: Episode[];
  seasonBackdrop?: string;
  onPlay: (e: Episode, showId?: string) => void;
  spinoffs?: FItem[];
  /** chronological keys: 's:<n>' for seasons, '<type>:<imdb>' for franchise films/shows */
  order?: string[];
  films?: FItem[];
  extraSpinoffs?: DetectedSpinoff[];
  resolvedSpinoffs?: Record<string, Item | null>;
  onSpin?: (m: Meta | null) => void;
  onSeason?: (n: number | null) => void;
  onExtraSpin?: (open: boolean) => void;
  phoneMode?: boolean;
  seasonDetails?: Seasons | null;
  onEpisodes?: (episodes: Episode[]) => void;
  requestedSeason?: { season: number } | null;
  /** every episode that is out was watched */
  seriesDone: boolean;
  startSeason?: number;
  onToggleSeries: () => Promise<void>;
}) {
  const [spinTab, setSpinTab] = useState<FItem | null>(null);
  const [extraSpinTab, setExtraSpinTab] = useState<DetectedSpinoff | null>(
    () => (!seasons.length && extraSpinoffs.length ? extraSpinoffs[0] : null),
  );
  const [spinMeta, setSpinMeta] = useState<Meta | null>(null);
  const openSpin = (f: FItem | null) => {
    setExtraSpinTab(null);
    setSpinTab(f); setSpinMeta(null); onSpin?.(null);
    if (f) getMeta('series', f.imdb).then((m) => { setSpinMeta(m); onSpin?.(m); }).catch(() => {});
  };
  const openExtraSpin = (sp: DetectedSpinoff) => {
    setSpinTab(null); setSpinMeta(null); onSpin?.(null);
    setExtraSpinTab(sp);
  };
  const t = useT();
  const lang = useLang();
  const history = useStore((s) => historyFor(s.history, meta));
  const stories = isStorySeries(meta);
  const initial = useMemo(() => {
    if (startSeason && seasons.includes(startSeason)) return startSeason;
    if (history?.season !== undefined && seasons.includes(history.season)) return history.season;
    return seasons.find((s) => s > 0) ?? seasons[0];
  }, [meta.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [season, setSeason] = useState<number | undefined>(initial);
  const [eps, setEps] = useState<Episode[] | null>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => { onEpisodes?.(eps || []); }, [eps, onEpisodes]);
  useEffect(() => {
    if (!requestedSeason || !seasons.includes(requestedSeason.season)) return;
    setSeason(requestedSeason.season);
    setSpinTab(null); setSpinMeta(null); setExtraSpinTab(null); onSpin?.(null);
    const frame = requestAnimationFrame(() => {
      const button = sectionRef.current?.querySelectorAll<HTMLButtonElement>('.season-tabs > button')[seasons.indexOf(requestedSeason.season)];
      button?.focus({ preventScroll: true });
      sectionRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
    });
    return () => cancelAnimationFrame(frame);
  }, [requestedSeason]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { onExtraSpin?.(!!extraSpinTab); }, [extraSpinTab, onExtraSpin]);

  // If season 0 gets hidden after franchise data loads, shift off it cleanly
  useEffect(() => {
    if (!spinTab && !extraSpinTab && seasons.length && (season === undefined || !seasons.includes(season))) {
      setSeason(seasons.find((s) => s > 0) ?? seasons[0]);
    }
  }, [seasons, season, spinTab, extraSpinTab]);

  useEffect(() => {
    onSeason?.(spinTab ? null : (season !== undefined && seasons.includes(season) ? season : null));
  }, [season, spinTab, seasons]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    setEps(null);
    if (extraSpinTab) return () => { live = false; };
    if (spinTab) {
      // a spin-off show: all its episodes, season after season
      if (spinMeta) setEps((spinMeta.episodes || []).filter((e) => e.season > 0));
      return () => { live = false; };
    }
    if (season === undefined) {
      setEps([]);
      return () => { live = false; };
    }
    if (season === 0) {
      setEps(realSpecials);
      return () => { live = false; };
    }
    // the episodes the title's details already list show at once; TMDB/TVmaze titles and pictures fill in after
    const quick = (meta.episodes || []).filter((e) => e.season === season);
    setEps(quick.length ? quick : null);
    seasonEpisodes(meta, season).then((x) => live && setEps(x.length || !quick.length ? x : quick)).catch(() => live && setEps(quick));
    return () => { live = false; };
  }, [meta, season, spinTab, extraSpinTab, spinMeta, realSpecials]);

  const today = new Date().toISOString().slice(0, 10);
  const franchiseById = new Map([...spinoffs, ...franchiseFilms].map((f) => [f.imdb, f] as const));
  // chronological order when known; anything missing from it keeps its old place (seasons, then spin-offs)
  const pillKeys = (() => {
    const known = new Set([...seasons.map((n) => `s:${n}`), ...[...franchiseById.values()].map((f) => `${f.type}:${f.imdb}`)]);
    const out = order.filter((k) => known.has(k));
    for (const k of [...seasons.filter((n) => n > 0).map((n) => `s:${n}`), ...spinoffs.map((f) => `${f.type}:${f.imdb}`), ...seasons.filter((n) => n === 0).map((n) => `s:${n}`)]) {
      if (!out.includes(k)) out.push(k);
    }
    // specials always last
    return [...out.filter((k) => k !== 's:0'), ...out.filter((k) => k === 's:0')];
  })();
  // the year each season started (from its episodes), to slot extra spin-offs in by release year
  const seasonYear = (n: number) => {
    const ys = (meta.episodes || []).filter((e) => e.season === n && e.released).map((e) => e.released!.slice(0, 4)).sort();
    return ys[0];
  };
  const keyYear = (key: string): string | undefined => {
    if (key.startsWith('s:')) return seasonYear(Number(key.slice(2)));
    const f = franchiseById.get(key.slice(key.indexOf(':') + 1));
    return f?.year || undefined;
  };
  const orderedPills: ({ key: string } | { sp: DetectedSpinoff })[] = (() => {
    const main = pillKeys.filter((k) => k !== 's:0');
    const out: ({ key: string } | { sp: DetectedSpinoff })[] = main.map((key) => ({ key }));
    for (const sp of extraSpinoffs) {
      const y = resolvedSpinoffs[sp.key]?.year || sp.year;
      // after the last entry that started in or before its year; unknown year: before the specials
      let at = out.length;
      if (y) {
        at = 0;
        out.forEach((e, i) => { const ey = 'key' in e ? keyYear(e.key) : (resolvedSpinoffs[e.sp.key]?.year || e.sp.year); if (ey && ey <= y) at = i + 1; });
      }
      out.splice(at, 0, { sp });
    }
    if (pillKeys.includes('s:0')) out.push({ key: 's:0' }); // specials always last
    return out;
  })();
  const storyLabel = (s: number) => storyName(meta.imdbId || meta.id, s, lang)
    || seasonOwnName((seasonDetails || peekSeasons(meta.imdbId || meta.id))?.[s], lang, [meta.name, meta.originalName])
    || (isOwnSeasonName(meta.seasonMetas?.[s]?.name, [meta.name, meta.originalName]) ? meta.seasonMetas![s].name! : `${t('season')} ${s}`);
  const isTvEps = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const seasonTabsEl = (
    <div className={phoneMode ? 'season-tabs dp-season-tabs' : 'season-tabs'}>
      {orderedPills.map((entry) => {
        if ('sp' in entry) {
          const sp = entry.sp;
          const label = localSeasonLabel(resolvedSpinoffs[sp.key]?.name || sp.name, t);
          return (
            <button key={sp.key} className={`spin-tab ${extraSpinTab?.key === sp.key ? 'active' : ''}`} onClick={() => openExtraSpin(sp)}>
              {extraSpinTab?.key === sp.key && (isTvEps ? <span className="pill" /> : <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />)}
              <span dir="auto">{label}</span>
            </button>
          );
        }
        const key = entry.key;
        if (key.startsWith('s:')) {
          const s = Number(key.slice(2));
          return (
            <button key={key} className={s === season && !spinTab && !extraSpinTab ? 'active' : ''} onClick={() => { setSeason(s); if (spinTab) openSpin(null); else if (extraSpinTab) setExtraSpinTab(null); }}>
              {s === season && !spinTab && !extraSpinTab && (isTvEps ? <span className="pill" /> : <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />)}
              <span dir="auto">{s === 0 ? t('specials') : stories ? storyLabel(s) : `${t('season')} ${s}`}</span>
            </button>
          );
        }
        const f = franchiseById.get(key.slice(key.indexOf(':') + 1));
        if (!f) return null;
        if (f.type === 'movie') {
          // a film between seasons: opens its own page
          return (
            <a key={key} className="spin-tab film-tab" href={'#' + titleHref('movie', f.imdb)}>
              <IconFilm /><span dir="auto">{fItemName(f, lang)}</span>
            </a>
          );
        }
        return (
          <button key={key} className={`spin-tab ${spinTab?.imdb === f.imdb ? 'active' : ''}`} onClick={() => openSpin(f)}>
            {spinTab?.imdb === f.imdb && (isTvEps ? <span className="pill" /> : <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />)}
            <span dir="auto">{localSeasonLabel(fItemName(f, lang), t)}</span>
          </button>
        );
      })}
    </div>
  );

  // mark a whole season / the whole series watched (e.g. seen elsewhere), only episodes already out
  const aired = (list: Episode[]) => airedEpisodes(list.filter((e) => e.season > 0));
  const seasonEps = !spinTab && !extraSpinTab && eps ? aired(eps) : [];
  const seasonDone = seasonEps.length > 0 && seasonEps.every((e) => history?.videos?.[e.id]?.finished);
  const [markingAll, setMarkingAll] = useState(false);
  const markAll = async () => {
    setMarkingAll(true);
    try { await onToggleSeries(); } finally { setMarkingAll(false); }
  };
  const markRow = spinTab || extraSpinTab ? null : (
    <div className="ep-mark-row">
      {seasonEps.length ? (
        <button type="button" className="btn btn-glass btn-sm" onClick={() => markManyWatched(meta, seasonEps, !seasonDone)}>
          <IconCheck />{seasonDone ? t('unmarkSeasonWatched') : t('markSeasonWatched')}
        </button>
      ) : null}
      {!stories && seasons.filter((x) => x > 0).length > 1 ? (
        <button type="button" className={`btn btn-glass btn-sm${seriesDone ? ' on' : ''}`} aria-pressed={seriesDone} disabled={markingAll} onClick={() => { void markAll(); }}>
          <IconCheck />{seriesDone ? t('unmarkSeriesWatched') : t('markAllWatched')}
        </button>
      ) : null}
    </div>
  );

  const phoneOverview = seasonText(seasonDetails?.[season ?? -1], lang) || meta.seasonMetas?.[season ?? -1]?.overview;
  if (phoneMode) {
    return (
      <div className="dp-episodes-wrap" ref={sectionRef}>
        {/* season pills in release order (films/spin-offs between the seasons), then the season's info and download */}
        {seasonTabsEl}
        <div className="dp-season-row">
          {phoneOverview ? <details key={season} className="dp-season-info"><summary aria-label={t('seasonOverview')}>ⓘ</summary><p dir="auto">{phoneOverview}</p></details> : null}
          <DownloadButton variant="season" disabled={!eps?.some(ep => !ep.released || ep.released.slice(0, 10) <= today)} request={{ type: 'series', id: meta.id, videoId: '', title: meta.name, runtimeMin: parseInt(meta.runtime || '', 10) || undefined }}
            seasonRequests={(eps || []).filter(ep => !ep.released || ep.released.slice(0, 10) <= today).map(ep => ({ type: 'series', id: meta.id, videoId: ep.id, title: `${meta.name} - ${ep.season}x${ep.episode}`, poster: meta.poster, originalLang: meta.originalLanguage, anime: meta.anime }))} />
          {!spinTab && !extraSpinTab && seasonEps.length ? (
            <button type="button" className={`dp-season-mark${seasonDone ? ' on' : ''}`} aria-pressed={seasonDone} onClick={() => markManyWatched(meta, seasonEps, !seasonDone)}>
              <IconCheck />{seasonDone ? t('unmarkSeasonWatched') : t('markSeasonWatched')}
            </button>
          ) : null}
        </div>
        {extraSpinTab ? (
          <div className="spinoff-list">
            <SpinoffCard sp={extraSpinTab} resolved={resolvedSpinoffs[extraSpinTab.key]} />
          </div>
        ) : !eps ? <Spinner /> : (
          <div className="dp-episodes">
            {spinTab ? (
              <div className="spin-head-link">
                <a className="btn btn-glass btn-sm" href={'#' + titleHref(spinTab.type, spinTab.imdb)}>
                  <IconTv /><span dir="auto">{fItemName(spinTab, lang)}</span>
                </a>
              </div>
            ) : null}
            {eps.map((ep) => {
              const p = history?.videos[ep.id];
              const pct = p && p.duration ? p.position / p.duration : 0;
              const future = ep.released && ep.released.slice(0, 10) > today;
              const epImdb = spinMeta?.imdbId || meta.imdbId || (/^tt\d+$/.test(meta.id) ? meta.id : undefined);
              const epThumb = ep.thumbnail || (epImdb && ep.season > 0 ? `https://episodes.metahub.space/${epImdb}/${ep.season}/${ep.episode}/w780.jpg` : undefined);
              const epNum = spinTab && (spinMeta?.seasons || []).filter((x) => x > 0).length > 1 ? `${ep.season}·${ep.episode}` : String(ep.episode);
              const epTitle = (ep.title && !hasCjk(ep.title) ? ep.title : cleanCjkText(ep.title, lang)) || `${t('episode')} ${ep.episode}`;
              return (
                <div key={ep.id} className="dp-ep" style={{ opacity: future ? 0.5 : 1 }}>
                  <div className="dp-ep-top">
                    <button type="button" className="dp-ep-thumb" disabled={!!future} onClick={() => onPlay(ep, spinTab?.imdb)} aria-label={epTitle}>
                      <Img
                        src={epThumb || seasonBackdrop || meta.background}
                        fallbacks={[seasonBackdrop, meta.background, meta.poster]}
                        mediaType="series"
                        alt=""
                        loading="lazy"
                      />
                      <span className="dp-ep-play"><IconPlay /></span>
                      {p?.finished || pct > 0.02 ? <div className="card-progress"><span style={{ width: `${p?.finished ? 100 : Math.min(100, pct * 100)}%` }} /></div> : null}
                    </button>
                    <button type="button" className="dp-ep-info" disabled={!!future} onClick={() => onPlay(ep, spinTab?.imdb)}>
                      <div className="dp-ep-title" dir="auto">{epNum}. {epTitle}</div>
                      {p?.duration ? <div className="dp-ep-date">{formatRuntime(String(Math.round(p.duration / 60)), lang)}</div> : null}
                      {ep.released ? (
                        <div className="dp-ep-date">
                          {new Date(ep.released).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })}
                        </div>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className={`ep-watched dp-ep-watched${p?.finished ? ' on' : ''}`}
                      title={t('markWatched')}
                      aria-label={t('markWatched')}
                      onClick={() => markWatched(meta, ep.id, ep.season, ep.episode, !p?.finished)}
                    >
                      <IconCheck />
                    </button>
                    <DownloadButton variant="icon-only" disabled={!!future} request={{ type: 'series', id: spinMeta?.id || meta.id, videoId: ep.id, title: (spinMeta?.name || meta.name) + ' - ' + ep.season + 'x' + ep.episode, poster: spinMeta?.poster || meta.poster, runtimeMin: parseInt(meta.runtime || '', 10) || undefined }} />
                  </div>
                  {ep.overview && !hasCjk(ep.overview) ? <div className="dp-ep-over" dir="auto">{ep.overview}</div> : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const renderEpisodeRows = (list: Episode[]) => list.map((ep, i) => {
    const p = history?.videos[ep.id];
    const pct = p && p.duration ? p.position / p.duration : 0;
    const future = ep.released && ep.released.slice(0, 10) > today;
    const epImdb = spinMeta?.imdbId || meta.imdbId || (/^tt\d+$/.test(meta.id) ? meta.id : undefined);
    const epThumb = ep.thumbnail || (epImdb && ep.season > 0 ? `https://episodes.metahub.space/${epImdb}/${ep.season}/${ep.episode}/w780.jpg` : undefined);
    const inner = (
      <>
        <div className="ep-num">{spinTab && (spinMeta?.seasons || []).filter((x) => x > 0).length > 1 ? `${ep.season}·${ep.episode}` : ep.episode}</div>
        <button className="ep-thumb" onClick={() => onPlay(ep, spinTab?.imdb)} aria-label={ep.title || `${t('episode')} ${ep.episode}`}>
          <Img
            src={epThumb || seasonBackdrop || meta.background}
            fallbacks={[seasonBackdrop, meta.background, meta.poster]}
            mediaType="series"
            alt=""
            loading="lazy"
          />
          {!isTv ? <span className="wcard-play"><IconPlay /></span> : null}
          {pct > 0.02 && !p?.finished ? <div className="card-progress"><span style={{ width: `${pct * 100}%` }} /></div> : null}
        </button>
        <div className="ep-side" style={{ minWidth: 0 }}>
          <div className="ep-title" dir="auto">{(ep.title && !hasCjk(ep.title) ? ep.title : cleanCjkText(ep.title, lang)) || `${t('episode')} ${ep.episode}`}</div>
          {ep.overview && !hasCjk(ep.overview) ? <div className="ep-over" dir="auto">{ep.overview}</div> : null}
        </div>
        {!isTv ? <DownloadButton compact disabled={!!future} request={{ type: 'series', id: spinMeta?.id || meta.id, videoId: ep.id, title: (spinMeta?.name || meta.name) + ' - ' + ep.season + 'x' + ep.episode, poster: spinMeta?.poster || meta.poster, runtimeMin: parseInt(meta.runtime || '', 10) || undefined }} /> : null}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }} className="hide-sm">
          {ep.released ? <span className="ep-date">{new Date(ep.released).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })}</span> : null}
          <button className={`ep-watched ${p?.finished ? 'on' : ''}`} title={t('markWatched')} aria-label={t('markWatched')}
            onClick={() => markWatched(meta, ep.id, ep.season, ep.episode, !p?.finished)}><IconCheck /></button>
        </div>
      </>
    );
    if (isTv) return <div key={ep.id} className="ep" style={{ opacity: future ? 0.5 : 1 }}>{inner}</div>;
    return (
      <motion.div key={ep.id} className="ep" style={{ opacity: future ? 0.5 : 1 }} initial={{ opacity: 0, y: 10 }} animate={{ opacity: future ? 0.5 : 1, y: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
        {inner}
      </motion.div>
    );
  });

  return (
    <div className="section" ref={sectionRef}>
      {/* 'Episodes' with the watched buttons at the far end, the season pills on their own line below */}
      <div className="ep-head">
        <h2 className="section-title">{t('episodes')}</h2>
        {markRow}
      </div>
      {seasonTabsEl}
      {extraSpinTab ? (
        <div className="spinoff-list">
          <SpinoffCard sp={extraSpinTab} resolved={resolvedSpinoffs[extraSpinTab.key]} />
        </div>
      ) : !eps ? <Spinner /> : isTv ? (
        <div key={spinTab ? spinTab.imdb : season} className="episodes">
          {spinTab ? (
            <div className="spin-head-link">
              <a className="btn btn-glass btn-sm" href={'#' + titleHref(spinTab.type, spinTab.imdb)}>
                <IconTv /><span dir="auto">{fItemName(spinTab, lang)}</span>
              </a>
            </div>
          ) : null}
          {renderEpisodeRows(eps)}
        </div>
      ) : (
        <AnimatePresence mode="wait">
          <motion.div key={spinTab ? spinTab.imdb : season} className="episodes" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
            {spinTab ? (
              <div className="spin-head-link">
                <a className="btn btn-glass btn-sm" href={'#' + titleHref(spinTab.type, spinTab.imdb)}>
                  <IconTv /><span dir="auto">{fItemName(spinTab, lang)}</span>
                </a>
              </div>
            ) : null}
            {renderEpisodeRows(eps)}
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}

function DetailSkeleton({ isPhone }: { isPhone?: boolean }) {
  if (isPhone) {
    return (
      <div className="detail detail-phone">
        <div className="dp-media skel" style={{ borderRadius: 0 }} />
        <div className="dp-body">
          <div className="skel" style={{ height: 32, width: '68%' }} />
          <div className="skel" style={{ height: 18, width: '84%' }} />
          <div className="skel" style={{ height: 46, width: '100%' }} />
          <div className="skel" style={{ height: 56, width: '100%' }} />
        </div>
      </div>
    );
  }
  return (
    <div className="detail">
      <div className="detail-body">
        <div className="skel" style={{ height: 70, width: 'min(420px, 80vw)', marginBottom: 20 }} />
        <div className="skel" style={{ height: 18, width: 260, marginBottom: 12 }} />
        <div className="skel" style={{ height: 80, width: 'min(600px, 90vw)', marginBottom: 20 }} />
        <div className="skel" style={{ height: 46, width: 300 }} />
      </div>
    </div>
  );
}

function PeopleLinks({ names }: { names: string[] }) {
  return (
    <>
      {names.map((n, i) => (
        <span key={n}>
          {i > 0 ? ', ' : ''}
          <a className="person-link" href={'#/person/' + encodeURIComponent(n)} dir="auto">{n}</a>
        </span>
      ))}
    </>
  );
}

/** A small button: "film series · 2 of 4", opening the list of films in release order. */
function FilmSeries({ fr, current, className }: { fr: Franchise; current: string; className: string }) {
  const t = useT();
  const lang = useLang();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const i = fr.collection.findIndex((f) => f.imdb === current);
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      if (document.documentElement.classList.contains('tv')) {
        popRef.current?.querySelector<HTMLElement>('a[href]')?.focus({ preventScroll: true });
      }
    });
    const closeAndFocus = () => {
      setOpen(false);
      btnRef.current?.focus({ preventScroll: true });
    };
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.film-series')) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault(); e.stopPropagation(); closeAndFocus();
      }
    };
    const onBack = (e: Event) => { if (e.defaultPrevented) return; e.preventDefault(); closeAndFocus(); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key, true);
    window.addEventListener('ac-back', onBack);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('ac-back', onBack);
    };
  }, [open]);
  return (
    <div className={`film-series ${className}`}>
      <button ref={btnRef} type="button" className={`fs-btn ${open ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <IconStack />
        <span>{t('inTheSeries')}</span>
        <b>{i >= 0 ? `${i + 1}/${fr.collection.length}` : fr.collection.length}</b>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div ref={popRef} className="fs-pop" initial={{ opacity: 0, y: 8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 6, scale: 0.98 }} transition={{ duration: 0.18 }}>
            {fr.collection.map((f) => {
              const here = f.imdb === current;
              const next = fr.next?.imdb === f.imdb;
              const rawFName = fItemName(f, lang);
              const fName = !hasCjk(rawFName) ? rawFName : ((!hasCjk(f.en) && f.en) || cleanCjkText(rawFName, lang) || rawFName);
              return (
                <a key={f.imdb} className={`fs-item ${here ? 'here' : ''}`} href={here ? undefined : '#' + titleHref('movie', f.imdb)} onClick={() => setOpen(false)}>
                  <Img src={`https://images.metahub.space/poster/small/${f.imdb}/img`} alt="" loading="lazy" fallback="" />
                  <span className="fs-name" dir="auto">{fName}</span>
                  {here ? <span className="fs-tag"><IconCheck width={12} height={12} />{t('thisFilm')}</span> : next ? <span className="fs-tag next">{t('nextFilm')}</span> : <small>{f.year}</small>}
                </a>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The description, machine-translated into Hebrew when only an English text exists (new titles). */
function LocalDesc({ text }: { text: string }) {
  const shown = useLocalDescription(text, useLang());
  return <p className="detail-desc" dir="auto">{shown}</p>;
}

/** Phone description: clamped to 3 lines with inline More / Less toggle when overflowing. */
function PhoneDesc({ text }: { text: string }) {
  const t = useT();
  const shown = useLocalDescription(text, useLang());
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => { setExpanded(false); }, [text]);

  useEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setCanExpand(el.scrollHeight > el.clientHeight + 2);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown, expanded]);

  return (
    <div className="dp-desc-wrap">
      <p ref={ref} className={`dp-desc${expanded ? ' expanded' : ''}`} dir="auto">{shown}</p>
      {(canExpand || expanded) ? (
        <button type="button" className="dp-more-btn" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
          {expanded ? t('showLess') : t('showMore')}
        </button>
      ) : null}
    </div>
  );
}

/** Phone credits: collapsed to one muted line with 'More', expanding to clickable person links. */
function PhonePeople({ directors, cast }: { directors: string[]; cast: string[] }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const resetKey = `${directors.join('|')}::${cast.join('|')}`;
  useEffect(() => { setExpanded(false); }, [resetKey]);

  if (!directors.length && !cast.length) return null;

  const parts: string[] = [];
  if (directors.length) parts.push(`${t('director')}: ${directors.slice(0, 3).join(', ')}`);
  if (cast.length) parts.push(`${t('cast')}: ${cast.slice(0, 6).join(', ')}`);
  const summary = parts.join(' · ');

  if (!expanded) {
    return (
      <div className="dp-people collapsed">
        <span className="dp-people-line" dir="auto">{summary}</span>
        <button type="button" className="dp-more-btn" onClick={() => setExpanded(true)} aria-expanded={false}>
          {t('showMore')}
        </button>
      </div>
    );
  }

  return (
    <div className="dp-people expanded">
      {directors.length ? <div><b>{t('director')}:</b> <PeopleLinks names={directors.slice(0, 3)} /></div> : null}
      {cast.length ? <div><b>{t('cast')}:</b> <PeopleLinks names={cast.slice(0, 8)} /></div> : null}
      <button type="button" className="dp-more-btn" onClick={() => setExpanded(false)} aria-expanded={true}>
        {t('showLess')}
      </button>
    </div>
  );
}
