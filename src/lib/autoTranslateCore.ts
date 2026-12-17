// Pure subtitle auto-translation engine core: batch planning, progressive priority ordering,
// cue formatting preservation (line breaks & <i>/<b>/<u>), deterministic cache hashing,
// Gemini prompt/response handling, and sentinel-aligned Google Translate chunking.
// Zero React/DOM/Vite dependencies so unit tests run directly in Node.
import type { Cue } from '../types.ts';
import { fixHebrewPunctuation } from '../core/subtitles.ts';

export type TranslationEngine = 'gemini' | 'google' | 'custom';

export interface TranslateBatchInput {
  texts: string[];
  prevContext?: string[];
  nextContext?: string[];
  from: string;
  to: string;
  title?: string;
  signal?: AbortSignal;
  reportEngine?: (engine: TranslationEngine) => void;
}

export type BatchTranslator = (input: TranslateBatchInput) => Promise<string[]>;

export interface TranslateProgress {
  cues: Cue[];
  done: number;
  total: number;
  complete: boolean;
  cached: boolean;
  engine: TranslationEngine;
  batchIndices?: number[];
}

export interface CachedTranslation {
  key: string;
  cues: Cue[];
  from: string;
  to: string;
  engine: TranslationEngine;
  complete: boolean;
  translatedCount: number;
  /** Present when complete === false: indices that have already been translated. */
  translatedIndices?: number[];
  updatedAt: number;
}

export interface TranslationCache {
  get(key: string): Promise<CachedTranslation | null>;
  set(entry: CachedTranslation): Promise<void>;
}

export interface CacheKeyInput {
  engine?: TranslationEngine;
  titleId?: string;
  release?: string;
  sourceTrackId?: string;
  from?: string;
  to?: string;
  cues: readonly Cue[];
}

export interface PlannedBatch {
  index: number;
  start: number;
  end: number;
  prevContextIndices: number[];
  nextContextIndices: number[];
}

export interface TranslateCuesCoreOptions {
  from?: string;
  to?: string;
  priorityTime?: number;
  getPriorityTime?: () => number;
  onProgress?: (progress: TranslateProgress) => void;
  signal?: AbortSignal;
  title?: string;
  titleId?: string;
  release?: string;
  sourceTrackId?: string;
  cacheKey?: string;
  cache?: TranslationCache | null;
  batchSize?: number;
  contextSize?: number;
  concurrency?: number;
  engineName?: TranslationEngine;
  translateBatch: BatchTranslator;
  fallbackEngineName?: TranslationEngine;
  fallbackTranslateBatch?: BatchTranslator;
}

export const DEFAULT_BATCH_SIZE = 40;
export const DEFAULT_CONTEXT_SIZE = 4;
export const DEFAULT_CONCURRENCY = 2;
export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
// gemini-2.x were retired (404): every translation silently fell back to free Google Translate.
// 3.8 Flash with low thinking (~4 s a call) translates; 3.5 Flash-Lite is the quick backup.
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'] as const;

/** Thinking settings per model: unlimited thinking makes 3.8 Flash take ~45 s; 'minimal' is refused by it. */
export function geminiThinking(model: string): Record<string, unknown> | undefined {
  if (/lite/.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-3/.test(model)) return { thinkingLevel: 'low' };
  if (model.includes('2.5')) return { thinkingBudget: 0 };
  return undefined;
}

// ---------- language helpers ----------

const LANG_NORM: Record<string, string> = {
  he: 'he', heb: 'he', iw: 'he', hebrew: 'he',
  en: 'en', eng: 'en', english: 'en',
  ja: 'ja', jpn: 'ja', jp: 'ja', japanese: 'ja',
  es: 'es', spa: 'es', spanish: 'es',
  fr: 'fr', fre: 'fr', fra: 'fr', french: 'fr',
  de: 'de', ger: 'de', deu: 'de', german: 'de',
  ru: 'ru', rus: 'ru', russian: 'ru',
  ko: 'ko', kor: 'ko', korean: 'ko',
  zh: 'zh', zho: 'zh', chi: 'zh', chinese: 'zh',
  ar: 'ar', ara: 'ar', arabic: 'ar',
  it: 'it', ita: 'it', italian: 'it',
  pt: 'pt', por: 'pt', portuguese: 'pt',
  tr: 'tr', tur: 'tr', turkish: 'tr',
  pl: 'pl', pol: 'pl', polish: 'pl',
  nl: 'nl', nld: 'nl', dut: 'nl', dutch: 'nl',
  uk: 'uk', ukr: 'uk', ukrainian: 'uk',
  auto: 'auto',
};

