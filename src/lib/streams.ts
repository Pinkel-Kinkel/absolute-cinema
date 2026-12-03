// Reads what a stream addon says about a stream (quality, size, audio language) from its text.
import type { StreamInfo } from '../types';

const FLAGS: Record<string, string> = {
  '🇬🇧': 'en', '🇺🇸': 'en', '🇯🇵': 'ja', '🇮🇱': 'he', '🇮🇹': 'it', '🇪🇸': 'es', '🇲🇽': 'es', '🇫🇷': 'fr', '🇩🇪': 'de',
  '🇷🇺': 'ru', '🇮🇳': 'hi', '🇵🇹': 'pt', '🇧🇷': 'pt', '🇰🇷': 'ko', '🇨🇳': 'zh', '🇹🇼': 'zh', '🇹🇷': 'tr', '🇵🇱': 'pl',
  '🇺🇦': 'uk', '🇳🇱': 'nl', '🇸🇪': 'sv', '🇩🇰': 'da', '🇳🇴': 'no', '🇫🇮': 'fi', '🇬🇷': 'el', '🇭🇺': 'hu', '🇨🇿': 'cs',
  '🇷🇴': 'ro', '🇹🇭': 'th', '🇻🇳': 'vi', '🇮🇩': 'id', '🇦🇪': 'ar', '🇸🇦': 'ar', '🇮🇷': 'fa',
};

const WORDS: [RegExp, string][] = [
  [/\b(ita|italian|italiano)\b/i, 'it'],
  [/\b(latino|castellano|spanish|español|esp)\b/i, 'es'],
  [/\b(french|truefrench|vff|vfq|vf2|fra)\b/i, 'fr'],
  [/\b(german|deutsch|ger)\b/i, 'de'],
  [/\b(hindi)\b/i, 'hi'],
  [/\b(rus|russian)\b/i, 'ru'],
  [/\b(dublado|portuguese|pt-br)\b/i, 'pt'],
  [/\b(korean)\b/i, 'ko'],
  [/\b(japanese|jpn|jap)\b/i, 'ja'],
  [/\b(hebrew|heb)\b/i, 'he'],
  [/\b(polish|pl)\b/i, 'pl'],
  [/\b(turkish)\b/i, 'tr'],
  [/\b(ukr|ukrainian)\b/i, 'uk'],
];

export function parseQuality(text: string): { quality: number; label: string } {
  const t = text.toLowerCase();
  if (/2160p|\b4k\b|\buhd\b/.test(t)) return { quality: 2160, label: '4K' };
  if (/1440p|\b2k\b/.test(t)) return { quality: 1440, label: '1440p' };
  if (/1080p|1080i|\bfhd\b/.test(t)) return { quality: 1080, label: '1080p' };
  if (/720p|\bhd\b/.test(t)) return { quality: 720, label: '720p' };
  if (/576p|540p|480p|\bsd\b|dvdrip|\bcam\b|\bts\b/.test(t)) return { quality: 480, label: '480p' };
  return { quality: 0, label: '' };
}

/**
 * A copy filmed in a cinema, or taken from a pre-release screener, or with subtitles burnt into the picture:
 * such releases often still call themselves 1080p, so they are recognised by name and never picked first.
 */
export function isCamRip(text: string): boolean {
  return /\b(hd)?cam(rip)?\b|\bhq-?cam\b|\btele-?(sync|cine)\b|\b(hd)?ts(rip)?\b|\bhd-?tc\b|\btc\b|\b(dvd)?scr(eener)?\b|\bpdvd\b|\bhc\b|hard-?sub|korsub|cinema\s?city/i.test(text);
}

export function parseSize(text: string): { bytes?: number; label?: string } {
  const m = /(?:💾|size[:\s]*)?\s*(\d+(?:[.,]\d+)?)\s*(GB|GiB|MB|MiB)\b/i.exec(text);
  if (!m) return {};
  const n = parseFloat(m[1].replace(',', '.'));
  const gb = /^g/i.test(m[2]);
  return { bytes: n * (gb ? 1024 ** 3 : 1024 ** 2), label: `${n} ${gb ? 'GB' : 'MB'}` };
}

