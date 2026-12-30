import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import { IconPause, IconPlay, IconX } from './Icons';
import { tFor, useT } from '../i18n';
import { buildTrailerPlayerVars, nextTrailerTimeState, resolveTrailerRemoteAction, shouldSkipTrailer, trailerKeys } from '../lib/trailers';
export { buildTrailerPlayerVars, nextTrailerTimeState, resolveTrailerRemoteAction, type TrailerRemoteAction } from '../lib/trailers';
import { isFocusableControl, restoreTvFocus, setTvPlayerViewport } from '../lib/tvnav';
import { isTizenApp } from '../lib/tizen';
import { RelayPlayer } from '../lib/ytRelay';
import type { Lang } from '../types';

interface Player {
  destroy(): void;
  getIframe(): HTMLIFrameElement;
  playVideo?(): void;
  pauseVideo?(): void;
  seekTo?(seconds: number, allowSeekAhead?: boolean): void;
  getCurrentTime?(): number;
  getDuration?(): number;
  getPlayerState?(): number;
}
interface YoutubeApi { Player: new (element: HTMLElement, options: Record<string, unknown>) => Player }
type YoutubeWindow = Window & { YT?: YoutubeApi; onYouTubeIframeAPIReady?: () => void };
let apiPromise: Promise<YoutubeApi> | undefined;

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function loadApi(): Promise<YoutubeApi> {
  if (isTizenApp()) return Promise.resolve({ Player: RelayPlayer });
  const win = window as YoutubeWindow;
  if (win.YT?.Player) return Promise.resolve(win.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YoutubeApi>((resolve, reject) => {
    const previous = win.onYouTubeIframeAPIReady;
    const script = document.createElement('script');
    const timeout = window.setTimeout(() => finish(new Error('YouTube API timeout')), 15000);
    const ready = () => {
      try { previous?.(); } finally { finish(); }
    };
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      if (win.onYouTubeIframeAPIReady === ready) win.onYouTubeIframeAPIReady = previous;
      if (error || !win.YT?.Player) {
        script.remove();
        reject(error || new Error('YouTube API unavailable'));
      } else resolve(win.YT);
    };
    win.onYouTubeIframeAPIReady = ready;
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => finish(new Error('YouTube API unavailable'));
    document.head.appendChild(script);
  }).catch(error => { apiPromise = undefined; throw error; });
  return apiPromise;
}

