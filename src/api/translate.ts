// Descriptions that exist only in English (new titles TMDB and Wikipedia have no Hebrew text for yet) are
// machine-translated into Hebrew once and kept. Only the public description text is sent.
import { useEffect, useState } from 'react';
import { getJson } from './http';
import { api } from './backendClient';
import {
  GEMINI_API_BASE,
  makeAbortError,
  toGoogleLangCode,
  translateBatchWithSentinel,
} from '../lib/autoTranslateCore';
import type { Lang } from '../types';

const HEBREW = /[֐-׿]/;
const done = new Map<string, Promise<string | null>>();

function extractGoogleText(j: any): string {
  return Array.isArray(j?.[0]) ? j[0].map((part: any) => (Array.isArray(part) ? part[0] : '')).join('') : '';
}

export function translateToHebrew(text: string): Promise<string | null> {
  const src = text.trim();
  if (!src || HEBREW.test(src)) return Promise.resolve(null);
  if (!done.has(src)) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=iw&dt=t&q=${encodeURIComponent(src.slice(0, 1800))}`;
    done.set(src, getJson(url, { ttl: 30 * 86400 })
      .then((j: any) => {
        const out = extractGoogleText(j);
        return HEBREW.test(out) ? out : null;
      })
      .catch(() => null));
  }
  return done.get(src)!;
}

/** Free Google Translate single-chunk call routed via /api/fetch (public text only, no user keys). */
export async function translateTextGoogle(
  text: string,
  opts: { from?: string; to?: string; signal?: AbortSignal } = {},
): Promise<string> {
  if (opts.signal?.aborted) throw makeAbortError();
  const sl = toGoogleLangCode(opts.from || 'auto');
  const tl = toGoogleLangCode(opts.to || 'he');
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
  // api forwards RequestInit to fetch on PC; native transports cannot cancel in-flight I/O.
  const requestInit = { method: 'GET', signal: opts.signal };
  const r = await api(`/api/fetch?url=${encodeURIComponent(url)}&ttl=${7 * 86400}`, requestInit);
  if (opts.signal?.aborted) throw makeAbortError();
  if (!r.ok) throw new Error(`translate ${r.status}`);
  const j = await r.json();
  return extractGoogleText(j);
}

/** Batch-translate subtitle strings via the free Google Translate path, keeping cue alignment and formatting. */
export async function translateBatchGoogle(
  texts: readonly string[],
  opts: {
    from?: string;
    to?: string;
    signal?: AbortSignal;
    translateSingle?: (chunk: string) => Promise<string>;
  } = {},
): Promise<string[]> {
  const fn = opts.translateSingle || ((chunk: string) => translateTextGoogle(chunk, opts));
  return translateBatchWithSentinel(texts, fn, opts.signal);
}

/**
 * Validates a user's Gemini API key directly against generativelanguage.googleapis.com.
 * The key is never logged and never sent through any proxy or third-party host.
 */
export async function testGeminiKey(key: string): Promise<boolean> {
  const k = key.trim();
  if (!k) return false;
  try {
    const r = await fetch(`${GEMINI_API_BASE}?pageSize=1`, {
      method: 'GET',
      headers: { 'x-goog-api-key': k },
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** The description in the app's language: in Hebrew, an English-only text is shown translated once it arrives. */
export function useLocalDescription(text: string | undefined | null, lang: Lang): string | undefined {
  const [he, setHe] = useState<{ src: string; out: string } | null>(null);
  const need = lang === 'he' && !!text && !HEBREW.test(text);
  useEffect(() => {
    if (!need || !text) return;
    let live = true;
    translateToHebrew(text).then((out) => { if (live && out) setHe({ src: text, out }); });
    return () => { live = false; };
  }, [need, text]);
  return need && he && he.src === text ? he.out : text || undefined;
}