const LANG_NAMES: Record<string, string> = {
  he: 'Hebrew',
  en: 'English',
  ja: 'Japanese',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  ru: 'Russian',
  ko: 'Korean',
  zh: 'Chinese',
  ar: 'Arabic',
  it: 'Italian',
  pt: 'Portuguese',
  tr: 'Turkish',
  pl: 'Polish',
  nl: 'Dutch',
  uk: 'Ukrainian',
};

export function normalizeTranslateLang(lang?: string): string {
  const raw = String(lang || '').trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return 'auto';
  if (LANG_NORM[raw]) return LANG_NORM[raw];
  const primary = raw.split('-')[0];
  return LANG_NORM[primary] || (primary.length === 2 ? primary : 'auto');
}

export function toGoogleLangCode(lang?: string): string {
  const norm = normalizeTranslateLang(lang);
  if (norm === 'he') return 'iw';
  if (norm === 'zh') return 'zh-CN';
  return norm;
}

export function langDisplayName(lang: string): string {
  const norm = normalizeTranslateLang(lang);
  return LANG_NAMES[norm] || (norm === 'auto' ? 'the source language' : norm);
}

// ---------- deterministic hashing for cache keys ----------

export function hashString64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 15;
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function hashSourceCues(cues: readonly Cue[]): string {
  const parts: string[] = [String(cues.length)];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    parts.push(`${Math.round(c.s * 10)}:${Math.round(c.e * 10)}:${c.t}`);
  }
  return hashString64(parts.join('\u001f'));
}

export function buildTranslationCacheKey(input: CacheKeyInput): string {
  const to = normalizeTranslateLang(input.to || 'he');
  const from = normalizeTranslateLang(input.from || 'auto');
  const titleId = (input.titleId || '').trim();
  const release = (input.release || '').trim().toLowerCase();
  const sourceTrackId = (input.sourceTrackId || '').trim();
  const contentHash = hashSourceCues(input.cues);
  const combined = [titleId, release, sourceTrackId, from, to, input.engine || 'custom', contentHash].join('|');
  const digest = hashString64(combined);
  const safeTitle = titleId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 32) || 'track';
  return `v2_${to}_${safeTitle}_${digest}`;
}

// ---------- formatting & HTML tag preservation ----------

const LETTER_RE = /\p{L}/u;
const OUTER_TAG_RE = /^<([ibu])>([\s\S]*)<\/\1>$/i;
const DIALOGUE_LINE_RE = /^\s*[-–—]\s*\S/;

/**
 * Hearing-impaired captions ("[NARRATOR] And then…", "[snickering]", "(EREN) Run!") are the English file's
 * notes, not dialogue: Hebrew subtitles never carry them, and the translator kept them only some of the time.
 * Speaker labels and bracketed sounds go; a line that was only a sound becomes empty (nothing shown).
 */
