import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { getStreams, type StreamResult } from '../api/addons';
import { rankStreams } from '../lib/streams';
import { useStore } from '../store';
import { useLang, useT } from '../i18n';
import type { Kind, Lang, StreamInfo } from '../types';
import { IconAlert, IconPuzzle, IconX } from './Icons';
import { Spinner } from './ui';
import { navigate } from '../router';
import { isFocusableControl, restoreTvFocus } from '../lib/tvnav';

export function audioTags(s: StreamInfo, t: ReturnType<typeof useT>, anime: boolean) {
  const tags: { text: string; cls?: string }[] = [];
  if (anime) {
    if (s.audio === 'dual') tags.push({ text: `${t('japanese')} + ${t('english')}`, cls: 'good' });
    else if (s.audioLangs.includes('en')) tags.push({ text: t('english') });
    else tags.push({ text: t('japanese'), cls: 'good' });
  } else if (s.audio === 'dub') tags.push({ text: t('dubbed'), cls: 'warn' });
  else if (s.audio === 'multi' || s.audio === 'dual') tags.push({ text: t('dual'), cls: 'good' });
  else tags.push({ text: t('original'), cls: 'good' });
  return tags;
}

export function useStreams(type: Kind, videoId: string | null, ctx: { originalLang?: string; anime?: boolean }) {
  const addons = useStore((s) => s.settings.addons);
  const [res, setRes] = useState<StreamResult | null>(null);
  useEffect(() => {
    if (!videoId) return;
    let live = true;
    setRes(null);
    getStreams(type, videoId, ctx).then((r) => live && setRes(r)).catch(() => live && setRes({ streams: [], streamAddons: 0, failed: 1 }));
    return () => { live = false; };
  }, [type, videoId, addons.join('|'), ctx.originalLang, ctx.anime]); // eslint-disable-line react-hooks/exhaustive-deps
  return res;
}

export function NoSources({ res }: { res: StreamResult }) {
  const t = useT();
  const lang = useLang();
  if (!res.streamAddons) {
    return (
      <div className="empty">
        <IconPuzzle />
        <h4>{t('noAddons')}</h4>
        <p>{t('addAddonHint')}</p>
        <button className="btn btn-glass btn-sm" onClick={() => navigate('/settings')}>{t('goSettings')}</button>
      </div>
    );
  }
  // copies were found, only not for a device without the app's own engine
  if (res.streams.length) {
    return (
      <div className="empty">
        <IconAlert />
        <h4>{t('needRd')}</h4>
        <p>{t('needRdHint')}</p>
        <button className="btn btn-glass btn-sm" onClick={() => navigate('/settings/sources')}>{t('goSettings')}</button>
      </div>
    );
  }
  return (
    <div className="empty">
      <IconAlert />
      <h4>{t(res.failed && !res.streams.length ? 'sourcesDown' : 'noStreams')}</h4>
      {res.failed && !res.streams.length ? <p>{t('sourcesDownHint')}</p> : null}
    </div>
  );
}

