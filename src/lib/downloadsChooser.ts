// Pure offline download copy chooser (item 72a):
// Picks the lightest good copy playable on the device WITHOUT ffmpeg:
// - Passes CAM / extras / foreign hard-sub / cinema-window gate
// - Original or English audio, playable natively (AAC / AC3 / EAC3 / MP3 / Opus; rejects DTS / TrueHD-only)
// - Must be Real-Debrid cached (when requireRdCached is true, default)
// - Rejects implausibly small encodes (<300 MB/h at 1080p) and probe duration mismatches
// - Prefers 1080p (720p allowed when 1080p > ~2.5 GB/h or in 'saver' mode)
// - Prefers x265/HEVC on Android and H.264 on PC/WebView2; among equals picks the SMALLEST file.
// Zero DOM / Vite / Capacitor imports so Node unit tests run directly.
import type { Lang, StreamInfo } from '../types.ts';
import {
  hasProperSource,
  hasUnwantedAudio,
  inCinemaWindow,
  isDebridPlaceholderUrl,
  isKnownNotCachedRd,
  isRdCached,
} from './streams.ts';
import { qualityGateReason } from './qualityGate.ts';

export type DownloadPlatform = 'android' | 'pc';
export type DownloadQualityMode = 'standard' | 'saver';

export type CopyRejectReason =
  | 'no_source'
  | 'hls'
  | 'placeholder'
  | 'quality_gate'
  | 'cinema_window'
  | 'unwanted_audio'
  | 'unsupported_audio'
  | 'not_rd_cached'
  | 'too_small'
  | 'duration_mismatch';

export interface ChooseDownloadCopyOptions {
  platform: DownloadPlatform;
  qualityMode?: DownloadQualityMode;
  runtimeSec?: number;
  type?: 'movie' | 'series';
  title?: string;
  originalLang?: string;
  anime?: boolean;
  preferredAudio?: 'ja' | 'en';
  releaseDate?: string;
  now?: number;
  /** Optional map of stream url (or infoHash) -> probed duration in seconds. */
  probedDurations?: Record<string, number>;
  /** Default true per item 72a: offline download must be RD-cached. */
  requireRdCached?: boolean;
}

export interface RejectedCopy {
  stream: StreamInfo;
  reason: CopyRejectReason;
}

export interface DownloadCopyResult {
  chosen: StreamInfo | null;
  alternatives: StreamInfo[];
  rejected: RejectedCopy[];
}

const HEVC_RE = /(?:^|[^a-z0-9])(x265|h\.?265|hevc|hev1|hvc1)(?:[^a-z0-9]|$)/i;
const AV1_RE = /(?:^|[^a-z0-9])(av1|av01)(?:[^a-z0-9]|$)/i;
const H264_RE = /(?:^|[^a-z0-9])(x264|h\.?264|avc1?)(?:[^a-z0-9]|$)/i;
const TEN_BIT_RE = /(?:^|[^a-z0-9])(10[\s._-]?bit|hi10p?|main[\s._-]?10)(?:[^a-z0-9]|$)/i;

// DTS / TrueHD / MLP / PCM without a browser/device-safe fallback track cannot play without ffmpeg.
const DTS_TRUEHD_RE = /(?:^|[^a-z0-9])(dts(?:[\s._:-]?(?:hd|ma|x|es))*(?:[\s._-]*\d(?:\.\d)?)?|truehd(?:[\s._-]*\d(?:\.\d)?)?|mlp|l?pcm)(?=$|[^a-z0-9])/i;
// Playable natively on Android (MediaCodec/Exo/WebView) and PC without DTS/TrueHD decoding.
const NATIVE_PLAYABLE_AUDIO_RE = /(?:^|[^a-z0-9])(aac(?:[\s._-]*(?:2\.0|5\.1|lc|he))?|mp3|e-?ac-?3(?:[\s._-]*\d(?:\.\d)?)?|ec-?3|ddp(?:[\s._-]*\d(?:\.\d)?)?|dd\+(?:[\s._-]*\d(?:\.\d)?)?|dolby[\s._-]?digital(?:[\s._-]?plus)?|ac-?3(?:[\s._-]*\d(?:\.\d)?)?|dd[\s._-]?(?:5\.1|2\.0|7\.1)|opus)(?=$|[^a-z0-9])/i;
const PC_BROWSER_AUDIO_RE = /(?:^|[^a-z0-9])(aac(?:[\s._-]*(?:2\.0|5\.1|lc|he))?|mp3)(?=$|[^a-z0-9])/i;
const RD_HOST_RE = /^https?:\/\/[^/]*real-debrid\.com\//i;

