import { siteFile } from '../lib/tizen';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  allocateAddProfileSlot,
  disposeUnusedSlot,
  isGoogleSignInCancelled,
  getSignInUiCapabilities,
  removeDeviceProfile,
  signInNewProfileWithGoogle,
  switchDeviceProfile,
  useAccount,
  useDeviceProfiles,
} from '../api/firebase';
import {
  getDisplayNameForAccount,
  getLegacySubProfiles,
  primaryProfileId,
} from '../api/accountSyncCore';
import { getState, removeProfile, switchProfile, useStore } from '../store';
import { useT } from '../i18n';
import { navigate } from '../router';
import { useModalFocusTrap } from '../lib/modalTrap';
import type { ProfileMeta } from '../types';
import { BrowserSignInWait, GoogleLogo, PairingCodeBox } from './AccountSection';
import { ConfirmDialog } from './ConfirmDialog';
import { IconCheck, IconPlus, IconTrash, IconX } from './Icons';
import { toast } from './ui';
import './profileGate.css';

export const PROFILE_CHOSEN_KEY = 'ac-profile-chosen';
export const ASK_PROFILE_LAUNCH_KEY = 'ac-ask-profile-launch';

export function isProfileChosenThisSession(): boolean {
  try {
    return sessionStorage.getItem(PROFILE_CHOSEN_KEY) === '1';
  } catch {
    return true;
  }
}

export function markProfileChosenThisSession(): void {
  try {
    sessionStorage.setItem(PROFILE_CHOSEN_KEY, '1');
  } catch { /* ignore */ }
}

