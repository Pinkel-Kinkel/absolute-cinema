import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import { useListWatched } from '../lib/listWatched';
import { useLang, useT } from '../i18n';
import { PosterCard } from '../components/Cards';
import { localizeSaved } from '../api/meta';
import { IconBookmark } from '../components/Icons';
import type { Item } from '../types';
import { dedupeSaved } from '../lib/savedDedupe';

/** My List: titles still to watch first; the ones already watched move down to 'Watched'. */
export function MyList() {
  const t = useT();
  const lang = useLang();
  const list = useStore((s) => s.myList);
  const isWatched = useListWatched(list);
  const [items, setItems] = useState<Item[]>(list);
  useEffect(() => {
    setItems(list);
    let live = true;
    localizeSaved(list, lang).then((x) => live && setItems(x));
    return () => { live = false; };
  }, [list, lang]);
  const [toWatch, watched] = useMemo(() => {
    const a: Item[] = [], b: Item[] = [];
    for (const it of dedupeSaved(items)) (isWatched(it) ? b : a).push(it);
    return [a, b];
  }, [items, isWatched]);
  return (
    <div className="page-pad">
      <h1 className="page-title">{t('myList')}</h1>
      {toWatch.length ? (
        <div className="grid">{toWatch.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}</div>
      ) : (
        <div className="empty"><IconBookmark /><p>{t(watched.length ? 'listAllWatched' : 'emptyList')}</p></div>
      )}
      {watched.length ? (
        <>
          <h2 className="page-subtitle" style={{ marginTop: 36 }}>{t('listWatched')} · {watched.length}</h2>
          <div className="grid">{watched.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}</div>
        </>
      ) : null}
    </div>
  );
}
