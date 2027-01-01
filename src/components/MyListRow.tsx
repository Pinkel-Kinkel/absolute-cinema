import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { HistoryEntry, Item } from '../types';
import { navigate, titleHref, watchHref, withPlay } from '../router';
import { useStore } from '../store';
import { useListWatched } from '../lib/listWatched';
import { useLang, useT } from '../i18n';
import { localizeSaved } from '../api/meta';
import { selectDisplayLogo } from '../api/tmdb';
import { Img } from './ui';
import { IconBack, IconFwd } from './Icons';
import { whenRemoteQuiet } from '../lib/remoteQuiet';
import { tvLogo, tvSized, TV_WIDE_PX } from '../lib/tvRow';
import { proxyTmdbImg } from '../api/tmdb';
import { observeCard, useNameInLang } from './Cards';
import { closeHoverPreview } from './HoverPreview';
import { checkNewEpisode, episodeVideoId, findHistoryForItem } from '../lib/newEpisode';
import { fetchMyListCardData, peekMyListCardData, type MyListCardData } from '../lib/newEpisodeFetch';
import { dedupeSaved } from '../lib/savedDedupe';
import { NhCardMark, useInNativeHome } from './NativeHome';
import { NativeRow } from './Row';
import './mylistRow.css';

const MAX_ROW_ITEMS = 30;

const MyListCard = memo(function MyListCard({
  item,
  localizedName,
  history,
  index,
}: {
  item: Item;
  localizedName?: string;
  history: Record<string, HistoryEntry>;
  index: number;
}) {
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const frameRef = useRef<HTMLDivElement>(null);
  const native = useInNativeHome();
  const [near, setNear] = useState(() => native || typeof IntersectionObserver === 'undefined');
  const [failedLogos, setFailedLogos] = useState<Record<string, true>>({});

  useEffect(() => {
    if (near || !frameRef.current) return;
    return observeCard(frameRef.current, () => whenRemoteQuiet(() => setNear(true)));
  }, [near]);

  const reqKey = `${tmdbKey ? tmdbKey.slice(-6) : 'none'}|${lang}|${item.type}|${item.id}`;
  const cached = peekMyListCardData(item, lang, tmdbKey);
  const [fetched, setFetched] = useState<{ key: string; data: MyListCardData | null }>({ key: '', data: null });

  useEffect(() => {
    if (!near || cached !== undefined) return;
    let live = true;
    fetchMyListCardData(item, lang, tmdbKey).then((data) => {
      if (live) setFetched({ key: reqKey, data });
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, reqKey, cached]);

  const data = cached !== undefined ? cached : (fetched.key === reqKey ? fetched.data : null);

  const enrichedItem = useMemo<Item>(() => {
    const name = data?.name || localizedName || item.name;
    const originalName = data?.originalName || item.originalName;
    if (name === item.name && originalName === item.originalName) return item;
    return { ...item, name, originalName };
  }, [item, data?.name, data?.originalName, localizedName]);

  const shownName = useNameInLang(enrichedItem, near);

  const logoUrl = selectDisplayLogo({
    lang,
    hasTmdbKey: !!tmdbKey,
    metaLogo: data?.logo,
    itemLogo: item.logo,
    failed: failedLogos,
  });

  const imdb = data?.imdbId || item.imdbId || (/^tt\d+$/.test(item.id) ? item.id : undefined);
  const metahubBg = imdb ? `https://images.metahub.space/background/medium/${imdb}/img` : undefined;
  const bgCandidates = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const u of [data?.background, item.background, metahubBg, item.poster]) {
      if (!u || seen.has(u)) continue;
      seen.add(u);
      list.push(u);
    }
    return list;
  }, [data?.background, item.background, metahubBg, item.poster]);

  const primaryBg = bgCandidates[0];
  const fallbackBgs = bgCandidates.slice(1);
  const isPosterOnly = Boolean(primaryBg && item.poster && primaryBg === item.poster);

  const histEntry = useMemo(
    () => (item.type === 'series' ? findHistoryForItem(history, item) : undefined),
    [history, item],
  );

  const epStatus = useMemo(
    () => checkNewEpisode({ type: item.type, history: histEntry, airInfo: data?.airInfo }),
    [item.type, histEntry, data?.airInfo],
  );

  const hasNewEp = epStatus.hasNew && !!epStatus.nextEpisode;
  const watchTargetHref = useMemo(() => {
    if (!hasNewEp || !epStatus.nextEpisode) return '';
    const vid = episodeVideoId(item, epStatus.nextEpisode, data?.imdbId);
    return vid ? watchHref('series', item.id, vid) : withPlay(titleHref('series', item.id));
  }, [hasNewEp, epStatus.nextEpisode, item, data?.imdbId]);

  if (native) return (
    <NhCardMark
      card={{
        id: item.id, title: shownName, img: tvSized(proxyTmdbImg(primaryBg), TV_WIDE_PX), alt: bgCandidates, top: isPosterOnly || undefined,
        logo: tvLogo(logoUrl, 260), newEp: hasNewEp ? t('newEpisode') : undefined,
      }}
      open={() => navigate(titleHref(item.type, item.id))}
      focus={() => window.dispatchEvent(new CustomEvent('nh-focus-item', { detail: enrichedItem }))}
    />
  );

  const content = (
    <div className="mlcard-frame" ref={frameRef}>
      <a
        href={'#' + titleHref(item.type, item.id)}
        className="mlcard-link"
        aria-label={shownName}
        onFocus={isTv ? () => window.dispatchEvent(new CustomEvent('tv-focus-item', { detail: enrichedItem })) : undefined}
      >
        <Img
          className={`mlcard-bg${isPosterOnly ? ' is-poster' : ''}`}
          src={isTv ? tvSized(proxyTmdbImg(primaryBg), TV_WIDE_PX) : primaryBg}
          fallbacks={isTv ? bgCandidates : fallbackBgs}
          mediaType={item.type}
          alt=""
          loading="lazy"
          fallback={<div className="mlcard-fallback-bg" />}
        />
        <div className={`mlcard-shade${hasNewEp ? ' has-badge' : ''}`} />
        <div className={`mlcard-brand${hasNewEp ? ' lifted' : ''}`}>
          {logoUrl ? (
            <img
              className="mlcard-logo"
              src={logoUrl}
              alt={shownName}
              loading="lazy"
              onError={() => setFailedLogos((m) => (m[logoUrl] ? m : { ...m, [logoUrl]: true }))}
            />
          ) : (
            <span className="mlcard-title" dir="auto">{shownName}</span>
          )}
        </div>
      </a>
      {hasNewEp ? (
        <a
          href={'#' + watchTargetHref}
          className="mlcard-ep-pill"
          data-tv-skip={isTv ? '1' : undefined}
          tabIndex={isTv ? -1 : undefined}
          aria-label={`${t('newEpisode')} · ${t('watchNow')} · ${shownName}`}
        >
          <span className="mlcard-ep-new">{t('newEpisode')}</span>
          <span className="mlcard-ep-watch">{t('watchNow')}</span>
        </a>
      ) : null}
    </div>
  );

  if (isTv) return <div className="mlcard">{content}</div>;

  return (
    <motion.div
      className="mlcard"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.42, delay: Math.min(index, 8) * 0.035, ease: [0.22, 1, 0.36, 1] }}
    >
      {content}
    </motion.div>
  );
});

