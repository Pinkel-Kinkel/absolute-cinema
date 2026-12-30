// Automatic progressive subtitle translation engine + React hook for Player integration.
// - Batches ~40 cues with surrounding context, prioritizing cues near playback time first.
// - Uses Gemini Flash via the user's own API key when configured (never logged; sent only to
//   generativelanguage.googleapis.com), falling back to the free Google Translate path in src/api/translate.ts.
// - Caches per title+release+source-track hash: server data cache on PC (/api/translate-subs),
//   IndexedDB on phone/TV/web.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runMode } from '../api/backendClient';
import { translateBatchGoogle } from '../api/translate';
import { getState, useStore } from '../store';
import type { Cue } from '../types';
import {
  buildGeminiRequestBody,
  buildTranslationCacheKey,
  GEMINI_API_BASE,
  GEMINI_MODELS,
  isAbortError,
  makeAbortError,
  normalizeTranslateLang,
  parseGeminiBatchResponse,
  runAutoTranslate,
  type BatchTranslator,
  type CachedTranslation,
  type TranslateBatchInput,
  type TranslateProgress,
  type TranslationCache,
  type TranslationEngine,
} from './autoTranslateCore';

export * from './autoTranslateCore';

export interface TranslateCuesOptions {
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
  /** Pass null to disable caching; omit to use the default platform cache (server on PC, IndexedDB on phone/TV). */
  cache?: TranslationCache | null;
  geminiKey?: string;
  batchSize?: number;
  contextSize?: number;
  concurrency?: number;
  /** Injectable batch engine (primarily for unit tests). */
  translateBatch?: BatchTranslator;
  /** Injectable fallback engine (primarily for unit tests). */
  fallbackTranslateBatch?: BatchTranslator;
}

// ---------- IndexedDB cache (phone / TV / web) ----------

const IDB_NAME = 'ac-sub-translations';
const IDB_STORE = 'tracks';
const IDB_MAX_ENTRIES = 60;
const memoryFallbackCache = new Map<string, CachedTranslation>();

function openTranslationDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          store.createIndex('updatedAt', 'updatedAt');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function getTranslationDb(): Promise<IDBDatabase | null> {
  return (dbPromise ??= openTranslationDb());
}

export function createIndexedDbTranslationCache(): TranslationCache {
  return {
    async get(key: string): Promise<CachedTranslation | null> {
      const db = await getTranslationDb();
      if (!db) return memoryFallbackCache.get(key) ?? null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = () => resolve((req.result as CachedTranslation | undefined) ?? null);
          req.onerror = () => resolve(memoryFallbackCache.get(key) ?? null);
        } catch {
          resolve(memoryFallbackCache.get(key) ?? null);
        }
      });
    },
    async set(entry: CachedTranslation): Promise<void> {
      const db = await getTranslationDb();
      if (!db) {
        memoryFallbackCache.set(entry.key, entry);
        if (memoryFallbackCache.size > IDB_MAX_ENTRIES) {
          const oldest = memoryFallbackCache.keys().next().value;
          if (oldest) memoryFallbackCache.delete(oldest);
        }
        return;
      }
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          const store = tx.objectStore(IDB_STORE);
          store.put(entry);
          const countReq = store.count();
          countReq.onsuccess = () => {
            const overflow = (countReq.result || 0) - IDB_MAX_ENTRIES;
            if (overflow > 0) {
              let left = overflow;
              const cursorReq = store.index('updatedAt').openCursor();
              cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (cursor && left > 0) {
                  cursor.delete();
                  left--;
                  cursor.continue();
                }
              };
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
}

// ---------- PC server cache (/api/translate-subs) ----------

export function createServerTranslationCache(): TranslationCache {
  return {
    async get(key: string): Promise<CachedTranslation | null> {
      try {
        const r = await fetch(`./api/translate-subs?key=${encodeURIComponent(key)}`);
        if (!r.ok) return null;
        const j = await r.json();
        if (!j?.hit || !Array.isArray(j.cues)) return null;
        return {
          key,
          cues: j.cues,
          from: j.from || 'auto',
          to: j.to || 'he',
          engine: j.engine || 'custom',
          complete: !!j.complete,
          translatedCount: typeof j.translatedCount === 'number' ? j.translatedCount : j.cues.length,
          translatedIndices: Array.isArray(j.translatedIndices) ? j.translatedIndices : undefined,
          updatedAt: typeof j.updatedAt === 'number' ? j.updatedAt : Date.now(),
        };
      } catch {
        return null;
      }
    },
    async set(entry: CachedTranslation): Promise<void> {
      try {
        await fetch('./api/translate-subs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(entry),
        });
      } catch {
        // Server cache write is best-effort
      }
    },
  };
}

export function getDefaultTranslationCache(): TranslationCache {
  return runMode === 'server' ? createServerTranslationCache() : createIndexedDbTranslationCache();
}

// ---------- Direct Gemini translator (client-direct for phone / TV / web) ----------

