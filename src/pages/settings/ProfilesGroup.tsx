import { useState } from 'react';
import { activeProfile, switchProfile, useStore } from '../../store';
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
