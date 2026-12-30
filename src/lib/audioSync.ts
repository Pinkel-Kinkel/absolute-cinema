// Syncs subtitles to the film's own sound, the way ffsubsync does, but live while it plays:
// voice-band loudness times its share of the sound is sampled every 100 ms, and the subtitle shift that best lines
// the lines up with the moments people talk wins. Needs a same-origin (or CORS-open) video:
// on the phone the stream goes through the app's local relay (CinemaNative.proxyUrl).
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Cue } from '../types';

export interface EnergySample { t: number; e: number }

const sources = new WeakMap<HTMLMediaElement, { ctx: AudioContext; analyser: AnalyserNode; gain: GainNode }>();

/** Taps the element's sound once (the audio keeps playing through the graph). */
function tap(el: HTMLMediaElement): { ctx: AudioContext; analyser: AnalyserNode; gain: GainNode } | null {
  const had = sources.get(el);
  if (had) return had;
  try {
    const Ctx = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
    const ctx = new Ctx();
    const src = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.3;
    // the speakers get the sound through a gain, so it can be listened to silently (see setHeard)
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(ctx.destination);
    src.connect(analyser);
    const out = { ctx, analyser, gain };
    sources.set(el, out);
    return out;
  } catch {
    return null;
  }
}

/** True when `el` is already routed through WebAudio (switching it to a non-CORS URL would silence it). */
export function isAudioTapped(el: HTMLMediaElement | null | undefined): boolean {
  return !!el && sources.has(el);
}

/** Closes and detaches any WebAudio graph created for `el` (call on unmount or before remounting `<video>`). */
export function releaseAudioTap(el: HTMLMediaElement | null | undefined): void {
  if (!el) return;
  const node = sources.get(el);
  if (!node) return;
  sources.delete(el);
  try { node.gain.disconnect(); } catch { /* ignore */ }
  try { node.analyser.disconnect(); } catch { /* ignore */ }
  void node.ctx.close().catch(() => {});
}

/** Sound on the speakers on / off while the analyser keeps hearing it (phone: sync behind the loading screen). */
export function setHeard(el: HTMLMediaElement, heard: boolean): boolean {
  // never listened to: it is already heard, and tapping a stream from another site would silence it for good
  if (heard && !sources.has(el)) return true;
  const node = tap(el);
  if (!node) return false;
  node.gain.gain.value = heard ? 1 : 0;
  if (node.ctx.state === 'suspended') void node.ctx.resume();
  return true;
}

/**
 * Best shift (seconds, added to every cue) between the speech in `samples` and the subtitle lines,
 * searched within ±maxShift; null when the match is not clearly better than the alternatives.
 */
/** Scores of the last search, for diagnostics. */
export let lastSpeechDebug: Record<string, number> | null = null;

