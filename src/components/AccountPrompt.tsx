import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../i18n';
import {
  clearRevokedNotice,
  getSignInUiCapabilities,
  isGoogleSignInCancelled,
  isPhoneOrTvClient,
  signInWithGoogleOrBrowser,
  useAccount,
  useDeviceProfiles,
} from '../api/firebase';
import { isFocusableControl, restoreTvFocus } from '../lib/tvnav';
import { BrowserSignInWait, GoogleLogo, PairingCodeBox } from './AccountSection';
import { IconX } from './Icons';
import { toast } from './ui';

export const PROMPT_DISMISSED_KEY = 'ac-account-prompt-dismissed';

/**
 * First-run account sign-in prompt on Android phone & Android TV.
 * Phone shows Gmail sign-in only; TV shows Gmail first with a small secondary pairing-code option.
 */
export function AccountPrompt() {
  const t = useT();
  const account = useAccount();
  const deviceProfiles = useDeviceProfiles();
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(PROMPT_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [showCode, setShowCode] = useState(() => getSignInUiCapabilities().surface === 'tv');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleErr, setGoogleErr] = useState('');
  const cardRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  const isOpen = isPhoneOrTvClient() && !dismissed && account.status === 'signedOut' && deviceProfiles.profiles.length === 0;

  const dismiss = useCallback(() => {
    setDismissed(true);
    setShowCode(false);
    setGoogleErr('');
    try { localStorage.setItem(PROMPT_DISMISSED_KEY, '1'); } catch { /* ignore */ }
    restoreTvFocus(prevFocusRef.current, { immediate: true });
  }, []);

  // Capture sensible return focus, handle Android TV Back (ac-back) & browser Escape/GoBack while open
  useEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement as HTMLElement | null;
    prevFocusRef.current =
      active &&
      isFocusableControl(active) &&
      !active.closest('.acct-prompt-card') &&
      !active.closest('.tv-rail')
        ? active
        : null;

    const onBack = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      dismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    window.addEventListener('ac-back', onBack);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('ac-back', onBack);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [isOpen, dismiss]);

  // Keep TV focus on a real button inside the prompt when opened or when switching code/button views
  useEffect(() => {
    if (!isOpen) return;
    const raf = requestAnimationFrame(() => {
      const card = cardRef.current;
      if (!card) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && card.contains(active) && isFocusableControl(active)) return;
      const first = card.querySelector<HTMLElement>(
        '.acct-prompt-actions button:not([disabled]), .acct-pair-box button:not([disabled]), .acct-prompt-close:not([disabled])',
      );
      first?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, showCode]);

  if (!isOpen) return null;

  const ui = getSignInUiCapabilities();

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
          ref={cardRef}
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
            <PairingCodeBox compact onCancel={ui.canGoogle ? () => setShowCode(false) : dismiss} onPaired={dismiss} />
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
