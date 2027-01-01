import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { motion } from 'framer-motion';
import { useLang, useT } from '../i18n';
import { ProfileMenu } from './Profiles';
import { NotificationsBell } from './NotificationsBoard';
import { IconDownload } from '../pages/Downloads';
import { listDownloads, supportsDownloads } from '../lib/downloads';
import { getSearchIndex, useStore } from '../store';
import type { Item, Settings } from '../types';
import { IconBack, IconBookmark, IconCalendar, IconFilm, IconGear, IconHome, IconSearch, IconAnime, IconTv, IconX } from './Icons';
import { back, navigate, titleHref } from '../router';
import { BrandMarkSvg, isPrimaryPhoneRoute, phoneRouteTitleKey } from './MobileTabs';
import { useDebounced } from './ui';
import { searchTitles } from '../api/meta';
import { tmdbSuggest } from '../api/tmdb';
import { imdbVotes } from '../api/ratings';
import { bestMatches } from '../lib/fuzzy';
import {
  dedupeSearchItems,
  filterObscureSearchResults,
  flipKeyboardLayout,
  itemCloseness,
  pickDidYouMean,
  keepMeant,
  matchesTyping,
  rankSearchResults,
  spellingVariants,
  suggestFromLocalIndex,
  typoFallbackQueries,
} from '../lib/searchRank';
import { bookCorrection, findInBook, loadTitleBook, rememberTitles } from '../lib/titleBook';
import './searchSuggest.css';

/** The app's name is fixed; the top bar shows only the A mark. Older saved branding settings are ignored. */
export const brandOf = (_s?: Settings) => ({ name: 'Absolute Cinema', logo: '', color: 'gradient' as const, font: 'sans' as const });

const LINKS = [
  { href: '/', key: 'home', icon: IconHome },
  { href: '/movies', key: 'movies', icon: IconFilm },
  { href: '/series', key: 'series', icon: IconTv },
  { href: '/anime', key: 'anime', icon: IconAnime },
  { href: '/list', key: 'myList', icon: IconBookmark },
  { href: '/diary', key: 'diary', icon: IconCalendar },
] as const;

export const RECENT_SEARCH_KEY = 'ac-recent-searches';

/** Searches are not kept (the user asked for no search history); this only clears what older versions saved. */
export function saveRecentSearch(_q?: string) {
  try { localStorage.removeItem(RECENT_SEARCH_KEY); } catch { /* ignore */ }
}

