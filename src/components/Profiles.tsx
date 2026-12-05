import { useEffect, useRef, useState } from 'react';
import { isValidEmail, normEmail, setProfileEmail } from '../api/family';
import { toast } from './ui';
import { useAccount } from '../api/firebase';
import { AnimatePresence, motion } from 'framer-motion';
import { addProfile, removeProfile, switchProfile, updateProfile, useStore } from '../store';
import { useT } from '../i18n';
import type { ProfileMeta } from '../types';
import { IconCheck, IconPlus, IconTrash, IconX } from './Icons';
import { navigate } from '../router';
import './profileGate.css';

export const PROFILE_CHOSEN_KEY = 'ac-profile-chosen';
export const ASK_PROFILE_LAUNCH_KEY = 'ac-ask-profile-launch';

const AVATAR_SWATCHES = ['#ff4d5a', '#ff6b26', '#f2a93b', '#27ae60', '#2f80ed', '#9b51e0', '#56ccf2', '#eb5757'];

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
  return opts.profileCount >= 2 || opts.askEveryLaunch;
}

export function Avatar({ profile, size = 40, radius }: { profile: ProfileMeta; size?: number; radius?: number }) {
  const r = radius ?? Math.round(size * 0.22);
  return (
    <span className="avatar" style={{ width: size, height: size, borderRadius: r, background: profile.photo ? undefined : `linear-gradient(145deg, ${profile.color}, ${shade(profile.color)})`, fontSize: size * 0.44 }}>
      {profile.photo ? <img src={profile.photo} alt="" /> : <span>{profile.name.trim()[0] || '?'}</span>}
    </span>
  );
}

function shade(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) => Math.max(0, Math.round(c * 0.55)).toString(16).padStart(2, '0');
  return '#' + f(n >> 16) + f((n >> 8) & 255) + f(n & 255);
}

function IconPencil() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

