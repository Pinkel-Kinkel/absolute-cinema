// When a source that opened is still the wrong copy (foreign audio, tiny picture, a trailer or a different cut),
// playable check (browser-safe audio, anime English subtitles, silence escalation),
// and which copies of a title already proved bad, so the player moves on by itself.
import type { StreamInfo } from '../types';
import {
  isBrowserSafeAudio, isRawAnime, likelyCompatibleAudio, likelyHasEnglishSubs,
  likelyUnsupportedAudio, parseLangs, type AudioContainerHint,
} from './streams.ts';
import { isCommentaryAudio, isSignsSub } from './subs.ts';

const ISO3: Record<string, string> = {
  jpn: 'ja', eng: 'en', heb: 'he', iw: 'he', ara: 'ar', hin: 'hi', tam: 'hi', tel: 'hi', rus: 'ru', ukr: 'uk', spa: 'es', ita: 'it',
  fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', por: 'pt', tur: 'tr', per: 'fa', fas: 'fa', chi: 'zh', zho: 'zh', kor: 'ko',
  tha: 'th', vie: 'vi', ind: 'id', pol: 'pl', dut: 'nl', nld: 'nl', urd: 'ur', may: 'ms', msa: 'ms', fil: 'tl', tgl: 'tl',
};

const TEXT_SUB_CODEC_RE = /^(subrip|srt|ass|ssa|webvtt|mov_text|text|ttml)$/i;

/** An ffprobe audio/subtitle language ('jpn', 'en', 'ara', or only a title like 'Arabic') as a two-letter code; undefined when unknown. */
export function audioLangCode(lang?: string, title?: string): string | undefined {
  const l = (lang || '').toLowerCase().trim().split(/[-_]/)[0];
  if (l && l !== 'und' && l !== 'mul' && l !== 'zxx') {
    if (ISO3[l]) return ISO3[l];
    if (l.length === 2) return l;
  }
  if (title) {
    if (/\b(english|eng)\b/i.test(title)) return 'en';
    return parseLangs(title)[0];
  }
  return undefined;
}

export interface ProbeAudioLike {
  index?: number;
  lang?: string;
  title?: string;
  codec?: string;
  default?: boolean;
  commentary?: boolean;
}

export interface ProbeSubLike {
  index?: number;
  lang?: string;
  title?: string;
  codec?: string;
  forced?: boolean;
  hearing_impaired?: boolean;
}

export interface ProbeLike {
  duration?: number;
  format?: string;
  container?: string;
  placeholder?: boolean;
  finalUrl?: string;
  video?: { codec?: string; height?: number } | null;
  audio?: ProbeAudioLike[];
  subtitles?: ProbeSubLike[];
}

export type BadCopy = 'audio' | 'resolution' | 'duration' | 'subtitles';

export interface JudgeProbeOpts {
  originalLang?: string;
  anime?: boolean;
  expectedRuntimeSec?: number;
  isRemux?: boolean;
  /** For anime: false once addon/online subtitles finished with no English tracks; true if addon has English; undefined if unchecked. */
  hasAddonEngSubs?: boolean;
}

export interface PlayableCheckOpts extends JudgeProbeOpts {
  wantAudioLang?: string;
  url?: string;
  filename?: string;
}

export interface PlayableResult {
  ok: boolean;
  reason?: BadCopy;
  audioIndex: number;
  defaultAudioIndex: number;
  needAudioRemux: boolean;
  needTrackSwitch: boolean;
  hasEmbeddedEngSub: boolean;
}

/** True when probed embedded subtitles include at least one extractable full-dialogue English text track (not PGS/VobSub/forced/signs). */
export function hasEmbeddedEngSub(subtitles?: ProbeSubLike[]): boolean {
  if (!subtitles?.length) return false;
  return subtitles.some((s) => {
    if (!s.codec || !TEXT_SUB_CODEC_RE.test(s.codec)) return false;
    if (isSignsSub({ label: s.title || '', forced: s.forced, embedded: true })) return false;
    const code = audioLangCode(s.lang, s.title);
    if (code === 'en') return true;
    if (!code && /\b(dub|dubbed|dubtitles?|cc|sdh)\b/i.test(s.title || '')) return true;
    return false;
  });
}

function acceptableAudioLangs(opts: { originalLang?: string; anime?: boolean }): Set<string> {
  return new Set(['en', 'he', ...(opts.anime ? ['ja'] : []), ...(opts.originalLang ? [opts.originalLang] : [])]);
}

