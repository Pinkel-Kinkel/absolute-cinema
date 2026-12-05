import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTranslationCacheKey, restoreCueFormatting, runAutoTranslate, type CachedTranslation } from '../src/lib/autoTranslateCore.ts';
import { createBackend } from '../src/core/backend.ts';

const cues = [{ s: 2, e: 4, t: 'Hello' }];
test('server-reported Google fallback cannot poison a Gemini cache entry', async () => {
  const entries = new Map<string, CachedTranslation>();
  const cache = { get: async (key: string) => entries.get(key) || null, set: async (entry: CachedTranslation) => { entries.set(entry.key, entry); } };
  const opts = { from: 'en', to: 'he', titleId: 'tt1', cache, engineName: 'gemini' as const };
  const seen: string[] = [];
  await runAutoTranslate(cues, { ...opts, onProgress: p => seen.push(p.engine), translateBatch: async input => {
    input.reportEngine?.('google');
    return ['fallback'];
  } });
  assert.deepEqual(seen, ['google']);
  assert.equal(entries.has(buildTranslationCacheKey({ ...opts, cues, engine: 'gemini' })), false);
  assert.equal(entries.get(buildTranslationCacheKey({ ...opts, cues, engine: 'google' }))?.engine, 'google');
  let called = false;
  await runAutoTranslate(cues, { ...opts, translateBatch: async () => { called = true; return ['better']; } });
  assert.equal(called, true);
});

test('English target is passed through and cached separately from Hebrew', async () => {
  const out = await runAutoTranslate(cues, { to: 'eng', from: 'he', cache: null, translateBatch: async input => {
    assert.equal(input.to, 'en');
    return ['English translation'];
  } });
  assert.equal(out[0].t, 'English translation');
  assert.notEqual(buildTranslationCacheKey({ cues, to: 'en' }), buildTranslationCacheKey({ cues, to: 'he' }));
});

test('translated Hebrew punctuation is repaired while preserving markup', () => {
  assert.equal(restoreCueFormatting('<i>Hello</i>', '<i>.\u05e9\u05dc\u05d5\u05dd</i>'), '<i>\u05e9\u05dc\u05d5\u05dd.</i>');
});

test('PC Google fallback joins wrapped sentences and preserves two-speaker dialogue', async () => {
  const requests: string[] = [];
  const backend = createBackend({
    fetch: async url => {
      const query = new URL(url).searchParams;
      const text = query.get('q') || '';
      requests.push(text);
      assert.equal(query.get('tl'), 'en');
      return { ok: true, status: 200, contentType: 'application/json', header: () => null, bytes: async () => new Uint8Array(), json: async () => [[[text]]] };
    }, load: async () => null, save: () => {},
  });
  const response = await backend.handle('/api/translate-subs', new URLSearchParams(), {
    method: 'POST', body: JSON.stringify({ texts: ['<i>Hello\nworld</i>', '- Hello\n- Goodbye'], from: 'auto', to: 'en', preferEngine: 'google' }),
  });
  assert.equal(response?.status, 200);
  const result = JSON.parse(response!.body as string);
  assert.deepEqual(result.texts, ['<i>Hello world</i>', '- Hello\n- Goodbye']);
  assert.ok(requests[0].includes('Hello world'));
  assert.ok(requests[0].includes('- Hello\n- Goodbye'));
});

test('person descriptions and cache follow explicit or saved UI language', async () => {
  let lang = 'he';
  const backend = createBackend({
    fetch: async url => {
      const action = new URL(url).searchParams.get('action');
      const payload = action === 'wbsearchentities' ? { search: [{ id: 'Q1' }] }
        : action === 'wbgetentities' ? { entities: { Q1: {
          claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }] },
          labels: { en: { value: 'Actor' } },
          descriptions: { he: { value: 'Hebrew description' }, en: { value: 'English description' } },
        } } } : { query: { search: [] } };
      return { ok: true, status: 200, contentType: 'application/json', header: () => null, bytes: async () => new TextEncoder().encode(JSON.stringify(payload)), json: async () => payload };
    }, load: async name => name === 'state' ? { settings: { lang } } : null, save: () => {},
  });
  const get = async (explicit?: string) => JSON.parse((await backend.handle('/api/person', new URLSearchParams({ name: 'Actor', ...(explicit ? { lang: explicit } : {}) })))!.body as string);
  assert.equal((await get()).person.description, 'Hebrew description');
  lang = 'en';
  assert.equal((await get()).person.description, 'English description');
  assert.equal((await get('he')).person.description, 'Hebrew description');
});
