import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BASE_DISCOVER_TYPES,
  builtinCatalogsFor,
  fetchDiscoverPage,
  isNativeTitleId,
  loadAddonCatalogs,
  resolveDiscoverItemTarget,
  type DiscoverCatalog,
  type DiscoverItem,
  type DiscoverType,
} from './discover/catalogs';
import { withTimeout } from '../api/http';
import { selectDisplayLogo } from '../api/tmdb';
import { tFor, useLang, useT } from '../i18n';
import { getState, useStore } from '../store';
import type { Item, Lang, SpotlightCatalogKey } from '../types';
import { useNameInLang } from './Cards';
import { IconPlus, IconPuzzle, IconSearch, IconX } from './Icons';
import { Img } from './ui';
import './spotlight.css';

export const MAX_SPOTLIGHT_CATALOGS = 3;
export const SPOTLIGHT_PER_CATALOG = 2;
export const SPOTLIGHT_MAX_ITEMS = 6;

export interface SpotlightCatalogEntry {
  key: SpotlightCatalogKey;
  keyStr: string;
  discoverType: DiscoverType;
  catalog: DiscoverCatalog;
  addonName: string;
}

export interface SpotlightSlide {
  item: Item;
  catalogIndex: number;
}

export function spotlightKeyStr(k: SpotlightCatalogKey): string {
  return `${k.addonUrl}\0${k.type}\0${k.id}`;
}

export function sameSpotlightKey(a: SpotlightCatalogKey, b: SpotlightCatalogKey): boolean {
  return a.addonUrl === b.addonUrl && a.type === b.type && a.id === b.id;
}

export function discoverTypeLabel(type: DiscoverType, lang: Lang): string {
  if (type === 'movie') return tFor(lang, 'movies');
  if (type === 'series') return tFor(lang, 'series');
  if (type === 'anime') return tFor(lang, 'anime');
  return tFor(lang, 'discoverCollections');
}

/**
 * Lists all selectable Spotlight catalogs (reusing Discover's loadAddonCatalogs).
 * Keeps installed-addon order and falls back to built-ins only when no addon declares catalogs.
 */
