// Which subtitles and audio languages to show, given the title and what is being heard.
import type { SubtitleTrack } from '../types';

const LANG_NORM: Record<string, string> = {
  sp: 'es', spa: 'es', es: 'es',
  jap: 'ja', jpn: 'ja', ja: 'ja',
  eng: 'en', en: 'en',
  heb: 'he', he: 'he', iw: 'he',
  ger: 'de', deu: 'de', de: 'de',
  fre: 'fr', fra: 'fr', fr: 'fr',
  ita: 'it', it: 'it',
  rus: 'ru', ru: 'ru',
  kor: 'ko', ko: 'ko',
  chi: 'zh', zho: 'zh', cmn: 'zh', yue: 'zh', cn: 'zh', zh: 'zh',
  por: 'pt', pt: 'pt',
  ara: 'ar', ar: 'ar',
  hin: 'hi', hi: 'hi',
  pol: 'pl', pl: 'pl',
  tur: 'tr', tr: 'tr',
  ukr: 'uk', uk: 'uk',
  dut: 'nl', nld: 'nl', nl: 'nl',
  swe: 'sv', sv: 'sv',
  dan: 'da', da: 'da',
  nor: 'no', nob: 'no', nno: 'no', nb: 'no', nn: 'no', no: 'no',
  fin: 'fi', fi: 'fi',
  gre: 'el', ell: 'el', el: 'el',
  hun: 'hu', hu: 'hu',
  cze: 'cs', ces: 'cs', cs: 'cs',
  rum: 'ro', ron: 'ro', ro: 'ro',
  tha: 'th', th: 'th',
  vie: 'vi', vi: 'vi',
  ind: 'id', id: 'id',
  per: 'fa', fas: 'fa', fa: 'fa',
  may: 'ms', msa: 'ms', ms: 'ms',
  tam: 'ta', ta: 'ta',
  tel: 'te', te: 'te',
  ben: 'bn', bn: 'bn',
  cat: 'ca', ca: 'ca',
  hrv: 'hr', hr: 'hr',
  srp: 'sr', sr: 'sr',
  bul: 'bg', bg: 'bg',
  slk: 'sk', slo: 'sk', sk: 'sk',
  slv: 'sl', sl: 'sl',
  ice: 'is', isl: 'is', is: 'is',
};

const COUNTRY_LANG: Array<[RegExp, string]> = [
  [/\bjapan\b/i, 'ja'],
  [/\b(united\s*states|usa|u\.s\.a?\.|united\s*kingdom|uk|u\.k\.|great\s*britain|england|canada|australia|new\s*zealand|ireland)\b/i, 'en'],
  [/\b(south\s*korea|korea)\b/i, 'ko'],
  [/\bfrance\b/i, 'fr'],
  [/\b(spain|mexico|argentina|colombia|chile|peru|venezuela|uruguay|cuba)\b/i, 'es'],
  [/\b(germany|west\s*germany|east\s*germany|austria)\b/i, 'de'],
  [/\bitaly\b/i, 'it'],
  [/\bisrael\b/i, 'he'],
  [/\b(china|hong\s*kong|taiwan)\b/i, 'zh'],
  [/\bindia\b/i, 'hi'],
  [/\b(russia|soviet\s*union|ussr)\b/i, 'ru'],
  [/\b(brazil|portugal)\b/i, 'pt'],
  [/\bsweden\b/i, 'sv'],
  [/\bdenmark\b/i, 'da'],
  [/\bnorway\b/i, 'no'],
  [/\bfinland\b/i, 'fi'],
  [/\bpoland\b/i, 'pl'],
  [/\bturkey\b/i, 'tr'],
  [/\bnetherlands\b/i, 'nl'],
  [/\biran\b/i, 'fa'],
  [/\bthailand\b/i, 'th'],
  [/\bgreece\b/i, 'el'],
  [/\b(czech|czechoslovakia)\b/i, 'cs'],
  [/\bhungary\b/i, 'hu'],
  [/\bromania\b/i, 'ro'],
  [/\bukraine\b/i, 'uk'],
  [/\b(egypt|lebanon|saudi|morocco|jordan|tunisia|algeria|syria|iraq)\b/i, 'ar'],
  [/\bindonesia\b/i, 'id'],
  [/\bvietnam\b/i, 'vi'],
  [/\biceland\b/i, 'is'],
];

