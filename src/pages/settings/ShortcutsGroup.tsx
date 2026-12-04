import { useT } from '../../i18n';
import { SettingsCard } from './controls';

const SHORTCUTS = [
  ['Space / K', 'kbPlay'],
  ['← →', 'kbSeek'],
  ['↑ ↓', 'kbVolume'],
  ['F', 'kbFull'],
  ['M', 'kbMute'],
  ['C', 'kbSubs'],
  ['G / H', 'kbSync'],
  ['+ / −', 'kbSubSize'],
  ['N', 'kbNext'],
  ['Esc', 'kbBack'],
] as const;

export function ShortcutsGroup() {
  const t = useT();

  return (
    <SettingsCard title={t('secShortcuts')}>
      <div className="set-shortcuts-grid">
        {SHORTCUTS.map(([keys, labelKey]) => (
          <div key={keys} className="set-shortcut-row">
            <span className="set-shortcut-label">{t(labelKey)}</span>
            <kbd dir="ltr">{keys}</kbd>
          </div>
        ))}
      </div>
    </SettingsCard>
  );
}