export function bestSpeechShift(samples: EnergySample[], cues: Cue[], maxShift = 25, candidates: number[] = []): { offset: number; strength: number } | null {
  if (samples.length < 60) return null;
  const sorted = [...samples].sort((x, y) => x.t - y.t);
  const t0 = sorted[0].t, t1 = sorted[sorted.length - 1].t;
  if (t1 - t0 < 55) return null; // ~60 s of the film's sound (heard faster while it loads)
  const step = 0.1;
  const n = Math.ceil((t1 - t0) / step) + 1;
  // log loudness on a 0.1 s grid: inside the spoken lines it is clearly higher than between them
  const val = new Float64Array(n), has = new Uint8Array(n);
  for (const x of sorted) {
    const i = Math.round((x.t - t0) / step);
    if (i >= 0 && i < n) { val[i] = Math.log(x.e + 1e-7); has[i] = 1; }
  }
  const ps = new Float64Array(n + 1), pc = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { ps[i + 1] = ps[i] + (has[i] ? val[i] : 0); pc[i + 1] = pc[i] + has[i]; }
  const totS = ps[n], totC = pc[n];
  // ~6 s of talk and of quiet at whatever sample density we actually collected (e.g. 4/s at 2.5x vs 10/s at 1x)
  const minBins = Math.max(15, Math.round(6 * (totC / (t1 - t0))));
  const validCands = candidates.filter((c) => Number.isFinite(c));
  const minShift = Math.min(-maxShift, ...validCands.map((c) => c - 0.6));
  const maxPosShift = Math.max(maxShift, ...validCands.map((c) => c + 0.6));
  // lines near the window, merged so overlapping ones are not counted twice
  const near = cues.filter((c) => c.e > t0 - maxPosShift && c.s < t1 - minShift).map((c) => [c.s, c.e] as [number, number]).sort((x, y) => x[0] - y[0]);
  const spans: [number, number][] = [];
  for (const c of near) { const last = spans[spans.length - 1]; if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]); else spans.push([c[0], c[1]]); }
  if (near.length < 12) return null;
  const score = (o: number) => {
    let s = 0, c = 0;
    for (const [a0, b0] of spans) {
      const ia = Math.max(0, Math.min(n, Math.floor((a0 + o - t0) / step)));
      const ib = Math.max(0, Math.min(n, Math.ceil((b0 + o - t0) / step)));
      s += ps[ib] - ps[ia]; c += pc[ib] - pc[ia];
    }
    const outC = totC - c;
    if (c < minBins || outC < minBins) return null;
    return s / c - (totS - s) / outC;
  };
  const curve: { o: number; v: number }[] = [];
  for (let k = -Math.round(maxShift / step); k <= Math.round(maxShift / step); k++) {
    const o = k * step; const v = score(o);
    if (v !== null) curve.push({ o: Math.round(o * 10) / 10, v });
  }
  const best = curve.length ? curve.reduce((a, b) => (b.v > a.v ? b : a)) : { o: 0, v: -Infinity };
  const peakNear = (c: number) => {
    let top = { o: Math.round(c * 10) / 10, v: -Infinity };
    for (let k = Math.floor((c - 0.6) / step); k <= Math.ceil((c + 0.6) / step); k++) {
      const o = Math.round(k * step * 10) / 10;
      if (Math.abs(o - c) > 0.6 + 1e-9) continue;
      const v = score(o);
      if (v !== null && v > top.v) top = { o, v };
    }
    return top;
  };
  if (validCands.length >= 2) {
    // the subtitle files already told us the possible timings: the sound only picks one
    const ranked = validCands.map(peakNear).filter((x) => Number.isFinite(x.v)).sort((a, b) => b.v - a.v);
    lastSpeechDebug = { mode: 1, first: ranked[0]?.o ?? NaN, firstV: +(ranked[0]?.v ?? 0).toFixed(3), second: ranked[1]?.o ?? NaN, secondV: +(ranked[1]?.v ?? 0).toFixed(3), lines: near.length };
    if (ranked.length >= 2 && ranked[0].v > 0 && ranked[0].v - ranked[1].v >= 0.08 && ranked[0].v >= best.v - 0.08) {
      return { offset: ranked[0].o, strength: ranked[0].v - ranked[1].v };
    }
    if (ranked.length === 1 && ranked[0].v >= 0.12 && ranked[0].v >= best.v + 0.08) {
      return { offset: ranked[0].o, strength: ranked[0].v - (Number.isFinite(best.v) ? best.v : 0) };
    }
  }
  if (curve.length < 20) return null;
  const rival = curve.filter((x) => Math.abs(x.o - best.o) > 1.5).reduce((a, b) => (b.v > a.v ? b : a), { o: 0, v: -Infinity });
  lastSpeechDebug = { best: best.o, bestV: +best.v.toFixed(3), rival: rival.o, rivalV: +rival.v.toFixed(3), lines: near.length };
  // speech sits clearly inside the lines at this shift, and no other shift comes close
  if (best.v <= 0.05 || best.v - rival.v < 0.12) return null;
  return { offset: best.o, strength: best.v - rival.v };
}

/** True when playback jumped instead of advancing continuously (scaled by playbackRate). */
export function isSpeechSeekJump(prevT: number, nextT: number, playbackRate = 1): boolean {
  if (prevT < 0) return false;
  const rate = playbackRate > 0 ? playbackRate : 1;
  return nextT < prevT - 0.05 || nextT > prevT + 1.5 * rate;
}

/**
 * Samples the video's speech energy while it plays. `onReady` gets the samples once `minSeconds`
 * of continuous playback (no seeks) were heard; call the returned function to stop.
 */
export function listenForSpeech(el: HTMLVideoElement, minSeconds: number, onReady: (s: EnergySample[]) => void | Promise<void>): () => void {
  const node = tap(el);
  if (!node) return () => {};
  const spec = new Float32Array(node.analyser.frequencyBinCount);
  let samples: EnergySample[] = [];
  let lastT = -1;
  let done = false;
  // Reset cleanly on any seek (including releasing the silent phone hold back to the start point)
  const onSeeking = () => { samples = []; lastT = -1; };
  el.addEventListener('seeking', onSeeking);
  const stop = () => {
    done = true;
    window.clearInterval(timer);
    el.removeEventListener('seeking', onSeeking);
  };
  const timer = window.setInterval(() => {
    if (done || el.paused || el.seeking || el.readyState < 3) return;
    if (node.ctx.state === 'suspended') void node.ctx.resume();
    const t = el.currentTime;
    if (isSpeechSeekJump(lastT, t, el.playbackRate)) samples = []; // a seek: start over
    lastT = t;
    node.analyser.getFloatFrequencyData(spec);
    const hz = node.ctx.sampleRate / node.analyser.fftSize;
    let voice = 0, all = 0;
    for (let i = 1; i < spec.length; i++) {
      const f = i * hz;
      if (f > 8000) break;
      const p = Math.pow(10, spec[i] / 10);
      all += p;
      if (f >= 300 && f <= 3400) voice += p;
    }
    // speech = voice-band loudness weighted by the voice band's share (music spreads wider);
    // checked against a copy's own subtitle track: this picks the right timing, plain loudness did not
    samples.push({ t, e: all > 0 ? Math.sqrt(voice) * (voice / all) : 0 });
    if (samples.length && samples[samples.length - 1].t - samples[0].t >= minSeconds) {
      stop();
      onReady(samples);
    }
  }, 100);
  return stop;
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
