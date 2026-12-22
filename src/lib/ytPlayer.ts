// Muted background trailers (title page hero, hover previews) on the YouTube embed, done cleanly:
// shown only once YouTube reports it is really playing (no stutter while it buffers), looped by seeking
// back instead of a 'playlist' (which adds previous/next buttons), and unmutable with a real button.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { isTizenApp } from './tizen.ts';
import { isTrailerOrigin, relayTrailerUrl } from './ytRelay.ts';

export function backgroundTrailerUrl(videoId: string, opts: { start?: number; lang?: string } = {}): string {
  const p = new URLSearchParams({
    autoplay: '1', mute: '1', controls: '0', playsinline: '1', modestbranding: '1', rel: '0',
    iv_load_policy: '3', fs: '0', disablekb: '1', cc_load_policy: '0', enablejsapi: '1',
  });
  if (opts.start) p.set('start', String(opts.start));
  if (opts.lang) p.set('hl', opts.lang);
  if (typeof location !== 'undefined' && /^https?:\/\//i.test(location.origin)) p.set('origin', location.origin);
  if (isTizenApp()) return relayTrailerUrl(videoId, p);
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${p.toString()}`;
}

function send(frame: HTMLIFrameElement | null, func: string, args: unknown[] = []) {
  frame?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
}

/**
 * Follows a background trailer iframe: `playing` turns true a moment after YouTube says it plays
 * (its own buttons fade by then); `error` when it cannot be embedded; `setMuted` toggles the sound.
 */
export function useBackgroundTrailer(frame: RefObject<HTMLIFrameElement>, key: string | null, opts: { revealDelayMs?: number; loopFrom?: number } = {}) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  const [muted, setMutedState] = useState(true);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  useEffect(() => {
    setPlaying(false); setError(false); setMutedState(true);
    if (!key) return;
    let reveal = 0;
    const onMsg = (e: MessageEvent) => {
      if (typeof e.data !== 'string' || !isTrailerOrigin(e.origin) || e.source !== frame.current?.contentWindow) return;
      let d: any;
      try { d = JSON.parse(e.data); } catch { return; }
      const state = d?.event === 'onStateChange' ? d.info : d?.event === 'infoDelivery' ? d.info?.playerState : undefined;
      if (state === 1 && !reveal) reveal = window.setTimeout(() => setPlaying(true), optsRef.current.revealDelayMs ?? 600);
      if (state === 0) { send(frame.current, 'seekTo', [optsRef.current.loopFrom ?? 0, true]); send(frame.current, 'playVideo'); }
      if (d?.event === 'onError') setError(true);
    };
    window.addEventListener('message', onMsg);
    let tries = 0;
    const ping = window.setInterval(() => {
      frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*');
      if (++tries > 30) window.clearInterval(ping);
    }, 400);
    return () => { window.removeEventListener('message', onMsg); window.clearInterval(ping); window.clearTimeout(reveal); };
  }, [key, frame]);
  const setMuted = (m: boolean) => { send(frame.current, m ? 'mute' : 'unMute'); if (!m) send(frame.current, 'setVolume', [80]); setMutedState(m); };
  return { playing, error, muted, setMuted };
}
