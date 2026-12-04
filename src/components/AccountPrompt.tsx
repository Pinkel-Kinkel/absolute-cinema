import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../i18n';
import {
  clearRevokedNotice,
  getSignInUiCapabilities,
  isGoogleSignInCancelled,
  isPhoneOrTvClient,
  signInWithGoogle,
  signInWithGoogleOrBrowser,
  useAccount,
} from '../api/firebase';
import { BrowserSignInWait, GoogleLogo, PairingCodeBox } from './AccountSection';
import { IconX } from './Icons';
import { toast } from './ui';

const PROMPT_DISMISSED_KEY = 'ac-account-prompt-dismissed';

/**
 * First-run account sign-in prompt on Android phone & Android TV.
 * Phone shows Gmail sign-in only; TV shows Gmail first with a small secondary pairing-code option.
 */
export function AccountPrompt() {
  const t = useT();
  const account = useAccount();
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(PROMPT_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [showCode, setShowCode] = useState(() => getSignInUiCapabilities().surface === 'tv');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleErr, setGoogleErr] = useState('');

  if (!isPhoneOrTvClient()) return null;
  if (dismissed || account.status !== 'signedOut') return null;

  const ui = getSignInUiCapabilities();

  const dismiss = () => {
    setDismissed(true);
    setShowCode(false);
    setGoogleErr('');
    try { localStorage.setItem(PROMPT_DISMISSED_KEY, '1'); } catch { /* ignore */ }
  };

  const handleGoogleSignIn = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    setGoogleErr('');
    clearRevokedNotice();
    try {
      const res = await signInWithGoogleOrBrowser({ onPaired: () => {
        toast(t('accountSignedInToast'));
        dismiss();
      } });
      // The browser flow finishes later through onPaired; nothing more to do here.
      if (res.mode !== 'native' && res.mode !== 'popup') return;
      toast(t('accountSignedInToast'));
      dismiss();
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

  return (
    <AnimatePresence>
      <motion.div
        className="acct-prompt-backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        role="dialog"
        aria-modal="true"
        aria-label={t('accountPromptTitle')}
      >
        <motion.div
          className="acct-prompt-card"
          initial={{ opacity: 0, y: 18, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 320, damping: 28 }}
        >
          <button type="button" className="icon-btn acct-prompt-close" onClick={dismiss} aria-label={t('stremioWelcomeDismiss')}>
            <IconX />
          </button>
          <h2 className="acct-prompt-title">{t('accountPromptTitle')}</h2>
          <p className="acct-prompt-desc">{ui.canGoogle ? t('accountGmailPromptDesc') : t('accountPromptDesc')}</p>

          {showCode && ui.showCodeOption ? (
            <PairingCodeBox compact onCancel={() => setShowCode(false)} onPaired={dismiss} />
          ) : (
            <>
              <div className="acct-prompt-actions" style={{ alignItems: 'center' }}>
                {ui.canGoogle ? (
                  <button
                    type="button"
                    className="btn btn-google"
                    onClick={handleGoogleSignIn}
                    disabled={googleBusy}
                    autoFocus
                  >
                    <GoogleLogo />
                    <span>{googleBusy ? t('accountSigningIn') : t('accountSignInGmail')}</span>
                  </button>
                ) : null}
                {ui.showCodeOption ? (
                  <button
                    type="button"
                    className={ui.codeIsSecondary ? 'btn btn-glass btn-sm' : 'btn btn-accent'}
                    onClick={() => { setGoogleErr(''); setShowCode(true); }}
                    disabled={googleBusy}
                    autoFocus={!ui.canGoogle}
                  >
                    {ui.codeIsSecondary ? t('accountTvCodeFallback') : t('accountSignInCode')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={ui.codeIsSecondary ? 'btn btn-glass btn-sm' : 'btn btn-glass'}
                  onClick={dismiss}
                  disabled={googleBusy}
                >
                  {t('stremioWelcomeDismiss')}
                </button>
              </div>
              {googleErr ? <div className="key-state bad" style={{ marginTop: 12 }}>{googleErr}</div> : null}
              <BrowserSignInWait />
            </>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
