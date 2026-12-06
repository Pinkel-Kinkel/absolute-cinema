import { updateSettings, useStore } from '../../store';
import { useT } from '../../i18n';
import { navigate } from '../../router';
import {
  SettingsCard,
  SettingsRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from './controls';

export function PlaybackGroup() {
  const t = useT();
  const s = useStore((x) => x.settings);

  return (
    <>
      <SettingsCard title={t('secPlayback')}>
        <SettingsSelectRow
          id="q"
          title={t('defaultQuality')}
          description={t('defaultQualityHint')}
          value={String(s.defaultQuality)}
          onChange={(v) => updateSettings({ defaultQuality: Number(v) })}
          options={[
            { value: '720', label: '720p' },
            { value: '1080', label: '1080p' },
            { value: '2160', label: '4K' },
          ]}
        />
        <SettingsSelectRow
          id="aa"
          title={t('animeAudio')}
          description={t('animeAudioHint')}
          value={s.animeAudio}
          onChange={(v) => updateSettings({ animeAudio: v })}
          options={[
            { value: 'ja', label: t('japanese') },
            { value: 'en', label: t('english') },
          ]}
        />
        <SettingsSelectRow
          id="dq"
          title={t('downloadQuality')}
          description={t('downloadQualityHint')}
          value={s.downloadQuality || 'standard'}
          onChange={(v) => updateSettings({ downloadQuality: v as 'standard' | 'higher' })}
          options={[
            { value: 'standard', label: t('downloadStandard') },
            { value: 'higher', label: t('downloadHigher') },
          ]}
        />
        <SettingsSwitchRow
          title={t('autoplayNext')}
          checked={s.autoplayNext}
          onChange={(v) => updateSettings({ autoplayNext: v })}
        />
      </SettingsCard>

      <SettingsCard title={t('cardPlaybackTools')}>
        <SettingsRow
          title={t('torrentPlayer')}
          description={t('torrentSettingHint')}
          control={(
            <button
              type="button"
              className="btn btn-glass btn-sm"
              onClick={() => navigate('/torrent')}
            >
              {t('torrentOpen')}
            </button>
          )}
        />
      </SettingsCard>
    </>
  );
}
