import { useCallback, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useLang, useT } from '../i18n';
import type { SubtitleTrack } from '../types';
import { IconBack, IconCheck, IconFwd } from './Icons';
import { isDubMatch, orderSubs, pickMenuSubTrack } from '../lib/subs';

/** "1080p · BluRay · Wizdom" out of a release file name. */
export function describeSub(s: SubtitleTrack) {
  const n = s.label;
  const parts: string[] = [];
  const res = /(2160p|4k|1080p|720p|576p|480p)/i.exec(n)?.[1];
  if (res) parts.push(res.toLowerCase() === '4k' ? '4K' : res.toLowerCase());
  const src = /(blu-?ray|bdrip|brrip|web-?dl|webrip|web|hdtv|dvdrip|dvd|hdrip|remux)/i.exec(n)?.[1];
  if (src) {
    const m = src.toLowerCase().replace('-', '');
    parts.push(m === 'bluray' || m === 'bdrip' || m === 'brrip' ? 'BluRay' : m === 'webdl' ? 'WEB-DL' : m === 'webrip' ? 'WEBRip' : m === 'web' ? 'WEB' : m === 'remux' ? 'Remux' : m.toUpperCase());
  }
  if (/remaster/i.test(n)) parts.push('Remastered');
  const from = s.id.startsWith('wizdom-') ? 'Wizdom' : /^ktuvit/i.test(n) || /\[KTUVIT\]/i.test(s.id) ? 'Ktuvit' : /^\d+$/.test(s.id) ? 'OpenSubtitles' : '';
  if (from) parts.push(from);
  return parts.length ? parts.join(' · ') : null;
}

type View = 'main' | 'timing' | 'size' | 'pos';

export interface AutoTranslateMenuProps {
  available: boolean;
  targets?: readonly ('he' | 'en')[];
  target?: 'he' | 'en';
  active: boolean;
  status: 'idle' | 'loading' | 'translating' | 'ready' | 'error';
  done: number;
  total: number;
  error: string | null;
  onSelect: (target: 'he' | 'en') => void;
  onRetry: () => void;
}