const MAX_1080_GB_PER_HOUR = 2.5;
const MAX_720_GB_PER_HOUR = 2.0;
const SAVER_MAX_GB_PER_HOUR = 1.6;
const MIN_MB_PER_HOUR_4K = 800;
const MIN_MB_PER_HOUR_1080 = 300;
const MIN_MB_PER_HOUR_720 = 140;
const MIN_MB_PER_HOUR_SD = 70;

function streamText(s: Pick<StreamInfo, 'name' | 'title' | 'filename' | 'url'>): string {
  return `${s.name || ''}\n${s.title || ''}\n${s.filename || ''}`;
}

/** True when a stream's audio can play natively on the device without ffmpeg (no DTS/TrueHD-only). */
export function hasOfflinePlayableAudio(s: Pick<StreamInfo, 'name' | 'title' | 'filename' | 'url'>): boolean {
  const text = streamText(s);
  if (DTS_TRUEHD_RE.test(text) && !NATIVE_PLAYABLE_AUDIO_RE.test(text)) return false;
  return true;
}

/** True when the stream is confirmed cached on Real-Debrid (or is a resolved RD direct link). */
export function isOfflineRdCached(s: Pick<StreamInfo, 'name' | 'title' | 'url'>): boolean {
  if (isKnownNotCachedRd(s)) return false;
  if (isRdCached(s)) return true;
  if (s.url && RD_HOST_RE.test(s.url)) return true;
  return false;
}

/** True when the stream's audio language is original or English (rejects foreign-only dubs like Arabic/Hindi/Russian). */
export function hasAcceptableOfflineAudioLang(
  s: Pick<StreamInfo, 'audio' | 'audioLangs'>,
  opts: { originalLang?: string; anime?: boolean } = {},
): boolean {
  if (hasUnwantedAudio(s)) return false;
  if (s.audio === 'dub' && s.audioLangs.length > 0) {
    const orig = (opts.originalLang || (opts.anime ? 'ja' : 'en')).toLowerCase();
    const ok = s.audioLangs.some((l) => l === 'en' || l === orig || l === 'he');
    if (!ok) return false;
  }
  return true;
}

/** Returns expected duration in hours (defaults to 1.5h for movies, 0.75h for series episodes). */
export function effectiveRuntimeHours(runtimeSec?: number, type: 'movie' | 'series' = 'movie'): number {
  if (typeof runtimeSec === 'number' && Number.isFinite(runtimeSec) && runtimeSec >= 300) {
    return runtimeSec / 3600;
  }
  return type === 'series' ? 0.75 : 1.5;
}

