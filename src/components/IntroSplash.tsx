import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useT } from '../i18n';
import './intro.css';

export const INTRO_SEEN_KEY = 'ac-intro-seen';
export const INTRO_EXIT_START_MS = 1600; // >= 1.4s theatrical reveal; ~1.98s total with fade
export const INTRO_FADE_MS = 380;
export const INTRO_MAX_MS = 2500; // hard ceiling across all devices
export const INTRO_REDUCED_EXIT_MS = 800;
export const INTRO_SKIP_FADE_MS = 160;

const WORDMARK = 'ABSOLUTE CINEMA';
const WORDMARK_CHARS = Array.from(WORDMARK);
const WORDMARK_MID = (WORDMARK_CHARS.length - 1) / 2;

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
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const startedAtRef = useRef(Date.now());
  const exitingRef = useRef(false);
  const doneRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    markIntroSeen();
    onDoneRef.current();
  }, []);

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

  // Hard ceiling even if bootstrap is slow
  useEffect(() => {
    const hardExitAt = Math.max(200, INTRO_MAX_MS - (isReduced ? 280 : INTRO_FADE_MS));
    const hardTimer = window.setTimeout(() => beginExit(false), hardExitAt);
    const guardTimer = window.setTimeout(finish, INTRO_MAX_MS);
    return () => {
      window.clearTimeout(hardTimer);
      window.clearTimeout(guardTimer);
    };
  }, [beginExit, finish, isReduced]);

  // End as soon as the app is ready once the minimum reveal beat has landed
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
      <div className="intro-beam-wrap" aria-hidden="true">
        <div className="intro-aperture" />
        <div className="intro-beam" />
        <div className="intro-beam-core" />
      </div>
      <div className="intro-vignette" aria-hidden="true" />
      <div className="intro-grain" aria-hidden="true" />

      <div className="intro-stage">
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
          <div className="intro-figure-veil" aria-hidden="true" />
          <div className="intro-lens-glint" aria-hidden="true" />
        </div>

        <div className="intro-rule" aria-hidden="true" />

        <div className="intro-wordmark-block" dir="ltr">
          <div className="intro-wordmark-clip">
            <span className="intro-wordmark" aria-label={WORDMARK}>
              {WORDMARK_CHARS.map((ch, i) =>
                ch === ' ' ? (
                  <span key={i} className="intro-space" aria-hidden="true">
                    {'\u00A0'}
                  </span>
                ) : (
                  <span
                    key={i}
                    className="intro-ch"
                    style={
                      {
                        '--d': `${Math.round(Math.abs(i - WORDMARK_MID) * 26)}ms`,
                      } as CSSProperties
                    }
                  >
                    {ch}
                  </span>
                ),
              )}
            </span>

            <span className="intro-sweep-layer" aria-hidden="true">
              <span className="intro-sweep-text">
                {WORDMARK_CHARS.map((ch, i) =>
                  ch === ' ' ? (
                    <span key={i} className="intro-space">
                      {'\u00A0'}
                    </span>
                  ) : (
                    <span key={i} className="intro-ch-mask">
                      {ch}
                    </span>
                  ),
                )}
              </span>
              <span className="intro-sweep" />
            </span>
          </div>

          <div className="intro-reflection-wrap" aria-hidden="true">
            <span className="intro-reflection-text">{WORDMARK}</span>
            <div className="intro-floor" />
          </div>
        </div>

        <div className={`intro-progress${ready ? ' ready' : ''}`} aria-hidden="true">
          <div className="intro-progress-bar" />
        </div>
      </div>
    </div>
  );
}