export function parseLangs(text: string): string[] {
  const langs = new Set<string>();
  for (const [flag, l] of Object.entries(FLAGS)) if (text.includes(flag)) langs.add(l);
  for (const [re, l] of WORDS) if (re.test(text)) langs.add(l);
  return [...langs];
}

export function parseStream(s: any, addonName: string, originalLang: string | undefined, isAnime: boolean): StreamInfo {
  const name = String(s.name || '');
  const title = String(s.title || s.description || '');
  const filename: string | undefined = s.behaviorHints?.filename;
  const text = `${name}\n${title}\n${filename || ''}`;
  const q = parseQuality(text);
  const size = parseSize(title);
  const langs = parseLangs(title + ' ' + (filename || ''));
  const dual = /dual[\s._-]?audio|\bdual\b/i.test(text);
  const multi = /\bmulti\b/i.test(text);
  const dubWord = /\bdub(bed)?\b|english dub|eng[\s._-]?dub/i.test(text);
  let audio: StreamInfo['audio'] = 'unknown';
  let audioLangs: string[] = [];
  if (isAnime) {
    if (dual || multi) { audio = 'dual'; audioLangs = ['ja', 'en']; }
    else if (dubWord || (langs.includes('en') && !langs.includes('ja'))) { audio = 'dub'; audioLangs = ['en']; }
    else { audio = 'original'; audioLangs = ['ja']; }
  } else {
    const orig = originalLang || 'en';
    const foreign = langs.filter((l) => l !== orig && l !== 'en');
    if (multi || dual) { audio = multi ? 'multi' : 'dual'; audioLangs = [orig, ...foreign]; }
    else if (foreign.length && !langs.includes(orig)) { audio = 'dub'; audioLangs = foreign; }
    else { audio = 'original'; audioLangs = [orig]; }
  }
  const seeders = /👤\s*(\d+)/.exec(title)?.[1];
  const hdr = /\b(DV|dolby[\s.]?vision)\b/i.test(text) ? 'DV' : /\bHDR10\+?\b|\bHDR\b/i.test(text) ? 'HDR' : undefined;
  const codec = /\b(x265|h\.?265|hevc)\b/i.test(text) ? 'HEVC' : /\b(av1)\b/i.test(text) ? 'AV1' : /\b(x264|h\.?264|avc)\b/i.test(text) ? 'H.264' : undefined;
  const url: string | undefined = s.url;
  return {
    addon: addonName,
    name: name.replace(/\n/g, ' ').trim(),
    title: title.trim(),
    url,
    externalUrl: s.externalUrl,
    infoHash: s.infoHash,
    quality: q.quality,
    qualityLabel: isCamRip(`${name} ${title} ${s.behaviorHints?.filename || ''}`) ? 'CAM' : q.label,
    sizeBytes: size.bytes,
    sizeLabel: size.label,
    audio,
    audioLangs,
    filename,
    hdr,
    codec,
    notWebReady: !!s.behaviorHints?.notWebReady,
    seeders: seeders ? Number(seeders) : undefined,
    isHls: !!url && /\.m3u8(\?|$)/i.test(url),
    headers: s.behaviorHints?.proxyHeaders?.request,
  };
}

export interface Prefer { audio?: 'ja' | 'en'; quality?: number; hasFfmpeg?: boolean }

const UNSUPPORTED_AUDIO_RE = /\b(e-?ac-?3|ec-?3|ddp\d*(?:\.\d)?|dd\+|dolby[\s._-]?digital[\s._-]?plus|ac-?3|dd5\.1|truehd|atmos|dts(?:[\s._-]?(?:hd|ma|x))?|mlp)\b/i;
const BROWSER_AUDIO_RE = /\b(aac|opus|mp3|vorbis|flac)\b/i;

