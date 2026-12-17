import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { genreLabel, useLang, useT } from '../../i18n';
import { navigate, titleHref } from '../../router';
import { getState, useStore } from '../../store';
import type { Kind } from '../../types';
import { PosterCard } from '../Cards';
import { IconAlert, IconFilm, IconStack } from '../Icons';
import { Img } from '../ui';
import { CollectionModal } from './CollectionModal';
import { DiscoverPill, type PillOption } from './DiscoverPill';
import { FilterPanel } from './FilterPanel';
import {
  BASE_DISCOVER_TYPES,
  DISCOVER_TYPES,
  catalogsForType,
  fetchDiscoverPage,
  isNativeTitleId,
  loadAddonCatalogs,
  loadDiscoverSelection,
  resolveDiscoverItemTarget,
  resolveGenreForCatalog,
  resolveYearForCatalog,
  saveDiscoverSelection,
  type DiscoverCatalog,
  type DiscoverItem,
  type DiscoverSelection,
  type DiscoverType,
} from './catalogs';
import './discover.css';

type OpenMenu = 'type' | 'catalog' | 'genre' | 'filters' | null;

function SkeletonCards({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card" aria-hidden="true">
          <div className="skel" style={{ aspectRatio: '2/3' }} />
          <div className="skel" style={{ height: 13, marginTop: 10, width: '74%', borderRadius: 6 }} />
          <div className="skel" style={{ height: 10, marginTop: 6, width: '34%', borderRadius: 5 }} />
        </div>
      ))}
    </>
  );
}

function CollectionCard({ item, index, onOpen }: { item: DiscoverItem; index: number; onOpen: (col: DiscoverItem) => void }) {
  const lang = useLang();
  const ref = useRef<HTMLDivElement>(null);

  const onMove = (e: MouseEvent) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    el.style.transform = `rotateY(${(x - 0.5) * 10}deg) rotateX(${(0.5 - y) * 10}deg) scale(1.06)`;
    el.style.setProperty('--mx', `${x * 100}%`);
    el.style.setProperty('--my', `${y * 100}%`);
  };
  const onLeave = () => {
    const el = ref.current;
    if (el) el.style.transform = '';
  };

  return (
    <motion.button
      type="button"
      className="card discover-col-card"
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay: Math.min(index, 10) * 0.04, ease: [0.22, 1, 0.36, 1] }}
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      onClick={() => onOpen(item)}
    >
      <div className="card-inner" ref={ref} style={{ transition: 'transform 0.35s cubic-bezier(0.22,1,0.36,1), box-shadow 0.35s' }}>
        <Img src={item.poster} alt={item.name} loading="lazy" fallback={<div className="card-fallback">{item.name}</div>} />
        <div className="card-shine" />
        <span className="discover-col-pill">
          <IconStack />
          <span>{lang === 'he' ? 'אוסף' : 'Collection'}</span>
        </span>
        {item.imdbRating ? (
          <div className="card-ratings">
            <span className="cr"><span className="imdb">IMDb</span>{item.imdbRating.toFixed(1)}</span>
          </div>
        ) : null}
      </div>
      <div className="card-label" dir="auto">{item.name}</div>
      {item.year ? <div className="card-year">{item.year}</div> : null}
    </motion.button>
  );
}

/**
 * Wraps PosterCard for items whose ID isn't directly supported by Detail.tsx (e.g. kitsu:...).
 * Prefetches the IMDb/TMDB target on hover/focus via the addon's /meta resource and intercepts clicks if needed.
 */
function ResolvablePosterCard({
  item,
  index,
  addons,
}: {
  item: DiscoverItem;
  index: number;
  addons: string[];
}) {
  const [resolved, setResolved] = useState<{ type: Kind; id: string } | null>(null);
  const [resolving, setResolving] = useState(false);
  const mountedRef = useRef(true);
  const prefetchedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const prefetch = () => {
    if (resolved || prefetchedRef.current) return;
    prefetchedRef.current = true;
    resolveDiscoverItemTarget(item, addons).then((hit) => {
      if (mountedRef.current && hit) setResolved(hit);
    });
  };

  const onClickCapture = async (e: MouseEvent) => {
    if (resolved) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (resolving) return;
    setResolving(true);
    const hit = await resolveDiscoverItemTarget(item, addons);
    if (!mountedRef.current) return;
    setResolving(false);
    if (hit) {
      setResolved(hit);
      navigate(titleHref(hit.type, hit.id));
    } else if (item.name) {
      navigate(`/search?q=${encodeURIComponent(item.name)}`);
    }
  };

  const displayItem = resolved
    ? {
        ...item,
        id: resolved.id,
        type: resolved.type,
        imdbId: resolved.id.startsWith('tt') ? resolved.id : item.imdbId,
      }
    : item;

  return (
    <div
      className={`discover-card-wrap ${resolving ? 'resolving' : ''}`}
      onMouseEnter={prefetch}
      onFocus={prefetch}
      onClickCapture={onClickCapture}
    >
      <PosterCard item={displayItem} index={index} />
    </div>
  );
}


