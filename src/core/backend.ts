// Everything the app needs from outside, written once. It runs in three places:
// the computer's server (Node), inside the Android app (native HTTP, no CORS), and for iPhone
// behind a small online proxy. Only the `fetch` and the storage differ.
import { subtitleCues, osHashFromBuffers, fixHebrewPunctuation, isValidUtf8, stripStremioSubEncoding, unpack } from './subtitles.ts';
import { gunzipSync } from 'fflate';

export interface Resp {
  ok: boolean;
  status: number;
  contentType: string;
  header(name: string): string | null;
  bytes(): Promise<Uint8Array>;
  json(): Promise<any>;
}
export interface Ctx {
  fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }, timeoutMs?: number): Promise<Resp>;
  /** small JSON blobs kept between runs (caches, the app's state) */
  load(name: string): Promise<any>;
  save(name: string, value: any): void;
  /** true when running inside the client app (Capacitor/browser), false on the Node server */
  appMode?: boolean;
  /** override URL for imdb-ratings.bin (tests) */
  imdbBinUrl?: string;
  /** override idle delay (ms) before falling back to TSV download when .bin is missing (tests) */
  imdbFallbackDelayMs?: number;
}
export interface Out { status: number; body: string | Uint8Array; type: string }
export interface In { method?: string; headers?: Record<string, string>; body?: string }

const json = (body: unknown, status = 200): Out => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body), type: 'application/json; charset=utf-8' });

export const SERIES_CLASSES = new Set(['Q5398426', 'Q63952888', 'Q581714', 'Q1259759', 'Q117467246', 'Q15416', 'Q526877', 'Q7725310', 'Q1366112']);
export const SKIP_CLASSES = new Set(['Q21191270', 'Q3464665', 'Q7725634', 'Q47461344', 'Q571', 'Q1004']);
const cleanLabel = (s?: string | null) => s ? s.replace(/\s*\((?:סרט|סדרת|סדרה|מיני|אנימה|עונה)[^)]*\)\s*$/, '').trim() : null;
const claimId = (ent: any, p: string): string[] => (ent?.claims?.[p] || []).map((c: any) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
const claimStr = (ent: any, p: string) => ent?.claims?.[p]?.[0]?.mainsnak?.datavalue?.value;

export function parseMdblist(j: any) {
  const out: Record<string, any> = {};
  for (const r of (j && j.ratings) || []) {
    const v = r.value ?? r.score;
    if (v === null || v === undefined || v === '' || Number(v) === 0) continue;
    const n = Number(v);
    if (r.source === 'imdb') out.imdb = n;
    else if (r.source === 'tomatoes') out.rt = Math.round(n);
    else if (r.source === 'popcorn') out.rta = Math.round(n);
    else if (r.source === 'metacritic') out.mc = Math.round(n);
  }
  if (j && j.ids && j.ids.imdb) out.imdbId = j.ids.imdb;
  return out;
}

export function parseOmdb(j: any) {
  const out: Record<string, any> = {};
  if (!j || j.Response === 'False') return out;
  if (j.imdbRating && j.imdbRating !== 'N/A') {
    const n = parseFloat(String(j.imdbRating));
    if (!Number.isNaN(n) && n > 0) out.imdb = n;
  }
  for (const x of j.Ratings || []) {
    if (!x || !x.Value || x.Value === 'N/A') continue;
    if (x.Source === 'Rotten Tomatoes') {
      const n = parseInt(String(x.Value), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 100) out.rt = n;
    } else if (x.Source === 'Metacritic') {
      const n = parseInt(String(x.Value), 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 100) out.mc = n;
    } else if (x.Source === 'Internet Movie Database' && out.imdb === undefined) {
      const n = parseFloat(String(x.Value));
      if (!Number.isNaN(n) && n > 0) out.imdb = n;
    }
  }
  if (out.mc === undefined && j.Metascore && j.Metascore !== 'N/A') {
    const n = parseInt(String(j.Metascore), 10);
    if (!Number.isNaN(n) && n >= 0 && n <= 100) out.mc = n;
  }
  if (j.imdbID && /^tt\d+$/.test(j.imdbID)) out.imdbId = j.imdbID;
  return out;
}

const hasRt = (r: any) => typeof r?.rt === 'number' && !Number.isNaN(r.rt);
const hasAnyRating = (r: any) => !!(r && typeof r === 'object' && Object.keys(r).length > 0);
function mergeRatings(prev: Record<string, any> | undefined, next: Record<string, any>) {
  const out: Record<string, any> = { ...(prev || {}) };
  for (const [k, v] of Object.entries(next)) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

function isHttpUrl(u: string | null): u is string {
  try { const p = new URL(u || ''); return p.protocol === 'http:' || p.protocol === 'https:'; } catch { return false; }
}

export const IMDB_BIN_VERSION = 1;
export const IMDB_BIN_HEADER_BYTES = 16;

export interface ImdbRatingsTable {
  ids: Int32Array;
  vals: Uint8Array;
  votes: Uint32Array;
  buildDate: number;
}

/** Decode a prebuilt little-endian aligned imdb-ratings.bin ArrayBuffer into typed-array views. */
export function decodeImdbRatingsBin(buf: ArrayBuffer): ImdbRatingsTable | null {
  if (!buf || buf.byteLength < IMDB_BIN_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if (
    dv.getUint8(0) !== 0x49 || // 'I'
    dv.getUint8(1) !== 0x4d || // 'M'
    dv.getUint8(2) !== 0x44 || // 'D'
    dv.getUint8(3) !== 0x42    // 'B'
  ) return null;
  if (dv.getUint32(4, true) !== IMDB_BIN_VERSION) return null;
  const count = dv.getUint32(8, true);
  const buildDate = dv.getUint32(12, true);
  const idsOffset = IMDB_BIN_HEADER_BYTES;
  const valsOffset = idsOffset + count * 4;
  const votesOffset = (valsOffset + count + 3) & ~3;
  const expectedBytes = votesOffset + count * 4;
  if (buf.byteLength < expectedBytes) return null;
  const isLe = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  if (isLe) {
    return {
      ids: new Int32Array(buf, idsOffset, count),
      vals: new Uint8Array(buf, valsOffset, count),
      votes: new Uint32Array(buf, votesOffset, count),
      buildDate,
    };
  }
  const ids = new Int32Array(count);
  const vals = new Uint8Array(buf, valsOffset, count);
  const votes = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    ids[i] = dv.getInt32(idsOffset + i * 4, true);
    votes[i] = dv.getUint32(votesOffset + i * 4, true);
  }
  return { ids, vals, votes, buildDate };
}

/** Binary search for `tt...` in a decoded IMDb ratings table. */
export function lookupImdbInTable(table: Pick<ImdbRatingsTable, 'ids' | 'vals' | 'votes'>, tt: string, wantVotes = false): number | undefined {
  const n = Number(tt.slice(2));
  let lo = 0, hi = table.ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = table.ids[mid];
    if (v === n) return wantVotes ? table.votes[mid] : table.vals[mid] / 10;
    if (v < n) lo = mid + 1; else hi = mid - 1;
  }
  return undefined;
}

const IMDB_IDB_NAME = 'ac-imdb';
const IMDB_IDB_STORE = 'ratings';
const IMDB_IDB_KEY = 'v1';

function openImdbIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IMDB_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IMDB_IDB_STORE)) db.createObjectStore(IMDB_IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readImdbIdb(): Promise<{ at: number; buf: ArrayBuffer } | null> {
  const db = await openImdbIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IMDB_IDB_STORE, 'readonly');
      const req = tx.objectStore(IMDB_IDB_STORE).get(IMDB_IDB_KEY);
      req.onsuccess = () => {
        const v = req.result;
        db.close();
        if (v && typeof v.at === 'number' && v.buf instanceof ArrayBuffer) resolve(v);
        else resolve(null);
      };
      req.onerror = () => { db.close(); resolve(null); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve(null);
    }
  });
}

async function writeImdbIdb(at: number, buf: ArrayBuffer): Promise<void> {
  const db = await openImdbIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IMDB_IDB_STORE, 'readwrite');
      tx.objectStore(IMDB_IDB_STORE).put({ at, buf }, IMDB_IDB_KEY);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
    } catch {
      try { db.close(); } catch { /* ignore */ }
      resolve();
    }
  });
}

const LATER_MS = 1500;

