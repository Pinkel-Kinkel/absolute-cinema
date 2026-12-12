import { useEffect, type RefObject } from 'react';
import { isFocusableControl, restoreTvFocus } from './tvnav';

const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

let openModalCount = 0;

export function isModalTrapOpen(): boolean {
  return openModalCount > 0;
}

/**
 * Temporarily marks focusable elements outside `container` with tabindex="-1"
 * so both standard Tab navigation and `tvnav.ts` D-pad stay trapped inside the open modal.
 */
export function useModalFocusTrap(open: boolean, containerRef: RefObject<HTMLElement | null>) {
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
      if (prevFocused && document.contains(prevFocused) && isFocusableControl(prevFocused)) {
        try { prevFocused.focus({ preventScroll: true }); } catch { /* ignore */ }
      } else {
        restoreTvFocus(null, { immediate: true });
      }
    };
  }, [open, containerRef]);
}