export function getAskProfileEveryLaunch(): boolean {
  try {
    return localStorage.getItem(ASK_PROFILE_LAUNCH_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAskProfileEveryLaunch(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(ASK_PROFILE_LAUNCH_KEY, '1');
    else localStorage.removeItem(ASK_PROFILE_LAUNCH_KEY);
  } catch { /* ignore */ }
}

/** True when the launch-time "Who's watching?" gate should appear. */
export function shouldShowProfileGate(opts: {
  profileCount: number;
  picked: boolean;
  askEveryLaunch: boolean;
  head: string;
}): boolean {
  if (opts.picked) return false;
  if (opts.head === 'watch' || opts.head === 'torrent-play' || opts.head === 'pair' || opts.head === 'profiles') {
    return false;
  }
  return opts.profileCount >= 2 || (opts.profileCount >= 1 && opts.askEveryLaunch);
}

export interface ActiveProfileDisplay {
  name: string;
  email: string;
  photo?: string;
  color: string;
  isLegacySub: boolean;
}

/** Returns the active Google profile's display name, email, photo, and color (or active legacy sub-profile if selected). */
export function useActiveProfileDisplay(): ActiveProfileDisplay {
  const account = useAccount();
  const deviceProfiles = useDeviceProfiles();
  const storeProfiles = useStore((s) => s.profiles);
  const storeActiveId = useStore((s) => s.activeProfile);

  const activeEntry = deviceProfiles.profiles.find((p) => p.slotId === deviceProfiles.activeSlotId) || null;
  const primaryLocal = storeProfiles[0];
  const currentLocal = storeProfiles.find((p) => p.id === storeActiveId) || primaryLocal;
  const isLegacySub = Boolean(storeProfiles.length > 1 && currentLocal && primaryLocal && currentLocal.id !== primaryLocal.id);

  if (account.status === 'signedIn' || activeEntry) {
    const acctProf = account.status === 'signedIn' ? (account.profile || activeEntry?.profile) : activeEntry?.profile;
    if (isLegacySub && currentLocal) {
      return {
        name: currentLocal.name,
        email: acctProf?.email || '',
        photo: currentLocal.photo,
        color: currentLocal.color || '#ff4d5a',
        isLegacySub: true,
      };
    }
    return {
      name: getDisplayNameForAccount(acctProf, currentLocal?.name || ''),
      email: acctProf?.email || '',
      photo: acctProf?.photoURL || currentLocal?.photo,
      color: activeEntry?.color || currentLocal?.color || '#ff4d5a',
      isLegacySub: false,
    };
  }

  return {
    name: currentLocal?.name || '',
    email: '',
    photo: currentLocal?.photo,
    color: currentLocal?.color || '#ff4d5a',
    isLegacySub,
  };
}

/** Total selectable profiles on this device (Google profiles + any legacy old local sub-profiles). */
export function useTotalProfileCount(): number {
  const deviceProfiles = useDeviceProfiles();
  const storeProfiles = useStore((s) => s.profiles);

  if (deviceProfiles.profiles.length > 0) {
    let total = deviceProfiles.profiles.length;
    for (const p of deviceProfiles.profiles) {
      if (p.slotId === deviceProfiles.activeSlotId) {
        total += getLegacySubProfiles({ profiles: storeProfiles, activeProfile: '' }).length;
      } else {
        total += p.legacySubProfiles?.length || 0;
      }
    }
    return total;
  }

  return storeProfiles.length > 1 ? storeProfiles.length : 0;
}

export type UnifiedProfileTile =
  | {
      kind: 'google';
      key: string;
      slotId: string;
      accountUid: string;
      name: string;
      email: string;
      photo?: string;
      color: string;
      isActive: boolean;
      isPaired: boolean;
    }
  | {
      kind: 'legacy';
      key: string;
      slotId: string | null;
      subId: string;
      name: string;
      photo?: string;
      color: string;
      isActive: boolean;
      isPrimarySignedOut?: boolean;
    };

export function useUnifiedProfileTiles(): UnifiedProfileTile[] {
  const account = useAccount();
  const deviceProfiles = useDeviceProfiles();
  const storeProfiles = useStore((s) => s.profiles);
  const storeActiveId = useStore((s) => s.activeProfile);
  const primaryId = storeProfiles[0]?.id || storeActiveId || 'p1';
  const activeSlot = deviceProfiles.activeSlotId;

  const tiles: UnifiedProfileTile[] = [];

  for (const dp of deviceProfiles.profiles) {
    const isSlotActive = dp.slotId === activeSlot;
    const prof = isSlotActive && account.status === 'signedIn' && account.profile ? account.profile : dp.profile;
    const subs = isSlotActive
      ? getLegacySubProfiles({ profiles: storeProfiles, activeProfile: storeActiveId })
      : (dp.legacySubProfiles || []);

    const isViewingSub = isSlotActive && subs.some((s) => s.id === storeActiveId);
    tiles.push({
      kind: 'google',
      key: `g:${dp.slotId}`,
      slotId: dp.slotId,
      accountUid: dp.accountUid,
      name: getDisplayNameForAccount(prof, isSlotActive ? storeProfiles[0]?.name || '' : ''),
      email: prof?.email || '',
      photo: prof?.photoURL,
      color: dp.color,
      isActive: isSlotActive && !isViewingSub,
      isPaired: dp.isPaired,
    });

    for (const sub of subs) {
      tiles.push({
        kind: 'legacy',
        key: `l:${dp.slotId}:${sub.id}`,
        slotId: dp.slotId,
        subId: sub.id,
        name: sub.name,
        photo: sub.photo,
        color: sub.color || '#2f80ed',
        isActive: isSlotActive && storeActiveId === sub.id,
      });
    }
  }

  // Fallback for signed-out device that still has 2+ old local sub-profiles
  if (deviceProfiles.profiles.length === 0 && storeProfiles.length > 1) {
    for (const p of storeProfiles) {
      tiles.push({
        kind: 'legacy',
        key: `l:local:${p.id}`,
        slotId: null,
        subId: p.id,
        name: p.name,
        photo: p.photo,
        color: p.color,
        isActive: storeActiveId === p.id,
        isPrimarySignedOut: p.id === primaryId,
      });
    }
  }

  return tiles;
}

export function Avatar({
  profile,
  size = 40,
  radius,
}: {
  profile: Pick<ProfileMeta, 'name' | 'color' | 'photo'>;
  size?: number;
  radius?: number;
}) {
  const [imgErr, setImgErr] = useState(false);
  useEffect(() => { setImgErr(false); }, [profile.photo]);
  const r = radius ?? Math.round(size * 0.22);
  const showPhoto = Boolean(profile.photo && !imgErr);
  const initial = (profile.name || '?').trim()[0]?.toUpperCase() || '?';
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: r,
        background: showPhoto ? undefined : `linear-gradient(145deg, ${profile.color}, ${shade(profile.color)})`,
        fontSize: size * 0.44,
      }}
    >
      {showPhoto ? (
        <img
          src={profile.photo}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setImgErr(true)}
        />
      ) : (
        <span>{initial}</span>
      )}
    </span>
  );
}