/** Home page My List row: landscape 16:9 logo cards, newest-added first, with new-episode badges. */
export function MyListRow() {
  const t = useT();
  const lang = useLang();
  const rtl = lang === 'he';
  const rawList = useStore((s) => s.myList);
  const history = useStore((s) => s.history);
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [names, setNames] = useState<Record<string, string>>({});
  // the same title saved under two ids (IMDb and TMDB) is known only once the ids are looked up
  const [dupes, setDupes] = useState<Set<string>>(new Set());

  // Store keeps newest-added items at the front of myList.
  // watched titles leave the list (they live under 'נצפו' on the My List page)
  const isWatched = useListWatched(rawList);
  const list = useMemo(() => dedupeSaved(rawList.filter((x) => !isWatched(x) && !dupes.has(x.id))).slice(0, MAX_ROW_ITEMS), [rawList, isWatched, dupes]);
  const listKey = useMemo(() => list.map((x) => x.id).join('|'), [list]);

  useEffect(() => {
    if (!list.length) return;
    let live = true;
    localizeSaved(list, lang).then((items) => {
      if (!live) return;
      const m: Record<string, string> = {};
      for (const x of items) m[x.id] = x.name;
      setNames(m);
      const keep = new Set(dedupeSaved(items).map((x) => x.id));
      const gone = items.filter((x) => !keep.has(x.id)).map((x) => x.id);
      if (gone.length) setDupes((prev) => (gone.every((id) => prev.has(id)) ? prev : new Set([...prev, ...gone])));
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, lang]);

  const prevLang = useRef(lang);
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const updateEdges = () => {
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
    updateEdges();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateEdges);
    ro.observe(el);
    return () => ro.disconnect();
  }, [list.length, isTv, lang]);

  const scroll = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    closeHoverPreview();
    const amount = el.clientWidth * 0.85 * dir * (rtl ? -1 : 1);
    el.scrollBy({ left: amount, behavior: 'smooth' });
  };

  const inNative = useInNativeHome();
  if (!list.length) return null;
  if (inNative) return (
    <NativeRow title={t('myList')} kind="list" count={list.length}>
      {list.map((it, i) => <MyListCard key={it.id} item={it} localizedName={names[it.id]} history={history} index={i} />)}
    </NativeRow>
  );

  return (
    <section className="row mylist-row" aria-label={t('myList')}>
      <div className="row-head">
        <h2 className="row-title">
          <a
            href="#/list"
            className="mylist-row-link"
            data-tv-skip={isTv ? '1' : undefined}
            tabIndex={isTv ? -1 : undefined}
          >
            <span>{t('myList')}</span>
            <span className="mylist-row-chev" aria-hidden="true">
              {rtl ? <IconBack /> : <IconFwd />}
            </span>
          </a>
        </h2>
      </div>
      {!isTv ? (
        <button
          type="button"
          className="row-arrow start"
          hidden={edges.start}
          tabIndex={-1}
          onClick={() => scroll(-1)}
          aria-label="previous"
        >
          {rtl ? <IconFwd /> : <IconBack />}
        </button>
      ) : null}
      <div className="row-track" ref={track} onScroll={isTv ? undefined : updateEdges}>
        {list.map((it, i) => (
          <MyListCard
            key={it.id}
            item={it}
            localizedName={names[it.id]}
            history={history}
            index={i}
          />
        ))}
      </div>
      {!isTv ? (
        <button
          type="button"
          className="row-arrow end"
          hidden={edges.end}
          tabIndex={-1}
          onClick={() => scroll(1)}
          aria-label="next"
        >
          {rtl ? <IconBack /> : <IconFwd />}
        </button>
      ) : null}
    </section>
  );
}
