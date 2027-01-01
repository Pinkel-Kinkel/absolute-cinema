import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { searchTitles } from '../api/meta';
import { imdbVotes } from '../api/ratings';
import { getSearchIndex, useStore } from '../store';
import { useLang, useT } from '../i18n';
import type { Item } from '../types';
import { PosterCard } from '../components/Cards';
import { DiscoverView } from '../components/discover/DiscoverView';
import { IconSearch, IconX } from '../components/Icons';
import { SearchSuggestMenu, saveRecentSearch, useSearchSuggestions } from '../components/Nav';
import { Spinner, useDebounced } from '../components/ui';
import { bestMatches } from '../lib/fuzzy';
import {
  dedupeSearchItems,
  filterObscureSearchResults,
  flipKeyboardLayout,
  itemCloseness,
  keepMeant,
  matchesTyping,
  normalizeEq,
  pickDidYouMean,
  rankSearchResults,
  spellingVariants,
  typoFallbackQueries,
} from '../lib/searchRank';
import { bookCorrection, findInBook, loadTitleBook, rememberTitles } from '../lib/titleBook';
import { navigate, titleHref } from '../router';
import { FOCUS_SEARCH_EVENT } from '../components/MobileTabs';

// The last searches' results stay in memory for this session: going Back from a title shows them at once,
// so the page is as long as before and the scroll position can come back.
type SearchHit = { items: Item[]; corrected: string | null; at: number };
const resultMemo = new Map<string, SearchHit>();
const memoKey = (dq: string, exact: boolean, lang: string, tmdbKey: string | undefined) => `${lang}|${exact ? 1 : 0}|${tmdbKey ? 1 : 0}|${dq}`;
function freshHit(key: string): SearchHit | null {
  const h = resultMemo.get(key);
  return h && Date.now() - h.at < 30 * 60_000 ? h : null;
}

