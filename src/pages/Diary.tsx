import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { localDate, removeLogEntry, useStore } from '../store';
import { useLang, useT } from '../i18n';
import {
  IconBack,
  IconCalendar,
  IconFilm,
  IconFwd,
  IconLove,
  IconThumbDown,
  IconThumbUp,
  IconTrash,
  IconTv,
  IconX,
} from '../components/Icons';
import { navigate, titleHref } from '../router';
import { localizeSaved } from '../api/meta';
import type { Item, HistoryEntry, Kind, Rating, WatchLogEntry } from '../types';
import { Img } from '../components/ui';
import './diary.css';

interface DayGroup {
  key: string;
  date: string;
  itemId: string;
  type: Kind;
  entries: WatchLogEntry[];
  firstAt: number;
  latestAt: number;
}

const COPY = {
  he: {
    prevMonth: 'חודש קודם',
    nextMonth: 'חודש הבא',
    allMonth: 'כל החודש',
    showAllMonth: 'הצג את כל החודש',
    yesterday: 'אתמול',
    movie: 'סרט',
    series: 'סדרה',
    titleCount: (n: number) => (n === 1 ? 'כותר' : 'כותרים'),
    epCountLabel: (n: number) => (n === 1 ? 'פרק' : 'פרקים'),
    epCountPill: (n: number) => `${n} פרקים`,
    confirmRemove: 'להסיר?',
    confirmRemoveN: (n: number) => `להסיר ${n}?`,
    cancel: 'ביטול',
    noDayEntries: 'לא נרשמו צפיות ביום הזה',
    emptyHint: 'סרטים ופרקים שתסיים לצפות בהם יופיעו כאן אוטומטית.',
    jumpLatest: (label: string) => `מעבר לחודש האחרון עם צפיות (${label})`,
    activeDays: (n: number) => (n === 1 ? 'יום צפייה אחד החודש' : `${n} ימי צפייה החודש`),
    selectedDay: 'מציג יום נבחר',
    dayWatches: (n: number) => (n === 1 ? 'צפייה אחת' : `${n} צפיות`),
  },
  en: {
    prevMonth: 'Previous month',
    nextMonth: 'Next month',
    allMonth: 'Full month',
    showAllMonth: 'Show full month',
    yesterday: 'Yesterday',
    movie: 'Movie',
    series: 'Series',
    titleCount: (n: number) => (n === 1 ? 'title' : 'titles'),
    epCountLabel: (n: number) => (n === 1 ? 'episode' : 'episodes'),
    epCountPill: (n: number) => `${n} episodes`,
    confirmRemove: 'Remove?',
    confirmRemoveN: (n: number) => `Remove ${n}?`,
    cancel: 'Cancel',
    noDayEntries: 'Nothing watched on this day',
    emptyHint: 'Movies and episodes you finish watching will appear here automatically.',
    jumpLatest: (label: string) => `Jump to last active month (${label})`,
    activeDays: (n: number) => (n === 1 ? '1 active day this month' : `${n} active days this month`),
    selectedDay: 'Filtered to selected day',
    dayWatches: (n: number) => (n === 1 ? '1 watch' : `${n} watches`),
  },
} as const;

function groupDayEntries(entries: WatchLogEntry[]): DayGroup[] {
  const map = new Map<string, DayGroup>();
  for (const e of entries) {
    const key = `${e.date}|${e.itemId}`;
    const existing = map.get(key);
    if (existing) {
      existing.entries.push(e);
      existing.firstAt = Math.min(existing.firstAt, e.at);
      existing.latestAt = Math.max(existing.latestAt, e.at);
    } else {
      map.set(key, {
        key,
        date: e.date,
        itemId: e.itemId,
        type: e.type,
        entries: [e],
        firstAt: e.at,
        latestAt: e.at,
      });
    }
  }
  const groups = [...map.values()];
  for (const g of groups) {
    g.entries.sort((a, b) => {
      const sa = a.season ?? -1;
      const sb = b.season ?? -1;
      if (sa !== sb) return sa - sb;
      const ea = a.episode ?? -1;
      const eb = b.episode ?? -1;
      if (ea !== eb) return ea - eb;
      return a.at - b.at;
    });
  }
  groups.sort((a, b) => b.latestAt - a.latestAt);
  return groups;
}