/** Likely carries E-AC3 / AC3 / TrueHD / DTS audio that browsers cannot decode directly. */
export function likelyUnsupportedAudio(s: Pick<StreamInfo, 'name' | 'title' | 'filename'>): boolean {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  return UNSUPPORTED_AUDIO_RE.test(text) && !BROWSER_AUDIO_RE.test(text);
}

const UNDECODABLE_CODECS = new Set(['eac3', 'ec-3', 'ac3', 'truehd', 'dts', 'dca', 'mlp']);

/** True when an ffprobe audio codec name cannot be decoded natively by Chromium. */
export function isUndecodableCodec(codec?: string): boolean {
  if (!codec) return false;
  const c = codec.toLowerCase().trim();
  return UNDECODABLE_CODECS.has(c) || c.startsWith('dts') || c.startsWith('pcm_bluray');
}

export type TranscodeCodecFamily = 'hevc' | 'av1';

export interface VideoProbeInfo {
  codec?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  fps?: number;
}

export interface VideoDecodingConfig {
  type: 'file';
  video: {
    contentType: string;
    width: number;
    height: number;
    bitrate: number;
    framerate: number;
  };
}

export interface MediaDecodingInfoLike {
  supported: boolean;
  smooth?: boolean;
  powerEfficient?: boolean;
}

export type DecodingInfoFn = (config: VideoDecodingConfig) => Promise<MediaDecodingInfoLike>;

export interface VideoTranscodeInput {
  hasFfmpeg: boolean;
  hasH264Encoder?: boolean;
  isHls?: boolean;
  video?: VideoProbeInfo | null;
  stream?: Pick<StreamInfo, 'codec' | 'name' | 'title' | 'filename' | 'url' | 'quality'> | null;
  decodingInfo?: DecodingInfoFn | null;
}

const HEVC_NAME_RE = /(?:^|[^a-z0-9])(x265|h\.?265|hevc)(?:[^a-z0-9]|$)/i;
const AV1_NAME_RE = /(?:^|[^a-z0-9])(av1|av01)(?:[^a-z0-9]|$)/i;

/** Identifies whether a video stream is HEVC or AV1 (probed codec wins over filename hints). */
export function detectTranscodeCodec(
  video?: VideoProbeInfo | null,
  stream?: Pick<StreamInfo, 'codec' | 'name' | 'title' | 'filename' | 'url'> | null,
): TranscodeCodecFamily | null {
  if (video?.codec) {
    const c = video.codec.toLowerCase().trim();
    if (/^(hevc|h\.?265|x265|hev1|hvc1)$/.test(c)) return 'hevc';
    if (/^(av1|av01)$/.test(c)) return 'av1';
    return null;
  }
  if (!stream) return null;
  if (stream.codec === 'HEVC') return 'hevc';
  if (stream.codec === 'AV1') return 'av1';
  const text = `${stream.name || ''} ${stream.title || ''} ${stream.filename || ''} ${stream.url || ''}`;
  if (HEVC_NAME_RE.test(text)) return 'hevc';
  if (AV1_NAME_RE.test(text)) return 'av1';
  return null;
}

/** Builds the MediaCapabilities decodingInfo query for HEVC 10-bit or AV1 10-bit hardware decode check. */
export function buildDecodingConfig(
  family: TranscodeCodecFamily,
  video?: VideoProbeInfo | null,
  stream?: Pick<StreamInfo, 'quality'> | null,
): VideoDecodingConfig {
  const q = stream?.quality || 0;
  const width = video?.width && video.width > 0 ? Math.round(video.width) : q === 2160 ? 3840 : q === 720 ? 1280 : 1920;
  const height = video?.height && video.height > 0 ? Math.round(video.height) : q === 2160 ? 2160 : q === 720 ? 720 : 1080;
  const framerate = video?.fps && Number.isFinite(video.fps) && video.fps > 0 ? video.fps : 24;
  const bitrate = width >= 3000 ? 15_000_000 : 5_000_000;
  const contentType = family === 'av1'
    ? 'video/mp4; codecs="av01.0.08M.10"'
    : 'video/mp4; codecs="hvc1.2.4.L120.B0"';
  return {
    type: 'file',
    video: { contentType, width, height, bitrate, framerate },
  };
}

