// "Did you mean" for titles typed almost right.
import type { IndexEntry } from '../types';

export function normalize(s: string) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[֑-ׇ]/g, '') // Hebrew niqqud
    .replace(/[̀-ͯ]/g, '')
    .replace(/[׳'’`"״]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Damerau-Levenshtein (optimal string alignment). */
export function editDistance(a: string, b: string) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[m][n];
}

function trigrams(s: string) {
  const p = `  ${s} `;
  const set = new Set<string>();
  for (let i = 0; i < p.length - 2; i++) set.add(p.slice(i, i + 3));
  return set;
}

/** 0..1 similarity between what was typed and a title. */
export function similarity(query: string, title: string) {
  const q = normalize(query);
  const t = normalize(title);
  if (!q || !t) return 0;
  if (q === t) return 1;
  // whole-string edit similarity
  const ed = 1 - editDistance(q, t) / Math.max(q.length, t.length);
  // prefix: typing the start of a long title
  const prefix = t.startsWith(q) ? 0.9 + 0.1 * (q.length / t.length) : 0;
  // compare with the title cut to the query's length (typo inside the start of a long title)
  const cut = t.slice(0, q.length + 1);
  const edCut = q.length >= 4 ? (1 - editDistance(q, cut) / Math.max(q.length, cut.length)) * 0.92 : 0;
  // trigram overlap (word-order mistakes, missing words)
  const a = trigrams(q), b = trigrams(t);
  let inter = 0;
  a.forEach((x) => { if (b.has(x)) inter++; });
  const tri = (2 * inter) / (a.size + b.size);
  // every typed word close to some title word
  const qw = q.split(' '), tw = t.split(' ');
  const wordScore = qw.reduce((acc, w) => {
    const best = Math.max(...tw.map((x) => 1 - editDistance(w, x) / Math.max(w.length, x.length)));
    return acc + best;
  }, 0) / qw.length;
  return Math.max(ed, prefix, edCut, tri, wordScore * 0.95);
}

export function bestMatches(query: string, index: IndexEntry[], limit = 8, min = 0.55) {
  const seen = new Set<string>();
  return index
    .map((e) => ({ e, s: similarity(query, e.n) }))
    .filter((x) => x.s >= min)
    .sort((a, b) => b.s - a.s)
    .filter((x) => (seen.has(x.e.id) ? false : (seen.add(x.e.id), true)))
    .slice(0, limit);
}
