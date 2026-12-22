// Samsung TV app (tizen/): a small packaged page that loads this site's code. It runs from the TV's own
// storage, so relative addresses point at the package, not the site, and requests are free of CORS.
const SITE = 'https://pinkel-kinkel.github.io/absolute-cinema/';

export function isTizenApp(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__acTizen);
}

/** A file published next to the app ('version.json', 'favicon.svg'…), wherever the page itself runs from. */
export function siteFile(name: string): string {
  return (isTizenApp() ? SITE : './') + name;
}

/** Samsung remote key codes -> the key names the rest of the app already understands. */
const KEYS: Record<number, string> = {
  10009: 'GoBack', 10252: 'MediaPlayPause', 415: 'MediaPlay', 19: 'MediaPause', 413: 'MediaPause',
  412: 'MediaRewind', 417: 'MediaFastForward',
};
export function tizenKeyName(keyCode: number): string | null {
  return KEYS[keyCode] || null;
}

export function exitTizenApp(): void {
  try { (window as any).tizen.application.getCurrentApplication().exit(); } catch { /* not on the TV */ }
}

function setScreenSaver(on: boolean) {
  try {
    const a = (window as any).webapis.appcommon;
    a.setScreenSaver(on ? a.AppCommonScreenSaverState.SCREEN_SAVER_ON : a.AppCommonScreenSaverState.SCREEN_SAVER_OFF, () => {}, () => {});
  } catch { /* not available */ }
}

/** Remote keys, screen saver and leaving the app: what Android does for the APK. */
export function startTizen(): void {
  if (!isTizenApp()) return;
  for (const k of ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind', 'MediaFastForward']) {
    try { (window as any).tizen.tvinputdevice.registerKey(k); } catch { /* not on this remote */ }
  }
  window.addEventListener('keydown', (e) => {
    const key = e.isTrusted ? tizenKeyName(e.keyCode) : null;
    // 65376 / 65385: Done / Cancel on the TV's on-screen keyboard
    if (e.keyCode === 65376 || e.keyCode === 65385) { (document.activeElement as HTMLElement | null)?.blur?.(); return; }
    if (!key) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    (e.target || document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat: e.repeat }));
  }, true);
  document.addEventListener('playing', (e) => { if ((e.target as HTMLElement)?.tagName === 'VIDEO') setScreenSaver(false); }, true);
  for (const ev of ['pause', 'ended', 'emptied']) {
    document.addEventListener(ev, (e) => { if ((e.target as HTMLElement)?.tagName === 'VIDEO') setScreenSaver(true); }, true);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) document.querySelectorAll('video').forEach((v) => v.pause());
  });
}