/**
 * Calls generativelanguage.googleapis.com directly with the user's Gemini API key.
 * Key is never logged and never routed through any third-party proxy.
 */
export function createDirectGeminiBatchTranslator(
  apiKey: string,
  fallback?: BatchTranslator,
): BatchTranslator {
  const key = apiKey.trim();
  return async (input: TranslateBatchInput): Promise<string[]> => {
    if (!key) throw new Error('missing gemini key');
    if (input.signal?.aborted) throw makeAbortError();

    let lastStatus = 0;
    // Gemini is often briefly busy (429/503): try the lighter model, then the main one once more, before Google
    const attempts = [...GEMINI_MODELS, GEMINI_MODELS[0]];
    for (let a = 0; a < attempts.length; a++) {
      const model = attempts[a];
      if (a === GEMINI_MODELS.length) await new Promise((res) => setTimeout(res, 1500));
      if (input.signal?.aborted) throw makeAbortError();
      const body = JSON.stringify(buildGeminiRequestBody({
        texts: input.texts,
        prevContext: input.prevContext,
        nextContext: input.nextContext,
        from: input.from,
        to: input.to,
        title: input.title,
        model,
      }));
      const r = await fetch(`${GEMINI_API_BASE}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body,
        signal: input.signal,
      });
      lastStatus = r.status;
      if (r.status === 404 || r.status === 429 || r.status >= 500) continue;
      if (!r.ok) throw new Error(`gemini ${r.status}`);
      const parsed = parseGeminiBatchResponse(await r.json(), input.texts.length);
      if (!parsed) throw new Error('gemini parse');
      const missing = parsed.map((v, idx) => (v === null ? idx : -1)).filter((idx) => idx >= 0);
      const out = parsed.map((v, idx) => v ?? input.texts[idx]);
      if (missing.length > 0 && missing.length <= 8 && fallback) {
        try {
          const filled = await fallback({
            ...input,
            texts: missing.map((idx) => input.texts[idx]),
            prevContext: undefined,
            nextContext: undefined,
          });
          input.reportEngine?.('google');
          missing.forEach((idx, k) => { if (filled[k]) out[idx] = filled[k]; });
        } catch { /* keep source text for rare missing cue */ }
      }
      return out;
    }
    throw new Error(`gemini ${lastStatus || 'unavailable'}`);
  };
}

// ---------- PC local server batch translator (/api/translate-subs) ----------

function createServerBatchTranslator(apiKey: string): BatchTranslator {
  const key = apiKey.trim();
  let geminiDisabled = !key;
  return async (input: TranslateBatchInput): Promise<string[]> => {
    if (input.signal?.aborted) throw makeAbortError();
    const r = await fetch('./api/translate-subs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        texts: input.texts,
        prevContext: input.prevContext,
        nextContext: input.nextContext,
        from: input.from,
        to: input.to,
        title: input.title,
        ...(geminiDisabled ? { preferEngine: 'google' } : { apiKey: key }),
      }),
      signal: input.signal,
    });
    if (!r.ok) throw new Error(`translate-subs ${r.status}`);
    const j = await r.json();
    if (j?.geminiStatus === 401 || j?.geminiStatus === 403 || j?.geminiStatus === 429) {
      geminiDisabled = true;
    }
    if (!Array.isArray(j?.texts) || j.texts.length !== input.texts.length) {
      throw new Error('translate-subs bad response');
    }
    if (j.engine === 'google' || j.engine === 'gemini') input.reportEngine?.(j.engine);
    return j.texts;
  };
}

// ---------- Main entry point ----------

/**
 * Translates subtitle cues progressively (batching ~40 cues with context, starting near priorityTime).
 * Uses Gemini API when the user has configured a key, otherwise falls back to free Google Translate.
 */
export async function translateCues(
  cues: readonly Cue[],
  opts: TranslateCuesOptions = {},
): Promise<Cue[]> {
  if (!cues.length) return [];
  const to = normalizeTranslateLang(opts.to || 'he');
  const from = normalizeTranslateLang(opts.from || 'auto');
  const cache = opts.cache === undefined ? getDefaultTranslationCache() : opts.cache;

  const googleBatch: BatchTranslator = (input) => translateBatchGoogle(input.texts, {
    from: input.from,
    to: input.to,
    signal: input.signal,
  });

  let translateBatch: BatchTranslator;
  let fallbackTranslateBatch: BatchTranslator | undefined = opts.fallbackTranslateBatch;
  let engineName: TranslationEngine = 'custom';
  let fallbackEngineName: TranslationEngine | undefined;

  if (opts.translateBatch) {
    translateBatch = opts.translateBatch;
    engineName = 'custom';
    if (fallbackTranslateBatch) fallbackEngineName = 'google';
  } else {
    const geminiKey = (opts.geminiKey ?? getState().settings.geminiKey ?? '').trim();
    if (runMode === 'server') {
      translateBatch = createServerBatchTranslator(geminiKey);
      engineName = geminiKey ? 'gemini' : 'google';
      fallbackTranslateBatch = fallbackTranslateBatch ?? googleBatch;
      fallbackEngineName = 'google';
    } else if (geminiKey) {
      translateBatch = createDirectGeminiBatchTranslator(geminiKey, googleBatch);
      engineName = 'gemini';
      fallbackTranslateBatch = fallbackTranslateBatch ?? googleBatch;
      fallbackEngineName = 'google';
    } else {
      translateBatch = googleBatch;
      engineName = 'google';
    }
  }

  return runAutoTranslate(cues, {
    from,
    to,
    priorityTime: opts.priorityTime,
    getPriorityTime: opts.getPriorityTime,
    onProgress: opts.onProgress,
    signal: opts.signal,
    title: opts.title,
    titleId: opts.titleId,
    release: opts.release,
    sourceTrackId: opts.sourceTrackId,
    cacheKey: opts.cacheKey,
    cache,
    batchSize: opts.batchSize,
    contextSize: opts.contextSize,
    concurrency: opts.concurrency,
    engineName,
    translateBatch,
    fallbackEngineName,
    fallbackTranslateBatch,
  });
}

// ---------- React hook for Player integration ----------

export interface UseAutoTranslateInput {
  enabled: boolean;
  sourceCues: readonly Cue[] | null | undefined;
  from?: string;
  to?: string;
  title?: string;
  titleId?: string;
  release?: string;
  sourceTrackId?: string;
  priorityTime?: number;
  getPriorityTime?: () => number;
}

export interface UseAutoTranslateResult {
  cues: Cue[] | null;
  status: 'idle' | 'translating' | 'ready' | 'error';
  done: number;
  total: number;
  progress: number;
  cached: boolean;
  engine: TranslationEngine | null;
  error: string | null;
  retry: () => void;
}

/** Small React hook for the player to turn on progressive auto-translation of a source subtitle track. */
export function useAutoTranslate(input: UseAutoTranslateInput): UseAutoTranslateResult {
  const {
    enabled,
    sourceCues,
    from = 'auto',
    to = 'he',
    title,
    titleId,
    release,
    sourceTrackId,
    priorityTime = 0,
    getPriorityTime,
  } = input;

  const geminiKey = useStore((s) => s.settings.geminiKey || '');
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<Omit<UseAutoTranslateResult, 'retry'>>({
    cues: null,
    status: 'idle',
    done: 0,
    total: 0,
    progress: 0,
    cached: false,
    engine: null,
    error: null,
  });

  const titleRef = useRef(title);
  titleRef.current = title;
  const priorityRef = useRef({ priorityTime, getPriorityTime });
  priorityRef.current = { priorityTime, getPriorityTime };

  const retry = useCallback(() => setNonce((n) => n + 1), []);

  const cacheKey = useMemo(
    () => (sourceCues?.length
      ? buildTranslationCacheKey({ titleId, release, sourceTrackId, from, to, cues: sourceCues })
      : ''),
    [sourceCues, titleId, release, sourceTrackId, from, to],
  );

  useEffect(() => {
    if (!enabled || !sourceCues?.length) {
      setState({
        cues: null,
        status: 'idle',
        done: 0,
        total: 0,
        progress: 0,
        cached: false,
        engine: null,
        error: null,
      });
      return;
    }

    const ctrl = new AbortController();
    const total = sourceCues.length;
    setState({
      cues: null,
      status: 'translating',
      done: 0,
      total,
      progress: 0,
      cached: false,
      engine: geminiKey ? 'gemini' : 'google',
      error: null,
    });

    translateCues(sourceCues, {
      from,
      to,
      title: titleRef.current,
      titleId,
      release,
      sourceTrackId,
      geminiKey,
      priorityTime: priorityRef.current.priorityTime,
      getPriorityTime: () => priorityRef.current.getPriorityTime?.() ?? priorityRef.current.priorityTime,
      signal: ctrl.signal,
      onProgress: (p) => {
        if (ctrl.signal.aborted) return;
        setState({
          cues: p.cues,
          status: p.complete ? 'ready' : 'translating',
          done: p.done,
          total: p.total,
          progress: p.total > 0 ? p.done / p.total : 1,
          cached: p.cached,
          engine: p.engine,
          error: null,
        });
      },
    }).then((finalCues) => {
      if (ctrl.signal.aborted) return;
      setState((prev) => ({
        ...prev,
        cues: finalCues,
        status: 'ready',
        done: finalCues.length,
        total: finalCues.length,
        progress: 1,
        error: null,
      }));
    }).catch((err) => {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      setState((prev) => ({
        ...prev,
        status: 'error',
        error: String((err as Error)?.message || 'failed'),
      }));
    });

    return () => { ctrl.abort(); };
  }, [enabled, cacheKey, from, to, titleId, release, sourceTrackId, geminiKey, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  return { ...state, retry };
}
