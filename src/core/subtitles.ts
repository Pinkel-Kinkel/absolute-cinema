// Subtitle decoding and parsing (SRT, WebVTT, ASS/SSA) into [{ s, e, t }] cues (seconds).
// Runs both in Node (the computer's server) and inside the app.
import { gunzipSync, unzipSync } from 'fflate';

export interface RawCue { s: number; e: number; t: string }

/** Unpacks gzip, or takes the subtitle file out of a ZIP archive. */
export function unpack(buf: Uint8Array): Uint8Array | null {
  if (buf[0] === 0x1f && buf[1] === 0x8b) return gunzipSync(buf);
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const files = unzipSync(buf, { filter: (f) => /\.(srt|vtt|ass|ssa|sub)$/i.test(f.name) });
    const names = Object.keys(files);
    const pick = names.find((n) => /\.srt$/i.test(n)) || names[0];
    return pick ? files[pick] : null;
  }
  return buf;
}

// cp1252 bytes 0x80-0x9F whose characters are not Latin-1 code points.
const CP1252_HIGH: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8a,
  '‹': 0x8b, 'Œ': 0x8c, 'Ž': 0x8e, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9a, '›': 0x9b, 'œ': 0x9c, 'ž': 0x9e, 'Ÿ': 0x9f,
};

// Reverse map covering both Latin-1 (0x00-0xFF, including C1 pass-throughs like 0x90/0x9D)
// and the 27 Windows-1252 characters mapped from 0x80-0x9F.
const CP1252_CHAR_TO_BYTE: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  for (let b = 0x00; b <= 0xff; b++) map.set(b, b);
  for (const [ch, b] of Object.entries(CP1252_HIGH)) map.set(ch.charCodeAt(0), b);
  return map;
})();

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });
const NON_ASCII_RE = /[^\x00-\x7f]/;
const C0_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const C1_CONTROL_RE = /[\x7f-\x9f]/;
const NON_LATIN_SCRIPT_RE = /[\u0370-\u1fff\u3040-\u9fff\uac00-\ud7af]/;
const SUBS_STREMIO_HOST_RE = /^subs\d*\.strem\.io$/i;
const SUBENCODING_SEGMENT = '/subencoding-stremio-utf8/';

/** True when `bytes` is strictly valid UTF-8 (ignoring an optional UTF-8 BOM). */
export function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    utf8FatalDecoder.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Strips Stremio's `/subencoding-stremio-utf8/` re-encoding proxy segment from `subs*.strem.io` URLs
 * so callers can fetch the untouched original bytes instead of double-encoded text; null for other URLs.
 */
export function stripStremioSubEncoding(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!SUBS_STREMIO_HOST_RE.test(parsed.hostname)) return null;
  if (!parsed.pathname.includes(SUBENCODING_SEGMENT)) return null;
  parsed.pathname = parsed.pathname.replace(SUBENCODING_SEGMENT, '/');
  return parsed.toString();
}

function decodeOnceCp1252Utf8(text: string): string | null {
  if (!text || !NON_ASCII_RE.test(text)) return null;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const b = CP1252_CHAR_TO_BYTE.get(text.charCodeAt(i));
    if (b === undefined) return null;
    bytes[i] = b;
  }
  try {
    const decoded = utf8FatalDecoder.decode(bytes);
    return decoded !== text ? decoded : null;
  } catch {
    return null;
  }
}

function isCleanRepair(original: string, repaired: string): boolean {
  if (repaired === original) return false;
  if (C1_CONTROL_RE.test(repaired)) return false;
  if (C0_CONTROL_RE.test(repaired) && !C0_CONTROL_RE.test(original)) return false;
  return true;
}

function repairWholeCp1252Utf8(text: string): string | null {
  const pass1 = decodeOnceCp1252Utf8(text);
  if (!pass1) return null;
  // Allow a second pass for double-double encoding (whose intermediate form may contain C1 bytes like 0x90/0x9D).
  const pass2 = decodeOnceCp1252Utf8(pass1);
  if (pass2 && isCleanRepair(text, pass2)) return pass2;
  return isCleanRepair(text, pass1) ? pass1 : null;
}

