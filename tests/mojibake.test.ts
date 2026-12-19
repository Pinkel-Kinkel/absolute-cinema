import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProgressiveVttParser,
  decodeSubtitleBytes,
  repairHebrewMojibake,
  repairUtf8Mojibake,
  stripStremioSubEncoding,
  subtitleCues,
} from '../src/core/subtitles.ts';
import { createBackend, type Resp } from '../src/core/backend.ts';

const encUtf8 = (s: string) => new TextEncoder().encode(s);
/** Simulates a buggy proxy decoding UTF-8 bytes as Windows-1252 (CP1252) and re-encoding as UTF-8. */
const mangleCp1252 = (s: string) => new TextDecoder('windows-1252').decode(encUtf8(s));
/** Simulates a buggy proxy decoding UTF-8 bytes as pure Latin-1 (ISO-8859-1). */
const mangleLatin1 = (s: string) => Array.from(encUtf8(s), (b) => String.fromCharCode(b)).join('');

function makeResp(status: number, body: Uint8Array, contentType = 'text/plain'): Resp {
  return {
    ok: status >= 200 && status < 300,
    status,
    contentType,
    header: () => null,
    bytes: async () => body,
    json: async () => JSON.parse(new TextDecoder().decode(body)),
  };
}

test('repairs UTF-8-as-CP1252 and UTF-8-as-Latin-1 mojibake in Hebrew (including all letters and unassigned 0x90/0x9D)', () => {
  // Exact mission sample: 'שלום' -> '×©×œ×•×\u009d'
  const shalomMojibake = mangleCp1252('שלום');
  assert.ok(shalomMojibake.startsWith('×©×œ×•×'));
  assert.equal(repairUtf8Mojibake(shalomMojibake), 'שלום');
  assert.equal(repairUtf8Mojibake(mangleLatin1('שלום')), 'שלום');

  // Every Hebrew letter (א..ת, covering 0x90 Aleph, 0x9D Final Mem, and CP1252 high bytes 0x91..0x9F)
  const fullHebrew = 'אבגדהוזחטיךכלםמןנסעףפץצקרשת — שלום עולם! מה נשמע?';
  assert.equal(repairUtf8Mojibake(mangleCp1252(fullHebrew)), fullHebrew);
  assert.equal(repairUtf8Mojibake(mangleLatin1(fullHebrew)), fullHebrew);

  // Full SRT file with double-encoded UTF-8 BOM + Hebrew cues
  const srt = '\uFEFF1\n00:00:01,000 --> 00:00:03,500\nשלום עולם!\n\n2\n00:00:04,000 --> 00:00:06,000\nאני אוהב קולנוע.\n';
  const mangledBytes = encUtf8(mangleCp1252(srt));
  const cues = subtitleCues(mangledBytes, 'heb');
  assert.deepEqual(cues, [
    { s: 1, e: 3.5, t: 'שלום עולם!' },
    { s: 4, e: 6, t: 'אני אוהב קולנוע.' },
  ]);

  // Double-double encoded Hebrew
  assert.equal(repairUtf8Mojibake(mangleCp1252(mangleCp1252('שלום חברים'))), 'שלום חברים');

  // Mixed file with a literal music note alongside CP1252-mangled Hebrew
  const mixed = `1\n00:00:01,000 --> 00:00:02,000\n♪\n${mangleCp1252('שלום עולם')}`;
  assert.equal(repairUtf8Mojibake(mixed), '1\n00:00:01,000 --> 00:00:02,000\n♪\nשלום עולם');
});

test('repairs UTF-8-as-CP1252 and UTF-8-as-Latin-1 mojibake in French accents and leaves valid French untouched', () => {
  const french = 'Café, déjà vu, naïve, cœur, garçon, Noël, être, où, Été, À bientôt, Ça va, «bonjour» — l’été…';
  const cp1252Mangled = mangleCp1252(french);
  const latin1Mangled = mangleLatin1(french);
  assert.ok(cp1252Mangled.includes('CafÃ©') && cp1252Mangled.includes('Ã‰tÃ©') && cp1252Mangled.includes('cÅ“ur'));

  assert.equal(repairUtf8Mojibake(cp1252Mangled), french);
  assert.equal(repairUtf8Mojibake(latin1Mangled), french);
  assert.equal(decodeSubtitleBytes(encUtf8(cp1252Mangled), 'fr'), french);

  // Legitimate French (UTF-8 and native Windows-1252 bytes) is never altered
  assert.equal(repairUtf8Mojibake(french), french);
  assert.equal(decodeSubtitleBytes(encUtf8(french), 'fr'), french);
  // Real Windows-1252 single-byte French ('Café déjà vu')
  const win1252French = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x64, 0xe9, 0x6a, 0xe0, 0x20, 0x76, 0x75]);
  assert.equal(decodeSubtitleBytes(win1252French, 'fr'), 'Café déjà vu');
});

