import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { useT } from '../i18n';
import { useStore } from '../store';
import {
  hasUserAddons,
  initStremioSync,
  login,
  logout,
  syncNow,
  useStremioSyncStatus,
} from '../api/stremioAccount';
import { Img, toast } from './ui';
import './stremio-account.css';

const WELCOME_DISMISSED_KEY = 'marquee-stremio-welcome-dismissed';

function StremioIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.5 21.5 12 12 21.5 2.5 12 12 2.5Zm-1.8 5.9v7.2l6.1-3.6-6.1-3.6Z" />
    </svg>
  );
}

/** Settings top section: sign in to Stremio, see sync status, sync now or sign out. */
export function StremioAccount() {
  const t = useT();
  const account = useStore((s) => s.settings.stremio);
  const addonsCount = useStore((s) => s.settings.addons.length);
  const myListCount = useStore((s) => s.myList.length);
  const sync = useStremioSyncStatus();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    initStremioSync(true);
  }, []);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    setError('');
    try {
      const { summary } = await login(email, password);
      setPassword('');
      setEmail('');
      toast(`${t('stremioSignedIn')} · ${summary.addons} ${t('stremioAddonsCount')} · ${summary.library} ${t('stremioLibraryCount')}`);
    } catch (err: any) {
      setError(err?.code === 'INVALID_CREDENTIALS' ? t('stremioLoginFailed') : t('error'));
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    const res = await syncNow();
    if (res) {
      toast(`${t('stremioSyncDone')}: ${res.addons} ${t('stremioAddonsCount')} · ${res.library} ${t('stremioLibraryCount')}`);
    } else if (!sync.expired) {
      toast(t('stremioSyncFailed'));
    }
  };

  const handleLogout = async () => {
    await logout();
    toast(t('stremioSignedOut'));
  };

  if (account?.authKey) {
    const shownAddons = account.syncedAddons ?? addonsCount;
    const shownLibrary = account.syncedLibrary ?? myListCount;
    const initial = (account.name || account.email || 'S').trim().charAt(0).toUpperCase();
    return (
      <>
        <div className="stremio-head">
          <span className="stremio-badge"><StremioIcon /></span>
          <div className="stremio-head-text">
            <h3>{t('secStremio')}</h3>
            <p className="set-hint">{t('stremioAccountHint')}</p>
          </div>
        </div>
        <div className="stremio-user">
          <div className="stremio-avatar">
            <Img src={account.avatar} alt="" fallback={<span>{initial}</span>} />
          </div>
          <div className="stremio-user-info">
            {account.name ? <div className="stremio-user-name">{account.name}</div> : null}
            <div className="stremio-user-email" dir="ltr">{account.email}</div>
            <div className="stremio-sync-line">
              <span className={`stremio-dot${sync.syncing ? ' syncing' : sync.expired || sync.error ? ' warn' : ''}`} />
              <span>
                {sync.syncing
                  ? t('stremioSyncing')
                  : sync.expired
                    ? t('stremioSessionExpired')
                    : `${t('stremioSyncedPrefix')}: ${shownAddons} ${t('stremioAddonsCount')} · ${shownLibrary} ${t('stremioLibraryCount')}`}
              </span>
            </div>
          </div>
          <div className="stremio-actions">
            <button type="button" className="btn btn-glass btn-sm" onClick={handleSync} disabled={sync.syncing}>
              {sync.syncing ? t('stremioSyncing') : t('stremioSyncNow')}
            </button>
            <button type="button" className="btn btn-glass btn-sm stremio-signout-btn" onClick={handleLogout} disabled={sync.syncing}>
              {t('stremioSignOut')}
            </button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="stremio-head">
        <span className="stremio-badge"><StremioIcon /></span>
        <div className="stremio-head-text">
          <h3>{t('secStremio')}</h3>
          <p className="set-hint">{t('stremioAccountHint')}</p>
        </div>
      </div>
      <form className="stremio-form" onSubmit={handleLogin}>
        <input
          className="input"
          type="email"
          placeholder={t('stremioEmail')}
          value={email}
          onChange={(e) => { setEmail(e.target.value); setError(''); }}
          dir="ltr"
          autoComplete="email"
          required
        />
        <input
          className="input"
          type="password"
          placeholder={t('stremioPassword')}
          value={password}
          onChange={(e) => { setPassword(e.target.value); setError(''); }}
          dir="ltr"
          autoComplete="current-password"
          required
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !email.trim() || !password}>
          {busy ? t('stremioSigningIn') : t('stremioSignIn')}
        </button>
      </form>
      <p className="stremio-note">{t('stremioPasswordNote')}</p>
      {error ? <div className="key-state bad">{error}</div> : null}
    </>
  );
}

/** Friendly first-run welcome card on Home when not signed in and no user addons are installed. */
export function StremioWelcomeCard() {
  const t = useT();
  const account = useStore((s) => s.settings.stremio);
  const addons = useStore((s) => s.settings.addons);
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(WELCOME_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    initStremioSync(true);
  }, []);

  if (dismissed || account?.authKey || hasUserAddons(addons)) return null;

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(WELCOME_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    setError('');
    try {
      const { summary } = await login(email, password);
      setPassword('');
      setEmail('');
      toast(`${t('stremioSignedIn')} · ${summary.addons} ${t('stremioAddonsCount')} · ${summary.library} ${t('stremioLibraryCount')}`);
    } catch (err: any) {
      setError(err?.code === 'INVALID_CREDENTIALS' ? t('stremioLoginFailed') : t('error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.section
      className="stremio-welcome"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28 }}
    >
      <div className="stremio-welcome-top">
        <span className="stremio-badge"><StremioIcon /></span>
        <div className="stremio-head-text">
          <h2 className="stremio-welcome-title">{t('stremioWelcomeTitle')}</h2>
          <p className="stremio-welcome-desc">{t('stremioWelcomeDesc')}</p>
        </div>
        <button type="button" className="stremio-welcome-dismiss" onClick={dismiss}>
          {t('stremioWelcomeDismiss')}
        </button>
      </div>
      <form className="stremio-form" onSubmit={handleLogin}>
        <input
          className="input"
          type="email"
          placeholder={t('stremioEmail')}
          value={email}
          onChange={(e) => { setEmail(e.target.value); setError(''); }}
          dir="ltr"
          autoComplete="email"
          required
        />
        <input
          className="input"
          type="password"
          placeholder={t('stremioPassword')}
          value={password}
          onChange={(e) => { setPassword(e.target.value); setError(''); }}
          dir="ltr"
          autoComplete="current-password"
          required
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !email.trim() || !password}>
          {busy ? t('stremioSigningIn') : t('stremioSignIn')}
        </button>
      </form>
      <p className="stremio-note">{t('stremioPasswordNote')}</p>
      {error ? <div className="key-state bad">{error}</div> : null}
    </motion.section>
  );
}
