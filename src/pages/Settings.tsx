import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { activeProfile, clearHistory, getState, setState, updateSettings, useStore } from '../store';
import { useT } from '../i18n';
import { Img, Segmented, Switch, toast } from '../components/ui';
import { loadManifest, normalizeAddonUrl, resourcesOf, type Manifest } from '../api/addons';
import { testTmdbKey } from '../api/tmdb';
import { testOmdbKey } from '../api/meta';
import { testMdblistKey } from '../api/ratings';
import { ImportHistory } from '../components/ImportHistory';
import { RealDebrid } from '../components/RealDebrid';
import { AccountSection } from '../components/AccountSection';
import { StremioAccount } from '../components/StremioAccount';
import { notifyAddonsChanged } from '../api/stremioAccount';
import { IconPuzzle, IconTrash } from '../components/Icons';
import { Avatar } from '../components/Profiles';
import { navigate } from '../router';
import { brandOf } from '../components/Nav';
import {
  MAX_SPOTLIGHT_CATALOGS,
  SpotlightPicker,
  SpotlightPreview,
  loadSpotlightCatalogs,
  resolveActiveSpotlightEntries,
  type SpotlightCatalogEntry,
} from '../components/SpotlightPicker';

const SECTIONS = ['secAccount', 'secStremio', 'secProfile', 'secHome', 'secBrand', 'secLanguage', 'secPlayback', 'secSubtitles', 'secAddons', 'secServices', 'secImport', 'secData', 'secShortcuts', 'secAbout'] as const;

