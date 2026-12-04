import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildGeminiRequestBody,
  buildTranslationCacheKey,
  findBatchForTime,
  orderBatchIndices,
  parseGeminiBatchResponse,
  planBatches,
  restoreCueFormatting,
  runAutoTranslate,
  sanitizeSubtitleHtml,
  translateBatchWithSentinel,
  type CachedTranslation,
  type TranslateBatchInput,
  type TranslateProgress,
  type TranslationCache,
} from '../src/lib/autoTranslateCore.ts';
import { createBackend } from '../src/core/backend.ts';
import { mergeSettingsLedger } from '../src/api/accountSyncCore.ts';
import type { Cue, Settings } from '../src/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCues(count: number): Cue[] {
  return Array.from({ length: count }, (_, i) => ({
    s: i * 5,
    e: i * 5 + 4,
    t: i % 10 === 0 ? `<i>Line ${i}\nSecond part ${i}</i>` : `Cue number ${i}`,
  }));
}

function makeMemoryCache(): TranslationCache & { map: Map<string, CachedTranslation>; gets: number; sets: number } {
  const map = new Map<string, CachedTranslation>();
  return {
    map,
    gets: 0,
    sets: 0,
    async get(key: string) {
      this.gets++;
      return map.get(key) ?? null;
    },
    async set(entry: CachedTranslation) {
      this.sets++;
      map.set(entry.key, entry);
    },
  };
}

test('planBatches groups ~40 cues with surrounding context and priority order starts at playback time', () => {
  const cues = makeCues(175); // 5 batches: 0..39, 40..79, 80..119, 120..159, 160..174
  const batches = planBatches(cues);
  assert.equal(batches.length, 5);
  assert.equal(batches[0].end - batches[0].start, 40);
  assert.equal(batches[0].prevContextIndices.length, 0);
  assert.deepEqual(batches[0].nextContextIndices, [40, 41, 42, 43]);
  assert.deepEqual(batches[2].prevContextIndices, [76, 77, 78, 79]);
  assert.deepEqual(batches[2].nextContextIndices, [120, 121, 122, 123]);

  // At t = 420s -> cue 84 (batch 2): should prioritize 2, 3, 4, 1, 0
  const pIdx = findBatchForTime(cues, batches, 420);
  assert.equal(pIdx, 2);
  assert.deepEqual(orderBatchIndices(batches.length, pIdx), [2, 3, 4, 1, 0]);
});

test('runAutoTranslate prioritizes cues near priorityTime, passes context, and emits progress', async () => {
  const cues = makeCues(120); // 3 batches of 40: [0..39] (0-199s), [40..79] (200-399s), [80..119] (400-599s)
  const calls: TranslateBatchInput[] = [];
  const progressEvents: TranslateProgress[] = [];

  const out = await runAutoTranslate(cues, {
    from: 'eng',
    to: 'he',
    priorityTime: 250, // inside batch 1 (40..79)
    concurrency: 1,
    cache: null,
    engineName: 'gemini',
    onProgress: (p) => progressEvents.push(p),
    translateBatch: async (input) => {
      calls.push(input);
      return input.texts.map((t) => `[HE] ${t}`);
    },
  });

  assert.equal(out.length, 120);
  assert.equal(calls.length, 3);
  // First batch must be batch 1 (starting with cue 40), then batch 2 (80), then batch 0 (0)
  assert.ok(calls[0].texts[0].includes('40'));
  assert.equal(calls[0].prevContext?.length, 4);
  assert.equal(calls[0].nextContext?.length, 4);
  assert.ok(calls[1].texts[0].includes('80'));
  // Batch 2's prevContext should receive the already-translated Hebrew lines from batch 1
  assert.ok(calls[1].prevContext?.every((l) => l.includes('[HE]')));
  assert.ok(calls[2].texts[0].includes('0'));

  assert.equal(progressEvents.length, 3);
  assert.equal(progressEvents[0].done, 40);
  assert.equal(progressEvents[0].complete, false);
  assert.equal(progressEvents[2].done, 120);
  assert.equal(progressEvents[2].complete, true);
  // Timestamps preserved identically
  assert.equal(out[55].s, cues[55].s);
  assert.equal(out[55].e, cues[55].e);
  assert.ok(out[55].t.includes('[HE]'));
});