// ---------- device cache: the grid opens instantly with what was shown last time, then refreshes ----------
const ADDON_CATS_KEY = 'ac-discover-addon-cats';
let sessionGrid: { pageId: string; items: DiscoverItem[]; cursor: number; hasMore: boolean; at: number } | null = null;
const PAGE_CACHE_KEY = 'ac-discover-pages-v2'; // v2: English names/posters for add-on items, no local hits
type CachedPage = { at: number; items: DiscoverItem[]; nextCursor: number; hasMore: boolean };
function readJson<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) || 'null') as T | null; } catch { return null; }
}
function writeJson(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* full or blocked: just no cache */ }
}
function readAddonCats(id: string): Record<DiscoverType, DiscoverCatalog[]> | null {
  const c = readJson<{ id: string; cats: Record<DiscoverType, DiscoverCatalog[]> }>(ADDON_CATS_KEY);
  return c && c.id === id ? c.cats : null;
}
function readPage(id: string): CachedPage | null {
  const all = readJson<Record<string, CachedPage>>(PAGE_CACHE_KEY) || {};
  const p = all[id];
  return p && Date.now() - p.at < 3 * 86400_000 && p.items?.length ? p : null;
}
function writePage(id: string, page: Omit<CachedPage, 'at'>) {
  const all = readJson<Record<string, CachedPage>>(PAGE_CACHE_KEY) || {};
  all[id] = { ...page, items: page.items.slice(0, 48), at: Date.now() };
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 12);
  writeJson(PAGE_CACHE_KEY, Object.fromEntries(keep));
}

