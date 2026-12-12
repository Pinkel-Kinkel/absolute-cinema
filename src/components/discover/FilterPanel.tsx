import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../../i18n';
import { IconX } from '../Icons';

interface FilterPanelProps {
  year: string;
  years: string[];
  yearRequired?: boolean;
  onYearChange: (year: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function IconSliders() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6h16M7 12h10M10 18h4" />
    </svg>
  );
}

export function FilterPanel({ year, years, yearRequired = false, onYearChange, open, onOpenChange }: FilterPanelProps) {
  const t = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const options = useMemo(() => (yearRequired ? years : ['', ...years]), [years, yearRequired]);
  const [focusIdx, setFocusIdx] = useState(0);
  const [flip, setFlip] = useState(false);

  // Close on outside click, Escape, or Android TV Back (ac-back)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) onOpenChange(false);
    };
    const closeAndFocus = () => {
      onOpenChange(false);
      btnRef.current?.focus({ preventScroll: true });
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        closeAndFocus();
      }
    };
    const onAcBack = (e: Event) => {
      e.preventDefault();
      closeAndFocus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('ac-back', onAcBack);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('ac-back', onAcBack);
    };
  }, [open, onOpenChange]);

  // Focus currently selected year when panel opens and keep panel inside viewport
  useEffect(() => {
    if (!open) { setFlip(false); return; }
    const idx = Math.max(0, options.indexOf(year));
    setFocusIdx(idx);
    const id = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel) {
        const rect = panel.getBoundingClientRect();
        if (rect.left < 12 || rect.right > window.innerWidth - 12) setFlip(true);
      }
      const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${idx}"]`);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(id);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const moveFocus = (next: number) => {
    if (!options.length) return;
    const clamped = Math.max(0, Math.min(options.length - 1, next));
    setFocusIdx(clamped);
    const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${clamped}"]`);
    el?.focus();
    el?.scrollIntoView({ block: 'nearest' });
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveFocus(focusIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveFocus(focusIdx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moveFocus(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      moveFocus(options.length - 1);
    } else if (e.key === 'Tab') {
      onOpenChange(false);
    }
  };

  const pick = (y: string) => {
    onYearChange(y);
    onOpenChange(false);
    btnRef.current?.focus();
  };

  const hasActiveFilter = Boolean(year) && !yearRequired;

  return (
    <div className="discover-filter-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`discover-filter-btn ${open ? 'open' : ''} ${hasActiveFilter ? 'active' : ''}`}
        aria-label={t('discoverFilters')}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t('discoverFilters')}
        onClick={() => onOpenChange(!open)}
      >
        <IconSliders />
        <span className="discover-filter-label">{year || t('discoverFilters')}</span>
        {hasActiveFilter ? <span className="discover-dot" aria-hidden="true" /> : null}
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-label={t('discoverFilters')}
            className={`discover-filter-panel ${flip ? 'flip' : ''}`}
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="discover-filter-head">
              <h3>{t('discoverFilters')}</h3>
              {hasActiveFilter ? (
                <button
                  type="button"
                  className="discover-filter-clear"
                  onClick={() => pick('')}
                >
                  {t('discoverClearFilters')}
                </button>
              ) : null}
              <button
                type="button"
                className="discover-filter-close"
                aria-label={t('back')}
                onClick={() => { onOpenChange(false); btnRef.current?.focus(); }}
              >
                <IconX />
              </button>
            </div>

            <div className="discover-filter-sec">{t('discoverYear')}</div>
            <div
              ref={listRef}
              role="listbox"
              aria-label={t('discoverYear')}
              className="discover-year-list"
              onKeyDown={onListKey}
            >
              {options.map((y, idx) => {
                const selected = y === year;
                const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
                return (
                  <button
                    key={y || 'all'}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-idx={idx}
                    tabIndex={isTv || idx === focusIdx ? 0 : -1}
                    className={`discover-opt ${selected ? 'selected' : ''}`}
                    onClick={() => pick(y)}
                    onFocus={() => setFocusIdx(idx)}
                    onMouseEnter={() => setFocusIdx(idx)}
                  >
                    <span className="discover-opt-label">{y || t('discoverAllYears')}</span>
                    {selected ? <span className="discover-dot" aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
