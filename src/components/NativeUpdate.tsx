// The phone/TV app loads this web app live, so almost every update arrives by itself. Only when the
// web app needs newer native (Android) code does it ask once to install a new APK, in place.
import { useEffect, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { useT } from '../i18n';
import { activeOverlayScope, focusItem } from '../lib/tvnav';

/** Raise this (and publish a new APK + public/native-version.json) only when the web app needs new native code. */
export const MIN_NATIVE_VERSION = 5; // 5: black launch, no yellow TV focus frame (4: back gesture inside the app)
/** TVs: 12 caps the player's memory (2 GB boxes), retries network errors better and stops the bridge logging
 *  that slowed the whole app; phones keep working on 5 without an update. */
export const MIN_NATIVE_VERSION_TV = 12;

interface NativeInfo { versionCode: number }
const CinemaNative = registerPlugin<{
  getAppInfo(): Promise<NativeInfo>;
  downloadAndInstallApk(o: { url: string; sha256: string }): Promise<unknown>;
}>('CinemaNative');

/** True when the installed app is older than what this web app needs (or has no native plugin at all). */
export function needsNativeUpdate(installed: number | null, min = MIN_NATIVE_VERSION): boolean {
  return installed === null || installed < min;
}

export function NativeUpdateBanner() {
  const t = useT();
  const [need, setNeed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const installed = Capacitor.isPluginAvailable('CinemaNative')
      ? CinemaNative.getAppInfo().then((i) => Number(i?.versionCode) || 0).catch(() => null)
      : Promise.resolve(null);
    const min = document.documentElement.classList.contains('tv') ? MIN_NATIVE_VERSION_TV : MIN_NATIVE_VERSION;
    void installed.then((v) => setNeed(needsNativeUpdate(v, min)));
  }, []);
  // TV: the remote starts on the update once per version (the bar is not between other controls); any arrow leaves it
  useEffect(() => {
    if (!need || !document.documentElement.classList.contains('tv')) return;
    const seen = 'ac-native-update-seen';
    if (localStorage.getItem(seen) === String(MIN_NATIVE_VERSION_TV)) return;
    let used = false;
    const onKey = () => { used = true; };
    window.addEventListener('keydown', onKey, true);
    const timer = window.setTimeout(() => {
      const btn = document.querySelector<HTMLElement>('.native-update button');
      if (used || !btn || activeOverlayScope() || document.querySelector('.player')) return;
      focusItem(btn);
      try { localStorage.setItem(seen, String(MIN_NATIVE_VERSION_TV)); } catch { /* asked again next time */ }
    }, 2500);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', onKey, true); };
  }, [need]);
  if (!need) return null;
  const update = async () => {
    setBusy(true);
    try {
      const info = await fetch('./native-version.json', { cache: 'no-store' }).then((r) => r.json());
      if (Capacitor.isPluginAvailable('CinemaNative')) await CinemaNative.downloadAndInstallApk({ url: info.url, sha256: info.sha256 });
      else window.open(info.url, '_system');
    } catch { /* the user can try again */ }
    setBusy(false);
  };
  return (
    <div className="native-update" role="status">
      <span>{t('nativeUpdateText')}</span>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={update}>{busy ? t('nativeUpdating') : t('nativeUpdateBtn')}</button>
    </div>
  );
}