/**
 * Reverses UTF-8-decoded-as-CP1252/Latin-1 double-encoding (e.g. '×©×œ×•×' -> 'שלום',
 * 'CafÃ©' -> 'Café'). Already-valid Hebrew, French, English, etc. are left completely untouched.
 */
export function repairUtf8Mojibake(text: string): string {
  if (!text || !NON_ASCII_RE.test(text)) return text;
  const whole = repairWholeCp1252Utf8(text);
  if (whole !== null) return whole;

  // Mixed-file fallback (e.g. a real '♪' alongside mangled lines): only when no Hebrew is already present
  // and at least one line cleanly decodes to a non-Latin script (Hebrew, Arabic, Cyrillic, Greek, CJK).
  if (!text.includes('\n') || /[֐-׿]/.test(text)) return text;
  let repairedLines = 0;
  let hasScriptHit = false;
  const out = text.split('\n').map((line) => {
    const fixed = repairWholeCp1252Utf8(line);
    if (fixed !== null) {
      repairedLines++;
      if (NON_LATIN_SCRIPT_RE.test(fixed)) hasScriptHit = true;
      return fixed;
    }
    return line;
  });
  return repairedLines > 0 && hasScriptHit ? out.join('\n') : text;
}

/**
 * A Windows-1255 Hebrew file that someone along the way (often a subtitle proxy) read as Windows-1252
 * arrives as valid text like 'ìà éëåì'. Hebrew letters are bytes 0xE0-0xFA there, so when most letters
 * fall in à-ú and none are Hebrew, turn the characters back into bytes and read them as Windows-1255.
 */
export function repairHebrewMojibake(text: string): string {
  if (/[֐-׿]/.test(text)) return text;
  const sample = text.slice(0, 20000);
  const moji = (sample.match(/[à-ú]/g) || []).length;
  const letters = (sample.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (moji < 20 || moji < letters * 0.5) return text;
  const bytes = new Uint8Array(text.length);
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    bytes[n++] = c < 0x100 ? c : CP1252_HIGH[ch] ?? 0x3f;
  }
  const fixed = new TextDecoder('windows-1255').decode(bytes.subarray(0, n));
  return /[֐-׿]/.test(fixed) ? fixed : text;
}

export function decodeSubtitleBytes(buf: Uint8Array, lang = ''): string {
  return repairHebrewMojibake(repairUtf8Mojibake(decodeSubtitleBytesRaw(buf, lang)));
}

function decodeSubtitleBytesRaw(buf: Uint8Array, lang: string): string {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return new TextDecoder('utf-8').decode(buf.subarray(3));
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return utf8FatalDecoder.decode(buf);
  } catch {
    const l = lang.toLowerCase();
    const enc = l.startsWith('he') || l === 'iw' ? 'windows-1255'
      : l.startsWith('ar') ? 'windows-1256'
      : l.startsWith('ru') || l.startsWith('bg') || l.startsWith('uk') ? 'windows-1251'
      : l.startsWith('el') || l.startsWith('gr') ? 'windows-1253'
      : l.startsWith('tr') ? 'windows-1254'
      : 'windows-1252';
    try { return new TextDecoder(enc).decode(buf); } catch { return new TextDecoder('latin1').decode(buf); }
  }
}

function toSeconds(h: string | number, m: string, s: string, ms: string) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(String(ms).padEnd(3, '0').slice(0, 3)) / 1000;
}

