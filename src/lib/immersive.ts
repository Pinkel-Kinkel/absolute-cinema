// Immersive phone playback (item 74b): hides Android status & navigation bars and locks landscape
// via the local CinemaNative Capacitor plugin, with safe browser Fullscreen + ScreenOrientation fallback.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { isTV } from './tvnav';

interface CinemaImmersivePlugin {
  enterImmersive(opts?: { landscape?: boolean }): Promise<{ ok: boolean }>;
  exitImmersive(opts?: { portrait?: boolean }): Promise<{ ok: boolean }>;
}

const CinemaNative = registerPlugin<CinemaImmersivePlugin>('CinemaNative');

function hasNativePlugin(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('CinemaNative');
  } catch {
    return false;
  }
}

function isTvEnv(): boolean {
  try {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('tv')) return true;
    return isTV();
  } catch {
    return false;
  }
}

export interface EnterImmersiveOptions {
  el?: HTMLElement | null;
  landscape?: boolean;
}

export interface ExitImmersiveOptions {
  portrait?: boolean;
}

/** Enter immersive playback: hide Android status/nav bars (+ lock landscape on phones only). */
export async function enterImmersive(opts: EnterImmersiveOptions = {}): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const tv = isTvEnv();
  // On TV, never lock orientation (landscape: false only hides system bars + keeps screen on)
  if (tv && opts.landscape !== false) return false;
  const landscape = !tv && opts.landscape !== false;
  let ok = false;

  if (hasNativePlugin()) {
    try {
      const res = await CinemaNative.enterImmersive({ landscape });
      ok = !!res?.ok;
    } catch {
      /* fall through to web fallback */
    }
  }

  // Browser / older-APK fallback: Fullscreen API + ScreenOrientation.lock
  if (!ok && typeof document !== 'undefined') {
    const target = opts.el ?? document.documentElement;
    if (target && !document.fullscreenElement && !(document as any).webkitFullscreenElement) {
      try {
        if (typeof target.requestFullscreen === 'function') {
          try {
            await target.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
          } catch {
            await target.requestFullscreen();
          }
          ok = true;
        } else if (typeof (target as any).webkitRequestFullscreen === 'function') {
          await (target as any).webkitRequestFullscreen();
          ok = true;
        }
      } catch {
        /* best effort */
      }
    }
    if (landscape) {
      try {
        const orient = typeof screen !== 'undefined' ? (screen.orientation as any) : null;
        if (orient && typeof orient.lock === 'function') {
          await orient.lock('landscape');
          ok = true;
        }
      } catch {
        /* best effort */
      }
    }
  }

  return ok;
}

/** Leave immersive playback: restore status/nav bars and portrait orientation on phones. */
export async function exitImmersive(opts: ExitImmersiveOptions = {}): Promise<void> {
  if (typeof window === 'undefined') return;
  const portrait = opts.portrait !== false;

  if (hasNativePlugin()) {
    try {
      await CinemaNative.exitImmersive({ portrait });
    } catch {
      /* ignore */
    }
  }

  try {
    const orient = typeof screen !== 'undefined' ? (screen.orientation as any) : null;
    orient?.unlock?.();
  } catch {
    /* ignore */
  }
  try {
    if (typeof document !== 'undefined') {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
      } else if ((document as any).webkitFullscreenElement && typeof (document as any).webkitExitFullscreen === 'function') {
        await (document as any).webkitExitFullscreen();
      }
    }
  } catch {
    /* ignore */
  }
}

declare global {
  interface Window {
    enterImmersive?: typeof enterImmersive;
    exitImmersive?: typeof exitImmersive;
  }
}

if (typeof window !== 'undefined') {
  window.enterImmersive = enterImmersive;
  window.exitImmersive = exitImmersive;
}
