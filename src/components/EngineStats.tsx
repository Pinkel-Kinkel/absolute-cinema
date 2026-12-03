import { useEffect, useState } from 'react';
import { useT } from '../i18n';

interface Stats { state: string; name?: string; size?: number; progress?: number; peers?: number; webSeeds?: number; down?: number; up?: number; pieces?: number; pieceLength?: number; have?: number[] }

const mb = (b = 0) => (b / 1024 / 1024).toFixed(b > 10 * 1024 * 1024 ? 0 : 1);

/** What the BitTorrent engine is doing for this film, refreshed every second. */
export function EngineStats({ torrentId, position, duration }: { torrentId: string; position: number; duration: number }) {
  const t = useT();
  const [s, setS] = useState<Stats | null>(null);
  useEffect(() => {
    let live = true;
    const tick = () => fetch(`./api/torrent/stats/${encodeURIComponent(torrentId)}`).then((r) => r.json()).then((j) => live && setS(j)).catch(() => {});
    tick();
    const id = setInterval(tick, 1000);
    return () => { live = false; clearInterval(id); };
  }, [torrentId]);

  if (!s || s.state !== 'streaming') return (<><h4>{t('engineStats')}</h4><div className="pl-opt muted">{t('connecting')}</div></>);
  const at = duration ? position / duration : 0;
  return (
    <>
      <h4>{t('engineStats')}</h4>
      <div className="engine-grid">
        <div><b>{s.peers}</b><span>{t('peers')}</span></div>
        <div><b>{s.webSeeds}</b><span>{t('webSeeds')}</span></div>
        <div><b dir="ltr">{mb(s.down)} MB/s</b><span>{t('speed2')}</span></div>
        <div><b>{Math.round((s.progress || 0) * 100)}%</b><span>{t('downloaded')}</span></div>
      </div>
      <h4>{t('pieces')} <small dir="ltr">({s.pieces} × {Math.round((s.pieceLength || 0) / 1024)} KB)</small></h4>
      <div className="engine-pieces" dir="ltr">
        {(s.have || []).map((v, i) => <span key={i} style={{ opacity: 0.15 + (v / 100) * 0.85 }} />)}
        <i style={{ left: `${at * 100}%` }} />
      </div>
      <p className="party-hint" style={{ marginTop: 8 }} dir="auto">{s.name} · {mb(s.size)} MB</p>
    </>
  );
}