export function cleanText(t: string) {
  return t
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\{\\[^}]*\}/g, '') // ASS override tags: {\an8}, {\i1} ...
    .replace(/\{an?\d\}/gi, '') // {an8} without the backslash
    // keep only <i>, <b>, <u> (any case, extra attributes dropped), strip <font ...> and the rest
    .replace(/<(\/?)([a-z][a-z0-9]*)\b[^<>\n]*>/gi, (_m, close: string, name: string) => /^[ibu]$/i.test(name) ? `<${close}${name.toLowerCase()}>` : '')
    .replace(/\\N/gi, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

/**
 * Many Hebrew subtitle files were written for players without right-to-left support, so the
 * full stop sits at the start of the line (".שלום"). Move it back to the end.
 */
const PUNCT = '.,!?:;…';
const DASH = '-–—';
export function fixHebrewLine(line: string): string {
  // invisible direction marks (RLE/PDF/RLM…) that some files wrap lines in would hide a misplaced "."
  line = line.replace(/[‎‏‪-‮⁦-⁩]/g, '');
  // <i>/<b>/<u> tags around the text stay where they are
  const m = /^((?:<[ibu]>)*)([\s\S]*?)((?:<\/[ibu]>)*)$/.exec(line);
  if (!m) return line;
  let [, open, core, close] = m;
  if (!/[֐-׿]/.test(core)) return line;
  let dash = '';
  let punct = '';
  const lead = new RegExp(`^[${DASH}${PUNCT}\\s]+`).exec(core);
  if (lead) {
    punct = lead[0].replace(new RegExp(`[^${PUNCT}]`, 'g'), '');
    if (new RegExp(`[${DASH}]`).test(lead[0])) dash = '-';
    core = core.slice(lead[0].length);
  }
  // "סליחה.-": punctuation then a dash at the end of the line is a misplaced leading dash
  const trail = new RegExp(`^([\\s\\S]*?[${PUNCT}])\\s*[${DASH}]\\s*$`).exec(core);
  if (trail) { core = trail[1]; dash = '-'; }
  else if (punct) { // \".לא, סליחה-\": punctuation in front means the whole line is visually reversed
    const t2 = new RegExp(`^([\\s\\S]*?)\\s*[${DASH}]\\s*$`).exec(core);
    if (t2) { core = t2[1]; dash = '-'; }
  }
  if (!punct && !trail) return line; // nothing misplaced (a normal leading dash is fine)
  return open + dash + core + punct + close;
}

export function fixHebrewPunctuation(cues: RawCue[]): RawCue[] {
  return cues.map((c) => ({ ...c, t: c.t.split('\n').map(fixHebrewLine).join('\n') }));
}

export function parseSubtitles(text: string): RawCue[] {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\s*\[Script Info\]/i.test(text) || /\n\[Events\]/i.test(text)) return parseAss(text);
  if (/^\s*\{\d+\}\{\d*\}/.test(text)) return parseMicroDvd(text);
  return parseSrtVtt(text);
}

// "00:01:02,500 --> 00:01:04,000"; ms may follow a comma, dot or colon; hours optional; an index may share the line
const TS = /^\s*(?:\d+[ \t]+)?(?:(\d+):)?(\d{1,2}):(\d{2})[,.:](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[,.:](\d{1,3})/;

function parseSrtVtt(text: string): RawCue[] {
  const cues: RawCue[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = TS.exec(lines[i]);
    if (!m) continue;
    const s = toSeconds(m[1] || 0, m[2], m[3], m[4]);
    const e = toSeconds(m[5] || 0, m[6], m[7], m[8]);
    // text runs to a blank line or the next timestamp (some files lack the blank lines)
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].trim() !== '' && !TS.test(lines[j]); j++) {
      if (/^\d+\s*$/.test(lines[j]) && j + 1 < lines.length && TS.test(lines[j + 1])) break; // next cue's index
      body.push(lines[j]);
    }
    i = j - 1;
    const t = cleanText(body.join('\n'));
    if (t && e > s) cues.push({ s, e, t });
  }
  cues.sort((a, b) => a.s - b.s);
  return cues;
}

// MicroDVD / .sub: {start}{end}text in frames, "|" breaks the line; "{1}{1}23.976" may give the frame rate
function parseMicroDvd(text: string): RawCue[] {
  const rows: { a: number; b: number; t: string }[] = [];
  let fps = 23.976;
  for (const line of text.split('\n')) {
    const m = /^\s*\{(\d+)\}\{(\d*)\}(.*)$/.exec(line);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a + 72;
    if (!rows.length && a <= 1 && b <= 1 && /^\s*\d+(\.\d+)?\s*$/.test(m[3])) { fps = Number(m[3]) || fps; continue; }
    rows.push({ a, b, t: m[3] });
  }
  const cues: RawCue[] = [];
  for (const r of rows) {
    const italic = /^\s*\{y:[^}]*i[^}]*\}/i.test(r.t);
    let t = r.t.replace(/\{[a-z]:[^}]*\}/gi, '').replace(/\|/g, '\n');
    if (italic) t = `<i>${t}</i>`;
    t = cleanText(t);
    const s = r.a / fps;
    const e = r.b / fps;
    if (t && e > s) cues.push({ s, e, t });
  }
  cues.sort((a, b) => a.s - b.s);
  return cues;
}

