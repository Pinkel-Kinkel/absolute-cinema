import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import './downloads.css';
import { navigate } from '../router';
import { toast } from '../components/ui';
import { rdBlocked } from '../api/sources';
import { supportsDownloads, startSeasonDownload, startDownload, listDownloads, pauseDownload, deleteDownload, restartDownload, getDownloadPlayback, type DownloadItem } from '../lib/downloads';

type Request = Parameters<typeof startDownload>[0];
/** Download arrow, drawn like the app's other line icons. */
export function IconDownload() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>;
}

/** One action button like the title page's others; it starts the download and opens Downloads. */
export function DownloadButton({ request, disabled = false, compact = false, action = false, variant, label, seasonRequests }: { request: Request; disabled?: boolean; compact?: boolean; action?: boolean; variant?: 'full-width' | 'icon-only' | 'season'; label?: string; seasonRequests?: Request[] }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!supportsDownloads()) return null;
  // nothing to download yet (not out, or only a cinema recording): no button at all rather than a dead one
  if (disabled) return null;
  compact = compact || variant === 'icon-only' || variant === 'season';
  const text = busy ? t('downloadPreparing') : error ? t('downloadFailed') : label || (variant === 'season' ? t('downloadSeason') : t('download'));
  return (
    <button type="button" className={action ? 'dp-action dl-action' : compact ? 'icon-btn dl-icon-btn' : `btn btn-glass${variant === 'full-width' ? ' dp-download-full' : ''}`}  disabled={disabled || busy} aria-label={text} title={text} aria-busy={busy} onClick={async () => {
      setBusy(true); setError(false);
      try {
        if (variant === 'season') {
          const result = await startSeasonDownload(seasonRequests || []);
          if (result.failed || !result.started) {
            setError(true);
            if (rdBlocked()) toast(t('rdBlocked'), undefined, 9000);
            return;
          }
        } else await startDownload(request);
        navigate('/downloads');
      }
      catch (e) {
        setError(true);
        // Real-Debrid refusing every torrent: tell the real reason instead of a bare "failed"
        if ((e as Error)?.message === 'download_rd_blocked') toast(t('rdBlocked'), undefined, 9000);
        // only copies bigger than the chosen download quality: ask before downloading that much
        const big = /^download_too_big:([d.]+)/.exec((e as Error)?.message || '');
        if (big) {
          setError(false);
          toast(t('downloadTooBig').replace('{gb}', big[1]), {
            label: t('downloadAnyway'),
            run: () => { void startDownload({ ...request, allowLarge: true }).then(() => navigate('/downloads')).catch(() => setError(true)); },
          }, 12000);
        }
      }
      finally { setBusy(false); }
    }}>{action ? <span className="dp-action-icon"><IconDownload /></span> : <IconDownload />}{compact ? null : action ? <span className="dp-action-label">{text}</span> : text}</button>
  );
}

export function Downloads() {
  const t = useT();
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [playback, setPlayback] = useState<{ url: string; name: string; tracks: { lang: string; url: string }[] } | null>(null);
  const supported = supportsDownloads();
  useEffect(() => {
    if (!supported) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const next = await listDownloads(); if (live) { setItems(next); setError(false); } }
      catch { if (live) setError(true); }
      if (live) timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [supported]);
  useEffect(() => () => { playback?.tracks.forEach(track => URL.revokeObjectURL(track.url)); }, [playback]);
  const action = async (item: DownloadItem, operation: () => Promise<unknown>) => {
    setBusy(item.id); setError(false);
    try { await operation(); setItems(await listDownloads()); }
    catch { setError(true); }
    finally { setBusy(null); }
  };
  const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0, bytes / 1024 ** 2).toFixed(0)} MB`;
  return <div className="page-pad dl-page">
    <h1 className="page-title">{t('downloads')}</h1>
    {!supported ? <p className="dl-muted">{t('downloadsUnsupported')}</p> : <>
      {error && <p className="dl-error" role="alert">{t('downloadError')}</p>}
      {playback && <div className="dl-player">
        <button className="btn btn-glass btn-sm" onClick={() => setPlayback(null)}>{t('back')}</button>
        <h2 dir="auto">{playback.name}</h2>
        <video key={playback.url} src={playback.url} poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" controls autoPlay playsInline crossOrigin="anonymous" onError={() => setError(true)}>
          {playback.tracks.map((track, i) => <track key={track.lang} kind="subtitles" src={track.url} srcLang={track.lang === 'heb' ? 'he' : 'en'} label={track.lang === 'heb' ? t('hebrew') : t('english')} default={i === 0} />)}
        </video>
      </div>}
      {!items.length && <div className="empty dl-empty">
        <IconDownload />
        <p>{t('downloadsEmpty')}</p>
        <a className="btn btn-primary btn-sm" href="#/">{t('home')}</a>
      </div>}
      <div className="dl-list">
        {items.map(item => {
          const status = item.status === 'completed' ? t('downloadReady') : item.status === 'paused' ? t('downloadPaused') : item.status === 'failed' ? t('downloadFailed') : t('download');
          return <article key={item.id} className={`dl-item ${item.status}`}>
            <div className="dl-poster">{item.posterUrl ? <img src={item.posterUrl} alt="" /> : null}</div>
            <div className="dl-body">
              <h2 dir="auto">{item.meta.title}</h2>
              <p className="dl-status">{status} · <span dir="ltr">{size(item.downloadedBytes)}{item.totalBytes > 0 ? ` / ${size(item.totalBytes)}` : ''}</span></p>
              {item.status === 'downloading' && <div className="dl-bar" role="progressbar" aria-label={t('download')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((item.progress || 0) * 100)}><span style={{ width: `${Math.round((item.progress || 0) * 100)}%` }} /></div>}
              {item.status === 'completed' && <p className="dl-muted">{item.subtitleLanguages.length ? `${t('subtitles')}: ${item.subtitleLanguages.map(lang => lang === 'heb' ? t('hebrew') : t('english')).join(' · ')}` : t('downloadNoSubtitles')}</p>}
              <div className="dl-actions">
                {item.status === 'completed' && <button className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void action(item, async () => {
                  const media = await getDownloadPlayback(item);
                  setPlayback({ url: media.url, name: item.meta.title, tracks: media.subtitles.map(sub => ({ lang: sub.lang, url: URL.createObjectURL(new Blob([sub.content], { type: 'text/vtt' })) })) });
                })}>{t('play')}</button>}
                {item.status === 'downloading' && <button className="btn btn-glass btn-sm" disabled={busy !== null} onClick={() => void action(item, () => pauseDownload(item.id))}>{t('downloadPause')}</button>}
                {(item.status === 'paused' || item.status === 'failed') && <button className="btn btn-glass btn-sm" disabled={busy !== null} onClick={() => void action(item, () => restartDownload(item))}>{t('downloadRestart')}</button>}
                <button className="btn btn-glass btn-sm" disabled={busy !== null} onClick={() => void action(item, async () => { if (playback?.name === item.meta.title) setPlayback(null); await deleteDownload(item.id); })}>{item.status === 'completed' ? t('downloadDelete') : t('downloadCancel')}</button>
              </div>
            </div>
          </article>;
        })}
      </div>
      {items.length ? <p className="dl-muted dl-foot">{t('downloadSubtitlesHint')} {t('downloadPauseHint')}</p> : null}
    </>}
  </div>;
}
