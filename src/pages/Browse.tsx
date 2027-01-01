import { watchedFakeCopy } from '../lib/qualityGate';
import { peekDigitalOut, peekImdbTmdbMap } from '../api/tmdb';
import { fetchForYouRecommendations } from '../api/forYou';
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { fetchRow, recommendationsFor, localizeSaved, type RowSource } from '../api/meta';
import { getState, removeFromContinue, setSeriesAllWatched, useStore } from '../store';
import { historyEntries, historyFor } from '../lib/historyIndex';
import { spotlightLists } from '../lib/spotlight';
import { continueList, stillFollowed } from '../lib/nextUp';
import { peekAir, useNextUp } from '../lib/airStore';
import { caughtUpFromAir } from '../lib/aired';
import { genreLabel, useLang, useT, type TKey } from '../i18n';
import type { Item, Kind } from '../types';
import { Hero } from '../components/Hero';
import { Row, RowShell, rowCacheId } from '../components/Row';
import { readHero, writeHero } from '../lib/heroCache';
import { ContinueCard, useProfile } from '../components/Cards';
import { MyListRow } from '../components/MyListRow';
import { buildProfile, recommend, seedIsLiked, seedTitle, withRecommendationVotes } from '../lib/recommend';
import { imdbVotes } from '../api/ratings';
import { likesHolidayTitles } from '../lib/holiday';
import { freeFilmItems } from '../api/freeFilms';
import {
  discoverTypeLabel,
  fetchSpotlightCatalogItems,
  interleaveSpotlight,
  loadSpotlightCatalogs,
  loadSpotlightRowItems,
  resolveActiveSpotlightEntries,
  resolveSpotlightHeroLists,
  spotlightKeyStr,
  type SpotlightCatalogEntry,
} from '../components/SpotlightPicker';

export type Tab = 'home' | 'movies' | 'series' | 'anime';

type RowDef = { key: string; title: string; src: RowSource };

function rowsFor(tab: Tab, t: (k: TKey) => string, lang: 'he' | 'en'): RowDef[] {
  const g = (type: Kind, genre: string, suffix = false): RowDef => ({
    key: `${type}-${genre}`,
    title: genreLabel(genre, lang) + (suffix ? ` · ${type === 'movie' ? t('movies') : t('series')}` : ''),
    src: { kind: 'genre', type, genre },
  });
  if (tab === 'movies') return [
    { key: 'm-new', title: t('newReleases'), src: { kind: 'new', type: 'movie' } },
    { key: 'm-pop', title: t('popularMovies'), src: { kind: 'popular', type: 'movie' } },
    { key: 'm-top', title: t('topMovies'), src: { kind: 'top', type: 'movie' } },
    ...['Action', 'Comedy', 'Thriller', 'Sci-Fi', 'Drama', 'Horror', 'Romance', 'Animation', 'Crime', 'Documentary'].map((x) => g('movie', x)),
  ];
  if (tab === 'series') return [
    { key: 's-new', title: t('newReleases'), src: { kind: 'new', type: 'series' } },
    { key: 's-pop', title: t('popularSeries'), src: { kind: 'popular', type: 'series' } },
    { key: 's-top', title: t('topSeries'), src: { kind: 'top', type: 'series' } },
    ...['Crime', 'Drama', 'Comedy', 'Sci-Fi', 'Action', 'Mystery', 'Documentary', 'Animation', 'Reality-TV'].map((x) => g('series', x)),
  ];
  if (tab === 'anime') return [
    { key: 'a-series', title: t('popularAnime'), src: { kind: 'anime', type: 'series' } },
    { key: 'a-movies', title: t('animeMovies'), src: { kind: 'anime', type: 'movie' } },
  ];
  return [
    { key: 'h-tm', title: t('trendingMovies'), src: { kind: 'trending', type: 'movie' } },
    { key: 'h-ts', title: t('trendingSeries'), src: { kind: 'trending', type: 'series' } },
    { key: 'h-top', title: t('topMovies'), src: { kind: 'top', type: 'movie' } },
    { key: 'h-anime', title: t('popularAnime'), src: { kind: 'anime', type: 'series' } },
    g('movie', 'Action', true),
    g('series', 'Crime', true),
    g('movie', 'Comedy', true),
    g('series', 'Sci-Fi', true),
    { key: 'h-topS', title: t('topSeries'), src: { kind: 'top', type: 'series' } },
    g('movie', 'Animation', true),
  ];
}

function heroSource(tab: Tab): RowSource {
  if (tab === 'series') return { kind: 'trending', type: 'series' };
  if (tab === 'anime') return { kind: 'anime', type: 'series' };
  return { kind: 'trending', type: 'movie' };
}

function loadFreeFilms() {
  return localizeSaved(freeFilmItems(), getState().settings.lang);
}

