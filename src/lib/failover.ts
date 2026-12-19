// When a source that opened is still the wrong copy (foreign audio, tiny picture, a trailer or a different cut),
// playable check (browser-safe audio, anime English subtitles, silence escalation),
// and which copies of a title already proved bad, so the player moves on by itself.
import type { Cue, StreamInfo, SubtitleTrack } from '../types';
import {
  hasUnwantedAudio, isBrowserSafeAudio, isCamRip, isDebridPlaceholder, isDebridPlaceholderUrl,
  isExtra, isForeignHardSub, isHardVideoProbe, isKnownNotCachedRd, isLikelyHardVideo, isRawAnime, isRdCached,
  isSmoothH264Probe, isUncachedRd, likelyCompatibleAudio, likelyHasEnglishSubs,
  likelyUnsupportedAudio, parseLangs, parseQuality, type AudioContainerHint,
} from './streams.ts';
import { isCommentaryAudio, isSignsSub } from './subs.ts';

const ISO3: Record<string, string> = {
  jpn: 'ja', eng: 'en', heb: 'he', iw: 'he', ara: 'ar', hin: 'hi', tam: 'ta', tel: 'te', rus: 'ru', ukr: 'uk', spa: 'es', ita: 'it',
  fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', por: 'pt', tur: 'tr', per: 'fa', fas: 'fa', chi: 'zh', zho: 'zh', kor: 'ko',
  tha: 'th', vie: 'vi', ind: 'id', pol: 'pl', dut: 'nl', nld: 'nl', urd: 'ur', may: 'ms', msa: 'ms', fil: 'tl', tgl: 'tl',
  swe: 'sv', dan: 'da', nor: 'no', nob: 'no', nno: 'no', fin: 'fi', hun: 'hu', ces: 'cs', cze: 'cs',
  ron: 'ro', rum: 'ro', ell: 'el', gre: 'el', hrv: 'hr', srp: 'sr', slk: 'sk', slo: 'sk', bul: 'bg', cat: 'ca',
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
  video?: { codec?: string; pix_fmt?: string; width?: number; height?: number; fps?: number } | null;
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
  const orig = opts.originalLang ? (audioLangCode(opts.originalLang) || opts.originalLang.toLowerCase()) : undefined;
  return new Set(['en', 'he', ...(opts.anime ? ['ja'] : []), ...(orig ? [orig] : [])]);
}

/**
 * Why a probed copy should be skipped, or null when it is fine:
 * zero audio streams, no audio track in the original language / English (Japanese for anime; Hebrew is fine too),
 * picture under 480p, length more than 25% away from expected runtime,
 * or anime with neither embedded text English subtitles nor addon English subtitles.
 * Unknown-only tracks remain eligible; unknown secondary tracks do not excuse a known foreign default.
 */
