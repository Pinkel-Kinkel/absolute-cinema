// Reads what a stream addon says about a stream (quality, size, audio language) from its text.
import { isTizenApp } from './tizen.ts';
import type { StreamInfo } from '../types';

const FLAGS: Record<string, string> = {
  '🇬🇧': 'en', '🇺🇸': 'en', '🇯🇵': 'ja', '🇮🇱': 'he', '🇮🇹': 'it', '🇪🇸': 'es', '🇲🇽': 'es', '🇫🇷': 'fr', '🇩🇪': 'de',
  '🇷🇺': 'ru', '🇮🇳': 'hi', '🇵🇹': 'pt', '🇧🇷': 'pt', '🇰🇷': 'ko', '🇨🇳': 'zh', '🇹🇼': 'zh', '🇹🇷': 'tr', '🇵🇱': 'pl',
  '🇺🇦': 'uk', '🇳🇱': 'nl', '🇸🇪': 'sv', '🇩🇰': 'da', '🇳🇴': 'no', '🇫🇮': 'fi', '🇬🇷': 'el', '🇭🇺': 'hu', '🇨🇿': 'cs',
  '🇷🇴': 'ro', '🇹🇭': 'th', '🇻🇳': 'vi', '🇮🇩': 'id', '🇦🇪': 'ar', '🇸🇦': 'ar', '🇮🇷': 'fa',
  '🇪🇬': 'ar', '🇲🇦': 'ar', '🇩🇿': 'ar', '🇹🇳': 'ar', '🇮🇶': 'ar', '🇯🇴': 'ar', '🇱🇧': 'ar', '🇸🇾': 'ar', '🇰🇼': 'ar',
  '🇶🇦': 'ar', '🇦🇷': 'es', '🇨🇴': 'es', '🇨🇱': 'es', '🇵🇪': 'es', '🇻🇪': 'es', '🇭🇰': 'zh', '🇵🇭': 'tl', '🇲🇾': 'ms',
  '🇵🇰': 'ur', '🇧🇩': 'bn', '🇧🇬': 'bg', '🇷🇸': 'sr', '🇭🇷': 'hr', '🇸🇰': 'sk', '🇦🇺': 'en', '🇳🇿': 'en', '🇮🇪': 'en',
};

const WORDS: [RegExp, string][] = [
  [/\b(ita|italian|italiano)\b/i, 'it'],
  [/\b(latino|castellano|spanish|español|esp|spa|lat)\b/i, 'es'],
  [/\b(arabic|arab|ara|arabe)\b/i, 'ar'],
  [/\b(hin|tamil|telugu|malayalam|kannada|bengali|punjabi|marathi)\b/i, 'hi'],
  [/\b(persian|farsi)\b/i, 'fa'],
  [/\b(chinese|mandarin|cantonese)\b/i, 'zh'],
  [/\b(thai)\b/i, 'th'],
  [/\b(vietnamese|viet)\b/i, 'vi'],
  [/\b(indonesian|indo)\b/i, 'id'],
  [/\b(french|truefrench|vff|vfq|vf2|fra)\b/i, 'fr'],
  [/\b(german|deutsch|ger)\b/i, 'de'],
  [/\b(hindi)\b/i, 'hi'],
  [/\b(rus|russian)\b/i, 'ru'],
  [/\b(dublado|portuguese|pt-br)\b/i, 'pt'],
  [/\b(korean|kor)\b/i, 'ko'],
  [/\b(japanese|jpn|jap)\b/i, 'ja'],
  [/\b(hebrew|heb)\b/i, 'he'],
  [/\b(polish|pl)\b/i, 'pl'],
  [/\b(turkish|türkçe|dublaj)\b/i, 'tr'],
  [/\b(ukr|ukrainian)\b/i, 'uk'],
];

export function parseQuality(text: string): { quality: number; label: string } {
  const t = text.toLowerCase();
  if (/2160p|3840x2160|\b4k\b|\buhd\b/.test(t)) return { quality: 2160, label: '4K' };
  if (/1440p|2560x1440|\b2k\b/.test(t)) return { quality: 1440, label: '1440p' };
  if (/1080p|1080i|1920x1080|\bfhd\b/.test(t)) return { quality: 1080, label: '1080p' };
  if (/720p|1280x720|\bhd\b/.test(t)) return { quality: 720, label: '720p' };
  if (/576p|540p|480p|\bsd\b|dvdrip|\bcam\b|\bts\b/.test(t)) return { quality: 480, label: '480p' };
  return { quality: 0, label: '' };
}

