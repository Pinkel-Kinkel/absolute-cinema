import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { findInBook, rememberTitles, setTitleBook } from '../src/lib/titleBook.ts';
setTitleBook(JSON.parse(fs.readFileSync(new URL('../src/data/titles.json', import.meta.url), 'utf8')));
const first = (q: string, lang = 'en') => findInBook(q, lang, 6).items.map((x) => x.searchName);

test('Silo is there at every letter', () => {
  for (const q of ['si', 'sil', 'silo', 'SIL', 'Silo ']) assert.ok(first(q).includes('Silo'), q);
  assert.equal(first('sil')[0], 'Silo');
});
test('famous titles do not vanish while they are being typed', () => {
  for (const name of ['Breaking Bad', 'Stranger Things', 'Interstellar', 'Inception', 'Game of Thrones', 'Dune', 'Severance', 'The Boys', 'Spider-Man', 'Oppenheimer', 'Friends', 'The Lord of the Rings: The Two Towers']) {
    let seen = false;
    for (let i = 2; i <= name.length; i++) {
      const q = name.slice(0, i);
      if (/\s$|^the$/i.test(q)) continue; // (hundreds of names start with "The")
      const has = findInBook(q, 'en', 24).items.some((x) => x.searchName === name);
      assert.ok(has || !seen, `${name} lost at "${q}"`);
      seen ||= has;
    }
    assert.ok(seen, name);
  }
});
test('spaces, signs, articles, Hebrew, the other keyboard and small slips', () => {
  assert.match(first('spiderman')[0]!, /^Spider-Man/);
  assert.equal(first('boys')[0], 'The Boys');
  assert.equal(first('דןךם')[0], 'Silo');
  assert.equal(first('incepton')[0], 'Inception');
  assert.equal(first('braking bad')[0], 'Breaking Bad');
  assert.ok(first('נוקמים', 'he').some((n) => /Avengers/.test(n!)));
  assert.match(findInBook('הארי פו', 'he', 6).items[0].name, /הארי פוטר/);
});
test('only what is being typed: nothing unrelated is offered', () => {
  for (const n of first('silo')) assert.match(n!, /silo/i);
  assert.equal(findInBook('zzqxw', 'en').items.length, 0);
});
test('a new title met earlier stays found at the next letter', () => {
  rememberTitles([{ id: 'tmdb:series:1', type: 'series', name: 'Zyxland', poster: 'p' } as any]);
  assert.equal(findInBook('zyx', 'en').items[0].name, 'Zyxland');
});
test('a famous title is not buried under unknown namesakes or unrelated films', async () => {
  const { keepMeant } = await import('../src/lib/searchRank.ts');
  const t = (id: number, name: string, votes: number, extra: any = {}): any => ({ id: `tmdb:movie:${id}`, tmdbId: id, type: 'movie', name, year: '2020', poster: 'p', votes, votesSource: 'tmdb', popularity: 1, ...extra });
  const out = keepMeant('silo', [t(1, 'Silo', 3000), t(2, 'Silo', 3), t(3, 'Bringing Up Baby', 1500)]);
  assert.deepEqual(out.map((x) => x.tmdbId), [1]);
  // nothing famous by that name: the small ones are what was meant
  assert.equal(keepMeant('silo', [t(2, 'Silo', 3), t(4, 'Silo', 9)]).length, 2);
  // one film under two English names
  const hp = t(671, "Harry Potter and the Philosopher's Stone", 29000), cm = { ...t(0, "Harry Potter and the Sorcerer's Stone", 800000), id: 'tt0241527', tmdbId: undefined, votesSource: 'imdb' };
  assert.deepEqual(keepMeant('harry', [cm, hp]).map((x) => x.id), [hp.id]);
});