/** Fast as-you-type autocomplete suggestions: instant local index hits + debounced TMDB/Cinemeta lookup with typo recovery. */
export function useSearchSuggestions(rawQuery: string, enabled: boolean) {
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const trimmed = rawQuery.trim();
  const dq = useDebounced(trimmed, 180);
  const [bookReady, setBookReady] = useState(false);
  useEffect(() => { if (enabled) void loadTitleBook().then(() => setBookReady(true)); }, [enabled]);
  // at once, at every letter
  const local = useMemo(() => {
    if (!enabled || trimmed.length < 2) return { items: [] as Item[], didYouMean: null };
    const known = findInBook(trimmed, lang, 6);
    return known.items.length ? { items: known.items, didYouMean: bookCorrection(trimmed, known) } : { items: suggestFromLocalIndex(trimmed, getSearchIndex(), 6), didYouMean: null };
  }, [enabled, trimmed, lang, bookReady]);
  const [remote, setRemote] = useState<{ q: string; items: Item[]; didYouMean: string | null }>({ q: '', items: [], didYouMean: null });

  useEffect(() => {
    if (!enabled || dq.length < 2) {
      setRemote({ q: '', items: [], didYouMean: null });
      return;
    }
    let live = true;
    const fetchRaw = (query: string) => (
      tmdbKey
        ? tmdbSuggest(tmdbKey, lang, query).catch(() => [] as Item[])
        : searchTitles(query).catch(() => [] as Item[])
    );

    (async () => {
      const direct = await fetchRaw(dq);
      if (!live) return;
      rememberTitles(direct);
      await loadTitleBook();
      if (!live) return;
      const known = findInBook(dq, lang, 12);
      const dedupedDirect = dedupeSearchItems(known.exact ? [...direct, ...known.items] : direct);
      const votes = await imdbVotes(dedupedDirect.map((x) => x.imdbId || x.id)).catch(() => new Map<string, number>());
      if (!live) return;
      const filteredDirect = filterObscureSearchResults(dq, dedupedDirect, votes);
      const bestDirect = filteredDirect.reduce((m, it) => Math.max(m, itemCloseness(dq, it)), 0);

      const asTyped = !known.items.length || known.exact || filteredDirect.some((it) => matchesTyping(dq, it));
      if (filteredDirect.length && bestDirect >= 0.72 && asTyped) {
        const ranked = keepMeant(dq, rankSearchResults(dq, filteredDirect, votes), votes).slice(0, 6);
        setRemote({ q: dq, items: ranked, didYouMean: null });
        return;
      }

      if (known.items.length) {
        setRemote({ q: dq, items: known.items.slice(0, 6), didYouMean: bookCorrection(dq, known) });
        return;
      }

      // Typo-tolerant fallback for autocomplete (at most 1-2 lightweight queries)
      const flipped = flipKeyboardLayout(dq);
      const indexGuess = bestMatches(dq, getSearchIndex(), 2, 0.6)[0];
      const fallbackQs = [
        ...(indexGuess && indexGuess.s > bestDirect + 0.05 ? [indexGuess.e.n] : []),
        ...spellingVariants(dq).slice(0, 1),
        ...typoFallbackQueries(dq).slice(0, 1),
      ].filter((v, i, arr) => arr.indexOf(v) === i).slice(0, 2);

      const extraLists = fallbackQs.length
        ? await Promise.all(fallbackQs.map(fetchRaw))
        : [];
      if (!live) return;

      const combined = dedupeSearchItems([...dedupedDirect, ...extraLists.flat()]);
      const allVotes = await imdbVotes(combined.map((x) => x.imdbId || x.id)).catch(() => votes);
      if (!live) return;
      const filtered = filterObscureSearchResults(dq, combined, allVotes);
      const rankQ = flipped && filtered.some((it) => itemCloseness(flipped, it) > itemCloseness(dq, it) + 0.25) ? flipped : dq;
      const scored = rankSearchResults(rankQ, filtered, allVotes)
        .filter((it) => Math.max(itemCloseness(dq, it), flipped ? itemCloseness(flipped, it) : 0) >= 0.48)
        .slice(0, 6);
      const finalItems = scored.length ? scored : rankSearchResults(dq, filteredDirect, allVotes).slice(0, 6);
      const dym = scored.length ? pickDidYouMean(dq, scored, flipped) : null;
      setRemote({ q: dq, items: finalItems, didYouMean: dym });
    })();

    return () => { live = false; };
  }, [dq, enabled, lang, tmdbKey]);

  const settled = remote.q === trimmed;
  const items = settled ? remote.items : local.items;
  const didYouMean = settled ? remote.didYouMean : local.didYouMean;
  return { items, didYouMean };
}