/** True when a file's size/hour is implausibly small for its resolution (broken / ultra-starved encode). */
export function isImplausiblySmall(sizeBytes: number | undefined, quality: number, hours: number): boolean {
  if (!sizeBytes || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return false;
  const mbPerHour = sizeBytes / (1024 * 1024) / Math.max(0.25, hours);
  if (quality >= 2160) return mbPerHour < MIN_MB_PER_HOUR_4K;
  if (quality >= 1080) return mbPerHour < MIN_MB_PER_HOUR_1080;
  if (quality >= 720) return mbPerHour < MIN_MB_PER_HOUR_720;
  if (quality > 0) return mbPerHour < MIN_MB_PER_HOUR_SD;
  return mbPerHour < MIN_MB_PER_HOUR_SD;
}

/** True when probed duration disagrees with expected runtime by >25%. */
export function hasDurationMismatch(probedSec: number | undefined, runtimeSec: number | undefined): boolean {
  if (!probedSec || !Number.isFinite(probedSec) || probedSec <= 0) return false;
  if (!runtimeSec || !Number.isFinite(runtimeSec) || runtimeSec < 600) return false;
  return Math.abs(probedSec - runtimeSec) / runtimeSec > 0.25;
}

function detectCodecKind(s: StreamInfo): 'hevc' | 'h264' | 'av1' | 'unknown' {
  if (s.codec === 'HEVC') return 'hevc';
  if (s.codec === 'AV1') return 'av1';
  if (s.codec === 'H.264') return 'h264';
  const text = streamText(s);
  if (HEVC_RE.test(text)) return 'hevc';
  if (AV1_RE.test(text)) return 'av1';
  if (H264_RE.test(text)) return 'h264';
  return 'unknown';
}

function resolutionTier(s: StreamInfo, hours: number, mode: DownloadQualityMode): number {
  const q = s.quality || 0;
  const gbPerHour = s.sizeBytes ? (s.sizeBytes / 1024 ** 3) / Math.max(0.25, hours) : 1.5;

  if (mode === 'saver') {
    if (q === 720 && gbPerHour <= SAVER_MAX_GB_PER_HOUR) return 0;
    if (q === 1080 && gbPerHour <= SAVER_MAX_GB_PER_HOUR) return 1;
    if (q === 720) return 2;
    if (q === 480) return 3;
    if (q === 1080 && gbPerHour <= MAX_1080_GB_PER_HOUR) return 4;
    if (q === 1080) return 5;
    if (q === 1440) return 6;
    if (q >= 2160) return 7;
    return 6;
  }

  // Standard mode: 1080p preferred; 720p beats bloated 1080p (> ~2.5 GB/h); 4K last for flight storage.
  if (q === 1080 && gbPerHour <= MAX_1080_GB_PER_HOUR) return 0;
  if (q === 720 && gbPerHour <= MAX_720_GB_PER_HOUR) return 1;
  if (q === 1080) return 2;
  if (q === 720) return 3;
  if (q === 1440) return 4;
  if (q === 480) return 5;
  if (q >= 2160) return 6;
  return 5;
}

function codecRank(s: StreamInfo, platform: DownloadPlatform): number {
  const kind = detectCodecKind(s);
  const text = streamText(s);
  const tenBit = TEN_BIT_RE.test(text);
  if (platform === 'android') {
    // Android hardware-decodes HEVC 8/10-bit at half the bitrate/size.
    if (kind === 'hevc') return 0;
    if (kind === 'h264') return 1;
    if (kind === 'unknown') return 2;
    return 3; // AV1
  }
  // PC / WebView2 lacks HW HEVC decode -> prefer 8-bit H.264.
  if (kind === 'h264' && !tenBit && !s.hdr) return 0;
  if (kind === 'unknown' && !tenBit && !s.hdr) return 1;
  if (kind === 'h264') return 2;
  if (kind === 'hevc') return 3;
  return 4; // AV1
}

function audioLangRank(s: StreamInfo, opts: ChooseDownloadCopyOptions): number {
  if (opts.preferredAudio) {
    if (s.audioLangs.includes(opts.preferredAudio)) return 0;
    if (s.audio === 'dual' || s.audio === 'multi') return 0;
    return 1;
  }
  if (s.audio === 'original' || s.audio === 'dual' || s.audio === 'multi') return 0;
  if (s.audio === 'unknown') return 1;
  return 2; // English dub on a non-English title
}

function pcAudioBonusRank(s: StreamInfo, platform: DownloadPlatform): number {
  if (platform !== 'pc') return 0;
  return PC_BROWSER_AUDIO_RE.test(streamText(s)) ? 0 : 1;
}

function containerRank(s: StreamInfo): number {
  const name = `${s.filename || ''} ${s.url || ''}`;
  if (/\.(mp4|m4v|webm)(?:[?#]|$)/i.test(name)) return 0;
  return 1;
}

/**
 * Selects the best offline copy and returns all sorted eligible alternatives plus rejection reasons.
 */
export function chooseDownloadCopy(
  streams: readonly StreamInfo[],
  opts: ChooseDownloadCopyOptions,
): DownloadCopyResult {
  const mode: DownloadQualityMode = opts.qualityMode || 'standard';
  const requireRd = opts.requireRdCached !== false;
  const hours = effectiveRuntimeHours(opts.runtimeSec, opts.type || 'movie');
  const rejected: RejectedCopy[] = [];
  const eligible: StreamInfo[] = [];

  for (const s of streams) {
    if (!s.url && !s.infoHash) {
      rejected.push({ stream: s, reason: 'no_source' });
      continue;
    }
    if (s.isHls) {
      rejected.push({ stream: s, reason: 'hls' });
      continue;
    }
    if (isDebridPlaceholderUrl(s.url)) {
      rejected.push({ stream: s, reason: 'placeholder' });
      continue;
    }
    const label = streamText(s);
    if (qualityGateReason(s, opts.title || '', streams as StreamInfo[])) {
      rejected.push({ stream: s, reason: 'quality_gate' });
      continue;
    }
    if (inCinemaWindow(opts.releaseDate, opts.now) && !hasProperSource(label)) {
      rejected.push({ stream: s, reason: 'cinema_window' });
      continue;
    }
    if (!hasAcceptableOfflineAudioLang(s, { originalLang: opts.originalLang, anime: opts.anime })) {
      rejected.push({ stream: s, reason: 'unwanted_audio' });
      continue;
    }
    if (!hasOfflinePlayableAudio(s)) {
      rejected.push({ stream: s, reason: 'unsupported_audio' });
      continue;
    }
    if (requireRd && !isOfflineRdCached(s)) {
      rejected.push({ stream: s, reason: 'not_rd_cached' });
      continue;
    }
    if (isImplausiblySmall(s.sizeBytes, s.quality, hours)) {
      rejected.push({ stream: s, reason: 'too_small' });
      continue;
    }
    const probed = opts.probedDurations?.[s.url || ''] ?? (s.infoHash ? opts.probedDurations?.[s.infoHash] : undefined);
    if (hasDurationMismatch(probed, opts.runtimeSec)) {
      rejected.push({ stream: s, reason: 'duration_mismatch' });
      continue;
    }
    eligible.push(s);
  }

  eligible.sort((a, b) => {
    const rDiff = resolutionTier(a, hours, mode) - resolutionTier(b, hours, mode);
    if (rDiff !== 0) return rDiff;

    const aDiff = audioLangRank(a, opts) - audioLangRank(b, opts);
    if (aDiff !== 0) return aDiff;

    const cDiff = codecRank(a, opts.platform) - codecRank(b, opts.platform);
    if (cDiff !== 0) return cDiff;

    const sizeA = a.sizeBytes && a.sizeBytes > 0 ? a.sizeBytes : Number.MAX_SAFE_INTEGER;
    const sizeB = b.sizeBytes && b.sizeBytes > 0 ? b.sizeBytes : Number.MAX_SAFE_INTEGER;
    if (sizeA !== sizeB) return sizeA - sizeB;

    const pcAudDiff = pcAudioBonusRank(a, opts.platform) - pcAudioBonusRank(b, opts.platform);
    if (pcAudDiff !== 0) return pcAudDiff;

    return containerRank(a) - containerRank(b);
  });

  return {
    chosen: eligible[0] || null,
    alternatives: eligible,
    rejected,
  };
}

/** Human-readable byte size (e.g. '2.1 GB', '890 MB'). */
export function formatBytes(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (bytes >= gb) return `${(bytes / gb).toFixed(bytes >= 10 * gb ? 1 : 2).replace(/\.0+$/, '').replace(/(\.\d)0$/, '$1')} GB`;
  if (bytes >= mb) return `${Math.round(bytes / mb)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const AUDIO_LABELS: Record<Lang, Record<string, string>> = {
  he: { en: 'אנגלית', ja: 'יפנית', he: 'עברית', es: 'ספרדית', fr: 'צרפתית', de: 'גרמנית', ko: 'קוריאנית', it: 'איטלקית', dual: 'שמע כפול', multi: 'רב-לשוני' },
  en: { en: 'English', ja: 'Japanese', he: 'Hebrew', es: 'Spanish', fr: 'French', de: 'German', ko: 'Korean', it: 'Italian', dual: 'Dual audio', multi: 'Multi' },
};

/** Formats pre-download summary like '1080p · 2.1 GB · אנגלית'. */
export function formatCopySummary(s: StreamInfo, lang: Lang): string {
  const parts: string[] = [];
  if (s.qualityLabel) parts.push(s.qualityLabel);
  else if (s.quality) parts.push(s.quality >= 2160 ? '4K' : `${s.quality}p`);

  if (s.sizeBytes && s.sizeBytes > 0) parts.push(formatBytes(s.sizeBytes));
  else if (s.sizeLabel) parts.push(s.sizeLabel);

  const dict = AUDIO_LABELS[lang];
  if (s.audio === 'dual') parts.push(dict.dual);
  else if (s.audio === 'multi') parts.push(dict.multi);
  else if (s.audioLangs.length) {
    const first = s.audioLangs[0];
    parts.push(dict[first] || first.toUpperCase());
  }

  return parts.join(' · ');
}
