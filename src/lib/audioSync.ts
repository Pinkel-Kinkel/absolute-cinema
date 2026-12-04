// Syncs subtitles to the film's own sound, the way ffsubsync does, but live while it plays:
// speech energy (300-3400 Hz) is sampled every 100 ms, and the subtitle shift that best lines
// the lines up with the moments people talk wins. Needs a same-origin (or CORS-open) video:
// on the phone the stream goes through the app's local relay (CinemaNative.proxyUrl).
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Cue } from '../types';

export interface EnergySample { t: number; e: number }

const sources = new WeakMap<HTMLMediaElement, { ctx: AudioContext; analyser: AnalyserNode }>();

/** Taps the element's sound once (the audio keeps playing through the graph). */
function tap(el: HTMLMediaElement): { ctx: AudioContext; analyser: AnalyserNode } | null {
  const had = sources.get(el);
  if (had) return had;
  try {
    const Ctx = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaElementSource(el);
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1100;
    band.Q.value = 0.55;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(ctx.destination);
    src.connect(band);
    band.connect(analyser);
    const out = { ctx, analyser };
    sources.set(el, out);
    return out;
  } catch {
    return null;
  }
}

/**
 * Best shift (seconds, added to every cue) between the speech in `samples` and the subtitle lines,
 * searched within ±maxShift; null when the match is not clearly better than the alternatives.
 */
/** Scores of the last search, for diagnostics. */
export let lastSpeechDebug: Record<string, number> | null = null;

export function bestSpeechShift(samples: EnergySample[], cues: Cue[], maxShift = 25): { offset: number; strength: number } | null {
  if (samples.length < 600) return null; // ~60 s of sound
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const t0 = sorted[0].t, t1 = sorted[sorted.length - 1].t;
  const step = 0.1;
  const n = Math.ceil((t1 - t0) / step) + 1;
  const grid = new Float32Array(n);
  const seen = new Uint8Array(n);
  for (const s of sorted) {
    const i = Math.round((s.t - t0) / step);
    if (i >= 0 && i < n) { grid[i] = Math.max(grid[i], s.e); seen[i] = 1; }
  }
  // speech indicator: energy above the window's median, scaled by its spread
  const vals = Array.from(grid).filter((_, i) => seen[i]).sort((a, b) => a - b);
  const med = vals[Math.floor(vals.length / 2)] || 0;
  const hi = vals[Math.floor(vals.length * 0.9)] || med + 1e-6;
  const speech = new Float32Array(n);
  for (let i = 0; i < n; i++) speech[i] = seen[i] ? Math.max(-1, Math.min(1, (grid[i] - med) / Math.max(1e-6, hi - med))) : 0;
  const prefix = new Float32Array(n + 1);
  const count = new Float32Array(n + 1);
  for (let i = 0; i < n; i++) { prefix[i + 1] = prefix[i] + speech[i]; count[i + 1] = count[i] + seen[i]; }
  const span = (a: number, b: number) => {
    const ia = Math.max(0, Math.min(n, Math.floor((a - t0) / step)));
    const ib = Math.max(0, Math.min(n, Math.ceil((b - t0) / step)));
    const c = count[ib] - count[ia];
    return c > 0 ? (prefix[ib] - prefix[ia]) / c : null;
  };
  const inWindow = cues.filter((c) => c.e > t0 - maxShift && c.s < t1 + maxShift);
  if (inWindow.length < 12) return null;
  const scores: { o: number; v: number }[] = [];
  for (let o = -maxShift; o <= maxShift + 1e-9; o += step) {
    let sum = 0, used = 0;
    for (const c of inWindow) {
      const v = span(c.s + o, c.e + o);
      if (v !== null) { sum += v; used++; }
    }
    if (used >= 10) scores.push({ o: Math.round(o * 10) / 10, v: sum / used });
  }
  if (scores.length < 20) return null;
  const best = scores.reduce((a, b) => (b.v > a.v ? b : a));
  const rival = scores.filter((x) => Math.abs(x.o - best.o) > 1.5).reduce((a, b) => (b.v > a.v ? b : a), { o: 0, v: -Infinity });
  const mean = scores.reduce((a, b) => a + b.v, 0) / scores.length;
  const strength = (best.v - mean) / Math.max(1e-6, best.v - rival.v + 0.02);
  lastSpeechDebug = { best: best.o, bestV: +best.v.toFixed(3), rival: rival.o, rivalV: +rival.v.toFixed(3), mean: +mean.toFixed(3), lines: inWindow.length };
  // lines clearly sit on speech at this shift, and no other shift comes close
  if (best.v - mean < 0.08 || best.v - rival.v < 0.04) return null;
  return { offset: best.o, strength };
}

/**
 * Samples the video's speech energy while it plays. `onReady` gets the samples once `minSeconds`
 * of continuous playback (no seeks) were heard; call the returned function to stop.
 */
export function listenForSpeech(el: HTMLVideoElement, minSeconds: number, onReady: (s: EnergySample[]) => void): () => void {
  const node = tap(el);
  if (!node) return () => {};
  const buf = new Float32Array(node.analyser.fftSize);
  let samples: EnergySample[] = [];
  let lastT = -1;
  let done = false;
  const timer = window.setInterval(() => {
    if (done || el.paused || el.seeking || el.readyState < 3) return;
    if (node.ctx.state === 'suspended') void node.ctx.resume();
    const t = el.currentTime;
    if (lastT >= 0 && (t < lastT - 0.05 || t > lastT + 1.5)) samples = []; // a seek: start over
    lastT = t;
    node.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    samples.push({ t, e: Math.sqrt(sum / buf.length) });
    if (samples.length && samples[samples.length - 1].t - samples[0].t >= minSeconds) {
      done = true;
      window.clearInterval(timer);
      onReady(samples);
    }
  }, 100);
  return () => { done = true; window.clearInterval(timer); };
}

// ---------- the phone's local relay (new APK) ----------

const CinemaNative = registerPlugin<{ proxyUrl(o: { url: string }): Promise<{ url: string | null }> }>('CinemaNative');

/** A same-origin-safe address for `url` through the app's relay, or null when the relay is not available. */
export async function relayUrl(url: string): Promise<string | null> {
  try {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('CinemaNative') || !/^https?:\/\//.test(url)) return null;
    const r = await CinemaNative.proxyUrl({ url });
    return r && typeof r.url === 'string' && r.url ? r.url : null;
  } catch {
    return null;
  }
}

/** Reading the sound of a cross-origin video without CORS would silence it, so only tap safe sources. */
export function canHear(el: HTMLVideoElement): boolean {
  const src = el.currentSrc || el.src;
  if (!src) return false;
  try {
    const u = new URL(src, location.href);
    if (u.origin === location.origin) return true;
    return u.hostname === '127.0.0.1' && el.crossOrigin === 'anonymous';
  } catch {
    return false;
  }
}
