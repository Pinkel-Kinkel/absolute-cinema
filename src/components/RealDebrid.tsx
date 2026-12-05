import { useEffect, useState } from 'react';
import { checkRdUserDevice } from '../api/sources';
import { updateSettings, useStore } from '../store';
import { useLang } from '../i18n';
import { Switch, toast } from './ui';
import { api, runMode } from '../api/backendClient';

interface RdUser {
  username: string;
  type: string;
  premium: number;
  expiration: string | null;
}

const STR = {
  he: {
    label: 'מפתח Real-Debrid',
    hintBefore: 'ניגון ישיר ומהיר של טורנטים דרך Real-Debrid. את הטוקן מוצאים ב-',
    test: 'בדיקה',
    save: 'שמור',
    saved: 'נשמר',
    cleared: 'המפתח הוסר',
    bad: 'הטוקן לא תקין או שאין חיבור ל-Real-Debrid',
    premiumUntil: 'פרימיום עד',
    daysLeft: 'ימים',
    freeAccount: 'חשבון חינמי (נדרש פרימיום להזרמה)',
    toggle: 'נגן טורנטים דרך Real-Debrid',
    toggleHint: 'כשפעיל, מקורות טורנט מתוספים מנוגנים ישירות דרך Real-Debrid במקום מנוע ה-BitTorrent המקומי',
    serverOnly: 'הזרמה דרך Real-Debrid זמינה כשמריצים את האפליקציה על המחשב',
  },
  en: {
    label: 'Real-Debrid token',
    hintBefore: 'Stream torrents directly at full speed via Real-Debrid. Get your token at ',
    test: 'Test',
    save: 'Save',
    saved: 'Saved',
    cleared: 'Token removed',
    bad: 'Invalid token or could not reach Real-Debrid',
    premiumUntil: 'Premium until',
    daysLeft: 'days',
    freeAccount: 'Free account (premium required to stream)',
    toggle: 'Play torrents via Real-Debrid',
    toggleHint: 'When enabled, torrent sources from addons stream through Real-Debrid instead of the local BitTorrent engine',
    serverOnly: 'Real-Debrid streaming is available when running on desktop',
  },
} as const;

function formatExpiry(iso: string | null, lang: 'he' | 'en') {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function RealDebrid() {
  const lang = useLang();
  const L = STR[lang];
  const rdKey = useStore((x) => x.settings.rdKey || '');
  const rdEnabled = useStore((x) => x.settings.rdEnabled !== false);
  const [v, setV] = useState(rdKey);
  const [status, setStatus] = useState<'idle' | 'checking' | 'ok' | 'bad'>(rdKey ? 'ok' : 'idle');
  const [user, setUser] = useState<RdUser | null>(null);
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => { setV(rdKey); }, [rdKey]);

  const verify = async (saveOnOk: boolean) => {
    const k = v.trim();
    if (!k) {
      if (saveOnOk && rdKey) {
        updateSettings({ rdKey: '' });
        toast(L.cleared);
      }
      setUser(null);
      setErrMsg('');
      setStatus('idle');
      return;
    }
    setStatus('checking');
    setErrMsg('');
    try {
      // device-local check: the phone/TV talks to api.real-debrid.com itself (no PC server needed)
      const j = await checkRdUserDevice(k);
      if (!j?.username) {
        setUser(null);
        setErrMsg(L.bad);
        setStatus('bad');
        return;
      }
      setUser(j as RdUser);
      setStatus('ok');
      if (saveOnOk || k !== rdKey) {
        updateSettings({ rdKey: k });
        toast(L.saved);
      }
    } catch {
      setUser(null);
      setErrMsg(L.bad);
      setStatus('bad');
    }
  };

  const expiry = user ? formatExpiry(user.expiration, lang) : '';
  const days = user && user.premium > 0 ? Math.ceil(user.premium / 86400) : 0;

  return (
    <>
      <div className="set-row" style={{ display: 'block' }}>
        <label>{L.label}</label>
        <p className="set-hint" style={{ margin: '2px 0 8px' }}>
          {L.hintBefore}
          <a href="https://real-debrid.com/apitoken" target="_blank" rel="noreferrer" className="person-link" dir="ltr">
            real-debrid.com/apitoken
          </a>
        </p>
        <div className="field">
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={v}
            onChange={(e) => { setV(e.target.value); setStatus('idle'); setUser(null); setErrMsg(''); }}
            onKeyDown={(e) => e.key === 'Enter' && verify(true)}
            spellCheck={false}
            dir="ltr"
            placeholder="••••••••"
          />
          <button className="btn btn-glass btn-sm" style={{ height: 42 }} onClick={() => verify(false)} disabled={status === 'checking' || !v.trim()}>
            {status === 'checking' ? '…' : L.test}
          </button>
          <button className="btn btn-glass btn-sm" style={{ height: 42 }} onClick={() => verify(true)} disabled={status === 'checking'}>
            {status === 'checking' ? '…' : L.save}
          </button>
        </div>
        {status === 'ok' && user ? (
          <div className="key-state ok">
            ✓ {user.username}
            {user.type === 'premium' && expiry
              ? ` · ${L.premiumUntil} ${expiry}${days > 0 ? ` (${days} ${L.daysLeft})` : ''}`
              : ` · ${L.freeAccount}`}
          </div>
        ) : status === 'ok' ? (
          <div className="key-state ok">✓</div>
        ) : status === 'bad' ? (
          <div className="key-state bad">✕ {errMsg || L.bad}</div>
        ) : null}
        {runMode === 'proxy' ? <p className="tip-line" style={{ margin: '6px 0 0' }}>{L.serverOnly}</p> : null}
      </div>

      <div className="set-row">
        <div className="grow">
          <label>{L.toggle}</label>
          <p className="set-hint" style={{ margin: 0 }}>{L.toggleHint}</p>
        </div>
        <Switch on={rdEnabled} onChange={(on) => updateSettings({ rdEnabled: on })} label={L.toggle} />
      </div>
    </>
  );
}