/** Normalise an ISO-639-1/2 language code or track label to a canonical 2-letter code. */
export function normLang(code?: string, label?: string): string | undefined {
  if (code) {
    const base = code.toLowerCase().trim().split(/[-_]/)[0];
    if (base && base !== 'und' && base !== 'xx') return LANG_NORM[base] || base;
  }
  if (label) {
    const l = label.toLowerCase();
    if (/\b(english|eng)\b/.test(l)) return 'en';
    if (/\b(japanese|jpn|jap)\b/.test(l)) return 'ja';
    if (/\b(hebrew|heb)\b|[֐-׿]/.test(l)) return 'he';
    if (/\b(spanish|spa|latino|castellano)\b/.test(l)) return 'es';
    if (/\b(french|fra|fre|vff|vfq)\b/.test(l)) return 'fr';
    if (/\b(german|ger|deu|deutsch)\b/.test(l)) return 'de';
    if (/\b(russian|rus)\b/.test(l)) return 'ru';
    if (/\b(italian|ita)\b/.test(l)) return 'it';
    if (/\b(korean|kor)\b/.test(l)) return 'ko';
    if (/\b(portuguese|por)\b/.test(l)) return 'pt';
    if (/\b(chinese|mandarin|cantonese|zho|chi)\b/.test(l)) return 'zh';
    if (/\b(arabic|ara)\b/.test(l)) return 'ar';
    if (/\b(hindi|hin)\b/.test(l)) return 'hi';
    if (/\b(polish|pol)\b/.test(l)) return 'pl';
    if (/\b(turkish|tur)\b/.test(l)) return 'tr';
    if (/\b(dub|dubbed|dubtitles?)\b/.test(l)) return 'en';
  }
  return undefined;
}

const HAS_HEB_RE = /[\u0590-\u05ff]/;
const HAS_CJK_KANA_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const HAS_KANA_RE = /[\u3040-\u30ff]/;

export function hasHebrew(s?: string | null): boolean {
  return !!s && HAS_HEB_RE.test(s);
}

export function hasCjkOrKana(s?: string | null): boolean {
  return !!s && HAS_CJK_KANA_RE.test(s);
}

/**
 * Pick the title shown in the player in the app's UI language:
 * - he: Hebrew title if available, else English/Latin title, never the Japanese/CJK original when another exists.
 * - en: English/Latin title (never Hebrew or Japanese/CJK when an English title exists).
 */
export function pickAppTitle(opts: {
  lang: 'he' | 'en';
  metaName?: string;
  heName?: string;
  enName?: string;
  originalName?: string;
  searchName?: string;
}): string {
  const clean = (s?: string) => (s || '').trim();
  const cands = [opts.heName, opts.enName, opts.searchName, opts.metaName, opts.originalName].map(clean).filter(Boolean);
  if (opts.lang === 'he') {
    const he = [clean(opts.heName), clean(opts.metaName)].find((s) => s && hasHebrew(s));
    if (he) return he;
    const latin = [clean(opts.enName), clean(opts.searchName), clean(opts.metaName), clean(opts.originalName)]
      .find((s) => s && !hasCjkOrKana(s));
    if (latin) return latin;
  } else {
    const en = [clean(opts.enName), clean(opts.searchName), clean(opts.metaName), clean(opts.originalName)]
      .find((s) => s && !hasHebrew(s) && !hasCjkOrKana(s));
    if (en) return en;
    const nonCjk = [clean(opts.metaName), clean(opts.originalName)].find((s) => s && !hasCjkOrKana(s));
    if (nonCjk) return nonCjk;
  }
  return clean(opts.metaName) || cands[0] || '';
}

/** Resolve a title's original audio language from metadata (anime -> Japanese, else originalLanguage -> country). */
export function titleOriginalLang(meta?: { anime?: boolean; originalLanguage?: string; country?: string; originalName?: string; name?: string } | null): string | undefined {
  if (!meta) return undefined;
  if (meta.anime) return 'ja';
  const fromLang = normLang(meta.originalLanguage);
  if (fromLang) return fromLang;
  if (meta.country) {
    for (const part of meta.country.split(/[,;/]/)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      for (const [rx, lang] of COUNTRY_LANG) {
        if (rx.test(trimmed)) return lang;
      }
    }
  }
  if (HAS_KANA_RE.test(`${meta.originalName || ''} ${meta.name || ''}`)) return 'ja';
  return undefined;
}

export function isCommentaryAudio(a: { commentary?: boolean; label?: string }): boolean {
  return !!a.commentary || /commentary|director|commentaire|kommentar|audio\s*desc|descriptive|visually\s*impaired/i.test(a.label || '');
}

export interface AudioTrackItem {
  commentary?: boolean;
  i: number;
  probeIndex?: number;
  nativeIndex?: number;
  label: string;
  lang?: string;
  codec?: string;
  default?: boolean;
  source: 'hls' | 'native' | 'probe';
}

export interface NativeAudioTrackLike {
  language?: string;
  label?: string;
  enabled?: boolean;
}

export interface AudioLabelStrings {
  audio: string;
  japanese: string;
  english: string;
  hebrew: string;
  displayLanguage?: (code: string) => string | undefined;
}

function cleanAudioLang(code?: string): string | undefined {
  return normLang(code) ? code!.trim() : undefined;
}