function shade(hex: string) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#181822';
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.round(c * 0.55)).toString(16).padStart(2, '0');
  return '#' + f(n >> 16) + f((n >> 8) & 255) + f(n & 255);
}

async function activateGoogleTile(slotId: string): Promise<void> {
  await switchDeviceProfile(slotId);
  const s = getState();
  const pId = primaryProfileId(s);
  if (s.activeProfile !== pId && s.profiles.some((p) => p.id === pId)) {
    switchProfile(pId);
  }
}

async function activateLegacyTile(slotId: string | null, subId: string): Promise<void> {
  if (slotId) await switchDeviceProfile(slotId);
  switchProfile(subId);
}

async function deleteLegacyTile(slotId: string | null, subId: string): Promise<void> {
  if (slotId) await switchDeviceProfile(slotId);
  const s = getState();
  const pId = primaryProfileId(s);
  if (s.activeProfile === subId) {
    const fallbackId = pId !== subId ? pId : s.profiles.find((p) => p.id !== subId)?.id;
    if (fallbackId) switchProfile(fallbackId);
  }
  removeProfile(subId);
}

/**
 * Modal dialog to add another Google-account profile to THIS device:
 * - TV: shows the QR pairing flow so the other person scans with their phone.
 * - Phone / PC: opens Google sign-in (with code option on desktop/fallback).
 */
