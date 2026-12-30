import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airedEpisodes, caughtUp, caughtUpFromAir, nextToAir } from '../src/lib/aired.ts';
import { pickSeasonTarget } from '../src/lib/playTarget.ts';
import { registerHooks } from 'node:module';

registerHooks({ resolve: (spec, ctx, next) => next(spec.startsWith('.') && !/\.[a-z]+$/i.test(spec) ? spec + '.ts' : spec, ctx),
  // the app's build settings do not exist outside Vite
  load: (url, ctx, next) => {
    const r = next(url, ctx);
    return url.includes('/src/') && r.source ? { ...r, source: String(r.source).replaceAll('import.meta.env', '({} as any)') } : r;
  } });
const { selectDisplayLogo } = await import('../src/api/tmdb.ts');
const { resolveSeasonArt } = await import('../src/api/seasonArt.ts');

const T = '2026-12-30';
const ep = (season: number, episode: number, released?: string): any => ({ id: `tt9:${season}:${episode}`, season, episode, title: '', released });
// a running series: part two stops for half a year after its second episode
const eps = [ep(0, 1, '2020-01-01'), ep(1, 1, '2025-01-01'), ep(1, 2), ep(2, 1, '2026-11-01'), ep(2, 2, '2026-12-04T10:00:00Z'), ep(2, 3, '2099-06-25'), ep(2, 4)];
const seen = (...ids: string[]): any => ({ item: { id: 'tt9', type: 'series', name: 'S' }, lastVideoId: ids[ids.length - 1], updatedAt: 1,
  videos: Object.fromEntries(ids.map((id) => [id, { finished: true, position: 0, duration: 0, updatedAt: 1 }])) });
const all = ['tt9:1:1', 'tt9:1:2', 'tt9:2:1', 'tt9:2:2'];

test('episodes that are out: undated ones count only before the last dated one', () => {
  assert.deepEqual(airedEpisodes(eps, T).map((e: any) => e.id), ['tt9:0:1', ...all]);
  assert.equal(airedEpisodes([ep(1, 1), ep(1, 2)], T).length, 2);
});
test('a series is watched when everything that is out was watched, also under its other id', () => {
  assert.equal(caughtUp(eps, seen(...all), T), true);
  assert.equal(caughtUp(eps, seen(...all.slice(1)), T), false);
  assert.equal(caughtUp(eps, seen(...all.map((x) => x.replace('tt9', 'tmdb:series:5'))), T), true);
  assert.equal(caughtUp([], seen(...all), T), undefined);
  assert.equal(caughtUp(eps, undefined, T), false);
  assert.equal(nextToAir(eps, T)!.id, 'tt9:2:3');
});
test('posters: nothing out is missing, whether or not more is coming', () => {
  assert.equal(caughtUpFromAir(seen(...all), { kind: 'soon', season: 2, episode: 3 }, { episodes: eps.slice(0, 6) }), true);
  assert.equal(caughtUpFromAir(seen(...all.slice(1)), { kind: 'soon', season: 2, episode: 3 }, { episodes: eps.slice(0, 6) }), false);
  assert.equal(caughtUpFromAir(seen('tt9:1:1'), { kind: 'episode', season: 1, episode: 2 }, undefined), false);
});
test('Play never offers an episode that is not out yet', () => {
  const t = (k: string) => k;
  const p = pickSeasonTarget(eps.filter((e) => e.season === 2), seen(...all), 'tt9', 'en', t)!;
  assert.deepEqual([p.label, p.videoId], ['watchAgain', 'tt9:2:1']);
});
test('a season with a name of its own still shows the logo of the series', () => {
  const logo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/series.png&output=webp';
  const meta: any = { id: 'tt9', type: 'series', name: 'Long Show', logo, episodes: eps };
  const art = resolveSeasonArt({ meta, season: 2, lang: 'en', sInfo: { he: null, en: 'Desert Race' } as any });
  assert.equal(art.name, 'Desert Race');
  assert.equal(selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: art.logo }), logo);
});
