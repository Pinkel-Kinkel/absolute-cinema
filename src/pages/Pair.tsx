import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { useT } from '../i18n';
import { navigate } from '../router';
import {
  approvePairingCode,
  canUseGooglePopup,
  peekPairingCode,
  signInWithGoogleWeb,
  useAccount,
  useDeviceProfiles,
  type PairPreview,
} from '../api/firebase';
import { isPairCodeValid, normalizePairCode } from '../api/accountSyncCore';
import { GoogleLogo } from '../components/AccountSection';
import { IconCheck } from '../components/Icons';
import { Spinner, toast } from '../components/ui';

/** Codes approved since the app was opened: the Android app opens the scanned link several times while it starts, and a
 *  second look at a used code said 'not found' although the TV was already signed in. */
const approved = new Map<string, string>();

/**
 * Dedicated pairing confirmation page opened by QR codes: /#/pair?code=XXXX.
 * Signs the user into Google if needed, previews the waiting device, and approves pairing.
 */
export function Pair({ initialCode }: { initialCode: string }) {
  const t = useT();
  const account = useAccount();
  const deviceProfiles = useDeviceProfiles();

  const [code, setCode] = useState(() => normalizePairCode(initialCode));
  const [preview, setPreview] = useState<PairPreview | null>(null);
  const [peeking, setPeeking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState('');
  const [doneDevice, setDoneDevice] = useState<string | null>(() => approved.get(normalizePairCode(initialCode)) ?? null);
  // Opened from the phone/TV app's 'Sign in with Gmail' (…&auto=1): approve by itself once signed in.
  const auto = new URLSearchParams(location.hash.split('?')[1] || '').get('auto') === '1';
  // The TV's QR scanned with the phone camera opens this page in the phone's browser; the phone app
  // is already signed in, so offer to continue there (absolutecinema://pair, new APK).
  const inPhoneBrowser = /Android/i.test(navigator.userAgent) && !(window as any).Capacitor?.isNativePlatform?.() && !auto && !/[?&]web=1/.test(location.hash);
  const appLink = `intent://pair?code=${encodeURIComponent(code)}#Intent;scheme=absolutecinema;package=app.cinema.player;S.browser_fallback_url=${encodeURIComponent(`${location.origin}${location.pathname}#/pair?code=${code}&web=1`)};end`;
  useEffect(() => {
    if (inPhoneBrowser && isPairCodeValid(code)) { try { location.href = appLink; } catch { /* stay here */ } }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const norm = normalizePairCode(initialCode);
    if (norm) { setCode(norm); setDoneDevice(approved.get(norm) ?? null); }
  }, [initialCode]);

  // Once signed in and a full 6-char code is present, load the waiting device's info
  useEffect(() => {
    if (account.status !== 'signedIn' || !isPairCodeValid(code) || doneDevice) {
      setPreview(null);
      return;
    }
    let live = true;
    setPeeking(true);
    setError('');
    peekPairingCode(code)
      .then((info) => {
        if (!live) return;
        setPreview(info);
      })
      .catch((err: any) => {
        if (!live) return;
        setPreview(null);
        const c = String(err?.code || '');
        if (c === 'EXPIRED') setError(t('accountCodeExpired'));
        else if (c === 'NOT_FOUND' || c === 'ALREADY_USED') setError(t('accountPairNotFound'));
        else setError(t('accountPairError'));
      })
      .finally(() => {
        if (live) setPeeking(false);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.status, code, doneDevice]);

  const handleGoogle = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    setError('');
    try {
      await signInWithGoogleWeb({ allowRedirectFallback: true, autoPairCode: code, autoPair: auto });
    } catch (err: any) {
      const c = String(err?.code || '');
      if (c !== 'auth/popup-closed-by-user' && c !== 'auth/cancelled-popup-request') {
        setError(c === 'auth/popup-blocked' ? t('accountPopupBlocked') : t('accountSignInFailed'));
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleApprove = async (e?: FormEvent) => {
    e?.preventDefault();
    const norm = normalizePairCode(code);
    if (!isPairCodeValid(norm) || busy) {
      setError(t('accountPairInvalid'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await approvePairingCode(norm);
      approved.set(norm, res.deviceName);
      setDoneDevice(res.deviceName);
      toast(`${t('accountDeviceLinked')}: ${res.deviceName}`);
    } catch (err: any) {
      const c = String(err?.code || '');
      if (c === 'EXPIRED') setError(t('accountCodeExpired'));
      else if (c === 'NOT_FOUND' || c === 'ALREADY_USED') setError(t('accountPairNotFound'));
      else if (c === 'INVALID_CODE') setError(t('accountPairInvalid'));
      else setError(t('accountPairError'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (auto && preview && !busy && !doneDevice && !error) void handleApprove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, preview]);

  return (
    <div className="page-pad pair-page">
      <motion.section
        className="pair-card set-section"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24 }}
      >
        <h1 className="pair-title">{t('accountLinkDevice')}</h1>
        {inPhoneBrowser && isPairCodeValid(code) && !doneDevice ? (
          <a className="btn btn-accent" style={{ width: '100%', marginBottom: 14 }} href={appLink}>{t('accountOpenInApp')}</a>
        ) : null}

        {account.status === 'loading' ? (
          <Spinner />
        ) : doneDevice ? (
          <div className="pair-done">
            <span className="pair-done-icon"><IconCheck width={30} height={30} /></span>
            <h2>{auto ? t('accountBrowserDone') : t('accountDeviceLinked')}</h2>
            <p className="set-hint" dir="auto">{doneDevice}</p>
            <div className="acct-actions" style={{ justifyContent: 'center', marginTop: 18 }}>
              <button type="button" className="btn btn-accent" onClick={() => navigate('/', true)}>
                {t('home')}
              </button>
              <button type="button" className="btn btn-glass" onClick={() => navigate('/settings')}>
                {t('goSettings')}
              </button>
            </div>
          </div>
        ) : account.status === 'signedOut' ? (
          <div className="pair-signin">
            <p className="set-hint">{t('accountPairNeedSignIn')}</p>
            {code ? (
              <div className="pair-code-pill" dir="ltr">
                {code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code}
              </div>
            ) : null}
            {canUseGooglePopup() ? (
              <button type="button" className="btn btn-google" onClick={handleGoogle} disabled={googleBusy}>
                <GoogleLogo />
                <span>{googleBusy ? t('accountSigningIn') : t('accountSignInGoogle')}</span>
              </button>
            ) : (
              <p className="set-hint">{t('accountPairOpenInBrowser')}</p>
            )}
            {error ? <div className="key-state bad" style={{ marginTop: 12 }}>{error}</div> : null}
          </div>
        ) : (
          <form className="pair-form" onSubmit={handleApprove}>
            <p className="set-hint">
              {t('accountPairAs')} <b dir="ltr">{account.profile?.email || account.accountUid}</b>
              {deviceProfiles.profiles.length > 1 ? (
                <>
                  {' '}
                  <button type="button" className="person-link" onClick={() => navigate('/profiles')}>
                    ({t('switchProfile')})
                  </button>
                </>
              ) : null}
            </p>
            <label htmlFor="pair-page-code" className="pair-label">{t('accountEnterCodeLabel')}</label>
            <input
              id="pair-page-code"
              className="input acct-code-input pair-big-input"
              value={code}
              onChange={(e) => { setCode(normalizePairCode(e.target.value)); setError(''); }}
              placeholder="ABC123"
              maxLength={7}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
            />
            {peeking ? (
              <p className="set-hint" style={{ marginTop: 10 }}>{t('loading')}</p>
            ) : preview ? (
              <div className="pair-preview-device">
                <span>{t('accountPairDeviceReady')}</span>
                <b dir="auto">{preview.deviceName}</b>
              </div>
            ) : null}
            {error ? <div className="key-state bad" style={{ marginTop: 10 }}>{error}</div> : null}
            <div className="acct-actions" style={{ marginTop: 18 }}>
              <button type="submit" className="btn btn-accent" disabled={busy || !isPairCodeValid(code)}>
                {busy ? '…' : t('accountApproveBtn')}
              </button>
              <button type="button" className="btn btn-glass" onClick={() => navigate('/', true)}>
                {t('accountCancel')}
              </button>
            </div>
          </form>
        )}
      </motion.section>
    </div>
  );
}