export function SearchSuggestMenu({
  id,
  query,
  items,
  didYouMean,
  activeIdx,
  onHoverIdx,
  onPickItem,
  onPickDidYouMean,
  onSearchAll,
  onClose,
}: {
  id: string;
  query: string;
  items: Item[];
  didYouMean: string | null;
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onPickItem: (item: Item) => void;
  onPickDidYouMean: (corrected: string) => void;
  onSearchAll: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const q = query.trim();
  if (q.length < 2 || (!items.length && !didYouMean)) return null;

  const offset = didYouMean ? 1 : 0;
  const allIdx = offset + items.length;
  const kindLabel = (it: Item) => (it.anime ? t('anime') : it.type === 'series' ? t('seriesSingle') : t('movieSingle'));
  const onBtnKey = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  return (
    <div id={id} className="search-suggest-menu" role="listbox" aria-label={t('searchSuggestions')}>
      {didYouMean ? (
        <button
          id={`${id}-opt-0`}
          type="button"
          role="option"
          aria-selected={activeIdx === 0}
          className={`search-suggest-dym${activeIdx === 0 ? ' active' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => onHoverIdx(0)}
          onKeyDown={onBtnKey}
          onClick={() => onPickDidYouMean(didYouMean)}
        >
          <span>{t('didYouMean')}</span>
          <b dir="auto">{didYouMean}?</b>
        </button>
      ) : null}
      {items.map((it, idx) => {
        const rowIdx = offset + idx;
        const score = it.imdbRating || it.tmdbRating;
        const subName = lang === 'he' && it.searchName && it.searchName.toLowerCase() !== it.name.toLowerCase()
          ? it.searchName
          : (it.originalName && it.originalName.toLowerCase() !== it.name.toLowerCase() && !/[\u3040-\u9FFF\uAC00-\uD7AF]/.test(it.originalName) ? it.originalName : '');
        return (
          <button
            key={it.id}
            id={`${id}-opt-${rowIdx}`}
            type="button"
            role="option"
            aria-selected={activeIdx === rowIdx}
            className={`search-suggest-item${activeIdx === rowIdx ? ' active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHoverIdx(rowIdx)}
            onKeyDown={onBtnKey}
            onClick={() => onPickItem(it)}
          >
            <span className="search-suggest-thumb" aria-hidden="true">
              {it.poster ? <img src={it.poster} alt="" loading="lazy" /> : (it.name?.[0] || '?').toUpperCase()}
            </span>
            <span className="search-suggest-info">
              <span className="search-suggest-title" dir="auto">{it.name}</span>
              <span className="search-suggest-meta">
                <span className="search-suggest-kind">{kindLabel(it)}</span>
                {it.year ? <span>{it.year}</span> : null}
                {subName ? <span className="search-suggest-sub" dir="auto">· {subName}</span> : null}
              </span>
            </span>
            {score && score > 0 ? <span className="search-suggest-rating">★ {score.toFixed(1)}</span> : null}
          </button>
        );
      })}
      <button
        id={`${id}-opt-${allIdx}`}
        type="button"
        role="option"
        aria-selected={activeIdx === allIdx}
        className={`search-suggest-all${activeIdx === allIdx ? ' active' : ''}`}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => onHoverIdx(allIdx)}
        onKeyDown={onBtnKey}
        onClick={onSearchAll}
      >
        <IconSearch />
        <span>{t('searchAllResults')}</span>
        <b dir="auto">"{q}"</b>
      </button>
    </div>
  );
}

