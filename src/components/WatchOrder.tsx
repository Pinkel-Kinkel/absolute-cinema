import { useEffect, useMemo, useState } from 'react';
import type { Episode, Meta } from '../types';
import type { Franchise } from '../api/franchise';
import type { Seasons } from '../api/seasons';
import { getMeta, seasonEpisodes } from '../api/meta';
import { buildWatchOrder } from '../lib/watchOrder';
import { useLang, useT } from '../i18n';
import { useStore } from '../store';
import { titleHref } from '../router';
import { IconCheck } from './Icons';
import { Img } from './ui';
import './watchOrder.css';

export function WatchOrder({ meta, franchise, seasons, visibleSeasons, realSpecials, selectedSeason, onSeason }: {
  meta: Meta; franchise: Franchise | null; seasons: Seasons | null;
  visibleSeasons: number[]; realSpecials: Episode[]; selectedSeason?: number | null;
  onSeason: (season: number) => void;
}) {
  const lang = useLang();
  const t = useT();
  const history = useStore((s) => s.history);
  const [loaded, setLoaded] = useState<{ meta: Meta; episodes: Episode[]; related: Record<string, Meta> } | null>(null);
  const seasonKey = visibleSeasons.join(',');
  const relatedKey = [...(franchise?.related || []), ...(franchise?.collection || [])]
    .filter((f) => f.type === 'series' && f.imdb !== (meta.imdbId || meta.id)).map((f) => f.imdb).sort().join(',');

  useEffect(() => {
    let live = true;
    setLoaded(null);
    const episodes: Episode[] = [];
    const related: Record<string, Meta> = {};
    const jobs = [
      ...visibleSeasons.filter((n) => n > 0).map((n) => async () => {
        const eps = await seasonEpisodes(meta, n);
        episodes.push(...eps);
      }),
      ...relatedKey.split(',').filter(Boolean).map((id) => async () => {
        related[id] = await getMeta('series', id);
      }),
    ];
    // Bound concurrent requests on phones and ignore results after title/language changes.
    const worker = async () => {
      while (live && jobs.length) {
        const job = jobs.shift()!;
        try { await job(); } catch { /* Keep the catalog data when enrichment fails. */ }
      }
    };
    Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker)).then(() => {
      if (live) setLoaded({ meta, episodes, related });
    });
    return () => { live = false; };
  }, [meta, lang, seasonKey, relatedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const entries = useMemo(() => {
    const enriched = loaded?.meta === meta ? loaded : null;
    const byId = new Map((meta.episodes || []).filter((e) => e.season > 0).map((e) => [e.id, e]));
    for (const ep of enriched?.episodes || []) byId.set(ep.id, ep);
    const allowed = (n: string) => visibleSeasons.includes(Number(n));
    const filteredMeta = { ...meta, seasons: visibleSeasons,
      episodes: [...byId.values(), ...realSpecials].filter((e) => visibleSeasons.includes(e.season)),
      seasonMetas: Object.fromEntries(Object.entries(meta.seasonMetas || {}).filter(([n]) => allowed(n))) };
    return buildWatchOrder({ meta: filteredMeta, franchise, lang, history, selectedSeason,
      seasons: Object.fromEntries(Object.entries(seasons || {}).filter(([n]) => allowed(n))), relatedMeta: enriched?.related });
  }, [meta, loaded, franchise, lang, history, selectedSeason, seasons, seasonKey, realSpecials]);

  if (entries.length < 2) return null;
  return (
    <section className="section watch-order" aria-label={t('watchOrder')}>
      <h2 className="section-title">{t('watchOrder')}</h2>
      <p className="watch-order-hint">{t('watchOrderRelease')}</p>
      <ol className="watch-order-list">
        {entries.map((entry, i) => {
          const label = entry.season === 0 ? t('specials') : entry.season !== undefined
            ? `${t('season')} ${entry.season}` : entry.type === 'movie' ? t('watchOrderFilm') : t('series');
          const content = <>
            <span className="watch-order-number" aria-hidden="true">{i + 1}</span>
            <Img src={entry.poster} alt="" loading="lazy" fallback="" />
            <span className="watch-order-copy">
              <span className="watch-order-name" dir="auto">{entry.name}</span>
              <span className="watch-order-meta">{label}{entry.years ? <> · <bdi>{entry.years}</bdi></> : <> · {t('watchOrderUnknownDate')}</>}
                {entry.current ? <> · {t('watchOrderCurrent')}</> : null}</span>
            </span>
            {entry.watched ? <span className="watch-order-check" role="img" aria-label={t('watched')} title={t('watched')}><IconCheck /></span> : null}
          </>;
          return <li key={entry.key}>
            {entry.season !== undefined ? (
              <button type="button" className="watch-order-entry" aria-current={entry.current ? 'step' : undefined}
                onClick={() => onSeason(entry.season!)}>{content}</button>
            ) : (
              <a className="watch-order-entry" aria-current={entry.current ? 'page' : undefined}
                href={'#' + titleHref(entry.type, entry.id)}>{content}</a>
            )}
          </li>;
        })}
      </ol>
    </section>
  );
}