/**
 * Decides whether to play a non-HLS source through /api/remux?v=h264:
 * true when local ffmpeg can encode H.264, source is HEVC/AV1, and the engine lacks power-efficient HW decode.
 */
export async function shouldTranscodeVideoToH264(input: VideoTranscodeInput): Promise<boolean> {
  if (!input.hasFfmpeg || input.hasH264Encoder === false || input.isHls) return false;
  const family = detectTranscodeCodec(input.video, input.stream);
  if (!family) return false;
  const check = input.decodingInfo !== undefined
    ? input.decodingInfo
    : (typeof navigator !== 'undefined' && typeof navigator.mediaCapabilities?.decodingInfo === 'function'
      ? (cfg: VideoDecodingConfig) => navigator.mediaCapabilities.decodingInfo(cfg)
      : null);
  if (!check) return true;
  try {
    const info = await check(buildDecodingConfig(family, input.video, input.stream));
    return !(info?.supported && info?.powerEfficient === true);
  } catch {
    return true;
  }
}

/**
 * How healthy a source is: more peers is better, a bigger file is worse.
 * log2 makes peers count less and less: 33 peers and 4 GB loses to 30 peers and 2 GB,
 * but 300 peers and 4 GB beats 30 peers and 2 GB.
 */
export function health(s: StreamInfo) {
  const peers = s.seeders === undefined ? 150 : Math.log2(s.seeders + 1) * 60; // unknown: as if about 5 peers
  const gb = s.sizeBytes ? Math.min(60, s.sizeBytes / 1024 ** 3) : 3;
  return peers - gb * 25;
}

/** How close a quality is to the one wanted (1080p unless the viewer chose another). */
export function qualityFit(q: number, target = 1080) {
  if (!q) return 1300;
  if (q === target) return 2000;
  const steps = Math.abs(Math.log2(q / target)); // 720 vs 1080: 0.58, 2160 vs 1080: 1
  return (q < target ? 1800 : 1600) - steps * 600;
}

/** True when a stream is marked as cached on Real-Debrid ([RD⚡] or [RD+]). */
export function isRdCached(s: Pick<StreamInfo, 'name' | 'title'>): boolean {
  const txt = `${s.name} ${s.title}`;
  return txt.includes('[RD⚡]') || txt.includes('[RD+]');
}