function episodeTitleFor(e: WatchLogEntry, h?: HistoryEntry): string | undefined {
  const raw = h?.epTitle?.trim();
  if (!raw) return undefined;
  const matches =
    h?.lastVideoId === e.videoId ||
    (e.season !== undefined && e.episode !== undefined && h?.season === e.season && h?.episode === e.episode);
  if (!matches) return undefined;
  // Avoid repeating generic "Episode 3" / "פרק 3" titles next to "Season X · Episode 3"
  if (/^(?:episode|ep\.?|פרק)\s*\d+$/i.test(raw)) return undefined;
  return raw;
}

function formatTimeRange(firstAt: number, latestAt: number, locale: string): string {
  const fmt = (ts: number) => new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  const a = fmt(firstAt);
  const b = fmt(latestAt);
  return a === b ? a : `${a}–${b}`;
}

export function Diary() {
  const t = useT();
  const lang = useLang();
  const copy = COPY[lang];
  const log = useStore((s) => s.watchLog);
  const history = useStore((s) => s.history);
  const ratings = useStore((s) => s.ratings);
  const storeItems = useStore((s) => s.items);

  const now = new Date();
  const today = localDate(now.getTime());
  const yesterday = localDate(now.getTime() - 86_400_000);

  const [cursor, setCursor] = useState({ y: now.getFullYear(), m: now.getMonth() });
  const [sel, setSel] = useState<string | null>(null);
  const [dir, setDir] = useState(1);
  const [localized, setLocalized] = useState<{ lang: string; items: Record<string, Item> }>({ lang: '', items: {} });
  const localizedItems = localized.lang === lang ? localized.items : {};
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!confirmKey) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setConfirmKey(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmKey]);

  const byDay = useMemo(() => {
    const m = new Map<string, WatchLogEntry[]>();
    for (const e of log) {
      let list = m.get(e.date);
      if (!list) {
        list = [];
        m.set(e.date, list);
      }
      list.push(e);
    }
    m.forEach((list) => list.sort((a, b) => a.at - b.at));
    return m;
  }, [log]);

  // localized names for the entries
  useEffect(() => {
    let live = true;
    const items = [
      ...new Map(
        log.map((e) => [
          e.itemId,
          history[e.itemId]?.item || storeItems[e.itemId] || { id: e.itemId, type: e.type, name: e.name, poster: e.poster },
        ]),
      ).values(),
    ];
    localizeSaved(items as any, lang).then((list) => {
      if (!live) return;
      const m: Record<string, Item> = {};
      list.forEach((x) => (m[x.id] = x));
      setLocalized({ lang, items: m });
    });
    return () => {
      live = false;
    };
  }, [log, history, storeItems, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const first = new Date(cursor.y, cursor.m, 1);
  const startPad = first.getDay(); // weeks start on Sunday
  const cells = useMemo(() => {
    const out: { date: string; day: number; other: boolean }[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(cursor.y, cursor.m, 1 - startPad + i);
      out.push({ date: localDate(d.getTime()), day: d.getDate(), other: d.getMonth() !== cursor.m });
      if (i >= 34 && d.getMonth() !== cursor.m && i % 7 === 6) break;
    }
    return out;
  }, [cursor.y, cursor.m, startPad]);

  const locale = lang === 'he' ? 'he-IL' : 'en-US';
  const rtl = lang === 'he';
  const monthLabel = first.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
  const weekdays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const w = new Date(2023, 0, 1 + i).toLocaleDateString(locale, { weekday: 'short' });
        return lang === 'he' ? w.replace(/^יום\s+/, '') : w;
      }),
    [locale, lang],
  );

  const monthKey = `${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`;
  const monthEntries = useMemo(() => log.filter((e) => e.date.startsWith(monthKey)), [log, monthKey]);

  const monthStats = useMemo(() => {
    const titles = new Set(monthEntries.map((e) => e.itemId)).size;
    const episodes = monthEntries.filter((e) => e.type === 'series' || e.season !== undefined).length;
    const hours = monthEntries.reduce((acc, e) => {
      const h = history[e.itemId];
      const d = h?.videos[e.videoId]?.duration || (e.type === 'movie' ? 6600 : 2700);
      return acc + d / 3600;
    }, 0);
    const activeDays = new Set(monthEntries.map((e) => e.date)).size;
    const hoursLabel =
      hours === 0 ? '0' : hours < 10 ? hours.toFixed(1).replace(/\.0$/, '') : String(Math.round(hours));
    return { titles, episodes, hoursLabel, activeDays };
  }, [monthEntries, history]);

  // All days in the current month with watches, newest first
  const monthTimeline = useMemo(() => {
    const dates = [...new Set(monthEntries.map((e) => e.date))].sort((a, b) => b.localeCompare(a));
    return dates.map((date) => {
      const raw = byDay.get(date) || [];
      return { date, count: raw.length, groups: groupDayEntries(raw) };
    });
  }, [monthEntries, byDay]);

  const selectedGroups = useMemo(() => (sel ? groupDayEntries(byDay.get(sel) || []) : []), [sel, byDay]);

  // If this month is empty, find the most recent other month that has watches
  const latestOtherMonth = useMemo(() => {
    if (monthEntries.length || !log.length) return null;
    const months = [...new Set(log.map((e) => e.date.slice(0, 7)))].sort((a, b) => b.localeCompare(a));
    const pick = months.find((mk) => mk !== monthKey);
    if (!pick) return null;
    const [yy, mm] = pick.split('-').map(Number);
    if (!yy || !mm) return null;
    const label = new Date(yy, mm - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    return { y: yy, m: mm - 1, label };
  }, [monthEntries.length, log, monthKey, locale]);

  const move = (d: number) => {
    setDir(d);
    setConfirmKey(null);
    setSel(null);
    setCursor((c) => {
      const x = new Date(c.y, c.m + d, 1);
      return { y: x.getFullYear(), m: x.getMonth() };
    });
  };

  const jumpToday = () => {
    const curY = now.getFullYear();
    const curM = now.getMonth();
    const sameMonth = cursor.y === curY && cursor.m === curM;
    setConfirmKey(null);
    if (!sameMonth) {
      setDir(curY * 12 + curM >= cursor.y * 12 + cursor.m ? 1 : -1);
      setCursor({ y: curY, m: curM });
      setSel(byDay.has(today) ? today : null);
    } else if (byDay.has(today)) {
      setSel(today);
    } else {
      setSel((prev) => (prev === today ? null : today));
    }
  };

  const selectCell = (c: { date: string; other: boolean }) => {
    setConfirmKey(null);
    if (c.other) {
      const [yy, mm] = c.date.split('-').map(Number);
      setDir(yy * 12 + (mm - 1) >= cursor.y * 12 + cursor.m ? 1 : -1);
      setCursor({ y: yy, m: mm - 1 });
      setSel(c.date);
      return;
    }
    setSel((prev) => (prev === c.date ? null : c.date));
  };

  const formatDayLabel = (dateStr: string) => {
    const full = new Date(dateStr + 'T12:00:00').toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    if (dateStr === today) return `${t('today')} · ${full}`;
    if (dateStr === yesterday) return `${copy.yesterday} · ${full}`;
    return full;
  };

  const formatSeriesSummary = (entries: WatchLogEntry[]) => {
    const withEp = entries.filter((e) => e.season !== undefined);
    if (!withEp.length) return null;
    if (withEp.length === 1) {
      const e = withEp[0];
      return e.episode !== undefined
        ? `${t('season')} ${e.season} · ${t('episode')} ${e.episode}`
        : `${t('season')} ${e.season}`;
    }
    const seasons = [...new Set(withEp.map((e) => e.season!))];
    if (seasons.length === 1) {
      const eps = withEp.map((e) => e.episode).filter((x): x is number => x !== undefined);
      const uniq = [...new Set(eps)].sort((a, b) => a - b);
      if (!uniq.length) return `${t('season')} ${seasons[0]}`;
      const contiguous = uniq.length > 1 && uniq[uniq.length - 1] - uniq[0] === uniq.length - 1;
      const range =
        contiguous || uniq.length > 4
          ? `${uniq[0]}–${uniq[uniq.length - 1]}`
          : uniq.join(', ');
      return `${t('season')} ${seasons[0]} · ${t('episodes')} ${range}`;
    }
    const a = withEp[0];
    const b = withEp[withEp.length - 1];
    return `${t('season')} ${a.season}${a.episode !== undefined ? ` ${t('episode')} ${a.episode}` : ''} – ${t('season')} ${b.season}${b.episode !== undefined ? ` ${t('episode')} ${b.episode}` : ''}`;
  };

  const renderUserRating = (r?: Rating) => {
    if (r === 2) {
      return (
        <span className="diary-rating-pill love" title={t('love')}>
          <IconLove />
          {t('love')}
        </span>
      );
    }
    if (r === 1) {
      return (
        <span className="diary-rating-pill like" title={t('like')}>
          <IconThumbUp />
          {t('like')}
        </span>
      );
    }
    if (r === -1) {
      return (
        <span className="diary-rating-pill dislike" title={t('dislike')}>
          <IconThumbDown />
          {t('dislike')}
        </span>
      );
    }
    return null;
  };

  const renderGroupRow = (g: DayGroup, idx: number) => {
    const firstEntry = g.entries[0];
    const h = history[g.itemId];
    const snap = h?.item || storeItems[g.itemId];
    const title = localizedItems[g.itemId]?.name || firstEntry.name;
    const poster = localizedItems[g.itemId]?.poster || snap?.poster || firstEntry.poster;
    const initial = (title || '?').trim()[0] || '?';
    const isMulti = g.entries.length > 1;
    const isSeries = g.type === 'series' || g.entries.some((e) => e.season !== undefined);
    const seriesSummary = isSeries ? formatSeriesSummary(g.entries) : null;
    const singleEpTitle = !isMulti && isSeries ? episodeTitleFor(firstEntry, h) : undefined;
    const userRating = ratings[g.itemId];
    const imdb = snap?.imdbRating;
    const timeText = formatTimeRange(g.firstAt, g.latestAt, locale);
    const isConfirming = confirmKey === g.key;
    const isExpanded = !!expanded[g.key];

    const removeGroup = () => {
      g.entries.forEach((e) => removeLogEntry(e));
      setConfirmKey(null);
    };

    return (
      <motion.div
        key={g.key}
        className="diary-row-card"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, delay: Math.min(idx * 0.03, 0.18) }}
      >
        <div className="diary-row">
          <button
            type="button"
            className="diary-poster"
            onClick={() => navigate(titleHref(g.type, g.itemId))}
            aria-label={title}
          >
            <Img
              src={poster}
              mediaType={g.type}
              alt=""
              loading="lazy"
              fallback={<span className="diary-noposter">{initial}</span>}
            />
          </button>

          <div className="diary-row-body">
            <div className="diary-row-top">
              <button
                type="button"
                className="diary-row-title"
                onClick={() => navigate(titleHref(g.type, g.itemId))}
              >
                {title}
              </button>
              {isMulti ? (
                <button
                  type="button"
                  className={`diary-ep-count ${isExpanded ? 'open' : ''}`}
                  onClick={() => setExpanded((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                  aria-expanded={isExpanded}
                >
                  <span>{isSeries ? copy.epCountPill(g.entries.length) : copy.dayWatches(g.entries.length)}</span>
                  <span className="caret" aria-hidden="true">▾</span>
                </button>
              ) : null}
            </div>

            {isSeries ? (
              <div className="diary-row-sub">
                <span>{seriesSummary || copy.series}</span>
                {singleEpTitle ? <span className="diary-ep-name">· {singleEpTitle}</span> : null}
              </div>
            ) : (
              <div className="diary-row-sub">
                <span>{copy.movie}</span>
                {snap?.year ? <span className="diary-ep-name">· {snap.year}</span> : null}
              </div>
            )}

            <div className="diary-row-meta">
              <span className="diary-time">{timeText}</span>
              {renderUserRating(userRating)}
              {typeof imdb === 'number' && imdb > 0 ? (
                <span className="diary-rating-pill imdb" title="IMDb">
                  ★ {imdb.toFixed(1)}
                </span>
              ) : null}
            </div>
          </div>

          <div className="diary-row-actions">
            {isConfirming ? (
              <div className="diary-confirm" role="group" aria-label={t('remove')}>
                <button type="button" className="diary-confirm-yes" onClick={removeGroup}>
                  {isMulti ? copy.confirmRemoveN(g.entries.length) : copy.confirmRemove}
                </button>
                <button
                  type="button"
                  className="diary-confirm-no"
                  onClick={() => setConfirmKey(null)}
                  aria-label={copy.cancel}
                  title={copy.cancel}
                >
                  <IconX />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="diary-del-btn"
                onClick={() => setConfirmKey(g.key)}
                title={t('remove')}
                aria-label={t('remove')}
              >
                <IconTrash />
              </button>
            )}
          </div>
        </div>

        <AnimatePresence initial={false}>
          {isMulti && isExpanded ? (
            <motion.div
              className="diary-subrows"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
            >
              {g.entries.map((e) => {
                const subKey = `ep:${e.videoId}:${e.at}`;
                const subConfirm = confirmKey === subKey;
                const epTitle = episodeTitleFor(e, h);
                return (
                  <div key={subKey} className="diary-subrow">
                    <div className="diary-subrow-main">
                      <span>
                        {e.season !== undefined
                          ? `${t('season')} ${e.season}${e.episode !== undefined ? ` · ${t('episode')} ${e.episode}` : ''}`
                          : title}
                      </span>
                      {epTitle ? <span className="diary-ep-name">· {epTitle}</span> : null}
                    </div>
                    <span className="diary-subrow-time">
                      {new Date(e.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {subConfirm ? (
                      <div className="diary-confirm" role="group" aria-label={t('remove')}>
                        <button
                          type="button"
                          className="diary-confirm-yes"
                          onClick={() => {
                            removeLogEntry(e);
                            setConfirmKey(null);
                          }}
                        >
                          {copy.confirmRemove}
                        </button>
                        <button
                          type="button"
                          className="diary-confirm-no"
                          onClick={() => setConfirmKey(null)}
                          aria-label={copy.cancel}
                        >
                          <IconX />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="diary-del-btn"
                        onClick={() => setConfirmKey(subKey)}
                        title={t('remove')}
                        aria-label={t('remove')}
                      >
                        <IconTrash />
                      </button>
                    )}
                  </div>
                );
              })}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </motion.div>
    );
  };

  return (
    <div className="page-pad diary-page">
      <header className="diary-head">
        <div className="diary-head-main">
          <h1 className="page-title">{t('diary')}</h1>
          <span className="diary-head-month">{monthLabel}</span>
        </div>

        <div className="diary-stats" aria-label={monthLabel}>
          <div className={`diary-stat-chip ${monthStats.titles === 0 ? 'dim' : ''}`}>
            <IconFilm />
            <b>{monthStats.titles}</b>
            <span>{copy.titleCount(monthStats.titles)}</span>
          </div>
          <div className={`diary-stat-chip ${monthStats.episodes === 0 ? 'dim' : ''}`}>
            <IconTv />
            <b>{monthStats.episodes}</b>
            <span>{copy.epCountLabel(monthStats.episodes)}</span>
          </div>
          <div className={`diary-stat-chip ${monthEntries.length === 0 ? 'dim' : ''}`}>
            <b>{monthStats.hoursLabel}</b>
            <span>{t('hoursWatched')}</span>
          </div>
        </div>
      </header>

      <div className="diary-layout">
        <aside className="diary-cal-wrap">
          <div className="diary-cal">
            <div className="diary-cal-bar">
              <div className="diary-cal-nav">
                <button
                  type="button"
                  className="diary-cal-arrow"
                  onClick={() => move(-1)}
                  aria-label={copy.prevMonth}
                  title={copy.prevMonth}
                >
                  {rtl ? <IconFwd /> : <IconBack />}
                </button>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={monthKey}
                    className="diary-cal-label"
                    initial={{ opacity: 0, y: dir * 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -dir * 6 }}
                    transition={{ duration: 0.18 }}
                  >
                    {monthLabel}
                  </motion.div>
                </AnimatePresence>
                <button
                  type="button"
                  className="diary-cal-arrow"
                  onClick={() => move(1)}
                  aria-label={copy.nextMonth}
                  title={copy.nextMonth}
                >
                  {rtl ? <IconBack /> : <IconFwd />}
                </button>
              </div>

              <button type="button" className="diary-today-btn" onClick={jumpToday}>
                {t('today')}
              </button>
            </div>

            <div className="diary-week" aria-hidden="true">
              {weekdays.map((w, i) => (
                <span key={i}>{w}</span>
              ))}
            </div>

            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={monthKey}
                className="diary-days"
                initial={{ opacity: 0, x: (rtl ? -1 : 1) * dir * 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: (rtl ? 1 : -1) * dir * 16 }}
                transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              >
                {cells.map((c) => {
                  const list = byDay.get(c.date) || [];
                  const count = list.length;
                  const dotCount = Math.min(count, 3);
                  const isToday = c.date === today;
                  const isSel = c.date === sel;
                  const tip = count
                    ? [...new Set(list.map((e) => localizedItems[e.itemId]?.name || e.name))].slice(0, 3).join(' · ')
                    : undefined;
                  return (
                    <button
                      type="button"
                      key={c.date}
                      className={`diary-day ${c.other ? 'other' : ''} ${isToday ? 'today' : ''} ${isSel ? 'sel' : ''} ${count ? 'has' : ''}`}
                      onClick={() => selectCell(c)}
                      title={tip}
                      aria-pressed={isSel}
                      aria-current={isToday ? 'date' : undefined}
                      aria-label={
                        count
                          ? `${new Date(c.date + 'T12:00:00').toLocaleDateString(locale, { day: 'numeric', month: 'long' })} · ${copy.dayWatches(count)}`
                          : new Date(c.date + 'T12:00:00').toLocaleDateString(locale, { day: 'numeric', month: 'long' })
                      }
                    >
                      <span className="diary-day-num">{c.day}</span>
                      <span className="diary-day-dots" aria-hidden="true">
                        {dotCount > 0
                          ? Array.from({ length: dotCount }, (_, i) => (
                              <span key={i} className={`diary-day-dot ${i === 2 && count > 2 ? 'more' : ''}`} />
                            ))
                          : null}
                      </span>
                    </button>
                  );
                })}
              </motion.div>
            </AnimatePresence>

            <div className="diary-cal-foot">
              <span>{sel ? copy.selectedDay : copy.activeDays(monthStats.activeDays)}</span>
              {sel ? (
                <button type="button" className="diary-cal-foot-btn" onClick={() => setSel(null)}>
                  {copy.allMonth}
                </button>
              ) : null}
            </div>
          </div>
        </aside>

        <section className="diary-feed">
          {sel ? (
            <>
              <div className="diary-filter-bar">
                <h2 className="diary-filter-title">{formatDayLabel(sel)}</h2>
                <button type="button" className="diary-all-btn" onClick={() => setSel(null)}>
                  <IconX />
                  <span>{copy.showAllMonth}</span>
                </button>
              </div>

              {selectedGroups.length ? (
                <div className="diary-rows">{selectedGroups.map((g, i) => renderGroupRow(g, i))}</div>
              ) : (
                <div className="diary-empty">
                  <div className="diary-empty-icon">
                    <IconCalendar />
                  </div>
                  <h3>{copy.noDayEntries}</h3>
                  <p>{monthEntries.length ? copy.emptyHint : t('diaryEmpty')}</p>
                  <div className="diary-empty-actions">
                    {monthEntries.length ? (
                      <button type="button" className="btn btn-glass btn-sm" onClick={() => setSel(null)}>
                        {copy.showAllMonth}
                      </button>
                    ) : latestOtherMonth ? (
                      <button
                        type="button"
                        className="btn btn-glass btn-sm"
                        onClick={() => {
                          setCursor({ y: latestOtherMonth.y, m: latestOtherMonth.m });
                          setSel(null);
                        }}
                      >
                        {copy.jumpLatest(latestOtherMonth.label)}
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </>
          ) : monthTimeline.length ? (
            <div className="diary-timeline">
              {monthTimeline.map((day) => (
                <div key={day.date} className="diary-day-group">
                  <div className="diary-day-head">
                    <button
                      type="button"
                      className="diary-day-head-btn"
                      onClick={() => setSel(day.date)}
                    >
                      <span className="diary-day-marker" aria-hidden="true" />
                      <span>{formatDayLabel(day.date)}</span>
                    </button>
                    <span className="diary-day-head-count">{copy.dayWatches(day.count)}</span>
                  </div>
                  <div className="diary-rows">{day.groups.map((g, i) => renderGroupRow(g, i))}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="diary-empty">
              <div className="diary-empty-icon">
                <IconCalendar />
              </div>
              <h3>{t('diaryEmpty')}</h3>
              <p>{copy.emptyHint}</p>
              {latestOtherMonth ? (
                <div className="diary-empty-actions">
                  <button
                    type="button"
                    className="btn btn-glass btn-sm"
                    onClick={() => {
                      setCursor({ y: latestOtherMonth.y, m: latestOtherMonth.m });
                      setSel(null);
                    }}
                  >
                    {copy.jumpLatest(latestOtherMonth.label)}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
