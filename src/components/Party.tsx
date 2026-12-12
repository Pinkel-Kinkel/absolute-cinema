import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { createParty, joinParty, leaveParty, useParty, broadcast, partyName, onPartyMessage } from '../lib/party';
import { useActiveProfileDisplay } from './Profiles';
import { useT } from '../i18n';
import { toast } from './ui';

const REACTIONS = ['❤️', '😂', '😮', '😱', '👏', '🔥'];

export function IconPeople(p: { width?: number; height?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}>
      <circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a6.5 6.5 0 0 1 3.5 5.8" />
    </svg>
  );
}

export function PartyPanel() {
  const t = useT();
  const party = useParty();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const name = useActiveProfileDisplay().name || 'Guest';

  const create = async () => {
    setBusy(true);
    try { await createParty(name); } catch { toast(t('partyFailed')); }
    setBusy(false);
  };
  const join = async () => {
    if (code.trim().length < 4) return;
    setBusy(true);
    try { await joinParty(code.trim(), name); toast(t('partyJoined')); } catch { toast(t('partyNotFound')); }
    setBusy(false);
  };

  if (party.status === 'idle' || party.status === 'error') {
    return (
      <>
        <h4>{t('watchTogether')}</h4>
        <p className="party-hint">{t('partyHint')}</p>
        <button className="btn btn-primary btn-sm" style={{ width: '100%', justifyContent: 'center' }} onClick={create} disabled={busy}>{t('partyCreate')}</button>
        <div className="field" style={{ marginTop: 10 }}>
          <input className="input" dir="ltr" placeholder={t('partyCode')} value={code} maxLength={6} onChange={(e) => setCode(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && join()} style={{ letterSpacing: 3, fontWeight: 700, textAlign: 'center' }} />
          <button className="btn btn-glass btn-sm" style={{ height: 42 }} onClick={join} disabled={busy || code.trim().length < 4}>{t('partyJoin')}</button>
        </div>
        {party.status === 'error' ? <p className="party-hint" style={{ color: 'var(--accent)' }}>{party.error === 'closed' ? t('partyClosed') : t('partyNotFound')}</p> : null}
      </>
    );
  }
  return (
    <>
      <h4>{t('watchTogether')}</h4>
      {party.role === 'host' ? (
        <div className="party-code">
          <span>{t('partyShare')}</span>
          <b dir="ltr">{party.code || '…'}</b>
          <button className="btn btn-glass btn-sm" onClick={() => { navigator.clipboard?.writeText(party.code).then(() => toast(t('copied'))).catch(() => {}); }}>{t('copy')}</button>
        </div>
      ) : null}
      <div className="party-people">
        {party.people.map((p, i) => <span key={i} className="chip">{p}</span>)}
        {party.status === 'connecting' ? <span className="muted">{t('loading')}</span> : null}
      </div>
      <div className="party-reactions">
        {REACTIONS.map((e) => <button key={e} onClick={() => { broadcast({ k: 'react', e, by: partyName() }); showReaction(e, partyName()); }}>{e}</button>)}
      </div>
      <button className="btn btn-glass btn-sm" style={{ width: '100%', justifyContent: 'center', marginTop: 10 }} onClick={() => { leaveParty(); toast(t('partyLeft')); }}>{t('partyLeave')}</button>
    </>
  );
}

// ---------- floating reactions over the video ----------
type Floating = { id: number; e: string; by: string; x: number };
let floats: Floating[] = [];
const fsubs = new Set<(f: Floating[]) => void>();
export function showReaction(e: string, by: string) {
  const f = { id: Date.now() + Math.random(), e, by, x: 10 + Math.random() * 25 };
  floats = [...floats, f];
  fsubs.forEach((s) => s(floats));
  setTimeout(() => { floats = floats.filter((x) => x.id !== f.id); fsubs.forEach((s) => s(floats)); }, 2600);
}
export function Reactions() {
  const [list, setList] = useState<Floating[]>(floats);
  useEffect(() => { fsubs.add(setList); return () => { fsubs.delete(setList); }; }, []);
  useEffect(() => onPartyMessage((m) => { if (m.k === 'react') showReaction(m.e, m.by); }), []);
  return (
    <div className="reactions-layer">
      <AnimatePresence>
        {list.map((f) => (
          <motion.div key={f.id} className="reaction" style={{ insetInlineEnd: `${f.x}%` }} initial={{ opacity: 0, y: 0, scale: 0.6 }} animate={{ opacity: [0, 1, 1, 0], y: -260, scale: 1.2 }} transition={{ duration: 2.5, ease: 'easeOut' }}>
            <span>{f.e}</span><small>{f.by}</small>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
