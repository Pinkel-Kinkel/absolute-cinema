import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../../i18n';
import { isTV } from '../../lib/tvnav';
import { usePhoneLayout } from '../../components/MobileTabs';
import { IconCheck, IconX } from '../../components/Icons';
import { Segmented, Switch, toast } from '../../components/ui';
import { isBackKey } from './groups';

const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

let openModalCount = 0;

export function isSettingsModalOpen(): boolean {
  return openModalCount > 0 || Boolean(document.querySelector('.spot-modal-wrap'));
}

export function isTvMode(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('tv') || isTV();
}

/**
 * Temporarily marks focusable elements outside `container` with tabindex="-1"
 * so both standard Tab navigation and `tvnav.ts` D-pad stay trapped inside the open modal.
 */
export function useModalFocusTrap(open: boolean, containerRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    openModalCount += 1;
    const prevFocused = document.activeElement as HTMLElement | null;
    const saved = new Map<HTMLElement, string | null>();

    const applyTrap = () => {
      const box = containerRef.current;
      if (!box) return;
      const all = document.querySelectorAll<HTMLElement>(FOCUSABLE_SEL);
      all.forEach((el) => {
        if (box.contains(el)) return;
        if (el.tabIndex < 0) return;
        saved.set(el, el.getAttribute('tabindex'));
        el.setAttribute('tabindex', '-1');
      });
    };

    const raf = requestAnimationFrame(applyTrap);
    return () => {
      cancelAnimationFrame(raf);
      openModalCount = Math.max(0, openModalCount - 1);
      saved.forEach((prev, el) => {
        if (prev === null) el.removeAttribute('tabindex');
        else el.setAttribute('tabindex', prev);
      });
      if (prevFocused && document.contains(prevFocused)) {
        try { prevFocused.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    };
  }, [open, containerRef]);
}

export function SettingsCard({
  title,
  description,
  badge,
  danger = false,
  className = '',
  children,
}: {
  title?: string;
  description?: string;
  badge?: ReactNode;
  danger?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`set-card${danger ? ' set-card-danger' : ''}${className ? ` ${className}` : ''}`}>
      {title || description || badge ? (
        <header className="set-card-head">
          <div className="set-card-head-text">
            {title ? <h3 className="set-card-title">{title}</h3> : null}
            {description ? <p className="set-card-desc">{description}</p> : null}
          </div>
          {badge ? <div className="set-card-badge">{badge}</div> : null}
        </header>
      ) : null}
      <div className="set-card-body">{children}</div>
    </section>
  );
}

export function SettingsRow({
  title,
  description,
  control,
  stacked = false,
  onRowClick,
  className = '',
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  stacked?: boolean;
  onRowClick?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={`set-item${stacked ? ' is-stacked' : ''}${onRowClick ? ' is-clickable' : ''}${className ? ` ${className}` : ''}`}
      onClick={onRowClick ? (e) => {
        const target = e.target as HTMLElement;
        if (target.closest('button, a, input, select, label')) return;
        onRowClick();
      } : undefined}
    >
      {title || description ? (
        <div className="set-item-info">
          {title ? <div className="set-item-title">{title}</div> : null}
          {description ? <p className="set-item-desc">{description}</p> : null}
        </div>
      ) : null}
      {control ? <div className="set-item-ctrl">{control}</div> : null}
      {children}
    </div>
  );
}

export function SettingsSwitchRow({
  title,
  description,
  checked,
  onChange,
  note,
}: {
  title: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  note?: string;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      onRowClick={() => onChange(!checked)}
      control={<Switch on={checked} onChange={onChange} label={title} />}
    >
      {note ? <p className="set-item-note">{note}</p> : null}
    </SettingsRow>
  );
}

