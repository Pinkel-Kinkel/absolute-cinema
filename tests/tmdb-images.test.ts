// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './http') {
      return { url: 'data:text/javascript,export function getJson(){throw new Error("no network in unit tests")}', shortCircuit: true };
    }
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  isHebrewPosterUrl,
  isTmdbImageUrl,
  pickFindResult,
  pickLogo,
  pickPoster,
  selectDisplayLogo,
} = await import('../src/api/tmdb.ts');

test('pickLogo: official TMDB logos only (Hebrew in he, English in en, else plain text)', () => {
  // Exact TMDB /tv/291507 ("The Body" 2026) logo payload shape: en appears before he
  const theBodyLogos = [
    { iso_639_1: 'en', file_path: '/c7PCh5wDlXODksBXElQHiotV9M5.png' },
    { iso_639_1: 'he', file_path: '/zU1dbNF4fZTDWDvFlAnokTz1vva.png' },
  ];
  assert.equal(
    pickLogo(theBodyLogos, 'he'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/zU1dbNF4fZTDWDvFlAnokTz1vva.png&output=webp',
  );
  assert.equal(
    pickLogo(theBodyLogos, 'en'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/c7PCh5wDlXODksBXElQHiotV9M5.png&output=webp',
  );

  // No Hebrew logo -> undefined in Hebrew mode (render clean plain-text Hebrew title, never English/textless/CJK)
  const enOnly = [
    { iso_639_1: 'en', file_path: '/eng.png' },
    { iso_639_1: null, file_path: '/nolang.png' },
  ];
  assert.equal(pickLogo(enOnly, 'he'), undefined);
  assert.equal(pickLogo([{ iso_639_1: 'ja', file_path: '/ja.png' }], 'he'), undefined);
  assert.equal(pickLogo(enOnly, 'en'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/eng.png&output=webp');
  // In English mode only official 'en' logos are used (no untagged/foreign logos)
  assert.equal(pickLogo([{ iso_639_1: null, file_path: '/nolang.png' }], 'en'), undefined);
  assert.equal(pickLogo([{ iso_639_1: 'ja', file_path: '/ja.png' }], 'en'), undefined);

  // Legacy 'iw' Hebrew code and PNG-over-SVG preference
  assert.equal(
    pickLogo([
      { iso_639_1: 'he', file_path: '/vec.svg' },
      { iso_639_1: 'iw', file_path: '/raster.png' },
    ], 'he'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/raster.png&output=webp',
  );
  assert.equal(
    pickLogo([{ iso_639_1: 'he', file_path: '/only.svg' }], 'he'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/original/only.svg',
  );
});

test('pickPoster & isHebrewPosterUrl: prefers he poster and tags only genuine Hebrew posters', () => {
  const posters = [
    { iso_639_1: 'en', file_path: '/195kCuy2RqGaEAZDDpGTx7gBUBZ.jpg' },
    { iso_639_1: null, file_path: '/p5kAcb0ve2RWOe0i1H8KRsUYl38.jpg' },
    { iso_639_1: 'he', file_path: '/r6pOom5lqbqsa0EByRDoelOXSes.jpg' },
  ];
  const heUrl = pickPoster(posters, 'he', 'w500');
  assert.equal(heUrl, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/r6pOom5lqbqsa0EByRDoelOXSes.jpg&output=webp');
  assert.equal(isHebrewPosterUrl(heUrl), true);

  const enFallback = pickPoster([{ iso_639_1: 'en', file_path: '/dlpA3iKKT0AfhQf91kgsJbD04AC.jpg' }], 'he', 'w780');
  assert.equal(enFallback, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w780/dlpA3iKKT0AfhQf91kgsJbD04AC.jpg&output=webp');
  assert.equal(isHebrewPosterUrl(enFallback), false);
});

test('pickFindResult: picks real 2026 series over empty stub movie for tt8014982 ("The Body")', () => {
  const payload = {
    movie_results: [{
      id: 1859813,
      title: 'The Body',
      poster_path: null,
      backdrop_path: null,
      overview: '',
      release_date: '',
      vote_count: 0,
      popularity: 0,
    }],
    tv_results: [{
      id: 291507,
      name: 'גוף ונשמה',
      original_name: 'The Body',
      poster_path: '/r6pOom5lqbqsa0EByRDoelOXSes.jpg',
      backdrop_path: '/hYJqUoXRZnodGxgVZTM8uwr5kbC.jpg',
      overview: 'ליל כל הקדושים...',
      first_air_date: '2026-11-11',
      vote_count: 184,
      popularity: 83.6,
    }],
  };

  // Even without preferredType (meta.ts caller), the real series beats the empty movie stub
  const auto = pickFindResult(payload);
  assert.equal(auto?.type, 'series');
  assert.equal(auto?.raw.id, 291507);

  // Even if preferredType is 'movie', a barren stub yields to the real series
  const prefMovie = pickFindResult(payload, 'movie');
  assert.equal(prefMovie?.type, 'series');
  assert.equal(prefMovie?.raw.id, 291507);

  // When both have real metadata, preferredType is respected
  const bothReal = {
    movie_results: [{ id: 10, title: 'M', poster_path: '/m.jpg', vote_count: 50, popularity: 10 }],
    tv_results: [{ id: 20, name: 'S', poster_path: '/s.jpg', vote_count: 80, popularity: 20 }],
  };
  assert.equal(pickFindResult(bothReal, 'movie')?.type, 'movie');
  assert.equal(pickFindResult(bothReal, 'series')?.type, 'series');
});

test('selectDisplayLogo: official TMDB logos only (Hebrew in he, English in en), never metahub/generated', () => {
  const heTmdbLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/zU1dbNF4fZTDWDvFlAnokTz1vva.png';
  const metahubLogo = 'https://images.metahub.space/logo/medium/tt8014982/img';
  const addonEnTmdbLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/c7PCh5wDlXODksBXElQHiotV9M5.png';
  const unverifiedTmdbLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/addon-unverified.png';

  assert.equal(isTmdbImageUrl(heTmdbLogo), true);
  assert.equal(isTmdbImageUrl('https://image.tmdb.org/t/p/w500/abc.png'), true);
  assert.equal(isTmdbImageUrl(metahubLogo), false);

  // Verified Hebrew TMDB logo wins in Hebrew mode
  assert.equal(selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: heTmdbLogo, itemLogo: metahubLogo }), heTmdbLogo);
  // Metahub/addon/English logos are NEVER shown in Hebrew mode -> undefined (plain text)
  assert.equal(selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: undefined, itemLogo: metahubLogo }), undefined);
  assert.equal(selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: addonEnTmdbLogo, itemLogo: metahubLogo }), undefined);
  assert.equal(selectDisplayLogo({ lang: 'he', hasTmdbKey: false, metaLogo: undefined, itemLogo: unverifiedTmdbLogo }), undefined);
  // A logo that failed to load is skipped
  assert.equal(selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: heTmdbLogo, failed: { [heTmdbLogo]: true } }), undefined);
  // In English mode: official English TMDB logo is allowed; metahub and Hebrew logos are rejected
  assert.equal(selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: addonEnTmdbLogo, itemLogo: metahubLogo }), addonEnTmdbLogo);
  assert.equal(selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: undefined, itemLogo: metahubLogo }), undefined);
  assert.equal(selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: heTmdbLogo, itemLogo: metahubLogo }), undefined);
});