export function DiscoverView() {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const addons = useStore((s) => s.settings.addons);
  const historyCount = useStore((s) => Object.keys(s.history).length);
  const ratingsCount = useStore((s) => Object.keys(s.ratings).length);

  const [sel, setSel] = useState<DiscoverSelection>(() => loadDiscoverSelection());
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [openCollection, setOpenCollection] = useState<DiscoverItem | null>(null);
  const addonsCacheId = `${lang}|${addons.join('|')}`;
  const [addonCatalogs, setAddonCatalogs] = useState<Record<DiscoverType, DiscoverCatalog[]>>(() => readAddonCats(addonsCacheId) || {
    movie: [], series: [], anime: [], collections: [],
  });
  // with the add-on catalogs remembered from last time the grid does not wait for every add-on to answer
  const [addonsReady, setAddonsReady] = useState(() => addons.length === 0 || !!readAddonCats(addonsCacheId));

  const [items, setItems] = useState<DiscoverItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const cursorRef = useRef(0);
  const pageIdRef = useRef('');
  const reqIdRef = useRef(0);
  const seenRef = useRef(new Set<string>());
  const loadingMoreRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Persist user choices
  useEffect(() => {
    saveDiscoverSelection(sel);
  }, [sel]);

  // Discover catalogs from installed Stremio addons
  const addonsKey = addons.join('|');
  useEffect(() => {
    let live = true;
    if (!addons.length) {
      setAddonCatalogs({ movie: [], series: [], anime: [], collections: [] });
      setAddonsReady(true);
      return;
    }
    const cached = readAddonCats(addonsCacheId);
    if (cached) { setAddonCatalogs(cached); setAddonsReady(true); } else setAddonsReady(false);
    loadAddonCatalogs(addons, lang)
      .then((res) => {
        if (!live) return;
        const same = cached && JSON.stringify(cached) === JSON.stringify(res);
        if (Object.values(res).some((l) => l.length)) writeJson(ADDON_CATS_KEY, { id: addonsCacheId, cats: res });
        if (!same) setAddonCatalogs(res);
        setAddonsReady(true);
      })
      .catch(() => { if (live) { setAddonCatalogs({ movie: [], series: [], anime: [], collections: [] }); setAddonsReady(true); } });
    return () => { live = false; };
  }, [addonsKey, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  // Type pill = the types installed addons declare catalogs for, in order (movie, series, anime, collections).
  // Falls back to built-in types only when no addon declares any Discover catalog.
  const availableTypes: DiscoverType[] = useMemo(() => {
    const addonTypes = DISCOVER_TYPES.filter((tp) => (addonCatalogs[tp] || []).length > 0);
    return addonTypes.length > 0 ? addonTypes : BASE_DISCOVER_TYPES;
  }, [addonCatalogs]);

  const effectiveType: DiscoverType = availableTypes.includes(sel.type) ? sel.type : availableTypes[0];

  // Catalogs for the active type: strictly addon catalogs in manifest order when any exist, else built-in fallback
  const catalogs = useMemo(() => {
    if (!addonsReady) return [];
    return catalogsForType(effectiveType, addonCatalogs, lang);
  }, [addonsReady, effectiveType, addonCatalogs, lang]);

  // Resolve active catalog (first in manifest order if saved selection doesn't exist)
  const activeCatalog = useMemo(() => {
    if (!addonsReady || !catalogs.length) return null;
    return catalogs.find((c) => c.id === sel.catalog) || catalogs[0] || null;
  }, [addonsReady, catalogs, sel.catalog]);

  const effectiveGenre = useMemo(
    () => resolveGenreForCatalog(activeCatalog, sel.genre),
    [activeCatalog, sel.genre],
  );
  const effectiveYear = useMemo(
    () => resolveYearForCatalog(activeCatalog, sel.year),
    [activeCatalog, sel.year],
  );

  // Reconcile persisted selection whenever available types/catalogs/extras change
  useEffect(() => {
    if (!addonsReady || !activeCatalog) return;
    if (
      sel.type !== effectiveType
      || sel.catalog !== activeCatalog.id
      || sel.genre !== effectiveGenre
      || sel.year !== effectiveYear
    ) {
      setSel({
        type: effectiveType,
        catalog: activeCatalog.id,
        genre: effectiveGenre,
        year: effectiveYear,
      });
    }
  }, [addonsReady, activeCatalog, effectiveType, effectiveGenre, effectiveYear, sel.type, sel.catalog, sel.genre, sel.year]);

  // Close filter panel if switching to a catalog without a year extra
  useEffect(() => {
    if (openMenu === 'filters' && !activeCatalog?.supportsYear) {
      setOpenMenu(null);
    }
  }, [openMenu, activeCatalog?.supportsYear]);

  const typeLabel = useCallback((tp: DiscoverType) => {
    if (tp === 'movie') return t('movies');
    if (tp === 'series') return t('series');
    if (tp === 'anime') return t('anime');
    return t('discoverCollections');
  }, [t]);

  const typeOptions: PillOption[] = useMemo(
    () => availableTypes.map((tp) => ({ value: tp, label: typeLabel(tp) })),
    [availableTypes, typeLabel],
  );

  // Catalog pill options in exact manifest order, no group headers
  const catalogOptions: PillOption[] = useMemo(() => {
    const addonSources = new Set(
      catalogs.filter((c) => c.source === 'addon' && c.sourceLabel).map((c) => c.sourceLabel),
    );
    const showSub = addonSources.size > 1;
    return catalogs.map((c) => ({
      value: c.id,
      label: c.label,
      sub: showSub ? c.sourceLabel : undefined,
    }));
  }, [catalogs]);

  // Genre pill options in addon order; hide "All genres" when genre is required
  const genreOptions: PillOption[] = useMemo(() => {
    const list = activeCatalog?.genres || [];
    const mapped = list.map((g) => ({ value: g, label: genreLabel(g, lang) }));
    return activeCatalog?.genreRequired ? mapped : [{ value: '', label: t('discoverAllGenres') }, ...mapped];
  }, [activeCatalog, lang, t]);

  const handleTypeChange = (nextType: string) => {
    const tp = nextType as DiscoverType;
    const nextCats = catalogsForType(tp, addonCatalogs, lang);
    const matchingByCatId = activeCatalog?.catalogId
      ? nextCats.find((c) => c.catalogId === activeCatalog.catalogId)
      : undefined;
    const nextCatObj = matchingByCatId || nextCats[0] || null;
    setSel({
      type: tp,
      catalog: nextCatObj?.id || '',
      genre: resolveGenreForCatalog(nextCatObj, sel.genre),
      year: resolveYearForCatalog(nextCatObj, sel.year),
    });
  };

  const handleCatalogChange = (nextCatId: string) => {
    const nextCat = catalogs.find((c) => c.id === nextCatId) || null;
    setSel((s) => ({
      ...s,
      catalog: nextCatId,
      genre: resolveGenreForCatalog(nextCat, s.genre),
      year: resolveYearForCatalog(nextCat, s.year),
    }));
  };

  const resetFilters = () => {
    setSel((s) => ({
      ...s,
      genre: activeCatalog?.genreRequired ? (activeCatalog.genres[0] || '') : '',
      year: activeCatalog?.yearRequired ? (activeCatalog.years[0] || '') : '',
    }));
  };

  // Profile signal dependency only triggers reload on built-in "Top Picks for You"
  const forYouKey = activeCatalog?.builtinKind === 'forYou' ? `${historyCount}:${ratingsCount}` : '';
  const selectionSynced = Boolean(
    addonsReady
    && activeCatalog
    && sel.type === effectiveType
    && sel.catalog === activeCatalog.id
    && sel.genre === effectiveGenre
    && sel.year === effectiveYear,
  );

  // Load page 1 whenever reconciled selection or data settings change
  useEffect(() => {
    if (!selectionSynced || !activeCatalog) return;
    const myReq = ++reqIdRef.current;
    cursorRef.current = 0;
    seenRef.current = new Set();
    loadingMoreRef.current = false;
    const pageId = `${getState().activeProfile}|${lang}|${sel.type}|${activeCatalog.id}|${sel.genre}|${sel.year}|${forYouKey}`;
    pageIdRef.current = pageId;
    // coming back to the same grid in this session (e.g. Back from a title): every poster that was
    // loaded, as it was, so the scroll position returns to the same spot; no reload
    const mem = sessionGrid;
    if (mem && mem.pageId === pageId && Date.now() - mem.at < 30 * 60_000 && mem.items.length) {
      seenRef.current = new Set(mem.items.map((it) => it.id));
      cursorRef.current = mem.cursor;
      setItems(mem.items);
      setLoading(false);
      setLoadingMore(false);
      setHasMore(mem.hasMore);
      setError(false);
      return;
    }
    const cachedPage = readPage(pageId);
    // last time's posters right away; the fresh list replaces them when it arrives
    setItems(cachedPage ? cachedPage.items : []);
    setLoading(!cachedPage);
    // no infinite-scroll page while the fresh first page is still on its way
    loadingMoreRef.current = !!cachedPage;
    setLoadingMore(false);
    setHasMore(true);
    setError(false);

    (async () => {
      try {
        const res = await fetchDiscoverPage({
          type: sel.type,
          catalog: activeCatalog,
          genre: sel.genre,
          year: sel.year,
          cursor: 0,
        });
        if (reqIdRef.current !== myReq) return;
        const fresh: DiscoverItem[] = [];
        for (const it of res.items) {
          if (!seenRef.current.has(it.id)) {
            seenRef.current.add(it.id);
            fresh.push(it);
          }
        }
        cursorRef.current = res.nextCursor;
        setItems(fresh);
        setHasMore(res.hasMore && fresh.length > 0);
        setLoading(false);
        loadingMoreRef.current = false;
        if (fresh.length) writePage(pageId, { items: fresh, nextCursor: res.nextCursor, hasMore: res.hasMore });
      } catch {
        if (reqIdRef.current !== myReq) return;
        loadingMoreRef.current = false;
        if (cachedPage) { setLoading(false); setHasMore(false); return; }
        setError(true);
        setHasMore(false);
        setLoading(false);
      }
    })();
  }, [selectionSynced, sel.type, activeCatalog, sel.genre, sel.year, lang, tmdbKey, forYouKey, retryTick]);

  // keep this grid (all loaded pages) in memory for the session, for Back
  useEffect(() => {
    if (loading || !items.length || !pageIdRef.current) return;
    sessionGrid = { pageId: pageIdRef.current, items, cursor: cursorRef.current, hasMore, at: Date.now() };
  }, [items, hasMore, loading]);

  // Load subsequent pages on infinite scroll
  const loadNext = useCallback(async () => {
    if (!selectionSynced || !activeCatalog || loading || loadingMoreRef.current || !hasMore || error) return;
    const myReq = reqIdRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const res = await fetchDiscoverPage({
        type: sel.type,
        catalog: activeCatalog,
        genre: sel.genre,
        year: sel.year,
        cursor: cursorRef.current,
      });
      if (reqIdRef.current !== myReq) return;
      const fresh: DiscoverItem[] = [];
      for (const it of res.items) {
        if (!seenRef.current.has(it.id)) {
          seenRef.current.add(it.id);
          fresh.push(it);
        }
      }
      cursorRef.current = res.nextCursor;
      if (fresh.length) {
        setItems((prev) => [...prev, ...fresh]);
      }
      setHasMore(res.hasMore && fresh.length > 0);
    } catch {
      if (reqIdRef.current === myReq) setHasMore(false);
    } finally {
      if (reqIdRef.current === myReq) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [selectionSynced, activeCatalog, loading, hasMore, error, sel.type, sel.genre, sel.year]);

  // Observe sentinel near bottom of the grid
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || loading || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadNext();
      },
      { rootMargin: '420px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loadNext, loading, hasMore, items.length]);

  const showGenrePill = Boolean(activeCatalog?.supportsGenre && activeCatalog.genres.length > 0);
  const showYearFilter = Boolean(activeCatalog?.supportsYear && activeCatalog.years.length > 0);
  const activeGenreLabel = effectiveGenre ? genreLabel(effectiveGenre, lang) : t('discoverGenre');
  const hasClearableFilter = Boolean(
    (effectiveGenre && !activeCatalog?.genreRequired)
    || (effectiveYear && !activeCatalog?.yearRequired),
  );
  const hasTmdbKey = Boolean(tmdbKey);

  return (
    <section className="discover" aria-label={t('discoverCatalog')}>
      <div className="discover-bar">
        <div className="discover-pills">
          <DiscoverPill
            ariaLabel={t('discoverType')}
            displayValue={typeLabel(effectiveType)}
            value={effectiveType}
            options={typeOptions}
            open={openMenu === 'type'}
            onOpenChange={(o) => setOpenMenu(o ? 'type' : null)}
            onChange={handleTypeChange}
            disabled={!addonsReady}
          />
          <DiscoverPill
            ariaLabel={t('discoverCatalog')}
            displayValue={activeCatalog ? activeCatalog.label : t('loading')}
            value={activeCatalog?.id || sel.catalog}
            options={catalogOptions}
            open={openMenu === 'catalog'}
            onOpenChange={(o) => setOpenMenu(o ? 'catalog' : null)}
            onChange={handleCatalogChange}
            disabled={!catalogOptions.length}
          />
          {showGenrePill ? (
            <DiscoverPill
              ariaLabel={t('discoverGenre')}
              displayValue={activeGenreLabel}
              value={effectiveGenre}
              options={genreOptions}
              open={openMenu === 'genre'}
              onOpenChange={(o) => setOpenMenu(o ? 'genre' : null)}
              onChange={(g) => setSel((s) => ({ ...s, genre: g }))}
              highlighted={Boolean(effectiveGenre) && !activeCatalog?.genreRequired}
            />
          ) : null}
        </div>

        {showYearFilter && activeCatalog ? (
          <FilterPanel
            year={effectiveYear}
            years={activeCatalog.years}
            yearRequired={activeCatalog.yearRequired}
            onYearChange={(year) => setSel((s) => ({ ...s, year }))}
            open={openMenu === 'filters'}
            onOpenChange={(o) => setOpenMenu(o ? 'filters' : null)}
          />
        ) : null}
      </div>

      {loading ? (
        <div className="discover-grid">
          <SkeletonCards count={14} />
        </div>
      ) : error ? (
        <div className="empty">
          <IconAlert />
          <h4>{t('error')}</h4>
          <button
            type="button"
            className="btn btn-glass btn-sm"
            style={{ marginTop: 14 }}
            onClick={() => setRetryTick((n) => n + 1)}
          >
            {t('retry')}
          </button>
        </div>
      ) : !items.length ? (
        <div className="empty">
          <IconFilm />
          <h4>{t('discoverEmpty')}</h4>
          {hasClearableFilter ? (
            <button
              type="button"
              className="btn btn-glass btn-sm"
              style={{ marginTop: 14 }}
              onClick={resetFilters}
            >
              {t('discoverClearFilters')}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="discover-grid">
            {items.map((it, i) => (
              it.isCollection ? (
                <CollectionCard key={it.id} item={it} index={i < 20 ? i : 0} onOpen={setOpenCollection} />
              ) : isNativeTitleId(it.id, hasTmdbKey) ? (
                <PosterCard key={it.id} item={it} index={i < 20 ? i : 0} />
              ) : (
                <ResolvablePosterCard key={it.id} item={it} index={i < 20 ? i : 0} addons={addons} />
              )
            ))}
            {loadingMore ? <SkeletonCards count={7} /> : null}
          </div>
          {hasMore ? <div ref={sentinelRef} className="discover-sentinel" aria-hidden="true" /> : null}
        </>
      )}

      <AnimatePresence>
        {openCollection ? (
          <CollectionModal
            key={openCollection.id}
            collection={openCollection}
            onClose={() => setOpenCollection(null)}
          />
        ) : null}
      </AnimatePresence>
    </section>
  );
}