export async function loadSpotlightCatalogs(addons: string[], lang: Lang): Promise<SpotlightCatalogEntry[]> {
  const byType = await loadAddonCatalogs(addons, lang);
  const addonItems: { addonIdx: number; entry: SpotlightCatalogEntry }[] = [];

  for (const dtype of BASE_DISCOVER_TYPES) {
    for (const cat of byType[dtype] || []) {
      if (cat.isCollection || !cat.addonUrl || !cat.rawType || !cat.catalogId) continue;
      const key: SpotlightCatalogKey = {
        addonUrl: cat.addonUrl,
        type: cat.rawType,
        id: cat.catalogId,
      };
      const idx = addons.indexOf(cat.addonUrl);
      addonItems.push({
        addonIdx: idx >= 0 ? idx : 9999,
        entry: {
          key,
          keyStr: spotlightKeyStr(key),
          discoverType: dtype,
          catalog: cat,
          addonName: cat.sourceLabel || cat.addonUrl.replace(/^https?:\/\//, '').split('/')[0],
        },
      });
    }
  }

  if (addonItems.length > 0) {
    addonItems.sort((a, b) => a.addonIdx - b.addonIdx);
    return addonItems.map((x) => x.entry);
  }

  // Fallback to built-in catalogs when no addon declares catalogs
  const fallbackLabel = tFor(lang, 'discoverBuiltIn');
  const builtins: SpotlightCatalogEntry[] = [];
  for (const dtype of BASE_DISCOVER_TYPES) {
    for (const cat of builtinCatalogsFor(dtype, lang)) {
      const key: SpotlightCatalogKey = { addonUrl: 'builtin', type: dtype, id: cat.id };
      builtins.push({
        key,
        keyStr: spotlightKeyStr(key),
        discoverType: dtype,
        catalog: cat,
        addonName: fallbackLabel,
      });
    }
  }
  return builtins;
}

function scorePopularCatalog(e: SpotlightCatalogEntry): number {
  if (e.catalog.builtinKind === 'popular') return 100;
  const label = e.catalog.label.trim().toLowerCase();
  const id = (e.catalog.catalogId || e.catalog.id).trim().toLowerCase();
  const isRated = /rated|imdbtop|מדורג/.test(label) || /imdbtop|rating/.test(id);
  if (!isRated && (label === 'popular' || label === 'פופולרי' || id === 'top' || id === 'popular' || /(?:^|[-_.])popular$/.test(id))) {
    return 100;
  }
  if (!isRated && (/popular|פופולרי|trending|חם/.test(label) || /popular|trending/.test(id))) {
    return 70;
  }
  if (/for you|watchly|מומלץ/.test(label) || /watchly|foryou/.test(id)) return 5;
  return 10;
}

function scoreTopRatedCatalog(e: SpotlightCatalogEntry): number {
  if (e.catalog.builtinKind === 'top') return 100;
  const label = e.catalog.label.trim().toLowerCase();
  const id = (e.catalog.catalogId || e.catalog.id).trim().toLowerCase();
  if (
    label === 'top rated'
    || label === 'הכי מדורג'
    || label === 'top rated of all time'
    || label === 'הכי מדורג בכל הזמנים'
    || /top[-_.]?rat|imdbtop|rating/.test(id)
  ) {
    return 100;
  }
  if (/rated|מדורג/.test(label) || /(?:^|[-_.])top$/.test(id)) return 80;
  if (/popular|פופולרי|trending|חם/.test(label)) return 40;
  return 10;
}

function pickBest(entries: SpotlightCatalogEntry[], score: (e: SpotlightCatalogEntry) => number): SpotlightCatalogEntry | undefined {
  let best: SpotlightCatalogEntry | undefined;
  let bestScore = -1;
  for (const e of entries) {
    const s = score(e);
    if (s > bestScore) {
      bestScore = s;
      best = e;
    }
  }
  return best;
}

/** Default selection: Popular Movie + Popular Series (+ Top Rated Anime). */
export function defaultSpotlightKeys(entries: SpotlightCatalogEntry[]): SpotlightCatalogKey[] {
  const movies = entries.filter((e) => e.discoverType === 'movie');
  const series = entries.filter((e) => e.discoverType === 'series');
  const anime = entries.filter((e) => e.discoverType === 'anime');

  const picked: SpotlightCatalogEntry[] = [];
  const m = pickBest(movies, scorePopularCatalog);
  const s = pickBest(series, scorePopularCatalog);
  const a = pickBest(anime, scoreTopRatedCatalog);
  if (m) picked.push(m);
  if (s) picked.push(s);
  if (a) picked.push(a);

  if (!picked.length) return entries.slice(0, MAX_SPOTLIGHT_CATALOGS).map((e) => e.key);
  return picked.slice(0, MAX_SPOTLIGHT_CATALOGS).map((e) => e.key);
}

export function resolveActiveSpotlightEntries(
  savedKeys: SpotlightCatalogKey[],
  allEntries: SpotlightCatalogEntry[],
): SpotlightCatalogEntry[] {
  if (!allEntries.length) return [];
  const byKey = new Map(allEntries.map((e) => [e.keyStr, e]));

  if (savedKeys && savedKeys.length > 0) {
    const matched: SpotlightCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const k of savedKeys) {
      const ks = spotlightKeyStr(k);
      if (seen.has(ks)) continue;
      const hit = byKey.get(ks);
      if (hit) {
        seen.add(ks);
        matched.push(hit);
      }
      if (matched.length >= MAX_SPOTLIGHT_CATALOGS) break;
    }
    if (matched.length > 0) return matched;
  }

  return defaultSpotlightKeys(allEntries)
    .map((k) => byKey.get(spotlightKeyStr(k)))
    .filter((e): e is SpotlightCatalogEntry => Boolean(e))
    .slice(0, MAX_SPOTLIGHT_CATALOGS);
}

