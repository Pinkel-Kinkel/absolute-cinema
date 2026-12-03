import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useLang, useT } from '../i18n';

/**
 * Before the first frame (like Stremio): the title's backdrop, and its logo filling up with light
 * from the bottom as the video gets ready.
 */
export function LoadingScreen({ name, logo, background, isPoster, torrentId, phase, progress }: {
  name: string; logo?: string; background?: string; isPoster?: boolean; torrentId?: string; phase: 'sources' | 'loading' | 'debrid'; progress: number;
}) {
  const t = useT();
  const lang = useLang();
  const [logoOk, setLogoOk] = useState(true);
  const [info, setInfo] = useState<{ peers?: number; down?: number; state?: string } | null>(null);

  useEffect(() => { setLogoOk(true); }, [logo]);

  useEffect(() => {
    if (!torrentId) return;
    let live = true;
    const tick = () => fetch(`./api/torrent/stats/${encodeURIComponent(torrentId)}`).then((r) => r.json()).then((j) => live && setInfo(j)).catch(() => {});
    tick();
    const id = setInterval(tick, 1000);
    return () => { live = false; clearInterval(id); };
  }, [torrentId]);

  const line = phase === 'debrid'
    ? (lang === 'he' ? 'מכין את הקובץ ב-Real-Debrid…' : 'Preparing the file on Real-Debrid…')
    : phase === 'sources'
      ? t('loadFindingSources')
      : torrentId
        ? info?.state === 'streaming' && info.peers
          ? `${t('loadPeers')} ${info.peers} · ${((info.down || 0) / 1024 / 1024).toFixed(1)} MB/s`
          : t('loadConnecting')
        : t('loadStarting');
  const p = Math.max(0.04, Math.min(1, progress));
  const clip = { clipPath: `inset(${(1 - p) * 100}% 0 0 0)` };

  return (
    <motion.div className="load-screen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.5 } }} transition={{ duration: 0.35 }}>
      {background ? <img className="load-bg" src={background} alt="" style={isPoster ? { objectPosition: 'center 22%' } : undefined} /> : null}
      <div className="load-center">
        <div className="load-fill">
          {logo && logoOk ? (
            <>
              <img className="load-logo base" src={logo} alt="" onError={() => setLogoOk(false)} />
              <img className="load-logo lit" src={logo} alt={name} style={clip} />
            </>
          ) : (
            <>
              <div className="load-name base">{name}</div>
              <div className="load-name lit" style={clip}>{name}</div>
            </>
          )}
        </div>
        {/* no status text under the title: the filling logo is the progress, as the user asked */}
        <span className="sr-only" aria-live="polite">{line}</span>
      </div>
    </motion.div>
  );
}