test('runAutoTranslate dynamically jumps to new priorityTime on seek', async () => {
  const cues = makeCues(160); // 4 batches: 0, 1, 2, 3
  let playhead = 10; // starts in batch 0
  const batchStarts: string[] = [];

  await runAutoTranslate(cues, {
    from: 'en',
    to: 'he',
    getPriorityTime: () => playhead,
    concurrency: 1,
    cache: null,
    translateBatch: async (input) => {
      batchStarts.push(input.texts[0]);
      // After batch 0 completes, user seeks to cue 130 (t=650s, batch 3)
      if (batchStarts.length === 1) playhead = 650;
      return input.texts.map((t) => `תרגום ${t}`);
    },
  });

  assert.ok(batchStarts[0].includes('0'));
  assert.ok(batchStarts[1].includes('120')); // jumped straight to batch 3!
});

test('preserves italics, bold, underline, dialogue line breaks, and skips music symbols', () => {
  // Translator drops outer <i> tag -> restored cleanly
  assert.equal(restoreCueFormatting('<i>Previously on...</i>', 'בפרקים הקודמים...'), '<i>בפרקים הקודמים...</i>');
  // Per-line italics preserved when one line is italic and the other is normal
  assert.equal(
    restoreCueFormatting('Wait here.\n<i>Whispering softly</i>', 'חכה כאן.\nלוחש בשקט'),
    'חכה כאן.\n<i>לוחש בשקט</i>',
  );
  // Dialogue turns keep line break
  assert.equal(
    restoreCueFormatting('- Are you sure?\n- Yes, I am.', '- אתה בטוח?\n- כן, אני בטוח.'),
    '- אתה בטוח?\n- כן, אני בטוח.',
  );
  // Balances unclosed tags and strips disallowed HTML
  assert.equal(sanitizeSubtitleHtml('<font color="red"><i>שלום</font>'), '<i>שלום</i>');
  // Wraps overly long single translated line into 2 readable lines
  const longHe = 'זוהי שורה ארוכה מאוד שצריכה להתפצל לשתי שורות קצרות ונוחות לקריאה על המסך';
  const wrapped = restoreCueFormatting('A long sentence that spans two lines.', longHe);
  assert.equal(wrapped.split('\n').length, 2);
});

test('falls back to secondary engine when primary fails, and skips non-translatable cues', async () => {
  const cues: Cue[] = [
    { s: 0, e: 2, t: '♪ ♪' },
    { s: 2, e: 4, t: '<i>Hello world</i>' },
    { s: 4, e: 6, t: 'Goodnight.' },
  ];
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const engines: string[] = [];

  const out = await runAutoTranslate(cues, {
    from: 'en',
    to: 'he',
    batchSize: 2,
    concurrency: 1,
    cache: null,
    engineName: 'gemini',
    fallbackEngineName: 'google',
    onProgress: (p) => engines.push(p.engine),
    translateBatch: async () => {
      primaryCalls++;
      throw new Error('gemini 429');
    },
    fallbackTranslateBatch: async (input) => {
      fallbackCalls++;
      return input.texts.map((t) => (t.includes('Hello') ? 'שלום עולם' : 'לילה טוב.'));
    },
  });

  assert.equal(primaryCalls, 1); // switches permanently after first failure
  assert.equal(fallbackCalls, 2);
  assert.deepEqual(engines, ['google', 'google']);
  assert.equal(out[0].t, '♪ ♪'); // non-translatable symbol untouched
  assert.equal(out[1].t, '<i>שלום עולם</i>'); // italics restored
  assert.equal(out[2].t, 'לילה טוב.');
});

