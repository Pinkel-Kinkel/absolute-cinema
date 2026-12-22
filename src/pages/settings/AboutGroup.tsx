import { siteFile } from '../../lib/tizen';
import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { runMode } from '../../api/backendClient';
import { BrandMarkSvg } from '../../components/MobileTabs';
import { toast } from '../../components/ui';
import { SettingsCard, SettingsRow } from './controls';

interface VersionInfo {
  version?: string;
  build?: string;
  commit?: string;
}

const FALLBACK_VERSION = '1.2';

export function AboutGroup() {
  const t = useT();
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(siteFile('version.json'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (live && j && typeof j === 'object') setInfo(j as VersionInfo);
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const checkForUpdates = async () => {
    if (checking) return;
    setChecking(true);
    try {
      if (runMode === 'server') {
        const r = await fetch('/api/updated', { cache: 'no-store' });
        if (r.ok) {
          const j = await r.json();
          if (j?.updated && j?.build && j.build !== info?.build) {
            toast(t('updateReady'));
            setTimeout(() => location.reload(), 900);
            return;
          }
        }
      }
      const r = await fetch(siteFile('version.json'), { cache: 'no-store' });
      if (r.ok) {
        const latest = (await r.json()) as VersionInfo;
        if (latest?.build && info?.build && latest.build !== info.build) {
          toast(t('updateReady'));
          setTimeout(() => location.reload(), 900);
          return;
        }
        if (latest) setInfo(latest);
      }
      toast(t('upToDate'));
    } catch {
      toast(t('updateCheckFailed'));
    } finally {
      setChecking(false);
    }
  };

  const versionText = info?.version || FALLBACK_VERSION;
  const buildShort = info?.build ? info.build.slice(0, 12) : info?.commit ? info.commit.slice(0, 8) : '';

  return (
    <>
      <SettingsCard title={t('cardUpdates')}>
        <div className="set-about-hero">
          <span className="set-about-mark" aria-hidden="true">
            <BrandMarkSvg />
          </span>
          <div className="set-about-text">
            <div className="set-about-name" dir="ltr">Absolute Cinema</div>
            <div className="set-about-ver" dir="ltr">
              v{versionText}{buildShort ? ` · ${buildShort}` : ''}
            </div>
          </div>
        </div>

        <SettingsRow
          title={t('appVersion')}
          description={buildShort ? `${t('appBuild')}: ${buildShort}` : `Absolute Cinema ${versionText}`}
          control={(
            <button
              type="button"
              className="btn btn-glass btn-sm"
              onClick={() => void checkForUpdates()}
              disabled={checking}
            >
              {checking ? t('checkingUpdates') : t('checkUpdates')}
            </button>
          )}
        />
      </SettingsCard>

      <SettingsCard title={t('cardCredits')} className="set-card-padded">
        <p className="set-about-credits">{t('aboutText')}</p>
      </SettingsCard>
    </>
  );
}