/** Strips a leading occurrence of the title's own name from release lines so titles like 'Cam (2018)' aren't flagged as CAM. */
function stripOwnTitlePrefix(text: string, title: string): string {
  const tokens = title.trim().split(/[\s._:'"-]+/).filter(Boolean);
  if (!tokens.length) return text;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pat = tokens.map(esc).join('[\\s._:\'"-]+');
  const lineRe = new RegExp(`^((?:\\[[^\\]]*\\]\\s*|⚡\\s*)*)${pat}(?=$|[\\s._:(\\[-]+(?:\\d{4}|s\\d{1,2}|\\d{3,4}p|[hx]\\.?26[45]|web|blu|hd|dvd|cam|ts|tc|scr|mkv|mp4|avi|mov|m4v|$))`, 'i');
  return text.split(/\r?\n/).map((line) => line.replace(lineRe, '$1 ')).join('\n');
}

const HARDSUB_RE = /(?<![a-z0-9])hc(?:[\s._-]?rip)?(?![a-z0-9])|hard[\s._-]?sub(?:bed|s|titles?)?|hard[\s._-]?coded|kor[\s._-]?sub(?:bed|s)?/i;

/** Hardcoded/burnt-in subtitles (HC, HardSub, Hardcoded, KorSub). */
export function isHardCodedSub(text: string): boolean {
  return HARDSUB_RE.test(text);
}

const CAM_TAG_RE = /(?<![a-z0-9])(hd|hq|web)?[\s._-]?cam([\s._-]?rip)?(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])(hd|hq)?[\s._-]?tele[\s._-]?(sync|cine)(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])(hd|hq)?[\s._-]?ts([\s._-]?rip)?(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])(hd|hq)?[\s._-]?tc([\s._-]?rip)?(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])(dvd|bd|web|hd)?scr(eener|rip)?(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])p(re)?[\s._-]?dvd([\s._-]?rip)?(?:v\d+)?(?![a-z0-9])|(?<![a-z0-9])new[\s._-]?source(?![a-z0-9])|(?<![a-z0-9])s[\s._-]+print(?![a-z0-9])|(?<![a-z0-9])work[\s._-]?print(?![a-z0-9])|(?<![a-z0-9])(?:line|mic)[\s._-]+(?:audio|dub(?:bed)?|rip|in|hd|ts|tc|cam)(?![a-z0-9])|(?<![a-z0-9])(?:hq|clean|hd)[\s._-]+(?:line|mic)(?![a-z0-9])|(?<![a-z0-9])(?:hd)?(?:cam|ts|tc)[\s._-]+(?:line|mic)(?![a-z0-9])|(?<![a-z0-9])r5([\s._-]?(line|rip))?(?:v\d+)?(?![a-z0-9])|cinema[\s._-]?city/i;

/**
 * A copy filmed in a cinema, or taken from a pre-release screener, or with subtitles burnt into the picture:
 * such releases often still call themselves 1080p, so they are recognised by name and never picked first.
 */