test('caches per title+release+source-track hash and resumes cleanly after AbortSignal', async () => {
  const cues = makeCues(80); // 2 batches of 40
  const cache = makeMemoryCache();
  const keyA = buildTranslationCacheKey({ titleId: 'tt123', release: '1080p.WEB-DL', sourceTrackId: 'sub1', from: 'en', to: 'he', cues });
  const keyB = buildTranslationCacheKey({ titleId: 'tt123', release: '2160p.BluRay', sourceTrackId: 'sub1', from: 'en', to: 'he', cues });
  assert.notEqual(keyA, keyB);

  // Abort after first batch finishes -> partial progress persisted, second batch never starts
  const ctrl = new AbortController();
  let run1Calls = 0;
  await assert.rejects(
    runAutoTranslate(cues, {
      from: 'en',
      to: 'he',
      titleId: 'tt123',
      release: '1080p.WEB-DL',
      sourceTrackId: 'sub1',
      concurrency: 1,
      cache,
      signal: ctrl.signal,
      onProgress: (p) => {
        if (p.done >= 40) ctrl.abort();
      },
      translateBatch: async (input) => {
        run1Calls++;
        return input.texts.map((t) => `א:${t}`);
      },
    }),
    (err: any) => err?.name === 'AbortError',
  );
  assert.equal(run1Calls, 1);
  assert.equal(cache.map.get(keyA)?.complete, false);
  assert.equal(cache.map.get(keyA)?.translatedCount, 40);

  // Second run resumes: ONLY translates the remaining 1 batch!
  let run2Calls = 0;
  const completed = await runAutoTranslate(cues, {
    from: 'en',
    to: 'he',
    titleId: 'tt123',
    release: '1080p.WEB-DL',
    sourceTrackId: 'sub1',
    concurrency: 1,
    cache,
    translateBatch: async (input) => {
      run2Calls++;
      return input.texts.map((t) => `ב:${t}`);
    },
  });
  assert.equal(run2Calls, 1);
  assert.ok(completed[0].t.includes('א:'));
  assert.ok(completed[45].t.includes('ב:'));
  assert.equal(cache.map.get(keyA)?.complete, true);

  // Third run is a full cache hit: 0 translator calls!
  let run3Calls = 0;
  let sawCached = false;
  const cachedOut = await runAutoTranslate(cues, {
    from: 'en',
    to: 'he',
    titleId: 'tt123',
    release: '1080p.WEB-DL',
    sourceTrackId: 'sub1',
    cache,
    onProgress: (p) => { sawCached = p.cached; },
    translateBatch: async () => {
      run3Calls++;
      return [];
    },
  });
  assert.equal(run3Calls, 0);
  assert.equal(sawCached, true);
  assert.deepEqual(cachedOut, completed);
});

test('Gemini prompt/response parser and Google sentinel alignment handle edge cases cleanly', async () => {
  const reqBody = buildGeminiRequestBody({
    texts: ['Hello', '<i>Bye</i>'],
    prevContext: ['Earlier line'],
    nextContext: ['Next line'],
    from: 'eng',
    to: 'he',
    title: 'Inception',
  });
  assert.equal(reqBody.generationConfig.responseMimeType, 'application/json');
  assert.ok(reqBody.contents[0].parts[0].text.includes('Inception'));

  assert.deepEqual(
    parseGeminiBatchResponse({ candidates: [{ content: { parts: [{ text: '```json\n{"0":"שלום","1":"<i>להתראות</i>"}\n```' }] } }] }, 2),
    ['שלום', '<i>להתראות</i>'],
  );
  assert.deepEqual(
    parseGeminiBatchResponse('[{"i":0,"t":"אחד"},{"i":1,"t":"שניים"}]', 2),
    ['אחד', 'שניים'],
  );

  // Sentinel chunking recovers cleanly even if a multi-cue response drops a sentinel
  let calls = 0;
  const out = await translateBatchWithSentinel(
    ['<i>Hello</i>', 'World', 'Third line'],
    async (chunk) => {
      calls++;
      if (calls === 1) return 'corrupted response without sentinels';
      return chunk.replace('Hello', 'שלום').replace('World', 'עולם').replace('Third line', 'שורה שלישית');
    },
  );
  assert.equal(out[0], '<i>שלום</i>');
  assert.equal(out[1], 'עולם');
  assert.equal(out[2], 'שורה שלישית');
  assert.ok(calls >= 3);
});