export function TrailerModal({ videos, lang, onClose, onExhausted }: {
  videos: string[]; lang: Lang; onClose(): void; onExhausted(): void;
}) {
  const t = useT();
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const host = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLButtonElement>(null);
  const playerRef = useRef<Player | undefined>(undefined);
  const exhausted = useRef(onExhausted);
  exhausted.current = onExhausted;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const candidates = trailerKeys(videos).join(',');
  const [status, setStatus] = useState<'next' | 'unavailable' | null>(null);
  // YouTube's frame is a white box until its player loads: keep the black one until then
  const [shown, setShown] = useState(false);
  useEffect(() => { const id = window.setTimeout(() => setShown(true), 6000); return () => window.clearTimeout(id); }, []);
  const [playing, setPlaying] = useState(true);
  const playingRef = useRef(true);
  playingRef.current = playing;
  const [hudVisible, setHudVisible] = useState(isTv);
  const [osd, setOsd] = useState<string | null>(null);
  const [timeState, setTimeState] = useState<{ cur: number; dur: number }>({ cur: 0, dur: 0 });
  const timeRef = useRef(timeState);
  timeRef.current = timeState;
  const hudTimerRef = useRef<number>(0);
  const osdTimerRef = useRef<number>(0);

  const showHud = useCallback((keepOpen = false) => {
    if (!isTv) return;
    setHudVisible(true);
    window.clearTimeout(hudTimerRef.current);
    if (!keepOpen) {
      hudTimerRef.current = window.setTimeout(() => {
        if (playingRef.current) setHudVisible(false);
      }, 2600);
    }
  }, [isTv]);
  const showHudRef = useRef(showHud);
  showHudRef.current = showHud;

  const flashOsd = useCallback((text: string) => {
    if (!isTv) return;
    setOsd(text);
    window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsd(null), 950);
  }, [isTv]);
  const flashOsdRef = useRef(flashOsd);
  flashOsdRef.current = flashOsd;

  const togglePlayPause = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    let state: number | undefined;
    try { state = p.getPlayerState?.(); } catch { /* Player not ready yet. */ }
    const currentlyPlaying = state !== undefined ? (state === 1 || state === 3) : playingRef.current;
    if (currentlyPlaying) {
      try { p.pauseVideo?.(); } catch { /* ignore */ }
      setPlaying(false);
      showHudRef.current(true);
      flashOsdRef.current('❚❚');
    } else {
      try { p.playVideo?.(); } catch { /* ignore */ }
      setPlaying(true);
      showHudRef.current(false);
      flashOsdRef.current('▶');
    }
  }, []);
  const togglePlayPauseRef = useRef(togglePlayPause);
  togglePlayPauseRef.current = togglePlayPause;

  const seekBy = useCallback((delta: number) => {
    const p = playerRef.current;
    if (!p?.seekTo) return;
    let cur = timeRef.current.cur;
    let dur = timeRef.current.dur;
    try {
      const liveCur = p.getCurrentTime?.();
      const liveDur = p.getDuration?.();
      if (typeof liveCur === 'number' && Number.isFinite(liveCur)) cur = liveCur;
      if (typeof liveDur === 'number' && Number.isFinite(liveDur)) dur = liveDur;
    } catch { /* Player not ready yet. */ }
    const next = dur > 0 ? Math.max(0, Math.min(dur - 0.5, cur + delta)) : Math.max(0, cur + delta);
    try { p.seekTo(next, true); } catch { /* ignore */ }
    const nextTime = nextTrailerTimeState(timeRef.current, next, dur);
    timeRef.current = nextTime;
    setTimeState(nextTime);
    showHudRef.current(!playingRef.current);
    flashOsdRef.current(delta > 0 ? `+${delta}s` : `${delta}s`);
  }, []);
  const seekByRef = useRef(seekBy);
  seekByRef.current = seekBy;

  useLayoutEffect(() => {
    if (!isTv) return;
    setTvPlayerViewport(true);
    return () => { setTvPlayerViewport(false); };
  }, [isTv]);

  // Mount/recreate the YouTube player ONLY when the candidate video IDs, language, or TV mode actually change.
  // Never depend on `t` (useT) or mutable UI state/callbacks, or any HUD/time tick will destroy & reload the iframe.
  useEffect(() => {
    let cancelled = false;
    let player: Player | undefined;
    let index = 0;
    const keys = candidates ? candidates.split(',') : [];
    const titleLabel = tFor(lang, 'trailer');
    const origin = typeof location !== 'undefined' ? location.origin : '';
    setStatus(null);
    const end = () => { if (!cancelled) { setStatus('unavailable'); exhausted.current(); } };
    const start = (api: YoutubeApi) => {
      if (cancelled || !host.current) return;
      try { player?.destroy(); } catch { /* ignore */ }
      playerRef.current = undefined;
      if (index >= keys.length) { end(); return; }
      const element = document.createElement('div');
      host.current.replaceChildren(element);
      let skipped = false;
      player = new api.Player(element, {
        host: 'https://www.youtube-nocookie.com', width: '100%', height: '100%', videoId: keys[index],
        playerVars: buildTrailerPlayerVars(lang, isTv, origin),
        events: {
          onReady: () => {
            if (cancelled || !player) return;
            setShown(true);
            const iframe = player.getIframe?.();
            if (iframe) {
              iframe.setAttribute('title', titleLabel);
              if (isTv) iframe.setAttribute('tabindex', '-1');
            }
            if (isTv) {
              try { player.playVideo?.(); } catch { /* ignore */ }
              showHudRef.current(false);
            }
          },
          onStateChange: (event: { data: number }) => {
            if (cancelled) return;
            if (event.data === 1) {
              setStatus((prev) => (prev === null ? prev : null));
              setPlaying(true);
              if (isTv) showHudRef.current(false);
            } else if (event.data === 2) {
              setPlaying(false);
              if (isTv) showHudRef.current(true);
            } else if (event.data === 0 && isTv) {
              onCloseRef.current();
            }
          },
          onError: (event: { data: number }) => {
            if (cancelled || skipped) return;
            if (!shouldSkipTrailer(event.data)) { setStatus('unavailable'); return; }
            skipped = true;
            index++;
            setStatus('next');
            // Replace the player to ignore repeated errors from the failed video.
            queueMicrotask(() => start(api));
          },
        },
      });
      playerRef.current = player;
    };
    if (!keys.length) end();
    else loadApi().then(start).catch(() => { if (!cancelled) setStatus('unavailable'); });
    return () => {
      cancelled = true;
      try { player?.destroy(); } catch { /* ignore */ }
      playerRef.current = undefined;
      window.clearTimeout(hudTimerRef.current);
      window.clearTimeout(osdTimerRef.current);
    };
  }, [candidates, lang, isTv]);

  // Poll YouTube current time ONLY while the TV HUD is visible (no idle timer work during playback).
  useEffect(() => {
    if (!isTv || !hudVisible) return;
    const sync = () => {
      const p = playerRef.current;
      if (!p) return;
      try {
        const cur = p.getCurrentTime?.() ?? 0;
        const dur = p.getDuration?.() ?? 0;
        setTimeState((prev) => nextTrailerTimeState(prev, cur, dur));
      } catch { /* Player not ready yet. */ }
    };
    sync();
    const id = window.setInterval(sync, 250);
    return () => window.clearInterval(id);
  }, [isTv, hudVisible]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      if (isTv) focusRef.current?.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('.modal .icon-btn')?.focus({ preventScroll: true });
    });
    const onBack = (e: Event) => { if (e.defaultPrevented) return; e.preventDefault(); onCloseRef.current(); };
    const onKey = (e: KeyboardEvent) => {
      const action = resolveTrailerRemoteAction(e.key);
      if (action === 'close') {
        e.preventDefault(); e.stopPropagation();
        if (!e.repeat) onCloseRef.current();
        return;
      }
      if (!isTv || !action) return;
      e.preventDefault();
      e.stopPropagation();
      if (action === 'toggle-play') { if (!e.repeat) togglePlayPauseRef.current(); }
      else if (action === 'play') {
        if (!e.repeat) {
          try { playerRef.current?.playVideo?.(); } catch { /* ignore */ }
          setPlaying(true); showHudRef.current(false); flashOsdRef.current('▶');
        }
      } else if (action === 'pause') {
        if (!e.repeat) {
          try { playerRef.current?.pauseVideo?.(); } catch { /* ignore */ }
          setPlaying(false); showHudRef.current(true); flashOsdRef.current('❚❚');
        }
      } else if (action === 'seek-back') seekByRef.current(-10);
      else if (action === 'seek-fwd') seekByRef.current(10);
      else if (action === 'show-hud') showHudRef.current(!playingRef.current);
    };
    window.addEventListener('ac-back', onBack);
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('ac-back', onBack);
      window.removeEventListener('keydown', onKey, true);
      if (prev && document.contains(prev) && isFocusableControl(prev)) {
        prev.focus({ preventScroll: true });
      } else {
        restoreTvFocus(null, { immediate: true });
      }
    };
  }, [isTv]);

  const progressPct = timeState.dur > 0 ? Math.max(0, Math.min(100, (timeState.cur / timeState.dur) * 100)) : 0;

  const modalNode = isTv ? (
    <div className="modal tv-trailer-modal">
      <div
        className="modal-frame tv-trailer-frame"
        role="dialog"
        aria-label={t('trailer')}
        aria-modal="true"
        onClick={togglePlayPause}
      >
        <div ref={host} className="tv-trailer-host" />
        <button
          ref={focusRef}
          type="button"
          className="tv-trailer-anchor"
          aria-label={t('trailer')}
          onClick={(e) => { e.stopPropagation(); togglePlayPause(); }}
        />
        {osd ? <div className="tv-trailer-osd" dir="ltr">{osd}</div> : null}
        {hudVisible ? (
          <div className="tv-trailer-hud">
            <div className="tv-trailer-bar-row" dir="ltr">
              <span className="tv-trailer-play-icon" aria-hidden="true">
                {playing ? <IconPause width={26} height={26} /> : <IconPlay width={26} height={26} />}
              </span>
              <div className="tv-trailer-track">
                <div className="tv-trailer-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span className="tv-trailer-time">
                {fmtTime(timeState.cur)}{timeState.dur > 0 ? ` / ${fmtTime(timeState.dur)}` : ''}
              </span>
            </div>
            <div className="tv-trailer-hints">
              <span>OK · {playing ? (lang === 'he' ? 'השהה' : 'Pause') : t('play')}</span>
              <span>◀ ▶ · 10s</span>
              <span>Back · {t('back')}</span>
            </div>
          </div>
        ) : null}
        {status && <div role="status" className="tv-trailer-status">{t(status === 'next' ? 'trailerTryingNext' : 'trailerUnavailable')}</div>}
      </div>
    </div>
  ) : (
    <div className="modal">
      <motion.div className="scrim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
      <motion.div className="modal-frame" role="dialog" aria-label={t('trailer')} aria-modal="true" initial={{ opacity: 0, scale: 0.9, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }}>
        <div ref={host} style={{ width: '100%', height: '100%', position: 'absolute', inset: 0, opacity: shown ? 1 : 0, transition: 'opacity .25s' }} />
        {status && <div role="status" style={{ position: 'absolute', bottom: 12, insetInline: 12, background: '#111', padding: 8, textAlign: 'center' }}>{t(status === 'next' ? 'trailerTryingNext' : 'trailerUnavailable')}</div>}
      </motion.div>
      {/* in the corner of the screen: inside the frame it covered YouTube's own settings button */}
      <button className="icon-btn" style={{ position: 'absolute', top: 'max(16px, env(safe-area-inset-top))', insetInlineEnd: 16, zIndex: 92, background: 'rgba(0,0,0,.6)' }} onClick={onClose} aria-label={t('back')}><IconX /></button>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modalNode, document.body) : modalNode;
}