export function createBackend(ctx: Ctx) {
  // ---------- memory cache ----------
  const cache = new Map<string, { out: Out; expires: number }>();
  const hit = (k: string) => {
    const h = cache.get(k);
    if (!h) return null;
    if (h.expires < Date.now()) { cache.delete(k); return null; }
    return h.out;
  };
  const put = (k: string, out: Out, ttl: number) => {
    if (cache.size > 3000) cache.delete(cache.keys().next().value as string);
    cache.set(k, { out, expires: Date.now() + ttl });
    return out;
  };

  // ---------- persistent caches ----------
  const blobs: Record<string, any> = {};
  const timers: Record<string, any> = {};
  const blob = async (name: string) => (blobs[name] ??= (await ctx.load(name).catch(() => null)) || {});
  const persist = (name: string) => {
    clearTimeout(timers[name]);
    timers[name] = setTimeout(() => ctx.save(name, blobs[name]), 2500);
  };

  const wdGet = (params: string) => ctx.fetch(`https://www.wikidata.org/w/api.php?format=json&${params}`, {}, 20000).then((r) => r.json());

  // ---------- handlers ----------
  async function fetchProxy(q: URLSearchParams, i: In): Promise<Out> {
    const url = q.get('url');
    if (!isHttpUrl(url)) return json({ error: 'bad url' }, 400);
    const auth = i.headers?.['x-auth'] || '';
    const key = url + '|' + auth;
    const ttl = Number(q.get('ttl') || 6 * 3600) * 1000;
    const h = hit(key);
    if (h) return h;
    try {
      const headers: Record<string, string> = { Accept: 'application/json, */*' };
      if (auth) headers.Authorization = auth;
      const r = await ctx.fetch(url, { headers }, 25000);
      const out: Out = { status: r.status, body: await r.bytes(), type: r.contentType || 'application/octet-stream' };
      return r.ok ? put(key, out, ttl) : out;
    } catch (e: any) {
      return json({ error: 'upstream', message: String(e?.message || e) }, 502);
    }
  }

  async function subtitle(q: URLSearchParams): Promise<Out> {
    const url = q.get('url');
    if (!isHttpUrl(url)) return json({ error: 'bad url' }, 400);
    const lang = q.get('lang') || '';
    const key = 'sub|' + lang + '|' + url;
    const h = hit(key);
    if (h) return h;
    try {
      const rawUrl = stripStremioSubEncoding(url);
      if (rawUrl) {
        try {
          const rawResp = await ctx.fetch(rawUrl, {}, 15000);
          if (rawResp.ok) {
            const rawBytes = await rawResp.bytes();
            const unpacked = unpack(rawBytes);
            const cjk = /^(ja|jpn|zh|zho|chi|ko|kor)\b/i.test(lang);
            if (unpacked && (!cjk || isValidUtf8(unpacked))) {
              const rawCues = subtitleCues(rawBytes, lang);
              if (rawCues.length) return put(key, json({ cues: rawCues }), 12 * 3600 * 1000);
            }
          }
        } catch { /* fall back to the proxy URL below (still mojibake-repaired) */ }
      }
      const r = await ctx.fetch(url, {}, 30000);
      if (!r.ok) return json({ error: 'upstream ' + r.status }, 502);
      const cues = subtitleCues(await r.bytes(), lang);
      if (!cues.length) return json({ error: 'no cues', cues: [] }, 422); // never cached: maybe a block page, retry later
      return put(key, json({ cues }), 12 * 3600 * 1000);
    } catch (e: any) {
      return json({ error: 'subtitle', message: String(e?.message || e) }, 502);
    }
  }

  async function hash(q: URLSearchParams): Promise<Out> {
    const url = q.get('url');
    if (!isHttpUrl(url)) return json({ error: 'bad url' }, 400);
    const key = 'hash|' + url;
    const h = hit(key);
    if (h) return h;
    const CHUNK = 65536;
    const range = async (a: number, b: number) => {
      const r = await ctx.fetch(url, { headers: { Range: `bytes=${a}-${b}` } }, 20000);
      if (r.status !== 206) throw new Error('range not supported (' + r.status + ')');
      return r;
    };
    try {
      const first = await range(0, CHUNK - 1);
      const total = Number((first.header('content-range') || '').split('/')[1] || 0);
      if (!total || total < CHUNK) throw new Error('unknown size');
      const head = (await first.bytes()).subarray(0, CHUNK);
      const tail = (await (await range(total - CHUNK, total - 1)).bytes()).subarray(0, CHUNK);
      return put(key, json({ hash: osHashFromBuffers(total, head, tail), size: total }), 24 * 3600 * 1000);
    } catch (e: any) {
      return json({ hash: null, size: null, error: String(e?.message || e) });
    }
  }

  async function hebrew(q: URLSearchParams): Promise<Out> {
    const heCache = await blob('he-cache');
    const ids = (q.get('ids') || '').split(',').filter((x) => /^tt\d+$/.test(x)).slice(0, 150);
    const out: Record<string, any> = {};
    const missing: string[] = [];
    for (const id of ids) {
      if (heCache[id] !== undefined) out[id] = heCache[id];
      else missing.push(id);
    }
    if (missing.length) {
      const values = missing.map((x) => `"${x}"`).join(' ');
      const query = `SELECT ?imdb ?label ?article WHERE { VALUES ?imdb { ${values} } ?item wdt:P345 ?imdb . OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label)="he") } OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://he.wikipedia.org/> } }`;
      try {
        const r = await ctx.fetch('https://query.wikidata.org/sparql?query=' + encodeURIComponent(query), { headers: { Accept: 'application/sparql-results+json' } }, 20000);
        if (r.ok) {
          const j = await r.json();
          const found: Record<string, any> = {};
          for (const b of j.results.bindings) {
            const id = b.imdb.value;
            const label = b.label ? cleanLabel(b.label.value) : null;
            const article = b.article ? decodeURIComponent(b.article.value.split('/wiki/')[1] || '') : null;
            if (!found[id] || (!found[id].name && label)) found[id] = { name: label, article };
          }
          for (const id of missing) { heCache[id] = found[id] || null; out[id] = heCache[id]; }
          persist('he-cache');
        }
      } catch { /* the query service is down: the search API below */ }
      const left = missing.filter((id) => out[id] === undefined);
      for (let i = 0; i < left.length; i += 25) {
        const chunk = left.slice(i, i + 25);
        try {
          const s = await wdGet(`action=query&list=search&srlimit=50&srsearch=${encodeURIComponent('haswbstatement:' + chunk.map((x) => `P345=${x}`).join('|'))}`);
          const qids = (s.query?.search || []).map((x: any) => x.title);
          const found: Record<string, any> = {};
          if (qids.length) {
            const e = (await wdGet(`action=wbgetentities&ids=${qids.join('|')}&props=claims|labels|sitelinks&sitefilter=hewiki&languages=he`)).entities || {};
            for (const ent of Object.values<any>(e)) {
              const imdb = claimStr(ent, 'P345');
              if (imdb) found[imdb] = { name: cleanLabel(ent.labels?.he?.value), article: ent.sitelinks?.hewiki?.title?.replace(/ /g, '_') || null };
            }
          }
          for (const id of chunk) { heCache[id] = found[id] || null; out[id] = heCache[id]; }
          persist('he-cache');
        } catch { /* English names this time */ }
      }
    }
    return json(out);
  }

  async function hesearch(q: URLSearchParams): Promise<Out> {
    const text = (q.get('q') || '').trim().slice(0, 80);
    if (!text) return json([]);
    const key = 'hesearch|' + text;
    const h = hit(key);
    if (h) return h;
    try {
      const s = await wdGet(`action=wbsearchentities&search=${encodeURIComponent(text)}&language=he&uselang=he&type=item&limit=20`);
      const ids = (s.search || []).map((x: any) => x.id);
      if (!ids.length) return json([]);
      const e = await wdGet(`action=wbgetentities&ids=${ids.join('|')}&props=claims|labels&languages=he|en|mul`);
      const out: any[] = [];
      for (const id of ids) {
        const ent = e.entities?.[id];
        const imdb = claimStr(ent, 'P345');
        if (!imdb || !/^tt\d+$/.test(imdb)) continue;
        const classes = claimId(ent, 'P31');
        if (classes.some((c) => SKIP_CLASSES.has(c))) continue;
        const he = cleanLabel(ent.labels?.he?.value);
        const en = ent.labels?.en?.value || ent.labels?.mul?.value || null;
        out.push({ imdb, type: classes.some((c) => SERIES_CLASSES.has(c)) ? 'series' : 'movie', name: he || en, en });
      }
      return put(key, json(out), 24 * 3600 * 1000);
    } catch {
      return json([]);
    }
  }

  async function person(q: URLSearchParams): Promise<Out> {
    const name = (q.get('name') || '').trim().slice(0, 100);
    if (!name) return json({ error: 'no name' }, 400);
    const savedLang = q.has('lang') ? null : (await ctx.load('state').catch(() => null))?.settings?.lang;
    const displayLang = (q.get('lang') || savedLang) === 'en' ? 'en' : 'he';
    const key = 'person|' + displayLang + '|' + name;
    const h = hit(key);
    if (h) return h;
    try {
      const lang = /[֐-׿]/.test(name) ? 'he' : 'en';
      const s = await wdGet(`action=wbsearchentities&search=${encodeURIComponent(name)}&language=${lang}&type=item&limit=6`);
      const ids: string[] = (s.search || []).map((x: any) => x.id);
      if (!ids.length) return json({ person: null, credits: [] });
      const ents = (await wdGet(`action=wbgetentities&ids=${ids.join('|')}&props=claims|labels|descriptions&languages=he|en|mul`)).entities || {};
      const pid = ids.find((id) => claimId(ents[id], 'P31').includes('Q5'));
      if (!pid) return json({ person: null, credits: [] });
      const p = ents[pid];
      const photoFile = claimStr(p, 'P18');
      const personOut = {
        id: pid,
        he: p.labels?.he?.value || null,
        en: p.labels?.en?.value || p.labels?.mul?.value || name,
        description: (displayLang === 'he' ? p.descriptions?.he?.value : null) || p.descriptions?.en?.value || null,
        photo: photoFile ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(photoFile)}?width=400` : null,
      };
      const roles = new Map<string, string[]>();
      for (const [prop, role] of [['P161', 'cast'], ['P57', 'director']]) {
        const r = await wdGet(`action=query&list=search&srsearch=${encodeURIComponent(`haswbstatement:${prop}=${pid}`)}&srlimit=300`);
        for (const x of r.query?.search || []) roles.set(x.title, [...(roles.get(x.title) || []), role]);
      }
      const all = [...roles.keys()];
      const credits: any[] = [];
      for (let i = 0; i < all.length; i += 50) {
        const chunk = all.slice(i, i + 50);
        const e = (await wdGet(`action=wbgetentities&ids=${chunk.join('|')}&props=claims|labels|sitelinks&sitefilter=hewiki&languages=he|en|mul`)).entities || {};
        for (const id of chunk) {
          const ent = e[id];
          const imdb = claimStr(ent, 'P345');
          if (!imdb || !/^tt\d+$/.test(imdb)) continue;
          const classes = claimId(ent, 'P31');
          if (classes.some((c) => SKIP_CLASSES.has(c))) continue;
          const date = ent.claims?.P577?.[0]?.mainsnak?.datavalue?.value?.time || ent.claims?.P580?.[0]?.mainsnak?.datavalue?.value?.time;
          credits.push({
            imdb,
            type: classes.some((c) => SERIES_CLASSES.has(c)) ? 'series' : 'movie',
            he: cleanLabel(ent.labels?.he?.value),
            en: ent.labels?.en?.value || ent.labels?.mul?.value || null,
            article: ent.sitelinks?.hewiki?.title || null,
            year: date ? date.slice(1, 5) : null,
            roles: roles.get(id),
          });
        }
      }
      credits.sort((a, b) => (b.year || '0').localeCompare(a.year || '0'));
      return put(key, json({ person: personOut, credits }), 24 * 3600 * 1000);
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 502);
    }
  }

  async function heposters(q: URLSearchParams): Promise<Out> {
    const store = await blob('he-posters');
    const articles = (q.get('articles') || '').split('|').map((x) => x.trim()).filter(Boolean).slice(0, 100);
    const out: Record<string, string | null> = {};
    const need = articles.filter((a) => {
      if (store[a] !== undefined) { out[a] = store[a]; return false; }
      return true;
    });
    for (let i = 0; i < need.length; i += 50) {
      const chunk = need.slice(i, i + 50);
      try {
        const j = await ctx.fetch(`https://he.wikipedia.org/w/api.php?action=query&prop=pageimages&piprop=original|thumbnail&pithumbsize=500&format=json&redirects=1&titles=${encodeURIComponent(chunk.join('|'))}`, {}, 20000).then((r) => r.json());
        const back = new Map<string, string>();
        for (const n of j.query?.normalized || []) back.set(n.to, n.from);
        for (const n of j.query?.redirects || []) back.set(n.to, back.get(n.from) || n.from);
        const found: Record<string, string | null> = {};
        for (const pg of Object.values<any>(j.query?.pages || {})) {
          const o = pg.original;
          const poster = o && o.height > o.width * 1.25 ? (pg.thumbnail?.source || o.source) : null;
          found[back.get(pg.title) || pg.title] = poster;
          found[pg.title] = poster;
        }
        for (const a of chunk) { store[a] = found[a] ?? found[a.replace(/_/g, ' ')] ?? null; out[a] = store[a]; }
      } catch { /* leave them out this time */ }
    }
    persist('he-posters');
    return json(out);
  }

  async function hewiki(q: URLSearchParams): Promise<Out> {
    const article = q.get('article');
    if (!article) return json({ error: 'no article' }, 400);
    const key = 'hewiki|' + article;
    const h = hit(key);
    if (h) return h;
    try {
      const r = await ctx.fetch('https://he.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(article), {}, 15000);
      if (!r.ok) return json({});
      const j = await r.json();
      const img = j.originalimage || j.thumbnail;
      const poster = img && img.height > img.width * 1.25 ? img.source : null;
      return put(key, json({ description: j.extract || null, poster }), 7 * 24 * 3600 * 1000);
    } catch {
      return json({});
    }
  }

  async function wizdom(q: URLSearchParams): Promise<Out> {
    const imdb = q.get('imdb') || '';
    if (!/^tt\d+$/.test(imdb)) return json({ error: 'bad id' }, 400);
    const season = q.get('season');
    const episode = q.get('episode');
    let url = `https://wizdom.xyz/api/search?action=by_id&imdb=${imdb}`;
    if (season && episode) url += `&season=${Number(season)}&episode=${Number(episode)}`;
    const key = 'wizdom|' + url;
    const h = hit(key);
    if (h) return h;
    try {
      const r = await ctx.fetch(url, {}, 15000);
      const list = r.ok ? await r.json() : [];
      const out = (Array.isArray(list) ? list : []).map((x: any) => ({ id: 'wizdom-' + x.id, url: `https://wizdom.xyz/api/files/sub/${x.id}`, release: x.versioname || '' }));
      return put(key, json(out), 6 * 3600 * 1000);
    } catch {
      return json([]);
    }
  }

  // ---------- IMDb ratings for every title: IMDb's own daily file (free for personal use) ----------
  // kept compact: sorted title numbers + ratings x10, about 3 MB for ~630k titles
  const IMDB_TTL_MS = 24 * 3600 * 1000;
  const isApp = ctx.appMode ?? (typeof window !== 'undefined' && typeof globalThis.fetch === 'function');
  let imdbIds: Int32Array | null = null;
  let imdbVals: Uint8Array | null = null;
  let imdbVotes: Uint32Array | null = null; // how many people rated: a popularity signal for search
  let imdbAt = 0;
  let imdbLoading: Promise<void> | null = null;
  let imdbAppLoading: Promise<void> | null = null;
  let imdbBinCheckedAt = 0;
  let imdbIdbChecked = false;
  let imdbFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let lastActivityAt = Date.now();
  let activityListening = false;

  if (isApp) (globalThis as any).__acImdbReady = false;

  function notifyImdbReady() {
    if (!isApp) return;
    (globalThis as any).__acImdbReady = true;
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('ac-imdb-ready'));
      }
    } catch { /* ignore */ }
  }

  function applyImdbTable(table: ImdbRatingsTable, at: number) {
    imdbIds = table.ids;
    imdbVals = table.vals;
    imdbVotes = table.votes;
    imdbAt = at;
    notifyImdbReady();
  }

  async function loadImdb() {
    const r = await ctx.fetch('https://datasets.imdbws.com/title.ratings.tsv.gz', {}, 90000);
    if (!r.ok) throw new Error('imdb ' + r.status);
    const text = new TextDecoder().decode(gunzipSync(await r.bytes()));
    const ids: number[] = [];
    const vals: number[] = [];
    const votes: number[] = [];
    const NL = '\n', TAB = '\t';
    let pos = text.indexOf(NL) + 1;
    while (pos < text.length) {
      const end = text.indexOf(NL, pos);
      const line = text.slice(pos, end < 0 ? text.length : end);
      pos = end < 0 ? text.length : end + 1;
      const a = line.indexOf(TAB), b = line.indexOf(TAB, a + 1);
      if (a < 3 || b < 0) continue;
      const nv = Number(line.slice(b + 1));
      if (nv < 20) continue; // too few votes to mean anything
      ids.push(Number(line.slice(2, a)));
      votes.push(nv);
      vals.push(Math.round(Number(line.slice(a + 1, b)) * 10));
    }
    // the file is sorted as text ("tt10…" before "tt9…"): sort by number for the binary search
    const order = Array.from(ids.keys()).sort((a, b) => ids[a] - ids[b]);
    imdbIds = Int32Array.from(order, (i) => ids[i]);
    imdbVals = Uint8Array.from(order, (i) => vals[i]);
    imdbVotes = Uint32Array.from(order, (i) => votes[i]);
    imdbAt = Date.now();
    notifyImdbReady();
  }

  async function fetchImdbBin(): Promise<{ buf: ArrayBuffer; table: ImdbRatingsTable } | null> {
    try {
      const url = ctx.imdbBinUrl || './imdb-ratings.bin';
      const r = await globalThis.fetch(url, { cache: 'no-cache' });
      if (!r.ok) return null;
      const buf = await r.arrayBuffer();
      const table = decodeImdbRatingsBin(buf);
      if (!table) return null;
      return { buf, table };
    } catch {
      return null;
    }
  }

  function trackUserActivity() {
    if (activityListening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    activityListening = true;
    const bump = () => { lastActivityAt = Date.now(); };
    window.addEventListener('pointerdown', bump, { passive: true });
    window.addEventListener('keydown', bump, { passive: true });
  }

  function scheduleImdbFallback() {
    if (imdbFallbackTimer || imdbIds || imdbLoading) return;
    trackUserActivity();
    const delayMs = ctx.imdbFallbackDelayMs ?? 20000;
    const tick = (waitMs: number) => {
      imdbFallbackTimer = setTimeout(() => {
        imdbFallbackTimer = null;
        if (imdbIds || imdbLoading) return;
        const hash = (typeof location !== 'undefined' && location.hash) || '';
        if (hash.startsWith('#/watch') || hash.startsWith('#/torrent-play')) {
          tick(delayMs);
          return;
        }
        const idleFor = Date.now() - lastActivityAt;
        if (idleFor < delayMs) {
          tick(Math.max(500, delayMs - idleFor));
          return;
        }
        imdbLoading ??= loadImdb().catch(() => {}).finally(() => { imdbLoading = null; });
      }, waitMs);
    };
    tick(delayMs);
  }

  function ensureImdbApp() {
    if (imdbAppLoading) return imdbAppLoading;
    const now = Date.now();
    if (imdbIds && now - imdbAt < IMDB_TTL_MS) return Promise.resolve();
    if (now - imdbBinCheckedAt < 5 * 60 * 1000) return Promise.resolve();

    imdbAppLoading = (async () => {
      try {
        if (!imdbIdbChecked) {
          imdbIdbChecked = true;
          const cached = await readImdbIdb();
          if (cached) {
            const table = decodeImdbRatingsBin(cached.buf);
            if (table) {
              applyImdbTable(table, cached.at);
              if (Date.now() - cached.at < IMDB_TTL_MS) return;
            }
          }
        }
        imdbBinCheckedAt = Date.now();
        const fresh = await fetchImdbBin();
        if (fresh) {
          const ts = Date.now();
          applyImdbTable(fresh.table, ts);
          void writeImdbIdb(ts, fresh.buf);
          return;
        }
        if (!imdbIds) scheduleImdbFallback();
      } finally {
        imdbAppLoading = null;
      }
    })();
    return imdbAppLoading;
  }

  function imdbLookup(tt: string, wantVotes = false): number | undefined {
    if (!imdbIds || !imdbVals || !imdbVotes) return undefined;
    return lookupImdbInTable({ ids: imdbIds, vals: imdbVals, votes: imdbVotes }, tt, wantVotes);
  }
  async function imdb(q: URLSearchParams): Promise<Out> {
    const ids = (q.get('ids') || '').split(',').filter((x) => /^tt\d+$/.test(x)).slice(0, 200);
    if (isApp) {
      if (!imdbIds || Date.now() - imdbAt > IMDB_TTL_MS) void ensureImdbApp();
    } else if (!imdbIds || Date.now() - imdbAt > IMDB_TTL_MS) {
      imdbLoading ??= loadImdb().catch(() => {}).finally(() => { imdbLoading = null; });
      await imdbLoading;
    }
    const out: Record<string, number> = {};
    const wantVotes = q.get('votes') === '1';
    for (const id of ids) { const v = imdbLookup(id, wantVotes); if (v !== undefined) out[id] = v; }
    return json(out);
  }

  // ---------- film series and franchises (Wikidata): the next film, and spin-off shows as extra "seasons" ----------
  // Wikidata limits how fast it answers: one request at a time, and every answer kept for a week.
  let wdChain: Promise<unknown> = Promise.resolve();
  // the title page's own lookups (film series, spin-offs) get a second lane, so they do not wait
  // behind dozens of background name/poster lookups from the home screen
  let wdFastChain: Promise<unknown> = Promise.resolve();
  let wdPauseUntil = 0;
  const wdSlow = (params: string, fast = false) => {
    const once = async () => {
      const r = await ctx.fetch(`https://www.wikidata.org/w/api.php?format=json&${params}`, {}, 20000);
      if (r.status === 429) {
        // Wikidata says how long to wait (usually ~20-30 s); everyone waits that long
        const wait = Math.min(40, Math.max(3, Number(r.header('retry-after')) || 10));
        wdPauseUntil = Date.now() + wait * 1000;
        throw Object.assign(new Error('rate'), { rate: true });
      }
      return r.json();
    };
    const p = (fast ? wdFastChain : wdChain).then(async () => {
      for (let attempt = 0; ; attempt++) {
        try { if (wdPauseUntil > Date.now()) await new Promise((r) => setTimeout(r, wdPauseUntil - Date.now())); const j = await once(); await new Promise((r) => setTimeout(r, 150)); return j; }
        catch (e: any) {
          if (attempt >= 2 || !e?.rate) throw e;
        }
      }
    });
    if (fast) wdFastChain = p.catch(() => {});
    else wdChain = p.catch(() => {});
    return p;
  };
  const FILM_CLASSES = new Set(['Q11424', 'Q24869', 'Q202866', 'Q506240', 'Q24862', 'Q20650540', 'Q17517379', 'Q226730']);
  const dateOf = (e: any) => (e?.claims?.P577?.[0]?.mainsnak?.datavalue?.value?.time || e?.claims?.P580?.[0]?.mainsnak?.datavalue?.value?.time || '').slice(1, 11);
  const brief = (e: any, type: 'movie' | 'series') => ({
    imdb: claimStr(e, 'P345') as string,
    type,
    he: cleanLabel(e.labels?.he?.value),
    en: e.labels?.en?.value || e.labels?.mul?.value || null,
    year: dateOf(e).slice(0, 4) || null,
    date: dateOf(e),
  });
  async function entities(ids: string[], props = 'claims|labels', fast = false) {
    const out: Record<string, any> = {};
    for (let i = 0; i < ids.length; i += 50) {
      const j = await wdSlow(`action=wbgetentities&ids=${ids.slice(i, i + 50).join('|')}&props=${props}&languages=he|en|mul`, fast);
      Object.assign(out, j.entities || {});
    }
    return out;
  }
  async function members(prop: string, q: string, fast = false) {
    const s = await wdSlow(`action=query&list=search&srlimit=60&srsearch=${encodeURIComponent(`haswbstatement:${prop}=${q}`)}`, fast);
    return (s.query?.search || []).map((x: any) => x.title as string);
  }

  async function franchise(q: URLSearchParams): Promise<Out> {
    const tt = q.get('imdb') || '';
    const type = q.get('type') === 'series' ? 'series' : 'movie';
    if (!/^tt\d+$/.test(tt)) return json({ error: 'bad id' }, 400);
    const store = await blob('franchise');
    const key = type + ':' + tt;
    const cached = store[key];
    if (cached && cached.at > Date.now() - 7 * 24 * 3600 * 1000) return json(cached.v);
    try {
      const s = await wdSlow(`action=query&list=search&srsearch=${encodeURIComponent('haswbstatement:P345=' + tt)}`, true);
      const qid = s.query?.search?.[0]?.title;
      const result: any = { collection: [], related: [], next: null, prev: null };
      if (qid) {
        const me = (await entities([qid], undefined, true))[qid];
        const isShow = (e: any) => claimId(e, 'P31').some((c) => SERIES_CLASSES.has(c));
        const isFilm = (e: any) => claimId(e, 'P31').some((c) => FILM_CLASSES.has(c));
        const hasImdb = (e: any) => /^tt\d+$/.test(claimStr(e, 'P345') || '');
        if (type === 'movie') {
          // the smallest film series it belongs to (e.g. "Avengers", not the whole Marvel universe)
          let best: any[] = [];
          for (const sq of claimId(me, 'P179').slice(0, 4)) {
            const ids = await members('P179', sq, true);
            if (ids.length > 40) continue;
            const ents = await entities(ids, undefined, true);
            const films = Object.values<any>(ents).filter((e) => isFilm(e) && hasImdb(e)).map((e) => brief(e, 'movie')).filter((f) => f.date);
            if (films.length >= 2 && (!best.length || films.length < best.length)) best = films;
          }
          best.sort((a, b) => a.date.localeCompare(b.date));
          result.collection = best;
          const i = best.findIndex((f) => f.imdb === tt);
          if (i >= 0) { result.prev = best[i - 1] || null; result.next = best[i + 1] || null; }
          // a direct "followed by" link wins
          const nextQ = claimId(me, 'P156')[0];
          if (nextQ) {
            const n = (await entities([nextQ], undefined, true))[nextQ];
            if (n && hasImdb(n) && isFilm(n)) result.next = brief(n, 'movie');
          }
        } else {
          // shows that continue it or share its franchise (spin-offs, sequels): shown as extra "seasons"
          // 'followed by' / 'follows' (New Blood, Original Sin…) is one quick lookup; the whole-franchise
          // search is rate-limited by Wikidata (tens of seconds), so only when there is no direct link
          const ids = new Set<string>([...claimId(me, 'P156'), ...claimId(me, 'P155')]);
          if (!ids.size) for (const fq of claimId(me, 'P8345').slice(0, 1)) (await members('P8345', fq, true)).forEach((x: string) => ids.add(x));
          ids.delete(qid);
          const ents = await entities([...ids].slice(0, 80), undefined, true);
          result.related = Object.values<any>(ents)
            .filter((e) => isShow(e) && hasImdb(e) && claimStr(e, 'P345') !== tt)
            .map((e) => brief(e, 'series'))
            .sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
          result.films = Object.values<any>(ents).filter((e) => isFilm(e) && hasImdb(e)).map((e) => brief(e, 'movie')).sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
        }
      }
      store[key] = { at: Date.now(), v: result };
      persist('franchise');
      return json(result);
    } catch (e: any) {
      return json({ collection: [], related: [], next: null, prev: null, error: String(e?.message || e) });
    }
  }

  // ---------- one poster, name and description per season ----------
  // Anthologies (Monster: Dahmer, Menendez, Ed Gein...) and shows whose seasons are separate stories
  // (Cyberpunk: Edgerunners 2) keep one IMDb id. Wikidata lists their seasons as items of their own,
  // each with its Hebrew / English Wikipedia article (summary + poster); TVmaze fills missing posters.
  const SEASON_CLASS = 'Q3464665';
  const plain = (h: string) => h.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();
  async function wikiSummary(site: 'he' | 'en', title: string) {
    try {
      const r = await ctx.fetch(`https://${site}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, {}, 15000);
      if (!r.ok) return null;
      const j = await r.json();
      return { text: (j.extract || '').trim() || null, image: j.originalimage?.source || j.thumbnail?.source || null };
    } catch { return null; }
  }
  async function seasons(q: URLSearchParams): Promise<Out> {
    const tt = q.get('imdb') || '';
    if (!/^tt\d+$/.test(tt)) return json({ error: 'bad id' }, 400);
    const store = await blob('seasons');
    const cached = store[tt];
    if (cached && cached.at > Date.now() - 7 * 24 * 3600 * 1000) return json(cached.v);
    try {
      const out: Record<number, any> = {};
      // Wikidata: the show, then its season items
      const s = await wdSlow(`action=query&list=search&srlimit=6&srsearch=${encodeURIComponent('haswbstatement:P345=' + tt)}`);
      const found = await entities((s.query?.search || []).map((x: any) => x.title));
      const isSeason = (e: any) => claimId(e, 'P31').includes(SEASON_CLASS);
      const isShow = (e: any) => claimId(e, 'P31').some((c) => SERIES_CLASSES.has(c));
      let show: any = Object.values<any>(found).find((e) => isShow(e) && !isSeason(e));
      if (!show) {
        const parent = Object.values<any>(found).map((e) => claimId(e, 'P179')[0]).find(Boolean);
        if (parent) show = (await entities([parent]))[parent];
      }
      if (show) {
        const ord = new Map<string, number>();
        const num = (v: any) => { const n = parseInt(String(v || ''), 10); return n > 0 && n < 200 ? n : null; };
        for (const st of show.claims?.P527 || []) {
          const id = st.mainsnak?.datavalue?.value?.id;
          const n = num(st.qualifiers?.P1545?.[0]?.datavalue?.value);
          if (id) ord.set(id, n ?? 0);
        }
        for (const id of await members('P179', show.id)) if (!ord.has(id)) ord.set(id, 0);
        const ents = await entities([...ord.keys()].slice(0, 60), 'claims|labels|sitelinks');
        const items: any[] = [];
        for (const [id, n0] of ord) {
          const e = ents[id];
          if (!e || !isSeason(e)) continue;
          let n = n0 || null;
          if (!n) for (const st of e.claims?.P179 || []) if (st.mainsnak?.datavalue?.value?.id === show.id) n = num(st.qualifiers?.P1545?.[0]?.datavalue?.value);
          items.push({ e, n, date: dateOf(e) });
        }
        // a sequel kept under the same IMDb id ("Edgerunners 2") counts as the next season
        for (const nq of claimId(show, 'P156')) {
          const e = (await entities([nq], 'claims|labels|sitelinks'))[nq];
          const own = claimStr(e, 'P345');
          if (e && isShow(e) && (!own || own === tt)) items.push({ e, n: null, date: dateOf(e), sequel: true });
        }
        if (items.some((x) => !x.n)) {
          // missing numbers: count by date
          items.sort((a, b) => (a.n || 999) - (b.n || 999) || (a.date || '9').localeCompare(b.date || '9'));
          let last = 0;
          for (const x of items) { if (!x.n) x.n = last + 1; last = Math.max(last, x.n); }
        }
        for (const x of items) {
          const e = x.e;
          out[x.n] = {
            he: e.labels?.he?.value || null,
            en: e.labels?.en?.value || e.labels?.mul?.value || null,
            heWiki: e.sitelinks?.hewiki?.title || null,
            enWiki: e.sitelinks?.enwiki?.title || null,
            year: (x.date || '').slice(0, 4) || null,
          };
        }
        // the Wikipedia articles: description and poster
        const jobs = Object.entries(out).map(([, v]) => async () => {
          const [he, en] = await Promise.all([v.heWiki ? wikiSummary('he', v.heWiki) : null, v.enWiki ? wikiSummary('en', v.enWiki) : null]);
          v.heText = he?.text || null; v.enText = en?.text || null;
          v.image = he?.image || en?.image || null;
          delete v.heWiki; delete v.enWiki;
        });
        for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4).map((f) => f()));
      }
      // TVmaze: season posters (and English summaries) where Wikipedia had none
      try {
        const sh = await ctx.fetch(`https://api.tvmaze.com/lookup/shows?imdb=${tt}`, {}, 15000);
        if (sh.ok) {
          const { id } = await sh.json();
          const r = await ctx.fetch(`https://api.tvmaze.com/shows/${id}/seasons`, {}, 15000);
          if (r.ok) for (const x of await r.json()) {
            const n = x.number;
            const img = x.image?.original || x.image?.medium || null;
            const txt = x.summary ? plain(x.summary) : null;
            if (!img && !txt && !x.name) continue;
            const v = (out[n] ??= { he: null, en: null, year: (x.premiereDate || '').slice(0, 4) || null });
            v.image ??= img;
            v.enText ??= txt;
            if (!v.en && x.name) v.en = x.name;
          }
        }
      } catch { /* TVmaze is a bonus */ }
      store[tt] = { at: Date.now(), v: out };
      persist('seasons');
      return json(out);
    } catch (e: any) {
      return json({ error: String(e?.message || e) });
    }
  }

  let mdbBlockedUntil = 0;
  let mdbBlockedKey = '';
  let omdbBlockedUntil = 0;
  let omdbBlockedKey = '';
  const tmdbInflight = new Map<string, Promise<string | null | undefined>>();
  const omdbInflight = new Map<string, Promise<{ status: 'ok'; data: Record<string, any> } | { status: 'blocked' | 'error' }>>();
  const RATINGS_TTL = 30 * 24 * 3600 * 1000;
  const NO_IMDB_TTL = 7 * 24 * 3600 * 1000;
  const OMDB_CARD_DAILY_CAP = 850; // leave ~150/day of OMDb's 1000/day free quota reserved for detail pages

  function omdbUsedToday(store: Record<string, any>) {
    const day = new Date().toISOString().slice(0, 10);
    return store._omdbQuota?.day === day ? Number(store._omdbQuota.count) || 0 : 0;
  }
  function bumpOmdbQuota(store: Record<string, any>) {
    const day = new Date().toISOString().slice(0, 10);
    const cur = store._omdbQuota?.day === day ? Number(store._omdbQuota.count) || 0 : 0;
    store._omdbQuota = { day, count: cur + 1 };
  }

  async function resolveImdbId(type: string, tmdbId: string, tmdbKey: string, store: Record<string, any>, tmdbCache: Record<string, any>): Promise<string | null | undefined> {
    if (!/^\d+$/.test(tmdbId)) return null;
    const cachedImdb = store[`tmdb:${type}:${tmdbId}`]?.r?.imdbId;
    if (cachedImdb && /^tt\d+$/.test(cachedImdb)) return cachedImdb;
    const tk = `${type}:${tmdbId}`;
    const tc = tmdbCache[tk];
    if (tc && (tc.id || tc.at > Date.now() - NO_IMDB_TTL)) return tc.id;
    if (!tmdbKey) return undefined;
    const existing = tmdbInflight.get(tk);
    if (existing) return existing;
    const tvType = type === 'movie' ? 'movie' : 'tv';
    const bearer = tmdbKey.startsWith('eyJ');
    const url = `https://api.themoviedb.org/3/${tvType}/${tmdbId}/external_ids${bearer ? '' : `?api_key=${encodeURIComponent(tmdbKey)}`}`;
    const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${tmdbKey}` } : {};
    const p = (async (): Promise<string | null | undefined> => {
      try {
        const r = await ctx.fetch(url, { headers }, 15000);
        if (r.status === 404) {
          tmdbCache[tk] = { at: Date.now(), id: null };
          persist('tmdb-imdb');
          return null;
        }
        if (!r.ok) return undefined;
        const j = await r.json();
        const id = j?.imdb_id && /^tt\d+$/.test(j.imdb_id) ? j.imdb_id : null;
        tmdbCache[tk] = { at: Date.now(), id };
        persist('tmdb-imdb');
        return id;
      } catch {
        return undefined;
      }
    })().finally(() => tmdbInflight.delete(tk));
    tmdbInflight.set(tk, p);
    return p;
  }

  async function fetchOmdbDedup(imdbId: string, omdbKey: string, store: Record<string, any>): Promise<{ status: 'ok'; data: Record<string, any> } | { status: 'blocked' | 'error' }> {
    const existing = omdbInflight.get(imdbId);
    if (existing) return existing;
    const p = (async (): Promise<{ status: 'ok'; data: Record<string, any> } | { status: 'blocked' | 'error' }> => {
      try {
        const r = await ctx.fetch(`https://www.omdbapi.com/?i=${imdbId}&apikey=${encodeURIComponent(omdbKey)}`, {}, 15000);
        if (r.status === 401 || r.status === 402 || r.status === 403 || r.status === 429) {
          const j = await r.json().catch(() => null);
          const err = String(j?.Error || '');
          const isLimit = r.status === 402 || r.status === 429 || /limit/i.test(err);
          omdbBlockedUntil = Date.now() + (isLimit ? 30 * 60 * 1000 : 60 * 1000);
          omdbBlockedKey = omdbKey;
          return { status: 'blocked' };
        }
        if (!r.ok) return { status: 'error' };
        const j = await r.json().catch(() => null);
        if (!j || typeof j !== 'object') return { status: 'error' };
        bumpOmdbQuota(store);
        if (j.Response === 'False') {
          const err = String(j.Error || '');
          if (/limit/i.test(err)) { omdbBlockedUntil = Date.now() + 30 * 60 * 1000; omdbBlockedKey = omdbKey; return { status: 'blocked' }; }
          if (/invalid api key|no api key/i.test(err)) { omdbBlockedUntil = Date.now() + 60 * 1000; omdbBlockedKey = omdbKey; return { status: 'blocked' }; }
          // confirmed miss ("Movie not found!", "Incorrect IMDb ID.", etc.) — cache long-term
          return { status: 'ok', data: { imdbId } };
        }
        return { status: 'ok', data: { ...parseOmdb(j), imdbId } };
      } catch {
        return { status: 'error' };
      }
    })().finally(() => omdbInflight.delete(imdbId));
    omdbInflight.set(imdbId, p);
    return p;
  }

  async function ratings(q: URLSearchParams, i: In): Promise<Out> {
    const store = await blob('ratings-cache');
    const mdbKey = i.headers?.['x-mdblist'] || '';
    const omdbKey = i.headers?.['x-omdb'] || '';
    const tmdbKey = i.headers?.['x-tmdb'] || '';
    const priority = q.get('priority') === '1';
    if (mdbKey && mdbKey !== mdbBlockedKey) mdbBlockedUntil = 0;
    if (omdbKey && omdbKey !== omdbBlockedKey) omdbBlockedUntil = 0;

    const ids = (q.get('ids') || '').split(',').filter((x) => /^(imdb|tmdb):(movie|show):[\w]+$/.test(x)).slice(0, 60);
    const out: Record<string, any> = {};
    const needMdb: string[] = [];
    const needOmdb: string[] = [];
    const now = Date.now();
    let dirty = false;

    for (const id of ids) {
      const c = store[id];
      const ttl = c?.src === 'no-imdb' ? NO_IMDB_TTL : RATINGS_TTL;
      const fresh = !!(c && c.at && c.r && c.at > now - ttl);
      // legacy empty `{}` entries without `src` may have been poisoned by past MDBList errors: re-fetch them
      const valid = fresh && (!!c.src || hasAnyRating(c.r));
      if (valid) {
        if (hasRt(c.r) || c.src === 'omdb' || c.src === 'no-imdb') {
          out[id] = c.r;
          continue;
        }
        // cached from MDBList without RT: serve as-is for normal cards when MDBList is active,
        // otherwise let OMDb check once (especially on detail pages or when there is no MDBList key)
        out[id] = c.r;
        if (omdbKey && (priority || !mdbKey)) needOmdb.push(id);
        continue;
      }
      if (mdbKey) needMdb.push(id);
      else if (omdbKey) needOmdb.push(id);
    }

    if (mdbKey && needMdb.length && Date.now() > mdbBlockedUntil) {
      let n = 0;
      const worker = async () => {
        while (n < needMdb.length && Date.now() > mdbBlockedUntil) {
          const id = needMdb[n++];
          const [prov, type, val] = id.split(':');
          try {
            const r = await ctx.fetch(`https://api.mdblist.com/${prov}/${type}/${val}?apikey=${encodeURIComponent(mdbKey)}`, {}, 15000);
            if (r.status === 429) { mdbBlockedUntil = Date.now() + 15 * 60 * 1000; mdbBlockedKey = mdbKey; break; }
            if (r.status === 401 || r.status === 403) { mdbBlockedUntil = Date.now() + 60 * 1000; mdbBlockedKey = mdbKey; break; }
            if (r.status === 404) {
              store[id] = { at: Date.now(), r: {}, src: 'mdblist' };
              out[id] = {};
              dirty = true;
              continue;
            }
            if (!r.ok) continue;
            const j = await r.json().catch(() => null);
            if (!j || j.error || j.response === false) {
              const msg = String(j?.error || '');
              if (/limit|rate|quota/i.test(msg)) { mdbBlockedUntil = Date.now() + 15 * 60 * 1000; mdbBlockedKey = mdbKey; break; }
              if (/invalid|key|unauth/i.test(msg)) { mdbBlockedUntil = Date.now() + 60 * 1000; mdbBlockedKey = mdbKey; break; }
              continue;
            }
            const parsed = parseMdblist(j);
            const merged = mergeRatings(store[id]?.r, parsed);
            store[id] = { at: Date.now(), r: merged, src: 'mdblist' };
            if (merged.imdbId && prov !== 'imdb') {
              const ik = `imdb:${type}:${merged.imdbId}`;
              if (!store[ik] || !hasRt(store[ik].r)) store[ik] = { at: Date.now(), r: mergeRatings(store[ik]?.r, merged), src: 'mdblist' };
            }
            out[id] = merged;
            dirty = true;
          } catch { /* next time or OMDb fallback */ }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }

    // Any id MDBList couldn't resolve (blocked / errored), or detail page still missing RT, falls back to OMDb
    if (omdbKey) {
      for (const id of needMdb) {
        if (out[id] === undefined || (priority && !hasRt(out[id]))) needOmdb.push(id);
      }
    }

    const omdbList = [...new Set(needOmdb)];
    if (omdbKey && omdbList.length && Date.now() > omdbBlockedUntil) {
      const tmdbCache = await blob('tmdb-imdb');
      let n = 0;
      const worker = async () => {
        while (n < omdbList.length && Date.now() > omdbBlockedUntil) {
          const id = omdbList[n++];
          const [prov, type, val] = id.split(':');
          const imdbId = prov === 'imdb'
            ? (/^tt\d+$/.test(val) ? val : null)
            : await resolveImdbId(type, val, tmdbKey, store, tmdbCache);
          if (imdbId === null) {
            const existing = store[id]?.r || {};
            store[id] = { at: Date.now(), r: existing, src: 'no-imdb' };
            out[id] = existing;
            dirty = true;
            continue;
          }
          if (!imdbId) continue;

          const imdbKey = `imdb:${type}:${imdbId}`;
          const byImdb = store[imdbKey];
          if (byImdb && byImdb.at > Date.now() - RATINGS_TTL && (hasRt(byImdb.r) || byImdb.src === 'omdb')) {
            const merged = mergeRatings(store[id]?.r, { ...byImdb.r, imdbId });
            store[id] = { at: Date.now(), r: merged, src: byImdb.src || 'omdb' };
            out[id] = merged;
            dirty = true;
            continue;
          }

          if (!priority && omdbUsedToday(store) >= OMDB_CARD_DAILY_CAP) break;

          const res = await fetchOmdbDedup(imdbId, omdbKey, store);
          if (res.status === 'blocked') break;
          if (res.status !== 'ok') continue;
          const merged = mergeRatings(store[id]?.r, res.data);
          store[id] = { at: Date.now(), r: merged, src: 'omdb' };
          store[imdbKey] = { at: Date.now(), r: mergeRatings(store[imdbKey]?.r, merged), src: 'omdb' };
          out[id] = merged;
          dirty = true;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }

    if (dirty) persist('ratings-cache');
    return json(out);
  }

  // Likes and loves live in Stremio's own Liked / Loved addons: trade the session key for each addon's key,
  // then page through its catalogs. Loved comes first, so a title in both counts as loved.
  async function stremioLikes(authKey: string) {
    const base = 'https://likes.stremio.com';
    const out: { id: string; status: 'loved' | 'liked'; type: string; name?: string }[] = [];
    for (const status of ['loved', 'liked'] as const) {
      const k = await ctx.fetch(`${base}/getAddonKey?key=${encodeURIComponent(authKey)}&addon=${status}`, {}, 10000).then((r) => r.json()).catch(() => null);
      if (!k?.key) continue;
      const root = `${base}/addons/${status}/movies-shows/user%3D${encodeURIComponent(k.key)}`;
      for (const type of ['movie', 'series']) {
        // pages are as long as the addon makes them: keep going until one comes back empty
        for (let skip = 0, page = 0; page < 40; page++) {
          const url = `${root}/catalog/${type}/stremio-${status}-${type}${skip ? `/skip=${skip}` : ''}.json`;
          const metas: any[] = await ctx.fetch(url, {}, 15000).then((r) => r.json()).then((j: any) => j?.metas || []).catch(() => []);
          for (const m of metas) if (m?.id) out.push({ id: String(m.id), status, type, name: m.name });
          if (!metas.length) break;
          skip += metas.length;
        }
      }
    }
    return out;
  }

  const STREMIO_API_METHODS = new Set([
    'login',
    'logout',
    'getUser',
    'addonCollectionGet',
    'addonCollectionSet',
    'datastoreGet',
    'datastorePut',
  ]);

  async function stremioApi(i: In): Promise<Out> {
    try {
      const parsed = JSON.parse(i.body || '{}');
      const method = typeof parsed?.method === 'string' ? parsed.method : '';
      if (!STREMIO_API_METHODS.has(method)) return json({ error: 'bad method' }, 400);
      const ms = method.startsWith('datastore') || method.startsWith('addonCollection') ? 30000 : 20000;
      const r = await ctx.fetch(
        `https://api.strem.io/api/${method}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parsed.payload || {}) },
        ms,
      );
      const data = await r.json().catch(() => null);
      if (data === null) return json({ error: 'upstream ' + r.status }, r.ok ? 502 : r.status);
      return json(data, r.status);
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 502);
    }
  }

  async function stremioLikesRoute(i: In): Promise<Out> {
    try {
      const { authKey } = JSON.parse(i.body || '{}');
      if (!authKey || typeof authKey !== 'string') return json({ error: 'no auth' }, 400);
      const ratings = await stremioLikes(authKey);
      return json({ ratings });
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 502);
    }
  }

  async function stremioLikeSend(i: In): Promise<Out> {
    try {
      const { authToken, mediaId, mediaType, status } = JSON.parse(i.body || '{}');
      if (!authToken || typeof authToken !== 'string' || !mediaId || typeof mediaId !== 'string') {
        return json({ error: 'bad request' }, 400);
      }
      const mt = mediaType === 'series' ? 'series' : mediaType === 'movie' ? 'movie' : null;
      const st = status === 'liked' || status === 'loved' || status === null ? status : undefined;
      if (!mt || st === undefined) return json({ error: 'bad request' }, 400);
      const r = await ctx.fetch(
        'https://likes.stremio.com/api/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ authToken, mediaId, mediaType: mt, status: st }),
        },
        15000,
      );
      const data = await r.json().catch(() => ({ ok: r.ok }));
      return json(data, r.ok ? 200 : r.status);
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 502);
    }
  }

  async function stremioLibrary(i: In): Promise<Out> {
    try {
      const { email, password } = JSON.parse(i.body || '{}');
      const post = (url: string, body: unknown, ms = 20000) => ctx.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, ms).then((r) => r.json());
      const login = await post('https://api.strem.io/api/login', { type: 'Login', email, password, facebook: false });
      const authKey = login?.result?.authKey;
      if (!authKey) return json({ error: 'login' }, 401);
      try {
        const [lib, ratings] = await Promise.all([
          post('https://api.strem.io/api/datastoreGet', { authKey, collection: 'libraryItem', ids: [], all: true }, 30000),
          stremioLikes(authKey).catch(() => []),
        ]);
        return json({ items: lib?.result || [], ratings });
      } finally {
        post('https://api.strem.io/api/logout', { type: 'Logout', authKey }, 10000).catch(() => {});
      }
    } catch (e: any) {
      return json({ error: String(e?.message || e) }, 502);
    }
  }

  // ---------- automatic subtitle translation (cache + Gemini / Google Translate) ----------
  const SUB_TR_KEY_RE = /^[a-zA-Z0-9_.:-]{4,120}$/;
  const SUB_TR_MAX_TRACKS = 80;
  const SUB_TR_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite']; // gemini-2.x retired (404)
  const SUB_TR_LANG_MAP: Record<string, string> = {
    he: 'iw', heb: 'iw', iw: 'iw', en: 'en', eng: 'en', ja: 'ja', jpn: 'ja',
    es: 'es', spa: 'es', fr: 'fr', fre: 'fr', fra: 'fr', de: 'de', ger: 'de', deu: 'de',
    ru: 'ru', rus: 'ru', ko: 'ko', kor: 'ko', zh: 'zh-CN', zho: 'zh-CN', chi: 'zh-CN',
    ar: 'ar', ara: 'ar', it: 'it', ita: 'it', pt: 'pt', por: 'pt', tr: 'tr', tur: 'tr',
    pl: 'pl', pol: 'pl', nl: 'nl', nld: 'nl', uk: 'uk', ukr: 'uk', auto: 'auto',
  };
  const subTrGoogleLang = (code?: string) => {
    const raw = String(code || '').trim().toLowerCase().replace(/_/g, '-');
    return SUB_TR_LANG_MAP[raw] || SUB_TR_LANG_MAP[raw.split('-')[0]] || 'auto';
  };
  const subTrLangName = (code?: string) => {
    const c = String(code || '').trim().toLowerCase();
    if (c === 'he' || c === 'heb' || c === 'iw') return 'Hebrew';
    if (c === 'en' || c === 'eng') return 'English';
    if (c === 'ja' || c === 'jpn') return 'Japanese';
    return c && c !== 'auto' ? c : 'the source language';
  };

  async function googleTranslateSingle(text: string, sl: string, tl: string): Promise<string> {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const r = await ctx.fetch(url, {}, 20000);
    if (!r.ok) throw new Error('google ' + r.status);
    const j = await r.json();
    return Array.isArray(j?.[0]) ? j[0].map((part: any) => (Array.isArray(part) ? part[0] : '')).join('') : '';
  }

  async function googleTranslateBatchServer(texts: string[], from: string, to: string): Promise<string[]> {
    const sl = subTrGoogleLang(from);
    const tl = subTrGoogleLang(to || 'he');
    // Keep this preparation in step with autoTranslateCore. The packaged server
    // ships core/ only, so importing the browser lib would break desktop startup.
    const out = [...texts];
    const jobs = texts.flatMap((text, idx) => {
      const stripped = text.replace(/<\/?[ibu]>/gi, '').trim();
      if (!/\p{L}/u.test(stripped)) return [];
      const lines = stripped.split(/\r?\n/);
      const dialogue = lines.filter(line => /^\s*[-–—]\s*\S/.test(line)).length >= 2;
      return [{ idx, prepared: dialogue ? lines.join('\n') : lines.join(' ') }];
    });
    const apply = (idx: number, translated: string) => {
      if (!translated.trim()) return;
      // The player restores the complete cue style; preserve outer styling here too.
      const outer = /^(<([ibu])>)([\s\S]*)(<\/\2>)$/i.exec(texts[idx].trim());
      let value = translated.trim();
      if (outer && !value.startsWith(outer[1])) value = outer[1] + value + outer[4];
      out[idx] = fixHebrewPunctuation([{ s: 0, e: 1, t: value }])[0].t;
    };
    const runSlice = async (slice: typeof jobs): Promise<void> => {
      if (!slice.length) return;
      if (slice.length === 1) {
        apply(slice[0].idx, await googleTranslateSingle(slice[0].prepared, sl, tl));
        return;
      }
      const combined = slice.map(x => x.prepared).join('\n');
      let prefix = '99173';
      for (let b = 907; b < 999; b++) if (!combined.includes(String(b) + '0')) { prefix = String(b); break; }
      const joined = slice.map((x, i) => i === 0 ? x.prepared : '\n\n' + prefix + String(i).padStart(3, '0') + '\n\n' + x.prepared).join('');
      const translated = await googleTranslateSingle(joined, sl, tl);
      const re = new RegExp('\\s*' + prefix + '(\\d{3})\\s*', 'g');
      const marks = Array.from(translated.matchAll(re));
      if (marks.length === slice.length - 1 && marks.every((m, i) => Number(m[1]) === i + 1)) {
        let pos = 0;
        const parts = marks.map(m => { const part = translated.slice(pos, m.index).trim(); pos = m.index! + m[0].length; return part; });
        parts.push(translated.slice(pos).trim());
        if (parts.every(Boolean)) { parts.forEach((part, i) => apply(slice[i].idx, part)); return; }
      }
      const mid = Math.floor(slice.length / 2);
      await runSlice(slice.slice(0, mid));
      await runSlice(slice.slice(mid));
    };
    let chunk: typeof jobs = [];
    let length = 0;
    for (const job of jobs) {
      const extra = job.prepared.length + 14;
      if (chunk.length && (chunk.length >= 18 || length + extra > 1100)) {
        await runSlice(chunk); chunk = []; length = 0;
      }
      chunk.push(job); length += extra;
    }
    await runSlice(chunk);
    return out;
  }

  function parseGeminiSubJson(payload: any, count: number): Array<string | null> | null {
    const parts = payload?.candidates?.[0]?.content?.parts;
    let raw = Array.isArray(parts)
      ? parts.filter((p: any) => typeof p?.text === 'string' && !p?.thought).map((p: any) => p.text).join('').trim()
      : '';
    if (!raw) return null;
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
    if (fenced) raw = fenced[1].trim();
    let parsed: any;
    try { parsed = JSON.parse(raw); } catch {
      const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
      if (a >= 0 && b > a) { try { parsed = JSON.parse(raw.slice(a, b + 1)); } catch { return null; } }
      else return null;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const inner = parsed.translations && typeof parsed.translations === 'object' ? parsed.translations : parsed;
      if (Array.isArray(inner)) parsed = inner;
      else {
        const out: Array<string | null> = Array(count).fill(null);
        let hits = 0;
        for (let i = 0; i < count; i++) {
          const v = inner[String(i)] ?? inner[i];
          if (typeof v === 'string' && v.trim()) { out[i] = v; hits++; }
        }
        return hits > 0 ? out : null;
      }
    }
    if (Array.isArray(parsed)) {
      const out: Array<string | null> = Array(count).fill(null);
      let hits = 0;
      if (parsed.every((x) => typeof x === 'string')) {
        if (parsed.length !== count) return null;
        for (let i = 0; i < count; i++) if (parsed[i].trim()) { out[i] = parsed[i]; hits++; }
        return hits > 0 ? out : null;
      }
      for (const e of parsed) {
        const idx = Number(e?.i ?? e?.index ?? e?.id);
        const val = e?.t ?? e?.text ?? e?.translation;
        if (Number.isInteger(idx) && idx >= 0 && idx < count && typeof val === 'string' && val.trim()) { out[idx] = val; hits++; }
      }
      return hits > 0 ? out : null;
    }
    return null;
  }

  async function geminiTranslateBatchServer(
    apiKey: string,
    opts: { texts: string[]; prevContext?: string[]; nextContext?: string[]; from: string; to: string; title?: string },
  ): Promise<{ ok: true; texts: Array<string | null> } | { ok: false; status: number }> {
    const toName = subTrLangName(opts.to || 'he');
    const isHe = toName === 'Hebrew';
    const systemText = [
      `You are an expert film and TV subtitle translator translating from ${subTrLangName(opts.from)} to natural, idiomatic ${toName}.`,
      isHe ? 'Use natural spoken Israeli Hebrew. Keep character/place names consistent and accurately transliterated. Match tone, slang, and gender from context.' : 'Keep names consistent and match tone.',
      'Keep subtitle lines concise (max ~42 chars per line, max 2 lines). Preserve \\n line breaks (especially "- ...\\n- ..." dialogue turns) and HTML tags (<i>, <b>, <u>).',
      'Return ONLY a valid JSON object mapping each string index ("0", "1", ...) to its translated string. Keep every key; never merge or skip cues; never include context lines.',
    ].join(' ');
    const userPayload: Record<string, unknown> = {};
    if (opts.title) userPayload.title = opts.title;
    if (opts.prevContext?.length) userPayload.previous_context_readonly = opts.prevContext.slice(-6);
    const cuesObj: Record<string, string> = {};
    for (let i = 0; i < opts.texts.length; i++) cuesObj[String(i)] = opts.texts[i];
    userPayload.cues_to_translate = cuesObj;
    if (opts.nextContext?.length) userPayload.next_context_readonly = opts.nextContext.slice(0, 6);

    let lastStatus = 502;
    for (const model of SUB_TR_GEMINI_MODELS) {
      const generationConfig: Record<string, unknown> = { temperature: 0.2, responseMimeType: 'application/json' };
      generationConfig.thinkingConfig = /lite/.test(model) ? { thinkingLevel: 'minimal' } : { thinkingLevel: 'low' };
      const body = JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig,
      });
      try {
        const r = await ctx.fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body },
          45000,
        );
        lastStatus = r.status;
        if (r.status === 404 || r.status === 429 || r.status >= 500) continue; // busy: try the next model
        if (!r.ok) return { ok: false, status: r.status };
        const parsed = parseGeminiSubJson(await r.json(), opts.texts.length);
        if (parsed) return { ok: true, texts: parsed };
        return { ok: false, status: 502 };
      } catch {
        lastStatus = 502;
      }
    }
    return { ok: false, status: lastStatus };
  }

  async function translateSubs(q: URLSearchParams, i: In): Promise<Out> {
    const method = (i.method || 'GET').toUpperCase();
    if (method === 'GET') {
      const key = (q.get('key') || '').trim();
      if (!SUB_TR_KEY_RE.test(key)) return json({ error: 'bad key' }, 400);
      const store = await blob('sub-translations');
      const entry = store[key];
      if (!entry || !Array.isArray(entry.cues)) return json({ hit: false });
      return json({ hit: true, ...entry });
    }
    if (method === 'PUT') {
      try {
        const body = JSON.parse(i.body || '{}');
        const key = typeof body?.key === 'string' ? body.key.trim() : '';
        if (!SUB_TR_KEY_RE.test(key) || !Array.isArray(body?.cues) || body.cues.length > 25000) {
          return json({ error: 'bad payload' }, 400);
        }
        const cues = body.cues
          .filter((c: any) => c && typeof c.s === 'number' && typeof c.e === 'number' && typeof c.t === 'string')
          .map((c: any) => ({ s: c.s, e: c.e, t: c.t }));
        const store = await blob('sub-translations');
        store[key] = {
          key,
          cues,
          from: typeof body.from === 'string' ? body.from : 'auto',
          to: typeof body.to === 'string' ? body.to : 'he',
          engine: body.engine === 'gemini' || body.engine === 'google' ? body.engine : 'custom',
          complete: !!body.complete,
          translatedCount: typeof body.translatedCount === 'number' ? body.translatedCount : cues.length,
          ...(Array.isArray(body.translatedIndices) ? { translatedIndices: body.translatedIndices } : {}),
          updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now(),
        };
        const keys = Object.keys(store);
        if (keys.length > SUB_TR_MAX_TRACKS) {
          keys.sort((a, b) => (store[a]?.updatedAt || 0) - (store[b]?.updatedAt || 0));
          for (const old of keys.slice(0, keys.length - SUB_TR_MAX_TRACKS)) delete store[old];
        }
        persist('sub-translations');
        return json({ ok: true });
      } catch {
        return json({ error: 'bad json' }, 400);
      }
    }
    if (method === 'POST') {
      try {
        const body = JSON.parse(i.body || '{}');
        const texts: string[] = Array.isArray(body?.texts)
          ? body.texts.filter((x: unknown): x is string => typeof x === 'string')
          : [];
        if (!texts.length || texts.length > 80) return json({ error: 'bad texts' }, 400);
        const from = typeof body?.from === 'string' ? body.from : 'auto';
        const to = typeof body?.to === 'string' ? body.to : 'he';
        const title = typeof body?.title === 'string' ? body.title.slice(0, 140) : undefined;
        const prevContext = Array.isArray(body?.prevContext)
          ? body.prevContext.filter((x: unknown): x is string => typeof x === 'string').slice(-6)
          : undefined;
        const nextContext = Array.isArray(body?.nextContext)
          ? body.nextContext.filter((x: unknown): x is string => typeof x === 'string').slice(0, 6)
          : undefined;

        let apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!apiKey && body?.preferEngine !== 'google') {
          const st = await ctx.load('state').catch(() => null);
          if (typeof st?.settings?.geminiKey === 'string') apiKey = st.settings.geminiKey.trim();
        }

        let geminiStatus: number | undefined;
        if (apiKey && body?.preferEngine !== 'google') {
          const gRes = await geminiTranslateBatchServer(apiKey, { texts, prevContext, nextContext, from, to, title });
          if (gRes.ok) {
            const missingIdx = gRes.texts.map((v, idx) => (v === null ? idx : -1)).filter((idx) => idx >= 0);
            const filled = gRes.texts.map((v, idx) => v ?? texts[idx]);
            if (missingIdx.length > 0 && missingIdx.length <= 8) {
              try {
                const sub = await googleTranslateBatchServer(missingIdx.map((idx) => texts[idx]), from, to);
                missingIdx.forEach((idx, k) => { if (sub[k]) filled[idx] = sub[k]; });
              } catch { /* keep source for missing lines */ }
            }
            return json({ texts: filled, engine: missingIdx.length ? 'google' : 'gemini' });
          }
          geminiStatus = gRes.status;
        }

        const out = await googleTranslateBatchServer(texts, from, to);
        return json({ texts: out, engine: 'google', ...(geminiStatus ? { geminiStatus } : {}) });
      } catch (e: any) {
        return json({ error: 'translate', message: String(e?.message || 'failed') }, 502);
      }
    }
    return json({ error: 'method' }, 405);
  }

  // A lookup that takes long goes on by itself; the caller is told to ask again and gets the finished answer then.
  const working = new Map<string, Promise<Out>>();
  async function orLater(key: string, run: () => Promise<Out>): Promise<Out> {
    let p = working.get(key);
    if (!p) {
      p = run();
      working.set(key, p);
      // kept a little after it is done, for the caller who was told "later"
      const done = () => { const t: any = setTimeout(() => working.delete(key), 20000); t?.unref?.(); };
      p.then(done, done);
    }
    let t: ReturnType<typeof setTimeout> | undefined;
    const later = new Promise<Out>((r) => { t = setTimeout(() => r(json({ later: true })), LATER_MS); });
    return Promise.race([p, later]).finally(() => clearTimeout(t));
  }

  async function state(i: In): Promise<Out> {
    if (!i.method || i.method === 'GET') return json((await ctx.load('state').catch(() => null)) || {});
    try {
      const v = JSON.parse(i.body || '');
      ctx.save('state', v);
      return json({ ok: true });
    } catch {
      return json({ error: 'bad json' }, 400);
    }
  }

  return {
    async handle(path: string, q: URLSearchParams, i: In = {}): Promise<Out | null> {
      switch (path) {
        case '/api/fetch': return fetchProxy(q, i);
        case '/api/subtitle': return subtitle(q);
        case '/api/hash': return hash(q);
        case '/api/hebrew': return hebrew(q);
        case '/api/hewiki': return hewiki(q);
        case '/api/hesearch': return hesearch(q);
        case '/api/person': return person(q);
        case '/api/heposters': return heposters(q);
        case '/api/wizdom': return wizdom(q);
        case '/api/ratings': return ratings(q, i);
        case '/api/imdb': return imdb(q);
        case '/api/franchise': return orLater(path + '?' + q, () => franchise(q));
        case '/api/seasons': return orLater(path + '?' + q, () => seasons(q));
        case '/api/stremio-api': return i.method === 'POST' ? stremioApi(i) : json({ error: 'method' }, 405);
        case '/api/stremio-likes': return i.method === 'POST' ? stremioLikesRoute(i) : json({ error: 'method' }, 405);
        case '/api/stremio-like-send': return i.method === 'POST' ? stremioLikeSend(i) : json({ error: 'method' }, 405);
        case '/api/stremio-library': return i.method === 'POST' ? stremioLibrary(i) : json({ error: 'method' }, 405);
        case '/api/translate-subs': return translateSubs(q, i);
        case '/api/state': return state(i);
        case '/api/ping': return json({ ok: true, app: 'absolute-cinema' });
        default: return null;
      }
    },
  };
}