function ChevronDown() {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export function SettingsSelectRow<T extends string>({
  id,
  title,
  description,
  value,
  options,
  onChange,
}: {
  id: string;
  title: string;
  description?: string;
  value: T;
  options: { value: T; label: string; sub?: string }[];
  onChange: (v: T) => void;
}) {
  const t = useT();
  const isPhone = usePhoneLayout();
  const tv = isTvMode();
  const useListPicker = tv || (isPhone && options.length > 3);
  const [open, setOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalFocusTrap(open, sheetRef);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => {
      activeBtnRef.current?.focus({ preventScroll: true });
    }, 30);
    const onKey = (e: KeyboardEvent) => {
      if (isBackKey(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if (!tv && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const list = sheetRef.current?.querySelectorAll<HTMLButtonElement>('.set-choice-opt');
        if (!list?.length) return;
        const arr = [...list];
        const idx = arr.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        const next = e.key === 'ArrowDown'
          ? arr[(idx + 1 + arr.length) % arr.length]
          : arr[(idx - 1 + arr.length) % arr.length];
        next?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, tv]);

  const current = options.find((o) => o.value === value) || options[0];

  return (
    <>
      <SettingsRow
        title={title}
        description={description}
        control={useListPicker ? (
          <button
            type="button"
            className="set-select-btn"
            onClick={() => setOpen(true)}
            aria-haspopup="listbox"
            aria-expanded={open}
          >
            <span className="set-select-val">{current?.label}</span>
            <ChevronDown />
          </button>
        ) : (
          <Segmented
            id={id}
            value={value}
            onChange={onChange}
            options={options.map((o) => ({ value: o.value, label: o.label }))}
          />
        )}
      />

      <AnimatePresence>
        {open ? (
          <div className="set-choice-wrap" role="dialog" aria-modal="true" aria-label={title}>
            <motion.div
              className="scrim"
              onClick={() => setOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            />
            <motion.div
              ref={sheetRef}
              className="set-choice-sheet"
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.16 }}
            >
              <div className="set-choice-head">
                <h4>{title}</h4>
                <button
                  type="button"
                  className="icon-btn"
                  tabIndex={tv ? -1 : 0}
                  onClick={() => setOpen(false)}
                  aria-label={t('back')}
                >
                  <IconX />
                </button>
              </div>
              <div className="set-choice-list" role="listbox" aria-label={title}>
                {options.map((o) => {
                  const selected = o.value === value;
                  return (
                    <button
                      key={o.value}
                      ref={selected ? activeBtnRef : undefined}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`set-choice-opt${selected ? ' on' : ''}`}
                      onClick={() => {
                        onChange(o.value);
                        setOpen(false);
                      }}
                    >
                      <span className="set-choice-opt-text">
                        <b>{o.label}</b>
                        {o.sub ? <small>{o.sub}</small> : null}
                      </span>
                      <span className="set-choice-ck">{selected ? <IconCheck width={18} height={18} /> : null}</span>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </>
  );
}

export function SettingsSliderRow({
  title,
  description,
  value,
  min,
  max,
  step,
  defaultValue,
  format,
  onChange,
}: {
  title: string;
  description?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const t = useT();
  const tv = isTvMode();
  const canReset = defaultValue !== undefined && Math.abs(value - defaultValue) > step / 4;

  return (
    <SettingsRow
      title={title}
      description={description}
      control={(
        <div className="set-slider-ctrl">
          <span className="set-val-pill" dir="ltr">{format(value)}</span>
          <input
            type="range"
            dir="ltr"
            className="set-range"
            min={min}
            max={max}
            step={step}
            value={value}
            aria-label={title}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          {canReset && !tv ? (
            <button
              type="button"
              className="set-reset-link"
              onClick={() => onChange(defaultValue!)}
            >
              {t('subReset')}
            </button>
          ) : null}
        </div>
      )}
    />
  );
}

export function KeyFieldRow({
  label,
  hint,
  value,
  test,
  onSave,
  secret = false,
}: {
  label: string;
  hint: string;
  value: string;
  test: (k: string) => Promise<boolean>;
  onSave: (v: string) => void;
  secret?: boolean;
}) {
  const t = useT();
  const [v, setV] = useState(value);
  const [state, setState] = useState<'idle' | 'checking' | 'ok' | 'bad'>(value ? 'ok' : 'idle');

  useEffect(() => {
    setV(value);
    setState(value ? 'ok' : 'idle');
  }, [value]);

  const save = async () => {
    const k = v.trim();
    if (!k) {
      onSave('');
      setState('idle');
      return;
    }
    setState('checking');
    const ok = await test(k);
    setState(ok ? 'ok' : 'bad');
    if (ok) {
      onSave(k);
      toast(t('saved'));
    }
  };

  return (
    <SettingsRow
      stacked
      title={(
        <span className="set-key-head">
          <span>{label}</span>
          <span className={`set-status-pill${state === 'ok' ? ' ok' : state === 'bad' ? ' bad' : ''}`}>
            {state === 'ok' ? t('statusConnected') : state === 'bad' ? '✕' : t('statusNotSet')}
          </span>
        </span>
      )}
      description={hint}
    >
      <div className="field set-key-field">
        <input
          className="input"
          type={secret ? 'password' : 'text'}
          autoComplete="off"
          value={v}
          onChange={(e) => { setV(e.target.value); setState('idle'); }}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
          spellCheck={false}
          dir="ltr"
          placeholder="••••••••"
          aria-label={label}
        />
        <button
          type="button"
          className="btn btn-glass btn-sm set-field-btn"
          onClick={() => void save()}
          disabled={state === 'checking'}
        >
          {state === 'checking' ? '…' : t('save')}
        </button>
      </div>
      {state === 'bad' ? <div className="key-state bad">✕</div> : null}
    </SettingsRow>
  );
}
