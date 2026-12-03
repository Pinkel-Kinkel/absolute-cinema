import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { getPerson, type Credit, type PersonInfo, type Role } from '../api/people';
import { useLang, useT } from '../i18n';
import { useStore } from '../store';
import { PosterCard } from '../components/Cards';
import { Segmented, Spinner } from '../components/ui';

export function Person({ name }: { name: string }) {
  const t = useT();
  const lang = useLang();
  const tmdbKey = useStore((s) => s.settings.tmdbKey);
  const [data, setData] = useState<{ person: PersonInfo | null; credits: Credit[] } | null>(null);
  const [err, setErr] = useState(false);
  const [role, setRole] = useState<'all' | Role>('all');

  useEffect(() => {
    let live = true;
    setData(null); setErr(false); setRole('all');
    window.scrollTo({ top: 0 });
    getPerson(name).then((d) => live && setData(d)).catch(() => live && setErr(true));
    return () => { live = false; };
  }, [name, lang, tmdbKey]);

  const counts = useMemo(() => ({
    cast: data?.credits.filter((c) => c.roles.includes('cast')).length || 0,
    director: data?.credits.filter((c) => c.roles.includes('director')).length || 0,
  }), [data]);
  const shown = (data?.credits || []).filter((c) => role === 'all' || c.roles.includes(role));

  if (err) return <div className="page-pad center"><p className="muted">{t('error')}</p></div>;
  if (!data) return <div className="page-pad"><Spinner /></div>;
  if (!data.person) return <div className="page-pad"><h1 className="page-title">{name}</h1><p className="muted">{t('noResults')}</p></div>;

  const p = data.person;
  return (
    <div className="page-pad">
      <motion.div className="person-head" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
        <div className="person-photo">
          {p.photo ? <img src={p.photo} alt="" /> : <span>{p.name[0]}</span>}
        </div>
        <div style={{ minWidth: 0 }}>
          <h1 className="page-title" style={{ margin: 0 }}>{p.name}</h1>
          {p.otherName ? <div className="muted">{p.otherName}</div> : null}
          {p.description ? <p className="person-desc" dir="auto">{p.description}</p> : null}
          {counts.cast && counts.director ? (
            <div style={{ marginTop: 12 }}>
              <Segmented id="role" value={role} onChange={setRole} options={[
                { value: 'all', label: `${t('all')} · ${data.credits.length}` },
                { value: 'cast', label: `${t('asActor')} · ${counts.cast}` },
                { value: 'director', label: `${t('asDirector')} · ${counts.director}` },
              ]} />
            </div>
          ) : null}
        </div>
      </motion.div>
      <div className="grid" key={role}>
        {shown.map((c, i) => <PosterCard key={c.item.id} item={c.item} index={i} showMatch={false} />)}
      </div>
    </div>
  );
}