export function judgeProbe(p: ProbeLike, opts: JudgeProbeOpts): BadCopy | null {
  if (Array.isArray(p.audio) && p.audio.length === 0) return 'audio';
  const ok = acceptableAudioLangs(opts);
  const raw = p.audio || [];
  const nonComm = raw.filter((a) => !isCommentaryAudio({ commentary: a.commentary, label: a.title }));
  const tracks = nonComm.length ? nonComm : raw;
  const langs = tracks.map((a) => audioLangCode(a.lang, a.title));
  const known = langs.filter((l): l is string => !!l);
  const defaultTrack = tracks.find((a) => a.default) || tracks[0];
  const defaultLang = defaultTrack && audioLangCode(defaultTrack.lang, defaultTrack.title);
  if (known.length && !known.some((l) => ok.has(l))
    && (known.length === tracks.length || (defaultLang && !ok.has(defaultLang)))) return 'audio';
  const h = p.video?.height;
  const w = p.video?.width;
  if (h && h > 0 && h < 460 && (!w || w < 800)) return 'resolution';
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
  // Direct <video> playback starts on stream 0, ignoring MKV default flags on later tracks.
  const directAudioIndex = raw[0].index;
  const defaultTrack = raw.find((a) => a.default) || raw[0];
  const mkvDefaultIndex = defaultTrack.index;
  const nonComm = raw.filter((a) => !isCommentaryAudio({ commentary: a.commentary, label: a.title }));
  const main = nonComm.length ? nonComm : raw;
  const ok = acceptableAudioLangs(opts);

  const byLang = (code?: string) => (code ? main.find((a) => audioLangCode(a.lang, a.title) === code) : undefined);
  let target = byLang(opts.wantAudioLang);
  if (!target) {
    const orig = (opts.originalLang ? (audioLangCode(opts.originalLang) || opts.originalLang.toLowerCase()) : undefined)
      || (opts.anime ? 'ja' : undefined);
    const defInMain = main.find((a) => a.index === mkvDefaultIndex);
    const defLang = defInMain ? audioLangCode(defInMain.lang, defInMain.title) : undefined;
    if (defInMain && orig && defLang === orig) {
      target = defInMain;
    } else {
      target = byLang(orig)
        || (opts.anime ? byLang('ja') : undefined)
        || (defInMain && (!defLang || ok.has(defLang)) ? defInMain : undefined)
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
  const needTrackSwitch = target.index !== directAudioIndex;

  return {
    ok: !reason,
    reason: reason || undefined,
    audioIndex: target.index,
    defaultAudioIndex: directAudioIndex,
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
export function streamKey(s: Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'> & Partial<Pick<StreamInfo, 'fileIdx'>>): string {
  if (s.infoHash) {
    const idx = typeof s.fileIdx === 'number' && s.fileIdx > 0 ? `:${s.fileIdx}` : '';
    return 'h:' + s.infoHash.toLowerCase() + idx;
  }
  if (s.filename) return 'f:' + s.filename + '|' + (s.sizeBytes || '');
  let h = 5381;
  const src = s.url || s.title || '';
  for (let i = 0; i < src.length; i++) h = ((h << 5) + h + src.charCodeAt(i)) | 0;
  return 'u:' + (h >>> 0).toString(36);
}

const KEY = 'ac-bad-streams';
const BAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type BadMap = Record<string, { keys: string[]; at: number }>;

function load(): BadMap {
  try {
    // dad22a4 also marked copies that were only slow to start; forget those marks once
    if (localStorage.getItem('ac-bad-streams-reset') !== '1') {
      localStorage.removeItem(KEY);
      localStorage.setItem('ac-bad-streams-reset', '1');
    }
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
    const now = Date.now();
    const fresh: BadMap = {};
    for (const [id, entry] of Object.entries<any>(raw)) {
      if (entry && Array.isArray(entry.keys) && Number.isFinite(entry.at) && now - entry.at <= BAD_TTL_MS) {
        fresh[id] = entry;
      }
    }
    return fresh;
  } catch { return {}; }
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

const GOOD_KEY = 'ac-good-streams';
/** The copy that actually played for this title (60 s+), tried first next time. */
export function markGood(titleId: string, s: Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'>) {
  try {
    const all = JSON.parse(localStorage.getItem(GOOD_KEY) || '{}') || {};
    all[titleId] = { key: streamKey(s), at: Date.now() };
    const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const id of ids.slice(300)) delete all[id];
    localStorage.setItem(GOOD_KEY, JSON.stringify(all));
  } catch { /* storage unavailable */ }
}
/** The copy that played well last time goes first; outside anime never a dubbed copy (a dub picked once by mistake must not stick). */
export function preferGood<T extends Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'> & { audio?: StreamInfo['audio'] }>(list: T[], titleId: string, keepDub = true): T[] {
  let key = '';
  try { key = (JSON.parse(localStorage.getItem(GOOD_KEY) || '{}') || {})[titleId]?.key || ''; } catch { /* none */ }
  if (!key) return list;
  const hit = list.find((s) => streamKey(s) === key && (keepDub || s.audio !== 'dub'));
  return hit ? [hit, ...list.filter((s) => s !== hit)] : list;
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
  opts?: { preferEngSubs?: boolean; preferCompatibleAudio?: boolean; preferCached?: boolean; title?: string },
): StreamInfo | null {
  const curKey = streamKey(current);
  // the same file from another add-on usually fails the same way; try distinct identities first,
  // but still rescue with another addon's untried non-lazy URL if no distinct identity remains and it wasn't marked bad.
  const failedKeys = new Set(ranked.filter((s) => !!s.url && failedUrls.includes(s.url)).map(streamKey));
  const baseEligible = ranked.filter((s) => s.url && s.url !== current.url && !failedUrls.includes(s.url)
    && !bad.includes(streamKey(s)) && !isDisqualifiedCopy(s, opts?.title) && !isDebridPlaceholderUrl(s.url));
  const distinct = baseEligible.filter((s) => streamKey(s) !== curKey && !failedKeys.has(streamKey(s)));
  const dupFallback = baseEligible.filter((s) => !distinct.includes(s) && !isKnownNotCachedRd(s) && !s.url!.startsWith('rd://resolve?'));
  let pool = distinct.length ? distinct : dupFallback;
  if (pool.some((s) => !isKnownNotCachedRd(s))) {
    pool = pool.filter((s) => !isKnownNotCachedRd(s));
  } else if (pool.every((s) => isKnownNotCachedRd(s) && s.url?.startsWith('rd://resolve?'))) {
    return null;
  }
  if (opts?.preferCached && pool.some(isRdCached)) pool = pool.filter(isRdCached);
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

// ---------- smooth video selection (prevent stutter & switch on frame drops) ----------

/** Maps actual video dimensions (including 2.39:1 cinema crops like 1920x800 / 3840x1608) to a standard quality tier. */
export function videoResolutionQuality(width?: number, height?: number): number {
  const w = width && Number.isFinite(width) && width > 0 ? width : 0;
  const h = height && Number.isFinite(height) && height > 0 ? height : 0;
  if (!w && !h) return 0;
  if (w >= 3600 || h >= 2000) return 2160;
  if (w >= 2400 || h >= 1350) return 1440;
  if (w >= 1800 || h >= 1000) return 1080;
  if (w >= 1200 || h >= 680) return 720;
  if (w >= 800 || h >= 460) return 480;
  return 0;
}

export function qualityToLabel(q: number): string {
  if (q >= 2160) return '4K';
  if (q >= 1440) return '1440p';
  if (q >= 1080) return '1080p';
  if (q >= 720) return '720p';
  if (q >= 480) return '480p';
  return 'SD';
}

/**
 * Honest quality badge: uses probed/decoded dimensions when known (including cinema aspect ratios),
 * keeps CAM honest, and strips HDR/DV when transcoded to 8-bit SDR H.264.
 */
export function formatQualityBadge(opts: {
  stream: Pick<StreamInfo, 'qualityLabel' | 'hdr'>;
  probedVideo?: { width?: number; height?: number } | null;
  decodedVideo?: { width?: number; height?: number } | null;
  hlsHeight?: number;
  transcodedH264?: boolean;
}): string {
  if (['CAM', 'EXTRA', 'HC'].includes(opts.stream.qualityLabel)) return opts.stream.qualityLabel;
  let label = opts.stream.qualityLabel || 'SD';
  if (opts.hlsHeight && opts.hlsHeight > 0) {
    const q = videoResolutionQuality(0, opts.hlsHeight);
    if (q) label = qualityToLabel(q);
  } else {
    const dims = (opts.probedVideo?.width || opts.probedVideo?.height)
      ? opts.probedVideo
      : opts.decodedVideo;
    if (dims) {
      const q = videoResolutionQuality(dims.width, dims.height);
      if (q) label = qualityToLabel(q);
    }
  }
  const hdr = opts.stream.hdr && !opts.transcodedH264 ? ` · ${opts.stream.hdr}` : '';
  return `${label}${hdr}`;
}

function isDisqualifiedCopy(s: StreamInfo, title = ''): boolean {
  const txt = `${s.name}\n${s.title}\n${s.filename || ''}`;
  const cam = title ? isCamRip(txt, title) : (s.qualityLabel === 'CAM' || isCamRip(txt));
  return cam || hasUnwantedAudio(s) || isForeignHardSub(txt) || isExtra(txt, title);
}

/**
 * Picks up to `max` (default 3) top non-HLS streams to probe in parallel before playback on PC:
 * always includes the top ranked copy, plus H.264-likely alternatives (1080p is allowed for hard 4K)
 * so an HEVC/10-bit/AV1 top choice is replaced by a smooth H.264 copy before the first frame.
 */
export function pickProbeCandidates(
  ranked: StreamInfo[],
  opts?: { failedUrls?: string[]; badKeys?: string[]; max?: number; title?: string },
): StreamInfo[] {
  const max = Math.max(1, opts?.max ?? 3);
  const failed = opts?.failedUrls || [];
  const bad = opts?.badKeys || [];
  const eligible = ranked.filter((s) =>
    !!s.url && !failed.includes(s.url) && !bad.includes(streamKey(s)) && !isDebridPlaceholderUrl(s.url) && !isKnownNotCachedRd(s));
  const first = eligible[0];
  if (!first || first.isHls) return [];

  const chosen: StreamInfo[] = [first];
  const seenUrls = new Set<string>([first.url!]);
  const seenKeys = new Set<string>([streamKey(first)]);
  const firstCached = isRdCached(first);
  const minQ = first.quality || 0;
  const smoothFloor = minQ >= 2160 && isLikelyHardVideo(first) ? 1080 : minQ;

  const rest = eligible.slice(1).filter((s) => {
    if (s.isHls || !s.url || seenUrls.has(s.url) || seenKeys.has(streamKey(s))) return false;
    if (isDisqualifiedCopy(s, opts?.title)) return false;
    if (firstCached && isUncachedRd(s)) return false;
    if (smoothFloor > 0 && s.quality > 0 && s.quality < smoothFloor) return false;
    return true;
  });

  const altRank = (s: StreamInfo, idx: number): number => {
    let score = 0;
    const hard = isLikelyHardVideo(s);
    if (s.codec === 'H.264' && !hard) score += 4000;
    else if (!hard) score += 2500;
    if (isRdCached(s)) score += 1000;
    if (minQ > 0 && s.quality === minQ) score += 500;
    else if (minQ > 0 && s.quality > minQ) score += 250;
    if (s.audioLangs.join() === first.audioLangs.join()) score += 100;
    return score - idx;
  };

  const ordered = rest
    .map((s, idx) => ({ s, score: altRank(s, idx) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.s);

  for (const s of ordered) {
    if (chosen.length >= max) break;
    if (seenUrls.has(s.url!) || seenKeys.has(streamKey(s))) continue;
    seenUrls.add(s.url!);
    seenKeys.add(streamKey(s));
    chosen.push(s);
  }
  return chosen;
}

export interface ProbedCandidate {
  stream: StreamInfo;
  probe: ProbeLike | null;
}

export interface ChosenProbedCandidate {
  stream: StreamInfo;
  probe: ProbeLike | null;
  playable: PlayableResult | null;
  smooth: boolean;
}

/**
 * Feeds parallel /api/probe results (video.codec, video.pix_fmt, audio, duration, placeholder) back into stream selection:
 * prefers a playable smooth H.264 8-bit copy (1080p minimum for a hard 4K top choice),
 * and falls back to the best playable copy only when no good H.264 copy exists.
 */
export function chooseBestProbedCandidate(
  candidates: ProbedCandidate[],
  opts: PlayableCheckOpts & { targetQuality?: number; title?: string } = {},
): ChosenProbedCandidate | null {
  if (!candidates.length) return null;
  const first = candidates[0];
  const minQ = opts.targetQuality || first.stream.quality || 0;

  const evals = candidates.map((c, idx) => {
    const p = c.probe;
    if (!p) return { ...c, idx, playable: null as PlayableResult | null, smooth: false, placeholder: false, effQ: c.stream.quality || 0 };
    const placeholder = !!p.placeholder || isDebridPlaceholder({
      duration: p.duration,
      expectedRuntimeSec: opts.expectedRuntimeSec,
      url: p.finalUrl || c.stream.url,
    });
    const playable = placeholder
      ? null
      : checkPlayable(p, { ...opts, url: p.finalUrl || c.stream.url, filename: c.stream.filename });
    const probedQ = videoResolutionQuality(p.video?.width, p.video?.height);
    const effQ = probedQ || c.stream.quality || 0;
    const smooth = !!playable?.ok && isSmoothH264Probe(p.video);
    return { ...c, idx, playable, smooth, placeholder, effQ };
  });

  const smoothFloor = minQ >= 2160 && isHardVideoProbe(first.probe?.video, first.stream) ? 1080 : minQ;
  const validSmoothSameOrHigher = evals.filter((e) =>
    e.smooth && !isDisqualifiedCopy(e.stream, opts.title) && (smoothFloor <= 0 || e.effQ >= smoothFloor));
  if (validSmoothSameOrHigher.length) {
    validSmoothSameOrHigher.sort((a, b) => {
      const cacheDiff = Number(isRdCached(b.stream)) - Number(isRdCached(a.stream));
      if (cacheDiff) return cacheDiff;
      if (minQ > 0) {
        const sameDiff = Number(b.effQ === minQ) - Number(a.effQ === minQ);
        if (sameDiff) return sameDiff;
      }
      const audioDiff = Number(!b.playable?.needAudioRemux) - Number(!a.playable?.needAudioRemux);
      if (audioDiff) return audioDiff;
      return a.idx - b.idx;
    });
    const win = validSmoothSameOrHigher[0];
    return { stream: win.stream, probe: win.probe, playable: win.playable, smooth: true };
  }

  const firstEval = evals[0];
  if (firstEval.playable?.ok && !firstEval.placeholder && !isDisqualifiedCopy(firstEval.stream, opts.title)) {
    return { stream: firstEval.stream, probe: firstEval.probe, playable: firstEval.playable, smooth: firstEval.smooth };
  }

  // First candidate wasn't playable: pick the best playable alternative (preferring smooth H.264 8-bit).
  const playableAlts = evals.filter((e) => e.playable?.ok && !e.placeholder && !isDisqualifiedCopy(e.stream, opts.title));
  if (playableAlts.length) {
    playableAlts.sort((a, b) => {
      const smoothDiff = Number(b.smooth) - Number(a.smooth);
      if (smoothDiff) return smoothDiff;
      const cacheDiff = Number(isRdCached(b.stream)) - Number(isRdCached(a.stream));
      if (cacheDiff) return cacheDiff;
      const resDiff = b.effQ - a.effQ;
      if (resDiff) return resDiff;
      return a.idx - b.idx;
    });
    const win = playableAlts[0];
    return { stream: win.stream, probe: win.probe, playable: win.playable, smooth: win.smooth };
  }

  if (firstEval.placeholder || firstEval.playable?.ok === false) {
    const unprobed = evals.find((e) => !e.probe && !e.placeholder && !isDisqualifiedCopy(e.stream, opts.title));
    if (unprobed) {
      return { stream: unprobed.stream, probe: unprobed.probe, playable: unprobed.playable, smooth: unprobed.smooth };
    }
  }

  return { stream: firstEval.stream, probe: firstEval.probe, playable: firstEval.playable, smooth: firstEval.smooth };
}

/**
 * On detected stutter (frame drops) or before transcoding: finds the next good H.264 copy
 * at the same or higher resolution (RD-cached preferred, never degrading resolution or picking CAM/foreign/HEVC).
 */
export function nextSmoothSource(
  current: StreamInfo,
  ranked: StreamInfo[],
  failedUrls: string[],
  bad: string[],
  opts?: {
    knownProbes?: Map<string, ProbeLike>;
    judgeOpts?: JudgeProbeOpts;
    allowUncachedRd?: boolean;
    title?: string;
  },
): StreamInfo | null {
  const curKey = streamKey(current);
  const minQ = current.quality || 0;
  const smoothFloor = minQ >= 2160 && isHardVideoProbe(opts?.knownProbes?.get(current.url || '')?.video, current) ? 1080 : minQ;
  const curCached = isRdCached(current);
  const sameAudio = (s: StreamInfo) => s.audioLangs.join() === current.audioLangs.join();

  const pool = ranked.filter((s) => {
    if (!s.url || s.isHls || s.url === current.url || failedUrls.includes(s.url)) return false;
    const k = streamKey(s);
    if (k === curKey || bad.includes(k)) return false;
    if (isDebridPlaceholderUrl(s.url) || isKnownNotCachedRd(s) || isDisqualifiedCopy(s, opts?.title)) return false;
    if (!opts?.allowUncachedRd && curCached && isUncachedRd(s)) return false;

    const probed = opts?.knownProbes?.get(s.url);
    if (probed) {
      if (probed.placeholder) return false;
      if (opts?.judgeOpts && judgeProbe(probed, opts.judgeOpts) !== null) return false;
      if (isHardVideoProbe(probed.video, s)) return false;
      const effQ = videoResolutionQuality(probed.video?.width, probed.video?.height) || s.quality || 0;
      if (smoothFloor >= 720 && effQ > 0 && effQ < smoothFloor) return false;
      return true;
    }

    if (isLikelyHardVideo(s)) return false;
    if (smoothFloor >= 720 && s.quality > 0 && s.quality < smoothFloor) return false;
    return true;
  });

  if (!pool.length) return null;

  const score = (s: StreamInfo, idx: number): number => {
    const probed = s.url ? opts?.knownProbes?.get(s.url) : undefined;
    const effQ = (probed ? videoResolutionQuality(probed.video?.width, probed.video?.height) : 0) || s.quality || 0;
    let pts = 0;
    if (isRdCached(s)) pts += 4000;
    else if (isUncachedRd(s)) pts -= 3000;
    if (probed && isSmoothH264Probe(probed.video)) pts += 2500;
    else if (s.codec === 'H.264') pts += 1500;
    if (minQ > 0 && effQ === minQ) pts += 800;
    else if (minQ > 0 && effQ > minQ) pts += 400;
    if (sameAudio(s)) pts += 200;
    return pts - idx;
  };

  return pool
    .map((s, idx) => ({ s, pts: score(s, idx) }))
    .sort((a, b) => b.pts - a.pts)[0]?.s || null;
}

// ---------- remux clock & subtitle real-film-time mapping ----------

export interface RemuxClock {
  active: boolean;
  requestedStart: number;
  shift: number;
  needsSettle: boolean;
  pending: number | null;
}

export function directClock(pending: number | null = null): RemuxClock {
  return { active: false, requestedStart: 0, shift: 0, needsSettle: false, pending };
}

/** Starts a remux clock at requestedStart (clamped to film duration, integer seconds matching /api/remux?t=). */
export function beginRemuxClock(requestedStart: number, duration = 0): RemuxClock {
  const safe = Number.isFinite(requestedStart) ? requestedStart : 0;
  const clamped = Math.max(0, duration > 0 ? Math.min(Math.max(0, duration - 0.1), safe) : safe);
  const start = Math.floor(clamped);
  return { active: true, requestedStart: start, shift: start, needsSettle: true, pending: start };
}

/**
 * Normalizes the fragmented MP4's first buffered timestamp (origin = el.buffered.start(0)) exactly once
 * so that realFilmTime(origin) === requestedStart for both the player HUD and subtitle cues.
 * (Checked live 2026-12-05: buffered starts where the transcoded audio starts, i.e. at the requested
 * time, even when the copied video begins at an earlier keyframe; -copyts does not keep source times.)
 */
export function settleRemuxClock(
  clock: RemuxClock,
  bufferedStart: number,
  mediaCurrentTime: number,
): { clock: RemuxClock; seekMediaTo: number | null; settled: boolean } {
  if (!clock.active || !clock.needsSettle || !Number.isFinite(bufferedStart) || bufferedStart < 0) {
    return { clock, seekMediaTo: null, settled: false };
  }
  const next: RemuxClock = {
    active: true,
    requestedStart: clock.requestedStart,
    shift: clock.requestedStart - bufferedStart,
    needsSettle: false,
    pending: null,
  };
  const seekMediaTo = mediaCurrentTime < bufferedStart ? bufferedStart + 0.001 : null;
  return { clock: next, seekMediaTo, settled: true };
}

/** Real film timestamp in seconds (identical clock for timeline, progress saving and subtitles). */
export function realFilmTime(mediaTime: number, clock: Pick<RemuxClock, 'shift' | 'pending'>, duration = 0): number {
  const raw = clock.pending !== null
    ? clock.pending
    : clock.shift + (Number.isFinite(mediaTime) ? mediaTime : 0);
  return Math.max(0, duration > 0 ? Math.min(duration, raw) : raw);
}

/** Subtitle cue lookup time given the active remux/direct clock and user manual sync offset. */
export function subtitleCueTime(
  mediaTime: number,
  clock: Pick<RemuxClock, 'shift' | 'pending'>,
  userOffset = 0,
  duration = 0,
): number {
  const off = Number.isFinite(userOffset) ? userOffset : 0;
  return realFilmTime(mediaTime, clock, duration) - off;
}

// ---------- release-matched subtitles & per-release sync offset ----------

const NON_GROUP_TOKENS = new Set([
  'dl', 'rip', 'ray', 'hd', 'sd', 'uhd', 'fhd', 'hdr', 'hdr10', 'sdr', 'dv', 'ma', 'es', 'x', 'hq', 'cam', 'ts', 'tc',
  '264', '265', 'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'av1', 'bit', '10bit', '8bit', 'aac', 'ac3', 'eac3',
  'dd', 'ddp', 'dts', 'truehd', 'atmos', 'flac', 'opus', 'mp3', '5', '1', '2', '0', '7', 'web', 'bluray', 'bdrip',
  'brrip', 'webrip', 'webdl', 'remux', 'hdtv', 'dvdrip', 'hdrip', 'proper', 'repack', 'internal', 'readnfo', 'dual',
  'multi', 'sub', 'subs', 'esub', 'esubs', 'dub', 'dubbed', 'heb', 'eng', 'he', 'en', 'jpn', 'ja', 'srt', 'vtt', 'ass',
  'mkv', 'mp4', 'avi', 'mov', 'webm', 'fps', 'pal', 'ntsc', 'cut', 'edition', 'extended', 'unrated', 'theatrical',
  'remastered', 'imax', 'uncut', 'complete', 'season', 'episode', 'part',
]);

/** Best release filename string for a stream (prefers behaviorHints.filename, else first release line of title). */
export function releaseFilename(stream?: Pick<StreamInfo, 'filename' | 'title'> | null): string {
  if (!stream) return '';
  const clean = (raw: string) => raw
    .replace(/^\[RD[^\]]*\]\s*/i, '')
    .replace(/^\s*⚡\s*/, '')
    .trim();
  if (stream.filename && stream.filename.trim()) return clean(stream.filename);
  const lines = (stream.title || '').split(/\r?\n/).map(clean).filter(Boolean);
  const firstLine = lines.find((l) => !/^[👤👥💾⚙️🌐🔊🎬]/.test(l));
  return firstLine || '';
}

/** Stable release identity for scoping per-release manual subtitle sync offsets (never contains URLs/tokens). */
export function streamReleaseId(stream?: Pick<StreamInfo, 'infoHash' | 'filename' | 'sizeBytes' | 'url' | 'title'> | null): string {
  if (!stream) return '';
  const rel = releaseFilename(stream).toLowerCase();
  if (rel.length >= 6) return 'rel:' + rel;
  return streamKey(stream);
}

export interface ReleaseMeta {
  tokens: Set<string>;
  group?: string;
  source?: 'bluray' | 'web' | 'hdtv' | 'dvd' | 'hdrip';
  edition?: string;
  fps?: number;
  quality: number;
}

function parseFpsFromText(text: string): number | undefined {
  const m = /(?:^|[^0-9])(23[.,]976|23[.,]98|23976|24(?:[.,]000?)?|25(?:[.,]000?)?|29[.,]97|2997|30(?:[.,]000?)?)\s*fps\b/i.exec(text)
    || /\b(23[.,]976|23[.,]98|29[.,]97)\b/.exec(text);
  if (m) {
    const raw = m[1].replace(',', '.');
    if (raw === '23976' || raw === '23.98') return 23.976;
    if (raw === '2997') return 29.97;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 10 && n < 120) return n;
  }
  if (/\bpal\b/i.test(text)) return 25;
  if (/\bntsc\b/i.test(text)) return 23.976;
  return undefined;
}

function parseSourceFamily(text: string): ReleaseMeta['source'] {
  if (/\b(blu-?ray|bd-?rip|br-?rip|bd-?remux|remux|bdmv|uhd)\b/i.test(text)) return 'bluray';
  if (/\b(web[\s._-]?(dl|rip)|webdl|webrip|amzn|nf|netflix|dsnp|hmax|atvp|hulu|pcok|itunes)\b/i.test(text)) return 'web';
  if (/\b(hdtv|pdtv|dsr)\b/i.test(text)) return 'hdtv';
  if (/\b(dvd-?rip|dvdscr|dvd)\b/i.test(text)) return 'dvd';
  if (/\b(hd-?rip)\b/i.test(text)) return 'hdrip';
  return undefined;
}

function parseEdition(text: string): string | undefined {
  if (/\bextended\b/i.test(text)) return 'extended';
  if (/\bdirector'?s?[\s._-]?cut\b|\b\(?dc\)?\b/i.test(text) && !/\bdc[\s._-]?comics\b/i.test(text)) return 'directors';
  if (/\bunrated\b/i.test(text)) return 'unrated';
  if (/\bremaster(ed)?\b/i.test(text)) return 'remastered';
  if (/\bimax\b/i.test(text)) return 'imax';
  if (/\buncut\b/i.test(text)) return 'uncut';
  if (/\bfinal[\s._-]?cut\b/i.test(text)) return 'final';
  if (/\bopen[\s._-]?matte\b/i.test(text)) return 'openmatte';
  if (/\btheatrical\b/i.test(text)) return 'theatrical';
  return undefined;
}

function normalizeGroup(raw: string): string | undefined {
  const g = raw.toLowerCase().trim();
  if (!g || g.length < 2 || g.length > 20 || /^\d+$/.test(g)) return undefined;
  if (/^yts(?:\.[a-z]+)?$|^yify$/i.test(g)) return 'yts';
  if (NON_GROUP_TOKENS.has(g)) return undefined;
  return g;
}

function parseReleaseGroup(name: string): string | undefined {
  let s = name.trim()
    .replace(/^(?:wizdom|ktuvit|opensubtitles)\s*[·:\-]\s*/i, '')
    .replace(/^\[(?:rd[^\]]*|ktuvit|wizdom)\]\s*/i, '')
    .replace(/\.(?:mkv|mp4|m4v|avi|mov|webm|srt|vtt|ass|ssa|sub)$/i, '')
    .replace(/[._\s-]+(?:heb|hebrew|eng|english|he|en|sdh|hi|cc)$/i, '')
    .replace(/\s*\[[0-9a-f]{8}\]\s*$/i, '')
    .trim();

  // Leading anime group tag: [SubsPlease] Title - 01
  const lead = /^\[([a-z0-9][a-z0-9._-]{1,19})\]/i.exec(s);
  if (lead) {
    const g = normalizeGroup(lead[1]);
    if (g) return g;
  }
  // Trailing bracketed group: -[YTS.MX] or [YTS.LT] or (YIFY)
  const tailBr = /(?:-|[\s._])[\[(]([a-z0-9][a-z0-9._]{1,18})[\])]$/i.exec(s);
  if (tailBr) {
    const g = normalizeGroup(tailBr[1]);
    if (g) return g;
  }
  // Standard scene hyphenated group: ...x264-SPARKS
  const tailDash = /-([a-z0-9]{2,18})(?:\.[a-z]{2,4})?$/i.exec(s);
  if (tailDash) {
    const g = normalizeGroup(tailDash[1]);
    if (g) return g;
  }
  return undefined;
}

export function parseReleaseMeta(text: string, probedFps?: number): ReleaseMeta {
  const stripped = text
    .replace(/^(?:wizdom|ktuvit|opensubtitles)\s*[·:\-]\s*/i, '')
    .replace(/\.(?:mkv|mp4|m4v|avi|mov|webm|srt|vtt|ass|ssa|sub)$/i, '');
  const tokens = new Set(
    stripped
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((x) => x.length > 1 && !/^(19|20)\d\d$/.test(x)),
  );
  return {
    tokens,
    group: parseReleaseGroup(text),
    source: parseSourceFamily(stripped),
    edition: parseEdition(stripped),
    fps: probedFps && Number.isFinite(probedFps) && probedFps > 0 ? probedFps : parseFpsFromText(stripped),
    quality: parseQuality(stripped).quality,
  };
}

function tokenJaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((x) => { if (b.has(x)) inter++; });
  return inter / (a.size + b.size - inter);
}

/**
 * Scores an online subtitle track against the currently playing release using
 * hash-sync, release group, source family (BluRay vs WEB-DL), edition, FPS, resolution and filename token overlap.
 */
export function scoreSubtitleForRelease(
  track: SubtitleTrack,
  ctx: { releaseName?: string; fps?: number; quality?: number },
): number {
  if (track.embedded || track.id === 'local') return track.score;
  const relName = (ctx.releaseName || '').trim();
  if (!relName && !ctx.fps) return track.score;
  const base = track.synced ? 120 : 0;

  const rel = parseReleaseMeta(relName, ctx.fps);
  const sub = parseReleaseMeta(track.label || '');
  let score = base;

  if (rel.group && sub.group && rel.group === sub.group) score += 55;
  if (rel.source && sub.source) {
    if (rel.source === sub.source) score += 25;
    else score -= 15;
  }
  if (rel.edition || sub.edition) {
    if (rel.edition && sub.edition && rel.edition === sub.edition) score += 35;
    else if (rel.edition !== sub.edition && (rel.edition !== 'theatrical' || sub.edition)) score -= 40;
  }
  if (rel.fps && sub.fps) {
    const diff = Math.abs(rel.fps - sub.fps);
    if (diff <= 0.05) score += 30;
    else if (diff > 0.15) score -= 45;
  }
  if (rel.tokens.size && sub.tokens.size) {
    score += tokenJaccard(rel.tokens, sub.tokens) * 45;
  }
  const targetQ = ctx.quality || rel.quality;
  if (targetQ > 0 && sub.quality > 0 && targetQ === sub.quality) score += 6;
  if (/\b(cam|hdcam|telesync|ts)\b/i.test(track.label || '') && !/\b(cam|hdcam|telesync|ts)\b/i.test(relName)) {
    score -= 40;
  }
  return Math.round(score * 100) / 100;
}

export function scoreSubtitlesForRelease(
  tracks: SubtitleTrack[],
  ctx: { releaseName?: string; fps?: number; quality?: number },
): SubtitleTrack[] {
  return tracks
    .map((t) => (t.embedded || t.id === 'local' ? t : { ...t, score: scoreSubtitleForRelease(t, ctx) }))
    .sort((a, b) => Number(b.synced) - Number(a.synced) || b.score - a.score);
}

/**
 * Detects a clear duration/cut/FPS mismatch between an unsynced subtitle file and the video duration
 * (e.g. Extended-cut or 23.976fps cues running well past a Theatrical/25fps video, or stopping far too early).
 */
export function hasCueDurationMismatch(cues: Pick<Cue, 's' | 'e'>[], videoDurationSec?: number): boolean {
  if (!videoDurationSec || !Number.isFinite(videoDurationSec) || videoDurationSec <= 600) return false;
  if (cues.length < 20) return false;
  let lastEnd = 0;
  for (const c of cues) if (c.e > lastEnd) lastEnd = c.e;
  if (lastEnd > videoDurationSec * 1.035 + 30) return true;
  if (lastEnd < videoDurationSec * 0.72) return true;
  return false;
}

export function syncStorageKey(videoId: string): string {
  return 'ac-sync-' + videoId;
}

export const SYNC_RELEASE_META_KEY = 'ac-subsync-rel';

interface StoredSyncEntry {
  release?: string;
  offset?: number;
  byRelease?: Record<string, number>;
  at?: number;
}

/**
 * Reads the user's saved manual subtitle sync offset from 'ac-sync-<videoId>' paired with
 * per-release metadata ('ac-subsync-rel'). Keeps the offset ONLY for the exact same release;
 * returns 0 for any different or unverified release. Also tolerates JSON stored directly in raw.
 */
export function readSyncOffset(
  raw: string | null | undefined,
  releaseId?: string,
  metaRaw?: string | null,
  videoId?: string,
): number {
  const numFromRaw = (s: string | null | undefined): number | null => {
    if (!s) return null;
    const t = s.trim();
    if (!t || t.startsWith('{')) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  // Check companion release-meta map first when provided.
  let entry: StoredSyncEntry | null = null;
  if (metaRaw && videoId) {
    try {
      const map = JSON.parse(metaRaw) as Record<string, StoredSyncEntry>;
      if (map && typeof map === 'object' && map[videoId]) entry = map[videoId];
    } catch { /* ignore */ }
  }
  if (!entry && raw && raw.trim().startsWith('{')) {
    try {
      entry = JSON.parse(raw.trim()) as StoredSyncEntry;
    } catch { /* ignore */ }
  }

  if (entry) {
    if (!releaseId) return 0;
    const rawNum = numFromRaw(raw);
    if (entry.release === releaseId) {
      if (rawNum !== null) return rawNum;
      if (typeof entry.offset === 'number' && Number.isFinite(entry.offset)) return entry.offset;
    }
    const fromMap = entry.byRelease?.[releaseId];
    if (typeof fromMap === 'number' && Number.isFinite(fromMap)) return fromMap;
    return 0;
  }

  // Untagged plain numeric string: only apply when release scoping isn't applicable (no releaseId).
  if (!releaseId) return numFromRaw(raw) ?? 0;
  return 0;
}

/**
 * Produces both the plain numeric value for 'ac-sync-<videoId>' (compatible with accountSync)
 * and the updated per-release metadata JSON for 'ac-subsync-rel'.
 */
export function writeSyncOffset(
  prevMetaRaw: string | null | undefined,
  videoId: string,
  releaseId: string,
  offset: number,
): { value: string; metaRaw: string } {
  const clean = Number.isFinite(offset) ? Math.round(offset * 100) / 100 : 0;
  let all: Record<string, StoredSyncEntry> = {};
  if (prevMetaRaw) {
    try {
      const parsed = JSON.parse(prevMetaRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed;
    } catch { /* ignore */ }
  }
  const prev = all[videoId];
  const byRelease: Record<string, number> = {};
  if (prev?.byRelease && typeof prev.byRelease === 'object') {
    for (const [k, v] of Object.entries(prev.byRelease)) {
      if (typeof v === 'number' && Number.isFinite(v)) byRelease[k] = v;
    }
  } else if (prev?.release && typeof prev.offset === 'number' && Number.isFinite(prev.offset)) {
    byRelease[prev.release] = prev.offset;
  }
  if (releaseId) {
    if (clean === 0) delete byRelease[releaseId];
    else byRelease[releaseId] = clean;
    const keys = Object.keys(byRelease);
    for (const old of keys.slice(0, Math.max(0, keys.length - 12))) delete byRelease[old];
  }
  all[videoId] = { release: releaseId, offset: clean, byRelease, at: Date.now() };
  const vids = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
  for (const oldVid of vids.slice(200)) delete all[oldVid];
  return { value: String(clean), metaRaw: JSON.stringify(all) };
}
