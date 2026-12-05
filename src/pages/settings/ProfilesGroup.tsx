import { useState } from 'react';
import { activeProfile, switchProfile, updateProfile, useStore } from '../../store';
import { isValidEmail, normEmail, setProfileEmail } from '../../api/family';
import { useAccount } from '../../api/firebase';
import { toast } from '../../components/ui';
import type { ProfileMeta } from '../../types';
import { useT } from '../../i18n';
import { navigate } from '../../router';
import {
  Avatar,
  getAskProfileEveryLaunch,
  setAskProfileEveryLaunch,
} from '../../components/Profiles';
import { IconCheck } from '../../components/Icons';
import { SettingsCard, SettingsRow, SettingsSwitchRow } from './controls';

export function ProfilesGroup() {
  const t = useT();
  const profiles = useStore((x) => x.profiles);
  const activeId = useStore((x) => x.activeProfile);
  const me = activeProfile();
  const stats = {
    titles: useStore((x) => Object.keys(x.history).length),
    views: useStore((x) => x.watchLog.length),
    list: useStore((x) => x.myList.length),
    likes: useStore((x) => Object.values(x.ratings).filter((v) => v > 0).length),
  };
  const [askEveryLaunch, setAskEveryLaunch] = useState<boolean>(getAskProfileEveryLaunch);

  const onToggleAsk = (next: boolean) => {
    setAskEveryLaunch(next);
    setAskProfileEveryLaunch(next);
  };

  return (
    <>
      <SettingsCard title={t('cardActiveProfile')} className="set-card-padded">
        <div className="set-profile-hero">
          <Avatar profile={me} size={68} />
          <div className="set-profile-meta">
            <div className="set-profile-name">{me.name}</div>
            <div className="set-profile-stats">
              <span><b>{stats.titles}</b> {t('statTitles')}</span>
              <span><b>{stats.views}</b> {t('statViews')}</span>
              <span><b>{stats.list}</b> {t('statList')}</span>
              <span><b>{stats.likes}</b> {t('statLikes')}</span>
            </div>
          </div>
        </div>
      </SettingsCard>

      <FamilyCard />

      <SettingsCard title={t('cardSwitchProfile')}>
        {profiles.length > 1 ? (
          <div className="set-profiles-list">
            {profiles.map((p) => {
              const isCurrent = p.id === activeId;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`set-profile-pick${isCurrent ? ' active' : ''}`}
                  onClick={() => { if (!isCurrent) switchProfile(p.id); }}
                  aria-current={isCurrent ? 'true' : undefined}
                >
                  <Avatar profile={p} size={36} radius={9} />
                  <span className="set-profile-pick-name">{p.name}</span>
                  {isCurrent ? (
                    <span className="set-status-pill ok">
                      <IconCheck width={13} height={13} />
                      {t('profileActive')}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        <SettingsRow
          title={t('profiles')}
          description={`${profiles.length} · ${t('profilesHint')}`}
          control={(
            <div className="set-actions">
              <button
                type="button"
                className="btn btn-glass btn-sm"
                onClick={() => navigate('/profiles?manage=1')}
              >
                {t('manageProfiles')}
              </button>
              {profiles.length > 1 ? (
                <button
                  type="button"
                  className="btn btn-glass btn-sm"
                  onClick={() => navigate('/profiles')}
                >
                  {t('switchProfile')}
                </button>
              ) : null}
            </div>
          )}
        />

        <SettingsSwitchRow
          title={t('askEveryLaunch')}
          description={t('askEveryLaunchHint')}
          checked={askEveryLaunch}
          onChange={onToggleAsk}
        />
      </SettingsCard>
    </>
  );
}

/**
 * Family: each profile can have its own Gmail. Signing in with it opens that profile inside this
 * account: own history and list, shared keys (Real-Debrid, Gemini), add-ons and settings.
 */
function FamilyCard() {
  const t = useT();
  const profiles = useStore((s) => s.profiles);
  const account = useAccount();
  const isOwner = account.status === 'signedIn' && !!account.accountUid && account.accountUid === account.authUid;
  if (!isOwner) return null;
  return (
    <SettingsCard title={t('familyTitle')} description={t('familyCardHint')}>
      <div className="set-family-list">
        {profiles.map((p) => <FamilyRow key={p.id} profile={p} ownerUid={account.accountUid!} ownerEmail={account.profile?.email || ''} />)}
      </div>
    </SettingsCard>
  );
}

function FamilyRow({ profile, ownerUid, ownerEmail }: { profile: ProfileMeta; ownerUid: string; ownerEmail: string }) {
  const t = useT();
  const [email, setEmail] = useState(profile.email || '');
  const [busy, setBusy] = useState(false);
  const mail = email.trim() ? normEmail(email) : '';
  const changed = mail !== (profile.email || '');
  const valid = !mail || (isValidEmail(mail) && mail !== normEmail(ownerEmail));
  const save = async () => {
    if (!changed || !valid) return;
    setBusy(true);
    try {
      await setProfileEmail(ownerUid, profile.id, profile.name, profile.email, mail);
      updateProfile(profile.id, { email: mail || undefined });
      toast(mail ? t('familyInviteSaved') : t('familyInviteRemoved'));
    } catch {
      toast(t('familyInviteFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="set-family-row">
      <Avatar profile={profile} size={32} radius={8} />
      <span className="set-family-name">{profile.name}</span>
      <input className="input" type="email" dir="ltr" placeholder={t('familyEmailPlaceholder')} value={email}
        onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      <button type="button" className="btn btn-glass btn-sm" disabled={!changed || !valid || busy} onClick={() => void save()}>
        {mail || !profile.email ? t('save') : t('remove')}
      </button>
    </div>
  );
}