const DEBRID_PLACEHOLDER_URL_RE = /\/videos\/[^?#]*(?:downloading|failed|denied|limit)/i;
const DEBRID_PLACEHOLDER_ERR_RE = /\/videos\/[^?#]*(?:failed|denied|limit)/i;

/** True when a URL points to a Torrentio / debrid static placeholder clip. */
export function isDebridPlaceholderUrl(url?: string | null): boolean {
  return !!url && DEBRID_PLACEHOLDER_URL_RE.test(url);
}

/** Classifies a debrid placeholder URL: 'downloading' (retryable) vs 'error' (failed/denied/limit). */
export function debridPlaceholderKind(url?: string | null): 'downloading' | 'error' | null {
  if (!url || !DEBRID_PLACEHOLDER_URL_RE.test(url)) return null;
  return DEBRID_PLACEHOLDER_ERR_RE.test(url) ? 'error' : 'downloading';
}

/**
 * Detects Torrentio/debrid placeholder clips (~30 s green "downloading" / failed / denied videos):
 * - final URL contains '/videos/' with downloading|failed|denied|limit, OR
 * - direct video duration < 120 s while the title's runtime / episode length > 10 min (600 s).
 */
export function isDebridPlaceholder(opts: {
  duration?: number;
  expectedRuntimeSec?: number;
  url?: string | null;
  isRemux?: boolean;
}): boolean {
  if (isDebridPlaceholderUrl(opts.url)) return true;
  if (opts.isRemux) return false;
  const dur = opts.duration;
  const exp = opts.expectedRuntimeSec;
  if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0 && dur < 120
    && typeof exp === 'number' && Number.isFinite(exp) && exp > 600) {
    return true;
  }
  return false;
}

/** Higher is a better first choice for the browser. */
export function streamScore(s: StreamInfo, prefer: Prefer = {}) {
  if (!s.url) return -1e9;
  let score = qualityFit(s.quality, prefer.quality || 1080);
  // a cinema-camera / screener / hard-subbed copy only plays when nothing proper exists
  if (s.qualityLabel === 'CAM') score -= 5000;
  // already cached on Real-Debrid: starts at once, where an uncached torrent may take minutes to fetch first
  if (isRdCached(s)) score += 900;
  // HEVC (x265), and 10-bit above all, plays with dropped frames in Chromium on many PCs: an H.264 copy of the
  // same quality goes first, HEVC stays for when there is nothing else
  const label = `${s.name} ${s.title} ${s.filename || ''}`;
  if (/\b(x265|hevc|h\.?265)\b/i.test(label)) score -= /10.?bit|hdr|main ?10/i.test(label) ? 450 : 300;
  // AV1 has no hardware decoding on most PCs, TVs and phones (a GTX 1060 included) and stutters or never starts;
  // MKV is only half supported by the browser engine: an H.264 MP4 of the same quality goes first
  if (/\bav1\b/i.test(label)) score -= 700;
  if (/\.mkv\b|\bmkv\b/i.test(label)) score -= 150;
  if (prefer.audio) {
    // anime: the language chosen for this series decides; when ffmpeg isn't available to pick an internal track,
    // an English-only dub beats dual-audio (whose default track 0 is usually Japanese).
    if (s.audioLangs.includes(prefer.audio)) score += 1000;
    if (s.audio === 'dual') {
      if (prefer.audio === 'en' && !prefer.hasFfmpeg) score -= 200;
      else score += 150;
    }
  } else {
    // everything else: the original soundtrack, never a dub
    if (s.audio === 'original' || s.audio === 'dual' || s.audio === 'multi') score += 800;
    if (s.audio === 'dub') score -= 800;
  }
  if (!prefer.hasFfmpeg && likelyUnsupportedAudio(s)) score -= 500;
  if (s.codec === 'HEVC' || s.codec === 'AV1') score -= 400; // often not playable in a browser
  if (s.hdr === 'DV') score -= 300;
  if (s.notWebReady) score -= 150;
  if (s.isHls) score += 60;
  if ((s as StreamInfo & { torrentId?: string }).torrentId) score += 3000; // built-in BitTorrent engine first
  if (/\.(mp4|m4v|webm)(\?|$)/i.test(s.url) || /\.(mp4|m4v|webm)$/i.test(s.filename || '')) score += 100;
  return score + health(s);
}

export function rankStreams(list: StreamInfo[], prefer: Prefer = {}) {
  return [...list].sort((a, b) => streamScore(b, prefer) - streamScore(a, prefer));
}

/** The next source to try after one failed or loaded too slowly: same quality and audio first. */
export function nextSource(current: StreamInfo, ranked: StreamInfo[], failed: string[], opts?: { preferCached?: boolean }) {
  const ok = ranked.filter((s) => s.url && s.url !== current.url && !failed.includes(s.url));
  const sameAudio = (s: StreamInfo) => s.audioLangs.join() === current.audioLangs.join();
  const pickFrom = (pool: StreamInfo[]) =>
    pool.find((s) => s.quality === current.quality && sameAudio(s))
    || pool.filter(sameAudio).sort((a, b) => Math.abs(a.quality - current.quality) - Math.abs(b.quality - current.quality))[0]
    || pool[0]
    || null;
  if (opts?.preferCached) {
    const cached = ok.filter(isRdCached);
    if (cached.length) return pickFrom(cached);
  }
  return pickFrom(ok);
}