export function Browse({ tab }: { tab: Tab }) {
  const t = useT();
  const lang = useLang();
  const keys = useStore((s) => s.settings.tmdbKey);
  const addons = useStore((s) => s.settings.addons);
  const spotlightOn = useStore((s) => s.settings.spotlightOn);
  const spotlightCatalogs = useStore((s) => s.settings.spotlightCatalogs);
  const spotlightRows = useStore((s) => s.settings.spotlightRows);

  const [hero, setHero] = useState<Item[] | null>(null);
  const [spotEntries, setSpotEntries] = useState<SpotlightCatalogEntry[] | null>(null);
  const [spotHeroLists, setSpotHeroLists] = useState<Item[][] | null>(null);
  const [spotFallback, setSpotFallback] = useState<Item[] | null>(null);

  const addonsKey = addons.join('|');
  const spotKey = spotlightCatalogs.map(spotlightKeyStr).join('|');
  const isHome = tab === 'home';
  const heroKey = rowCacheId('hero3:' + tab, [lang, !!keys, isHome ? spotKey : '', isHome ? addonsKey : '']) || '';
  const savedHero = useMemo(() => readHero(heroKey), [heroKey]);

  // Load chosen Spotlight catalogs for Home (used by Hero and optional Spotlight rows)
  useEffect(() => {
    if (!isHome || (!spotlightOn && !spotlightRows)) {
      setSpotEntries(null);
      return;
    }
    let live = true;
    setSpotEntries(null);
    loadSpotlightCatalogs(addons, lang)
      .then((all) => {
        if (!live) return;
        setSpotEntries(resolveActiveSpotlightEntries(spotlightCatalogs, all));
      })
      .catch(() => {
        if (live) setSpotEntries([]);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHome, spotlightOn, spotlightRows, addonsKey, spotKey, lang]);

  // Hero items: Spotlight interleaved catalogs on Home, standard trending row on other tabs
  useEffect(() => {
    let live = true;
    if (!isHome) {
      setHero(null);
      fetchRow(heroSource(tab)).then((x) => { if (live) { setHero(x); writeHero(heroKey, [x]); } }).catch(() => live && setHero([]));
      return () => { live = false; };
    }
    if (!spotlightOn) {
      setSpotHeroLists(null);
      setSpotFallback(null);
      return () => { live = false; };
    }
    if (spotEntries === null) {
      setSpotHeroLists(null);
      setSpotFallback(null);
      return () => { live = false; };
    }
    setSpotHeroLists(null);
    setSpotFallback(null);
    (async () => {
      {
        const st = getState();
        const late = <T,>(p: Promise<T>, empty: T) => Promise.race([p.catch(() => empty), new Promise<T>((r) => setTimeout(() => r(empty), 6000))]);
        const [chosen, popular, picks] = await Promise.all([
          Promise.all(spotEntries.map((e) => fetchSpotlightCatalogItems(e, lang))),
          late(fetchRow(heroSource('home')), [] as Item[]),
          st.settings.tmdbKey ? late(fetchForYouRecommendations({ type: 'all', limit: 24 }).then((r) => r.items), [] as Item[]) : [],
        ]);
        if (!live) return;
        const seen = (it: Item) => !!historyFor(st.history, it) || st.ratings[it.id] === -1;
        const rawLists = spotlightLists({ chosen, popular, picks, skip: seen });
        const resolvedLists = await resolveSpotlightHeroLists(rawLists, addons);
        if (!live) return;
        if (interleaveSpotlight(resolvedLists).length > 0) {
          setSpotHeroLists(resolvedLists);
          writeHero(heroKey, resolvedLists);
          return;
        }
      }
      const fb = await fetchRow(heroSource('home')).catch(() => [] as Item[]);
      if (live) setSpotFallback(fb);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isHome, spotlightOn, spotEntries, lang, keys, addonsKey]);

  const rows = useMemo(() => rowsFor(tab, t, lang), [tab, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const showHero = !isHome || spotlightOn;

  return (
    <div className={`page${showHero && document.documentElement.classList.contains('tv') ? ' tv-pinned-hero' : ''}`}>
      {showHero ? (
        isHome ? (
          savedHero?.keep ? <Hero catalogs={savedHero.lists} />
            : spotFallback ? <Hero items={spotFallback} /> : <Hero catalogs={spotHeroLists || savedHero?.lists || null} />
        ) : (
          <Hero items={savedHero?.keep ? savedHero.lists[0] : hero || savedHero?.lists[0] || null} />
        )
      ) : null}
      <div className={`rows browse-rows${showHero ? '' : ' flat spotlight-off-rows'}`}>
        <ContinueRow tab={tab} />
        {isHome ? <MyListRow /> : null}
        <ForYouRow tab={tab} />
        <BecauseRow tab={tab} />
        {isHome && spotlightRows && spotEntries?.map((entry) => (
          <Row
            key={'spot:' + entry.keyStr + '|' + lang}
            title={`${entry.catalog.label} · ${discoverTypeLabel(entry.discoverType, lang)}`}
            sub={entry.catalog.source === 'addon' ? entry.addonName : undefined}
            load={() => loadSpotlightRowItems(entry, lang, addons)}
            deps={[entry.keyStr, lang, addonsKey]}
          />
        ))}
        {rows.map((r) => (
          <Row key={r.key + lang + keys} title={r.title} load={() => fetchRow(r.src)} deps={[lang, keys]} />
        ))}
      </div>
    </div>
  );
}

function tabFilter(tab: Tab) {
  return (it: Item) => tab === 'home' || (tab === 'movies' && it.type === 'movie' && !it.anime) || (tab === 'series' && it.type === 'series' && !it.anime) || (tab === 'anime' && !!it.anime);
}

function ContinueRow({ tab }: { tab: Tab }) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const history = useStore((s) => s.history);
  const entries = useMemo(() => historyEntries(history), [history]); // a title saved under two ids counts once
  // series: what comes after the last episode watched (the row used to lose a series the moment its last aired episode ended)
  const followed = useMemo(() => entries.filter((h) => stillFollowed(h) && tabFilter(tab)(h.item)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 40), [entries, tab]);
  const next = useNextUp(followed, lang, tmdbKey);
  useEffect(() => {
    for (const h of followed) { const n = next.get(h.item.id); if (n) setSeriesAllWatched(h.item, caughtUpFromAir(h, n, peekAir(h.item.id))); }
  }, [followed, next]);
  const list = useMemo(() => continueList(entries.filter((h) => tabFilter(tab)(h.item)), next).filter((c) => !watchedFakeCopy(c.entry, !!(c.entry.item.tmdbId && peekDigitalOut(c.entry.item.tmdbId)))).slice(0, 20), [entries, next, tab]);
  const [localized, setLocalized] = useState<{ lang: string; items: Record<string, Item> }>({ lang: '', items: {} });
  useEffect(() => {
    let live = true;
    localizeSaved(list.map((c) => c.entry.item), lang).then((items) => {
      if (!live) return;
      const m: Record<string, Item> = {};
      items.forEach((x) => (m[x.id] = x));
      setLocalized({ lang, items: m });
    });
    return () => { live = false; };
  }, [list, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list.length) return null;
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const cards = list.map(({ entry: h, next: up }, i) => (
    <ContinueCard key={h.item.id} entry={{ ...h, item: localized.lang === lang ? localized.items[h.item.id] || h.item : h.item }} index={i} next={up} onRemove={() => removeFromContinue(h.item.id)} />
  ));
  return (
    <RowShell title={t('continueWatching')} count={list.length} kind="wide">
      {isTv ? cards : <AnimatePresence>{cards}</AnimatePresence>}
    </RowShell>
  );
}

async function recommendationPool(items: Item[]) {
  const ids = items.map((it) => it.imdbId || it.id).filter((id) => /^tt\d+$/.test(id));
  const votes = await imdbVotes(ids).catch(() => new Map<string, number>());
  return withRecommendationVotes(items, votes);
}

function ForYouRow({ tab }: { tab: Tab }) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const profile = useProfile();
  if (profile.signals < 2) return null;
  const forYouType = tab === 'home' ? 'all' : tab === 'movies' ? 'movie' : tab === 'series' ? 'series' : 'anime';
  const load = async () => (await fetchForYouRecommendations({ type: forYouType, limit: 24 })).items;
  return <Row title={t('forYou')} load={load} deps={[lang, tmdbKey, profile.signals, tab, 'v2']} />;
}

function BecauseRow({ tab }: { tab: Tab }) {
  const t = useT();
  const lang = useLang();
  const profile = useProfile();
  const seed = useMemo(() => seedTitle(getState(), tabFilter(tab)), [profile, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!seed) return null;
  const load = async () => {
    const items = await recommendationsFor(seed);
    const fullProfile = buildProfile(getState(), peekImdbTmdbMap());
    return recommend(fullProfile, await recommendationPool(items.filter(tabFilter(tab))), 24, {
      noHoliday: !likesHolidayTitles(getState()),
      isDigitalOut: (it) => Boolean(it.tmdbId && peekDigitalOut(it.tmdbId)),
    });
  };
  return <SeedRow seed={seed} lang={lang} title={seedIsLiked(getState(), seed) ? t('becauseYouLiked') : t('becauseYouWatched')} load={load} />;
}

function SeedRow({ seed, lang, title, load }: { seed: Item; lang: 'he' | 'en'; title: string; load: () => Promise<Item[]> }) {
  const [name, setName] = useState(seed.name);
  useEffect(() => { let live = true; localizeSaved([seed], lang).then(([x]) => { if (live) setName(x.name); }); return () => { live = false; }; }, [seed.id, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Row title={`${title} ${name}`} load={load} deps={[seed.id, lang]} />;
}