/** A picture chosen from the device, made small (256 px) so it can live in the app's data. */
async function resizePhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const side = Math.min(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    return c.toDataURL('image/jpeg', 0.86);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** "Who's watching?" — also the place to add, edit and remove profiles. */
export function ProfilePicker({
  onDone,
  startManaging = false,
  autoFocus = true,
}: {
  onDone: () => void;
  startManaging?: boolean;
  autoFocus?: boolean;
}) {
  const t = useT();
  const profiles = useStore((s) => s.profiles);
  const active = useStore((s) => s.activeProfile);
  const [managing, setManaging] = useState(startManaging);
  const [editing, setEditing] = useState<ProfileMeta | 'new' | null>(null);
  const [askEveryLaunch, setAskEveryLaunch] = useState<boolean>(getAskProfileEveryLaunch);
  const tileRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Focus the active profile tile for immediate TV D-pad / keyboard selection once intro finishes
  useEffect(() => {
    if (!autoFocus || editing) return;
    const target = tileRefs.current[active] || tileRefs.current[profiles[0]?.id || ''];
    if (!target) return;
    const id = window.setTimeout(() => target.focus({ preventScroll: true }), 40);
    return () => window.clearTimeout(id);
  }, [autoFocus, editing, active, profiles.length]);

  // Escape exits manage mode (or returns when opened from Settings → Manage profiles)
  useEffect(() => {
    if (editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (managing) {
        e.preventDefault();
        if (startManaging) onDone();
        else setManaging(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, managing, startManaging, onDone]);

  const choose = (p: ProfileMeta) => {
    if (managing) { setEditing(p); return; }
    switchProfile(p.id);
    markProfileChosenThisSession();
    onDone();
  };

  const toggleAskEveryLaunch = () => {
    const next = !askEveryLaunch;
    setAskEveryLaunch(next);
    setAskProfileEveryLaunch(next);
  };

  return (
    <motion.div className="pg-screen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.28 }}>
      <div className="pg-brand" aria-hidden="true">
        <img className="pg-brand-icon" src="./favicon.svg" alt="" width={28} height={28} />
        <span className="pg-brand-name" dir="ltr">ABSOLUTE CINEMA</span>
      </div>

      <motion.h1 className="pg-title" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
        {managing ? t('manageProfiles') : t('whoIsWatching')}
      </motion.h1>

      <div className="pg-grid" role="list">
        {profiles.map((p, i) => (
          <motion.button
            key={p.id}
            ref={(el) => { tileRefs.current[p.id] = el; }}
            type="button"
            role="listitem"
            className={`pg-tile${managing ? ' managing' : ''}${p.id === active ? ' is-active' : ''}`}
            onClick={() => choose(p)}
            aria-label={managing ? `${t('editProfile')}: ${p.name}` : p.name}
            initial={{ opacity: 0, y: 18, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ delay: i * 0.055, type: 'spring', stiffness: 280, damping: 24 }}
          >
            <span className="pg-pic">
              <Avatar profile={p} size={136} radius={24} />
              {managing ? <span className="pg-edit-badge"><IconPencil /></span> : null}
              {!managing && p.id === active ? <span className="pg-current" aria-hidden="true" /> : null}
            </span>
            <span className="pg-name">{p.name}</span>
          </motion.button>
        ))}

        {profiles.length < 6 ? (
          <motion.button
            type="button"
            role="listitem"
            className="pg-tile pg-tile-add"
            onClick={() => setEditing('new')}
            aria-label={t('addProfile')}
            initial={{ opacity: 0, y: 18, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ delay: profiles.length * 0.055, type: 'spring', stiffness: 280, damping: 24 }}
          >
            <span className="pg-pic pg-pic-add">
              <IconPlus />
            </span>
            <span className="pg-name">{t('addProfile')}</span>
          </motion.button>
        ) : null}
      </div>

      <div className="pg-actions">
        <button
          type="button"
          className={`pg-manage-btn${managing ? ' done' : ''}`}
          onClick={() => (managing ? (startManaging ? onDone() : setManaging(false)) : setManaging(true))}
        >
          {managing ? t('done') : t('manageProfiles')}
        </button>

        {managing || profiles.length <= 1 ? (
          <button
            type="button"
            role="switch"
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
        {editing ? <ProfileEditor key="ed" profile={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      </AnimatePresence>
    </motion.div>
  );
}

function ProfileEditor({ profile, onClose }: { profile: ProfileMeta | null; onClose: () => void }) {
  const t = useT();
  const active = useStore((s) => s.activeProfile);
  const count = useStore((s) => s.profiles.length);
  const [name, setName] = useState(profile?.name || '');
  const [photo, setPhoto] = useState<string | undefined>(profile?.photo);
  const [color, setColor] = useState<string>(profile?.color || AVATAR_SWATCHES[count % AVATAR_SWATCHES.length]);
  // family: the profile's own Gmail (only the account owner can set it)
  const account = useAccount();
  const isOwner = account.status === 'signedIn' && !!account.accountUid && account.accountUid === account.authUid;
  const [email, setEmail] = useState(profile?.email || '');
  const emailOk = !email.trim() || isValidEmail(email);
  const file = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const preview: ProfileMeta = { id: 'x', name: name || '?', color, photo };
  const save = () => {
    const n = name.trim();
    if (!n || !emailOk) return;
    const mail = email.trim() ? normEmail(email) : '';
    let id = profile?.id;
    if (profile) {
      updateProfile(profile.id, { name: n, photo, color, email: mail || undefined });
    } else {
      id = addProfile(n, photo);
      updateProfile(id, { color, email: mail || undefined });
    }
    if (isOwner && id && (profile?.email || '') !== mail) {
      setProfileEmail(account.accountUid!, id, n, profile?.email, mail)
        .then(() => toast(mail ? t('familyInviteSaved') : t('familyInviteRemoved')))
        .catch(() => toast(t('familyInviteFailed')));
    }
    onClose();
  };

  return (
    <motion.div className="modal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="scrim" onClick={onClose} />
      <motion.div className="profile-editor" initial={{ y: 30, scale: 0.96 }} animate={{ y: 0, scale: 1 }} exit={{ y: 20, opacity: 0 }} transition={{ type: 'spring', stiffness: 320, damping: 30 }}>
        <button type="button" className="icon-btn" style={{ position: 'absolute', top: 10, insetInlineEnd: 10 }} onClick={onClose} aria-label={t('back')}><IconX /></button>
        <h2>{profile ? t('editProfile') : t('addProfile')}</h2>
        <button type="button" className="profile-photo-btn" onClick={() => file.current?.click()} title={t('changePhoto')}>
          <Avatar profile={preview} size={112} />
          <span>{t('changePhoto')}</span>
        </button>
        <input ref={file} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await resizePhoto(f)); }} />
        {photo ? <button type="button" className="person-link" style={{ fontSize: 13 }} onClick={() => setPhoto(undefined)}>{t('removePhoto')}</button> : null}
        {!photo ? (
          <div className="pg-swatches" role="radiogroup" aria-label={t('profileColor')}>
            {AVATAR_SWATCHES.map((sw) => (
              <button
                key={sw}
                type="button"
                role="radio"
                aria-checked={color === sw}
                aria-label={sw}
                className={`pg-swatch${color === sw ? ' on' : ''}`}
                style={{ background: sw }}
                onClick={() => setColor(sw)}
              />
            ))}
          </div>
        ) : null}
        <input ref={input} className="input" style={{ width: '100%', marginTop: 14 }} placeholder={t('profileName')} value={name} maxLength={20} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        {isOwner ? (
          <>
            <input className="input" type="email" dir="ltr" style={{ width: '100%', marginTop: 10 }} placeholder={t('familyEmailPlaceholder')} value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
            <p className="set-hint" style={{ margin: '6px 0 0', fontSize: 12.5, opacity: .7 }}>{emailOk ? t('familyEmailHint') : t('familyEmailInvalid')}</p>
          </>
        ) : null}
        <div style={{ display: 'flex', gap: 10, marginTop: 16, justifyContent: 'space-between', width: '100%' }}>
          <button type="button" className="btn btn-primary" onClick={save} disabled={!name.trim() || !emailOk}><IconCheck />{t('save')}</button>
          {profile && profile.id !== active && count > 1 ? (
            <button type="button" className="btn btn-glass" onClick={() => { if (confirm(t('deleteProfileConfirm'))) { removeProfile(profile.id); onClose(); } }}><IconTrash />{t('deleteProfile')}</button>
          ) : null}
        </div>
      </motion.div>
    </motion.div>
  );
}

/** The avatar in the top bar, with a menu to switch profiles. */
export function ProfileMenu() {
  const t = useT();
  const profiles = useStore((s) => s.profiles);
  const activeId = useStore((s) => s.activeProfile);
  const active = profiles.find((p) => p.id === activeId) || profiles[0];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="profile-menu" ref={ref}>
      <button type="button" className="profile-menu-btn" onClick={() => setOpen((x) => !x)} aria-label={active.name} title={active.name}>
        <Avatar profile={active} size={32} radius={8} />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div className="profile-dropdown" initial={{ opacity: 0, y: -8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {profiles.map((p) => (
              <button key={p.id} type="button" className={`pd-row ${p.id === activeId ? 'on' : ''}`} onClick={() => { switchProfile(p.id); setOpen(false); }}>
                <Avatar profile={p} size={30} radius={7} />
                <span className="grow">{p.name}</span>
                {p.id === activeId ? <IconCheck width={16} height={16} /> : null}
              </button>
            ))}
            <div className="pd-sep" />
            <button type="button" className="pd-row" onClick={() => { setOpen(false); navigate('/profiles?manage=1'); }}>{t('manageProfiles')}</button>
            <button type="button" className="pd-row" onClick={() => { setOpen(false); navigate('/settings'); }}>{t('settings')}</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
