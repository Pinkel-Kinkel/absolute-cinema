import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { getMeta, getRatings, searchTitles, seasonEpisodes } from '../api/meta';
import { cleanCjkText, hasCjk, isHebrewPosterUrl, resolveDetailTitles, sanitizePeopleNames, selectDisplayLogo } from '../api/tmdb';
import { markWatched, rate, rememberItem, setSeriesAudio, toggleMyList, useStore } from '../store';
import { formatRuntime, genreLabel, useLang, useT } from '../i18n';
import { releaseLabel } from '../lib/release';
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
import { getSeasonTrailers, useSeasonArt, useSeasonTrailers } from '../api/seasonArt';
import { Img, RatingBadges, Spinner } from '../components/ui';
import { useNameInLang, useProfile } from '../components/Cards';
import { matchPercent } from '../lib/recommend';
import { IconBookmark, IconEye, IconFilm, IconPlay, IconSearch, IconThumbDown, IconThumbUp, IconTv, IconX, IconLove, IconStack, IconCheck } from '../components/Icons';
import { RowShell } from '../components/Row';
import { PosterCard } from '../components/Cards';
import { SourcesSheet, rememberPick } from '../components/Sources';
import './detail.css';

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

function pickSeasonTarget(
  eps: Episode[],
  h: HistoryEntry | undefined,
  showId: string,
  lang: Lang,
  t: ReturnType<typeof useT>,
) {
  if (!eps.length) return null;
  let ep: Episode = eps[0];
  let inProgress = false;

  if (h?.videos) {
    // 1. Prefer an unfinished episode in this season (most recently watched, preferring lastVideoId)
    let bestUnfinished: { ep: Episode; at: number } | null = null;
    for (const e of eps) {
      const v = h.videos[e.id];
      if (!v || v.finished || !(v.position > 0)) continue;
      const at = e.id === h.lastVideoId ? Number.MAX_SAFE_INTEGER : (v.updatedAt || 1);
      if (!bestUnfinished || at > bestUnfinished.at) bestUnfinished = { ep: e, at };
    }
    if (bestUnfinished) {
      ep = bestUnfinished.ep;
      inProgress = true;
    } else {
      // 2. Otherwise continue right after the last finished episode in this season (unless the whole season is done)
      let lastFinIdx = -1;
      let lastFinAt = -1;
      for (let i = 0; i < eps.length; i++) {
        const v = h.videos[eps[i].id];
        if (!v?.finished) continue;
        const at = eps[i].id === h.lastVideoId ? Number.MAX_SAFE_INTEGER : (v.updatedAt || i);
        if (at >= lastFinAt) { lastFinAt = at; lastFinIdx = i; }
      }
      if (lastFinIdx >= 0 && eps[lastFinIdx + 1]) {
        ep = eps[lastFinIdx + 1];
        inProgress = true;
      }
    }
  }

  const seasonPart = ep.season === 0 ? (lang === 'he' ? 'מיוחדים' : 'Specials') : `${t('season')} ${ep.season}`;
  return {
    showId,
    videoId: ep.id,
    label: inProgress ? t('resume') : t('play'),
    sub: `${seasonPart} · ${t('episode')} ${ep.episode}`,
  };
}

