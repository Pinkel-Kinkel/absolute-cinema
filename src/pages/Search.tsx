import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { searchTitles } from '../api/meta';
import { imdbVotes } from '../api/ratings';
import { getSearchIndex, useStore } from '../store';
import { useLang, useT } from '../i18n';
import type { Item } from '../types';
import { PosterCard } from '../components/Cards';
import { DiscoverView } from '../components/discover/DiscoverView';
import { IconSearch, IconX } from '../components/Icons';
import { Spinner, useDebounced } from '../components/ui';
import { bestMatches, similarity } from '../lib/fuzzy';
import { navigate } from '../router';
import { FOCUS_SEARCH_EVENT } from '../components/MobileTabs';

const RECENT_KEY = 'marquee-recent-searches';

export function Search({ initial, autoFocus = false }: { initial: string; autoFocus?: boolean }) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [q, setQ] = useState(initial);
  const dq = useDebounced(q.trim(), 380);
  const [results, setResults] = useState<Item[] | null>(null);
  const [corrected, setCorrected] = useState<string | null>(null);
  const [exact, setExact] = useState(false);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const recent: string[] = useMemo(() => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } }, [dq]);

  // the query is typed in the top bar's search field on desktop, or in the inline phone search box
  useEffect(() => { if (initial !== q.trim()) setQ(initial); }, [initial]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateQuery = (v: string) => {
    setQ(v);
    setExact(false);
    navigate('/search' + (v.trim() ? '?q=' + encodeURIComponent(v.trim()) : ''), true);
  };

  useEffect(() => {
    if (!autoFocus) return;
    const focusMobile = () => {
      if (typeof window === 'undefined') return;
      if (!window.matchMedia?.('(max-width: 760px)').matches) return;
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
      if (!window.matchMedia?.('(max-width: 760px)').matches) return;
      if (document.documentElement.classList.contains('tv')) return;
      input.current?.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    window.addEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    return () => window.removeEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
  }, []);

  useEffect(() => {
    if (dq.length < 2) { setResults(null); setCorrected(null); return; }
    let live = true;
    setLoading(true);
    (async () => {
      const direct = exact
        ? { items: await searchTitles(dq).catch(() => [] as Item[]), corrected: null }
        : await smartSearch(dq);
      if (!live) return;
      setResults(direct.items);
      setCorrected(direct.corrected);
      setLoading(false);
      if (direct.items.length) {
        const list = [dq, ...recent.filter((x) => x !== dq)].slice(0, 8);
        localStorage.setItem(RECENT_KEY, JSON.stringify(list));
      }
    })();
    return () => { live = false; };
  }, [dq, exact, lang, tmdbKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page-pad">
      <form
        className="mobile-search-box"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          input.current?.blur();
        }}
      >
        <IconSearch />
        <input
          ref={input}
          type="search"
          className="mobile-search-input"
          value={q}
          onChange={(e) => updateQuery(e.target.value)}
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
            onClick={() => { updateQuery(''); input.current?.focus(); }}
            aria-label={t('clear')}
          >
            <IconX />
          </button>
        ) : null}
      </form>

      <AnimatePresence>
        {corrected && !exact ? (
          <motion.div className="correction" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {t('showingFor')} <b>{corrected}</b>. {t('searchInstead')} <button onClick={() => setExact(true)}>{dq}</button>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {dq.length < 2 ? (
        <>
          {recent.length ? (
            <div className="suggests">
              {recent.map((r) => <button key={r} className="chip" onClick={() => updateQuery(r)}>{r}</button>)}
            </div>
          ) : null}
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

/**
 * Search that forgives typos: asks the catalog, and when the answer is empty or far from what
 * was typed, looks for the closest known title and searches that instead.
 */
/**
 * Spellings people mix up in English titles ("parasite" for "Parasyte", "kaos" for "chaos"): each variant is one
 * extra search, and only titles that read almost the same as what was typed are kept from it.
 */
function spellingVariants(q: string): string[] {
  const s = q.trim().toLowerCase();
  if (s.length < 4 || /[֐-׿]/.test(s)) return [];
  const out = new Set<string>();
  const swap = (re: RegExp, to: string) => { const v = s.replace(re, to); if (v !== s) out.add(v); };
  swap(/i(?=[^aeiouy]?e?$)/, 'y'); // last i of the word ending: parasite → parasyte
  swap(/y/g, 'i');
  swap(/c(?=[aou])/g, 'k');
  swap(/k/g, 'c');
  swap(/ph/g, 'f');
  swap(/f/g, 'ph');
  return [...out].slice(0, 3);
}

async function smartSearch(q: string): Promise<{ items: Item[]; corrected: string | null }> {
  const variants = spellingVariants(q);
  const [direct, ...more] = await Promise.all([q, ...variants].map((x) => searchTitles(x).catch(() => [] as Item[])));
  const near = more.flat().filter((it) => Math.max(closeness(q, it.name), closeness(q, it.originalName), closeness(q, it.searchName)) >= 0.8);
  const items = dedupe([...direct, ...near]);
  await known(items);
  const best = items.reduce((m, it) => Math.max(m, similarity(q, it.name), it.originalName ? similarity(q, it.originalName) : 0), 0);
  if (items.length && best >= 0.72) return { items: rank(q, items), corrected: null };

  const index = getSearchIndex();
  const guesses = bestMatches(q, index, 6, 0.58);
  const top = guesses[0];
  if (top && top.s > best + 0.05) {
    const name = top.e.n;
    let fixed = await searchTitles(name).catch(() => [] as Item[]);
    await known(fixed);
    if (!fixed.length) {
      // the index itself knows these titles: show them directly
      fixed = guesses.map((g) => ({ id: g.e.id, type: g.e.t, name: g.e.n, year: g.e.y, poster: g.e.p } as Item));
    }
    const merged = dedupe([...rank(name, fixed), ...items]);
    if (normalizeEq(name, q)) return { items: merged, corrected: null };
    return { items: merged, corrected: name };
  }
  if (!items.length && /\s/.test(q)) {
    // try the longest word alone (e.g. a misspelt first word)
    const word = q.split(/\s+/).sort((a, b) => b.length - a.length)[0];
    if (word.length >= 4) {
      const alt = await searchTitles(word).catch(() => [] as Item[]);
      await known(alt);
      const scored = rank(q, alt).filter((x) => similarity(q, x.name) > 0.45);
      if (scored.length) return { items: scored, corrected: scored[0].name };
    }
  }
  return { items: rank(q, items), corrected: null };
}

// how well known each title is (IMDb votes), filled before ranking
let VOTES = new Map<string, number>();
const known = async (items: Item[]) => { VOTES = await imdbVotes(items.map((x) => x.imdbId || x.id)).catch(() => VOTES); };
// "monsters" finds "Monster", "batmans" finds "Batman"
const stem = (s: string) => s.trim().toLowerCase().replace(/(?<=\w{3})(es|s)$/, '');
// a query that is the title's first word(s) ("jojo" for "JoJo's Bizarre Adventure") is nearly as good as the whole
// title, so how well known each one is decides between them, as a person would mean it
const words = (s: string) => s.toLowerCase().replace(/['’]s\b/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const leadsWith = (q: string, name: string) => {
  const a = words(q), b = words(name);
  return a.length > 0 && a.length < b.length && a.every((w, i) => b[i] === w || (i === a.length - 1 && w.length >= 3 && b[i].startsWith(w)));
};
const closeness = (q: string, name?: string) => (name
  ? Math.max(similarity(q, name), similarity(stem(q), stem(name)), leadsWith(q, name) ? 0.9 : 0)
  : 0);

/**
 * How well known a title is: IMDb votes when known; TMDB's popularity otherwise, since TMDB search results carry no
 * IMDb id and every one of them used to count as unknown (so an obscure "Parasite" outranked the famous one).
 */
function fame(it: Item) {
  const votes = VOTES.get(it.imdbId || it.id) || 0;
  if (votes) return Math.log10(votes + 1) * 0.3;
  return Math.log10((it.popularity || 0) + 1) * 0.75;
}

/** Like a search engine: how close the title is to what was typed, plus how well known it is. */
function rank(q: string, items: Item[]) {
  return [...items]
    .map((it, i) => ({ it, s: Math.max(closeness(q, it.name), closeness(q, it.originalName), closeness(q, it.searchName)) * 2 - i * 0.003 + fame(it) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.it);
}
function dedupe(items: Item[]) {
  // the same film can come from TMDB (no IMDb id) and from Cinemeta: also match on its English name and year
  const seen = new Set<string>();
  const nameKey = (x: Item) => {
    const n = [x.searchName, x.originalName, x.name].find((s) => s && !/[֐-׿]/.test(s));
    return n && x.year ? `${x.type}|${n.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}|${x.year}` : '';
  };
  return items.filter((x) => {
    const keys = [x.imdbId || x.id, nameKey(x)].filter(Boolean);
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });
}
function normalizeEq(a: string, b: string) { return a.trim().toLowerCase() === b.trim().toLowerCase(); }
