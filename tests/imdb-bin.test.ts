import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, strToU8 } from 'fflate';
import { encodeImdbBin, parseImdbTsv } from '../scripts/build-imdb-ratings.mjs';
import { createBackend, decodeImdbRatingsBin, lookupImdbInTable } from '../src/core/backend.ts';

const SAMPLE_TSV = [
  'tconst\taverageRating\tnumVotes',
  'tt0816692\t8.7\t2100000',
  'tt10000001\t6.1\t500',
  'tt35538033\t5.9\t40000',
  'tt9000001\t7.2\t20',      // exactly 20 votes -> kept
  'tt9000002\t4.0\t19',      // < 20 votes -> dropped
  'tt0000001\t5.7\t2091\r',  // CRLF support
].join('\n');

test('IMDb binary builder filters >= 20 votes, sorts numerically, aligns, and round-trips cleanly', () => {
  const parsed = parseImdbTsv(SAMPLE_TSV);
  // 5 titles kept (count is 5, not a multiple of 4 -> tests 4-byte alignment padding)
  assert.deepEqual(Array.from(parsed.ids), [1, 816692, 9000001, 10000001, 35538033]);
  assert.deepEqual(Array.from(parsed.vals), [57, 87, 72, 61, 59]);
  assert.deepEqual(Array.from(parsed.votes), [2091, 2100000, 20, 500, 40000]);

  const bin = encodeImdbBin(parsed, 1797100000);
  // Header (16) + 5*4 (20) + 5*1 (5) + 3 pad bytes = 44 (aligned to 4) + 5*4 (20) = 64 bytes
  assert.equal(bin.byteLength, 64);

  const decoded = decodeImdbRatingsBin(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  assert.ok(decoded);
  assert.equal(decoded.buildDate, 1797100000);
  assert.deepEqual(Array.from(decoded.ids), [1, 816692, 9000001, 10000001, 35538033]);
  assert.deepEqual(Array.from(decoded.vals), [57, 87, 72, 61, 59]);
  assert.deepEqual(Array.from(decoded.votes), [2091, 2100000, 20, 500, 40000]);

  // Lookup ratings and votes
  assert.equal(lookupImdbInTable(decoded, 'tt0000001'), 5.7);
  assert.equal(lookupImdbInTable(decoded, 'tt0816692'), 8.7);
  assert.equal(lookupImdbInTable(decoded, 'tt9000001'), 7.2);
  assert.equal(lookupImdbInTable(decoded, 'tt10000001'), 6.1);
  assert.equal(lookupImdbInTable(decoded, 'tt35538033'), 5.9);
  assert.equal(lookupImdbInTable(decoded, 'tt9000002'), undefined);
  assert.equal(lookupImdbInTable(decoded, 'tt0816692', true), 2100000);
  assert.equal(lookupImdbInTable(decoded, 'tt9000001', true), 20);
});

test('decodeImdbRatingsBin rejects non-binary, wrong-version, and truncated buffers', () => {
  const html = strToU8('<!doctype html><html><body>SPA fallback</body></html>');
  assert.equal(decodeImdbRatingsBin(html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength)), null);

  const parsed = parseImdbTsv(SAMPLE_TSV);
  const valid = encodeImdbBin(parsed, 123);
  assert.equal(decodeImdbRatingsBin(valid.buffer.slice(0, valid.byteLength - 1)), null);

  const badVer = valid.slice();
  new DataView(badVer.buffer).setUint32(4, 99, true);
  assert.equal(decodeImdbRatingsBin(badVer.buffer), null);
});

