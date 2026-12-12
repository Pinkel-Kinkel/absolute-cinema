import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { useT } from '../i18n';
import { useModalFocusTrap } from '../lib/modalTrap';
import { IconX } from './Icons';

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  useModalFocusTrap(open, boxRef);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => cancelBtnRef.current?.focus({ preventScroll: true }), 40);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }
    };
    const onAcBack = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (!busy) onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('ac-back', onAcBack);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('ac-back', onAcBack);
    };
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <motion.div
      className="modal pg-modal"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={title || message}
    >
      <div className="scrim" onClick={() => { if (!busy) onCancel(); }} />
      <motion.div
        ref={boxRef}
        className="pg-dialog-card"
        initial={{ y: 20, scale: 0.96 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 12, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <button
          type="button"
          className="icon-btn pg-dialog-close"
          onClick={onCancel}
          disabled={busy}
          aria-label={t('back')}
        >
          <IconX />
        </button>
        {title ? <h2 className="pg-dialog-title">{title}</h2> : null}
        <p className="pg-dialog-desc">{message}</p>
        <div className="pg-dialog-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="btn btn-glass"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel || t('accountCancel')}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'set-btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel || t('confirm')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
