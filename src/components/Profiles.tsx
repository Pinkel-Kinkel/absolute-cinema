import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { addProfile, removeProfile, switchProfile, updateProfile, useStore } from '../store';
import { useT } from '../i18n';
import type { ProfileMeta } from '../types';
import { IconCheck, IconPlus, IconTrash, IconX } from './Icons';
import { navigate } from '../router';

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
export function ProfilePicker({ onDone, startManaging = false }: { onDone: () => void; startManaging?: boolean }) {
  const t = useT();
  const profiles = useStore((s) => s.profiles);
  const active = useStore((s) => s.activeProfile);
  const [managing, setManaging] = useState(startManaging);
  const [editing, setEditing] = useState<ProfileMeta | 'new' | null>(null);

  const choose = (p: ProfileMeta) => {
    if (managing) { setEditing(p); return; }
    switchProfile(p.id);
    try { sessionStorage.setItem('marquee-profile-chosen', '1'); } catch { /* ignore */ }
    onDone();
  };

  return (
    <motion.div className="profiles-screen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.h1 initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}>{managing ? t('manageProfiles') : t('whoIsWatching')}</motion.h1>
      <div className="profiles-grid">
        {profiles.map((p, i) => (
          <motion.button
            key={p.id}
            className={`profile-tile ${managing ? 'managing' : ''}`}
            onClick={() => choose(p)}
            initial={{ opacity: 0, y: 20, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ delay: i * 0.06, type: 'spring', stiffness: 260, damping: 22 }}
            whileHover={{ scale: 1.06 }}
            whileTap={{ scale: 0.96 }}
          >
            <span className="profile-pic">
              <Avatar profile={p} size={132} />
              {managing ? <span className="profile-edit">✎</span> : null}
              {!managing && p.id === active ? <span className="profile-current" /> : null}
            </span>
            <span className="profile-name">{p.name}</span>
          </motion.button>
        ))}
        {profiles.length < 6 ? (
          <motion.button className="profile-tile" onClick={() => setEditing('new')} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: profiles.length * 0.06 }} whileHover={{ scale: 1.06 }}>
            <span className="profile-pic"><span className="avatar add" style={{ width: 132, height: 132, borderRadius: 29 }}><IconPlus /></span></span>
            <span className="profile-name">{t('addProfile')}</span>
          </motion.button>
        ) : null}
      </div>
      <button className="btn btn-glass" onClick={() => (managing ? (startManaging ? onDone() : setManaging(false)) : setManaging(true))}>
        {managing ? t('done') : t('manageProfiles')}
      </button>
      <AnimatePresence>{editing ? <ProfileEditor key="ed" profile={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}</AnimatePresence>
    </motion.div>
  );
}

function ProfileEditor({ profile, onClose }: { profile: ProfileMeta | null; onClose: () => void }) {
  const t = useT();
  const active = useStore((s) => s.activeProfile);
  const count = useStore((s) => s.profiles.length);
  const [name, setName] = useState(profile?.name || '');
  const [photo, setPhoto] = useState<string | undefined>(profile?.photo);
  const file = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const preview: ProfileMeta = { id: 'x', name: name || '?', color: profile?.color || '#2f80ed', photo };
  const save = () => {
    const n = name.trim();
    if (!n) return;
    if (profile) updateProfile(profile.id, { name: n, photo });
    else addProfile(n, photo);
    onClose();
  };
  return (
    <motion.div className="modal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="scrim" onClick={onClose} />
      <motion.div className="profile-editor" initial={{ y: 30, scale: 0.96 }} animate={{ y: 0, scale: 1 }} exit={{ y: 20, opacity: 0 }} transition={{ type: 'spring', stiffness: 320, damping: 30 }}>
        <button className="icon-btn" style={{ position: 'absolute', top: 10, insetInlineEnd: 10 }} onClick={onClose} aria-label={t('back')}><IconX /></button>
        <h2>{profile ? t('editProfile') : t('addProfile')}</h2>
        <button className="profile-photo-btn" onClick={() => file.current?.click()} title={t('changePhoto')}>
          <Avatar profile={preview} size={112} />
          <span>{t('changePhoto')}</span>
        </button>
        <input ref={file} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await resizePhoto(f)); }} />
        {photo ? <button className="person-link" style={{ fontSize: 13 }} onClick={() => setPhoto(undefined)}>{t('removePhoto')}</button> : null}
        <input ref={input} className="input" style={{ width: '100%', marginTop: 14 }} placeholder={t('profileName')} value={name} maxLength={20} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        <div style={{ display: 'flex', gap: 10, marginTop: 16, justifyContent: 'space-between' }}>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim()}><IconCheck />{t('save')}</button>
          {profile && profile.id !== active && count > 1 ? (
            <button className="btn btn-glass" onClick={() => { if (confirm(t('deleteProfileConfirm'))) { removeProfile(profile.id); onClose(); } }}><IconTrash />{t('deleteProfile')}</button>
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
      <button className="profile-menu-btn" onClick={() => setOpen((x) => !x)} aria-label={active.name} title={active.name}>
        <Avatar profile={active} size={32} radius={8} />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div className="profile-dropdown" initial={{ opacity: 0, y: -8, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {profiles.map((p) => (
              <button key={p.id} className={`pd-row ${p.id === activeId ? 'on' : ''}`} onClick={() => { switchProfile(p.id); setOpen(false); }}>
                <Avatar profile={p} size={30} radius={7} />
                <span className="grow">{p.name}</span>
                {p.id === activeId ? <IconCheck width={16} height={16} /> : null}
              </button>
            ))}
            <div className="pd-sep" />
            <button className="pd-row" onClick={() => { setOpen(false); navigate('/profiles?manage=1'); }}>{t('manageProfiles')}</button>
            <button className="pd-row" onClick={() => { setOpen(false); navigate('/settings'); }}>{t('settings')}</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