function cleanAudioLabel(label?: string): string {
  const s = (label || '').trim();
  if (!s || /^#\d+$/.test(s) || /^(und|xx|mul|zxx)$/i.test(s)) return '';
  return s;
}

/**
 * Maps browser HTMLMediaElement.audioTracks onto ffprobe audio streams without corrupting labels or
 * indices when Chromium omits undecodable tracks (FLAC/AC3/DTS), reorders tracks, or reports 'und'.
 */
export function mergeNativeAudioTracks(
  raw: readonly NativeAudioTrackLike[],
  probed: readonly AudioTrackItem[],
  isCodecDecodable?: (codec?: string) => boolean,
): AudioTrackItem[] {
  if (!probed.length) {
    return raw.map((a, idx) => {
      const lang = cleanAudioLang(a.language);
      const lbl = cleanAudioLabel(a.label);
      return {
        i: idx,
        probeIndex: idx,
        nativeIndex: idx,
        label: lbl || lang || `#${idx + 1}`,
        lang,
        source: 'native',
      };
    });
  }

  const rawCodes = raw.map((a) => normLang(a.language, a.label));
  const probedCodes = probed.map((p) => normLang(p.lang, p.label));
  const sameLen = raw.length === probed.length;
  const positionalOk = sameLen && raw.every((_a, idx) => {
    const nCode = rawCodes[idx];
    const pCode = probedCodes[idx];
    if (nCode && pCode) return nCode === pCode;
    if (nCode && !pCode && probedCodes.some((pc, j) => j !== idx && pc === nCode && rawCodes[j] !== nCode)) return false;
    if (!nCode && pCode && rawCodes.some((rc, j) => j !== idx && rc === pCode && probedCodes[j] !== pCode)) return false;
    return true;
  });

  const buildMapped = (a: NativeAudioTrackLike, nativeIdx: number, p: AudioTrackItem): AudioTrackItem => {
    const lang = cleanAudioLang(a.language) || cleanAudioLang(p.lang);
    const lbl = cleanAudioLabel(a.label) || cleanAudioLabel(p.label) || lang || `#${p.i + 1}`;
    return {
      ...p,
      i: p.i,
      probeIndex: p.probeIndex ?? p.i,
      nativeIndex: nativeIdx,
      lang,
      label: lbl,
      source: 'native',
    };
  };

  if (positionalOk) {
    return raw.map((a, idx) => buildMapped(a, idx, probed[idx]));
  }

  const canDecode = (p: AudioTrackItem) => (isCodecDecodable ? isCodecDecodable(p.codec) : true);
  const usedProbe = new Set<number>();
  const matched: Array<AudioTrackItem | undefined> = new Array(raw.length);

  // Pass 1: match native tracks with explicit language or title.
  raw.forEach((a, idx) => {
    const nCode = normLang(a.language, a.label);
    const nLbl = cleanAudioLabel(a.label).toLowerCase();
    if (!nCode && !nLbl) return;
    const avail = probed.filter((p) => !usedProbe.has(p.i));
    const pick = (list: AudioTrackItem[]) => list.find(canDecode) || list[0];
    let hit: AudioTrackItem | undefined;
    if (nLbl) {
      hit = pick(avail.filter((p) => cleanAudioLabel(p.label).toLowerCase() === nLbl && (!nCode || !normLang(p.lang, p.label) || normLang(p.lang, p.label) === nCode)));
    }
    if (!hit && nCode) {
      hit = pick(avail.filter((p) => normLang(p.lang, p.label) === nCode && !isCommentaryAudio(p)))
        || pick(avail.filter((p) => normLang(p.lang, p.label) === nCode));
    }
    if (hit) {
      matched[idx] = hit;
      usedProbe.add(hit.i);
    }
  });

  // Pass 2: untagged browser tracks are matched by position, never by counting what is left over.
  // The browser lists the file's tracks in stream order and skips only the ones it cannot decode, so the
  // n-th browser track is the n-th probed track (nothing skipped) or the n-th decodable one (some skipped).
  // If neither count fits, the mapping is a guess: leave the track unmapped (it can still be switched in
  // the browser, it is just never sent to the server under a wrong number).
  const unmatchedNative = raw.map((a, idx) => ({ a, idx })).filter(({ idx }) => !matched[idx]);
  if (unmatchedNative.length) {
    const decodable = probed.filter(canDecode);
    const order = raw.length === probed.length ? probed : raw.length === decodable.length ? decodable : null;
    if (order) {
      const remainingOrder = order.filter((p) => !usedProbe.has(p.i));
      if (unmatchedNative.length === 1 && remainingOrder.length === 1) {
        const hit = remainingOrder[0];
        matched[unmatchedNative[0].idx] = hit;
        usedProbe.add(hit.i);
      } else {
        unmatchedNative.forEach(({ idx }) => {
          const hit = order[idx];
          if (hit && !usedProbe.has(hit.i)) {
            matched[idx] = hit;
            usedProbe.add(hit.i);
          }
        });
      }
    }
  }

  const maxProbeI = probed.reduce((m, p) => Math.max(m, p.i), -1);
  const out: AudioTrackItem[] = [];
  raw.forEach((a, idx) => {
    const hit = matched[idx];
    if (hit) {
      out.push(buildMapped(a, idx, hit));
    } else {
      const lang = cleanAudioLang(a.language);
      const lbl = cleanAudioLabel(a.label);
      out.push({
        i: maxProbeI + 1 + idx,
        nativeIndex: idx,
        label: lbl || lang || `#${idx + 1}`,
        lang,
        source: 'native',
      });
    }
  });
  for (const p of probed) {
    if (!usedProbe.has(p.i)) {
      out.push({ ...p, i: p.i, probeIndex: p.probeIndex ?? p.i, nativeIndex: undefined, source: 'probe' });
    }
  }
  return out.sort((a, b) => (a.probeIndex ?? 10000 + (a.nativeIndex ?? 0)) - (b.probeIndex ?? 10000 + (b.nativeIndex ?? 0)));
}

/**
 * Display label for an audio menu item:
 * - Explicit language -> localized name.
 * - Unnamed track -> inherit origLang only when it is the sole audio track;
 *   when multiple tracks exist, label as "Audio N" instead of guessing the original language.
 */
export function audioTrackLabel(
  track: { i?: number; lang?: string; label?: string },
  opts: { origLang?: string; multipleTracks?: boolean; strings: AudioLabelStrings },
): string {
  const explicit = normLang(track.lang, track.label);
  if (!explicit) {
    const m = /^#(\d+)$/.exec(track.label || '');
    if (opts.multipleTracks) {
      const n = m ? Number(m[1]) : (typeof track.i === 'number' ? track.i + 1 : 0);
      return n > 0 ? `${opts.strings.audio} ${n}` : opts.strings.audio;
    }
    if (m && m[1] !== '1') return `${opts.strings.audio} ${m[1]}`;
  }
  const c = explicit || normLang(opts.origLang);
  if (!c) return opts.strings.audio;
  if (c === 'ja') return opts.strings.japanese;
  if (c === 'en') return opts.strings.english;
  if (c === 'he') return opts.strings.hebrew;
  const localized = opts.strings.displayLanguage?.(c);
  if (localized && localized !== c) return localized;
  return track.label || track.lang || c;
}

/** True when `item` matches the audio track currently playing. */
export function isAudioTrackChecked(
  item: { i: number; lang?: string; label?: string },
  allTracks: readonly { i: number; lang?: string; label?: string }[],
  activeTrackIndex: number,
  menu?: readonly { i: number }[],
): boolean {
  // the playing track is itself in the menu: only it is checked (two English tracks never both get a mark)
  if (!menu || menu.some((x) => x.i === activeTrackIndex)) return item.i === activeTrackIndex;
  // it was folded into a same-language entry: mark that entry
  const activeObj = allTracks.find((x) => x.i === activeTrackIndex);
  const activeCode = activeObj ? normLang(activeObj.lang, activeObj.label) : undefined;
  const itemCode = normLang(item.lang, item.label);
  if (activeCode && itemCode) return activeCode === itemCode;
  return item.i === activeTrackIndex;
}

/** True when an alt-audio copy option represents the stream currently playing. */
export function isAltAudioChecked(
  option: { lang: string; stream: { url?: string } },
  allOptions: readonly { lang: string; stream: { url?: string } }[],
  currentUrl: string | undefined,
  activeAudioLang: string,
): boolean {
  if (currentUrl && allOptions.some((o) => o.stream.url === currentUrl)) {
    return option.stream.url === currentUrl;
  }
  return option.lang === activeAudioLang;
}

/**
 * Anime: the original language + English + Hebrew dubs. Anything else (films, live-action series): only the original
 * language (a 'Hebrew' track in a release of a Western film is often mislabelled, another dub), plus the track playing
 * now when it is another one, so there is always a way back. Commentary hidden. Unnamed tracks never beat explicit tracks.
 */
export function filterAudioMenu<T extends { i: number; lang?: string; label: string; default?: boolean; commentary?: boolean }>(
  tracks: T[],
  activeIndex: number,
  origLang?: string,
  anime = true,
): T[] {
  const normOrig = normLang(origLang);
  const nonComm = tracks.filter((a) => !isCommentaryAudio(a));
  const effectiveOrig = normOrig || (() => {
    const def = nonComm.find((a) => a.default && normLang(a.lang, a.label)) || nonComm.find((a) => normLang(a.lang, a.label));
    return def ? normLang(def.lang, def.label) : undefined;
  })();
  const allowed = new Set<string>(anime ? ['en', 'he'] : effectiveOrig ? [] : ['en']);
  if (effectiveOrig) allowed.add(effectiveOrig);
  if (!anime) {
    const act = nonComm.find((a) => a.i === activeIndex);
    const actKey = act ? normLang(act.lang, act.label) : undefined;
    if (actKey) allowed.add(actKey);
  }

  const groups = new Map<string, T>();
  const unnamed: T[] = [];
  for (const a of nonComm) {
    const explicitKey = normLang(a.lang, a.label);
    if (!explicitKey) {
      unnamed.push(a);
      continue;
    }
    if (!allowed.has(explicitKey)) continue;
    const old = groups.get(explicitKey);
    const beat = !old || a.i === activeIndex || (old.i !== activeIndex && !!a.default);
    if (beat) groups.set(explicitKey, a);
  }

  const order = [...new Set([...(effectiveOrig ? [effectiveOrig] : []), 'en', 'he', ...allowed])];
  const out: T[] = [];
  for (const key of order) {
    const item = groups.get(key);
    if (item) out.push(item);
  }

  if (!out.length && unnamed.length) {
    // Keep stream order stable when all tracks are unnamed so switching never reorders the menu.
    const picked = unnamed.slice(0, 3);
    const activeUnnamed = unnamed.find((a) => a.i === activeIndex);
    if (activeUnnamed && !picked.includes(activeUnnamed)) picked[picked.length - 1] = activeUnnamed;
    return picked;
  }

  if (!out.length && nonComm.length) {
    const fallback = nonComm.find((a) => a.i === activeIndex) || nonComm.find((a) => a.default) || nonComm[0];
    return [fallback];
  }

  // Fewer than 2 tagged languages: include unnamed tracks (e.g. an untagged second voice track).
  if (out.length < 2 && anime) {
    for (const a of unnamed) {
      if (out.length >= 3) break;
      out.push(a);
    }
  }
  const activeTrack = nonComm.find((a) => a.i === activeIndex);
  if (activeTrack && !normLang(activeTrack.lang, activeTrack.label) && !out.includes(activeTrack)) {
    out.push(activeTrack);
  }
  return out;
}

/** Combine Stremio subtitle addon fields (filename, release, title/name, HI/SDH/dub flags) into a label. */
export function addonSubLabel(s: {
  subtitleFileName?: unknown;
  movieReleaseName?: unknown;
  title?: unknown;
  name?: unknown;
  id?: unknown;
  hearing_impaired?: unknown;
  hi?: unknown;
  sdh?: unknown;
  dub?: unknown;
}, fallback = ''): string {
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const primary = clean(s.subtitleFileName) || clean(s.movieReleaseName) || clean(s.title) || clean(s.name) || clean(s.id) || fallback;
  const extra = [clean(s.title), clean(s.name)]
    .find((x) => x && x.toLowerCase() !== primary.toLowerCase() && !primary.toLowerCase().includes(x.toLowerCase()));
  let label = primary.replace(/^\[(\w+)\]\s*/, (_m: string, src: string) => src.charAt(0) + src.slice(1).toLowerCase() + ' · ');
  if (extra) label = `${label} · ${extra}`;
  if ((s.hearing_impaired || s.hi || s.sdh) && !/\b(sdh|cc|hi|hearing[\s._-]?impaired|closed[\s._-]?captions?)\b/i.test(label)) {
    label = `${label} SDH`.trim();
  }
  if (s.dub && !/(?<!un)dub(?:bed|titles?)?(?![a-z])/i.test(label)) {
    label = `${label} (Dub)`.trim();
  }
  return label;
}

const ADDON_SUB_LANGS: Record<string, string> = { he: 'heb', en: 'eng', ja: 'jpn' };

function subReleaseTokens(name: string) {
  return new Set(name.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').split(/[^a-z0-9]+/).filter((x) => x.length > 1 && !/^(19|20)\d\d$/.test(x)));
}

function subTokenJaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((x) => { if (b.has(x)) inter++; });
  return inter / (a.size + b.size - inter);
}

/** Normalise Stremio subtitle addon entries (he-IL/en-US/iw -> heb/eng/jpn), drop missing URLs, and rank synced-first. */
export function parseAddonSubtitles(rawSubs: readonly any[], filename = ''): SubtitleTrack[] {
  const release = subReleaseTokens(filename);
  const out: SubtitleTrack[] = [];
  for (const s of rawSubs) {
    if (!s || typeof s !== 'object') continue;
    const url = typeof s.url === 'string' ? s.url.trim() : '';
    if (!url) continue;
    const rawLang = typeof s.lang === 'string' ? s.lang.trim() : '';
    const lang = (rawLang && (ADDON_SUB_LANGS[normLang(rawLang) || ''] || ADDON_SUB_LANGS[normLang(undefined, rawLang) || ''])) || undefined;
    if (!lang) continue;
    const synced = s.m === 'h' || s.hashMatch === true;
    const sname = String(s.subtitleFileName || s.movieReleaseName || s.title || s.name || s.id || '').replace(/^\[\w+\]\s*/, '');
    const overlap = release.size ? subTokenJaccard(release, subReleaseTokens(sname)) : 0;
    const score = (synced ? 100 : 0) + overlap * 60 + (Number(s.g) ? Math.min(10, Number(s.g) / 10) : 0)
      - (/\b(cam|hdcam|telesync|ts)\b/i.test(sname) ? 20 : 0);
    const label = addonSubLabel(s, lang);
    out.push({ id: String(s.id || url), lang, url, label, synced, score, ...(s.forced ? { forced: true } : {}) });
  }
  return out.sort((a, b) => Number(b.synced) - Number(a.synced) || b.score - a.score);
}

/** Signs/songs-only, forced, or commentary tracks — never dialogue subtitles. */
export function isSignsSub(s: { label?: string; forced?: boolean; embedded?: boolean }): boolean {
  if (s.forced) return true;
  const label = s.label || '';
  if (/\b(forced|foreign[\s._-]*parts?(?:[\s._-]*only)?|non[\s._-]*english[\s._-]*parts?|op\s*\/?\s*ed|karaoke|typeset(?:ting)?|titles?\s*only|commentary)\b/i.test(label)) {
    return true;
  }
  // Combined full dialogue / dub + signs & songs tracks include full dialogue, not signs-only.
  const hasFullDialogue = /\b(full(?!\s+(?:signs?|songs?|lyrics?))|dialogue|dubtitles?)\b/i.test(label)
    || /(?<!un)\bdub(?:bed)?\b[^(\n]*\+\s*(?:signs?|songs?|lyrics?)/i.test(label)
    || /\b(?:signs?|songs?)\b[^(\n]*\+\s*(?:(?<!un)dub(?:bed|titles?)?|full|dialogue)\b/i.test(label);
  if (hasFullDialogue) return false;
  if (/\b(signs?[\s._-]*(?:&|and|\/|\+|\.)[\s._-]*songs?|songs?[\s._-]*(?:&|and|\/|\+|\.)[\s._-]*signs?|signs?[\s._-]*only|songs?[\s._-]*only)\b/i.test(label)) {
    return true;
  }
  if (s.embedded && /\b(signs?|songs?|lyrics?)\b/i.test(label)) return true;
  return false;
}

/** Very few cues for the video's length indicates a signs/songs-only or forced track. */
export function isSparseSub(cueCount: number, durationSec: number): boolean {
  if (cueCount <= 0) return true;
  if (!durationSec || !isFinite(durationSec) || durationSec < 300) return false;
  const minCues = Math.min(120, Math.max(15, Math.round((durationSec / 60) * 2.5)));
  return cueCount < minCues;
}

/** English subtitles explicitly labelled for an English dub ("dubtitles", dub CC/SDH, English (Dub), Full (Dub)). */
export function isDubSub(s: { label: string; forced?: boolean; embedded?: boolean }): boolean {
  if (isSignsSub(s)) return false;
  return /(?<!un)dub(?:bed|titles?)?(?![a-z])|(?<![a-z0-9])(?:cc|sdh)(?![a-z])|(?<![a-z0-9])hi(?![a-z0-9])|closed[\s._-]?captions?|hearing[\s._-]?impaired/i.test(s.label);
}

function embeddedStreamIndex(t: SubtitleTrack, fallbackIndex: number): number {
  const m = /^embedded-(\d+)$/.exec(t.id);
  return m ? Number(m[1]) : fallbackIndex;
}

/** Identify full embedded English tracks that are NOT the default/first full track when no embedded track has a clear dub label. */
function secondaryEmbeddedIds(list: SubtitleTrack[]): Set<string> {
  const fullEng = list
    .map((t, idx) => ({ t, order: embeddedStreamIndex(t, idx) }))
    .filter(({ t }) => t.embedded && t.lang === 'eng' && !isSignsSub(t))
    .sort((a, b) => a.order - b.order);
  const out = new Set<string>();
  if (fullEng.length < 2 || fullEng.some(({ t }) => isDubSub(t))) return out;
  for (let i = 1; i < fullEng.length; i++) out.add(fullEng[i].t.id);
  return out;
}

/** True when an English track is a dub-matching choice (explicit dub/CC/SDH, or a secondary full embedded track). */
export function isDubMatch(track: SubtitleTrack | null | undefined, allTracks: SubtitleTrack[] | null | undefined): boolean {
  if (!track || track.lang !== 'eng' || isSignsSub(track)) return false;
  if (isDubSub(track)) return true;
  if (!track.embedded || !allTracks?.length) return false;
  return secondaryEmbeddedIds(allTracks).has(track.id);
}

/**
 * Rank subtitle candidates for the active audio:
 * - English dub audio ('en'):
 *   0) embedded explicit dub/dubtitle/cc/sdh/closed caption/hearing impaired
 *   1) secondary (non-first) full embedded English tracks when several unlabeled full embedded tracks exist
 *   2) online explicit dub/cc/sdh
 *   3) regular full tracks (embedded first, then score)
 *   4) signs/songs/forced (never picked over full tracks)
 * - Japanese / original audio (non-'en'):
 *   0) regular full tracks (first full embedded first, then score)
 *   1) explicit dub/cc/sdh
 *   2) signs/songs/forced
 */
export function orderSubs(list: SubtitleTrack[], audio: string): SubtitleTrack[] {
  const secondary = secondaryEmbeddedIds(list);
  const orderMap = new Map<string, number>();
  list.forEach((t, idx) => orderMap.set(t.id, embeddedStreamIndex(t, idx)));

  const tier = (t: SubtitleTrack): number => {
    if (isSignsSub(t)) return 4;
    if (audio === 'en') {
      if (t.lang === 'eng') {
        if (t.embedded && isDubSub(t)) return 0;
        if (t.embedded && secondary.has(t.id)) return 1;
        if (!t.embedded && isDubSub(t)) return 2;
      }
      return 3;
    }
    if (t.lang === 'eng' && isDubSub(t)) return 1;
    return 0;
  };

  return [...list].sort((a, b) => {
    const ta = tier(a), tb = tier(b);
    if (ta !== tb) return ta - tb;
    if (audio === 'en' && ta === 1) {
      // Among multiple non-first unlabeled embedded tracks, prefer later ones (anime puts Full Sub first, Dub later).
      const diff = (orderMap.get(b.id) ?? 0) - (orderMap.get(a.id) ?? 0);
      if (diff) return diff;
    }
    if (audio !== 'en' && ta === 0 && a.lang === 'eng' && b.lang === 'eng') {
      // On original/Japanese audio, prefer the default/first full embedded track over secondary embedded tracks.
      const sa = secondary.has(a.id) ? 1 : 0, sb = secondary.has(b.id) ? 1 : 0;
      if (sa !== sb) return sa - sb;
    }
    const embDiff = Number(!!b.embedded) - Number(!!a.embedded);
    if (embDiff) return embDiff;
    if (a.embedded && b.embedded) {
      const idxDiff = (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0);
      if (idxDiff) return idxDiff;
    }
    const syncDiff = Number(!!b.synced) - Number(!!a.synced);
    if (syncDiff) return syncDiff;
    return b.score - a.score;
  });
}

/**
 * Anime subtitles follow the audio:
 * - what was chosen before for this series and this audio, when it exists here;
 * - Japanese audio: a regular full translation (Hebrew or English, by the default setting), not dub captions;
 * - English audio: prefer dub-matching English captions, then a full translation if none exist.
 */
export function pickAnimeSub(tracks: SubtitleTrack[], audio: 'ja' | 'en', saved: { lang: string; dub?: boolean } | undefined, preferred: 'heb' | 'eng' | 'off', uiLang: string): SubtitleTrack | null {
  const allowed = tracks.filter((t) => t.lang === 'heb' || t.lang === 'eng');
  const pick = (lang: string, dub: boolean | undefined) => {
    const candidates = allowed.filter((t) => t.lang === lang);
    const full = candidates.filter((t) => !isSignsSub(t));
    const ofLang = orderSubs(full.length ? full : candidates, audio);
    if (!ofLang.length) return null;
    if (dub === undefined) return ofLang[0];
    return ofLang.find((t) => (dub ? isDubMatch(t, candidates) : !isDubSub(t))) || null;
  };
  if (saved) {
    if (saved.lang === 'off') return null;
    if (saved.lang === 'eng') {
      const matched = pick('eng', audio === 'en');
      if (matched) return matched;
    }
    if (saved.lang === 'heb' || saved.lang === 'eng') {
      const hit = pick(saved.lang, saved.dub);
      if (hit) return hit;
    }
  }
  if (!saved && preferred === 'off') return null;
  if (audio === 'en') return pick('eng', true) || pick('eng', undefined) || pick('heb', undefined);
  const want = preferred === 'off' ? (uiLang === 'he' ? 'heb' : 'eng') : preferred;
  const other = want === 'heb' ? 'eng' : 'heb';
  return pick(want, false) || pick(other, false) || pick(want, undefined) || pick(other, undefined);
}

/**
 * Pick the subtitle track to show IMMEDIATELY:
 * - Only Hebrew or English (never Chinese/Thai/etc.).
 * - Default = Hebrew if any source has Hebrew, else English (or dub-matching English on English anime audio).
 * - Prefers ONLINE tracks first so playback shows subtitles right away while embedded extraction runs in the background.
 */
export function pickImmediateSub(
  tracks: SubtitleTrack[],
  opts: {
    audio: string;
    anime: boolean;
    saved?: { lang: string; dub?: boolean };
    preferred: 'heb' | 'eng' | 'off';
    uiLang: string;
    manualLang?: string;
    allowEmbedded?: boolean;
  },
): SubtitleTrack | null {
  const allowed = tracks.filter((t) => t.lang === 'heb' || t.lang === 'eng');
  if (!allowed.length) return null;
  const allowEmb = opts.allowEmbedded !== false;
  const pickLang = (lang: 'heb' | 'eng') => {
    const ofLang = allowed.filter((t) => t.lang === lang);
    if (!ofLang.length) return null;
    const online = ofLang.filter((t) => !t.embedded);
    const onlineFull = online.filter((t) => !isSignsSub(t));
    if (onlineFull.length) return orderSubs(onlineFull, opts.audio)[0];
    if (allowEmb) {
      const embFull = ofLang.filter((t) => t.embedded && !isSignsSub(t));
      if (embFull.length) return orderSubs(embFull, opts.audio)[0];
    }
    if (online.length) return orderSubs(online, opts.audio)[0];
    if (!allowEmb) return null;
    return orderSubs(ofLang, opts.audio)[0] || null;
  };

  if (opts.manualLang === 'off') return null;
  if (opts.manualLang === 'heb' || opts.manualLang === 'eng') {
    return pickLang(opts.manualLang);
  }
  if (opts.anime && (opts.audio === 'ja' || opts.audio === 'en')) {
    if (opts.saved?.lang === 'off') return null;
    if (!opts.saved && opts.preferred === 'off') return null;
    const desired = opts.saved?.lang === 'heb' || opts.saved?.lang === 'eng'
      ? opts.saved.lang
      : opts.audio === 'en'
        ? 'eng'
        : (opts.preferred === 'eng' ? 'eng' : 'heb');
    const fallback: 'heb' | 'eng' = desired === 'heb' ? 'eng' : 'heb';
    return pickLang(desired) || pickLang(fallback);
  }
  if (opts.preferred === 'off') return null;
  const want: 'heb' | 'eng' = opts.preferred === 'eng' ? 'eng' : 'heb';
  const other: 'heb' | 'eng' = want === 'heb' ? 'eng' : 'heb';
  return pickLang(want) || pickLang(other);
}

/** True when switching between two English tracks fixes a dub-vs-sub mismatch for `audio`. */
export function isSubDubMismatch(
  current: SubtitleTrack | null | undefined,
  candidate: SubtitleTrack | null | undefined,
  audio: string,
  allTracks: SubtitleTrack[],
): boolean {
  if (!current || !candidate || current.lang !== 'eng' || candidate.lang !== 'eng') return false;
  const curDub = isDubMatch(current, allTracks);
  const candDub = isDubMatch(candidate, allTracks);
  return audio === 'en' ? (!curDub && candDub) : (curDub && !candDub);
}

/**
 * Decide whether the auto-picker should keep `current` instead of switching to `picked`:
 * honors hand-picked subtitles on the current stream, avoids mid-playback churn on same-language tracks,
 * but ALWAYS allows switching when audio changes cause a dub-vs-sub mismatch (embedded <-> embedded or online <-> online).
 */
export function shouldKeepCurrentSub(
  current: SubtitleTrack | null,
  picked: SubtitleTrack | null,
  allTracks: SubtitleTrack[],
  opts: {
    audio: string;
    preferredLang: 'heb' | 'eng' | 'off';
    sameStreamManual: boolean;
    manualLang?: string;
    manualTrackId?: string;
    playbackStarted: boolean;
    cueLangReady: boolean;
    curFailedOrSparse: boolean;
    curLatestScore: number;
    curLatestSynced: boolean;
  },
): boolean {
  if (opts.sameStreamManual) {
    if (!current && opts.manualLang === 'off') return true;
    if (current && !opts.curFailedOrSparse && current.id === opts.manualTrackId) return true;
  }
  if (!current || !picked) return false;
  if (current.id === picked.id && current.url === picked.url) return true;

  const dubMismatch = isSubDubMismatch(current, picked, opts.audio, allTracks);
  // A late hash-matched track may upgrade an unsynced auto-picked track even after playback started.
  const syncedUpgrade = !opts.sameStreamManual && !!picked.synced && !opts.curLatestSynced;
  if (!dubMismatch && opts.playbackStarted && current.lang === picked.lang && !syncedUpgrade && !opts.curFailedOrSparse) {
    return true;
  }

  const pickedMuchBetter = !opts.sameStreamManual
    && ((picked.synced && !opts.curLatestSynced) || picked.score >= opts.curLatestScore + 20);
  if (!dubMismatch && !current.embedded && !picked.embedded && current.lang === picked.lang
    && !pickedMuchBetter && opts.cueLangReady && !opts.curFailedOrSparse) {
    return true;
  }

  if (!dubMismatch && current.embedded && current.lang === picked.lang
    && ((!picked.embedded && !picked.synced && !isSignsSub(current))
      || shouldSwitchToEmbedded(picked, current, opts.audio, allTracks, opts.preferredLang))
    && opts.cueLangReady && !opts.curFailedOrSparse) {
    return true;
  }

  return false;
}

/** Best track to select when the user clicks a language row in the subtitle menu. */
export function pickMenuSubTrack(
  orderedLangList: SubtitleTrack[],
  lang: 'heb' | 'eng',
  audio: string,
  allTracks: SubtitleTrack[],
): SubtitleTrack | undefined {
  if (lang === 'eng' && audio === 'en' && orderedLangList[0] && isDubMatch(orderedLangList[0], allTracks)) {
    return orderedLangList[0];
  }
  return orderedLangList.find((s) => !s.embedded && !isSignsSub(s)) || orderedLangList[0];
}

/**
 * Decide whether a background-extracted embedded subtitle track should replace the currently active track:
 * - Only switch when the embedded track is genuinely better:
 *   1) nothing is showing yet,
 *   2) embedded has Hebrew while online only had English (when Hebrew is preferred and not English dub audio),
 *   3) English dub case where the embedded English track matches the dub (dub/CC/SDH or secondary full track), OR
 *   4) embedded <-> embedded switch when audio changed between English dub and Japanese/original.
 */
export function shouldSwitchToEmbedded(
  current: SubtitleTrack | null,
  candidate: SubtitleTrack | null | undefined,
  audio: string,
  allTracks: SubtitleTrack[],
  preferredLang: 'heb' | 'eng' | 'off' = 'heb',
): boolean {
  if (!candidate || !candidate.embedded || isSignsSub(candidate)) return false;
  if (candidate.lang !== 'heb' && candidate.lang !== 'eng') return false;
  if (!current) return true;
  if (current.id === candidate.id) return false;
  if (current.embedded) return isSubDubMismatch(current, candidate, audio, allTracks);
  if (audio !== 'en' && candidate.lang === 'heb' && current.lang !== 'heb' && preferredLang !== 'eng') return true;
  if (audio === 'en' && candidate.lang === 'eng' && current.lang === 'eng' && isDubMatch(candidate, allTracks)) return true;
  return false;
}