export function stripHearingTags(text: string): string {
  if (!text) return text;
  return text
    .split('\n')
    .map((line) => line
      .replace(/\[[^\]\n]{1,40}\]\s*/g, '')
      .replace(/^(\s*(?:<[ibu]>)?\s*-?\s*)\(([A-Z][A-Z .'-]{1,30})\)\s*/, '$1')
      .replace(/^(\s*(?:<[ibu]>)?\s*-?\s*)[A-Z][A-Z .'-]{2,24}:\s+/, '$1')
      .replace(/^\s*\((?:[^)\n]{1,40})\)\s*$/, '')
      .replace(/\s{2,}/g, ' ')
      .trimEnd())
    .filter((line) => line.replace(/<\/?[ibu]>|[-\s]/gi, '') !== '' || false)
    .join('\n');
}

export function hasTranslatableText(text: string): boolean {
  const stripped = text.replace(/<\/?[ibu]>/gi, '').trim();
  return LETTER_RE.test(stripped);
}

export interface CueStyleInfo {
  outerTags: Array<'i' | 'b' | 'u'>;
  lineTags: Array<Array<'i' | 'b' | 'u'>>;
  plainText: string;
  isDialogue: boolean;
  sourceLines: number;
}

function stripOuterTags(raw: string): { tags: Array<'i' | 'b' | 'u'>; inner: string } {
  const tags: Array<'i' | 'b' | 'u'> = [];
  let cur = raw.trim();
  while (tags.length < 3) {
    const m = OUTER_TAG_RE.exec(cur);
    if (!m) break;
    const tag = m[1].toLowerCase() as 'i' | 'b' | 'u';
    // Ensure the opening tag really closes at the end and isn't `<i>a</i> and <i>b</i>`
    const inner = m[2];
    const closeIdx = inner.search(new RegExp(`</${tag}>`, 'i'));
    const openIdx = inner.search(new RegExp(`<${tag}>`, 'i'));
    if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) break;
    tags.push(tag);
    cur = inner.trim();
  }
  return { tags, inner: cur };
}

function wrapTags(text: string, tags: readonly ('i' | 'b' | 'u')[]): string {
  let out = text;
  for (let i = tags.length - 1; i >= 0; i--) {
    const tag = tags[i];
    out = `<${tag}>${out}</${tag}>`;
  }
  return out;
}

export function extractCueFormatting(raw: string): CueStyleInfo {
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  const outer = stripOuterTags(normalized);
  const rawLines = outer.inner.split('\n').map((l) => l.trim()).filter(Boolean);
  const lineResults = rawLines.map((l) => stripOuterTags(l));

  // If every line is wrapped in the exact same tag (e.g. `<i>Line 1</i>\n<i>Line 2</i>`), hoist it to outerTags.
  let outerTags = [...outer.tags];
  let lineTags = lineResults.map((r) => r.tags);
  if (rawLines.length > 1 && lineTags.every((t) => t.length > 0)) {
    while (lineTags.every((t) => t.length > 0 && t[0] === lineTags[0][0])) {
      const common = lineTags[0][0];
      if (!outerTags.includes(common)) outerTags.push(common);
      lineTags = lineTags.map((t) => t.slice(1));
    }
  }

  const plainLines = lineResults.map((r) => r.inner);
  const isDialogue = plainLines.length >= 2 && plainLines.filter((l) => DIALOGUE_LINE_RE.test(l)).length >= 2;
  return {
    outerTags,
    lineTags,
    plainText: plainLines.join('\n'),
    isDialogue,
    sourceLines: plainLines.length,
  };
}

export function sanitizeSubtitleHtml(raw: string): string {
  let text = String(raw || '').replace(/\r\n?/g, '\n');
  // Convert stray markdown emphasis from LLMs when no HTML tags are present
  if (!/<\/?[ibu]>/i.test(text)) {
    text = text
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,!?:;)]|$)/g, '$1<i>$2</i>');
  }
  // Keep only <i>, <b>, <u> tags (lowercase, no attributes) and <br> -> newline
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(\/?)\s*([a-z][a-z0-9]*)\b[^<>\n]*>/gi, (_m, slash: string, name: string) =>
      /^[ibu]$/i.test(name) ? `<${slash}${name.toLowerCase()}>` : '',
    );

  // Balance unclosed/stray <i>, <b>, <u> tags
  const stack: string[] = [];
  let balanced = '';
  const tokenRe = /<(\/?)([ibu])>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text))) {
    balanced += text.slice(last, m.index);
    const isClose = m[1] === '/';
    const tag = m[2];
    if (!isClose) {
      stack.push(tag);
      balanced += `<${tag}>`;
    } else {
      const idx = stack.lastIndexOf(tag);
      if (idx !== -1) {
        while (stack.length > idx) {
          balanced += `</${stack.pop()}>`;
        }
      }
    }
    last = m.index + m[0].length;
  }
  balanced += text.slice(last);
  while (stack.length) balanced += `</${stack.pop()}>`;

  return balanced
    .split('\n')
    .map((l) => l.replace(/[ \t]{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export function wrapSubtitleLine(line: string, maxChars = 44): string {
  const visibleLen = line.replace(/<\/?[ibu]>/g, '').length;
  if (visibleLen <= maxChars || line.includes('\n')) return line;
  // Don't split inside inline tags — peel outer tags first
  const { tags, inner } = stripOuterTags(line);
  if (/<\/?[ibu]>/.test(inner)) return line;
  const words = inner.split(/\s+/).filter(Boolean);
  if (words.length < 3) return line;
  const target = inner.length / 2;
  let bestSplit = -1;
  let bestDist = Infinity;
  let len = 0;
  for (let i = 0; i < words.length - 1; i++) {
    len += words[i].length + (i > 0 ? 1 : 0);
    const dist = Math.abs(len - target);
    if (dist < bestDist) {
      bestDist = dist;
      bestSplit = i + 1;
    }
  }
  if (bestSplit <= 0 || bestSplit >= words.length) return line;
  const a = words.slice(0, bestSplit).join(' ');
  const b = words.slice(bestSplit).join(' ');
  return wrapTags(`${a}\n${b}`, tags);
}

export function restoreCueFormatting(sourceText: string, translatedText: string): string {
  const punctuated = fixHebrewPunctuation([{ s: 0, e: 1, t: translatedText }])[0].t;
  const cleaned = sanitizeSubtitleHtml(punctuated);
  if (!cleaned) return sourceText;
  const style = extractCueFormatting(sourceText);

  let out = cleaned;
  // Re-apply outer tags if source was fully wrapped and translator dropped them
  if (style.outerTags.length > 0) {
    const curOuter = stripOuterTags(out);
    const missing = style.outerTags.filter((t) => !curOuter.tags.includes(t));
    if (missing.length > 0) {
      out = wrapTags(out, missing);
    }
  } else if (style.lineTags.some((t) => t.length > 0)) {
    const outLines = out.split('\n');
    if (outLines.length === style.lineTags.length) {
      out = outLines
        .map((line, i) => {
          const want = style.lineTags[i];
          if (!want.length) return line;
          const cur = stripOuterTags(line);
          const missing = want.filter((t) => !cur.tags.includes(t));
          return missing.length ? wrapTags(line, missing) : line;
        })
        .join('\n');
    }
  }

  // Wrap overly long single lines so they fit neatly on screen
  if (!out.includes('\n')) {
    out = wrapSubtitleLine(out, 44);
  }
  return out;
}

// ---------- Google Translate sentinel chunking ----------

const GOOGLE_CHUNK_CHAR_LIMIT = 1100;
const GOOGLE_CHUNK_MAX_ITEMS = 18;

function pickSentinelPrefix(texts: readonly string[]): string {
  const joined = texts.join('\n');
  for (let base = 907; base < 999; base++) {
    const p = String(base);
    if (!joined.includes(p + '0')) return p;
  }
  return '99173';
}

function splitSentinelOutput(translated: string, prefix: string, count: number): string[] | null {
  if (count === 1) return [translated.trim()];
  const re = new RegExp(`\\s*${prefix}(\\d{3})\\s*`, 'g');
  const markers: Array<{ idx: number; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(translated))) {
    markers.push({ idx: Number(m[1]), start: m.index, end: m.index + m[0].length });
  }
  if (markers.length !== count - 1) return null;
  for (let i = 0; i < markers.length; i++) {
    if (markers[i].idx !== i + 1) return null;
  }
  const out: string[] = [];
  let pos = 0;
  for (const mk of markers) {
    out.push(translated.slice(pos, mk.start).trim());
    pos = mk.end;
  }
  out.push(translated.slice(pos).trim());
  return out;
}

/**
 * Translates an array of subtitle strings via a single-text translator (such as Google Translate's
 * free endpoint) while preserving cue alignment, line breaks, and <i>/<b>/<u> formatting.
 */
export async function translateBatchWithSentinel(
  texts: readonly string[],
  translateChunk: (joined: string) => Promise<string>,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!texts.length) return [];
  const out = [...texts];
  const jobs: Array<{ idx: number; prepared: string; isDialogue: boolean; lines?: string[] }> = [];

  for (let i = 0; i < texts.length; i++) {
    if (!hasTranslatableText(texts[i])) continue;
    const style = extractCueFormatting(texts[i]);
    // Strip inline tags for Google Translate (outer/line tags are restored afterward via restoreCueFormatting)
    const cleanPlain = style.plainText.replace(/<\/?[ibu]>/gi, '').trim();
    if (!cleanPlain) continue;
    if (style.isDialogue) {
      jobs.push({ idx: i, prepared: cleanPlain, isDialogue: true, lines: cleanPlain.split('\n') });
    } else {
      // Join wrapped non-dialogue lines into one sentence so translation doesn't break mid-clause
      jobs.push({ idx: i, prepared: cleanPlain.replace(/\n+/g, ' '), isDialogue: false });
    }
  }

  async function runChunk(slice: typeof jobs): Promise<void> {
    if (signal?.aborted) throw makeAbortError();
    if (!slice.length) return;
    if (slice.length === 1) {
      const item = slice[0];
      const translated = await translateChunk(item.prepared);
      out[item.idx] = restoreCueFormatting(texts[item.idx], translated || texts[item.idx]);
      return;
    }
    const prefix = pickSentinelPrefix(slice.map((j) => j.prepared));
    const joined = slice.map((j, i) => (i === 0 ? j.prepared : `\n\n${prefix}${String(i).padStart(3, '0')}\n\n${j.prepared}`)).join('');
    const translated = await translateChunk(joined);
    const parts = splitSentinelOutput(translated, prefix, slice.length);
    if (parts && parts.length === slice.length && parts.every((p) => p.length > 0)) {
      for (let i = 0; i < slice.length; i++) {
        out[slice[i].idx] = restoreCueFormatting(texts[slice[i].idx], parts[i]);
      }
      return;
    }
    // Sentinel got altered or dropped: binary split down to guarantee 100% cue alignment
    const mid = Math.floor(slice.length / 2);
    await runChunk(slice.slice(0, mid));
    await runChunk(slice.slice(mid));
  }

  let cur: typeof jobs = [];
  let curLen = 0;
  for (const job of jobs) {
    const addLen = job.prepared.length + 14;
    if (cur.length > 0 && (cur.length >= GOOGLE_CHUNK_MAX_ITEMS || curLen + addLen > GOOGLE_CHUNK_CHAR_LIMIT)) {
      await runChunk(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(job);
    curLen += addLen;
  }
  if (cur.length) await runChunk(cur);
  return out;
}

// ---------- Gemini prompt & response parsing ----------

export function buildGeminiRequestBody(opts: {
  texts: readonly string[];
  prevContext?: readonly string[];
  nextContext?: readonly string[];
  from?: string;
  to?: string;
  title?: string;
  model?: string;
}) {
  const fromName = langDisplayName(opts.from || 'auto');
  const toNorm = normalizeTranslateLang(opts.to || 'he');
  const toName = langDisplayName(toNorm);
  const isHe = toNorm === 'he';

  const systemText = [
    `You are an expert film and TV subtitle translator translating from ${fromName} to natural, idiomatic ${toName}.`,
    isHe
      ? 'Use natural spoken Israeli Hebrew. Keep character/place names consistent and accurately transliterated. Match the speaker tone, slang, and gender from context.'
      : 'Keep character and place names consistent and match the speaker tone and register.',
    'Keep subtitle lines concise and easy to read on screen (max ~42 characters per line, max 2 lines).',
    'Preserve line breaks (\\n), especially two-speaker dialogue dashes ("- ...\\n- ..."), and preserve HTML formatting tags (<i>, <b>, <u>). Do not add new tags.',
    'Return ONLY a valid JSON object mapping each string index key ("0", "1", ...) to its translated string. Keep every key from the input; never merge or skip cues; never include context lines in the output.',
  ].join(' ');

  const payload: Record<string, unknown> = {};
  if (opts.title) payload.title = opts.title;
  if (opts.prevContext?.length) payload.previous_context_readonly = opts.prevContext;
  const cuesObj: Record<string, string> = {};
  for (let i = 0; i < opts.texts.length; i++) cuesObj[String(i)] = opts.texts[i];
  payload.cues_to_translate = cuesObj;
  if (opts.nextContext?.length) payload.next_context_readonly = opts.nextContext;

  const model = opts.model || GEMINI_MODELS[0];
  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
    responseMimeType: 'application/json',
  };
  const thinking = geminiThinking(model);
  if (thinking) generationConfig.thinkingConfig = thinking;

  return {
    systemInstruction: { parts: [{ text: systemText }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
    generationConfig,
  };
}

export function extractGeminiResponseText(payload: any): string {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p: any) => typeof p?.text === 'string' && !p?.thought)
    .map((p: any) => p.text)
    .join('');
}

export function parseGeminiBatchResponse(raw: unknown, expectedCount: number): Array<string | null> | null {
  let text = typeof raw === 'string' ? raw : extractGeminiResponseText(raw);
  text = text.trim();
  if (!text) return null;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1].trim();

  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Try extracting the outermost JSON object/array if stray prose leaked around it
    const objStart = text.indexOf('{');
    const objEnd = text.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try { parsed = JSON.parse(text.slice(objStart, objEnd + 1)); } catch { return null; }
    } else {
      return null;
    }
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const inner = parsed.translations && typeof parsed.translations === 'object' ? parsed.translations : parsed;
    if (Array.isArray(inner)) parsed = inner;
    else {
      const out: Array<string | null> = Array(expectedCount).fill(null);
      let hits = 0;
      for (let i = 0; i < expectedCount; i++) {
        const v = inner[String(i)] ?? inner[i];
        if (typeof v === 'string' && v.trim()) {
          out[i] = v;
          hits++;
        }
      }
      return hits > 0 ? out : null;
    }
  }

  if (Array.isArray(parsed)) {
    const out: Array<string | null> = Array(expectedCount).fill(null);
    let hits = 0;
    if (parsed.every((x) => typeof x === 'string')) {
      if (parsed.length !== expectedCount) return null;
      for (let i = 0; i < expectedCount; i++) {
        if (parsed[i].trim()) { out[i] = parsed[i]; hits++; }
      }
      return hits > 0 ? out : null;
    }
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const idx = Number(entry.i ?? entry.index ?? entry.id);
      const val = entry.t ?? entry.text ?? entry.translation;
      if (Number.isInteger(idx) && idx >= 0 && idx < expectedCount && typeof val === 'string' && val.trim()) {
        out[idx] = val;
        hits++;
      }
    }
    return hits > 0 ? out : null;
  }

  return null;
}

