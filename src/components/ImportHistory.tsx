import { useState, type DragEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../i18n';
import { extractNetflixZip, parseNetflixFile, parseStremioLibrary, type ParsedImport } from '../lib/importers';
import { runImport, type ImportSummary } from '../api/importHistory';
import { api } from '../api/backendClient';

function parseStremioJson(text: string): ParsedImport {
  const j = JSON.parse(text);
  const list = Array.isArray(j) ? j : j && typeof j === 'object' ? j.library || j.result || j.items : null;
  if (!Array.isArray(list)) throw new Error('unknown file');
  return parseStremioLibrary(j);
}

export function ImportHistory() {
  const t = useT();
  const [files, setFiles] = useState<{ name: string; text: string }[]>([]);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [profile, setProfile] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [error, setError] = useState('');
  const [done, setDone] = useState<(ImportSummary & { noRatingsHint?: boolean }) | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const [drag, setDrag] = useState(false);

  const pick = async (list: FileList | null) => {
    setError(''); setDone(null); setShowMissing(false);
    const picked = [...(list || [])];
    if (!picked.length) return;
    const read: { name: string; text: string }[] = [];
    const bad: string[] = [];
    for (const f of picked) {
      if (f.name.toLowerCase().endsWith('.zip')) {
        try {
          const inner = extractNetflixZip(new Uint8Array(await f.arrayBuffer()));
          if (!inner.length) bad.push(f.name);
          else read.push(...inner);
        } catch {
          bad.push(f.name);
        }
      } else {
        read.push({ name: f.name, text: await f.text() });
      }
    }
    setFiles(read);
    if (bad.length) setError(`${t('importUnknownFile')}: ${bad.join(', ')}`);
    const ps = new Set<string>();
    for (const f of read) {
      try {
        if (f.name.toLowerCase().endsWith('.csv')) parseNetflixFile(f.text).profiles.forEach((p) => ps.add(p));
      } catch { /* checked on import */ }
    }
    setProfiles([...ps]);
    setProfile([...ps][0] || '');
  };

  const go = async (parsed: ParsedImport[]) => {
    setBusy(true); setPct(0); setDone(null); setError(''); setShowMissing(false);
    try {
      const summary = await runImport(parsed, setPct);
      const hasNetflixWatches = parsed.some((p) => p.source === 'netflix' && p.watches.length > 0);
      setDone({ ...summary, noRatingsHint: hasNetflixWatches && summary.ratings === 0 });
    } catch {
      setError(t('importFailed'));
    }
    setBusy(false);
  };

  const importFiles = () => {
    const parsed: ParsedImport[] = [];
    for (const f of files) {
      try {
        if (f.name.toLowerCase().endsWith('.json')) parsed.push(parseStremioJson(f.text));
        else parsed.push(parseNetflixFile(f.text, profile || undefined));
      } catch { setError(`${t('importUnknownFile')}: ${f.name}`); return; }
    }
    go(parsed);
  };

  const importStremioFile = async (list: FileList | null) => {
    const f = list?.[0];
    if (!f) return;
    setError(''); setDone(null);
    try {
      await go([parseStremioJson(await f.text())]);
    } catch {
      setError(`${t('importUnknownFile')}: ${f.name}`);
    }
  };

  const importStremio = async () => {
    setBusy(true); setError(''); setDone(null); setPct(0);
    try {
      const r = await api('/api/stremio-library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
      if (r.status === 401) { setError(t('stremioLoginFailed')); setBusy(false); return; }
      if (!r.ok) { setError(t('importFailed')); setBusy(false); return; }
      const j = await r.json();
      setPassword('');
      await go([parseStremioLibrary(j)]);
    } catch {
      setError(t('importFailed'));
      setBusy(false);
    }
  };

  const onDragOver = (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setDrag(true); };
  const onDragLeave = (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setDrag(false); };
  const onDrop = (e: DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setDrag(false);
    pick(e.dataTransfer.files);
  };

  return (
    <section className="set-section">
      <h3>{t('importTitle')}</h3>
      <p className="set-hint">{t('importHint')}</p>

      <div className="set-row" style={{ display: 'block' }}>
        <label>Netflix</label>
        <p className="set-hint" style={{ margin: '2px 0 10px' }}>
          {t('netflixHow1')} <a className="person-link" href="https://www.netflix.com/viewingactivity" target="_blank" rel="noreferrer">netflix.com/viewingactivity</a> {t('netflixHow2')}{' '}
          <a className="person-link" href="https://www.netflix.com/account/getmyinfo" target="_blank" rel="noreferrer">netflix.com/account/getmyinfo</a> {t('netflixHow3')}
        </p>
        <div
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          style={{
            border: `1.5px dashed ${drag ? 'var(--accent-2)' : 'rgba(255, 255, 255, 0.16)'}`,
            background: drag ? 'rgba(255, 179, 71, 0.08)' : 'rgba(255, 255, 255, 0.025)',
            borderRadius: 12,
            padding: 12,
            transition: 'border-color 0.2s, background 0.2s',
          }}
        >
          <div className="field" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="btn btn-glass btn-sm" style={{ height: 42, cursor: 'pointer' }}>
              {t('chooseFiles')}
              <input type="file" accept=".csv,.zip,.json" multiple hidden onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
            </label>
            <span className="muted" style={{ alignSelf: 'center', fontSize: 13 }} dir="auto">{files.map((f) => f.name).join(', ')}</span>
          </div>
          <p className="set-hint" style={{ margin: '8px 0 0', fontSize: 12.5 }}>{t('importZipHint')}</p>
        </div>
        {profiles.length > 1 ? (
          <div className="field" style={{ marginTop: 10, alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 13 }}>{t('profile')}</span>
            <select className="input" style={{ maxWidth: 260 }} value={profile} onChange={(e) => setProfile(e.target.value)}>
              {profiles.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
        ) : null}
        {files.length ? <button className="btn btn-accent btn-sm" style={{ marginTop: 10 }} disabled={busy} onClick={importFiles}>{t('importBtn')}</button> : null}
      </div>

      <div className="set-row" style={{ display: 'block' }}>
        <label>Stremio</label>
        <p className="set-hint" style={{ margin: '2px 0 10px' }}>{t('stremioHow')}</p>
        <div className="field" style={{ flexWrap: 'wrap' }}>
          <input className="input" style={{ minWidth: 200 }} type="email" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" autoComplete="off" />
          <input className="input" style={{ minWidth: 160 }} type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" autoComplete="off" onKeyDown={(e) => e.key === 'Enter' && email && password && importStremio()} />
          <button className="btn btn-accent btn-sm" style={{ height: 42 }} disabled={busy || !email || !password} onClick={importStremio}>{t('importBtn')}</button>
        </div>
        <div className="field" style={{ flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
          <label className="btn btn-glass btn-sm" style={{ height: 38, cursor: 'pointer' }}>
            {t('importStremioHistory')} (JSON)
            <input type="file" accept=".json" hidden onChange={(e) => { importStremioFile(e.target.files); e.target.value = ''; }} />
          </label>
        </div>
      </div>

      <AnimatePresence>
        {busy ? (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} style={{ marginTop: 14 }}>
            <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>{t('importing')} {pct}%</div>
            <div className="import-bar"><motion.span animate={{ width: `${pct}%` }} transition={{ ease: 'easeOut' }} /></div>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {error ? <div className="key-state bad" style={{ marginTop: 10 }}>{error}</div> : null}
      {done ? (
        <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} style={{ marginTop: 14 }}>
          <div className="key-state ok">✓ {done.watches} {t('importWatches')} · {done.titles} {t('importTitles')}{done.saved ? ` · ${done.saved} ${t('statList')}` : ''}{done.ratings ? ` · ${done.ratings} ${t('importLikes')}` : ''}</div>
          {done.noRatingsHint ? (
            <p className="set-hint" style={{ margin: '8px 0 0', padding: '10px 12px', borderRadius: 10, background: 'rgba(255, 179, 71, 0.08)', border: '1px solid rgba(255, 179, 71, 0.22)', color: 'var(--text)' }}>
              {t('importNoRatings')}
            </p>
          ) : null}
          {done.unmatched.length ? (
            <div style={{ marginTop: 6 }}>
              <button className="person-link" style={{ fontSize: 13 }} onClick={() => setShowMissing((x) => !x)}>{done.unmatched.length} {t('importMissing')}</button>
              {showMissing ? <div className="muted" style={{ fontSize: 13, marginTop: 6 }} dir="auto">{done.unmatched.join(' · ')}</div> : null}
            </div>
          ) : null}
        </motion.div>
      ) : null}
    </section>
  );
}
