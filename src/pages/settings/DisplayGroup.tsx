import { useEffect, useRef, useState } from 'react';
import { updateSettings, useStore } from '../../store';
import { useT } from '../../i18n';
import { nativeHomeSupported, setNativeHome } from '../../lib/nativeHome';
import { useNativeHomeOn } from '../../components/NativeHome';
import {
  MAX_SPOTLIGHT_CATALOGS,
  SpotlightPicker,
  SpotlightPreview,
  loadSpotlightCatalogs,
  resolveActiveSpotlightEntries,
  type SpotlightCatalogEntry,
} from '../../components/SpotlightPicker';
import {
  SettingsCard,
  SettingsRow,
  SettingsSelectRow,
  SettingsSwitchRow,
} from './controls';

export function DisplayGroup() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const [entries, setEntries] = useState<SpotlightCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const addonsKey = s.addons.join('|');
  useEffect(() => {
    let live = true;
    setLoading(true);
    loadSpotlightCatalogs(s.addons, s.lang)
      .then((list) => {
        if (!live) return;
        setEntries(list);
        setLoading(false);
      })
      .catch(() => {
        if (!live) return;
        setEntries([]);
        setLoading(false);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addonsKey, s.lang]);

  const nativeHome = useNativeHomeOn();
  const activeEntries = resolveActiveSpotlightEntries(s.spotlightCatalogs, entries);

  return (
    <>
      <SettingsCard title={t('secLanguage')}>
        <SettingsSelectRow
          id="lang"
          title={t('language')}
          description={t('languageHint')}
          value={s.lang}
          onChange={(v) => updateSettings({
            lang: v,
            preferredSub: s.preferredSub === 'off' ? 'off' : v === 'he' ? 'heb' : 'eng',
          })}
          options={[
            { value: 'he', label: 'עברית' },
            { value: 'en', label: 'English' },
          ]}
        />
        {s.lang === 'he' && !s.tmdbKey ? (
          <div className="set-inline-tip">{t('hebrewNoKey')}</div>
        ) : null}
        <SettingsSwitchRow
          title={t('reduceMotion')}
          description={t('reduceMotionHint')}
          checked={s.reduceMotion}
          onChange={(v) => updateSettings({ reduceMotion: v })}
        />
      </SettingsCard>

      <SettingsCard title={t('secHome')}>
        {nativeHomeSupported() ? (
          <SettingsSwitchRow title={t('nativeHome')} description={t('nativeHomeHint')} checked={nativeHome} onChange={setNativeHome} />
        ) : null}
        <SettingsSwitchRow
          title={t('spotlightShow')}
          description={t('spotlightShowHint')}
          checked={s.spotlightOn}
          onChange={(v) => updateSettings({ spotlightOn: v })}
        />
        <SettingsRow
          title={t('spotlightCatalogs')}
          description={t('spotlightCatalogsHint')}
          control={(
            <button
              type="button"
              className="btn btn-glass btn-sm spot-open-btn"
              onClick={() => setPickerOpen(true)}
            >
              <span>{t('spotlightCatalogs')}</span>
              <span className="spot-count-pill">
                {loading ? '…' : `${activeEntries.length}/${MAX_SPOTLIGHT_CATALOGS}`}
              </span>
            </button>
          )}
        />
        <div className="set-preview-pad">
          <SpotlightPreview activeEntries={activeEntries} enabled={s.spotlightOn} loading={loading} />
        </div>
        <SettingsSwitchRow
          title={t('spotlightRows')}
          description={t('spotlightRowsHint')}
          checked={s.spotlightRows}
          onChange={(v) => updateSettings({ spotlightRows: v })}
        />
      </SettingsCard>

      <SpotlightPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        entries={entries}
        loading={loading}
        selectedKeys={s.spotlightCatalogs}
        onSave={(keys) => updateSettings({ spotlightCatalogs: keys })}
      />
    </>
  );
}
