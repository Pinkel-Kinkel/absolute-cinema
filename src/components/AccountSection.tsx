import { siteFile } from '../lib/tizen';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLang, useT } from '../i18n';
import {
  approvePairingCode,
  cancelActivePairing,
  cancelPairingForSlot,
  clearRevokedNotice,
  getSignInUiCapabilities,
  isGoogleSignInCancelled,
  removeConnectedDevice,
  signInWithGoogle,
  signInWithGoogleOrBrowser,
  useBrowserSignIn,
  useSignInSteps,
  reopenBrowserGoogleSignIn,
  cancelBrowserGoogleSignIn,
  signOutAccount,
  startPairingSession,
  startPairingSessionForSlot,
  useAccount,
  type ConnectedDevice,
  type DevicePlatform,
  type PairingSession,
} from '../api/firebase';
import { syncAccountNow, useAccountSyncStatus } from '../api/accountSync';
import { isPairCodeValid, normalizePairCode } from '../api/accountSyncCore';
import { AccountQr } from './AccountQr';
import { ConfirmDialog } from './ConfirmDialog';
import { IconTrash, IconTv } from './Icons';
import { Img, toast } from './ui';

export function GoogleLogo() {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
      <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.24 1.27-.96 2.35-2.04 3.07l3.3 2.56c1.92-1.77 3.03-4.38 3.03-7.48 0-.72-.06-1.41-.19-2.05H12z" />
      <path fill="#34A853" d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.3-2.56c-.91.61-2.08.97-3.45.97-2.65 0-4.9-1.79-5.7-4.2H2.89v2.64A10 10 0 0 0 12 22z" />
      <path fill="#FBBC05" d="M6.3 13.75a6.03 6.03 0 0 1 0-3.5V7.61H2.89a10 10 0 0 0 0 8.78l3.41-2.64z" />
      <path fill="#4285F4" d="M12 6.05c1.5 0 2.84.52 3.9 1.53l2.92-2.92C17.05 3.01 14.74 2 12 2A10 10 0 0 0 2.89 7.61l3.41 2.64c.8-2.41 3.05-4.2 5.7-4.2z" />
    </svg>
  );
}

function DeviceIcon({ type }: { type: DevicePlatform }) {
  if (type === 'tv') return <IconTv width={18} height={18} />;
  if (type === 'phone') {
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
        <path d="M11 18h2" />
      </svg>
    );
  }
  if (type === 'desktop') {
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="4" width="19" height="13" rx="2" />
        <path d="M8 20h8M12 17v3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M2.5 12h19M12 2.5a14 14 0 0 1 0 19M12 2.5a14 14 0 0 0 0 19" />
    </svg>
  );
}

function CloudIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17.5 19H7a4.5 4.5 0 0 1-.4-8.98A6 6 0 0 1 18.2 8.2 4 4 0 0 1 17.5 19Z" />
    </svg>
  );
}

