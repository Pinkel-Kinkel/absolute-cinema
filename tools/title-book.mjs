// Builds src/data/titles.json: the well-known films and series the search knows by heart (English and Hebrew names).
// Run now and then: node tools/title-book.mjs   (needs VITE_TMDB_KEY in the environment or in .env.local)
import fs from 'node:fs';
const root = new URL('../', import.meta.url);
const key = process.env.VITE_TMDB_KEY || /VITE_TMDB_KEY=(.*)/.exec(fs.readFileSync(new URL('.env.local', root), 'utf8'))?.[1].trim().replace(/['"]/g, '');
const get = async (path) => {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://api.themoviedb.org/3${path}&api_key=${key}`).catch(() => null);
    if (r?.ok) return (await r.json()).results || [];
    await new Promise((f) => setTimeout(f, 800 * (i + 1)));
  }
  throw new Error('TMDB did not answer: ' + path);
};
const jobs = [];
const pages = (type, sort, n, extra = '') => { for (let p = 1; p <= n; p++) for (const lang of ['en-US', 'he-IL']) jobs.push({ type, lang, path: `/discover/${type}?sort_by=${sort}&include_adult=false&page=${p}&language=${lang}${extra}` }); };
pages('movie', 'vote_count.desc', 250);
pages('tv', 'vote_count.desc', 150);
pages('movie', 'popularity.desc', 25, '&vote_count.gte=30');
pages('tv', 'popularity.desc', 25, '&vote_count.gte=20');
const all = new Map();
const worker = async () => {
  for (let j; (j = jobs.shift());) for (const x of await get(j.path)) {
    if (!x.poster_path) continue;
    const k = j.type + x.id, e = all.get(k) || { type: j.type, id: x.id };
    const name = x.title || x.name;
    if (j.lang === 'en-US') Object.assign(e, { en: name, poster: x.poster_path, year: (x.release_date || x.first_air_date || '').slice(0, 4), votes: x.vote_count, pop: Math.round(x.popularity), lang: x.original_language });
    else { e.heFound = name; e.hePoster = x.poster_path; }
    all.set(k, e);
  }
};
await Promise.all(Array.from({ length: 20 }, worker));
const out = [...all.values()].filter((e) => e.en).sort((a, b) => b.votes - a.votes)
  .map((e) => [e.type === 'tv' ? 1 : 0, e.id, e.en, /[\u0590-\u05FF]/.test(e.heFound || '') ? e.heFound : 0, Number(e.year) || 0, e.poster.slice(1).replace(/\.jpg$/, ''), e.votes, e.pop, e.lang]);
fs.writeFileSync(new URL('src/data/titles.json', root), '[\n' + out.map((x) => JSON.stringify(x)).join(',\n') + '\n]\n');
console.log(out.length, 'titles');
