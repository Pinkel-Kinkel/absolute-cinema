import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from '../src/core/backend.ts';
import { slowApi } from '../src/api/slowApi.ts';

test('a lookup that hangs does not keep the line to the server open', async () => {
  let open: () => void = () => {}, calls = 0;
  const gate = new Promise<void>((r) => { open = r; });
  const b = createBackend({
    fetch: async (url: string) => {
      calls++;
      if (url.includes('wikidata')) await gate;
      return { ok: true, status: 200, header: () => null, json: async () => ({}), text: async () => '{}' } as any;
    },
    load: async () => ({}), save: () => {},
  } as any);
  const ask = async (p: string) => { const o = await b.handle('/api/seasons', new URLSearchParams(p.split('?')[1])); return { json: async () => JSON.parse(String(o!.body)) }; };
  const t = Date.now();
  assert.deepEqual(await (await ask('/api/seasons?imdb=tt1')).json(), { later: true });
  assert.ok(Date.now() - t < 3000);
  const before = calls;
  await ask('/api/seasons?imdb=tt1');
  assert.equal(calls, before, 'asking again joins the work already under way');
  open();
  const done = await slowApi('/api/seasons?imdb=tt1', ask, 50);
  assert.equal(done.later, undefined);
});

test('at most two slow lookups at a time, and every one is answered', async () => {
  let now = 0, peak = 0;
  const call = async (p: string) => { peak = Math.max(peak, ++now); await new Promise((r) => setTimeout(r, 10)); now--; if (p === '/3') throw new Error('x'); return { json: async () => ({ p }) }; };
  const out = await Promise.allSettled(['/1', '/2', '/3', '/4', '/5', '/6'].map((p) => slowApi(p, call, 1)));
  assert.equal(peak, 2);
  assert.deepEqual(out.map((o) => o.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
});