test('already-correct Hebrew text is never changed by mojibake repair or decoding', () => {
  const samples = [
    'שלום',
    'שלום עולם! מה נשמע?',
    '1\n00:00:01,000 --> 00:00:03,000\n<i>- היי, אתה בא לקפה (Café)?</i>\n- בטח, מיד!\n',
    'סרט "חולית" — חלק ב׳ (2024)',
    '\u200Fשלום\u200F · 100% אמת',
    'אבגדהוזחטיךכלםמןנסעףפץצקרשת',
  ];
  for (const s of samples) {
    assert.equal(repairUtf8Mojibake(s), s);
    assert.equal(repairHebrewMojibake(s), s);
    assert.equal(decodeSubtitleBytes(encUtf8(s), 'heb'), s);
    assert.equal(decodeSubtitleBytes(encUtf8(s), ''), s);
  }
});

test('Windows-1255-as-CP1252 Hebrew and progressive VTT mojibake both repair cleanly', () => {
  // Construct real Windows-1255 Hebrew bytes (>20 Hebrew letters), mis-decoded as Windows-1252
  const hebrewWords = 'לא יכול להיות שזה קורה לנו עכשיו בכלל בכל מקום';
  const win1255Bytes = Uint8Array.from([...hebrewWords].map((ch) => {
    const cp = ch.codePointAt(0)!;
    return cp >= 0x05d0 && cp <= 0x05ea ? 0xe0 + (cp - 0x05d0) : cp;
  }));
  const asWin1252 = new TextDecoder('windows-1252').decode(win1255Bytes);
  assert.equal(decodeSubtitleBytes(encUtf8(asWin1252), 'heb'), hebrewWords);

  // Progressive WebVTT parser repairs UTF-8-as-CP1252 chunks
  const p = createProgressiveVttParser('heb');
  const cues = p.push(`WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n${mangleCp1252('.שלום עולם')}\n\n`);
  assert.deepEqual(cues, [{ s: 1, e: 3, t: 'שלום עולם.' }]);
});

test('stripStremioSubEncoding and backend /api/subtitle bypass or repair subs*.strem.io double-encoding', async () => {
  assert.equal(
    stripStremioSubEncoding('https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/12345'),
    'https://subs5.strem.io/en/download/src-api/file/12345',
  );
  assert.equal(
    stripStremioSubEncoding('https://SUBS.STREM.IO/en/download/subencoding-stremio-utf8/src-api/file/99?x=1'),
    'https://subs.strem.io/en/download/src-api/file/99?x=1',
  );
  assert.equal(stripStremioSubEncoding('https://subs5.strem.io/en/download/src-api/file/12345'), null);
  assert.equal(stripStremioSubEncoding('https://subs5.strem.io.evil.com/subencoding-stremio-utf8/a.srt'), null);
  assert.equal(stripStremioSubEncoding('https://wizdom.xyz/subencoding-stremio-utf8/a.srt'), null);
  assert.equal(stripStremioSubEncoding('not-a-url'), null);

  const goodSrt = '1\n00:00:01,000 --> 00:00:03,000\nשלום עולם\n';
  const mangledSrt = mangleCp1252(goodSrt);

  // Case 1: raw subs5 URL succeeds -> fetched directly without hitting the double-encoding proxy URL
  const seen1: string[] = [];
  const backend1 = createBackend({
    fetch: async (u) => {
      seen1.push(u);
      if (u.includes('/subencoding-stremio-utf8/')) return makeResp(200, encUtf8(mangledSrt));
      return makeResp(200, encUtf8(goodSrt));
    },
    load: async () => null,
    save: () => {},
  });
  const proxyUrl = 'https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/42';
  const r1 = await backend1.handle('/api/subtitle', new URLSearchParams({ url: proxyUrl, lang: 'heb' }));
  assert.equal(r1?.status, 200);
  assert.deepEqual(JSON.parse(String(r1?.body)).cues, [{ s: 1, e: 3, t: 'שלום עולם' }]);
  assert.deepEqual(seen1, ['https://subs5.strem.io/en/download/src-api/file/42']);

  // Case 2: raw subs5 URL returns 404 -> falls back to proxy URL and still repairs its double-encoded Hebrew
  const seen2: string[] = [];
  const backend2 = createBackend({
    fetch: async (u) => {
      seen2.push(u);
      if (!u.includes('/subencoding-stremio-utf8/')) return makeResp(404, new Uint8Array());
      return makeResp(200, encUtf8(mangledSrt));
    },
    load: async () => null,
    save: () => {},
  });
  const r2 = await backend2.handle('/api/subtitle', new URLSearchParams({ url: proxyUrl, lang: 'heb' }));
  assert.equal(r2?.status, 200);
  assert.deepEqual(JSON.parse(String(r2?.body)).cues, [{ s: 1, e: 3, t: 'שלום עולם' }]);
  assert.deepEqual(seen2, [
    'https://subs5.strem.io/en/download/src-api/file/42',
    proxyUrl,
  ]);
});