// Shared in-memory cache around Discover's fetchDiscoverPage (reused across Settings, Picker, Hero, Browse)
const catalogPageCache = new Map<string, Promise<DiscoverItem[]>>();

export function fetchSpotlightCatalogItems(entry: SpotlightCatalogEntry, lang: Lang): Promise<DiscoverItem[]> {
  const k = `${lang}|${entry.keyStr}`;
  const cached = catalogPageCache.get(k);
  if (cached) return cached;
  const p = fetchDiscoverPage({
    type: entry.discoverType,
    catalog: entry.catalog,
    genre: '',
    year: '',
    cursor: 0,
  })
    .then((res) => res.items || [])
    .catch(() => {
      catalogPageCache.delete(k);
      return [] as DiscoverItem[];
    });
  catalogPageCache.set(k, p);
  return p;
}

/** Takes turns between chosen catalogs: 2 titles each, max 6 total, only titles with a backdrop. */
export function interleaveSpotlightSlides(
  lists: Item[][],
  perCatalog = SPOTLIGHT_PER_CATALOG,
  maxTotal = SPOTLIGHT_MAX_ITEMS,
): SpotlightSlide[] {
  const withBg = lists.map((items) => items.filter((x) => Boolean(x.background)));
  const cursors = withBg.map(() => 0);
  const seen = new Set<string>();
  const out: SpotlightSlide[] = [];

  for (let round = 0; round < perCatalog && out.length < maxTotal; round++) {
    for (let c = 0; c < withBg.length && out.length < maxTotal; c++) {
      const arr = withBg[c];
      while (cursors[c] < arr.length) {
        const cand = arr[cursors[c]++];
        const id = cand.imdbId || cand.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ item: cand, catalogIndex: c });
        break;
      }
    }
  }
  return out;
}

export function interleaveSpotlight(
  lists: Item[][],
  perCatalog = SPOTLIGHT_PER_CATALOG,
  maxTotal = SPOTLIGHT_MAX_ITEMS,
): Item[] {
  return interleaveSpotlightSlides(lists, perCatalog, maxTotal).map((s) => s.item);
}

/** Resolves non-native IDs (e.g. kitsu:...) for the chosen Hero items so Play/Info/Trailer work. */
export async function resolveSpotlightHeroLists(lists: DiscoverItem[][], addons: string[]): Promise<Item[][]> {
  const hasTmdb = Boolean(getState().settings.tmdbKey);
  const chosen = interleaveSpotlight(lists, SPOTLIGHT_PER_CATALOG, SPOTLIGHT_MAX_ITEMS) as DiscoverItem[];
  const nonNative = chosen.filter((it) => !isNativeTitleId(it.id, hasTmdb));
  if (!nonNative.length) return lists;

  const resolvedMap = new Map<string, { type: Item['type']; id: string }>();
  await Promise.all(nonNative.map(async (it) => {
    const target = await withTimeout(resolveDiscoverItemTarget(it, addons), 3500).catch(() => null);
    if (target) resolvedMap.set(it.id, target);
  }));
  if (!resolvedMap.size) return lists;

  return lists.map((arr) => arr.map((it) => {
    const hit = resolvedMap.get(it.id);
    return hit ? { ...it, id: hit.id, type: hit.type } : it;
  }));
}

/** Loads a Spotlight catalog as a Home row, reusing the shared catalog cache. */
export async function loadSpotlightRowItems(
  entry: SpotlightCatalogEntry,
  lang: Lang,
  addons: string[],
): Promise<Item[]> {
  const items = await fetchSpotlightCatalogItems(entry, lang);
  const hasTmdb = Boolean(getState().settings.tmdbKey);
  const nonNative = items.slice(0, 16).filter((it) => !isNativeTitleId(it.id, hasTmdb));
  if (!nonNative.length) return items;

  const resolvedMap = new Map<string, { type: Item['type']; id: string }>();
  await Promise.all(nonNative.map(async (it) => {
    const target = await withTimeout(resolveDiscoverItemTarget(it, addons), 3500).catch(() => null);
    if (target) resolvedMap.set(it.id, target);
  }));
  if (!resolvedMap.size) return items;

  return items.map((it) => {
    const hit = resolvedMap.get(it.id);
    return hit ? { ...it, id: hit.id, type: hit.type } : it;
  });
}

