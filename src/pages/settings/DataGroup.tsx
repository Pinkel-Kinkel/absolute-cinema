import { clearHistory, getState, setState } from '../../store';
import { useT } from '../../i18n';
import { useActiveProfileDisplay } from '../../components/Profiles';
import { ImportHistory } from '../../components/ImportHistory';
import { toast } from '../../components/ui';
import { SettingsCard, SettingsRow } from './controls';

function exportBackup() {
  const blob = new Blob([JSON.stringify(getState(), null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `absolute-cinema-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function restoreBackup(f: File | undefined, t: ReturnType<typeof useT>) {
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!j.settings || !j.history) throw new Error('not a backup');
    if (!confirm(t('restoreConfirm'))) return;
    setState(() => ({ ...getState(), ...j }));
    toast(t('done'));
  } catch {
    toast(t('importUnknownFile'));
  }
}

export function DataGroup() {
  const t = useT();

  const handleClearCache = () => {
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith('ac-core-') || k === 'ac-index')
        .forEach((k) => localStorage.removeItem(k));
    } catch { /* ignore */ }
    toast(t('done'));
  };

  const handleClearHistory = () => {
    if (!confirm(t('clearHistoryConfirm'))) return;
    clearHistory();
    toast(t('done'));
  };

  const profileName = useActiveProfileDisplay().name;
  return (
    <>
      {/* imports (Netflix, Stremio…) go into the profile in use: switch profile to import someone else's */}
      <div className="set-import-profile">
        <span>{t('importIntoProfile')} <b>{profileName}</b></span>
        <a className="btn btn-glass btn-sm" href="#/settings/profiles">{t('switchProfile')}</a>
      </div>
      <div className="set-embedded-import">
        <ImportHistory />
      </div>

      <SettingsCard title={t('cardBackup')}>
        <SettingsRow
          title={t('backup')}
          description={t('backupHint')}
          control={(
            <div className="set-actions">
              <button type="button" className="btn btn-glass btn-sm" onClick={exportBackup}>
                {t('exportBackup')}
              </button>
              <label className="btn btn-glass btn-sm set-file-btn" tabIndex={0} onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.currentTarget.querySelector('input')?.click();
                }
              }}>
                {t('restoreBackup')}
                <input
                  type="file"
                  accept=".json"
                  hidden
                  onChange={(e) => { void restoreBackup(e.target.files?.[0], t); e.target.value = ''; }}
                />
              </label>
            </div>
          )}
        />
      </SettingsCard>

      <SettingsCard title={t('cardDangerZone')} description={t('cardDangerZoneHint')} danger>
        <SettingsRow
          title={t('clearCache')}
          description={t('clearCacheHint')}
          control={(
            <button type="button" className="btn btn-sm set-btn-danger" onClick={handleClearCache}>
              {t('clear')}
            </button>
          )}
        />
        <SettingsRow
          title={t('clearHistory')}
          description={t('clearHistoryHint')}
          control={(
            <button type="button" className="btn btn-sm set-btn-danger" onClick={handleClearHistory}>
              {t('clear')}
            </button>
          )}
        />
      </SettingsCard>
    </>
  );
}