test('backend /api/translate-subs handles PC cache round-trip, Gemini with key, and Google fallback', async () => {
  const saved: Record<string, any> = {};
  const fetched: Array<{ url: string; headers?: Record<string, string> }> = [];
  let failGemini = false;

  const backend = createBackend({
    fetch: async (url, init) => {
      fetched.push({ url, headers: init?.headers });
      if (url.startsWith('https://generativelanguage.googleapis.com/')) {
        if (failGemini) {
          return { ok: false, status: 429, contentType: 'application/json', header: () => null, bytes: async () => new Uint8Array(), json: async () => ({ error: 'quota' }) };
        }
        const payload = { candidates: [{ content: { parts: [{ text: '{"0":"שלום","1":"<i>עולם</i>"}' }] } }] };
        return { ok: true, status: 200, contentType: 'application/json', header: () => null, bytes: async () => new Uint8Array(), json: async () => payload };
      }
      if (url.startsWith('https://translate.googleapis.com/')) {
        const q = new URL(url).searchParams.get('q') || '';
        const translated = q.replace('Hello', 'היי').replace('World', 'עולם');
        return { ok: true, status: 200, contentType: 'application/json', header: () => null, bytes: async () => new Uint8Array(), json: async () => [[[translated, q]]] };
      }
      throw new Error('unexpected host: ' + url);
    },
    load: async (name) => saved[name] ?? null,
    save: (name, val) => { saved[name] = val; },
  });

  // Cache miss -> PUT -> Cache hit
  const miss = JSON.parse((await backend.handle('/api/translate-subs', new URLSearchParams({ key: 'v1_he_tt1_abc123' }), { method: 'GET' }))!.body as string);
  assert.equal(miss.hit, false);

  const putRes = await backend.handle('/api/translate-subs', new URLSearchParams(), {
    method: 'PUT',
    body: JSON.stringify({ key: 'v1_he_tt1_abc123', cues: [{ s: 0, e: 2, t: 'שלום' }], from: 'en', to: 'he', engine: 'gemini', complete: true, translatedCount: 1, updatedAt: Date.now() }),
  });
  assert.equal(putRes?.status, 200);

  const hit = JSON.parse((await backend.handle('/api/translate-subs', new URLSearchParams({ key: 'v1_he_tt1_abc123' }), { method: 'GET' }))!.body as string);
  assert.equal(hit.hit, true);
  assert.equal(hit.cues[0].t, 'שלום');

  // POST with Gemini key saved in state -> sends x-goog-api-key ONLY to generativelanguage.googleapis.com
  saved.state = { settings: { geminiKey: 'AIzaTestSecretKey123' } };
  const gemOut = JSON.parse((await backend.handle('/api/translate-subs', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ texts: ['Hello', '<i>World</i>'], from: 'en', to: 'he' }),
  }))!.body as string);
  assert.equal(gemOut.engine, 'gemini');
  assert.deepEqual(gemOut.texts, ['שלום', '<i>עולם</i>']);
  const gemReq = fetched.find((f) => f.headers?.['x-goog-api-key']);
  assert.ok(gemReq?.url.startsWith('https://generativelanguage.googleapis.com/'));

  // POST when Gemini returns 429 -> falls back to Google Translate without sending key to Google Translate
  failGemini = true;
  const fbOut = JSON.parse((await backend.handle('/api/translate-subs', new URLSearchParams(), {
    method: 'POST',
    body: JSON.stringify({ texts: ['Hello', 'World'], from: 'en', to: 'he' }),
  }))!.body as string);
  assert.equal(fbOut.engine, 'google');
  assert.equal(fbOut.geminiStatus, 429);
  assert.equal(fbOut.texts[0], 'היי');
  for (const f of fetched) {
    if (!f.url.startsWith('https://generativelanguage.googleapis.com/')) {
      assert.equal(f.headers?.['x-goog-api-key'], undefined);
      assert.ok(!f.url.includes('AIzaTestSecretKey123'));
    }
  }
});

test('security & account sync: geminiKey syncs via settings ledger and is never logged or sent off-host', () => {
  // Account sync merges geminiKey from remote to fresh local device
  const defaults = { lang: 'he', tmdbKey: '', omdbKey: '', mdblistKey: '', addons: [] } as unknown as Settings;
  const merged = mergeSettingsLedger(
    { settings: { ...defaults }, fieldTimes: {} },
    { settings: { ...defaults, geminiKey: 'AIzaSyncedKey' }, fieldTimes: { geminiKey: 5000 } },
    defaults,
    { initialMerge: true },
  );
  assert.equal(merged.settings.geminiKey, 'AIzaSyncedKey');

  // Source guard: no console logging in auto-translate modules, and key never passed to non-Google hosts
  const files = [
    'src/lib/autoTranslate.ts',
    'src/lib/autoTranslateCore.ts',
    'src/api/translate.ts',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/\bconsole\.(log|info|debug|warn|error)\b/.test(src), `${rel} must not call console.*`);
  }
  const backendSrc = fs.readFileSync(path.join(ROOT, 'src/core/backend.ts'), 'utf8');
  assert.ok(!/console\.[a-z]+\([^)]*gemini/i.test(backendSrc), 'backend.ts must never log gemini key');
});
