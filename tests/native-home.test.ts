import test from 'node:test';
import assert from 'node:assert/strict';
import { joinState, nhRowNear } from '../src/lib/nativeHome.ts';
import { tvLogo } from '../src/lib/tvRow.ts';

test('the state for the TV\'s own Home is valid JSON and leaves out rows with nothing in them', () => {
  const card = JSON.stringify({ id: 'tt1', title: 'He said "hi" \u05e9\u05dc\u05d5\u05dd' });
  const s = JSON.parse(joinState({ rtl: true, rail: [] }, JSON.stringify({ id: 'tt1' }), [
    { key: ':r1:', title: 'A', kind: 'poster', cards: [card, card] },
    { key: ':r2:', title: 'B', kind: 'list', cards: [] },
  ]));
  assert.equal(s.v, 1);
  assert.equal(s.hero.id, 'tt1');
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0].cards[1].title, 'He said "hi" \u05e9\u05dc\u05d5\u05dd');
  assert.equal(JSON.parse(joinState({}, null, [])).hero, null);
});

test('rows load a few ahead of the remote', () => {
  assert.equal(nhRowNear(3, 0), true);
  assert.equal(nhRowNear(4, 0), false);
  assert.equal(nhRowNear(6, 3), true);
});

test('an SVG title logo reaches the TV as a PNG', () => {
  assert.equal(tvLogo('https://image.tmdb.org/t/p/w500/a.svg', 260), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/a.svg&w=260&output=png');
  assert.equal(tvLogo('https://wsrv.nl/?url=image.tmdb.org/t/p/w500/a.svg', 260), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/a.svg&w=260&output=png');
  assert.equal(tvLogo(undefined, 260), undefined);
  assert.equal(tvLogo('https://wsrv.nl/?url=x/a.png&output=webp', 260), 'https://wsrv.nl/?url=x/a.png&output=webp&w=260');
});