function formatCodeSpaced(code: string) {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

function formatCountdown(msLeft: number) {
  const sec = Math.max(0, Math.ceil(msLeft / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatLastSeen(ts: number, lang: 'he' | 'en') {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 2 * 60_000) return lang === 'he' ? 'פעיל עכשיו' : 'Active now';
  try {
    return new Date(ts).toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * Reusable 6-character code + QR box used on signed-out devices (Settings & first-run prompt).
 * TV-friendly: huge readable code, focusable action buttons, auto-closes when paired.
 */
export function PairingCodeBox({ onCancel, onPaired, compact = false, slotId }: {
  onCancel?: () => void;
  onPaired?: () => void;
  compact?: boolean;
  slotId?: string;
}) {
  const t = useT();
  const [session, setSession] = useState<PairingSession | null>(null);
  const [busy, setBusy] = useState(true);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const sessionRef = useRef<PairingSession | null>(null);
  const mountedRef = useRef(true);
  const genRef = useRef(0);

  const cancelSlotOrActive = () => (slotId ? cancelPairingForSlot(slotId) : cancelActivePairing());

  const handleCancel = () => {
    genRef.current += 1;
    const prev = sessionRef.current;
    sessionRef.current = null;
    if (prev) void prev.cancel();
    else void cancelSlotOrActive();
    onCancel?.();
  };

  const start = async () => {
    const myGen = ++genRef.current;
    const prev = sessionRef.current;
    sessionRef.current = null;
    setSession(null);
    setBusy(true);
    setExpired(false);
    setError('');
    if (prev) await prev.cancel();
    else await cancelSlotOrActive();
    if (!mountedRef.current || genRef.current !== myGen) return;
    try {
      const callbacks = {
        onPaired: () => {
          toast(t('accountPairedSuccess'));
          onPaired?.();
        },
        onExpired: () => {
          if (!mountedRef.current || genRef.current !== myGen) return;
          setExpired(true);
          sessionRef.current = null;
        },
        onError: () => {
          if (!mountedRef.current || genRef.current !== myGen) return;
          setError(t('accountPairError'));
        },
      };
      const s = slotId
        ? await startPairingSessionForSlot(slotId, callbacks)
        : await startPairingSession(callbacks);
      if (!mountedRef.current || genRef.current !== myGen) {
        void s.cancel();
        return;
      }
      sessionRef.current = s;
      setSession(s);
      setNow(Date.now());
    } catch (err: any) {
      if (!mountedRef.current || genRef.current !== myGen || err?.code === 'PAIR_CANCELLED') return;
      setError(t('accountPairError'));
    } finally {
      if (mountedRef.current && genRef.current === myGen) {
        setBusy(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void start();
    return () => {
      mountedRef.current = false;
      genRef.current += 1;
      const prev = sessionRef.current;
      sessionRef.current = null;
      if (prev) void prev.cancel();
      else void cancelSlotOrActive();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session || expired) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [session, expired]);

  // a TV's live connection can drop without a word: also ask every few seconds whether the phone approved
  useEffect(() => {
    if (!session || expired) return;
    const id = window.setInterval(() => { void session.checkNow(); }, 4000);
    return () => clearInterval(id);
  }, [session, expired]);

  const isTv = document.documentElement.classList.contains('tv');
  const boxRef = useRef<HTMLDivElement | null>(null);
  // the button the remote was on is replaced when the code arrives
  useEffect(() => {
    if (!isTv || !session || (document.activeElement && document.activeElement !== document.body)) return;
    boxRef.current?.querySelector<HTMLElement>('.acct-actions button')?.focus({ preventScroll: true });
  }, [isTv, session]);

  const copyLink = async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.url);
      toast(t('copied'));
    } catch {
      toast(session.url);
    }
  };

  const remaining = session ? Math.max(0, session.expiresAt - now) : 0;

  return (
    <div ref={boxRef} className={`acct-pair-box${compact ? ' compact' : ''}`}>
      {busy ? (
        <div className="acct-pair-loading">
          <div className="spinner" style={{ width: 28, height: 28, margin: 0 }} />
          <span>{t('accountGeneratingCode')}</span>
          {onCancel ? (
            <button type="button" className="btn btn-glass btn-sm" onClick={handleCancel}>{t('accountCancel')}</button>
          ) : null}
        </div>
      ) : error ? (
        <div className="acct-pair-error">
          <div className="key-state bad">{error}</div>
          <div className="acct-actions">
            <button type="button" className="btn btn-accent btn-sm" onClick={start}>{t('retry')}</button>
            {onCancel ? <button type="button" className="btn btn-glass btn-sm" onClick={handleCancel}>{t('accountCancel')}</button> : null}
          </div>
        </div>
      ) : session ? (
        <div className="acct-pair-grid">
          <div className="acct-pair-qr-col">
            <AccountQr value={session.url} size={compact ? 168 : 188} label={session.code} />
          </div>
          <div className="acct-pair-info-col">
            <div className="acct-pair-label">{t('accountPairCodeLabel')}</div>
            <div className={`acct-pair-code${expired ? ' expired' : ''}`} dir="ltr" aria-live="polite">
              {formatCodeSpaced(session.code)}
            </div>
            <p className="acct-pair-steps">{t('accountPairSteps')}</p>
            <div className="acct-pair-meta">
              {expired ? (
                <span className="acct-expired-tag">{t('accountCodeExpired')}</span>
              ) : (
                <>
                  <span className="acct-dot syncing" />
                  <span>{t('accountWaitingPair')} · <b dir="ltr">{formatCountdown(remaining)}</b></span>
                </>
              )}
            </div>
            <div className="acct-actions">
              {expired ? (
                <button type="button" className="btn btn-accent btn-sm" onClick={start}>{t('accountNewCode')}</button>
              ) : (
                <>
                  {isTv ? null : <button type="button" className="btn btn-glass btn-sm" onClick={copyLink}>{t('accountCopyLink')}</button>}
                  <button type="button" className="btn btn-glass btn-sm" onClick={start}>{t('accountNewCode')}</button>
                </>
              )}
              {onCancel ? (
                <button type="button" className="btn btn-glass btn-sm" onClick={handleCancel}>{t('accountCancel')}</button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Settings top section: Google Sign-In, device pairing (code + QR), connected devices, live sync status. */
export function AccountSection() {
  const t = useT();
  const lang = useLang();
  const account = useAccount();
  const sync = useAccountSyncStatus();

  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleErr, setGoogleErr] = useState('');
  const [showPairCode, setShowPairCode] = useState(() => getSignInUiCapabilities().surface === 'tv');
  const [showApproveForm, setShowApproveForm] = useState(false);
  const [enterCode, setEnterCode] = useState('');
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveErr, setApproveErr] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'signout'; message: string }
    | { kind: 'device'; device: ConnectedDevice; message: string }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const ui = getSignInUiCapabilities();
  const googleLabel = ui.surface === 'desktop' ? t('accountSignInGoogle') : t('accountSignInGmail');

  const handleGoogleSignIn = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    setGoogleErr('');
    clearRevokedNotice();
    try {
      const res = await signInWithGoogleOrBrowser({ onPaired: () => {
        setShowPairCode(false);
        toast(t('accountSignedInToast'));
      } });
      // The browser flow finishes later through onPaired; nothing more to do here.
      if (res.mode !== 'native' && res.mode !== 'popup') return;
      setShowPairCode(false);
      toast(t('accountSignedInToast'));
    } catch (err: any) {
      // A cancel with no account picker shown is usually Google refusing the app (code 12501 / 10):
      // show the code so it can be diagnosed instead of silently doing nothing.
      if (isGoogleSignInCancelled(err)) setGoogleErr(`Google: ${String((err as any)?.code || (err as any)?.message || 'cancelled').slice(0, 80)}`);
      if (!isGoogleSignInCancelled(err)) {
        const code = String(err?.code || '');
        if (code === 'auth/popup-blocked') setGoogleErr(t('accountPopupBlocked'));
        else if (code === 'auth/native-plugin-unavailable') setGoogleErr(t('accountNativeUnavailable'));
        else setGoogleErr(`${t('accountSignInFailed')} (${String(err?.code || err?.message || 'unknown').slice(0, 80)})`);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleApproveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizePairCode(enterCode);
    if (!isPairCodeValid(norm) || approveBusy) {
      setApproveErr(t('accountPairInvalid'));
      return;
    }
    setApproveBusy(true);
    setApproveErr('');
    try {
      const res = await approvePairingCode(norm);
      setEnterCode('');
      setShowApproveForm(false);
      toast(`${t('accountDeviceLinked')}: ${res.deviceName}`);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'EXPIRED') setApproveErr(t('accountCodeExpired'));
      else if (code === 'NOT_FOUND' || code === 'ALREADY_USED') setApproveErr(t('accountPairNotFound'));
      else if (code === 'INVALID_CODE') setApproveErr(t('accountPairInvalid'));
      else setApproveErr(t('accountPairError'));
    } finally {
      setApproveBusy(false);
    }
  };

  const handleSyncNow = async () => {
    if (syncBusy) return;
    setSyncBusy(true);
    const ok = await syncAccountNow();
    setSyncBusy(false);
    toast(ok ? t('stremioSyncDone') : t('stremioSyncFailed'));
  };

  const handleRemoveDevice = (dev: ConnectedDevice) => {
    if (removingId) return;
    const msg = dev.isCurrent ? t('accountSignOutConfirm') : `${t('accountRemoveDeviceConfirm')} (${dev.name})?`;
    setConfirmAction({ kind: 'device', device: dev, message: msg });
  };

  const handleSignOut = () => {
    setConfirmAction({ kind: 'signout', message: t('accountSignOutConfirm') });
  };

  const runConfirmed = async () => {
    if (!confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === 'signout') {
        await signOutAccount();
        toast(t('accountSignedOutToast'));
      } else {
        const dev = confirmAction.device;
        setRemovingId(dev.id);
        await removeConnectedDevice(dev);
        toast(dev.isCurrent ? t('accountSignedOutToast') : t('accountDeviceRemovedToast'));
      }
    } catch {
      toast(t('error'));
    } finally {
      setRemovingId(null);
      setConfirmBusy(false);
      setConfirmAction(null);
    }
  };

  if (account.status === 'loading') {
    return (
      <>
        <div className="acct-head">
          <span className="acct-badge"><CloudIcon /></span>
          <div className="acct-head-text">
            <h3>{t('secAccount')}</h3>
            <p className="set-hint">{t('accountHint')}</p>
          </div>
        </div>
        <div className="acct-pair-loading">
          <div className="spinner" style={{ width: 22, height: 22, margin: 0 }} />
          <span>{t('loading')}</span>
        </div>
      </>
    );
  }

  if (account.status === 'signedIn') {
    const profile = account.profile;
    const initial = (profile?.displayName || profile?.email || 'A').trim().charAt(0).toUpperCase();
    const dotCls = sync.state === 'syncing' || syncBusy
      ? 'syncing'
      : sync.state === 'error'
        ? 'warn'
        : sync.state === 'offline'
          ? 'off'
          : '';
    const syncText = sync.state === 'syncing' || syncBusy
      ? t('accountSyncing')
      : sync.state === 'offline'
        ? t('accountOffline')
        : sync.state === 'error'
          ? t('accountSyncError')
          : t('accountSynced');

    return (
      <>
        <div className="acct-head">
          <span className="acct-badge"><CloudIcon /></span>
          <div className="acct-head-text">
            <h3>{t('secAccount')}</h3>
            <p className="set-hint">{t('accountHint')}</p>
          </div>
        </div>

        <div className="acct-user">
          <div className="acct-avatar">
            <Img src={profile?.photoURL} alt="" fallback={<span>{initial}</span>} />
          </div>
          <div className="acct-user-info">
            {profile?.displayName ? <div className="acct-user-name">{profile.displayName}</div> : null}
            <div className="acct-user-email" dir="ltr">{profile?.email || account.accountUid}</div>
            <div className="acct-sync-line">
              <span className={`acct-dot ${dotCls}`} />
              <span>{syncText}</span>
              {account.isPaired ? <span className="acct-chip">{t('accountPairedBadge')}</span> : null}
            </div>
          </div>
          <div className="acct-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => { setShowApproveForm((v) => !v); setApproveErr(''); }}>
              {t('accountLinkDevice')}
            </button>
            <button type="button" className="btn btn-glass btn-sm" onClick={handleSyncNow} disabled={syncBusy || sync.state === 'syncing'}>
              {syncBusy || sync.state === 'syncing' ? t('accountSyncing') : t('accountSyncNow')}
            </button>
            <button type="button" className="btn btn-glass btn-sm acct-signout-btn" onClick={handleSignOut}>
              {t('accountSignOut')}
            </button>
          </div>
        </div>

        {showApproveForm ? (
          <form className="acct-approve-box" onSubmit={handleApproveSubmit}>
            <div className="acct-approve-head">
              <label htmlFor="acct-pair-input">{t('accountEnterCodeLabel')}</label>
              <p className="set-hint" style={{ margin: '2px 0 0' }}>{t('accountEnterCodeHint')}</p>
            </div>
            <div className="field">
              <input
                id="acct-pair-input"
                className="input acct-code-input"
                value={enterCode}
                onChange={(e) => { setEnterCode(normalizePairCode(e.target.value)); setApproveErr(''); }}
                placeholder="ABC123"
                maxLength={7}
                dir="ltr"
                autoComplete="off"
                spellCheck={false}
                autoFocus
              />
              <button type="submit" className="btn btn-primary btn-sm" style={{ height: 42 }} disabled={approveBusy || !isPairCodeValid(enterCode)}>
                {approveBusy ? '…' : t('accountApproveBtn')}
              </button>
            </div>
            {approveErr ? <div className="key-state bad">{approveErr}</div> : null}
          </form>
        ) : null}

        <div className="acct-devices">
          <div className="acct-devices-head">
            <span>{t('accountDevicesTitle')}</span>
            <span className="acct-devices-count">{account.devices.length}</span>
          </div>
          {account.devices.length === 0 ? (
            <p className="set-hint" style={{ margin: '6px 0 0' }}>{t('accountNoOtherDevices')}</p>
          ) : (
            <div className="acct-devices-list">
              {account.devices.map((dev) => (
                <div key={dev.id} className="acct-device-row">
                  <span className="acct-device-icon"><DeviceIcon type={dev.type} /></span>
                  <div className="grow">
                    <div className="acct-device-name">
                      <span dir="auto">{dev.name}</span>
                      {dev.isCurrent ? <span className="acct-this-device">{t('accountThisDevice')}</span> : null}
                    </div>
                    <div className="acct-device-sub">
                      {formatLastSeen(dev.lastSeenAt, lang)}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-glass btn-sm acct-remove-dev"
                    onClick={() => handleRemoveDevice(dev)}
                    disabled={removingId === dev.id}
                    aria-label={`${t('remove')} ${dev.name}`}
                  >
                    <IconTrash width={15} height={15} />
                    <span>{t('remove')}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <ConfirmDialog
          open={Boolean(confirmAction)}
          message={confirmAction?.message || ''}
          confirmLabel={confirmAction?.kind === 'signout' ? t('accountSignOut') : t('remove')}
          busy={confirmBusy}
          onConfirm={() => void runConfirmed()}
          onCancel={() => setConfirmAction(null)}
        />
      </>
    );
  }

  // Signed-out state
  return (
    <>
      <div className="acct-head">
        <span className="acct-badge"><CloudIcon /></span>
        <div className="acct-head-text">
          <h3>{t('secAccount')}</h3>
          <p className="set-hint">{t('accountHint')}</p>
        </div>
      </div>

      {account.revokedNotice ? (
        <div className="acct-revoked-note">{t('accountRevokedNotice')}</div>
      ) : null}

      {!showPairCode || !ui.showCodeOption ? (
        <div className="acct-signin-actions">
          {ui.canGoogle ? (
            <button type="button" className="btn btn-google" onClick={handleGoogleSignIn} disabled={googleBusy}>
              <GoogleLogo />
              <span>{googleBusy ? t('accountSigningIn') : googleLabel}</span>
            </button>
          ) : null}
          {ui.showCodeOption ? (
            <button
              type="button"
              className={ui.codeIsSecondary ? 'btn btn-glass btn-sm' : `btn ${ui.canGoogle ? 'btn-glass' : 'btn-accent'}`}
              onClick={() => { clearRevokedNotice(); setGoogleErr(''); setShowPairCode(true); }}
              disabled={googleBusy}
            >
              {ui.codeIsSecondary ? t('accountTvCodeFallback') : t('accountSignInCode')}
            </button>
          ) : null}
        </div>
      ) : (
        <PairingCodeBox onCancel={() => setShowPairCode(false)} onPaired={() => setShowPairCode(false)} />
      )}

      {!ui.canGoogle && !showPairCode ? (
        <p className="acct-note">{t('accountWebViewPairHint')}</p>
      ) : null}

      {googleErr ? <div className="key-state bad">{googleErr}</div> : null}
      <BrowserSignInWait />
    </>
  );
}

/** While the phone/TV app waits for the Gmail sign-in that continues in the system browser. */
export function BrowserSignInWait() {
  const t = useT();
  const st = useBrowserSignIn();
  const steps = useSignInSteps();
  const [build, setBuild] = useState('');
  useEffect(() => {
    fetch(siteFile('version.json'), { cache: 'no-store' }).then((r) => r.json()).then((v) => setBuild(String(v?.commit || '').slice(0, 7))).catch(() => {});
  }, []);
  // the step-by-step trace is for debugging only (?debug=1), never shown to users
  const debug = /[?&]debug=1/.test(location.search + location.hash);
  const trace = debug && steps.length ? (
    <pre dir="ltr" style={{ fontSize: 11, opacity: 0.75, whiteSpace: 'pre-wrap', margin: '10px 0 0' }}>{[`build ${build}`, ...steps].join(' · ')}</pre>
  ) : null;
  if (st.status !== 'waiting' && st.status !== 'starting') return trace;
  return (
    <div className="key-state" style={{ marginTop: 12 }}>
      <p style={{ margin: '0 0 10px' }}>{t('accountBrowserWaiting')}</p>
      {st.url ? (
        <>
          <a className="btn btn-accent btn-sm" style={{ marginBottom: 10 }} href={`googlechrome://navigate?url=${encodeURIComponent(st.url)}`}>{t('accountBrowserReopen')}</a>
          <p className="set-hint" style={{ margin: '0 0 10px' }}>{t('accountBrowserManual')}</p>
          <div className="pair-code-pill" dir="ltr" style={{ fontSize: 15, userSelect: 'all', wordBreak: 'break-all' }}>{st.url.replace(/^https:\/\//, '')}</div>
        </>
      ) : null}
      <div className="acct-actions">
        <button type="button" className="btn btn-glass btn-sm" onClick={() => reopenBrowserGoogleSignIn()}>{t('accountBrowserReopen')}</button>
        <button type="button" className="btn btn-glass btn-sm" onClick={() => { void cancelBrowserGoogleSignIn(); }}>{t('accountCancel')}</button>
      </div>
      {trace}
    </div>
  );
}