export function SourcesSheet({ open, onClose, type, videoId, title, anime, originalLang, onPick, seriesId }: {
  seriesId?: string; open: boolean; onClose: () => void; type: Kind; videoId: string | null; title: string; anime: boolean; originalLang?: string;
  onPick: (s: StreamInfo) => void;
}) {
  const t = useT();
  const lang = useLang();
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const animeAudio = useStore((s) => (seriesId && s.seriesPrefs[seriesId]?.audio) || s.settings.animeAudio);
  const res = useStreams(type, open ? videoId : null, { originalLang, anime });
  const [q, setQ] = useState<number | 'all'>('all');
  const [audio, setAudio] = useState<'all' | 'ja' | 'en'>('all');

  const playable = useMemo(() => rankStreams((res?.streams || []).filter((s) => s.url), { audio: anime ? animeAudio : undefined }), [res, anime, animeAudio]);
  const qualities = useMemo(() => [...new Set(playable.map((s) => s.quality))].sort((a, b) => b - a), [playable]);
  const shown = playable.filter((s) => (q === 'all' || s.quality === q) && (audio === 'all' || s.audioLangs.includes(audio)));
  const hiddenTorrents = (res?.streams || []).filter((s) => !s.url).length;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>('.sheet .source, .sheet .filters button, .sheet .icon-btn');
      first?.focus({ preventScroll: true });
    });
    const onBack = (e: Event) => { if (e.defaultPrevented) return; e.preventDefault(); onClose(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault(); e.stopPropagation(); onClose();
      }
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
  }, [open, onClose]);

  const sheetContent = (
    <>
      <div className="sheet-head">
        <h3>{t('sources')}<div className="muted" style={{ fontSize: 13, fontWeight: 500 }}>{title}</div></h3>
        <button className="icon-btn" onClick={onClose} aria-label={t('back')}><IconX /></button>
      </div>
      <div className="sheet-body">
        {!res ? (
          <div className="center muted" style={{ paddingTop: 40 }}><Spinner />{t('loadingSources')}</div>
        ) : !playable.length ? (
          <>
            <NoSources res={res} />
            {hiddenTorrents ? <p className="tip-line center">{hiddenTorrents} · {t('notPlayable')}</p> : null}
          </>
        ) : (
          <>
            <div className="filters">
              <button className={q === 'all' ? 'active' : ''} onClick={() => setQ('all')}>{t('all')}</button>
              {qualities.map((x) => (
                <button key={x} className={q === x ? 'active' : ''} onClick={() => setQ(x)}>{x === 2160 ? '4K' : x ? `${x}p` : '?'}</button>
              ))}
            </div>
            {anime && (
              <div className="filters">
                {(['all', 'ja', 'en'] as const).map((a) => (
                  <button key={a} className={audio === a ? 'active' : ''} onClick={() => setAudio(a)}>
                    {a === 'all' ? t('all') : a === 'ja' ? t('japanese') : t('english')}
                  </button>
                ))}
              </div>
            )}
            {shown.map((s, i) => {
              const inner = (
                <>
                  <span className={`q-badge q${s.quality}`}>{s.qualityLabel || 'SD'}</span>
                  <span>
                    <span className="source-title">{s.title || s.name}</span>
                    <span className="source-tags">
                      {audioTags(s, t, anime).map((x) => <span key={x.text} className={`tag ${x.cls || ''}`}>{x.text}</span>)}
                      {s.sizeLabel ? <span className="tag">{s.sizeLabel}</span> : null}
                      {s.hdr ? <span className="tag">{s.hdr}</span> : null}
                      {s.codec ? <span className="tag">{s.codec}</span> : null}
                      <span className="tag">{s.addon}</span>
                    </span>
                  </span>
                </>
              );
              return isTv ? (
                <button key={s.url! + i} type="button" className="source" onClick={() => onPick(s)}>
                  {inner}
                </button>
              ) : (
                <motion.button
                  key={s.url! + i}
                  className="source"
                  onClick={() => onPick(s)}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i, 12) * 0.025 }}
                >
                  {inner}
                </motion.button>
              );
            })}
          </>
        )}
      </div>
    </>
  );

  // TV: plain elements with zero Framer Motion spring/stagger overhead during video playback
  if (isTv) {
    if (!open) return null;
    return (
      <>
        <div className="scrim" onClick={onClose} />
        <aside className="sheet">{sheetContent}</aside>
      </>
    );
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="scrim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside
            className="sheet"
            initial={{ x: sheetFrom(lang), opacity: 0.5 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: sheetFrom(lang), opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 40 }}
          >
            {sheetContent}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

export const sheetFrom = (lang?: Lang) => ((lang ? lang === 'he' : document.documentElement.dir === 'rtl') ? '-100%' : '100%');

export function rememberPick(videoId: string, s: StreamInfo) {
  try { sessionStorage.setItem('ac-pick', JSON.stringify({ videoId, s })); } catch { /* ignore */ }
}
export function takePick(videoId: string): StreamInfo | null {
  try {
    const raw = sessionStorage.getItem('ac-pick');
    if (!raw) return null;
    const j = JSON.parse(raw);
    sessionStorage.removeItem('ac-pick');
    return j.videoId === videoId ? j.s : null;
  } catch { return null; }
}