/** The search field lives in the top bar on every page: typing there opens the search page and shows live autocomplete. */
function NavSearch({ path }: { path: string }) {
  const t = useT();
  const listId = useId();
  const onSearch = path.startsWith('/search');
  const fromRoute = () => new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
  const [val, setVal] = useState(() => (onSearch ? fromRoute() : ''));
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  const { items, didYouMean } = useSearchSuggestions(val, open);
  const totalOpts = (didYouMean ? 1 : 0) + items.length + (items.length || didYouMean ? 1 : 0);

  useEffect(() => {
    setActiveIdx(-1);
  }, [val, items.length, didYouMean]);

  useEffect(() => {
    if (!onSearch) {
      setVal('');
      setOpen(false);
      // a field left focused on another screen would reopen search the next time the window regains focus
      if (document.activeElement === input.current) input.current?.blur();
    } else if (document.activeElement !== input.current) {
      setVal(fromRoute());
      // Only focus when visible (on phone widths NavSearch is hidden; on TV never pop the keyboard automatically)
      if (input.current && input.current.offsetParent !== null && !document.documentElement.classList.contains('tv')) {
        input.current.focus();
      }
    }
  }, [onSearch, path]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onBack = (e: Event) => {
      e.preventDefault();
      setOpen(false);
      setActiveIdx(-1);
      input.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('ac-back', onBack);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('ac-back', onBack);
    };
  }, [open]);

  const change = (v: string) => {
    setVal(v);
    setOpen(v.trim().length >= 2);
    navigate('/search' + (v.trim() ? '?q=' + encodeURIComponent(v.trim()) : ''), onSearch);
  };

  const pickItem = (it: Item) => {
    saveRecentSearch(val);
    setOpen(false);
    setActiveIdx(-1);
    navigate(titleHref(it.type, it.id));
  };

  const pickDidYouMean = (corrected: string) => {
    setVal(corrected);
    setOpen(false);
    setActiveIdx(-1);
    saveRecentSearch(corrected);
    navigate('/search?q=' + encodeURIComponent(corrected), onSearch);
  };

  const submitAll = () => {
    const clean = val.trim();
    setOpen(false);
    setActiveIdx(-1);
    if (clean) {
      saveRecentSearch(clean);
      navigate('/search?q=' + encodeURIComponent(clean), onSearch);
    }
  };

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (open) { e.preventDefault(); setOpen(false); setActiveIdx(-1); }
      return;
    }
    if (e.key === 'Enter') {
      if (open && activeIdx >= 0 && totalOpts > 0) {
        e.preventDefault();
        const offset = didYouMean ? 1 : 0;
        if (didYouMean && activeIdx === 0) pickDidYouMean(didYouMean);
        else if (activeIdx >= offset && activeIdx < offset + items.length) pickItem(items[activeIdx - offset]);
        else submitAll();
      } else {
        submitAll();
      }
      return;
    }
    if (!open || !totalOpts) return;
    // On TV, tvnav moves real DOM focus into the dropdown buttons; on desktop/keyboard, step activeIdx here.
    if (document.documentElement.classList.contains('tv')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % totalOpts);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? totalOpts - 1 : i - 1));
    }
  };

  return (
    <div
      className="nav-search-wrap"
      ref={wrap}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label className="nav-search">
        <IconSearch />
        {/* clicking the field again while results are shown goes back to browsing (types, categories, genres) */}
        <input
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open && totalOpts > 0}
          aria-controls={listId}
          aria-activedescendant={open && activeIdx >= 0 ? `${listId}-opt-${activeIdx}` : undefined}
          value={val}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onInputKeyDown}
          onMouseDown={() => { if (onSearch && val && document.activeElement !== input.current) change(''); }}
          onFocus={() => {
            if (input.current?.readOnly) return; // TV remote passing over it (OK opens it)
            if (!onSearch) navigate('/search' + (val.trim() ? '?q=' + encodeURIComponent(val.trim()) : ''));
            if (val.trim().length >= 2) setOpen(true);
          }}
          placeholder={t('searchPlaceholder')}
          aria-label={t('search')}
          autoComplete="off"
          spellCheck={false}
        />
        {val ? (
          <button
            type="button"
            className="nav-search-clear"
            onClick={() => { change(''); setOpen(false); input.current?.focus(); }}
            aria-label={t('clear')}
          >
            <IconX />
          </button>
        ) : null}
      </label>
      {open ? (
        <SearchSuggestMenu
          id={listId}
          query={val}
          items={items}
          didYouMean={didYouMean}
          activeIdx={activeIdx}
          onHoverIdx={setActiveIdx}
          onPickItem={pickItem}
          onPickDidYouMean={pickDidYouMean}
          onSearchAll={submitAll}
          onClose={() => { setOpen(false); setActiveIdx(-1); input.current?.focus(); }}
        />
      ) : null}
    </div>
  );
}

const TV_RAIL = [
  { href: '/', key: 'home', icon: IconHome },
  { href: '/search', key: 'search', icon: IconSearch },
  { href: '/movies', key: 'movies', icon: IconFilm },
  { href: '/series', key: 'series', icon: IconTv },
  { href: '/anime', key: 'anime', icon: IconAnime },
  { href: '/list', key: 'myList', icon: IconBookmark },
  { href: '/settings', key: 'settings', icon: IconGear },
] as const;

