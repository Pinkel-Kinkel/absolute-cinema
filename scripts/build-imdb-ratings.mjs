// Downloads IMDb's title.ratings.tsv.gz and packs it into a sorted, aligned little-endian binary file
// (dist/imdb-ratings.bin) so the Android/TV app can mmap/view it directly without text parsing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const IMDB_RATINGS_URL = 'https://datasets.imdbws.com/title.ratings.tsv.gz';
export const IMDB_BIN_MAGIC = 'IMDB';
export const IMDB_BIN_VERSION = 1;
export const IMDB_BIN_HEADER_BYTES = 16;
export const IMDB_MIN_VOTES = 20;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(ROOT, 'dist', 'imdb-ratings.bin');

/** Parse IMDb title.ratings.tsv text, keeping titles with >= 20 votes, sorted by numeric ID. */
export function parseImdbTsv(text) {
  const ids = [];
  const vals = [];
  const votes = [];
  const NL = '\n';
  const TAB = '\t';
  const firstNl = text.indexOf(NL);
  let pos = firstNl < 0 ? text.length : firstNl + 1;
  while (pos < text.length) {
    const end = text.indexOf(NL, pos);
    const raw = text.slice(pos, end < 0 ? text.length : end);
    pos = end < 0 ? text.length : end + 1;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.startsWith('tt')) continue;
    const a = line.indexOf(TAB);
    const b = a >= 0 ? line.indexOf(TAB, a + 1) : -1;
    if (a < 3 || b < 0) continue;
    const id = Number(line.slice(2, a));
    const rating = Number(line.slice(a + 1, b));
    const nv = Number(line.slice(b + 1));
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!Number.isFinite(nv) || nv < IMDB_MIN_VOTES) continue;
    if (!Number.isFinite(rating) || rating < 0) continue;
    ids.push(id);
    vals.push(Math.min(255, Math.max(0, Math.round(rating * 10))));
    votes.push(Math.min(0xffffffff, Math.round(nv)));
  }

  const order = Array.from(ids.keys()).sort((a, b) => ids[a] - ids[b]);
  return {
    ids: Int32Array.from(order, (i) => ids[i]),
    vals: Uint8Array.from(order, (i) => vals[i]),
    votes: Uint32Array.from(order, (i) => votes[i]),
  };
}

/** Encode sorted IMDb arrays into an aligned little-endian binary buffer. */
export function encodeImdbBin(data, buildDate = Math.floor(Date.now() / 1000)) {
  const count = data.ids.length;
  if (data.vals.length !== count || data.votes.length !== count) {
    throw new Error('IMDb arrays must have equal length');
  }
  const idsOffset = IMDB_BIN_HEADER_BYTES;
  const valsOffset = idsOffset + count * 4;
  const votesOffset = (valsOffset + count + 3) & ~3; // 4-byte aligned for Uint32Array view
  const totalBytes = votesOffset + count * 4;

  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, 0x49); // 'I'
  dv.setUint8(1, 0x4d); // 'M'
  dv.setUint8(2, 0x44); // 'D'
  dv.setUint8(3, 0x42); // 'B'
  dv.setUint32(4, IMDB_BIN_VERSION, true);
  dv.setUint32(8, count, true);
  dv.setUint32(12, buildDate >>> 0, true);

  for (let i = 0; i < count; i++) {
    dv.setInt32(idsOffset + i * 4, data.ids[i], true);
    out[valsOffset + i] = data.vals[i];
    dv.setUint32(votesOffset + i * 4, data.votes[i], true);
  }
  return out;
}

export async function buildImdbRatings(outPath = DEFAULT_OUT, url = IMDB_RATINGS_URL, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let gz;
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'AbsoluteCinema/1.0 (build-imdb-ratings)' },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${url}`);
    gz = new Uint8Array(await r.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
  const tsv = new TextDecoder().decode(gunzipSync(gz));
  const parsed = parseImdbTsv(tsv);
  const bin = encodeImdbBin(parsed);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmp = outPath + '.tmp';
  fs.writeFileSync(tmp, bin);
  fs.renameSync(tmp, outPath);
  return { count: parsed.ids.length, bytes: bin.byteLength, outPath };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT;
  try {
    const res = await buildImdbRatings(out);
    console.log(`Built ${res.outPath}: ${res.count} titles (${(res.bytes / (1024 * 1024)).toFixed(2)} MB)`);
  } catch (err) {
    console.error('Failed to build IMDb ratings binary:', err);
    process.exit(1);
  }
}
