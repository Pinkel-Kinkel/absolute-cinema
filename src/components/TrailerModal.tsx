import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { IconX } from './Icons';
import { useT } from '../i18n';
import { shouldSkipTrailer, trailerKeys } from '../lib/trailers';
import type { Lang } from '../types';

interface Player { destroy(): void; getIframe(): HTMLIFrameElement }
interface YoutubeApi { Player: new (element: HTMLElement, options: Record<string, unknown>) => Player }
type YoutubeWindow = Window & { YT?: YoutubeApi; onYouTubeIframeAPIReady?: () => void };
let apiPromise: Promise<YoutubeApi> | undefined;

function loadApi(): Promise<YoutubeApi> {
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
  const host = useRef<HTMLDivElement>(null);
  const exhausted = useRef(onExhausted);
  exhausted.current = onExhausted;
  const candidates = trailerKeys(videos).join(',');
  const [status, setStatus] = useState<'next' | 'unavailable' | null>(null);
  useEffect(() => {
    let cancelled = false;
    let player: Player | undefined;
    let index = 0;
    const keys = candidates ? candidates.split(',') : [];
    setStatus(null);
    const end = () => { if (!cancelled) { setStatus('unavailable'); exhausted.current(); } };
    const start = (api: YoutubeApi) => {
      if (cancelled || !host.current) return;
      player?.destroy();
      if (index >= keys.length) { end(); return; }
      const element = document.createElement('div');
      host.current.replaceChildren(element);
      let skipped = false;
      player = new api.Player(element, {
        host: 'https://www.youtube-nocookie.com', width: '100%', height: '100%', videoId: keys[index],
        playerVars: { autoplay: 1, rel: 0, playsinline: 1, hl: lang, cc_lang_pref: lang, origin: location.origin },
        events: {
          onReady: () => { if (!cancelled) player?.getIframe().setAttribute('title', t('trailer')); },
          onStateChange: (event: { data: number }) => { if (!cancelled && event.data === 1) setStatus(null); },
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
    };
    if (!keys.length) end();
    else loadApi().then(start).catch(() => { if (!cancelled) setStatus('unavailable'); });
    return () => { cancelled = true; player?.destroy(); };
  }, [candidates, lang]);
  return <div className="modal">
    <motion.div className="scrim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
    <motion.div className="modal-frame" role="dialog" aria-label={t('trailer')} aria-modal="true" initial={{ opacity: 0, scale: 0.9, y: 20 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95 }}>
      <div ref={host} style={{ width: '100%', height: '100%', position: 'absolute', inset: 0 }} />
      {status && <div role="status" style={{ position: 'absolute', bottom: 12, insetInline: 12, background: '#111', padding: 8, textAlign: 'center' }}>{t(status === 'next' ? 'trailerTryingNext' : 'trailerUnavailable')}</div>}
      <button className="icon-btn" style={{ position: 'absolute', top: 10, insetInlineEnd: 10, background: 'rgba(0,0,0,.6)' }} onClick={onClose} aria-label={t('back')}><IconX /></button>
    </motion.div>
  </div>;
}