// ---------- batch planning & priority ordering ----------

export function planBatches(
  cues: readonly Cue[],
  opts: { batchSize?: number; contextSize?: number } = {},
): PlannedBatch[] {
  const batchSize = Math.max(1, Math.min(80, Math.round(opts.batchSize ?? DEFAULT_BATCH_SIZE)));
  const contextSize = Math.max(0, Math.min(10, Math.round(opts.contextSize ?? DEFAULT_CONTEXT_SIZE)));
  const batches: PlannedBatch[] = [];
  for (let start = 0, index = 0; start < cues.length; start += batchSize, index++) {
    const end = Math.min(cues.length, start + batchSize);
    const prevContextIndices: number[] = [];
    for (let i = Math.max(0, start - contextSize); i < start; i++) prevContextIndices.push(i);
    const nextContextIndices: number[] = [];
    for (let i = end; i < Math.min(cues.length, end + contextSize); i++) nextContextIndices.push(i);
    batches.push({ index, start, end, prevContextIndices, nextContextIndices });
  }
  return batches;
}

export function findBatchForTime(cues: readonly Cue[], batches: readonly PlannedBatch[], timeSec: number): number {
  if (!batches.length) return 0;
  if (!Number.isFinite(timeSec) || timeSec <= 0) return 0;
  // Find first cue whose end >= timeSec
  let cueIdx = cues.length - 1;
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].e >= timeSec) { cueIdx = i; break; }
  }
  for (let b = 0; b < batches.length; b++) {
    if (cueIdx >= batches[b].start && cueIdx < batches[b].end) return b;
  }
  return batches.length - 1;
}

