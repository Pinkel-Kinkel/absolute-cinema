import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, gzipSync, strToU8 } from 'fflate';
import { parseSubtitles, decodeSubtitleBytes, fixHebrewPunctuation, unpack, subtitleCues, osHashFromBuffers } from '../src/core/subtitles.ts';
import { parseMdblist, createBackend } from '../src/core/backend.ts';

test('parses SRT with CRLF and multi-line cues', () => {
  const srt = '1\r\n00:00:01,500 --> 00:00:03,000\r\nHello\r\nthere\r\n\r\n2\r\n00:01:02,000 --> 00:01:04,250\r\n<i>Second</i>\r\n';
  const cues = parseSubtitles(srt);
  assert.equal(cues.length, 2);
  assert.deepEqual(cues[0], { s: 1.5, e: 3, t: 'Hello\nthere' });
  assert.equal(cues[1].t, '<i>Second</i>');
});

test('parses WebVTT and ASS', () => {
  assert.deepEqual(parseSubtitles('WEBVTT\n\n00:05.000 --> 00:07.500\nShort\n'), [{ s: 5, e: 7.5, t: 'Short' }]);
  const ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:10.00,0:00:12.50,Default,,0,0,0,,{\\i1}Hi, you\\Nthere\n';
  assert.deepEqual(parseSubtitles(ass), [{ s: 10, e: 12.5, t: 'Hi, you\nthere' }]);
});

test('decodes windows-1255 Hebrew and fixes reversed punctuation', () => {
  assert.equal(decodeSubtitleBytes(new Uint8Array([0xf9, 0xec, 0xe5, 0xed]), 'heb'), 'שלום');
  assert.equal(fixHebrewPunctuation([{ s: 0, e: 1, t: '.שלום\n?מה נשמע\n- כן' }])[0].t, 'שלום.\nמה נשמע?\n- כן');
});

test('unpacks zip and gzip subtitles', () => {
  const srt = '1\n00:00:01,000 --> 00:00:02,000\nzip ok\n';
  const zip = zipSync({ 'readme.txt': strToU8('x'), 'a.srt': strToU8(srt) });
  assert.equal(new TextDecoder().decode(unpack(zip)!), srt);
  assert.equal(subtitleCues(gzipSync(strToU8(srt)), 'eng')[0].t, 'zip ok');
});

test('OpenSubtitles hash adds size and 64-bit words', () => {
  const head = new Uint8Array(65536); new DataView(head.buffer).setBigUint64(0, 1n, true);
  const tail = new Uint8Array(65536); new DataView(tail.buffer).setBigUint64(8, 2n, true);
  assert.equal(osHashFromBuffers(131072, head, tail), (131072n + 3n).toString(16).padStart(16, '0'));
});

test('reads IMDb, Rotten Tomatoes and Metacritic from an MDBList answer', () => {
  const r = parseMdblist({ ids: { imdb: 'tt1' }, ratings: [
    { source: 'imdb', value: 8.7 }, { source: 'tomatoes', value: 73 }, { source: 'popcorn', value: 86 }, { source: 'metacritic', value: 74 }, { source: 'letterboxd', value: null },
  ] });
  assert.deepEqual(r, { imdb: 8.7, rt: 73, rta: 86, mc: 74, imdbId: 'tt1' });
});

test('backend: hash over range requests, state round trip, unknown path', async () => {
  const file = new Uint8Array(200000).map((_, i) => i % 251);
  const saved: Record<string, any> = {};
  const b = createBackend({
    fetch: async (_url, init) => {
      const m = /bytes=(\d+)-(\d+)/.exec(init?.headers?.Range || '')!;
      const a = Number(m[1]), z = Number(m[2]);
      const part = file.subarray(a, z + 1);
      return { ok: true, status: 206, contentType: 'video/mp4', header: (n: string) => (n === 'content-range' ? `bytes ${a}-${z}/${file.length}` : null), bytes: async () => part, json: async () => ({}) };
    },
    load: async (n) => saved[n] ?? null,
    save: (n, v) => { saved[n] = v; },
  });
  const h = JSON.parse((await b.handle('/api/hash', new URLSearchParams({ url: 'https://x/v.mp4' })))!.body as string);
  assert.equal(h.size, 200000);
  assert.equal(h.hash, osHashFromBuffers(200000, file.subarray(0, 65536), file.subarray(200000 - 65536)));
  await b.handle('/api/state', new URLSearchParams(), { method: 'PUT', body: '{"a":1}' });
  assert.deepEqual(saved.state, { a: 1 });
  assert.equal(await b.handle('/api/nope', new URLSearchParams()), null);
});

test('IMDb ratings: ids of different lengths are all found (the file is sorted as text)', async () => {
  const { gzipSync, strToU8 } = await import('fflate');
  const tsv = 'tconst\taverageRating\tnumVotes\ntt0816692\t8.7\t2000000\ntt10000001\t6.1\t500\ntt35538033\t5.9\t40000\ntt9000001\t7.2\t300\ntt9000002\t4.0\t3\n';
  const b = createBackend({
    fetch: async () => ({ ok: true, status: 200, contentType: '', header: () => null, bytes: async () => gzipSync(strToU8(tsv)), json: async () => ({}) }),
    load: async () => null, save: () => {},
  });
  const out = JSON.parse((await b.handle('/api/imdb', new URLSearchParams({ ids: 'tt0816692,tt10000001,tt35538033,tt9000001,tt9000002' })))!.body as string);
  assert.deepEqual(out, { tt0816692: 8.7, tt10000001: 6.1, tt35538033: 5.9, tt9000001: 7.2 });
});