/**
 * Why a probed copy should be skipped, or null when it is fine:
 * zero audio streams, no audio track in the original language / English (Japanese for anime; Hebrew is fine too),
 * picture under 480p, length more than 25% away from expected runtime,
 * or anime with neither embedded text English subtitles nor addon English subtitles.
 * Tracks with an unknown language never fail the audio language check.
 */
export function judgeProbe(p: ProbeLike, opts: JudgeProbeOpts): BadCopy | null {
  if (Array.isArray(p.audio) && p.audio.length === 0) return 'audio';
  const ok = acceptableAudioLangs(opts);
  const raw = p.audio || [];
  const nonComm = raw.filter((a) => !isCommentaryAudio({ commentary: a.commentary, label: a.title }));
  const tracks = nonComm.length ? nonComm : raw;
  const langs = tracks.map((a) => audioLangCode(a.lang, a.title));
  if (tracks.length && langs.every(Boolean) && !langs.some((l) => ok.has(l!))) return 'audio';
  const h = p.video?.height;
  if (h && h > 0 && h < 480) return 'resolution';
  const dur = p.duration;
  const exp = opts.expectedRuntimeSec;
  if (!opts.isRemux && dur && Number.isFinite(dur) && dur > 0 && exp && exp > 600 && Math.abs(dur - exp) / exp > 0.25) return 'duration';
  if (opts.anime && opts.hasAddonEngSubs === false && !hasEmbeddedEngSub(p.subtitles)) return 'subtitles';
  return null;
}

/**
 * Full PC playable check run on /api/probe output before attaching playback:
 * - rejects copies that fail judgeProbe (foreign/missing audio, <480p, wrong runtime, anime missing English subs)
 * - selects the best audio track (saved pref -> acceptable default -> original/English track)
 * - requires AAC remux whenever the chosen track's codec is not browser-safe (aac, mp3; opus/vorbis only in webm).
 */
export function checkPlayable(p: ProbeLike, opts: PlayableCheckOpts = {}): PlayableResult {
  const reason = judgeProbe(p, opts);
  const embEng = hasEmbeddedEngSub(p.subtitles);
  const raw = (p.audio || []).map((a, idx) => ({ ...a, index: a.index ?? idx }));
  if (!raw.length) {
    return {
      ok: !reason,
      reason: reason || undefined,
      audioIndex: 0,
      defaultAudioIndex: 0,
      needAudioRemux: false,
      needTrackSwitch: false,
      hasEmbeddedEngSub: embEng,
    };
  }
  const defaultTrack = raw.find((a) => a.default) || raw[0];
  const defaultAudioIndex = defaultTrack.index;
  const nonComm = raw.filter((a) => !isCommentaryAudio({ commentary: a.commentary, label: a.title }));
  const main = nonComm.length ? nonComm : raw;
  const ok = acceptableAudioLangs(opts);

  const byLang = (code?: string) => (code ? main.find((a) => audioLangCode(a.lang, a.title) === code) : undefined);
  let target = byLang(opts.wantAudioLang);
  if (!target) {
    const defInMain = main.find((a) => a.index === defaultAudioIndex);
    const defLang = defInMain ? audioLangCode(defInMain.lang, defInMain.title) : undefined;
    if (defInMain && (!defLang || ok.has(defLang))) {
      target = defInMain;
    } else {
      target = byLang(opts.originalLang || (opts.anime ? 'ja' : undefined))
        || (opts.anime ? byLang('ja') : undefined)
        || byLang('en')
        || byLang('he')
        || defInMain
        || main[0];
    }
  }

  const containerHint: AudioContainerHint = {
    container: p.container,
    format: p.format,
    url: opts.url || p.finalUrl,
    filename: opts.filename,
  };
  const needAudioRemux = !isBrowserSafeAudio(target.codec, containerHint);
  const needTrackSwitch = target.index !== defaultAudioIndex;

  return {
    ok: !reason,
    reason: reason || undefined,
    audioIndex: target.index,
    defaultAudioIndex,
    needAudioRemux,
    needTrackSwitch,
    hasEmbeddedEngSub: embEng,
  };
}

export interface SilenceWindow {
  startedAt: number;
  startPos: number;
}

export interface SilenceSample {
  now: number;
  pos: number;
  audioDecodedBytes?: number;
  videoDecodedBytes?: number;
  mozHasAudio?: boolean;
  canRemux: boolean;
  alreadyRemux: boolean;
}

