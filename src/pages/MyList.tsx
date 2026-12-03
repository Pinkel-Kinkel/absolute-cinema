import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { useLang, useT } from '../i18n';
import { PosterCard } from '../components/Cards';
import { localizeSaved } from '../api/meta';
import { IconBookmark } from '../components/Icons';
import type { Item } from '../types';

export function MyList() {
  const t = useT();
  const lang = useLang();
  const list = useStore((s) => s.myList);
  const [items, setItems] = useState<Item[]>(list);
  useEffect(() => {
    setItems(list);
    let live = true;
    localizeSaved(list, lang).then((x) => live && setItems(x));
    return () => { live = false; };
  }, [list, lang]);
  return (
    <div className="page-pad">
      <h1 className="page-title">{t('myList')}</h1>
      {items.length ? (
        <div className="grid">{items.map((it, i) => <PosterCard key={it.id} item={it} index={i} />)}</div>
      ) : (
        <div className="empty"><IconBookmark /><p>{t('emptyList')}</p></div>
      )}
    </div>
  );
}