/**
 * Priority order radiating from priorityIdx:
 * current batch first, then 2 batches ahead, then 1 behind, repeating (favors forward playback).
 */
export function orderBatchIndices(totalBatches: number, priorityIdx: number): number[] {
  if (totalBatches <= 0) return [];
  const p = Math.max(0, Math.min(totalBatches - 1, priorityIdx));
  const out: number[] = [p];
  let fwd = p + 1;
  let bwd = p - 1;
  while (fwd < totalBatches || bwd >= 0) {
    if (fwd < totalBatches) out.push(fwd++);
    if (fwd < totalBatches) out.push(fwd++);
    if (bwd >= 0) out.push(bwd--);
  }
  return out;
}

export function pickNextPendingBatch(
  cues: readonly Cue[],
  batches: readonly PlannedBatch[],
  pending: ReadonlySet<number>,
  priorityTime: number,
): number | null {
  if (!pending.size) return null;
  const pIdx = findBatchForTime(cues, batches, priorityTime);
  const order = orderBatchIndices(batches.length, pIdx);
  for (const idx of order) {
    if (pending.has(idx)) return idx;
  }
  return pending.values().next().value ?? null;
}

// ---------- abort helper ----------

export function makeAbortError(): Error {
  const err = new Error('Translation aborted');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError';
}