export function Detail({ type, id, autoplay }: { type: Kind; id: string; autoplay: boolean }) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [err, setErr] = useState(false);
  const [ratings, setRatings] = useState<Ratings>({});
  const [trailer, setTrailer] = useState<string | null>(null);
  const [fr, setFr] = useState<Franchise | null>(null);
  const [spin, setSpin] = useState<Meta | null>(null); // a spin-off show opened from its "season" tab
  const [spinRatings, setSpinRatings] = useState<Ratings>({});
  const [seasonInfo, setSeasonInfo] = useState<Seasons | null>(null);
  const [curSeason, setCurSeason] = useState<number | null>(null);
  const [extraSpinOpen, setExtraSpinOpen] = useState(false);
  const [resolvedSpinoffs, setResolvedSpinoffs] = useState<Record<string, Item | null>>({});
  useEffect(() => {
    setSpinRatings({});
    if (!spin) return;
    let live = true;
    getRatings(spin).then((r) => live && setSpinRatings(r)).catch(() => {});
    return () => { live = false; };
  }, [spin]);
  const [sheetFor, setSheetFor] = useState<{ videoId: string; title: string } | null>(null);
  const omdbKey = useStore((s) => s.settings.omdbKey + '|' + s.settings.mdblistKey);

  useEffect(() => {
    let live = true;
    setMeta(null); setErr(false); setRatings({}); setResolvedSpinoffs({});
    window.scrollTo({ top: 0 });
    getMeta(type, id).then((m) => {
      if (!live) return;
      if (m.type !== type) { navigate(titleHref(m.type, id), true); return; }
      setMeta(m);
      rememberItem(m);
      setRatings({ imdb: m.imdbRating, tmdb: m.tmdbRating });
      getRatings(m).then((r) => live && setRatings(r));
      setFr(null); setSpin(null); setSeasonInfo(null); setCurSeason(null); setExtraSpinOpen(false);
      if (type === 'series' && m.imdbId) getSeasons(m.imdbId).then((s) => live && setSeasonInfo(s)).catch(() => {});
      if (m.imdbId) getFranchise(m.imdbId, type).then((f) => live && setFr(f)).catch(() => {});
    }).catch(() => live && setErr(true));
    return () => { live = false; };
  }, [type, id, lang, tmdbKey, omdbKey]);

  const history = useStore((s) => s.history[id]);
  const spinHistory = useStore((s) => (spin ? s.history[spin.id] : undefined));
  const inList = useStore((s) => s.myList.some((x) => x.id === id));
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
    if (history?.season !== undefined && visibleSeasons.includes(history.season)) return history.season;
    return visibleSeasons.find((s) => s > 0) ?? visibleSeasons[0];
  }, [type, visibleSeasons, history?.season]);

  const activeSeason = !spin && type === 'series'
    ? (curSeason !== null && visibleSeasons.includes(curSeason) ? curSeason : defaultSeason)
    : undefined;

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
      if (seasonEps.length) return pickSeasonTarget(seasonEps, history, id, lang, t);
    }
    const allEps = (meta.episodes || []).filter((e) => e.season > 0);
    return pickSeasonTarget(allEps, history, id, lang, t);
  }, [meta, spin, activeSeason, specialsSplit.realSpecials, history, spinHistory, type, id, lang, t]);

  useEffect(() => {
    if (autoplay && target) navigate(watchHref(type, target.showId, target.videoId), true);
  }, [autoplay, target, type]);

  const seasonArt = useSeasonArt(spin || meta, activeSeason);
  const seasonTrailers = useSeasonTrailers(meta, activeSeason);

  // a Japanese/Chinese/Korean original (no Hebrew name on TMDB) shows its English name
  const readableName = useNameInLang((spin || meta || { id: '', type, name: '' }) as Item);
  if (err) return <div className="page-pad center"><p className="muted">{t('error')}</p><button className="btn btn-glass" onClick={() => location.reload()}>{t('retry')}</button></div>;
  if (!meta) return <DetailSkeleton />;
  const upcoming = type === 'movie' ? releaseLabel(meta.releaseDate, lang) : null;

  const cur = spin || meta;
  const sInfo = !spin && activeSeason != null ? seasonInfo?.[activeSeason] : undefined;
  const sMeta = !spin && activeSeason != null ? meta.seasonMetas?.[activeSeason] : undefined;
  const {
    title: displayTitle,
    seasonName: sName,
    seasonSub: sSub,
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
  const displayLogo = selectDisplayLogo({ lang, hasTmdbKey: !!tmdbKey, metaLogo: seasonArt.logo });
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
  const description = descCandidates.find((d) => d && !hasCjk(d)) || null;
  const directors = sanitizePeopleNames(cur.director?.length ? cur.director : meta.director, lang);
  const castNames = sanitizePeopleNames(cur.cast?.length ? cur.cast : meta.cast, lang);
  const year = (!spin && (sInfo?.year || sMeta?.year)) || cur.year;
  const isAnime = !!meta.anime;
  const hasTrailer = spin
    ? !!(spin.trailers?.length || meta.trailers?.length)
    : !!(seasonTrailers?.length || meta.trailers?.length);
  const openTrailer = async () => {
    if (spin) {
      const k = spin.trailers?.[0] || meta.trailers?.[0];
      if (k) setTrailer(k);
      return;
    }
    if (type === 'series' && activeSeason !== undefined && tmdbKey) {
      if (seasonTrailers !== undefined) {
        const k = seasonTrailers[0] || meta.trailers?.[0];
        if (k) setTrailer(k);
        return;
      }
      const vids = await getSeasonTrailers(meta, activeSeason, tmdbKey, lang);
      const k = vids[0] || meta.trailers?.[0];
      if (k) setTrailer(k);
      return;
    }
    const k = meta.trailers?.[0];
    if (k) setTrailer(k);
  };
  const pick = (videoId: string) => (s: StreamInfo) => {
    rememberPick(videoId, s);
    if (meta.anime && s.audio !== 'dual' && s.audioLangs.length === 1 && (s.audioLangs[0] === 'ja' || s.audioLangs[0] === 'en')) setSeriesAudio(id, s.audioLangs[0] as 'ja' | 'en');
    setSheetFor(null);
    navigate(watchHref(type, id, videoId));
  };

  return (
    <motion.div className="detail" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}>
      <div className="detail-backdrop">
        {backdrop ? (
          <motion.div
            key={(bgFromPoster ? 's' : '') + backdrop}
            style={{ width: '100%', height: '100%' }}
            initial={bgFromPoster ? { opacity: 0 } : { scale: 1.06, opacity: 0 }}
            animate={bgFromPoster ? { opacity: 1 } : { scale: 1, opacity: 1 }}
            transition={bgFromPoster ? { duration: 0.6 } : { duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          >
            <Img
              className={bgFromPoster ? 'from-poster' : undefined}
              src={backdrop}
              fallbacks={[cur.background !== backdrop ? cur.background : undefined]}
              mediaType={type}
              alt=""
            />
          </motion.div>
        ) : null}
      </div>
      <div className="detail-body">
        <div className="detail-top">
          <motion.div className="detail-main" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}>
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
            </div>
            <RatingBadges r={spin ? spinRatings : ratings} match={match} matchLabel={t('match')} imdbId={cur.imdbId} title={searchTitle} type={type} />
            <div className="detail-meta">
              {year ? <span>{year}</span> : null}
              {cur.certification ? <span className="cert">{cur.certification}</span> : null}
              {cur.runtime ? <><span className="dot" /><span>{formatRuntime(cur.runtime, lang)}</span></> : null}
              {type === 'series' && !sName && cur.seasons?.filter((x) => x > 0).length ? <><span className="dot" /><span>{cur.seasons.filter((x) => x > 0).length} {t('seasons')}</span></> : null}
            </div>
            <div className="chips">{(meta.genres || []).slice(0, 5).map((g) => <span className="chip" key={g}>{genreLabel(g, lang)}</span>)}</div>
            {description ? <LocalDesc text={description} /> : null}
            <div className="detail-actions">
              {upcoming ? (
                // not released yet: no torrents exist, so say when it comes out instead of a play button that finds nothing
                <button className="btn btn-primary" disabled title={upcoming}>
                  {lang === 'he' ? 'עוד לא יצא' : 'Not out yet'}<span className="detail-play-sub">{upcoming}</span>
                </button>
              ) : (
                <button className="btn btn-primary" disabled={!target} onClick={() => target && navigate(watchHref(type, target.showId, target.videoId))}>
                  <IconPlay />{target?.label || t('play')}{target?.sub ? <span className="detail-play-sub">{target.sub}</span> : null}
                </button>
              )}
              {hasTrailer ? <button className="btn btn-glass" onClick={openTrailer}><IconFilm />{t('trailer')}</button> : null}
              <motion.button whileTap={{ scale: 0.85 }} className={`btn btn-glass btn-round ${inList ? 'on' : ''}`} onClick={() => toggleMyList(meta)} title={inList ? t('inList') : t('addList')} aria-label={inList ? t('inList') : t('addList')}>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={String(inList)} initial={{ rotate: -90, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 90, opacity: 0 }} style={{ display: 'grid' }}>
                    <IconBookmark fill={inList ? 'currentColor' : 'none'} />
                  </motion.span>
                </AnimatePresence>
              </motion.button>
              <div className="rate-group">
                <motion.button whileTap={{ scale: 0.8 }} className={`rate-btn ${myRating === -1 ? 'on' : ''}`} onClick={() => rate(meta, -1)} title={t('dislike')} aria-label={t('dislike')}><IconThumbDown /></motion.button>
                <motion.button whileTap={{ scale: 0.8 }} className={`rate-btn ${myRating === 1 ? 'on' : ''}`} onClick={() => rate(meta, 1)} title={t('like')} aria-label={t('like')}><IconThumbUp /></motion.button>
                <motion.button whileTap={{ scale: 0.8 }} className={`rate-btn love ${myRating === 2 ? 'on' : ''}`} onClick={() => rate(meta, 2)} title={t('love')} aria-label={t('love')}><IconLove /></motion.button>
              </div>
              {type === 'movie' ? (
                <motion.button whileTap={{ scale: 0.8 }} className={`btn btn-glass btn-round ${history?.finished ? 'on' : ''}`} title={t('markWatched')} aria-label={t('markWatched')}
                  onClick={() => markWatched(meta, meta.imdbId || id, undefined, undefined, !history?.finished)}><IconEye seen={!!history?.finished} /></motion.button>
              ) : null}
              {type === 'movie' && fr && fr.collection.length >= 2 ? <FilmSeries fr={fr} current={meta.imdbId || id} className="fs-inline" /> : null}
            </div>
            {(directors.length || castNames.length) ? (
              <div className="people">
                {directors.length ? <div><b>{t('director')}:</b> <PeopleLinks names={directors.slice(0, 3)} /></div> : null}
                {castNames.length ? <div><b>{t('cast')}:</b> <PeopleLinks names={castNames.slice(0, 6)} /></div> : null}
              </div>
            ) : null}
          </motion.div>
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
            {type === 'movie' && fr && fr.collection.length >= 2 ? <FilmSeries fr={fr} current={meta.imdbId || id} className="fs-side" /> : null}
          </motion.div>
        </div>

        {type === 'series' && (visibleSeasons.length > 0 || (fr?.related?.length ?? 0) > 0 || extraSpinoffs.length > 0) ? (
          <Episodes
            key={meta.id}
            meta={meta}
            seasons={visibleSeasons}
            realSpecials={specialsSplit.realSpecials}
            seasonBackdrop={backdrop}
            spinoffs={fr?.related || []}
            extraSpinoffs={extraSpinoffs}
            resolvedSpinoffs={resolvedSpinoffs}
            onSpin={setSpin}
            onSeason={setCurSeason}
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

        {meta.similar?.length ? (
          <div className="section" style={{ marginInline: 'calc(var(--gutter) * -1)' }}>
            <RowShell title={t('similar')} count={meta.similar.length}>
              {meta.similar.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
            </RowShell>
          </div>
        ) : null}
      </div>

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
          <div className="modal">
            <motion.div className="scrim" onClick={() => setTrailer(null)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
            <motion.div className="modal-frame" initial={{ opacity: 0, scale: 0.9, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
              <iframe src={`https://www.youtube-nocookie.com/embed/${trailer}?autoplay=1&rel=0&modestbranding=1&hl=${lang}&cc_lang_pref=${lang}`} allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen title="trailer" />
              <button className="icon-btn" style={{ position: 'absolute', top: 10, insetInlineEnd: 10, background: 'rgba(0,0,0,.6)' }} onClick={() => setTrailer(null)} aria-label={t('back')}><IconX /></button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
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
  extraSpinoffs = [],
  resolvedSpinoffs = {},
  onSpin,
  onSeason,
  onExtraSpin,
}: {
  meta: Meta;
  seasons: number[];
  realSpecials: Episode[];
  seasonBackdrop?: string;
  onPlay: (e: Episode, showId?: string) => void;
  spinoffs?: FItem[];
  extraSpinoffs?: DetectedSpinoff[];
  resolvedSpinoffs?: Record<string, Item | null>;
  onSpin?: (m: Meta | null) => void;
  onSeason?: (n: number | null) => void;
  onExtraSpin?: (open: boolean) => void;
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
  const history = useStore((s) => s.history[meta.id]);
  const initial = useMemo(() => {
    if (history?.season !== undefined && seasons.includes(history.season)) return history.season;
    return seasons.find((s) => s > 0) ?? seasons[0];
  }, [meta.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [season, setSeason] = useState<number | undefined>(initial);
  const [eps, setEps] = useState<Episode[] | null>(null);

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
    seasonEpisodes(meta, season).then((x) => live && setEps(x)).catch(() => live && setEps([]));
    return () => { live = false; };
  }, [meta, season, spinTab, extraSpinTab, spinMeta, realSpecials]);

  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="section">
      <h2 className="section-title">
        {t('episodes')}
        <div className="season-tabs">
          {seasons.map((s) => (
            <button key={s} className={s === season && !spinTab && !extraSpinTab ? 'active' : ''} onClick={() => { setSeason(s); if (spinTab) openSpin(null); else if (extraSpinTab) setExtraSpinTab(null); }}>
              {s === season && !spinTab && !extraSpinTab && <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span>{s === 0 ? (lang === 'he' ? 'מיוחדים' : 'Specials') : `${t('season')} ${s}`}</span>
            </button>
          ))}
          {spinoffs.map((f) => (
            <button key={f.imdb} className={`spin-tab ${spinTab?.imdb === f.imdb ? 'active' : ''}`} onClick={() => openSpin(f)}>
              {spinTab?.imdb === f.imdb && <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              <span dir="auto">{fItemName(f, lang)}</span>
            </button>
          ))}
          {extraSpinoffs.map((sp) => {
            const label = resolvedSpinoffs[sp.key]?.name || sp.name;
            return (
              <button key={sp.key} className={`spin-tab ${extraSpinTab?.key === sp.key ? 'active' : ''}`} onClick={() => openExtraSpin(sp)}>
                {extraSpinTab?.key === sp.key && <motion.span layoutId="season-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
                <span dir="auto">{label}</span>
              </button>
            );
          })}
        </div>
      </h2>
      {extraSpinTab ? (
        <div className="spinoff-list">
          <SpinoffCard sp={extraSpinTab} resolved={resolvedSpinoffs[extraSpinTab.key]} />
        </div>
      ) : !eps ? <Spinner /> : (
        <AnimatePresence mode="wait">
          <motion.div key={spinTab ? spinTab.imdb : season} className="episodes" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
            {spinTab ? (
              <div className="spin-head-link">
                <a className="btn btn-glass btn-sm" href={'#' + titleHref(spinTab.type, spinTab.imdb)}>
                  <IconTv /><span dir="auto">{fItemName(spinTab, lang)}</span>
                </a>
              </div>
            ) : null}
            {eps.map((ep, i) => {
              const p = history?.videos[ep.id];
              const pct = p && p.duration ? p.position / p.duration : 0;
              const future = ep.released && ep.released.slice(0, 10) > today;
              const epImdb = spinMeta?.imdbId || meta.imdbId || (/^tt\d+$/.test(meta.id) ? meta.id : undefined);
              const epThumb = ep.thumbnail || (epImdb && ep.season > 0 ? `https://episodes.metahub.space/${epImdb}/${ep.season}/${ep.episode}/w780.jpg` : undefined);
              return (
                <motion.div key={ep.id} className="ep" style={{ opacity: future ? 0.5 : 1 }} initial={{ opacity: 0, y: 10 }} animate={{ opacity: future ? 0.5 : 1, y: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
                  <div className="ep-num">{spinTab && (spinMeta?.seasons || []).filter((x) => x > 0).length > 1 ? `${ep.season}·${ep.episode}` : ep.episode}</div>
                  <button className="ep-thumb" onClick={() => onPlay(ep, spinTab?.imdb)} aria-label={ep.title}>
                    <Img
                      src={epThumb || seasonBackdrop || meta.background}
                      fallbacks={[seasonBackdrop, meta.background, meta.poster]}
                      mediaType="series"
                      alt=""
                      loading="lazy"
                    />
                    <span className="wcard-play"><IconPlay /></span>
                    {pct > 0.02 && !p?.finished ? <div className="card-progress"><span style={{ width: `${pct * 100}%` }} /></div> : null}
                  </button>
                  <div className="ep-side" style={{ minWidth: 0 }}>
                    <div className="ep-title" dir="auto">{(ep.title && !hasCjk(ep.title) ? ep.title : cleanCjkText(ep.title, lang)) || `${t('episode')} ${ep.episode}`}</div>
                    {ep.overview && !hasCjk(ep.overview) ? <div className="ep-over" dir="auto">{ep.overview}</div> : null}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }} className="hide-sm">
                    {ep.released ? <span className="ep-date">{new Date(ep.released).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })}</span> : null}
                    <button className={`ep-watched ${p?.finished ? 'on' : ''}`} title={t('markWatched')} aria-label={t('markWatched')}
                      onClick={() => markWatched(meta, ep.id, ep.season, ep.episode, !p?.finished)}><IconCheck /></button>
                  </div>
                </motion.div>
              );
            })}
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}

function DetailSkeleton() {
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
  const i = fr.collection.findIndex((f) => f.imdb === current);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.film-series')) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className={`film-series ${className}`}>
      <button className={`fs-btn ${open ? 'on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <IconStack />
        <span>{t('inTheSeries')}</span>
        <b>{i >= 0 ? `${i + 1}/${fr.collection.length}` : fr.collection.length}</b>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div className="fs-pop" initial={{ opacity: 0, y: 8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 6, scale: 0.98 }} transition={{ duration: 0.18 }}>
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