export function Search({ initial, autoFocus = false }: { initial: string; autoFocus?: boolean }) {
  const t = useT();
  const lang = useLang();
  const listId = useId();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [q, setQ] = useState(initial);
  const dq = useDebounced(q.trim(), 320);
  const [results, setResults] = useState<Item[] | null>(() => freshHit(memoKey(initial.trim(), false, lang, tmdbKey))?.items ?? null);
  const [corrected, setCorrected] = useState<string | null>(() => freshHit(memoKey(initial.trim(), false, lang, tmdbKey))?.corrected ?? null);
  const [exact, setExact] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const mobileWrap = useRef<HTMLDivElement>(null);
  // no search history is shown or kept; clear what older versions saved
  useEffect(() => { saveRecentSearch(); }, []);

  const { items: suggestions, didYouMean: suggestDym } = useSearchSuggestions(q, suggestOpen);
  const totalOpts = (suggestDym ? 1 : 0) + suggestions.length + (suggestions.length || suggestDym ? 1 : 0);

  useEffect(() => { setActiveIdx(-1); }, [q, suggestions.length, suggestDym]);

  // the query is typed in the top bar's search field on desktop, or in the inline phone search box
  useEffect(() => { if (initial !== q.trim()) setQ(initial); }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateQuery = (v: string, openMenu = false) => {
    setQ(v);
    setExact(false);
    setSuggestOpen(openMenu && v.trim().length >= 2);
    navigate('/search' + (v.trim() ? '?q=' + encodeURIComponent(v.trim()) : ''), true);
  };

  useEffect(() => {
    if (!suggestOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (mobileWrap.current && !mobileWrap.current.contains(e.target as Node)) setSuggestOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [suggestOpen]);

  useEffect(() => {
    if (!autoFocus) return;
    const focusMobile = () => {
      if (typeof window === 'undefined') return;
      if (!window.matchMedia?.('(max-width: 1100px)').matches) return;
      if (document.documentElement.classList.contains('tv')) return;
      input.current?.focus();
    };
    focusMobile();
    const raf = requestAnimationFrame(focusMobile);
    const clean = initial.trim() ? '/search?q=' + encodeURIComponent(initial.trim()) : '/search';
    navigate(clean, true);
    return () => cancelAnimationFrame(raf);
  }, [autoFocus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onFocusSearch = () => {
      if (typeof window === 'undefined') return;
      if (!window.matchMedia?.('(max-width: 1100px)').matches) return;
      if (document.documentElement.classList.contains('tv')) return;
      input.current?.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    return () => window.removeEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
  }, []);

  useEffect(() => {
    if (dq.length < 2) { setResults(null); setCorrected(null); return; }
    const key = memoKey(dq, exact, lang, tmdbKey);
    const hit = freshHit(key);
    if (hit) { setResults(hit.items); setCorrected(hit.corrected); setLoading(false); return; }
    let live = true;
    setLoading(true);
    (async () => {
      const res = exact ? await exactSearch(dq) : await smartSearch(dq, lang);
      if (!live) return;
      resultMemo.set(key, { items: res.items, corrected: res.corrected, at: Date.now() });
      if (resultMemo.size > 30) resultMemo.delete(resultMemo.keys().next().value!);
      setResults(res.items);
      setCorrected(res.corrected);
      setLoading(false);
      // half-typed words are not saved: only a submitted search or an opened result is
    })();
    return () => { live = false; };
  }, [dq, exact, lang, tmdbKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const onMobileKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (suggestOpen) { e.preventDefault(); setSuggestOpen(false); setActiveIdx(-1); }
      return;
    }
    if (!suggestOpen || !totalOpts) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % totalOpts);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? totalOpts - 1 : i - 1));
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      const offset = suggestDym ? 1 : 0;
      if (suggestDym && activeIdx === 0) {
        updateQuery(suggestDym, false);
        input.current?.blur();
      } else if (activeIdx >= offset && activeIdx < offset + suggestions.length) {
        const picked = suggestions[activeIdx - offset];
        saveRecentSearch(q);
        setSuggestOpen(false);
        navigate(titleHref(picked.type, picked.id));
      } else {
        setSuggestOpen(false);
        input.current?.blur();
      }
    }
  };

  return (
    <div className="page-pad">
      <div
        className="mobile-search-wrap"
        ref={mobileWrap}
        onBlur={(e) => {
          if (!mobileWrap.current?.contains(e.relatedTarget as Node | null)) setSuggestOpen(false);
        }}
      >
        <form
          className="mobile-search-box"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setSuggestOpen(false);
            input.current?.blur();
          }}
        >
          <IconSearch />
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestOpen && totalOpts > 0}
            aria-controls={listId}
            aria-activedescendant={suggestOpen && activeIdx >= 0 ? `${listId}-opt-${activeIdx}` : undefined}
            className="mobile-search-input"
            value={q}
            onChange={(e) => updateQuery(e.target.value, true)}
            onFocus={() => { if (q.trim().length >= 2) setSuggestOpen(true); }}
            onKeyDown={onMobileKeyDown}
            placeholder={t('searchPlaceholder')}
            aria-label={t('search')}
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {q ? (
            <button
              type="button"
              className="mobile-search-clear"
              onClick={() => { updateQuery('', false); input.current?.focus(); }}
              aria-label={t('clear')}
            >
              <IconX />
            </button>
          ) : null}
        </form>
        {suggestOpen ? (
          <SearchSuggestMenu
            id={listId}
            query={q}
            items={suggestions}
            didYouMean={suggestDym}
            activeIdx={activeIdx}
            onHoverIdx={setActiveIdx}
            onPickItem={(it) => {
              saveRecentSearch(q);
              setSuggestOpen(false);
              navigate(titleHref(it.type, it.id));
            }}
            onPickDidYouMean={(c) => {
              updateQuery(c, false);
              input.current?.blur();
            }}
            onSearchAll={() => {
              setSuggestOpen(false);
              input.current?.blur();
            }}
            onClose={() => { setSuggestOpen(false); setActiveIdx(-1); input.current?.focus(); }}
          />
        ) : null}
      </div>

      <AnimatePresence>
        {corrected && !exact ? (
          <motion.div className="correction" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {t('showingFor')} <b dir="auto">{corrected}</b>. {t('searchInstead')} <button onClick={() => setExact(true)}>{dq}</button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {dq.length < 2 ? (
        <>
          <DiscoverView />
        </>
      ) : loading && !results ? <Spinner /> : results && !results.length ? (
        <div className="empty"><IconSearch /><h4>{t('noResults')}</h4></div>
      ) : results ? (
        <motion.div className="discover-grid" key={dq + String(exact)} initial={{ opacity: 0 }} animate={{ opacity: loading ? 0.5 : 1 }}>
          {results.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}
        </motion.div>
      ) : null}
    </div>
  );
}

/** Explicit opt-out search ("Search instead for..."): ranks raw matches without typo correction or obscure filtering. */
async function exactSearch(q: string): Promise<{ items: Item[]; corrected: string | null }> {
  const raw = dedupeSearchItems(await searchTitles(q).catch(() => [] as Item[]));
  const votes = await imdbVotes(raw.map((x) => x.imdbId || x.id)).catch(() => new Map<string, number>());
  return { items: rankSearchResults(q, raw, votes), corrected: null };
}

/**
 * Typo-tolerant, popularity-ranked search that drops obscure low-vote titles (unless matched exactly).
 * Combines direct search, spelling swaps, local fuzzy index, and prefix/word/keyboard-layout recovery.
 */
