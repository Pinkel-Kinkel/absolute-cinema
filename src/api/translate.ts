// Descriptions that exist only in English (new titles TMDB and Wikipedia have no Hebrew text for yet) are
// machine-translated into Hebrew once and kept. Only the public description text is sent.
import { useEffect, useState } from 'react';
import { getJson } from './http';
import type { Lang } from '../types';

const HEBREW = /[֐-׿]/;
const done = new Map<string, Promise<string | null>>();

export function translateToHebrew(text: string): Promise<string | null> {
  const src = text.trim();
  if (!src || HEBREW.test(src)) return Promise.resolve(null);
  if (!done.has(src)) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=iw&dt=t&q=${encodeURIComponent(src.slice(0, 1800))}`;
    done.set(src, getJson(url, { ttl: 30 * 86400 })
      .then((j: any) => {
        const out = Array.isArray(j?.[0]) ? j[0].map((part: any) => (Array.isArray(part) ? part[0] : '')).join('') : '';
        return HEBREW.test(out) ? out : null;
      })
      .catch(() => null));
  }
  return done.get(src)!;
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
