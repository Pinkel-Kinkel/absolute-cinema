import { setSubPos, updateSettings, useStore, useSubPos } from '../../store';
import { useT } from '../../i18n';
import { testGeminiKey } from '../../api/translate';
import {
  KeyFieldRow,
  SettingsCard,
  SettingsSelectRow,
  SettingsSliderRow,
} from './controls';

export function SubtitlesGroup() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const subPos = useSubPos();
  const hasGemini = Boolean(s.geminiKey && s.geminiKey.trim());

  return (
    <>
      <SettingsCard title={t('cardSubAppearance')}>
        <div className="set-preview-pad">
          <div
            className="sub-preview set-sub-preview"
            style={{
              ['--sub-scale' as any]: s.subtitleSize,
              paddingBottom: `${Math.max(10, Math.round(subPos * 1.9))}px`,
            }}
          >
            <span
              style={{
                color: s.subColor === 'yellow' ? '#ffe14d' : '#fff',
                background: `rgba(0,0,0,${s.subBackground})`,
              }}
              dir={s.lang === 'he' ? 'rtl' : 'ltr'}
            >
              {t('subPreviewText')}
            </span>
          </div>
        </div>

        <SettingsSelectRow
          id="sub"
          title={t('preferredSub')}
          value={s.preferredSub}
          onChange={(v) => updateSettings({ preferredSub: v })}
          options={[
            { value: 'heb', label: t('hebrew') },
            { value: 'eng', label: t('english') },
            { value: 'off', label: t('off') },
          ]}
        />

        <SettingsSliderRow
          title={t('subSize')}
          description={t('subSizeHint')}
          value={s.subtitleSize}
          min={0.7}
          max={1.6}
          step={0.05}
          defaultValue={1}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => updateSettings({ subtitleSize: v })}
        />

        <SettingsSliderRow
          title={t('subPosition')}
          description={t('subPositionHint')}
          value={subPos}
          min={2}
          max={30}
          step={2}
          defaultValue={8}
          format={(v) => `${Math.round(v)}%`}
          onChange={(v) => setSubPos(v)}
        />

        <SettingsSelectRow
          id="sc"
          title={t('subColor')}
          description={t('subColorHint')}
          value={s.subColor}
          onChange={(v) => updateSettings({ subColor: v })}
          options={[
            { value: 'white', label: t('white') },
            { value: 'yellow', label: t('yellow') },
          ]}
        />

        <SettingsSliderRow
          title={t('subBackground')}
          description={t('subBackgroundHint')}
          value={s.subBackground}
          min={0}
          max={0.9}
          step={0.05}
          defaultValue={0}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => updateSettings({ subBackground: v })}
        />
      </SettingsCard>

      <SettingsCard
        title={t('subAutoTranslateTitle')}
        description={t('subAutoTranslateDesc')}
        badge={(
          <span className={`set-status-pill${hasGemini ? ' ok' : ''}`}>
            {hasGemini ? t('subAutoEngineGemini') : t('subAutoEngineGoogle')}
          </span>
        )}
      >
        <KeyFieldRow
          label={t('geminiKey')}
          hint={t('geminiHint')}
          value={s.geminiKey || ''}
          test={testGeminiKey}
          onSave={(v) => updateSettings({ geminiKey: v })}
          secret
        />
      </SettingsCard>
    </>
  );
}