async function smartSearch(q: string, lang: string): Promise<{ items: Item[]; corrected: string | null }> {
  const variants = spellingVariants(q);
  const [[found, ...more]] = await Promise.all([Promise.all([q, ...variants].map((x) => searchTitles(x).catch(() => [] as Item[]))), loadTitleBook()]);
  rememberTitles(found);
  // what the book knows joins what the network found, so a title does not vanish between one letter and the next
  const known = findInBook(q, lang);
  const direct = known.exact ? [...found, ...known.items] : found;
  const near = more.flat().filter((it) => itemCloseness(q, it) >= 0.72);
  const combined = dedupeSearchItems([...direct, ...near]);
  const votes = await imdbVotes(combined.map((x) => x.imdbId || x.id)).catch(() => new Map<string, number>());

  const filteredDirect = filterObscureSearchResults(q, dedupeSearchItems(direct), votes);
  const bestDirect = filteredDirect.reduce((m, it) => Math.max(m, itemCloseness(q, it)), 0);
  const filtered = filterObscureSearchResults(q, combined, votes);
  const best = filtered.reduce((m, it) => Math.max(m, itemCloseness(q, it)), 0);

  // a near miss on the network ("incepton" in some unknown title) does not beat the famous title that was meant
  const asTyped = !known.items.length || known.exact || filtered.some((it) => matchesTyping(q, it));
  if (filtered.length && best >= 0.72 && asTyped) {
    const ranked = keepMeant(q, rankSearchResults(q, filtered, votes), votes);
    const corrected = bestDirect < 0.72 ? pickDidYouMean(q, ranked) : null;
    return { items: ranked, corrected };
  }

  if (known.items.length) {
    const votes2 = await imdbVotes(known.items.map((x) => x.imdbId || x.id)).catch(() => votes);
    const name = bookCorrection(q, known);
    const rest = filtered.filter((it) => itemCloseness(name || q, it) >= 0.72);
    return { items: keepMeant(name || q, dedupeSearchItems([...known.items, ...rankSearchResults(name || q, rest, votes2)]), votes2), corrected: name };
  }

  // 1. Check local search index (both original query and flipped keyboard layout)
  const flipped = flipKeyboardLayout(q);
  const index = getSearchIndex();
  const guesses = bestMatches(q, index, 6, 0.56);
  const flippedGuesses = flipped ? bestMatches(flipped, index, 4, 0.62) : [];
  const top = [guesses[0], flippedGuesses[0]]
    .filter((g): g is NonNullable<typeof g> => Boolean(g))
    .sort((a, b) => b.s - a.s)[0];

  if (top && top.s > best + 0.05 && top.s >= 0.6) {
    const name = top.e.n;
    let fixed = await searchTitles(name).catch(() => [] as Item[]);
    const fixedVotes = await imdbVotes(fixed.map((x) => x.imdbId || x.id)).catch(() => votes);
    if (!fixed.length) {
      fixed = guesses.map((g) => ({ id: g.e.id, type: g.e.t, name: g.e.n, year: g.e.y, poster: g.e.p } as Item));
    }
    const cleanFixed = filterObscureSearchResults(name, dedupeSearchItems(fixed), fixedVotes);
    const merged = dedupeSearchItems([...rankSearchResults(name, cleanFixed, fixedVotes), ...filtered]);
    return { items: merged, corrected: normalizeEq(name, q) ? null : name };
  }

  // 2. Cold-cache typo recovery: prefix / individual words / keyboard-layout flip
  const fallbacks = typoFallbackQueries(q);
  if (fallbacks.length) {
    const altLists = await Promise.all(fallbacks.map((fq) => searchTitles(fq).catch(() => [] as Item[])));
    const altItems = dedupeSearchItems(altLists.flat());
    const altVotes = await imdbVotes(altItems.map((x) => x.imdbId || x.id)).catch(() => votes);
    const altFiltered = altItems.filter((it) => {
      const closeOrig = itemCloseness(q, it);
      const closeFlip = flipped ? itemCloseness(flipped, it) : 0;
      const keepFlip = flipped ? filterObscureSearchResults(flipped, [it], altVotes).length > 0 : false;
      const notObscure = filterObscureSearchResults(q, [it], altVotes).length > 0 || keepFlip;
      return notObscure && (closeOrig >= 0.5 || closeFlip >= 0.65);
    });
    if (altFiltered.length) {
      const rankQ = flipped && altFiltered.some((it) => itemCloseness(flipped, it) > itemCloseness(q, it) + 0.25) ? flipped : q;
      const ranked = rankSearchResults(rankQ, altFiltered, altVotes);
      const dym = pickDidYouMean(q, ranked, flipped);
      return { items: dedupeSearchItems([...ranked, ...filtered]), corrected: dym };
    }
  }

  return { items: rankSearchResults(q, filtered, votes), corrected: null };
}
