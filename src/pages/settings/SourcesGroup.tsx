import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { updateSettings, useStore } from '../../store';
import { useT } from '../../i18n';
import { loadManifest, normalizeAddonUrl, resourcesOf, type Manifest } from '../../api/addons';
import { notifyAddonsChanged } from '../../api/stremioAccount';
import { testTmdbKey } from '../../api/tmdb';
import { testOmdbKey } from '../../api/meta';
import { testMdblistKey } from '../../api/ratings';
import { RealDebrid } from '../../components/RealDebrid';
import { IconPuzzle, IconTrash } from '../../components/Icons';
import { Img, toast } from '../../components/ui';
import { isExtraSourcesEnabled } from './groups';
import { KeyFieldRow, SettingsCard, SettingsSwitchRow } from './controls';

export function SourcesGroup() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const addons = s.addons;
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [manifests, setManifests] = useState<Record<string, Manifest | null>>({});

  useEffect(() => {
    addons.forEach((u) => {
      if (manifests[u] !== undefined) return;
      loadManifest(u)
        .then((m) => setManifests((x) => ({ ...x, [u]: m })))
        .catch(() => setManifests((x) => ({ ...x, [u]: null })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addons]);

  const addAddon = async () => {
    if (!url.trim()) return;
    const u = normalizeAddonUrl(url);
    setBusy(true);
    try {
      const m = await loadManifest(u);
      setManifests((x) => ({ ...x, [u]: m }));
      if (!addons.includes(u)) {
        updateSettings({ addons: [...addons, u] });
        notifyAddonsChanged();
      }
      setUrl('');
      toast(`${t('addonAdded')}: ${m.name}`);
    } catch {
      toast(t('addonFailed'));
    }
    setBusy(false);
  };

  const removeAddon = (target: string) => {
    updateSettings({ addons: addons.filter((x) => x !== target) });
    notifyAddonsChanged();
  };

  const kindLabel = (m: Manifest) => {
    const r = resourcesOf(m);
    if (r.includes('stream')) return t('streamsAddon');
    if (r.includes('subtitles')) return t('subtitlesOnly');
    return t('metaAddon');
  };

  const extraOn = isExtraSourcesEnabled(s);
  const hasRdKey = Boolean(s.rdKey && s.rdKey.trim());

  return (
    <>
      <SettingsCard
        title={t('addons')}
        badge={<span className="set-count-badge">{addons.length}</span>}
      >
        <div className="set-item is-stacked">
          <div className="field set-key-field">
            <input
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void addAddon()}
              placeholder={t('addonUrl')}
              aria-label={t('addonUrl')}
              dir="ltr"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm set-field-btn"
              onClick={() => void addAddon()}
              disabled={busy || !url.trim()}
            >
              {busy ? '…' : t('install')}
            </button>
          </div>
        </div>

        <div className="set-addons-list">
          <AnimatePresence initial={false}>
            {addons.map((u) => {
              const m = manifests[u];
              return (
                <motion.div
                  key={u}
                  className="set-addon-row"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                >
                  <Img
                    src={m?.logo}
                    alt=""
                    className="set-addon-logo"
                    fallback={(
                      <span className="set-addon-logo set-addon-ph">
                        <IconPuzzle width={20} height={20} />
                      </span>
                    )}
                  />
                  <div className="set-addon-info">
                    <b>{m?.name || u.replace(/^https?:\/\//, '').split('/')[0]}</b>
                    <span>
                      {m
                        ? `${kindLabel(m)}${m.version ? ' · v' + m.version : ''}`
                        : m === null
                          ? t('addonFailed')
                          : t('loading')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn set-addon-del"
                    onClick={() => removeAddon(u)}
                    title={t('remove')}
                    aria-label={`${t('remove')} ${m?.name || u}`}
                  >
                    <IconTrash width={18} height={18} />
                  </button>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </SettingsCard>

      <SettingsCard title={t('cardSourcesRd')}>
        <SettingsSwitchRow
          title={t('extraSources')}
          description={t('extraSourcesHint')}
          checked={extraOn}
          onChange={(v) => updateSettings({ extraSources: v })}
          note={!hasRdKey ? t('extraSourcesNeedRd') : undefined}
        />
        <div className="set-embedded-rd">
          <RealDebrid />
        </div>
      </SettingsCard>

      {/* keys come built in; replacing them is an advanced, optional step */}
      <details className="set-advanced">
        <summary>{t('advancedKeys')}</summary>
      <SettingsCard title={t('cardMetadataKeys')} description={t('cardMetadataKeysHint')}>
        <KeyFieldRow
          label={t('tmdbKey')}
          hint={t('tmdbHint')}
          value={s.tmdbKey}
          test={testTmdbKey}
          onSave={(v) => updateSettings({ tmdbKey: v })}
        />
        <KeyFieldRow
          label={t('mdblistKey')}
          hint={t('mdblistHint')}
          value={s.mdblistKey}
          test={testMdblistKey}
          onSave={(v) => updateSettings({ mdblistKey: v })}
        />
        <KeyFieldRow
          label={t('omdbKey')}
          hint={t('omdbHint')}
          value={s.omdbKey}
          test={testOmdbKey}
          onSave={(v) => updateSettings({ omdbKey: v })}
        />
      </SettingsCard>
      </details>
    </>
  );
}