function parseAss(text: string): RawCue[] {
  const cues: RawCue[] = [];
  let format: string[] | null = null;
  let inEvents = false;
  for (const line of text.split('\n')) {
    if (/^\[Events\]/i.test(line)) { inEvents = true; continue; }
    if (/^\[/.test(line)) { inEvents = false; continue; }
    if (!inEvents) continue;
    if (/^Format:/i.test(line)) { format = line.slice(7).split(',').map((x) => x.trim().toLowerCase()); continue; }
    if (/^Dialogue:/i.test(line) && format) {
      const f = format;
      const parts = line.slice(9).split(',');
      const textIdx = f.indexOf('text');
      const fields = parts.slice(0, textIdx);
      fields.push(parts.slice(textIdx).join(','));
      const get = (k: string) => fields[f.indexOf(k)] || '';
      const parseT = (v: string) => {
        const mm = /(\d+):(\d+):(\d+)[.:](\d+)/.exec(v.trim());
        return mm ? Number(mm[1]) * 3600 + Number(mm[2]) * 60 + Number(mm[3]) + Number(mm[4].padEnd(2, '0').slice(0, 2)) / 100 : NaN;
      };
      const s = parseT(get('start'));
      const e = parseT(get('end'));
      const t = cleanText(get('text'));
      if (t && e > s) cues.push({ s, e, t });
    }
  }
  cues.sort((a, b) => a.s - b.s);
  return cues;
}

export interface ProgressiveVttParser {
  push(chunk: string): RawCue[];
  flush(): RawCue[];
}

/**
 * Incremental WebVTT/SRT parser for streaming /api/subextract responses:
 * emits parsed cues as soon as blank-line-terminated blocks arrive so the first minutes display immediately.
 */
export function createProgressiveVttParser(lang = ''): ProgressiveVttParser {
  let buf = '';
  let hebrew = lang.toLowerCase().startsWith('he');
  const parseBlock = (text: string): RawCue[] => {
    if (!text.trim()) return [];
    const fixed = repairHebrewMojibake(repairUtf8Mojibake(text));
    if (!hebrew && /[֐-׿]/.test(fixed)) hebrew = true;
    const cues = parseSrtVtt(fixed);
    return hebrew && cues.length ? fixHebrewPunctuation(cues) : cues;
  };
  return {
    push(chunk: string): RawCue[] {
      if (!chunk) return [];
      buf += chunk.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const cut = buf.lastIndexOf('\n\n');
      if (cut < 0) return [];
      const ready = buf.slice(0, cut + 2);
      buf = buf.slice(cut + 2);
      return parseBlock(ready);
    },
    flush(): RawCue[] {
      if (!buf.trim()) { buf = ''; return []; }
      const rest = buf;
      buf = '';
      return parseBlock(rest);
    },
  };
}

/** Bytes of a subtitle file (any packing, any encoding) to cues ready to show. */
export function subtitleCues(raw: Uint8Array, lang: string): RawCue[] {
  const buf = unpack(raw);
  if (!buf) throw new Error('empty archive');
  const text = decodeSubtitleBytes(buf, lang);
  let cues = parseSubtitles(text);
  if (lang.startsWith('he') || /[֐-׿]/.test(text.slice(0, 4000))) cues = fixHebrewPunctuation(cues);
  return cues;
}

// ---------- OpenSubtitles hash ----------
// file size + the sum of the 64-bit little-endian words of the first and last 64 KiB.
export function osHashFromBuffers(size: number, head: Uint8Array, tail: Uint8Array) {
  let hash = BigInt(size);
  const mask = (BigInt(1) << BigInt(64)) - BigInt(1);
  for (const buf of [head, tail]) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i + 8 <= buf.length; i += 8) hash = (hash + dv.getBigUint64(i, true)) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}