export function Settings() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const profiles = useStore((x) => x.profiles);
  useStore((x) => x.activeProfile);
  const me = activeProfile();
  const stats = {
    titles: useStore((x) => Object.keys(x.history).length),
    views: useStore((x) => x.watchLog.length),
    list: useStore((x) => x.myList.length),
    likes: useStore((x) => Object.values(x.ratings).filter((v) => v > 0).length),
  };
  const [active, setActive] = useState<string>('secAccount');
  const refs = useRef<Record<string, HTMLElement | null>>({});

  // highlight the section being read
  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.getAttribute('data-sec') || 'secAccount');
    }, { rootMargin: '-90px 0px -60% 0px' });
    Object.values(refs.current).forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);
  const go = (k: string) => refs.current[k]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const sec = (k: (typeof SECTIONS)[number]) => ({ 'data-sec': k, ref: (el: HTMLElement | null) => { refs.current[k] = el; }, className: 'set-section', id: k });

  return (
    <div className="page-pad settings-wrap">
      <aside className="settings-nav">
        <h1 className="page-title">{t('settings')}</h1>
        {SECTIONS.map((k) => (
          <button key={k} className={active === k ? 'on' : ''} onClick={() => go(k)}>
            {active === k ? <motion.span layoutId="set-nav" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 40 }} /> : null}
            <span>{t(k)}</span>
          </button>
        ))}
      </aside>

      <div className="settings">
        <section {...sec('secAccount')}>
          <AccountSection />
        </section>

        <section {...sec('secStremio')}>
          <StremioAccount />
        </section>

        <section {...sec('secProfile')}>
          <div className="profile-card">
            <Avatar profile={me} size={76} />
            <div className="grow">
              <div className="profile-card-name">{me.name}</div>
              <div className="profile-stats">
                <span><b>{stats.titles}</b> {t('statTitles')}</span>
                <span><b>{stats.views}</b> {t('statViews')}</span>
                <span><b>{stats.list}</b> {t('statList')}</span>
                <span><b>{stats.likes}</b> {t('statLikes')}</span>
              </div>
            </div>
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('profiles')}</label><p className="set-hint" style={{ margin: 0 }}>{profiles.length} · {t('profilesHint')}</p></div>
            <div className="set-actions">
              <button className="btn btn-glass btn-sm" onClick={() => navigate('/profiles?manage=1')}>{t('manageProfiles')}</button>
              {profiles.length > 1 ? <button className="btn btn-glass btn-sm" onClick={() => navigate('/profiles')}>{t('switchProfile')}</button> : null}
            </div>
          </div>
        </section>

        <section {...sec('secHome')}>
          <h3>{t('secHome')}</h3>
          <HomeBoard />
        </section>

        <section {...sec('secBrand')}>
          <h3>{t('secBrand')}</h3>
          <Brand />
        </section>

        <section {...sec('secLanguage')}>
          <h3>{t('secLanguage')}</h3>
          <div className="set-row">
            <div className="grow"><label>{t('language')}</label><p className="set-hint" style={{ margin: 0 }}>{t('languageHint')}</p></div>
            <Segmented id="lang" value={s.lang} onChange={(v) => updateSettings({ lang: v, preferredSub: s.preferredSub === 'off' ? 'off' : v === 'he' ? 'heb' : 'eng' })} options={[{ value: 'he', label: 'עברית' }, { value: 'en', label: 'English' }]} />
          </div>
          {s.lang === 'he' && !s.tmdbKey ? <p className="tip-line">{t('hebrewNoKey')}</p> : null}
          <div className="set-row">
            <div className="grow"><label>{t('reduceMotion')}</label><p className="set-hint" style={{ margin: 0 }}>{t('reduceMotionHint')}</p></div>
            <Switch on={s.reduceMotion} onChange={(v) => updateSettings({ reduceMotion: v })} label={t('reduceMotion')} />
          </div>
        </section>

        <section {...sec('secPlayback')}>
          <h3>{t('secPlayback')}</h3>
          <div className="set-row">
            <div className="grow"><label>{t('defaultQuality')}</label><p className="set-hint" style={{ margin: 0 }}>{t('defaultQualityHint')}</p></div>
            <Segmented id="q" value={String(s.defaultQuality)} onChange={(v) => updateSettings({ defaultQuality: Number(v) })} options={[{ value: '720', label: '720p' }, { value: '1080', label: '1080p' }, { value: '2160', label: '4K' }]} />
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('torrentPlayer')}</label><p className="set-hint" style={{ margin: 0 }}>{t('torrentSettingHint')}</p></div>
            <button className="btn btn-glass btn-sm" onClick={() => navigate('/torrent')}>{t('torrentOpen')}</button>
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('autoplayNext')}</label></div>
            <Switch on={s.autoplayNext} onChange={(v) => updateSettings({ autoplayNext: v })} label={t('autoplayNext')} />
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('animeAudio')}</label><p className="set-hint" style={{ margin: 0 }}>{t('animeAudioHint')}</p></div>
            <Segmented id="aa" value={s.animeAudio} onChange={(v) => updateSettings({ animeAudio: v })} options={[{ value: 'ja', label: t('japanese') }, { value: 'en', label: t('english') }]} />
          </div>
        </section>

        <section {...sec('secSubtitles')}>
          <h3>{t('secSubtitles')}</h3>
          <div className="sub-preview" style={{ ['--sub-scale' as any]: s.subtitleSize }}>
            <span style={{ color: s.subColor === 'yellow' ? '#ffe14d' : '#fff', background: `rgba(0,0,0,${s.subBackground})` }} dir={s.lang === 'he' ? 'rtl' : 'ltr'}>{t('subPreviewText')}</span>
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('preferredSub')}</label></div>
            <Segmented id="sub" value={s.preferredSub} onChange={(v) => updateSettings({ preferredSub: v })} options={[{ value: 'heb', label: t('hebrew') }, { value: 'eng', label: t('english') }, { value: 'off', label: t('off') }]} />
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('subSize')}</label></div>
            <input type="range" min={0.7} max={1.6} step={0.05} value={s.subtitleSize} onChange={(e) => updateSettings({ subtitleSize: Number(e.target.value) })} className="slider" />
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('subColor')}</label></div>
            <Segmented id="sc" value={s.subColor} onChange={(v) => updateSettings({ subColor: v })} options={[{ value: 'white', label: t('white') }, { value: 'yellow', label: t('yellow') }]} />
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('subBackground')}</label></div>
            <input type="range" min={0} max={0.9} step={0.05} value={s.subBackground} onChange={(e) => updateSettings({ subBackground: Number(e.target.value) })} className="slider" />
          </div>
        </section>

        <div {...sec('secAddons')} className="">
          <Addons />
        </div>

        <section {...sec('secServices')}>
          <h3>{t('secServices')}</h3>
          <KeyField label={t('tmdbKey')} hint={t('tmdbHint')} value={s.tmdbKey} test={testTmdbKey} onSave={(v) => updateSettings({ tmdbKey: v })} />
          <KeyField label={t('mdblistKey')} hint={t('mdblistHint')} value={s.mdblistKey} test={testMdblistKey} onSave={(v) => updateSettings({ mdblistKey: v })} />
          <KeyField label={t('omdbKey')} hint={t('omdbHint')} value={s.omdbKey} test={testOmdbKey} onSave={(v) => updateSettings({ omdbKey: v })} />
          <RealDebrid />
        </section>

        <div {...sec('secImport')} className="">
          <ImportHistory />
        </div>

        <section {...sec('secData')}>
          <h3>{t('secData')}</h3>
          <div className="set-row">
            <div className="grow"><label>{t('backup')}</label><p className="set-hint" style={{ margin: 0 }}>{t('backupHint')}</p></div>
            <div className="set-actions">
              <button className="btn btn-glass btn-sm" onClick={exportBackup}>{t('exportBackup')}</button>
              <label className="btn btn-glass btn-sm" style={{ cursor: 'pointer' }}>
                {t('restoreBackup')}
                <input type="file" accept=".json" hidden onChange={(e) => restoreBackup(e.target.files?.[0], t)} />
              </label>
            </div>
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('clearHistory')}</label><p className="set-hint" style={{ margin: 0 }}>{t('clearHistoryHint')}</p></div>
            <button className="btn btn-glass btn-sm" onClick={() => { if (confirm(t('clearHistoryConfirm'))) { clearHistory(); toast(t('done')); } }}>{t('clear')}</button>
          </div>
          <div className="set-row">
            <div className="grow"><label>{t('clearCache')}</label><p className="set-hint" style={{ margin: 0 }}>{t('clearCacheHint')}</p></div>
            <button className="btn btn-glass btn-sm" onClick={() => { Object.keys(localStorage).filter((k) => k.startsWith('marquee-core-') || k === 'marquee-index').forEach((k) => localStorage.removeItem(k)); toast(t('done')); }}>{t('clear')}</button>
          </div>
        </section>

        <section {...sec('secShortcuts')}>
          <h3>{t('secShortcuts')}</h3>
          <div className="shortcuts">
            {([['Space / K', 'kbPlay'], ['← →', 'kbSeek'], ['↑ ↓', 'kbVolume'], ['F', 'kbFull'], ['M', 'kbMute'], ['C', 'kbSubs'], ['G / H', 'kbSync'], ['N', 'kbNext'], ['Esc', 'kbBack']] as const).map(([k, d]) => (
              <div key={k} className="shortcut"><kbd dir="ltr">{k}</kbd><span>{t(d)}</span></div>
            ))}
          </div>
        </section>

        <section {...sec('secAbout')}>
          <h3>{t('secAbout')}</h3>
          <p className="set-hint">Absolute Cinema 1.2 · {t('aboutText')}</p>
        </section>
      </div>
    </div>
  );
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(getState(), null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `absolute-cinema-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function restoreBackup(f: File | undefined, t: (k: any) => string) {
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

function KeyField({ label, hint, value, test, onSave }: { label: string; hint: string; value: string; test: (k: string) => Promise<boolean>; onSave: (v: string) => void }) {
  const t = useT();
  const [v, setV] = useState(value);
  const [state, setState] = useState<'idle' | 'checking' | 'ok' | 'bad'>(value ? 'ok' : 'idle');
  useEffect(() => { setV(value); }, [value]);
  const save = async () => {
    const k = v.trim();
    if (!k) { onSave(''); setState('idle'); return; }
    setState('checking');
    const ok = await test(k);
    setState(ok ? 'ok' : 'bad');
    if (ok) { onSave(k); toast(t('saved')); }
  };
  return (
    <div className="set-row" style={{ display: 'block' }}>
      <label>{label}</label>
      <p className="set-hint" style={{ margin: '2px 0 8px' }}>{hint}</p>
      <div className="field">
        <input className="input" value={v} onChange={(e) => { setV(e.target.value); setState('idle'); }} onKeyDown={(e) => e.key === 'Enter' && save()} spellCheck={false} dir="ltr" placeholder="••••••••" />
        <button className="btn btn-glass btn-sm" style={{ height: 42 }} onClick={save} disabled={state === 'checking'}>{state === 'checking' ? '…' : t('save')}</button>
      </div>
      {state === 'ok' ? <div className="key-state ok">✓</div> : state === 'bad' ? <div className="key-state bad">✕</div> : null}
    </div>
  );
}

/** Home / Board Spotlight settings (mirrors Stremio's Board settings). */
function HomeBoard() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const [entries, setEntries] = useState<SpotlightCatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);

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

  const activeEntries = resolveActiveSpotlightEntries(s.spotlightCatalogs, entries);

  return (
    <>
      <div className="set-row">
        <div className="grow">
          <label>{t('spotlightShow')}</label>
          <p className="set-hint" style={{ margin: 0 }}>{t('spotlightShowHint')}</p>
        </div>
        <Switch on={s.spotlightOn} onChange={(v) => updateSettings({ spotlightOn: v })} label={t('spotlightShow')} />
      </div>

      <div className="set-row">
        <div className="grow">
          <label>{t('spotlightCatalogs')}</label>
          <p className="set-hint" style={{ margin: 0 }}>{t('spotlightCatalogsHint')}</p>
        </div>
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
      </div>

      <SpotlightPreview activeEntries={activeEntries} enabled={s.spotlightOn} loading={loading} />

      <div className="set-row">
        <div className="grow">
          <label>{t('spotlightRows')}</label>
          <p className="set-hint" style={{ margin: 0 }}>{t('spotlightRowsHint')}</p>
        </div>
        <Switch on={s.spotlightRows} onChange={(v) => updateSettings({ spotlightRows: v })} label={t('spotlightRows')} />
      </div>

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

/** App name and logo, shown in the top bar (see Nav) and the tab title. */
function Brand() {
  const t = useT();
  const s = useStore((x) => x.settings);
  const fileRef = useRef<HTMLInputElement | null>(null);
  // Uploaded images are scaled down to 128 px so the saved state stays small.
  const pick = (f?: File | null) => {
    if (!f || !f.type.startsWith('image/')) return;
    const img = new Image();
    img.onload = () => {
      const size = 128, c = document.createElement('canvas');
      c.width = c.height = size;
      const k = Math.max(size / img.width, size / img.height), w = img.width * k, h = img.height * k;
      c.getContext('2d')!.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      updateSettings({ appLogo: c.toDataURL('image/png') });
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(f);
  };
  const brand = brandOf(s);
  return (
    <>
      <div className="brand-preview">
        <span className="set-hint">{t('brandPreview')}</span>
        <span className="nav-logo">
          {brand.logo ? <img className="mark mark-img" src={brand.logo} alt="" /> : <span className="mark">▶</span>}
          <span className={`word word-${brand.color} font-${brand.font}`}>{brand.name}</span>
        </span>
      </div>
      <div className="set-row">
        <div className="grow"><label>{t('brandName')}</label><p className="set-hint" style={{ margin: 0 }}>{t('brandNameHint')}</p></div>
        <input className="input brand-name-input" value={s.appName} maxLength={24} placeholder="Absolute Cinema" onChange={(e) => updateSettings({ appName: e.target.value })} />
      </div>
      <div className="set-row">
        <div className="grow"><label>{t('brandLogo')}</label><p className="set-hint" style={{ margin: 0 }}>{t('brandLogoHint')}</p></div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        <div className="set-actions">
          <button className="btn btn-glass btn-sm" onClick={() => fileRef.current?.click()}>{t('brandUpload')}</button>
          {s.appLogo ? <button className="btn btn-glass btn-sm" onClick={() => updateSettings({ appLogo: '' })}>{t('brandReset')}</button> : null}
        </div>
      </div>
      <div className="set-row">
        <div className="grow"><label>{t('brandColor')}</label></div>
        <Segmented id="bc" value={s.appNameColor} onChange={(v) => updateSettings({ appNameColor: v })} options={[{ value: 'gradient', label: t('colorGradient') }, { value: 'white', label: t('colorWhite') }, { value: 'accent', label: t('colorAccent') }, { value: 'gold', label: t('colorGold') }]} />
      </div>
      <div className="set-row">
        <div className="grow"><label>{t('brandFont')}</label></div>
        <Segmented id="bf" value={s.appNameFont} onChange={(v) => updateSettings({ appNameFont: v })} options={[{ value: 'sans', label: t('fontSans') }, { value: 'serif', label: t('fontSerif') }, { value: 'mono', label: t('fontMono') }]} />
      </div>
    </>
  );
}

function Addons() {
  const t = useT();
  const addons = useStore((x) => x.settings.addons);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [manifests, setManifests] = useState<Record<string, Manifest | null>>({});

  useEffect(() => {
    addons.forEach((u) => {
      if (manifests[u] !== undefined) return;
      loadManifest(u).then((m) => setManifests((x) => ({ ...x, [u]: m }))).catch(() => setManifests((x) => ({ ...x, [u]: null })));
    });
  }, [addons]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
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

  const kind = (m: Manifest) => {
    const r = resourcesOf(m);
    if (r.includes('stream')) return t('streamsAddon');
    if (r.includes('subtitles')) return t('subtitlesOnly');
    return t('metaAddon');
  };

  return (
    <section className="set-section">
      <h3>{t('addons')}</h3>
      <div className="field" style={{ marginTop: 10 }}>
        <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder={t('addonUrl')} dir="ltr" spellCheck={false} />
        <button className="btn btn-accent btn-sm" style={{ height: 42 }} onClick={add} disabled={busy}>{busy ? '…' : t('install')}</button>
      </div>
      <div style={{ marginTop: 12 }}>
        <AnimatePresence initial={false}>
          {addons.map((u) => {
            const m = manifests[u];
            return (
              <motion.div key={u} className="addon" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                <Img src={m?.logo} alt="" fallback={<span className="addon-ph" style={{ display: 'grid', placeItems: 'center' }}><IconPuzzle width={20} height={20} /></span>} />
                <div className="grow">
                  <b>{m?.name || u.replace(/^https?:\/\//, '').split('/')[0]}</b>
                  <span>{m ? `${kind(m)}${m.version ? ' · v' + m.version : ''}` : m === null ? t('addonFailed') : t('loading')}</span>
                </div>
                <button className="icon-btn" onClick={() => { updateSettings({ addons: addons.filter((x) => x !== u) }); notifyAddonsChanged(); }} title={t('remove')} aria-label={t('remove')}><IconTrash /></button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </section>
  );
}
