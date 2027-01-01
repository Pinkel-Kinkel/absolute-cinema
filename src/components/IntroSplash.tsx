import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import './intro.css';

// Brand ident, Netflix-style: a line of light draws the A, the A ignites in the brand gradient with a
// thin anamorphic flare, the play notch punches in, a quiet wordmark settles, and the exit flies
// through the A's opening into the app. All vector, transform/opacity only (60 fps on TV/phone).

export const INTRO_SEEN_KEY = 'ac-intro-seen';
export const INTRO_EXIT_START_MS = 1650; // draw 0-0.8s, ignite 0.75s, wordmark 1.0s, hold
export const INTRO_FADE_MS = 520; // fly-through into the app
export const INTRO_MAX_MS = 5000; // hard ceiling across all devices: a slow network must not keep the app away
export const INTRO_REDUCED_EXIT_MS = 1500; // long enough to see the mark on a TV
export const INTRO_SKIP_FADE_MS = 160;

const WORDMARK = 'ABSOLUTE CINEMA';

/** Plays once per app launch, skipping direct deep-links (QR pair / watch). */
export function shouldPlayIntro(hash = ''): boolean {
  const clean = hash.replace(/^#/, '').split('?')[0];
  const head = clean.split('/').filter(Boolean)[0] || '';
  if (head === 'pair' || head === 'watch' || head === 'torrent-play') return false;
  // TV GPUs cannot draw the animated ident smoothly (2 fps): open straight into the app
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv')) return false;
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

// The app's A mark (same geometry as BrandMarkSvg), as paths so a line of light can draw it.
// fixed (not random) so every launch looks the same
const RIBBON_COLORS = ['#ff3b3b', '#ff6b26', '#ff9f1c', '#ffb32c', '#e8202a', '#ff7a3d', '#ffc24d', '#c81e2c'];
const RIBBONS = Array.from({ length: 22 }, (_, i) => ({
  x: 38 + ((i * 37) % 24) + (i % 3) * 0.4,
  w: 0.6 + ((i * 53) % 10) / 10,
  c: RIBBON_COLORS[i % RIBBON_COLORS.length],
  d: (i * 17) % 120,
}));

const A_PATH = 'M18.7 81.5 L44.8 17.5 L55.2 17.5 L81.3 81.5 L72 81.5 L50 28 L28 81.5 Z';
const PLAY_PATH = 'M45.5 62.5 L58.8 70 L45.5 77.5 Z';

export function IntroSplash({ ready, reduced = false, onDone }: IntroSplashProps) {
  const t = useT();
  // TVs drop frames on the line-drawing ident: they get the calm version (the mark fades in, then out)
  const onTv = typeof document !== 'undefined' && (document.documentElement.classList.contains('tv') || /(Android TV|GoogleTV|AFT\w*|BRAVIA|SmartTV)/i.test(navigator.userAgent));
  const isReduced = reduced || onTv || prefersReducedMotion();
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

  // End as soon as the app is ready once the ident has landed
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
      <div className="intro-flare" aria-hidden="true" />
      {/* the fly-through: thin ribbons of light in the brand colours stream out of the A */}
      <div className="intro-ribbons" aria-hidden="true">
        {RIBBONS.map((r, i) => (
          <span key={i} style={{ left: `${r.x}%`, width: `${r.w}%`, background: r.c, animationDelay: `${r.d}ms` }} />
        ))}
      </div>
      <div className="intro-stage">
        <svg className="intro-mark" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="intro-a" x1="18" y1="16" x2="82" y2="84" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ff3b3b" />
              <stop offset="52%" stopColor="#ff6b26" />
              <stop offset="100%" stopColor="#ff9f1c" />
            </linearGradient>
            <linearGradient id="intro-play" x1="42" y1="58" x2="62" y2="76" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#ff5a2b" />
              <stop offset="100%" stopColor="#ffb32c" />
            </linearGradient>
            <linearGradient id="intro-sheen" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#fff" stopOpacity="0" />
              <stop offset="50%" stopColor="#fff" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <clipPath id="intro-a-clip"><path d={A_PATH} /></clipPath>
          </defs>
          {/* the solid A, ignited after the light has drawn it */}
          <path className="intro-a-fill" d={A_PATH} fill="url(#intro-a)" stroke="url(#intro-a)" strokeWidth="4" strokeLinejoin="round" />
          {/* a sheen that crosses the A once, clipped to the letter */}
          <g clipPath="url(#intro-a-clip)">
            <rect className="intro-sheen" x="-40" y="0" width="34" height="100" fill="url(#intro-sheen)" />
          </g>
          {/* the line of light that draws the A */}
          <path className="intro-a-line" d={A_PATH} pathLength={1} fill="none" stroke="#ffe2c4" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
          <path className="intro-play" d={PLAY_PATH} fill="url(#intro-play)" stroke="url(#intro-play)" strokeWidth="4.4" strokeLinejoin="round" />
        </svg>
        <div className="intro-word" dir="ltr">{WORDMARK}</div>
      </div>
    </div>
  );
}