export function SubtitleMenu(props: {
  tracks: SubtitleTrack[] | null;
  selected: SubtitleTrack | null;
  choose: (s: SubtitleTrack | null) => void;
  audio: string; // 'ja' | 'en' for anime, otherwise 'orig'
  anime: boolean;
  syncNote: { offset: number; ratio: number } | null;
  subErr?: string | null;
  searching?: boolean;
  autoTranslate?: AutoTranslateMenuProps;
  offset: number;
  /** Offsets of the timing families detected for this subtitle (0 = as shown); more than one → offer a switch. */
  timingOptions?: number[];
  setOffset: (fn: (o: number) => number) => void;
  size: number;
  setSize: (v: number) => void;
  position: number;
  setPosition: (v: number) => void;
  onLocalFile?: (f: File) => void;
}) {
  const t = useT();
  const uiLang = useLang();
  const isTv = typeof document !== 'undefined' && document.documentElement.classList.contains('tv');
  const [view, setView] = useState<View>('main');
  // TV: switching views unmounts the focused button; land on the new view's back button, or back on the tool
  // that opened the subview (never on <body>)
  const lastView = useRef<View>('main');
  const viewNodeRef = useRef<HTMLDivElement | null>(null);
  const focusView = useCallback((node: HTMLDivElement | null) => {
    viewNodeRef.current = node;
    if (!node || !document.documentElement.classList.contains('tv')) return;
    const v = node.dataset.view as View;
    const from = lastView.current;
    lastView.current = v;
    if (v === from) return; // first mount: the player focuses the menu itself
    const target = node.querySelector<HTMLElement>(v === 'main' ? `[data-sm-view="${from}"]` : '.sm-back')
      || node.querySelector<HTMLElement>('button:not([disabled])');
    target?.focus({ preventScroll: true });
  }, []);
  // TV: Reset hides itself on click; hand focus to .sm-back so it never drops to <body>
  const focusBackOnTv = () => {
    if (isTv) viewNodeRef.current?.querySelector<HTMLElement>('.sm-back')?.focus({ preventScroll: true });
  };
  const { tracks, selected, choose, autoTranslate: auto } = props;
  const autoActive = !!auto?.active;
  const hasActiveSubs = !!selected || autoActive;
  const langName = (L: 'heb' | 'eng') => (L === 'heb' ? t('hebrew') : t('english'));
  // the same online file often comes twice (two sources): keep one; never collapse distinct embedded tracks
  const listOf = (L: 'heb' | 'eng') => {
    const seen = new Set<string>();
    return orderSubs((tracks || []).filter((s) => s.lang === L), props.audio)
      .filter((s) => {
        if (s.embedded) return true;
        const k = s.label.toLowerCase().replace(/^(ktuvit|wizdom) · /, '').replace(/\.(srt|vtt|ass|sub)$/, '');
        return seen.has(k) ? false : (seen.add(k), true);
      });
  };
  const syncState = !selected ? null : selected.synced ? t('subMatchesFile') : props.syncNote ? t('subAutoSynced') : null;

  const autoPct = auto && auto.total > 0 ? Math.min(99, Math.max(1, Math.round((auto.done / auto.total) * 100))) : 0;
  const autoBusy = autoActive && (auto?.status === 'loading' || auto?.status === 'translating');
  const autoError = autoActive && auto?.status === 'error';

  const renderAutoRow = (key: string, target: 'he' | 'en') => (
    <div key={key} className={`sm-lang ${autoActive && (auto?.target || 'he') === target ? 'on' : ''}`}>
      <button
        className="sm-row"
        onClick={() => { if (autoError && (auto?.target || 'he') === target) auto!.onRetry(); else auto!.onSelect(target); }}
      >
        <span className="ck">{autoActive && (auto?.target || 'he') === target ? <IconCheck /> : null}</span>
        <span className="grow">
          <b>{target === 'he' ? t('subAutoTranslate') : `${t('english')} · ${t('subAutoTranslatedTag')}`}</b>
          {autoActive && (auto?.target || 'he') === target ? (
            <span className="sm-auto-meta">
              <span className="sm-auto-badge">{t('subAutoTranslatedTag')}</span>
              {autoBusy ? (
                <small>{autoPct > 0 ? `${t('subAutoTranslating')} ${autoPct}%` : t('subAutoTranslating')}</small>
              ) : null}
            </span>
          ) : props.searching ? (
            <small>{t('subSearching')}</small>
          ) : null}
        </span>
      </button>
      {autoError && (auto?.target || 'he') === target ? (
        <div className="sm-err sm-err-row" role="alert">
          <span>{auto!.error || t('subAutoTranslateFailed')}</span>
          <button className="person-link sm-link" onClick={() => auto!.onRetry()}>{t('retry')}</button>
        </div>
      ) : null}
    </div>
  );

  const rtl = uiLang === 'he';
  const header = (title: string) => (
    <button className="sm-back" onClick={() => setView('main')}>
      {rtl ? <IconFwd width={18} height={18} /> : <IconBack width={18} height={18} />}
      <span>{title}</span>
    </button>
  );

  const body = (
    <>
        {view === 'main' && (
          <>
            <h4>{t('subtitles')}</h4>
            <button className="sm-row" onClick={() => choose(null)}>
              <span className="ck">{!hasActiveSubs ? <IconCheck /> : null}</span>
              <span className="grow"><b>{t('off')}</b></span>
            </button>
            {(['heb', 'eng'] as const).map((L) => {
              const list = listOf(L);
              const target = L === 'heb' ? 'he' : 'en';
              if (!list.length && auto?.available && (auto.targets || ['he']).includes(target)) {
                return renderAutoRow(`${L}-auto`, target);
              }
              const on = !autoActive && selected?.lang === L;
              const best = pickMenuSubTrack(list, L, props.audio, tracks || []);
              const dubHint = L === 'eng' && on && !!selected && props.audio === 'en' && isDubMatch(selected, tracks || []);
              return (
                <div key={L} className="sm-group">
                  <div className={`sm-lang ${on ? 'on' : ''} ${list.length ? '' : 'sm-unavailable'}`}>
                    <button className="sm-row" disabled={!list.length} onClick={() => { const pick = on && selected ? selected : best; if (pick) choose({ ...pick }); }}>
                      <span className="ck">{on ? <IconCheck /> : null}</span>
                      <span className="grow">
                        <b>{langName(L)}</b>
                        {!list.length ? <small>{tracks && !props.searching ? t('noSubs') : (tracks ? t('subSearching') : t('loading'))}</small> : null}
                        {dubHint ? <small>{uiLang === 'he' ? 'מותאם לדיבוב' : t('dubSubs')}</small> : null}
                      </span>
                    </button>
                    {on && props.subErr ? <div className="sm-err">{props.subErr}</div> : null}
                  </div>
                  {autoActive && (auto?.target || 'he') === target && auto?.available ? renderAutoRow(`${L}-auto-active`, target) : null}
                </div>
              );
            })}
            <div className={`sm-tools ${hasActiveSubs ? 'cols-3' : ''}`}>
              {hasActiveSubs ? (
                <button data-sm-view="timing" onClick={() => setView('timing')}>
                  <span>{t('subSync')}</span>
                  <b dir="ltr">{props.offset > 0 ? '+' : ''}{props.offset.toFixed(2)}s</b>
                </button>
              ) : null}
              <button data-sm-view="size" onClick={() => setView('size')}>
                <span>{t('subSize')}</span>
                <b dir="ltr">{Math.round(props.size * 100)}%</b>
              </button>
              <button data-sm-view="pos" onClick={() => setView('pos')}>
                <span>{t('subPosition')}</span>
                <b dir="ltr">{Math.round(props.position)}%</b>
              </button>
            </div>
          </>
        )}


        {view === 'timing' && (
          <>
            {header(t('subSync'))}
            {syncState ? <p className="party-hint">{syncState}{props.syncNote && !selected?.synced ? ` (${props.syncNote.offset > 0 ? '+' : ''}${props.syncNote.offset.toFixed(2)}s)` : ''}</p> : null}
            <div className="sm-stepper">
              <button onClick={() => props.setOffset((o) => Math.round((o - 0.25) * 100) / 100)}>
                <b>−0.25</b><small>{t('earlier')}</small>
              </button>
              <div className="val" dir="ltr">{props.offset > 0 ? '+' : ''}{props.offset.toFixed(2)}s</div>
              <button onClick={() => props.setOffset((o) => Math.round((o + 0.25) * 100) / 100)}>
                <b>+0.25</b><small>{t('later')}</small>
              </button>
            </div>
            {(props.timingOptions?.length || 0) > 1 ? (
              <button className="btn btn-glass btn-sm" style={{ width: '100%', margin: '10px 0 4px' }} onClick={() => {
                const opts = props.timingOptions!;
                const i = opts.findIndex((o) => Math.abs(o - props.offset) < 0.3);
                const next = opts[(i + 1) % opts.length];
                props.setOffset(() => next);
              }}>{t('subOtherTiming')} ({props.offset > 0 ? '+' : ''}{props.offset.toFixed(1)}s)</button>
            ) : null}
            <div className="sm-foot">
              <span className="muted">G / H</span>
              {props.offset !== 0 ? <button className="person-link sm-link" onClick={() => { props.setOffset(() => 0); focusBackOnTv(); }}>{t('subReset')}</button> : null}
            </div>
          </>
        )}

        {view === 'size' && (
          <>
            {header(t('subSize'))}
            <div className="sm-size">
              <button className="sm-step-btn" onClick={() => props.setSize(Math.max(0.5, Math.round((props.size - 0.05) * 100) / 100))} aria-label="-">−</button>
              <input type="range" min={0.5} max={1.8} step={0.05} value={props.size} onChange={(e) => props.setSize(Number(e.target.value))} />
              <button className="sm-step-btn" onClick={() => props.setSize(Math.min(1.8, Math.round((props.size + 0.05) * 100) / 100))} aria-label="+">+</button>
            </div>
            <div className="sm-foot">
              <span className="muted" dir="ltr">{Math.round(props.size * 100)}% · + / −</span>
              {Math.abs(props.size - 1) > 0.001 ? <button className="person-link sm-link" onClick={() => { props.setSize(1); focusBackOnTv(); }}>{t('subReset')}</button> : null}
            </div>
          </>
        )}

        {view === 'pos' && (
          <>
            {header(t('subPosition'))}
            <div className="sm-stepper">
              <button onClick={() => props.setPosition(Math.max(2, props.position - 2))}>
                <b>↓</b><small>{t('subLower')}</small>
              </button>
              <div className="val" dir="ltr">{Math.round(props.position)}%</div>
              <button onClick={() => props.setPosition(Math.min(30, props.position + 2))}>
                <b>↑</b><small>{t('subHigher')}</small>
              </button>
            </div>
            <div className="sm-size" style={{ paddingTop: 4 }}>
              <input type="range" min={2} max={30} step={2} value={props.position} onChange={(e) => props.setPosition(Number(e.target.value))} />
            </div>
            <div className="sm-foot">
              <span className="muted" dir="ltr">{Math.round(props.position)}%</span>
              {props.position !== 8 ? <button className="person-link sm-link" onClick={() => { props.setPosition(8); focusBackOnTv(); }}>{t('subReset')}</button> : null}
            </div>
          </>
        )}
    </>
  );

  // TV: skip AnimatePresence exit delay so subview focus handoff is immediate and zero-RAF
  if (isTv) {
    return (
      <>
        <div key={view} ref={focusView} data-view={view}>{body}</div>
      </>
    );
  }

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={view} ref={focusView} data-view={view} initial={{ opacity: 0, x: (rtl ? -1 : 1) * (view === 'main' ? -12 : 12) }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
        {body}
      </motion.div>
    </AnimatePresence>
  );
}