// ---------- core progressive translation orchestrator ----------

export async function runAutoTranslate(
  cues: readonly Cue[],
  opts: TranslateCuesCoreOptions,
): Promise<Cue[]> {
  if (!cues.length) return [];
  if (opts.signal?.aborted) throw makeAbortError();

  const from = normalizeTranslateLang(opts.from || 'auto');
  const to = normalizeTranslateLang(opts.to || 'he');
  const batchSize = Math.max(1, Math.min(80, Math.round(opts.batchSize ?? DEFAULT_BATCH_SIZE)));
  const contextSize = Math.max(0, Math.min(10, Math.round(opts.contextSize ?? DEFAULT_CONTEXT_SIZE)));
  const concurrency = Math.max(1, Math.min(4, Math.round(opts.concurrency ?? DEFAULT_CONCURRENCY)));
  const keyForEngine = (engine: TranslationEngine) => opts.cacheKey
    ? `${opts.cacheKey}_${engine}`
    : buildTranslationCacheKey({
      titleId: opts.titleId, release: opts.release, sourceTrackId: opts.sourceTrackId,
      from, to, cues, engine,
    });
  const cacheKey = keyForEngine(opts.engineName || 'custom');

  const result: Cue[] = cues.map((c) => ({ s: c.s, e: c.e, t: c.t }));
  const translated = new Uint8Array(cues.length);
  let translatedCount = 0;
  let activeEngine: TranslationEngine = opts.engineName || 'custom';
  let useFallback = false;

  // 1. Check cache first (supports both complete hit and partial resume)
  if (opts.cache) {
    try {
      const hit = await opts.cache.get(cacheKey);
      if (opts.signal?.aborted) throw makeAbortError();
      if (hit && hit.engine === activeEngine && Array.isArray(hit.cues) && hit.cues.length === cues.length) {
        if (hit.complete) {
          const cachedCues = hit.cues.map((c, i) => ({ s: cues[i].s, e: cues[i].e, t: c.t }));
          opts.onProgress?.({
            cues: cachedCues,
            done: cachedCues.length,
            total: cachedCues.length,
            complete: true,
            cached: true,
            engine: hit.engine || activeEngine,
          });
          return cachedCues;
        }
        if (Array.isArray(hit.translatedIndices) && hit.translatedIndices.length > 0) {
          for (const idx of hit.translatedIndices) {
            if (idx >= 0 && idx < cues.length && hit.cues[idx]?.t) {
              result[idx] = { s: cues[idx].s, e: cues[idx].e, t: hit.cues[idx].t };
              if (!translated[idx]) {
                translated[idx] = 1;
                translatedCount++;
              }
            }
          }
          if (translatedCount > 0) {
            opts.onProgress?.({
              cues: result.map((c) => ({ ...c })),
              done: translatedCount,
              total: cues.length,
              complete: false,
              cached: true,
              engine: hit.engine || activeEngine,
            });
          }
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      // Cache errors are non-fatal
    }
  }

  const batches = planBatches(cues, { batchSize, contextSize });
  const pending = new Set<number>();
  for (const b of batches) {
    let allDone = true;
    for (let i = b.start; i < b.end; i++) {
      if (!translated[i]) { allDone = false; break; }
    }
    if (!allDone) pending.add(b.index);
  }

  const persistProgress = async (complete: boolean) => {
    if (!opts.cache || translatedCount === 0) return;
    const translatedIndices = complete
      ? undefined
      : Array.from({ length: cues.length }, (_, i) => i).filter((i) => translated[i] === 1);
    try {
      await opts.cache.set({
        key: keyForEngine(activeEngine),
        cues: result.map((c) => ({ ...c })),
        from,
        to,
        engine: activeEngine,
        complete,
        translatedCount,
        translatedIndices,
        updatedAt: Date.now(),
      });
    } catch {
      // Cache persistence is best-effort
    }
  };

  if (!pending.size) {
    await persistProgress(true);
    opts.onProgress?.({
      cues: result.map((c) => ({ ...c })),
      done: cues.length,
      total: cues.length,
      complete: true,
      cached: true,
      engine: activeEngine,
    });
    return result;
  }

  let completedBatches = 0;
  let dirtySinceSave = 0;
  const currentPriorityTime = () => {
    const dynamic = opts.getPriorityTime?.();
    if (typeof dynamic === 'number' && Number.isFinite(dynamic)) return dynamic;
    return opts.priorityTime ?? 0;
  };

  const translateOneBatch = async (batchIdx: number): Promise<void> => {
    if (opts.signal?.aborted) throw makeAbortError();
    const b = batches[batchIdx];
    const indices: number[] = [];
    const texts: string[] = [];
    for (let i = b.start; i < b.end; i++) {
      indices.push(i);
      texts.push(stripHearingTags(cues[i].t));
    }

    // Prefer already-translated prevContext lines (keeps names & Hebrew gender consistent)
    const prevContext = b.prevContextIndices.map((i) => (translated[i] ? result[i].t : cues[i].t));
    const nextContext = b.nextContextIndices.map((i) => cues[i].t);

    const input: TranslateBatchInput = {
      texts,
      prevContext: prevContext.length ? prevContext : undefined,
      nextContext: nextContext.length ? nextContext : undefined,
      from,
      to,
      title: opts.title,
      signal: opts.signal,
      reportEngine: (engine) => {
        // A track containing fallback batches must never be cached as Gemini-quality.
        if (engine === 'google' || activeEngine !== 'google') activeEngine = engine;
      },
    };

    let outTexts: string[];
    if (!useFallback) {
      try {
        outTexts = await opts.translateBatch(input);
      } catch (err) {
        if (isAbortError(err) || opts.signal?.aborted) throw makeAbortError();
        if (!opts.fallbackTranslateBatch) throw err;
        useFallback = true;
        outTexts = await opts.fallbackTranslateBatch(input);
        activeEngine = opts.fallbackEngineName || 'google';
      }
    } else {
      outTexts = await opts.fallbackTranslateBatch!(input);
    }

    if (opts.signal?.aborted) throw makeAbortError();

    for (let j = 0; j < indices.length; j++) {
      const cueIdx = indices[j];
      const rawTranslated = typeof outTexts[j] === 'string' && outTexts[j].trim() ? outTexts[j] : cues[cueIdx].t;
      const finalText = hasTranslatableText(cues[cueIdx].t)
        ? restoreCueFormatting(cues[cueIdx].t, rawTranslated)
        : cues[cueIdx].t;
      result[cueIdx] = { s: cues[cueIdx].s, e: cues[cueIdx].e, t: finalText };
      if (!translated[cueIdx]) {
        translated[cueIdx] = 1;
        translatedCount++;
      }
    }

    completedBatches++;
    dirtySinceSave++;
    const isComplete = translatedCount >= cues.length;

    opts.onProgress?.({
      cues: result.map((c) => ({ ...c })),
      done: translatedCount,
      total: cues.length,
      complete: isComplete,
      cached: false,
      engine: activeEngine,
      batchIndices: indices,
    });

    if (!isComplete && dirtySinceSave >= 3) {
      dirtySinceSave = 0;
      void persistProgress(false);
    }
  };

  try {
    // 2. Run the FIRST priority batch alone for fastest time-to-first-cue and clean fallback detection
    const firstIdx = pickNextPendingBatch(cues, batches, pending, currentPriorityTime());
    if (firstIdx !== null) {
      pending.delete(firstIdx);
      await translateOneBatch(firstIdx);
    }

    // 3. Run remaining batches progressively with bounded concurrency
    if (pending.size > 0) {
      const workerCount = Math.min(concurrency, pending.size);
      const workers = Array.from({ length: workerCount }, async () => {
        while (pending.size > 0) {
          if (opts.signal?.aborted) throw makeAbortError();
          const nextIdx = pickNextPendingBatch(cues, batches, pending, currentPriorityTime());
          if (nextIdx === null) break;
          pending.delete(nextIdx);
          await translateOneBatch(nextIdx);
        }
      });
      await Promise.all(workers);
    }

    await persistProgress(true);
    return result;
  } catch (err) {
    if (completedBatches > 0) await persistProgress(false);
    if (isAbortError(err) || opts.signal?.aborted) throw makeAbortError();
    throw err;
  }
}
