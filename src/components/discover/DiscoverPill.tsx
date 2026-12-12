import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

export interface PillOption {
  value: string;
  label: string;
  sub?: string;
}

interface DiscoverPillProps {
  ariaLabel: string;
  displayValue: string;
  value: string;
  options: PillOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: string) => void;
  highlighted?: boolean;
  disabled?: boolean;
}

function ChevronDown({ open }: { open: boolean }) {
  return (
    <svg
      className={`discover-chev ${open ? 'open' : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function DiscoverPill({
  ariaLabel,
  displayValue,
  value,
  options,
  open,
  onOpenChange,
  onChange,
  highlighted = false,
  disabled = false,
}: DiscoverPillProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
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

  // Focus selected item, scroll it into view, and flip alignment if menu overflows viewport
  useEffect(() => {
    if (!open) { setFlip(false); return; }
    const sel = Math.max(0, options.findIndex((o) => o.value === value));
    setFocusIdx(sel);
    const id = requestAnimationFrame(() => {
      const menu = listRef.current;
      if (menu) {
        const rect = menu.getBoundingClientRect();
        if (rect.left < 12 || rect.right > window.innerWidth - 12) setFlip(true);
      }
      const item = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${sel}"]`);
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(id);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const moveFocus = (next: number) => {
    if (!options.length) return;
    const clamped = (next + options.length) % options.length;
    setFocusIdx(clamped);
    const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${clamped}"]`);
    el?.focus();
    el?.scrollIntoView({ block: 'nearest' });
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) onOpenChange(true);
    }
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

  const select = (v: string) => {
    onChange(v);
    onOpenChange(false);
    btnRef.current?.focus();
  };

  return (
    <div className="discover-pill-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`discover-pill ${open ? 'open' : ''} ${highlighted ? 'active' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => !disabled && onOpenChange(!open)}
        onKeyDown={onTriggerKey}
      >
        <span className="discover-pill-text">{displayValue}</span>
        <ChevronDown open={open} />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            id={listId}
            ref={listRef}
            role="listbox"
            aria-label={ariaLabel}
            className={`discover-menu ${flip ? 'flip' : ''}`}
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            onKeyDown={onListKey}
          >
            {options.map((opt, idx) => {
              const selected = opt.value === value;
                const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
                return (
                  <button
                    key={opt.value + ':' + idx}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-idx={idx}
                    tabIndex={isTv || idx === focusIdx ? 0 : -1}
                    className={`discover-opt ${selected ? 'selected' : ''}`}
                    onClick={() => select(opt.value)}
                    onFocus={() => setFocusIdx(idx)}
                    onMouseEnter={() => setFocusIdx(idx)}
                  >
                  <span className="discover-opt-main">
                    <span className="discover-opt-label">{opt.label}</span>
                    {opt.sub ? <small className="discover-opt-sub">{opt.sub}</small> : null}
                  </span>
                  {selected ? <span className="discover-dot" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