export function isCamRip(text: string, title = ''): boolean {
  let clean = title ? stripOwnTitlePrefix(text, title) : text;
  // Mask MPEG-TS container references (H.264.TS.MP4, MPEG-TS, trailing .ts file extension) so they don't trigger Telesync 'TS'.
  clean = clean
    .replace(/(?<![a-z0-9])mpeg[\s._-]?ts(?![a-z0-9])|(?<![a-z0-9])m2ts(?![a-z0-9])/gi, ' ')
    .replace(/(?<![a-z0-9])(h\.?26[45]|avc|hevc)[\s._-]+ts(?=(?:[\s._-]+(?:mp4|mkv|avi|mov|m4v))?(?:$|[\s._\-\r\n]))/gi, '$1 ')
    .replace(/\.(?:ts)(?=$|[?#\r\n])/gim, (m, off, str) => {
      const before = str.slice(Math.max(0, off - 40), off);
      return /(?:x264|h\.?26[45]|x265|hevc|avc|xvid|aac|ac3|dts|1080i)$/i.test(before) || hasProperSource(str) ? ' ' : m;
    });
  return CAM_TAG_RE.test(clean) || HARDSUB_RE.test(clean);
}

/**
 * Subtitles in a foreign script burnt into the picture: Arabic-subbed copies (Arabic script in the name, 'AR-SUB',
 * Egybest / Akwam / MyCima style site tags) and Chinese hardsub copies ([CHS], 简体, 内嵌 — not [GB] or soft-muxed 内封).
 */
const FOREIGN_ARABIC_RE = /[\u0600-\u06FF]|\b(arabic|ara?)[\s._-]?sub(bed|s|titled|titles)?\b|\bsub(bed|titled)?[\s._-]?(in[\s._-]?)?arabic\b|\b(egy-?best|akwam|my-?cima|cima-?club|cima4u|shahid4u|fasel-?hd|arab-?seed|egy-?dead|we-?cima|cima-?now|anime4up|wit-?anime|okanime|anime-?lek|movizland|tuk-?tuk)\b/i;
const FOREIGN_ZH_RE = /\[(chs|cht|big5|gbk)\]|简体|繁体|繁體|简繁|内嵌/i;
export function isForeignHardSub(text: string): boolean {
  if (FOREIGN_ARABIC_RE.test(text)) return true;
  if (!FOREIGN_ZH_RE.test(text)) return false;
  // 内封 means soft-muxed MKV tracks (not burnt in), unless 内嵌 (hard-embedded) is also present
  if (/内封/.test(text) && !/内嵌/.test(text)) return false;
  return true;
}

/** Not the film itself: a trailer, sample, stage greeting, making-of… (a word that is part of the title is ignored). */
const EXTRA_RE = /\b(trailers?|teasers?|samples?|featurettes?|stage[\s._-]?greetings?|butai[\s._-]?aisatsu|premiere[\s._-]?event|press[\s._-]?conference|interviews?|making[\s._-]?of|behind[\s._-]?the[\s._-]?scenes|promo|ncop|nced|creditless)\b|舞台挨拶|予告/gi;
export function isExtra(text: string, title = ''): boolean {
  if (/(?:^|[\\/\r\n])extras?[\\/]/i.test(text)) return true;
  const own = title.toLowerCase();
  return [...text.matchAll(EXTRA_RE)].some((m) => !own.includes(m[0].toLowerCase()));
}

/** Says where the copy came from: a streaming service or disc, never a cinema. */
export function hasProperSource(text: string): boolean {
  return /\b(web[\s._-]?(?:dl|rip|mux)|blu[\s._-]?ray|bd[\s._-]?rip|br[\s._-]?rip|bd[\s._-]?remux|remux|bdmv|hdtv|pdtv|dvd[\s._-]?rip|amzn|nf|netflix|dsnp|hmax|atvp|appletv|hulu|pcok|pmtp|crav|stan|bcore|vudu|itunes(?:hd)?|crunchyroll|cr)\b|(?:2160p|1440p|1080p|720p|\b4k|\buhd)[\s._-]+web\b|\bweb[\s._-]+(?:[hx]\.?26[45]|hevc|av1|aac|ddp|dd\+|ac3|eac3|dts|flac|2160p|1080p|720p)\b/i.test(text);
}

/** Seeders as addons write them: 👤 12, 👥 12, 🌱 12, Seeders: 12, S:12. */
export function parseSeeders(text: string): number | undefined {
  const m = /👤\s*(\d+)/.exec(text) || /👥\s*(\d+)/.exec(text) || /🌱\s*(\d+)/.exec(text)
    || /\bseed(?:er)?s?\s*[:=]?\s*(\d+)/i.exec(text)
    || /(?:^|[\s|•,(\[])S\s*:\s*(\d+)\b/.exec(text) || /\bpeers?\s*[:=]\s*(\d+)/i.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** A dub the viewer doesn't want: neither the original language nor English (Arabic, Hindi, Russian, Latino…). */
export function hasUnwantedAudio(s: Pick<StreamInfo, 'audio' | 'audioLangs'>): boolean {
  if (s.audio !== 'dub' || !s.audioLangs.length) return false;
  // Hebrew is the viewer's own language: a plain dub, not a disqualifier
  return !s.audioLangs.some((l) => l === 'en' || l === 'he');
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
  const sizeFromTitle = parseSize(title);
  const size = sizeFromTitle.bytes ? sizeFromTitle : parseSize(name);
  const hintBytes = typeof s.behaviorHints?.videoSize === 'number' && Number.isFinite(s.behaviorHints.videoSize) && s.behaviorHints.videoSize > 0
    ? s.behaviorHints.videoSize
    : undefined;
  const sizeBytes = size.bytes ?? hintBytes;
  const sizeLabel = size.label ?? (hintBytes
    ? (hintBytes >= 1024 ** 3 ? `${Math.round((hintBytes / 1024 ** 3) * 100) / 100} GB` : `${Math.round(hintBytes / 1024 ** 2)} MB`)
    : undefined);
  const rawLangText = title + ' ' + (filename || '');
  // Ignore subtitle-only language tags ('[French.Subtitles]', '[PL.Subs]', 'Sub.Ita', 'English Subs') for audio detection
  const audioLangText = rawLangText
    .replace(/\b(?:sub|subs|subbed|subtitles?|napisy|legendas?)[\s._:-]+(?:[a-z]{2,14}(?:[\s._,&/-]+[a-z]{2,14})*)\b/gi, ' ')
    .replace(/\b(?:[a-z]{2,14})[\s._-]+(?:sub|subs|subbed|subtitles?)\b/gi, ' ');
  const langs = parseLangs(audioLangText);
  // 'Hindi English' / 'ENG + RUS' / 'S01E02 ENG' carries an English track ('English subs' / 'Sub Eng' doesn't)
  if (/\b(english|eng)\b/i.test(audioLangText) && !langs.includes('en')) langs.push('en');
  const dual = /dual[\s._-]?audio|\bdual\b(?![\s._-]*(?:sub|subs|subbed|subtitles?)\b)/i.test(text);
  const multi = /\bmulti\b(?![\s._-]*(?:sub|subs|subbed|subtitles?)\b)/i.test(text);
  const dubWord = /\bdub(bed)?\b|english dub|eng[\s._-]?dub/i.test(text);
  let audio: StreamInfo['audio'] = 'unknown';
  let audioLangs: string[] = [];
  if (isAnime) {
    const foreign = langs.filter((l) => l !== 'ja' && l !== 'en');
    if (dual || multi || (langs.includes('ja') && langs.includes('en'))) { audio = 'dual'; audioLangs = ['ja', 'en']; }
    // an Arabic / Hindi / Latino… copy of an anime is not the Japanese original
    else if (foreign.length && !langs.includes('ja') && !langs.includes('en')) { audio = 'dub'; audioLangs = foreign; }
    else if (dubWord || (langs.includes('en') && !langs.includes('ja'))) { audio = 'dub'; audioLangs = ['en']; }
    else { audio = 'original'; audioLangs = ['ja']; }
  } else {
    const orig = originalLang || 'en';
    const foreign = langs.filter((l) => l !== orig && l !== 'en');
    if (multi || dual) { audio = multi ? 'multi' : 'dual'; audioLangs = [...new Set([orig, ...langs.filter((l) => l !== orig)])]; }
    else if (foreign.length && !langs.includes(orig)) { audio = 'dub'; audioLangs = langs.includes('en') ? [...foreign, 'en'] : foreign; }
    else if (orig !== 'en' && (dubWord || (langs.includes('en') && !langs.includes(orig)))) { audio = 'dub'; audioLangs = ['en']; }
    else { audio = 'original'; audioLangs = [orig]; }
  }
  const seeders = parseSeeders(`${name}\n${title}`);
  const hdr = /\b(DV|dolby[\s.]?vision)\b/i.test(text) ? 'DV' : /\bHDR10\+?\b|\bHDR\b/i.test(text) ? 'HDR' : undefined;
  const codec = HEVC_NAME_RE.test(text) ? 'HEVC' : AV1_NAME_RE.test(text) ? 'AV1' : H264_NAME_RE.test(text) ? 'H.264' : undefined;
  const url: string | undefined = s.url;
  const rawHash = typeof s.infoHash === 'string' ? s.infoHash.trim() : undefined;
  const infoHash = rawHash && /^[0-9a-f]{40}$/i.test(rawHash) ? rawHash.toLowerCase() : rawHash;
  const fileIdx = Number.isInteger(s.fileIdx) && s.fileIdx >= 0 ? s.fileIdx : undefined;
  return {
    addon: addonName,
    name: name.replace(/\n/g, ' ').trim(),
    title: title.trim(),
    url,
    externalUrl: s.externalUrl,
    infoHash,
    fileIdx,
    quality: q.quality,
    qualityLabel: isCamRip(`${name} ${title} ${s.behaviorHints?.filename || ''}`) ? 'CAM' : q.label,
    sizeBytes,
    sizeLabel,
    audio,
    audioLangs,
    filename,
    hdr,
    codec,
    notWebReady: !!s.behaviorHints?.notWebReady,
    seeders,
    isHls: !!url && /\.m3u8(\?|$)/i.test(url),
    headers: s.behaviorHints?.proxyHeaders?.request,
  };
}

export interface Prefer {
  audio?: 'ja' | 'en';
  anime?: boolean;
  quality?: number;
  hasFfmpeg?: boolean;
  /** first release (YYYY-MM-DD): a film still in cinemas has no proper digital copy yet */
  releaseDate?: string;
  /** the title's own name, so a film called 'The Interview' isn't taken for an extra */
  title?: string;
  now?: number;
  /** a TV's web view decodes in software more than a native player: easy 1080p H.264 first */
  tv?: boolean;
}

/** Released less than ~60 days ago (or not yet): any copy without a WEB / Blu-ray tag is probably filmed in a cinema. */
export function inCinemaWindow(releaseDate?: string, now = Date.now()): boolean {
  if (!releaseDate) return false;
  const t = Date.parse(releaseDate);
  if (!Number.isFinite(t)) return false;
  return (now - t) / 86_400_000 < 60;
}

export interface AudioContainerHint {
  container?: string;
  format?: string;
  url?: string;
  filename?: string;
}

/** True when the stream container is WebM (not MKV/MP4), where Opus and Vorbis are browser-safe. */
export function isWebmContainer(hint?: AudioContainerHint): boolean {
  if (!hint) return false;
  const cont = (hint.container || '').toLowerCase().trim();
  if (cont === 'webm') return true;
  if (cont && cont !== 'matroska,webm') return false;
  const fmt = (hint.format || '').toLowerCase().trim();
  const name = `${hint.filename || ''} ${hint.url || ''}`;
  if (/\.(?:mkv|mka|mp4|m4v|mov|avi|ts|m2ts)(?:[?#\s]|$)/i.test(name)) return false;
  if (fmt === 'webm') return true;
  if (/\.webm(?:[?#\s]|$)/i.test(name)) return !fmt || fmt.includes('webm');
  return false;
}

/**
 * True when an ffprobe audio codec is safe for direct browser playback without remux:
 * aac and mp3 anywhere; opus and vorbis only in WebM.
 */
export function isBrowserSafeAudio(codec?: string, container?: AudioContainerHint, samsung = isTizenApp()): boolean {
  if (!codec) return false;
  const c = codec.toLowerCase().trim();
  if (samsung && /^(e?ac-?3|opus|pcm_s16le)$/.test(c)) return true;
  if (c === 'aac' || c === 'mp3') return true;
  if (c === 'opus' || c === 'vorbis') return isWebmContainer(container);
  return false;
}

/** True when an ffprobe audio codec name cannot be decoded reliably in direct browser playback. */
export function isUndecodableCodec(codec?: string, container?: AudioContainerHint): boolean {
  if (!codec) return false;
  return !isBrowserSafeAudio(codec, container);
}

const UNSUPPORTED_AUDIO_RE = /(?:^|[^a-z0-9])(e-?ac-?3(?:[\s._-]*\d(?:\.\d)?)?|ec-?3|ddp(?:[\s._-]*\d(?:\.\d)?)?|dd\+(?:[\s._-]*\d(?:\.\d)?)?|dolby[\s._-]?digital(?:[\s._-]?plus)?|ac-?3(?:[\s._-]*\d(?:\.\d)?)?|dd[\s._-]?(?:5\.1|2\.0|7\.1)|truehd(?:[\s._-]*\d(?:\.\d)?)?|atmos|dts(?:[\s._:-]?(?:hd|ma|x|es))*(?:[\s._-]*\d(?:\.\d)?)?|mlp|flac(?:[\s._-]*\d(?:\.\d)?)?|l?pcm)(?=$|[^a-z0-9])/i;
const SAFE_AUDIO_NAME_RE = /(?:^|[^a-z0-9])(aac(?:[\s._-]*(?:2\.0|5\.1|lc|he))?|mp3)(?=$|[^a-z0-9])/i;
const WEBM_AUDIO_NAME_RE = /(?:^|[^a-z0-9])(opus|vorbis)(?=$|[^a-z0-9])/i;

/** Stream name/filename explicitly mentions browser-safe audio (AAC, MP3, or Opus/Vorbis in WebM). */
export function likelyCompatibleAudio(s: Pick<StreamInfo, 'name' | 'title' | 'filename' | 'url'>): boolean {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  if (SAFE_AUDIO_NAME_RE.test(text)) return true;
  if (WEBM_AUDIO_NAME_RE.test(text) && isWebmContainer({ url: s.url, filename: s.filename || s.title })) return true;
  return false;
}

// a Samsung TV decodes Dolby Digital (Plus) itself; DTS and TrueHD stay silent on its 2024 models
const SAMSUNG_SILENT_RE = /(?:^|[^a-z0-9])(truehd|dts(?:[\s._:-]?(?:hd|ma|x|es))*|mlp|flac)(?:[\s._-]*\d(?:\.\d)?)?(?=$|[^a-z0-9])/i;

/** Likely carries E-AC3 / AC3 / TrueHD / DTS / FLAC / PCM (or Opus/Vorbis outside WebM) that browsers cannot decode directly. */
export function likelyUnsupportedAudio(s: Pick<StreamInfo, 'name' | 'title' | 'filename' | 'url'>, samsung = isTizenApp()): boolean {
  if (likelyCompatibleAudio(s)) return false;
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  if (samsung) return SAMSUNG_SILENT_RE.test(text);
  if (UNSUPPORTED_AUDIO_RE.test(text)) return true;
  if (WEBM_AUDIO_NAME_RE.test(text) && !isWebmContainer({ url: s.url, filename: s.filename || s.title })) return true;
  return false;
}

const ENG_SUB_HINT_RE = /\b(eng(?:lish)?[\s._-]?subs?|en[\s._-]?subs?|esubs?|multi[\s._-]?subs?|msubs?|soft[\s._-]?subs?|subbed|subsplease|erai[\s._-]?raws|horriblesubs|judas|ember|asw|dkb|yameii|toonshub|varyg|golumpa|crunchyroll)\b/i;
const RAW_ANIME_RE = /\b(ohys[\s._-]?raws|leopard[\s._-]?raws|zero[\s._-]?raws|raws?|unsubbed|no[\s._-]?subs?)\b/i;

/** True when a stream's name/filename indicates English subtitles (for anime preference/failover). */
export function likelyHasEnglishSubs(s: Pick<StreamInfo, 'name' | 'title' | 'filename' | 'audio' | 'audioLangs'>): boolean {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  if (isForeignHardSub(text)) return false;
  if (ENG_SUB_HINT_RE.test(text)) return true;
  if (s.audio === 'dual' && s.audioLangs.includes('en')) return true;
  return false;
}

/** True when an anime stream's name explicitly marks it as an unsubbed RAW release. */
export function isRawAnime(s: Pick<StreamInfo, 'name' | 'title' | 'filename'>): boolean {
  const text = `${s.name}\n${s.title}\n${s.filename || ''}`;
  if (ENG_SUB_HINT_RE.test(text)) return false;
  return RAW_ANIME_RE.test(text);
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
const H264_NAME_RE = /(?:^|[^a-z0-9])(x264|h\.?264|avc1?)(?:[^a-z0-9]|$)/i;
const TEN_BIT_NAME_RE = /(?:^|[^a-z0-9])(10[\s._-]?bit|hi10p?|main[\s._-]?10)(?:[^a-z0-9]|$)/i;
const TEN_BIT_PIX_FMT_RE = /(?:p1[0246](?:le|be)?|p01[06](?:le|be)?|10(?:le|be|bit)|12(?:le|be|bit))$/i;

/** True when an ffprobe pixel format uses >8 bits per channel (e.g. yuv420p10le, p010le). */
export function isTenBitPixFmt(pixFmt?: string): boolean {
  return !!pixFmt && TEN_BIT_PIX_FMT_RE.test(pixFmt.trim());
}

/** True when probed video is 8-bit H.264/AVC (plays smoothly in hardware across browsers/WebView2). */
export function isSmoothH264Probe(video?: VideoProbeInfo | null): boolean {
  if (!video?.codec) return false;
  return /^(h\.?264|avc1?|x264)$/i.test(video.codec.trim()) && !isTenBitPixFmt(video.pix_fmt);
}

/** True when a stream's name/metadata indicates HEVC, AV1, 10-bit or HDR (likely software-decoded / stutter-prone). */
export function isLikelyHardVideo(
  stream?: Pick<StreamInfo, 'codec' | 'hdr' | 'name' | 'title' | 'filename' | 'url'> | null,
): boolean {
  if (!stream) return false;
  if (stream.codec === 'HEVC' || stream.codec === 'AV1' || !!stream.hdr) return true;
  const text = `${stream.name || ''} ${stream.title || ''} ${stream.filename || ''} ${stream.url || ''}`;
  return HEVC_NAME_RE.test(text) || AV1_NAME_RE.test(text) || TEN_BIT_NAME_RE.test(text);
}

/** True when probed video (or metadata before probe) is HEVC, AV1, or >8-bit (10-bit/Hi10P). */
export function isHardVideoProbe(
  video?: VideoProbeInfo | null,
  stream?: Pick<StreamInfo, 'codec' | 'hdr' | 'name' | 'title' | 'filename' | 'url'> | null,
): boolean {
  if (video?.codec) {
    return detectTranscodeCodec(video) !== null || isTenBitPixFmt(video.pix_fmt);
  }
  return isLikelyHardVideo(stream);
}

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
 * true when local ffmpeg can encode H.264, source is HEVC/AV1 (or >8-bit video), and the engine lacks power-efficient HW decode.
 */
export async function shouldTranscodeVideoToH264(input: VideoTranscodeInput): Promise<boolean> {
  if (!input.hasFfmpeg || input.hasH264Encoder === false || input.isHls) return false;
  const family = detectTranscodeCodec(input.video, input.stream);
  if (!family) return !!input.video && isTenBitPixFmt(input.video.pix_fmt);
  // Edge/WebView2 reports HEVC as power-efficient yet has no hardware decode profiles at all
  // (measured: ~15% of frames dropped on a 10-bit film), so its answer is not trusted.
  if (input.video && isTenBitPixFmt(input.video.pix_fmt)) return true;
  const edge = typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent || '');
  const check = input.decodingInfo !== undefined
    ? input.decodingInfo
    : (!edge && typeof navigator !== 'undefined' && typeof navigator.mediaCapabilities?.decodingInfo === 'function'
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
  return txt.includes('[RD⚡]') || txt.includes('[RD+]') || /⚡\s*real-?debrid/i.test(txt);
}

/** True when a stream is an uncached Real-Debrid source (may return a downloading placeholder clip). */
export function isUncachedRd(s: Pick<StreamInfo, 'name' | 'title' | 'url'>): boolean {
  if (isRdCached(s)) return false;
  const txt = `${s.name} ${s.title}`;
  return /\[RD\b/i.test(txt) || !!s.url?.includes('/api/rd/play?') || !!s.url?.startsWith('rd://resolve?');
}

/** True when a Real-Debrid torrent was already checked and confirmed not cached on RD. */
export function isKnownNotCachedRd(s: Pick<StreamInfo, 'name' | 'title' | 'url'>): boolean {
  return !!(s.url?.includes('uncached=1') || s.name.includes('[RD ✗]') || s.title.includes('[RD ✗]'));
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

export type DebridClip = 'account' | 'limit' | 'copy' | 'downloading';
/** What the clip means: the whole account is refused, its limit is reached, only this copy failed, or it is being fetched. */
export function debridClip(url?: string | null): DebridClip | null {
  if (!url || !DEBRID_PLACEHOLDER_URL_RE.test(url)) return null;
  const file = url.slice(url.toLowerCase().lastIndexOf('/videos/'));
  if (/access|denied/i.test(file)) return 'account';
  if (/limit/i.test(file)) return 'limit';
  return /failed/i.test(file) ? 'copy' : 'downloading';
}

/** Copies served by the same add-on with the same account: when the account is refused they all are. */
export function sameDebridAccount(a?: string | null, b?: string | null): boolean {
  const key = (u?: string | null) => {
    try { const p = new URL(u || ''); return p.origin + p.pathname.split('/').slice(0, 4).join('/'); } catch { return ''; }
  };
  return !!key(a) && key(a) === key(b);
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
  const label = `${s.name} ${s.title} ${s.filename || ''}`;
  const lines = `${s.name}\n${s.title}\n${s.filename || ''}`;
  // a cinema-camera / screener / hard-subbed copy only plays when nothing proper exists
  const cam = prefer.title ? isCamRip(lines, prefer.title) : (s.qualityLabel === 'CAM' || isCamRip(lines));
  if (cam) score -= 5000;
  // Arabic / Chinese subtitles burnt into the picture, or a dub into a language that is neither original nor English
  if (isForeignHardSub(label)) score -= 5000;
  if (hasUnwantedAudio(s)) score -= 5000;
  // a trailer / sample / stage greeting is not the film
  if (isExtra(lines, prefer.title)) score -= 6000;
  // still in cinemas: an untagged copy is most likely a CAM that doesn't say so
  if (!cam && inCinemaWindow(prefer.releaseDate, prefer.now) && !hasProperSource(label)) score -= 3000;
  // already cached on Real-Debrid: starts at once, where an uncached torrent may take minutes to fetch first
  const cached = isRdCached(s);
  if (cached) score += 900;
  else if (isKnownNotCachedRd(s)) score -= 2500;
  // hardly anyone shares it: slow or dead (doesn't matter once cached); a widely shared proper copy is a safe bet
  if (s.seeders !== undefined && !cached) {
    if (s.seeders < 3) score -= 400;
    else if (s.seeders >= 100 && !cam) score += 150;
  }
  // HEVC (x265), and 10-bit above all, plays with dropped frames in Chromium on many PCs: an H.264 copy of the
  // same quality goes first, HEVC stays for when there is nothing else
  const isHevcName = HEVC_NAME_RE.test(label);
  const isTenBitName = TEN_BIT_NAME_RE.test(label);
  if (isHevcName) score -= isTenBitName || /\bhdr\b/i.test(label) ? 450 : 300;
  else if (isTenBitName) score -= 350;
  // AV1 has no hardware decoding on most PCs, TVs and phones (a GTX 1060 included) and stutters or never starts;
  // MKV is only half supported by the browser engine: an H.264 MP4 of the same quality goes first
  if (AV1_NAME_RE.test(label)) score -= 700;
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
  if (!prefer.hasFfmpeg) {
    if (likelyUnsupportedAudio(s)) score -= 900;
    else if (likelyCompatibleAudio(s)) score += 350;
  }
  if (prefer.anime) {
    if (isRawAnime(s)) score -= 800;
    else if (likelyHasEnglishSubs(s)) score += 200;
  }
  if (s.codec === 'HEVC' || s.codec === 'AV1') score -= 400; // often not playable in a browser
  if (s.hdr === 'DV') score -= 300;
  else if (s.hdr === 'HDR' && !isHevcName) score -= 200;
  // 4K is about three times the data of 1080p: unless the viewer chose 4K, a 1080p copy goes first, even one that
  // needs some help to play; 4K only when there is nothing else
  if ((prefer.quality || 1080) <= 1080 && s.quality > 1080) score -= 1500;
  if (prefer.tv) {
    if (isHevcName || s.codec === 'HEVC' || s.codec === 'AV1' || isTenBitName || s.hdr) score -= 1500;
    if (s.quality > 1080) score -= 1200;
    if (/(remux|bdremux)/i.test(label)) score -= 800; // huge bitrate stalls a TV's Wi-Fi
  }
  if (s.notWebReady) score -= 150;
  if (s.isHls) score += 60;
  if ((s as StreamInfo & { torrentId?: string }).torrentId) score += 3000; // built-in BitTorrent engine first
  if (/\.(mp4|m4v|webm)(\?|$)/i.test(s.url) || /\.(mp4|m4v|webm)$/i.test(s.filename || '')) score += 100;
  return score + health(s);
}

export function rankStreams(list: StreamInfo[], prefer: Prefer = {}) {
  return [...list].sort((a, b) => streamScore(b, prefer) - streamScore(a, prefer));
}

function isWrongStream(s: StreamInfo, title?: string): boolean {
  const txt = `${s.name}\n${s.title}\n${s.filename || ''}`;
  const cam = title ? isCamRip(txt, title) : (s.qualityLabel === 'CAM' || isCamRip(txt));
  return cam || hasUnwantedAudio(s) || isForeignHardSub(txt) || isExtra(txt, title);
}

/** The next source to try after one failed or loaded too slowly: same quality and audio first. */
export function nextSource(current: StreamInfo, ranked: StreamInfo[], failed: string[], opts?: { preferCached?: boolean; title?: string }) {
  const open = ranked.filter((s) => s.url && s.url !== current.url && !failed.includes(s.url) && !isDebridPlaceholderUrl(s.url));
  // a foreign dub, a burnt-in Arabic subtitle or a trailer is never the next choice while a proper copy is left
  const okBase = open.filter((s) => !isWrongStream(s, opts?.title));
  const ok = okBase.some((s) => !isKnownNotCachedRd(s)) ? okBase.filter((s) => !isKnownNotCachedRd(s)) : okBase;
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

export interface AltAudioOption {
  lang: string;
  stream: StreamInfo;
}

/**
 * Alternative copies of the same title with different audio languages for when internal track
 * switching is unavailable (e.g. Android WebView without video.audioTracks / server ffmpeg).
 * Returns [] unless at least 2 distinct stream URLs representing different languages exist.
 */
export function pickAltAudioStreams(
  streams: StreamInfo[],
  current: StreamInfo,
  opts: {
    anime?: boolean;
    origLang?: string;
    hasFfmpeg?: boolean;
    failedUrls?: readonly string[];
    title?: string;
  } = {},
): AltAudioOption[] {
  if (!streams.length || !current.url) return [];
  const failed = new Set(opts.failedUrls || []);
  const orig = opts.anime ? 'ja' : (opts.origLang || current.audioLangs[0] || 'en');

  const eligible = streams.filter((s) => {
    if (!s.url) return false;
    if (s.url === current.url) return true;
    return !failed.has(s.url) && !isDebridPlaceholderUrl(s.url) && !isWrongStream(s, opts.title);
  });

  // anime: Japanese + English and Hebrew dubs. Anything else: only the original language, plus the language of the copy
  // playing now when it is a dub, so there is always a way back to the original
  const targetLangs = opts.anime
    ? [...new Set([orig, 'en', 'he'])]
    : [...new Set([orig, ...(current.audio === 'original' ? [] : current.audioLangs.slice(0, 1))])];
  // a dual-audio file whose tracks the player can't switch plays one of them (usually the original); a copy
  // that has only that language is the sure way to get it, so it is preferred over the dual file itself
  const curDual = current.audio === 'dual';
  const curHas = (l: string) => !curDual && current.audioLangs.includes(l);

  const pickBest = (pool: StreamInfo[], preferCurrent: boolean): StreamInfo | null => {
    if (!pool.length) return null;
    if (preferCurrent && pool.some((s) => s.url === current.url)) return current;
    const usable = pool.some((s) => !isKnownNotCachedRd(s)) ? pool.filter((s) => !isKnownNotCachedRd(s)) : pool;
    let best = usable[0];
    let bestPts = -Infinity;
    usable.forEach((s, idx) => {
      let pts = 0;
      if (!opts.hasFfmpeg) {
        if (likelyCompatibleAudio(s)) pts += 4000;
        else if (!likelyUnsupportedAudio(s)) pts += 2000;
      }
      if (isRdCached(s)) pts += 1000;
      if (current.quality && s.quality === current.quality) pts += 500;
      else if (current.quality && s.quality) pts -= Math.min(300, Math.abs(s.quality - current.quality) / 4);
      pts -= idx;
      if (pts > bestPts) { bestPts = pts; best = s; }
    });
    return best;
  };

  const out: AltAudioOption[] = [];
  for (const lang of targetLangs) {
    const candidates = eligible.filter((s) => s.audioLangs.includes(lang));
    if (!candidates.length) continue;
    const exact = lang === orig
      ? candidates.filter((s) => s.audio === 'original')
      : candidates.filter((s) => s.audio === 'dub' && s.audioLangs.includes(lang));
    let picked: StreamInfo | null = null;
    if (exact.length) {
      picked = pickBest(exact, true);
    } else if (curDual && current.audioLangs.includes(lang)) {
      picked = current; // no single-language copy: the dual file itself (another dual file would play the same way)
    } else if (lang === orig) {
      picked = pickBest(candidates, curHas(lang));
    } else if (!curHas(lang)) {
      const other = candidates.filter((s) => s.url !== current.url);
      picked = pickBest(other, false);
    }
    if (picked) out.push({ lang, stream: picked });
  }

  const seen = new Set<string>();
  const unique = out.filter((o) => {
    const u = o.stream.url!;
    if (seen.has(u)) return false;
    seen.add(u);
    return true;
  });
  return unique.length > 1 ? unique : [];
}