export type SilenceAction = 'none' | 'ok' | 'remux' | 'failover';

/**
 * Detects silent playback: if video actively plays > 8 s while webkitAudioDecodedByteCount stays 0 (or mozHasAudio is false),
 * escalates first to AAC remux (when available and not yet remuxing), then to source failover.
 */
export function evaluateSilence(
  win: SilenceWindow | null,
  s: SilenceSample,
  minMs = 8000,
): { action: SilenceAction; nextWindow: SilenceWindow | null } {
  if (typeof s.audioDecodedBytes === 'number' && s.audioDecodedBytes > 0) {
    return { action: 'ok', nextWindow: null };
  }
  const mozSilent = s.mozHasAudio === false;
  const webkitZero = typeof s.audioDecodedBytes === 'number' && s.audioDecodedBytes === 0;
  if (!webkitZero && !mozSilent) {
    return { action: 'none', nextWindow: null };
  }
  const hasVideo = typeof s.videoDecodedBytes !== 'number' || s.videoDecodedBytes > 10000;
  if (!hasVideo && !mozSilent) {
    return { action: 'none', nextWindow: null };
  }
  if (!win || s.pos < win.startPos - 0.5) {
    return { action: 'none', nextWindow: { startedAt: s.now, startPos: s.pos } };
  }
  const elapsed = s.now - win.startedAt;
  const advanced = s.pos - win.startPos;
  if (elapsed > minMs && advanced >= Math.min(4, minMs / 2000)) {
    return {
      action: s.canRemux && !s.alreadyRemux ? 'remux' : 'failover',
      nextWindow: null,
    };
  }
  return { action: 'none', nextWindow: win };
}

/** A stable id for a copy that never contains its URL (addon URLs may carry a private token). */
export function streamKey(s: Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'>): string {
  if (s.infoHash) return 'h:' + s.infoHash.toLowerCase();
  if (s.filename) return 'f:' + s.filename + '|' + (s.sizeBytes || '');
  let h = 5381;
  const src = s.url || s.title || '';
  for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
  return 'u:' + (h >>> 0).toString(36);
}

const KEY = 'marquee-bad-streams';
type BadMap = Record<string, { keys: string[]; at: number }>;

function load(): BadMap {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; }
}

export function badStreams(titleId: string): string[] {
  return load()[titleId]?.keys || [];
}

export function markBad(titleId: string, s: Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'>) {
  const all = load();
  const k = streamKey(s);
  const cur = all[titleId]?.keys || [];
  all[titleId] = { keys: [k, ...cur.filter((x) => x !== k)].slice(0, 30), at: Date.now() };
  const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const id of ids.slice(200)) delete all[id];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* full */ }
}

/** Copies that proved bad for this title go to the end, the rest keep their order. */
export function demoteBad<T extends Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'>>(list: T[], bad: string[]): T[] {
  if (!bad.length) return list;
  const isBad = (s: T) => bad.includes(streamKey(s));
  return [...list.filter((s) => !isBad(s)), ...list.filter(isBad)];
}

/** After a wrong copy: the best-ranked copy not yet tried and not known bad. */
export function nextBetter(
  current: StreamInfo,
  ranked: StreamInfo[],
  failedUrls: string[],
  bad: string[],
  opts?: { preferEngSubs?: boolean; preferCompatibleAudio?: boolean },
): StreamInfo | null {
  const curKey = streamKey(current);
  const pool = ranked.filter((s) => s.url && s.url !== current.url && !failedUrls.includes(s.url)
    && streamKey(s) !== curKey && !bad.includes(streamKey(s)));
  if (!pool.length) return null;
  if (opts?.preferEngSubs) {
    const subbed = pool.find((s) => likelyHasEnglishSubs(s));
    if (subbed) return subbed;
    const mkvNotRaw = pool.find((s) => !isRawAnime(s) && /\.mkv\b|\bmkv\b/i.test(`${s.name} ${s.title} ${s.filename || ''}`));
    if (mkvNotRaw) return mkvNotRaw;
    const notRaw = pool.find((s) => !isRawAnime(s));
    if (notRaw) return notRaw;
  }
  if (opts?.preferCompatibleAudio) {
    const compat = pool.find((s) => likelyCompatibleAudio(s));
    if (compat) return compat;
    const notUnsup = pool.find((s) => !likelyUnsupportedAudio(s));
    if (notUnsup) return notUnsup;
  }
  return pool[0];
}
