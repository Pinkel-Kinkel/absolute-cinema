// TV: play through the APK's own player (ExoPlayer, hardware decoding) like Stremio does, instead of
// the web view's <video>, which drops frames and lags the sound on a TV's CPU. Needs APK 1.5 (versionCode 6).
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { Cue } from '../types';

export interface NativePlayOptions {
  url: string;
  title?: string;
  subtitle?: string;
  startMs?: number;
  headers?: Record<string, string>;
  audioLang?: string;
  subtitles?: { vtt: string; label?: string; lang?: string }[];
  subtitleIndex?: number;
  mimeType?: string;
  /** skip-intro button while inside this range (file time) */
  skipIntro?: { startMs: number; endMs: number };
  /** the next-episode button from here (else the last 45 s) */
  creditsMs?: number;
  /** set to offer the next episode (button, countdown at the end) */
  nextTitle?: string;
}
export interface NativePlayResult { positionMs: number; durationMs: number; ended: boolean; next?: boolean; diag?: string }

interface CinemaNativePlayer {
  getAppInfo(): Promise<{ versionCode?: number; isTv?: boolean }>;
  playVideo(o: NativePlayOptions): Promise<NativePlayResult>;
  addListener(ev: 'nativeProgress', cb: (p: { positionMs: number; durationMs: number; diag?: string }) => void): Promise<PluginListenerHandle>;
}

/** A network failure (not a refused link or a format the TV cannot play): the same player can try again. */
export function isNativeNetworkError(message: string): boolean {
  return /ERROR_CODE_(?:IO_UNSPECIFIED|IO_NETWORK_CONNECTION_(?:FAILED|TIMEOUT)|TIMEOUT)(?!_\d)/.test(message);
}

const CinemaNative = registerPlugin<CinemaNativePlayer>('CinemaNative');
export const NATIVE_PLAYER_VERSION = 6;

let supported: Promise<boolean> | null = null;
export function nativePlayerSupported(): Promise<boolean> {
  if (!supported) {
    supported = (async () => {
      try {
        if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('CinemaNative')) return false;
        const info = await CinemaNative.getAppInfo();
        return (info?.versionCode || 0) >= NATIVE_PLAYER_VERSION;
      } catch { return false; }
    })();
  }
  return supported;
}

function stamp(sec: number): string {
  const safe = Number.isFinite(sec) ? sec : 0;
  const ms = Math.max(0, Math.round(safe * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/** Cues as WebVTT, with the player's offset already applied (so the native player shows the synced timing). */
export function cuesToVtt(cues: Cue[], offset = 0): string {
  const safeOffset = Number.isFinite(offset) ? offset : 0;
  const out = ['WEBVTT', ''];
  if (!Array.isArray(cues)) return out.join('\n');
  for (const c of cues) {
    if (!c || typeof c.t !== 'string') continue;
    const s = c.s + safeOffset, e = c.e + safeOffset;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= 0 || e <= s) continue;
    const text = c.t.replace(/\0/g, '').replace(/\r\n?/g, '\n').trim();
    if (!text) continue;
    out.push(`${stamp(s)} --> ${stamp(e)}`, text.replace(/-->/g, '→'), '');
  }
  return out.join('\n');
}

export interface WebVideoUnloadTarget {
  pause?: () => void;
  removeAttribute?: (name: string) => void;
  load?: () => void;
}

/** Unloads the WebView <video> element so its buffers/decoder are freed before ExoPlayer starts. */
export function unloadWebVideo(el: WebVideoUnloadTarget | null | undefined): void {
  if (!el) return;
  try { el.pause?.(); } catch { /* ignore */ }
  try { el.removeAttribute?.('src'); } catch { /* ignore */ }
  try { el.load?.(); } catch { /* ignore */ }
}

/** Extracts the playback resume position (seconds) from a native player rejection payload. */
export function nativeErrorPositionSec(err: unknown, fallbackSec = 0): number {
  const posMs = (err as { data?: { positionMs?: unknown } })?.data?.positionMs;
  if (typeof posMs === 'number' && Number.isFinite(posMs) && posMs > 0) {
    return posMs / 1000;
  }
  return Number.isFinite(fallbackSec) && fallbackSec > 0 ? fallbackSec : 0;
}

export async function playNative(o: NativePlayOptions, onProgress?: (positionSec: number, durationSec: number, diag?: string) => void): Promise<NativePlayResult> {
  const sub = onProgress
    ? await CinemaNative.addListener('nativeProgress', (p) => {
        try {
          onProgress((p?.positionMs || 0) / 1000, (p?.durationMs || 0) / 1000, p?.diag);
        } catch { /* ignore listener errors */ }
      })
    : null;
  try {
    return await CinemaNative.playVideo(o);
  } finally {
    void sub?.remove().catch(() => {});
  }
}
