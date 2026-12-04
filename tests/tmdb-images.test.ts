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

test('pickLogo: Hebrew mode picks only he/iw logos and never falls back to English', () => {
  // Exact TMDB /tv/291507 ("The Body" 2026) logo payload shape: en appears before he
  const theBodyLogos = [
    { iso_639_1: 'en', file_path: '/c7PCh5wDlXODksBXElQHiotV9M5.png' },
    { iso_639_1: 'he', file_path: '/zU1dbNF4fZTDWDvFlAnokTz1vva.png' },
  ];
  assert.equal(
    pickLogo(theBodyLogos, 'he'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/zU1dbNF4fZTDWDvFlAnokTz1vva.png',
  );
  assert.equal(
    pickLogo(theBodyLogos, 'en'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/c7PCh5wDlXODksBXElQHiotV9M5.png',
  );

  // No Hebrew logo -> undefined in Hebrew mode (callers render Hebrew title as styled text)
  const enOnly = [
    { iso_639_1: 'en', file_path: '/eng.png' },
    { iso_639_1: null, file_path: '/nolang.png' },
  ];
  assert.equal(pickLogo(enOnly, 'he'), undefined);
  assert.equal(pickLogo(enOnly, 'en'), 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/eng.png');

  // Legacy 'iw' Hebrew code and PNG-over-SVG preference
  assert.equal(
    pickLogo([
      { iso_639_1: 'he', file_path: '/vec.svg' },
      { iso_639_1: 'iw', file_path: '/raster.png' },
    ], 'he'),
    'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/raster.png',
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
  assert.equal(heUrl, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/r6pOom5lqbqsa0EByRDoelOXSes.jpg');
  assert.equal(isHebrewPosterUrl(heUrl), true);

  const enFallback = pickPoster([{ iso_639_1: 'en', file_path: '/dlpA3iKKT0AfhQf91kgsJbD04AC.jpg' }], 'he', 'w780');
  assert.equal(enFallback, 'https://wsrv.nl/?url=image.tmdb.org/t/p/w780/dlpA3iKKT0AfhQf91kgsJbD04AC.jpg');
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

test('selectDisplayLogo: Hebrew mode allows only verified TMDB logos, never metahub/addon English logos', () => {
  const heTmdbLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/zU1dbNF4fZTDWDvFlAnokTz1vva.png';
  const metahubLogo = 'https://images.metahub.space/logo/medium/tt8014982/img';
  const addonEnTmdbLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/c7PCh5wDlXODksBXElQHiotV9M5.png';

  assert.equal(isTmdbImageUrl(heTmdbLogo), true);
  assert.equal(isTmdbImageUrl('https://image.tmdb.org/t/p/w500/abc.png'), true);
  assert.equal(isTmdbImageUrl(metahubLogo), false);

  // Hebrew mode with TMDB key and Hebrew metaLogo -> shows Hebrew logo
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: heTmdbLogo, itemLogo: metahubLogo }),
    heTmdbLogo,
  );
  // Hebrew mode while metaLogo is still loading (or absent) -> NEVER shows metahub or addon English logo
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: undefined, itemLogo: metahubLogo }),
    undefined,
  );
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: undefined, itemLogo: addonEnTmdbLogo }),
    undefined,
  );
  // Hebrew mode with metahub/TVmaze metaLogo -> rejected
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: metahubLogo }),
    undefined,
  );
  // Hebrew mode without TMDB key -> rejected
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: false, metaLogo: heTmdbLogo, itemLogo: metahubLogo }),
    undefined,
  );
  // Failed Hebrew logo -> falls back to styled text (undefined)
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, metaLogo: heTmdbLogo, failed: { [heTmdbLogo]: true } }),
    undefined,
  );
  // English mode -> prefers metaLogo, falls back to itemLogo
  assert.equal(
    selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: undefined, itemLogo: metahubLogo }),
    metahubLogo,
  );
  assert.equal(
    selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: addonEnTmdbLogo, itemLogo: metahubLogo }),
    addonEnTmdbLogo,
  );
});
