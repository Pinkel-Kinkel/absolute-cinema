import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityGateDecision } from '../src/lib/qualityGate.ts';
import { resolveRdHash, type RdTransport } from '../src/core/rdResolve.ts';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
const copy = (name: string, gb: number) => ({ name: 'Add-on', title: name, sizeBytes: gb * 1e9 });
const web = (n: number) => Array.from({ length: n }, (_, i) => copy(`Some.Film.2026.1080p.WEBRip.x264-G${i}`, 2 + i));
const dcp = (n: number) => Array.from({ length: n }, (_, i) => copy(`Some.Film.2026.1080p.${i % 2 ? 'DCPRip' : 'DCP'}.x264-L${i}`, 30 + i));

test('a film in cinemas whose copies mostly come from cinema files stays "in cinemas", whatever a few WEBRip names say', () => {
  for (const days of [15, 40]) assert.equal(qualityGateDecision([...dcp(12), ...web(8)], 'Some Film', undefined, iso(days)).blocked, true);
});

test('a film out at home still plays: more real copies than cinema ones, a digital date, or no longer in cinemas', () => {
  assert.equal(qualityGateDecision([...dcp(5), ...web(16)], 'Some Film', undefined, iso(15)).blocked, false);
  assert.equal(qualityGateDecision([...dcp(12), ...web(8)], 'Some Film', undefined, iso(40), iso(2)).blocked, false);
  assert.equal(qualityGateDecision([...dcp(12), ...web(8)], 'Some Film', undefined, iso(300)).blocked, false);
});

test('Real-Debrid answering "too many requests" once is asked again, and a refused delete is repeated', async () => {
  const calls: string[] = [];
  let adds = 0, deletes = 0;
  const t: RdTransport = async (url, o) => {
    calls.push(o.method + ' ' + url);
    if (url.endsWith('/addMagnet')) return ++adds === 1 ? { ok: false, status: 429, json: { error: 'too_many_requests', error_code: 34 } } : { ok: true, status: 201, json: { id: 'A' } };
    if (o.method === 'DELETE') return ++deletes === 1 ? { ok: false, status: 429, json: null } : { ok: true, status: 204, json: null };
    return { ok: true, status: 200, json: { status: 'dead', files: [] } };
  };
  const waits: number[] = [];
  const res = await resolveRdHash('k', { hash: 'a'.repeat(40) }, t, { sleep: async (ms) => { waits.push(ms); } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.cached, false);
  assert.equal(adds, 2);
  assert.equal(deletes, 2);
});