/**
 * TV (like Stremio): a slim icon rail on the side instead of the top bar. The remote moves over it
 * without opening anything; OK opens the page. Search keeps its field at the top of the search page.
 */
function TvRail({ path }: { path: string }) {
  const t = useT();
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  return (
    <>
      <nav className="tv-rail">
        <span className="tv-rail-logo mark mark-a" aria-hidden="true"><BrandMarkSvg bare /></span>
        {TV_RAIL.map((l) => (
          <a key={l.href} href={'#' + l.href} className={active(l.href) ? 'active' : ''} aria-label={t(l.key)}>
            <l.icon />
            <span>{t(l.key)}</span>
          </a>
        ))}
        <div className="tv-rail-profile"><ProfileMenu /></div>
      </nav>
      {path.startsWith('/search') ? <div className="tv-search-bar"><NavSearch path={path} /></div> : null}
    </>
  );
}

export function Nav({ path }: { path: string }) {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv')) return <TvRail path={path} />;
  return <TopNav path={path} />;
}

function TopNav({ path }: { path: string }) {
  const t = useT();
  const brand = brandOf(useStore((x) => x.settings));
  useEffect(() => { document.title = brand.name; }, [brand.name]);
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    const on = () => setSolid(window.scrollY > 24);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [path]);
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  const alwaysSolid = path.startsWith('/search') || path.startsWith('/settings') || path.startsWith('/list') || path.startsWith('/diary');
  const phoneTitleKey = phoneRouteTitleKey(path);
  const hideBackOnPhone = isPrimaryPhoneRoute(path);

  return (
    <nav className={`nav ${solid || alwaysSolid ? 'solid' : ''}${path.startsWith('/search') ? ' on-search' : ''}`}>
      {/* The app runs in its own window with no browser bar, so every page but home gets its own way back. */}
      {path !== '/' ? (
        <button
          type="button"
          className={`icon-btn nav-back${hideBackOnPhone ? ' hide-phone' : ''}`}
          onClick={() => back()}
          aria-label={t('back')}
          title={t('back')}
        >
          <IconBack />
        </button>
      ) : null}
      <a href="#/" className="nav-logo" aria-label={brand.name} title={brand.name}>
        <span className="mark mark-a" aria-hidden="true"><BrandMarkSvg bare /></span>
      </a>
      {phoneTitleKey ? <span className="nav-phone-title">{t(phoneTitleKey)}</span> : null}
      <div className="nav-links">
        {LINKS.map((l) => (
          <a key={l.href} href={'#' + l.href} className={active(l.href) ? 'active' : ''}>
            {active(l.href) && <motion.span layoutId="nav-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            {t(l.key)}
          </a>
        ))}
      </div>
      <NavSearch path={path} />
      {supportsDownloads() ? <DownloadsNavIcon label={t('downloads')} /> : null}
      <NotificationsBell />
      <a href="#/settings" className="icon-btn hide-sm" aria-label={t('settings')} title={t('settings')}><IconGear /></a>
      <ProfileMenu />
    </nav>
  );
}

/** Top-bar downloads icon (Netflix-like) with a badge counting downloads still in progress. */
function DownloadsNavIcon({ label }: { label: string }) {
  const [active, setActive] = useState(0);
  useEffect(() => {
    let live = true;
    const tick = () => listDownloads().then((l) => live && setActive(l.filter((d) => d.status === 'downloading').length)).catch(() => {});
    tick();
    const id = window.setInterval(tick, 5000);
    return () => { live = false; window.clearInterval(id); };
  }, []);
  return (
    <a href="#/downloads" className="icon-btn nav-downloads notif-bell-btn" aria-label={label} title={label} style={{ position: 'relative' }}>
      <IconDownload />
      {active ? <span className="notif-badge" aria-hidden="true">{active}</span> : null}
    </a>
  );
}