export function AddProfileDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded?: (slotId: string) => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const ui = getSignInUiCapabilities();
  const isTv = ui.surface === 'tv';

  const [slotId, setSlotId] = useState<string>(() => allocateAddProfileSlot());
  const [showCode, setShowCode] = useState<boolean>(isTv || !ui.canGoogle);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useModalFocusTrap(open, boxRef);

  useEffect(() => {
    if (!open) return;
    const allocated = allocateAddProfileSlot();
    setSlotId(allocated);
    setShowCode(isTv || !ui.canGoogle);
    setBusy(false);
    setErr('');
    const focusId = window.setTimeout(() => primaryBtnRef.current?.focus({ preventScroll: true }), 50);
    return () => {
      window.clearTimeout(focusId);
    };
  }, [open, isTv, ui.canGoogle]);

  const handleClose = () => {
    void disposeUnusedSlot(slotId);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, slotId]);

  if (!open) return null;

  const googleLabel = ui.surface === 'desktop' ? t('accountSignInGoogle') : t('accountSignInGmail');

  const handleGoogleAdd = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const res = await signInNewProfileWithGoogle(slotId, {
        onPaired: () => {
          toast(t('profileAddedToast'));
          markProfileChosenThisSession();
          onAdded?.(slotId);
          onClose();
        },
      });
      if (res.mode === 'native' || res.mode === 'popup') {
        toast(res.duplicate ? t('accountAlreadyOnDevice') : t('profileAddedToast'));
        markProfileChosenThisSession();
        onAdded?.(res.slotId);
        onClose();
      }
    } catch (e: any) {
      if (isGoogleSignInCancelled(e)) {
        setErr(`Google: ${String(e?.code || e?.message || 'cancelled').slice(0, 80)}`);
      } else {
        const code = String(e?.code || '');
        if (code === 'auth/popup-blocked') setErr(t('accountPopupBlocked'));
        else if (code === 'auth/native-plugin-unavailable') setErr(t('accountNativeUnavailable'));
        else setErr(`${t('accountSignInFailed')} (${String(e?.code || e?.message || 'unknown').slice(0, 80)})`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      className="modal pg-modal"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      role="dialog"
      aria-modal="true"
      aria-label={t('addProfile')}
    >
      <div className="scrim" onClick={handleClose} />
      <motion.div
        ref={boxRef}
        className={`pg-dialog-card${showCode ? ' wide' : ''}`}
        initial={{ y: 24, scale: 0.96 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 16, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <button
          type="button"
          className="icon-btn pg-dialog-close"
          onClick={handleClose}
          aria-label={t('back')}
        >
          <IconX />
        </button>

        <h2 className="pg-dialog-title">{t('addProfile')}</h2>
        <p className="pg-dialog-desc">{isTv || showCode ? t('addProfileTvDesc') : t('addProfileDesc')}</p>

        {showCode ? (
          <PairingCodeBox
            slotId={slotId}
            compact
            onCancel={isTv || !ui.canGoogle ? handleClose : () => { void disposeUnusedSlot(slotId); setShowCode(false); }}
            onPaired={() => {
              toast(t('profileAddedToast'));
              markProfileChosenThisSession();
              onAdded?.(slotId);
              onClose();
            }}
          />
        ) : (
          <div className="pg-dialog-stack">
            {ui.canGoogle ? (
              <button
                ref={primaryBtnRef}
                type="button"
                className="btn btn-google"
                onClick={handleGoogleAdd}
                disabled={busy}
              >
                <GoogleLogo />
                <span>{busy ? t('accountSigningIn') : googleLabel}</span>
              </button>
            ) : null}
            {ui.showCodeOption ? (
              <button
                type="button"
                className="btn btn-glass btn-sm"
                onClick={() => { setErr(''); setShowCode(true); }}
                disabled={busy}
              >
                {t('accountSignInCode')}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-glass btn-sm"
              onClick={handleClose}
              disabled={busy}
            >
              {t('accountCancel')}
            </button>
          </div>
        )}

        {err ? <div className="key-state bad" style={{ marginTop: 12 }}>{err}</div> : null}
        <BrowserSignInWait />
      </motion.div>
    </motion.div>
  );
}

/** "Who's watching?" — pick a Google-account profile on this device, add another, or remove one from this device. */
export function ProfilePicker({
  onDone,
  startManaging = false,
  startAdding = false,
  autoFocus = true,
}: {
  onDone: () => void;
  startManaging?: boolean;
  startAdding?: boolean;
  autoFocus?: boolean;
}) {
  const t = useT();
  const tiles = useUnifiedProfileTiles();
  const deviceProfiles = useDeviceProfiles();
  const [managing, setManaging] = useState(startManaging);
  const [addOpen, setAddOpen] = useState(startAdding);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<UnifiedProfileTile | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [askEveryLaunch, setAskEveryLaunch] = useState<boolean>(getAskProfileEveryLaunch);
  const tileRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const modalOpen = addOpen || Boolean(confirmRemove);

  // Focus the active profile tile for immediate TV D-pad / keyboard selection once intro finishes
  useEffect(() => {
    if (!autoFocus || modalOpen) return;
    const activeTile = tiles.find((x) => x.isActive) || tiles[0];
    const target = activeTile ? tileRefs.current[activeTile.key] : tileRefs.current.__add;
    if (!target) return;
    const id = window.setTimeout(() => target.focus({ preventScroll: true }), 40);
    return () => window.clearTimeout(id);
  }, [autoFocus, modalOpen, tiles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape / TV Back exits manage mode (or returns when opened from Settings → Manage profiles)
  useEffect(() => {
    if (modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'GoBack' && e.key !== 'BrowserBack') return;
      if (managing) {
        e.preventDefault();
        if (startManaging) onDone();
        else setManaging(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, managing, startManaging, onDone]);

  const choose = async (tile: UnifiedProfileTile) => {
    if (switchingKey || removeBusy) return;
    if (managing) {
      if (tile.kind === 'legacy' && tile.isPrimarySignedOut) return;
      setConfirmRemove(tile);
      return;
    }
    setSwitchingKey(tile.key);
    try {
      if (tile.kind === 'google') {
        await activateGoogleTile(tile.slotId);
      } else {
        await activateLegacyTile(tile.slotId, tile.subId);
      }
      markProfileChosenThisSession();
      onDone();
    } finally {
      setSwitchingKey(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!confirmRemove || removeBusy) return;
    setRemoveBusy(true);
    try {
      if (confirmRemove.kind === 'google') {
        await removeDeviceProfile(confirmRemove.slotId);
        toast(t('profileRemovedToast'));
      } else {
        await deleteLegacyTile(confirmRemove.slotId, confirmRemove.subId);
        toast(t('profileRemovedToast'));
      }
      setConfirmRemove(null);
    } catch {
      toast(t('error'));
    } finally {
      setRemoveBusy(false);
    }
  };

  const toggleAskEveryLaunch = () => {
    const next = !askEveryLaunch;
    setAskEveryLaunch(next);
    setAskProfileEveryLaunch(next);
  };

  const canAddMore = deviceProfiles.profiles.length < 6;

  return (
    <motion.div className="pg-screen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.28 }}>
      <div className="pg-brand" aria-hidden="true">
        <img className="pg-brand-icon" src={siteFile('favicon.svg')} alt="" width={28} height={28} />
        <span className="pg-brand-name" dir="ltr">ABSOLUTE CINEMA</span>
      </div>

      <motion.h1 className="pg-title" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
        {switchingKey ? t('switchingProfile') : managing ? t('manageProfiles') : t('whoIsWatching')}
      </motion.h1>

      <div className="pg-grid" role="list">
        {tiles.map((tile, i) => {
          const deletable = tile.kind === 'google' || !tile.isPrimarySignedOut;
          return (
            <motion.button
              key={tile.key}
              ref={(el) => { tileRefs.current[tile.key] = el; }}
              type="button"
              role="listitem"
              tabIndex={modalOpen ? -1 : undefined}
              disabled={Boolean(switchingKey)}
              className={`pg-tile${managing ? ' managing' : ''}${tile.isActive ? ' is-active' : ''}`}
              onClick={() => { void choose(tile); }}
              aria-label={managing && deletable ? `${t('removeProfileFromDevice')}: ${tile.name}` : tile.name}
              initial={{ opacity: 0, y: 18, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ delay: i * 0.055, type: 'spring', stiffness: 280, damping: 24 }}
            >
              <span className="pg-pic">
                <Avatar profile={{ name: tile.name, color: tile.color, photo: tile.photo }} size={136} radius={24} />
                {managing && deletable ? (
                  <span className="pg-edit-badge pg-del-badge"><IconTrash /></span>
                ) : null}
                {!managing && tile.isActive ? <span className="pg-current" aria-hidden="true" /> : null}
              </span>
              <span className="pg-name" dir="auto">{tile.name}</span>
              {tile.kind === 'google' && tile.email && tile.email !== tile.name ? (
                <span className="pg-email" dir="ltr">{tile.email}</span>
              ) : null}
              {tile.kind === 'legacy' ? (
                <span className="pg-legacy-tag">{t('legacyLocalProfileBadge')}</span>
              ) : null}
            </motion.button>
          );
        })}

        {canAddMore ? (
          <motion.button
            ref={(el) => { tileRefs.current.__add = el; }}
            type="button"
            role="listitem"
            tabIndex={modalOpen ? -1 : undefined}
            className="pg-tile pg-tile-add"
            onClick={() => setAddOpen(true)}
            aria-label={t('addProfile')}
            initial={{ opacity: 0, y: 18, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ delay: tiles.length * 0.055, type: 'spring', stiffness: 280, damping: 24 }}
          >
            <span className="pg-pic pg-pic-add">
              <IconPlus />
            </span>
            <span className="pg-name">{t('addProfile')}</span>
          </motion.button>
        ) : null}
      </div>

      <div className="pg-actions">
        {tiles.length > 0 ? (
          <button
            type="button"
            tabIndex={modalOpen ? -1 : undefined}
            className={`pg-manage-btn${managing ? ' done' : ''}`}
            onClick={() => (managing ? (startManaging ? onDone() : setManaging(false)) : setManaging(true))}
          >
            {managing ? t('done') : t('manageProfiles')}
          </button>
        ) : null}

        {managing || tiles.length <= 1 ? (
          <button
            type="button"
            role="switch"
            tabIndex={modalOpen ? -1 : undefined}
            aria-checked={askEveryLaunch}
            className="pg-ask-toggle"
            onClick={toggleAskEveryLaunch}
          >
            <span>{t('askEveryLaunch')}</span>
            <span className={`pg-switch-track${askEveryLaunch ? ' on' : ''}`} aria-hidden="true">
              <span className="pg-switch-thumb" />
            </span>
          </button>
        ) : null}
      </div>

      <AnimatePresence>
        {addOpen ? (
          <AddProfileDialog
            key="add-prof"
            open={addOpen}
            onClose={() => setAddOpen(false)}
            onAdded={() => {
              if (!managing && !startManaging) onDone();
            }}
          />
        ) : null}
        {confirmRemove ? (
          <ConfirmDialog
            key="confirm-rm"
            open={Boolean(confirmRemove)}
            title={confirmRemove.name}
            message={
              confirmRemove.kind === 'google'
                ? t('removeProfileFromDeviceConfirm')
                : t('deleteProfileConfirm')
            }
            confirmLabel={confirmRemove.kind === 'google' ? t('removeProfileFromDevice') : t('deleteProfile')}
            busy={removeBusy}
            onConfirm={() => void handleConfirmRemove()}
            onCancel={() => setConfirmRemove(null)}
          />
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}

/** The avatar in the top bar / TV side rail, with a menu to switch profiles or add/manage accounts. */
export function ProfileMenu() {
  const t = useT();
  const activeDisplay = useActiveProfileDisplay();
  const tiles = useUnifiedProfileTiles();
  const deviceProfiles = useDeviceProfiles();
  const [open, setOpen] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const onSelectTile = async (tile: UnifiedProfileTile) => {
    if (switchingKey) return;
    setSwitchingKey(tile.key);
    try {
      if (tile.kind === 'google') await activateGoogleTile(tile.slotId);
      else await activateLegacyTile(tile.slotId, tile.subId);
      markProfileChosenThisSession();
    } finally {
      setSwitchingKey(null);
      setOpen(false);
    }
  };

  return (
    <div className="profile-menu" ref={ref}>
      <button
        type="button"
        className="profile-menu-btn"
        onClick={() => setOpen((x) => !x)}
        aria-label={activeDisplay.name || t('profiles')}
        title={activeDisplay.email || activeDisplay.name}
      >
        <Avatar profile={{ name: activeDisplay.name || '?', color: activeDisplay.color, photo: activeDisplay.photo }} size={32} radius={8} />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div className="profile-dropdown" initial={{ opacity: 0, y: -8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {tiles.map((tile) => (
              <button
                key={tile.key}
                type="button"
                className={`pd-row ${tile.isActive ? 'on' : ''}`}
                disabled={Boolean(switchingKey)}
                onClick={() => { void onSelectTile(tile); }}
              >
                <Avatar profile={{ name: tile.name, color: tile.color, photo: tile.photo }} size={30} radius={7} />
                <span className="grow pd-col">
                  <span className="pd-name" dir="auto">{tile.name}</span>
                  {tile.kind === 'google' && tile.email && tile.email !== tile.name ? (
                    <span className="pd-sub" dir="ltr">{tile.email}</span>
                  ) : null}
                  {tile.kind === 'legacy' ? (
                    <span className="pd-sub">{t('legacyLocalProfileBadge')}</span>
                  ) : null}
                </span>
                {tile.isActive ? <IconCheck width={16} height={16} /> : null}
              </button>
            ))}
            {tiles.length > 0 ? <div className="pd-sep" /> : null}
            {deviceProfiles.profiles.length < 6 ? (
              <button type="button" className="pd-row" onClick={() => { setOpen(false); navigate('/profiles?add=1'); }}>
                <IconPlus width={16} height={16} />
                <span>{t('addProfile')}</span>
              </button>
            ) : null}
            <button type="button" className="pd-row" onClick={() => { setOpen(false); navigate('/profiles?manage=1'); }}>{t('manageProfiles')}</button>
            <button type="button" className="pd-row" onClick={() => { setOpen(false); navigate('/settings'); }}>{t('settings')}</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
