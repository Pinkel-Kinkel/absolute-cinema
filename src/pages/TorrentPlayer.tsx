import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../i18n';
import { navigate } from '../router';
import { runMode } from '../api/backendClient';
import { IconPlay, IconX } from '../components/Icons';
import { allProgress, fileToB64, openTorrent, removeProgress, sourceOf, takePending, type TorrentProgress } from '../lib/torrents';

interface TFile { i: number; name: string; path: string; size: number; video: boolean; browser: boolean }
interface Opened { id: string; name: string; size: number; files: TFile[] }
interface Recent { id: string; name: string; magnet?: string; torrentB64?: string; at: number }

const RECENT_KEY = 'marquee-recent-torrents';
const fmt = (b: number) => (b > 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
const loadRecent = (): Recent[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };

export function playTorrentHref(id: string, file: TFile) {
  return `/torrent-play/${id}/${file.i}?name=${encodeURIComponent(file.name)}`;
}

/** Open any magnet link or .torrent file and stream a video from it (like Stremio's torrent playback). */
export function TorrentPlayerPage() {
  const t = useT();
  const [magnet, setMagnet] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [opened, setOpened] = useState<Opened | null>(null);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);

  const [progress, setProgress] = useState<TorrentProgress[]>(allProgress);

  const open = async (body: { magnet?: string; torrentB64?: string }, name?: string, autoplay = false) => {
    setBusy(true); setErr(''); setOpened(null);
    try {
      const j = await openTorrent(body);
      // a single video: play it right away
      const vids = j.files.filter((f) => f.video);
      if (autoplay && vids.length === 1) { navigate(playTorrentHref(j.id, vids[0])); return; }
      setOpened(j);
      const entry: Recent = { id: j.id, name: j.name || name || j.id, ...body, at: Date.now() };
      const list = [entry, ...loadRecent().filter((x) => x.id !== j.id)].slice(0, 8);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* full */ }
      setRecent(list);
    } catch {
      setErr(t('torrentFailed'));
    }
    setBusy(false);
  };

  const fromFile = async (f?: File) => {
    if (!f) return;
    open({ torrentB64: await fileToB64(f) }, f.name.replace(/\.torrent$/i, ''), true);
  };

  // a magnet link pasted, or a .torrent file dropped, anywhere in the app
  useEffect(() => {
    const p = takePending();
    if (p) { if (p.magnet) setMagnet(p.magnet); open(p, undefined, true); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const resume = async (p: TorrentProgress) => {
    const src = p.source || sourceOf(p.id);
    if (src) { setBusy(true); await openTorrent(src).catch(() => {}); setBusy(false); }
    navigate(`/torrent-play/${p.id}/${p.file}?name=${encodeURIComponent(p.name)}`);
  };

  const videos = (opened?.files || []).filter((f) => f.video).sort((a, b) => b.size - a.size);
  const others = (opened?.files || []).filter((f) => !f.video);

  return (
    <div className="page-pad torrent-page">
      <h1 className="page-title">{t('torrentPlayer')}</h1>
      <p className="set-hint" style={{ maxWidth: 640 }}>{t('torrentHint')}</p>
      {runMode !== 'server' ? <p className="tip-line">{t('torrentComputerOnly')}</p> : null}

      <div className="set-section">
        <div className="field" style={{ flexWrap: 'wrap' }}>
          <input className="input" dir="ltr" placeholder="magnet:?xt=urn:btih:…" value={magnet} onChange={(e) => setMagnet(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && magnet.trim() && open({ magnet }, undefined, true)} style={{ minWidth: 240 }} />
          <button className="btn btn-accent btn-sm" style={{ height: 42 }} disabled={busy || !magnet.trim()} onClick={() => open({ magnet }, undefined, true)}>{t('torrentOpen')}</button>
          <label className="btn btn-glass btn-sm" style={{ height: 42, cursor: 'pointer' }}>
            {t('torrentFile')}
            <input type="file" accept=".torrent,application/x-bittorrent" hidden onChange={(e) => { fromFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
        {busy ? <div className="muted" style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 12 }}><div className="spinner" style={{ margin: 0, width: 22, height: 22 }} />{t('torrentOpening')}</div> : null}
        {err ? <div className="key-state bad" style={{ marginTop: 12 }}>{err}</div> : null}
      </div>

      {progress.length && !opened ? (
        <div className="set-section">
          <h3>{t('torrentContinue')}</h3>
          {progress.slice(0, 8).map((p) => (
            <div key={p.id + p.file} className="tfile">
              <button className="grow" style={{ textAlign: 'start' }} onClick={() => resume(p)}>
                <b dir="auto">{p.name}</b>
                <span className="tprog"><span style={{ width: `${Math.min(100, (p.position / (p.duration || 1)) * 100)}%` }} /></span>
              </button>
              <button className="btn btn-primary btn-sm" onClick={() => resume(p)}><IconPlay />{t('resume')}</button>
              <button className="icon-btn" aria-label="remove" onClick={() => { removeProgress(p.id, p.file); setProgress(allProgress()); }}><IconX /></button>
            </div>
          ))}
        </div>
      ) : null}

      <AnimatePresence>
        {opened ? (
          <motion.div className="set-section" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
            <h3 dir="auto">{opened.name}</h3>
            <p className="set-hint"><span dir="ltr">{fmt(opened.size)}</span> · {opened.files.length} {t('torrentFiles')} · <span dir="ltr">{opened.id.slice(0, 12)}…</span></p>
            {videos.map((f) => (
              <div key={f.i} className="tfile">
                <div className="grow">
                  <b dir="auto">{f.name}</b>
                  <span>{fmt(f.size)}{!f.browser ? ` · ${t('torrentNotBrowser')}` : ''}</span>
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => navigate(playTorrentHref(opened.id, f))}><IconPlay />{t('torrentPlay')}</button>
              </div>
            ))}
            {others.length ? <p className="set-hint" style={{ marginTop: 10 }} dir="auto">{others.slice(0, 6).map((f) => f.name).join(' · ')}{others.length > 6 ? ' …' : ''}</p> : null}
          </motion.div>
        ) : null}
      </AnimatePresence>

      {recent.length && !opened && !busy ? (
        <div className="set-section">
          <h3>{t('torrentRecent')}</h3>
          {recent.map((r) => (
            <div key={r.id} className="tfile">
              <button className="grow" style={{ textAlign: 'start' }} onClick={() => open(r.magnet ? { magnet: r.magnet } : { torrentB64: r.torrentB64 }, r.name)}>
                <b dir="auto">{r.name}</b>
                <span>{new Date(r.at).toLocaleDateString()}</span>
              </button>
              <button className="icon-btn" aria-label="remove" onClick={() => { const l = recent.filter((x) => x.id !== r.id); setRecent(l); try { localStorage.setItem(RECENT_KEY, JSON.stringify(l)); } catch { /* */ } }}><IconX /></button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