// ---------- Live preview card for Settings ----------

const EMPTY_PREVIEW_ITEM: Item = { id: '', type: 'movie', name: '' };

export function SpotlightPreview({
  activeEntries,
  enabled,
  loading,
}: {
  activeEntries: SpotlightCatalogEntry[];
  enabled: boolean;
  loading: boolean;
}) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [slides, setSlides] = useState<SpotlightSlide[] | null>(null);
  const [idx, setIdx] = useState(0);
  const [failedLogos, setFailedLogos] = useState<Record<string, true>>({});

  const entriesKey = activeEntries.map((e) => e.keyStr).join('|');

  useEffect(() => {
    if (loading) return;
    if (!activeEntries.length) {
      setSlides([]);
      return;
    }
    let live = true;
    setSlides(null);
    setIdx(0);
    Promise.all(activeEntries.map((e) => fetchSpotlightCatalogItems(e, lang)))
      .then((lists) => {
        if (!live) return;
        setSlides(interleaveSpotlightSlides(lists, SPOTLIGHT_PER_CATALOG, SPOTLIGHT_MAX_ITEMS));
      })
      .catch(() => {
        if (live) setSlides([]);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entriesKey, lang, loading]);

  const safeIdx = slides && slides.length ? (idx < slides.length ? idx : 0) : 0;
  const curSlide = slides && slides.length ? slides[safeIdx] : null;
  const curItem = curSlide?.item;
  const curName = useNameInLang(curItem || EMPTY_PREVIEW_ITEM, Boolean(curItem));
  const logoUrl = selectDisplayLogo({
    lang,
    hasTmdbKey: !!tmdbKey,
    itemLogo: curItem?.logo,
    failed: failedLogos,
  });

  return (
    <div className="spot-preview-wrap">
      <div className={`spot-preview ${enabled ? '' : 'is-off'}`}>
        {loading || slides === null ? (
          <div className="skel" style={{ position: 'absolute', inset: 0, borderRadius: 0 }} />
        ) : curItem ? (
          <>
            <Img
              key={curItem.id}
              src={curItem.background}
              alt=""
              className="spot-preview-bg"
              mediaType={curItem.type}
            />
            <div className="spot-preview-shade" />
          </>
        ) : (
          <div className="spot-preview-empty">{t('spotlightNoPreview')}</div>
        )}

        <div className="spot-preview-top">
          <div className="spot-preview-cats">
            {activeEntries.map((e, k) => (
              <span
                key={e.keyStr}
                className={`spot-preview-cat ${curSlide?.catalogIndex === k ? 'active' : ''}`}
                title={`${e.catalog.label} · ${discoverTypeLabel(e.discoverType, lang)}`}
              >
                <i className="spot-preview-cat-num">{k + 1}</i>
                <span>{e.catalog.label} · {discoverTypeLabel(e.discoverType, lang)}</span>
              </span>
            ))}
          </div>
          {!enabled ? (
            <span className="spot-preview-status off">{t('spotlightOff')}</span>
          ) : slides && slides.length > 0 ? (
            <span className="spot-preview-status">
              {slides.length} {t('spotlightTitlesCount')}
            </span>
          ) : null}
        </div>

        {curItem ? (
          <div className="spot-preview-foot">
            <div className="spot-preview-identity">
              {logoUrl ? (
                <img
                  className="spot-preview-logo"
                  src={logoUrl}
                  alt={curName}
                  onError={() => setFailedLogos((m) => (m[logoUrl] ? m : { ...m, [logoUrl]: true }))}
                />
              ) : (
                <h4 className="spot-preview-title" dir="auto">{curName}</h4>
              )}
              <div className="spot-preview-sub">
                {curItem.year ? <span>{curItem.year}</span> : null}
                {curSlide && activeEntries[curSlide.catalogIndex] ? (
                  <span>
                    {activeEntries[curSlide.catalogIndex].catalog.label}
                  </span>
                ) : null}
              </div>
            </div>

            {slides && slides.length > 1 ? (
              <div className="spot-preview-dots" role="tablist" aria-label={t('spotlightPreview')}>
                {slides.map((sl, k) => (
                  <button
                    key={sl.item.id + ':' + k}
                    type="button"
                    role="tab"
                    aria-selected={k === safeIdx}
                    aria-label={sl.item.name}
                    title={sl.item.name}
                    className={`spot-preview-dot ${k === safeIdx ? 'active' : ''}`}
                    onClick={() => setIdx(k)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---------- Catalog Picker Modal ----------

interface CardPreviewData {
  backdrop?: string;
  count: number;
  loaded: boolean;
}

export function SpotlightPicker({
  open,
  onClose,
  entries,
  loading,
  selectedKeys,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  entries: SpotlightCatalogEntry[];
  loading: boolean;
  selectedKeys: SpotlightCatalogKey[];
  onSave: (keys: SpotlightCatalogKey[]) => void;
}) {
  const t = useT();
  const lang = useLang();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<SpotlightCatalogKey[]>([]);
  const [previews, setPreviews] = useState<Record<string, CardPreviewData>>({});
  const initializedRef = useRef(false);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<() => void>(() => {});

  const byKey = useMemo(() => new Map(entries.map((e) => [e.keyStr, e])), [entries]);

  // Initialize local draft when modal opens (or once entries arrive)
  useEffect(() => {
    if (!open) {
      initializedRef.current = false;
      setQuery('');
      return;
    }
    if (!initializedRef.current && entries.length > 0) {
      initializedRef.current = true;
      setDraft(resolveActiveSpotlightEntries(selectedKeys, entries).map((e) => e.key));
    }
  }, [open, entries, selectedKeys]);

  // Lock page scroll, trap TV D-pad focus inside the modal, and handle Escape/Back while open
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    const prevFocused = document.activeElement as HTMLElement | null;
    const savedTab = new Map<HTMLElement, string | null>();
    document.body.style.overflow = 'hidden';

    const raf = requestAnimationFrame(() => {
      const box = modalRef.current;
      if (!box) return;
      const sel = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';
      document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        if (box.contains(el) || el.tabIndex < 0) return;
        savedTab.set(el, el.getAttribute('tabindex'));
        el.setAttribute('tabindex', '-1');
      });
      if (document.documentElement.classList.contains('tv')) {
        const firstCard = box.querySelector<HTMLElement>('.spot-card:not([disabled]), .spot-modal-foot button');
        firstCard?.focus({ preventScroll: true });
      }
    });

    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (k === 'Escape' || k === 'GoBack' || k === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      } else if (k === 'Backspace') {
        const active = document.activeElement as HTMLElement | null;
        if (!active || active.tagName !== 'INPUT') {
          e.preventDefault();
          e.stopPropagation();
          closeRef.current();
        }
      }
    };
    const onAcBack = (e: Event) => {
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('ac-back', onAcBack);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('ac-back', onAcBack);
      savedTab.forEach((prev, el) => {
        if (prev === null) el.removeAttribute('tabindex');
        else el.setAttribute('tabindex', prev);
      });
      if (prevFocused && document.contains(prevFocused)) {
        try { prevFocused.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
  }, [open]);

  // Fetch backdrop + title count previews for all addon catalogs with bounded concurrency
  useEffect(() => {
    if (!open || !entries.length) return;
    let live = true;
    const queue = [...entries];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (live && queue.length) {
        const entry = queue.shift()!;
        const items = await fetchSpotlightCatalogItems(entry, lang);
        if (!live) return;
        const withBg = items.find((x) => Boolean(x.background));
        const backdrop = withBg?.background || items[0]?.poster;
        setPreviews((prev) => ({
          ...prev,
          [entry.keyStr]: { backdrop, count: items.length, loaded: true },
        }));
      }
    });
    Promise.all(workers).catch(() => {});
    return () => { live = false; };
  }, [open, entries, lang]);

  const draftSet = useMemo(() => {
    const m = new Map<string, number>();
    draft.forEach((k, i) => m.set(spotlightKeyStr(k), i + 1));
    return m;
  }, [draft]);

  const isFull = draft.length >= MAX_SPOTLIGHT_CATALOGS;

  const toggleKey = (key: SpotlightCatalogKey) => {
    const ks = spotlightKeyStr(key);
    const exists = draft.some((k) => spotlightKeyStr(k) === ks);
    if (exists) {
      const next = draft.filter((k) => spotlightKeyStr(k) !== ks);
      setDraft(next);
      if (next.length > 0) onSave(next);
      return;
    }
    if (draft.length >= MAX_SPOTLIGHT_CATALOGS) return;
    const next = [...draft, key];
    setDraft(next);
    onSave(next);
  };

  const resetDefault = () => {
    const def = defaultSpotlightKeys(entries);
    setDraft(def);
    onSave([]);
  };

  const handleClose = () => {
    if (draft.length === 0) onSave([]);
    onClose();
  };
  closeRef.current = handleClose;

  // Group catalogs by addon, filtered by search query
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, { addonUrl: string; addonName: string; items: SpotlightCatalogEntry[] }>();
    for (const e of entries) {
      if (q) {
        const typeStr = `${discoverTypeLabel(e.discoverType, 'he')} ${discoverTypeLabel(e.discoverType, 'en')} ${e.discoverType}`;
        const hay = `${e.catalog.label} ${e.catalog.catalogId || e.catalog.id} ${e.addonName} ${typeStr}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const gk = e.key.addonUrl;
      let g = map.get(gk);
      if (!g) {
        g = { addonUrl: gk, addonName: e.addonName, items: [] };
        map.set(gk, g);
      }
      g.items.push(e);
    }
    return [...map.values()];
  }, [entries, query]);

  const spotlightTotal = Math.min(SPOTLIGHT_MAX_ITEMS, draft.length * SPOTLIGHT_PER_CATALOG);
  const statusText = isFull
    ? `${t('spotlightSelected')} ${draft.length} ${t('of')} ${MAX_SPOTLIGHT_CATALOGS} · ${t('spotlightRemoveToAdd')}`
    : `${t('spotlightSelected')} ${draft.length} ${t('of')} ${MAX_SPOTLIGHT_CATALOGS}`;

  return (
    <AnimatePresence>
      {open ? (
        <div className="spot-modal-wrap" role="dialog" aria-modal="true" aria-labelledby="spot-picker-title">
          <motion.div
            className="scrim"
            onClick={handleClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          <motion.div
            ref={modalRef}
            className="spot-modal"
            initial={{ opacity: 0, scale: 0.95, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            transition={{ type: 'spring', stiffness: 360, damping: 32 }}
          >
            <div className="spot-modal-head">
              <div className="spot-modal-head-text">
                <h2 id="spot-picker-title">{t('spotlightCatalogs')}</h2>
                <p className={`spot-modal-note ${isFull ? 'is-full' : ''}`}>
                  <span>{statusText}</span>
                  {spotlightTotal > 0 ? (
                    <span className="spot-modal-titles-pill">
                      {spotlightTotal} {t('spotlightTitlesCount')}
                    </span>
                  ) : null}
                </p>
              </div>
              <button className="icon-btn" type="button" onClick={handleClose} aria-label={t('done')}>
                <IconX />
              </button>
            </div>

            <div className="spot-modal-toolbar">
              <div className="spot-search">
                <IconSearch />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('spotlightSearch')}
                  aria-label={t('spotlightSearch')}
                />
                {query ? (
                  <button
                    type="button"
                    className="spot-search-clear"
                    onClick={() => setQuery('')}
                    aria-label={t('clear')}
                  >
                    <IconX />
                  </button>
                ) : null}
              </div>
              <button type="button" className="btn btn-glass btn-sm" onClick={resetDefault}>
                {t('spotlightDefault')}
              </button>
            </div>

            <div className="spot-chips">
              {draft.length > 0 ? (
                draft.map((k, idx) => {
                  const ks = spotlightKeyStr(k);
                  const entry = byKey.get(ks);
                  const label = entry ? entry.catalog.label : k.id;
                  const typeLbl = entry ? discoverTypeLabel(entry.discoverType, lang) : k.type;
                  return (
                    <span key={ks} className="spot-chip">
                      <span className="spot-chip-num">{idx + 1}</span>
                      <span className="spot-chip-label">{label}</span>
                      <span className="spot-chip-type">· {typeLbl}</span>
                      <button
                        type="button"
                        className="spot-chip-x"
                        onClick={() => toggleKey(k)}
                        aria-label={`${t('remove')} ${label}`}
                      >
                        <IconX />
                      </button>
                    </span>
                  );
                })
              ) : (
                <span className="spot-chips-empty">{t('spotlightPickHint')}</span>
              )}
            </div>

            <div className="spot-modal-body">
              {loading ? (
                <div className="spot-grid">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="skel" style={{ aspectRatio: '16 / 9', borderRadius: 14 }} />
                  ))}
                </div>
              ) : groups.length === 0 ? (
                <div className="empty">
                  <h4>{t('spotlightEmptySearch')}</h4>
                </div>
              ) : (
                groups.map((g) => (
                  <div key={g.addonUrl} className="spot-group">
                    <div className="spot-group-head">
                      <IconPuzzle />
                      <h3>{g.addonName}</h3>
                      <span>· {g.items.length} {t('spotlightCatalogsCount')}</span>
                    </div>
                    <div className="spot-grid">
                      {g.items.map((entry) => {
                        const orderNum = draftSet.get(entry.keyStr);
                        const selected = orderNum !== undefined;
                        const disabled = !selected && isFull;
                        const pv = previews[entry.keyStr];
                        const typeLbl = discoverTypeLabel(entry.discoverType, lang);
                        return (
                          <button
                            key={entry.keyStr}
                            type="button"
                            className={`spot-card ${selected ? 'selected' : ''}`}
                            disabled={disabled}
                            onClick={() => toggleKey(entry.key)}
                            aria-pressed={selected}
                            title={disabled ? `${t('spotlightSelected')} ${draft.length} ${t('of')} ${MAX_SPOTLIGHT_CATALOGS} · ${t('spotlightRemoveToAdd')}` : entry.catalog.label}
                          >
                            {pv?.backdrop ? (
                              <Img
                                src={pv.backdrop}
                                alt=""
                                className="spot-card-bg"
                                loading="lazy"
                              />
                            ) : null}
                            <div className="spot-card-shade" />
                            <div className="spot-card-top">
                              <span className="spot-card-type">{typeLbl}</span>
                              {selected ? (
                                <span className="spot-card-badge">{orderNum}</span>
                              ) : !disabled ? (
                                <span className="spot-card-add" aria-hidden="true"><IconPlus /></span>
                              ) : null}
                            </div>
                            <div className="spot-card-info">
                              <div className="spot-card-name">{entry.catalog.label}</div>
                              <div className="spot-card-count">
                                {pv?.loaded
                                  ? `${pv.count} ${t('spotlightTitlesCount')}`
                                  : t('loading')}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="spot-modal-foot">
              <span className={`spot-modal-foot-note ${isFull ? 'is-full' : ''}`}>{statusText}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleClose}>
                {t('done')}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
