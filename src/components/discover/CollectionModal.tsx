import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { genreLabel, useLang, useT } from '../../i18n';
import { navigate, titleHref } from '../../router';
import { useStore } from '../../store';
import { PosterCard } from '../Cards';
import { IconAlert, IconFilm, IconStack, IconX } from '../Icons';
import { Img } from '../ui';
import { fetchCollectionDetail, isNativeTitleId, type CollectionDetail, type DiscoverItem } from './catalogs';

interface CollectionModalProps {
  collection: DiscoverItem;
  onClose: () => void;
}

export function CollectionModal({ collection, onClose }: CollectionModalProps) {
  const t = useT();
  const lang = useLang();
  const addons = useStore((s) => s.settings.addons);
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  // Lock background scroll, focus modal on TV, and close on Escape / Android TV Back
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevFocused = document.activeElement as HTMLElement | null;
    document.body.style.overflow = 'hidden';
    const raf = requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>('.discover-col-modal a.card, .discover-col-close');
      first?.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onAcBack = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('ac-back', onAcBack);
    return () => {
      cancelAnimationFrame(raf);
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('ac-back', onAcBack);
      if (prevFocused && document.contains(prevFocused)) prevFocused.focus({ preventScroll: true });
    };
  }, [onClose]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(false);
    fetchCollectionDetail(collection, addons)
      .then((res) => {
        if (!live) return;
        setDetail(res);
        setLoading(false);
      })
      .catch(() => {
        if (!live) return;
        setError(true);
        setLoading(false);
      });
    return () => { live = false; };
  }, [collection, addons, lang, retryTick]);

  const title = detail?.name || collection.name;
  const poster = detail?.poster || collection.poster;
  const bg = detail?.background || collection.background;
  const desc = detail?.description || collection.description;
  const year = detail?.year || collection.year;
  const genres = detail?.genres?.length ? detail.genres : collection.genres || [];
  const rating = detail?.imdbRating ?? collection.imdbRating;
  const movies = detail?.movies || [];

  const countText = lang === 'he'
    ? movies.length === 1 ? 'סרט אחד' : `${movies.length} סרטים`
    : movies.length === 1 ? '1 film' : `${movies.length} films`;
  const headingMovies = lang === 'he' ? 'סרטים באוסף' : 'Films in collection';
  const emptyText = lang === 'he' ? 'לא נמצאו סרטים באוסף הזה' : 'No films found in this collection';
  const openTitleText = lang === 'he' ? 'פתח כותר' : 'Open title';

  const canOpenDirectly = !loading && !movies.length && isNativeTitleId(collection.id, Boolean(tmdbKey));

  return (
    <motion.div
      className="discover-col-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="discover-col-modal"
        initial={{ opacity: 0, y: 20, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.97 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <button
          type="button"
          className="discover-col-close"
          onClick={onClose}
          aria-label={t('back')}
          title={t('back')}
        >
          <IconX />
        </button>

        <div className="discover-col-hero">
          {bg ? (
            <div className="discover-col-bg" aria-hidden="true">
              <Img src={bg} alt="" />
            </div>
          ) : null}

          <div className="discover-col-head">
            {poster ? (
              <div className="discover-col-poster">
                <Img src={poster} alt={title} fallback={<div className="card-fallback">{title}</div>} />
              </div>
            ) : null}

            <div className="discover-col-info">
              <span className="discover-col-kicker">
                <IconStack />
                <span>{t('discoverCollections')}</span>
              </span>
              <h2 className="discover-col-title" dir="auto">{title}</h2>

              <div className="discover-col-meta">
                {!loading && movies.length > 0 ? <span className="chip">{countText}</span> : null}
                {year ? <span className="chip">{year}</span> : null}
                {rating ? (
                  <span className="discover-col-rating">
                    <span className="imdb">IMDb</span>
                    {rating.toFixed(1)}
                  </span>
                ) : null}
                {genres.slice(0, 4).map((g) => (
                  <span key={g} className="chip">{genreLabel(g, lang)}</span>
                ))}
              </div>

              {desc ? <p className="discover-col-desc" dir="auto">{desc}</p> : null}
            </div>
          </div>
        </div>

        <div className="discover-col-body">
          <h3 className="discover-col-sec">{headingMovies}</h3>

          {loading ? (
            <div className="discover-col-grid">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="card" aria-hidden="true">
                  <div className="skel" style={{ aspectRatio: '2/3' }} />
                  <div className="skel" style={{ height: 13, marginTop: 10, width: '74%', borderRadius: 6 }} />
                  <div className="skel" style={{ height: 10, marginTop: 6, width: '34%', borderRadius: 5 }} />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="empty">
              <IconAlert />
              <h4>{t('error')}</h4>
              <button
                type="button"
                className="btn btn-glass btn-sm"
                style={{ marginTop: 14 }}
                onClick={() => setRetryTick((n) => n + 1)}
              >
                {t('retry')}
              </button>
            </div>
          ) : !movies.length ? (
            <div className="empty">
              <IconFilm />
              <h4>{emptyText}</h4>
              {canOpenDirectly ? (
                <button
                  type="button"
                  className="btn btn-glass btn-sm"
                  style={{ marginTop: 14 }}
                  onClick={() => { onClose(); navigate(titleHref('movie', collection.id)); }}
                >
                  {openTitleText}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="discover-col-grid" onClick={(e) => {
              if ((e.target as HTMLElement).closest('a.card')) onClose();
            }}>
              {movies.map((m, i) => (
                <PosterCard key={m.id} item={m} index={i} />
              ))}
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