test('appMode /api/imdb returns immediately without blocking, loads .bin via fetch, and emits ac-imdb-ready', async () => {
  const parsed = parseImdbTsv(SAMPLE_TSV);
  const bin = encodeImdbBin(parsed, 1797100000);
  const ab = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);

  const g = globalThis as any;
  const prevFetch = g.fetch;
  const prevWin = g.window;
  const prevCustomEvent = g.CustomEvent;
  let resolveFetch!: (v: any) => void;
  let fetchedUrl = '';
  let ctxFetchCalls = 0;
  const events: string[] = [];

  try {
    g.CustomEvent = class MockCustomEvent {
      type: string;
      constructor(type: string) { this.type = type; }
    };
    g.window = {
      addEventListener: () => {},
      dispatchEvent: (ev: { type: string }) => { events.push(ev.type); return true; },
    };
    g.fetch = (url: string) => {
      fetchedUrl = url;
      return new Promise((res) => { resolveFetch = res; });
    };

    const b = createBackend({
      appMode: true,
      imdbBinUrl: './imdb-ratings.bin',
      fetch: async () => {
        ctxFetchCalls += 1;
        throw new Error('CapacitorHttp/ctx.fetch must not be used for imdb-ratings.bin');
      },
      load: async () => null,
      save: () => {},
    });

    // First call must NOT block even while .bin fetch is still pending
    const earlyRes = await b.handle('/api/imdb', new URLSearchParams({ ids: 'tt0816692,tt9000001' }));
    assert.deepEqual(JSON.parse(earlyRes!.body as string), {});
    assert.equal(g.__acImdbReady, false);
    assert.equal(fetchedUrl, './imdb-ratings.bin');
    assert.equal(ctxFetchCalls, 0);

    // Complete .bin fetch
    resolveFetch({ ok: true, arrayBuffer: async () => ab });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(g.__acImdbReady, true);
    assert.ok(events.includes('ac-imdb-ready'));

    const loaded = JSON.parse((await b.handle('/api/imdb', new URLSearchParams({ ids: 'tt0816692,tt10000001,tt9000002' })))!.body as string);
    assert.deepEqual(loaded, { tt0816692: 8.7, tt10000001: 6.1 });

    const votes = JSON.parse((await b.handle('/api/imdb', new URLSearchParams({ votes: '1', ids: 'tt0816692,tt9000001' })))!.body as string);
    assert.deepEqual(votes, { tt0816692: 2100000, tt9000001: 20 });
  } finally {
    g.fetch = prevFetch;
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
    if (prevCustomEvent === undefined) delete g.CustomEvent; else g.CustomEvent = prevCustomEvent;
    delete g.__acImdbReady;
  }
});

test('appMode falls back to TSV dataset only after idle delay and never while on #/watch', async () => {
  const g = globalThis as any;
  const prevFetch = g.fetch;
  const prevWin = g.window;
  const prevLoc = g.location;
  const prevCustomEvent = g.CustomEvent;
  let fallbackFetchCalls = 0;

  try {
    g.CustomEvent = class MockCustomEvent {
      type: string;
      constructor(type: string) { this.type = type; }
    };
    g.window = {
      addEventListener: () => {},
      dispatchEvent: () => true,
    };
    g.location = { hash: '#/watch/movie/tt0816692/tt0816692' };
    g.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) });

    const b = createBackend({
      appMode: true,
      imdbFallbackDelayMs: 30,
      fetch: async () => {
        fallbackFetchCalls += 1;
        return {
          ok: true,
          status: 200,
          contentType: '',
          header: () => null,
          bytes: async () => gzipSync(strToU8(SAMPLE_TSV)),
          json: async () => ({}),
        };
      },
      load: async () => null,
      save: () => {},
    });

    await b.handle('/api/imdb', new URLSearchParams({ ids: 'tt0816692' }));
    await new Promise((r) => setTimeout(r, 90));
    // Still on #/watch -> fallback MUST NOT have run
    assert.equal(fallbackFetchCalls, 0);

    // Navigate back to title/home -> next timer tick runs the fallback
    g.location.hash = '#/';
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(fallbackFetchCalls, 1);

    const out = JSON.parse((await b.handle('/api/imdb', new URLSearchParams({ ids: 'tt0816692' })))!.body as string);
    assert.deepEqual(out, { tt0816692: 8.7 });
  } finally {
    g.fetch = prevFetch;
    if (prevWin === undefined) delete g.window; else g.window = prevWin;
    if (prevLoc === undefined) delete g.location; else g.location = prevLoc;
    if (prevCustomEvent === undefined) delete g.CustomEvent; else g.CustomEvent = prevCustomEvent;
    delete g.__acImdbReady;
  }
});
