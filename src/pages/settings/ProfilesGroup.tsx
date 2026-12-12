import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  removeDeviceProfile,
  switchDeviceProfile,
  useDeviceProfiles,
} from '../../api/firebase';
import { primaryProfileId } from '../../api/accountSyncCore';
import { getState, removeProfile, switchProfile, useStore } from '../../store';
import { useT } from '../../i18n';
import { navigate } from '../../router';
import {
  AddProfileDialog,
  Avatar,
  getAskProfileEveryLaunch,
  setAskProfileEveryLaunch,
  useActiveProfileDisplay,
  useUnifiedProfileTiles,
  type UnifiedProfileTile,
} from '../../components/Profiles';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { IconCheck, IconPlus, IconTrash } from '../../components/Icons';
import { toast } from '../../components/ui';
import { SettingsCard, SettingsRow, SettingsSwitchRow } from './controls';

export function ProfilesGroup() {
  const t = useT();
  const activeDisplay = useActiveProfileDisplay();
  const tiles = useUnifiedProfileTiles();
  const deviceProfiles = useDeviceProfiles();
  const stats = {
    titles: useStore((x) => Object.keys(x.history).length),
    views: useStore((x) => x.watchLog.length),
    list: useStore((x) => x.myList.length),
    likes: useStore((x) => Object.values(x.ratings).filter((v) => v > 0).length),
  };
  const [askEveryLaunch, setAskEveryLaunch] = useState<boolean>(getAskProfileEveryLaunch);
  const [addOpen, setAddOpen] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<UnifiedProfileTile | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const onToggleAsk = (next: boolean) => {
    setAskEveryLaunch(next);
    setAskProfileEveryLaunch(next);
  };

  const handleSelect = async (tile: UnifiedProfileTile) => {
    if (tile.isActive || switchingKey) return;
    setSwitchingKey(tile.key);
    try {
      if (tile.kind === 'google') {
        await switchDeviceProfile(tile.slotId);
        const s = getState();
        const pId = primaryProfileId(s);
        if (s.activeProfile !== pId && s.profiles.some((p) => p.id === pId)) {
          switchProfile(pId);
        }
      } else {
        if (tile.slotId) await switchDeviceProfile(tile.slotId);
        switchProfile(tile.subId);
      }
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
      } else {
        if (confirmRemove.slotId) await switchDeviceProfile(confirmRemove.slotId);
        const s = getState();
        const pId = primaryProfileId(s);
        if (s.activeProfile === confirmRemove.subId) {
          const fallbackId = pId !== confirmRemove.subId ? pId : s.profiles.find((p) => p.id !== confirmRemove.subId)?.id;
          if (fallbackId) switchProfile(fallbackId);
        }
        removeProfile(confirmRemove.subId);
      }
      toast(t('profileRemovedToast'));
      setConfirmRemove(null);
    } catch {
      toast(t('error'));
    } finally {
      setRemoveBusy(false);
    }
  };

  const hasLegacy = tiles.some((x) => x.kind === 'legacy');
  const canAddMore = deviceProfiles.profiles.length < 6;

  return (
    <>
      <SettingsCard title={t('cardActiveProfile')} className="set-card-padded">
        <div className="set-profile-hero">
          <Avatar
            profile={{ name: activeDisplay.name || '?', color: activeDisplay.color, photo: activeDisplay.photo }}
            size={68}
          />
          <div className="set-profile-meta">
            <div className="set-profile-name" dir="auto">{activeDisplay.name || t('statusSignedOut')}</div>
            {activeDisplay.email && activeDisplay.email !== activeDisplay.name ? (
              <div className="set-profile-email" dir="ltr">{activeDisplay.email}</div>
            ) : null}
            {activeDisplay.isLegacySub ? (
              <span className="set-legacy-pill">{t('legacyLocalProfileBadge')}</span>
            ) : null}
            <div className="set-profile-stats">
              <span><b>{stats.titles}</b> {t('statTitles')}</span>
              <span><b>{stats.views}</b> {t('statViews')}</span>
              <span><b>{stats.list}</b> {t('statList')}</span>
              <span><b>{stats.likes}</b> {t('statLikes')}</span>
            </div>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        title={t('cardSwitchProfile')}
        description={hasLegacy ? t('legacyLocalProfileHint') : undefined}
      >
        {tiles.length > 0 ? (
          <div className="set-profiles-list">
            {tiles.map((tile) => {
              const deletable = tile.kind === 'google' || !tile.isPrimarySignedOut;
              return (
                <div key={tile.key} className={`set-profile-row${tile.isActive ? ' active' : ''}`}>
                  <button
                    type="button"
                    className={`set-profile-pick${tile.isActive ? ' active' : ''}`}
                    disabled={Boolean(switchingKey)}
                    onClick={() => { void handleSelect(tile); }}
                    aria-current={tile.isActive ? 'true' : undefined}
                  >
                    <Avatar profile={{ name: tile.name, color: tile.color, photo: tile.photo }} size={36} radius={9} />
                    <span className="set-profile-pick-meta">
                      <span className="set-profile-pick-name" dir="auto">{tile.name}</span>
                      {tile.kind === 'google' && tile.email && tile.email !== tile.name ? (
                        <span className="set-profile-pick-sub" dir="ltr">{tile.email}</span>
                      ) : null}
                      {tile.kind === 'legacy' ? (
                        <span className="set-legacy-pill">{t('legacyLocalProfileBadge')}</span>
                      ) : null}
                    </span>
                    {tile.isActive ? (
                      <span className="set-status-pill ok">
                        <IconCheck width={13} height={13} />
                        {t('profileActive')}
                      </span>
                    ) : null}
                  </button>
                  {deletable ? (
                    <button
                      type="button"
                      className="btn btn-glass btn-sm set-profile-del"
                      onClick={() => setConfirmRemove(tile)}
                      aria-label={`${tile.kind === 'google' ? t('removeProfileFromDevice') : t('deleteProfile')}: ${tile.name}`}
                      title={tile.kind === 'google' ? t('removeProfileFromDevice') : t('deleteProfile')}
                    >
                      <IconTrash width={15} height={15} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        <SettingsRow
          title={t('profiles')}
          description={`${tiles.length} · ${t('profilesHint')}`}
          control={(
            <div className="set-actions">
              {canAddMore ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setAddOpen(true)}
                >
                  <IconPlus width={15} height={15} />
                  {t('addProfile')}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-glass btn-sm"
                onClick={() => navigate('/profiles?manage=1')}
              >
                {t('manageProfiles')}
              </button>
              {tiles.length > 1 ? (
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

      <AnimatePresence>
        {addOpen ? (
          <AddProfileDialog
            key="add-prof-set"
            open={addOpen}
            onClose={() => setAddOpen(false)}
          />
        ) : null}
        {confirmRemove ? (
          <ConfirmDialog
            key="rm-prof-set"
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
    </>
  );
}
