import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import './intro.css';

export const INTRO_SEEN_KEY = 'marquee-intro-seen';
export const INTRO_EXIT_START_MS = 1800; // ~2.2s total with 400ms fade
export const INTRO_FADE_MS = 400;
export const INTRO_MAX_MS = 2500; // hard ceiling across all devices
export const INTRO_REDUCED_EXIT_MS = 850;
export const INTRO_SKIP_FADE_MS = 180;

/** Plays once per app launch, skipping direct deep-links (QR pair / watch). */
export function shouldPlayIntro(hash = ''): boolean {
  const clean = hash.replace(/^#/, '').split('?')[0];
  const head = clean.split('/').filter(Boolean)[0] || '';
  if (head === 'pair' || head === 'watch' || head === 'torrent-play') return false;
  try {
    return sessionStorage.getItem(INTRO_SEEN_KEY) !== '1';
  } catch {
    return false;
  }
}

export function markIntroSeen(): void {
  try {
    sessionStorage.setItem(INTRO_SEEN_KEY, '1');
  } catch { /* ignore */ }
}

/** Keys that skip the intro (keyboard + Android TV remote OK / Select / Back). */
export function isIntroSkipKey(key: string): boolean {
  return (
    key === 'Enter' ||
    key === ' ' ||
    key === 'Spacebar' ||
    key === 'Escape' ||
    key === 'Select' ||
    key === 'MediaPlayPause'
  );
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface IntroSplashProps {
  /** True once initial server/state bootstrap has settled. */
  ready: boolean;
  /** Honors app-level reduceMotion setting in addition to OS prefers-reduced-motion. */
  reduced?: boolean;
  onDone: () => void;
}

export function IntroSplash({ ready, reduced = false, onDone }: IntroSplashProps) {
  const t = useT();
  const isReduced = reduced || prefersReducedMotion();
  const [phase, setPhase] = useState<'play' | 'exiting' | 'skipping'>('play');
  const overlayRef = useRef<HTMLDivElement>(null);
  const startedAtRef = useRef(Date.now());
  const exitingRef = useRef(false);
  const doneRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    markIntroSeen();
    onDone();
  }, [onDone]);

  const beginExit = useCallback(
    (skip = false) => {
      if (exitingRef.current) return;
      exitingRef.current = true;
      markIntroSeen();
      setPhase(skip ? 'skipping' : 'exiting');
      const fadeMs = skip ? INTRO_SKIP_FADE_MS : isReduced ? 280 : INTRO_FADE_MS;
      finishTimerRef.current = window.setTimeout(finish, fadeMs);
    },
    [finish, isReduced],
  );

  // Focus overlay so TV remote OK / keyboard Enter skips cleanly without hitting controls underneath
  useEffect(() => {
    overlayRef.current?.focus({ preventScroll: true });
    return () => {
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
    };
  }, []);

  // Hard 2.5s ceiling even if bootstrap is slow
  useEffect(() => {
    const hardExitAt = Math.max(200, INTRO_MAX_MS - (isReduced ? 280 : INTRO_FADE_MS));
    const hardTimer = window.setTimeout(() => beginExit(false), hardExitAt);
    const guardTimer = window.setTimeout(finish, INTRO_MAX_MS);
    return () => {
      window.clearTimeout(hardTimer);
      window.clearTimeout(guardTimer);
    };
  }, [beginExit, finish, isReduced]);

  // Normal completion once app is ready (~2.2s total, or ~1.15s with reduced motion)
  useEffect(() => {
    if (!ready || exitingRef.current) return;
    const targetExitAt = isReduced ? INTRO_REDUCED_EXIT_MS : INTRO_EXIT_START_MS;
    const remaining = Math.max(0, targetExitAt - (Date.now() - startedAtRef.current));
    const timer = window.setTimeout(() => beginExit(false), remaining);
    return () => window.clearTimeout(timer);
  }, [ready, isReduced, beginExit]);

  // Tap/click or keyboard/TV OK skips immediately
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isIntroSkipKey(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      beginExit(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [beginExit]);

  return (
    <div
      ref={overlayRef}
      className={`intro-overlay${isReduced ? ' reduced' : ''}${phase === 'exiting' ? ' exiting' : ''}${phase === 'skipping' ? ' skipping' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Absolute Cinema — ${t('skipIntro')}`}
      tabIndex={-1}
      onClick={() => beginExit(true)}
    >
      <div className="intro-stage">
        <div className="intro-glow" aria-hidden="true" />
        <div className="intro-figure-stage">
          <div className="intro-figure-mask">
            <img
              className="intro-figure-img"
              src="./splash-figure.png"
              alt="Absolute Cinema"
              width={381}
              height={318}
              decoding="async"
              draggable={false}
            />
          </div>
          <div className="intro-figure-rim" aria-hidden="true" />
        </div>
        <div className="intro-wordmark-block" dir="ltr">
          <div className="intro-wordmark-clip">
            <span className="intro-wordmark">ABSOLUTE CINEMA</span>
            <span className="intro-sweep" aria-hidden="true" />
          </div>
          <div className="intro-reflection-wrap" aria-hidden="true">
            <span className="intro-reflection-text">ABSOLUTE CINEMA</span>
            <div className="intro-floor" />
          </div>
        </div>
      </div>
    </div>
  );
}
