import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useT } from '../i18n';
import { isPhoneOrTvClient, useAccount } from '../api/firebase';
import { PairingCodeBox } from './AccountSection';
import { IconX } from './Icons';

const PROMPT_DISMISSED_KEY = 'marquee-account-prompt-dismissed';

/**
 * First-run account pairing prompt on Android phone & Android TV.
 * Lets the user link to their Google account via 6-char code / QR on launch or dismiss cleanly.
 */
export function AccountPrompt() {
  const t = useT();
  const account = useAccount();
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(PROMPT_DISMISSED_KEY) === '1'; } catch { return false; }
  });
  const [showCode, setShowCode] = useState(false);

  if (!isPhoneOrTvClient()) return null;
  if (dismissed || account.status !== 'signedOut') return null;

  const dismiss = () => {
    setDismissed(true);
    setShowCode(false);
    try { localStorage.setItem(PROMPT_DISMISSED_KEY, '1'); } catch { /* ignore */ }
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
          <p className="acct-prompt-desc">{t('accountPromptDesc')}</p>

          {showCode ? (
            <PairingCodeBox compact onCancel={() => setShowCode(false)} onPaired={dismiss} />
          ) : (
            <div className="acct-prompt-actions">
              <button type="button" className="btn btn-accent" onClick={() => setShowCode(true)} autoFocus>
                {t('accountSignInCode')}
              </button>
              <button type="button" className="btn btn-glass" onClick={dismiss}>
                {t('stremioWelcomeDismiss')}
              </button>
            </div>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
