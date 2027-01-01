import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useLang, useT } from '../i18n';
import { navigate, titleHref, watchHref, withPlay } from '../router';
import { useStore } from '../store';
import { localizeSaved } from '../api/meta';
import type { Item } from '../types';
import {
  canRequestSystemNotifications,
  checkReleaseAlertsNow,
  clearAllAlerts,
  dismissAlert,
  formatAlertDate,
  formatAlertMessage,
  getReleaseWatchSnapshot,
  markAlertRead,
  markAllAlertsRead,
  requestSystemNotificationPermission,
  startReleaseWatcher,
  subscribeReleaseWatch,
  type ReleaseAlert,
  type WatchedReleaseEntry,
} from '../lib/releaseWatch';
import { IconPlay, IconX } from './Icons';
import { Img } from './ui';
import './notificationsBoard.css';

function IconBell() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function IconRefresh() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function watchReasonLabel(reason: WatchedReleaseEntry['reason'], t: ReturnType<typeof useT>): string {
  switch (reason) {
    case 'unreleased': return t('alertsReasonUnreleased');
    case 'cinema': return t('alertsReasonCinema');
    case 'cam_only': return t('alertsReasonCam');
    case 'series': return t('alertsReasonSeries');
  }
}

export function NotificationsBoard({
  onClose,
}: {
  onClose: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const snap = useSyncExternalStore(subscribeReleaseWatch, getReleaseWatchSnapshot);
  const myList = useStore((s) => s.myList);
  const itemsMap = useStore((s) => s.items);
  const [showWatching, setShowWatching] = useState(false);
  const [canAskPush, setCanAskPush] = useState(() => canRequestSystemNotifications());
  const [localNames, setLocalNames] = useState<Record<string, string>>({});

  // Trigger a polite availability check whenever the board opens
  useEffect(() => {
    void checkReleaseAlertsNow({ reason: 'board_open' });
  }, []);

  // Resolve localized display titles for alerts & watches when switching he <-> en
  const trackedIds = useMemo(() => {
    const map = new Map<string, Item>();
    const push = (id: string, type: 'movie' | 'series', fallbackTitle: string, imdbId?: string, poster?: string) => {
      if (map.has(id)) return;
      const saved = myList.find((x) => x.id === id) || itemsMap[id];
      if (saved) map.set(id, saved);
      else map.set(id, { id, type, name: fallbackTitle, imdbId, poster });
    };
    for (const a of snap.alerts) push(a.itemId, a.type, a.title, a.imdbId, a.poster);
    for (const w of snap.watches) push(w.itemId, w.type, w.title, w.imdbId, w.poster);
    return [...map.values()];
  }, [snap.alerts, snap.watches, myList, itemsMap]);

  const trackedKey = useMemo(() => trackedIds.map((x) => x.id).join('|'), [trackedIds]);

  useEffect(() => {
    if (!trackedIds.length) return;
    let live = true;
    localizeSaved(trackedIds, lang)
      .then((res) => {
        if (!live) return;
        const next: Record<string, string> = {};
        for (const it of res) {
          if (it.name) next[it.id] = it.name;
        }
        setLocalNames(next);
      })
      .catch(() => { /* keep stored title */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackedKey, lang]);

  const openTitle = (alert: ReleaseAlert) => {
    markAlertRead(alert.id);
    onClose();
    navigate(titleHref(alert.type, alert.itemId));
  };

  const playTitle = (alert: ReleaseAlert) => {
    markAlertRead(alert.id);
    onClose();
    if (alert.videoId) {
      navigate(watchHref(alert.type, alert.itemId, alert.videoId));
    } else {
      navigate(withPlay(titleHref(alert.type, alert.itemId)));
    }
  };

  const enablePush = async () => {
    const res = await requestSystemNotificationPermission();
    if (res !== 'default') setCanAskPush(false);
  };

  const watchingSummary = snap.watches.length === 1
    ? `${t('alertsWatchingCount')} ${t('alertsWatchingOne')}`
    : `${t('alertsWatchingCount')} ${snap.watches.length} ${t('alertsWatchingTitles')}`;

  return (
    <motion.div
      className="notif-board"
      role="dialog"
      aria-label={t('alertsTitle')}
      initial={{ opacity: 0, y: -8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.98 }}
      transition={{ duration: 0.16 }}
    >
      <div className="notif-head">
        <div className="notif-head-title">
          <h2>{t('alertsTitle')}</h2>
          {snap.unreadCount > 0 ? <span className="notif-head-pill">{snap.unreadCount}</span> : null}
        </div>
        <div className="notif-head-actions">
          {snap.unreadCount > 0 ? (
            <button type="button" className="notif-text-btn" onClick={markAllAlertsRead}>
              {t('alertsMarkAllRead')}
            </button>
          ) : null}
          <button
            type="button"
            className={`notif-icon-btn${snap.checking ? ' spinning' : ''}`}
            disabled={snap.checking}
            onClick={() => { void checkReleaseAlertsNow({ reason: 'manual', force: true }); }}
            aria-label={t('alertsRefresh')}
            title={t('alertsRefresh')}
          >
            <IconRefresh />
          </button>
          <button
            type="button"
            className="notif-icon-btn"
            onClick={onClose}
            aria-label={t('back')}
            title={t('back')}
          >
            <IconX />
          </button>
        </div>
      </div>

      {canAskPush ? (
        <div className="notif-push-bar">
          <span>{t('alertsBellLabel')}</span>
          <button type="button" onClick={() => { void enablePush(); }}>
            {t('alertsEnablePush')}
          </button>
        </div>
      ) : null}

      {snap.checking ? (
        <div className="notif-checking-bar">{t('alertsChecking')}</div>
      ) : null}

      <div className="notif-list">
        {snap.alerts.length > 0 ? (
          snap.alerts.map((alert) => {
            const displayTitle = localNames[alert.itemId] || alert.title;
            const message = formatAlertMessage({ ...alert, title: displayTitle }, lang);
            const dateText = formatAlertDate(alert.createdAt, lang);
            const isUnread = !alert.readAt;
            return (
              <div key={alert.id} className={`notif-item${isUnread ? ' unread' : ''}`}>
                {isUnread ? <span className="notif-unread-dot" aria-hidden="true" /> : null}
                <button
                  type="button"
                  className="notif-poster-btn"
                  onClick={() => openTitle(alert)}
                  aria-label={displayTitle}
                >
                  <Img
                    src={alert.poster}
                    mediaType={alert.type}
                    alt=""
                    loading="lazy"
                    fallback={<span>{(displayTitle[0] || '?').toUpperCase()}</span>}
                  />
                </button>
                <div className="notif-body">
                  <button type="button" className="notif-msg" onClick={() => openTitle(alert)}>
                    {message}
                  </button>
                  <div className="notif-meta">
                    {dateText ? <span>{dateText}</span> : null}
                    {alert.qualityLabel ? <span className="notif-tag">{alert.qualityLabel}</span> : null}
                    {alert.rdCached ? <span className="notif-tag rd">RD⚡</span> : null}
                  </div>
                  <div className="notif-actions">
                    <button type="button" className="notif-play-btn" onClick={() => playTitle(alert)}>
                      <IconPlay />
                      <span>{t('play')}</span>
                    </button>
                    <button type="button" className="notif-open-btn" onClick={() => openTitle(alert)}>
                      {t('alertsOpen')}
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  className="notif-dismiss-btn"
                  onClick={() => dismissAlert(alert.id)}
                  aria-label={t('alertsDismiss')}
                  title={t('alertsDismiss')}
                >
                  <IconX />
                </button>
              </div>
            );
          })
        ) : (
          <div className="notif-empty">
            <span className="notif-empty-icon"><IconBell /></span>
            <p className="notif-empty-title">{t('alertsEmptyTitle')}</p>
            <p className="notif-empty-hint">{t('alertsEmptyHint')}</p>
          </div>
        )}
      </div>

      {snap.watches.length > 0 || snap.alerts.length > 0 ? (
        <div className="notif-foot">
          <div className="notif-foot-row">
            {snap.watches.length > 0 ? (
              <button
                type="button"
                className="notif-watch-toggle"
                aria-expanded={showWatching}
                onClick={() => setShowWatching((x) => !x)}
              >
                <span className="notif-watch-dot" aria-hidden="true" />
                <span>{watchingSummary}</span>
              </button>
            ) : <span />}
            {snap.alerts.length > 0 ? (
              <button type="button" className="notif-text-btn" onClick={clearAllAlerts}>
                {t('alertsClearAll')}
              </button>
            ) : null}
          </div>

          {showWatching && snap.watches.length > 0 ? (
            <div className="notif-watch-list">
              {snap.watches.map((w) => {
                const name = localNames[w.itemId] || w.title;
                return (
                  <button
                    key={w.itemId}
                    type="button"
                    className="notif-watch-item"
                    onClick={() => {
                      onClose();
                      navigate(titleHref(w.type, w.itemId));
                    }}
                  >
                    <span className="notif-watch-name" dir="auto">{name}</span>
                    <span className="notif-watch-reason">{watchReasonLabel(w.reason, t)}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </motion.div>
  );
}

/** Bell icon with unread count badge + popover/sheet board. Mount directly inside Nav. */
export function NotificationsBell() {
  const t = useT();
  const snap = useSyncExternalStore(subscribeReleaseWatch, getReleaseWatchSnapshot);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    startReleaseWatcher();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    // the phone's back gesture closes the board instead of leaving the screen
    const onBack = (e: Event) => { e.preventDefault(); setOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('ac-back', onBack);
    return () => {
      window.removeEventListener('ac-back', onBack);
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const badgeText = snap.unreadCount > 99 ? '99+' : String(snap.unreadCount);
  const label = snap.unreadCount > 0 ? `${t('alertsBellLabel')} (${snap.unreadCount})` : t('alertsBellLabel');

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`icon-btn notif-bell-btn${snap.unreadCount > 0 ? ' has-unread' : ''}`}
        onClick={() => setOpen((x) => !x)}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <IconBell />
        {snap.unreadCount > 0 ? (
          <span className="notif-badge" aria-hidden="true">{badgeText}</span>
        ) : null}
      </button>

      <AnimatePresence>
        {open ? (
          <>
            <motion.div
              className="notif-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              onClick={() => setOpen(false)}
            />
            <NotificationsBoard onClose={() => setOpen(false)} />
          </>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
