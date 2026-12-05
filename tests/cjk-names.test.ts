import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Stub ./http and resolve extensionless ./seasons so tests can import src/api/tmdb.ts directly in Node.
const mockRoutes = new Map<string, any>();
(globalThis as any).__tmdbTestMockFetch = (url: string) => {
  for (const [needle, value] of mockRoutes.entries()) {
    if (url.includes(needle)) return Promise.resolve(value);
  }
  return Promise.reject(new Error(`unmocked TMDB URL: ${url}`));
};

const HTTP_STUB_URL = 'data:text/javascript,' + encodeURIComponent(
  'export function getJson(url) { return globalThis.__tmdbTestMockFetch(url); }\n'
  + 'export async function withTimeout(p) { return p; }\n',
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/src/api/tmdb.ts')) {
      if (specifier === './http') return { url: HTTP_STUB_URL, shortCircuit: true };
      if (specifier === './seasons') return nextResolve('./seasons.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  cleanCjkText,
  hasCjk,
  isReadableText,
  pickPersonAlias,
  pickReadablePersonName,
  pickReadableTitle,
  resolveCreditEntries,
  resolveDetailTitles,
  romanizeCjkPhonetic,
  sanitizePeopleNames,
  selectDisplayLogo,
  tmdbList,
  tmdbLocalize,
  tmdbMeta,
} = await import('../src/api/tmdb.ts');

test('hasCjk and isReadableText detect Japanese, Chinese and Korean scripts in he/en modes', () => {
  for (const s of ['鬼滅の刃 浅草編', 'あさくさ', 'ナツキ', 'ｱｲｳ', '佐々木', '기생충', '卧虎藏龙']) {
    assert.equal(hasCjk(s), true, `expected CJK: ${s}`);
    assert.equal(isReadableText(s, 'he'), false);
    assert.equal(isReadableText(s, 'en'), false);
  }
  assert.equal(hasCjk('Demon Slayer: Asakusa Arc'), false);
  assert.equal(hasCjk('הטירה הנעה'), false);
  assert.equal(hasCjk('Amélie'), false);
  assert.equal(isReadableText('הטירה הנעה', 'he'), true);
  assert.equal(isReadableText('הטירה הנעה', 'en'), false);
  assert.equal(isReadableText('Haruo Sotozaki', 'he'), true);
  assert.equal(isReadableText('Haruo Sotozaki', 'en'), true);
});

test('pickReadableTitle resolves Demon Slayer Asakusa Arc CJK title to English when no Hebrew exists', () => {
  const title = pickReadableTitle({
    primary: '鬼滅の刃 浅草編',
    en: 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc',
    lang: 'he',
  });
  assert.equal(title, 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc');

  assert.equal(
    pickReadableTitle({ primary: 'הטירה הנעה', en: "Howl's Moving Castle", lang: 'he' }),
    'הטירה הנעה',
  );
  assert.equal(
    pickReadableTitle({ primary: 'הטירה הנעה', en: "Howl's Moving Castle", lang: 'en' }),
    "Howl's Moving Castle",
  );

  const fromTrans = pickReadableTitle({
    primary: '鬼滅の刃 浅草編',
    en: '鬼滅の刃 浅草編',
    translations: [
      { iso_639_1: 'ja', iso_3166_1: 'JP', data: { title: '鬼滅の刃 浅草編' } },
      { iso_639_1: 'en', iso_3166_1: 'US', data: { title: 'Demon Slayer: Asakusa Arc' } },
    ],
    lang: 'he',
  });
  assert.equal(fromTrans, 'Demon Slayer: Asakusa Arc');

  const fromAltTitles = pickReadableTitle({
    primary: '鬼滅の刃 浅草編',
    en: '鬼滅の刃 浅草編',
    altTitles: [
      { iso_3166_1: 'JP', title: '鬼滅の刃 浅草編' },
      { iso_3166_1: 'US', title: 'Demon Slayer: Kimetsu no Yaiba Asakusa Arc' },
    ],
    lang: 'he',
  });
  assert.equal(fromAltTitles, 'Demon Slayer: Kimetsu no Yaiba Asakusa Arc');
});

test('resolveCreditEntries resolves Japanese director and cast names via TMDB en-US credits', () => {
  const heCrew = [{ id: 101, name: '外崎春雄', original_name: '外崎春雄', job: 'Director' }];
  const enCrew = [{ id: 101, name: 'Haruo Sotozaki', original_name: '外崎春雄', job: 'Director' }];
  const dirs = resolveCreditEntries(heCrew, enCrew, 'he');
  assert.deepEqual(dirs.map((d) => d.name), ['Haruo Sotozaki']);

  const heCast = [
    { id: 1, name: '花江夏樹', original_name: '花江夏樹', character: '竈門炭治郎' },
    { id: 2, name: '鬼頭明里', original_name: 'Akari Kito', character: '竈門禰豆子' },
    { id: 3, name: 'הייאו מיאזאקי', original_name: 'Hayao Miyazaki', character: 'Self' },
  ];
  const enCast = [
    { id: 1, name: 'Natsuki Hanae', original_name: '花江夏樹', character: 'Tanjiro Kamado (voice)' },
    { id: 2, name: 'Akari Kito', original_name: '鬼頭明里', character: 'Nezuko Kamado (voice)' },
    { id: 3, name: 'Hayao Miyazaki', original_name: '宮崎駿', character: 'Self' },
  ];
  const resolvedHe = resolveCreditEntries(heCast, enCast, 'he');
  assert.deepEqual(resolvedHe.map((c) => c.name), ['Natsuki Hanae', 'Akari Kito', 'הייאו מיאזאקי']);
  assert.equal(resolvedHe[0].character, 'Tanjiro Kamado (voice)');

  const resolvedEn = resolveCreditEntries(heCast, enCast, 'en');
  assert.deepEqual(resolvedEn.map((c) => c.name), ['Natsuki Hanae', 'Akari Kito', 'Hayao Miyazaki']);

  assert.equal(
    pickReadablePersonName({ name: '鬼頭明里', original_name: 'Akari Kito' }, null, 'he'),
    'Akari Kito',
  );
});

test('pickPersonAlias prefers Hebrew in he and clean Latin over Cyrillic/Arabic/CJK', () => {
  const hanae = {
    name: '花江夏樹',
    also_known_as: ['はなえ なつき', 'Нацуки Ханаэ', 'ناتسوكي هاناي', 'Natsuki Hanae', '하나에 나츠키'],
  };
  assert.equal(pickPersonAlias(hanae, 'he'), 'Natsuki Hanae');
  assert.equal(pickPersonAlias(hanae, 'en'), 'Natsuki Hanae');

  const miyazaki = {
    name: '宮崎駿',
    also_known_as: ['Hayao Miyazaki', 'הייאו מיאזאקי'],
  };
  assert.equal(pickPersonAlias(miyazaki, 'he'), 'הייאו מיאזאקי');
  assert.equal(pickPersonAlias(miyazaki, 'en'), 'Hayao Miyazaki');
});

test('cleanCjkText and romanizeCjkPhonetic handle mixed labels, Kana, Hangul and unromanizable Kanji', () => {
  assert.equal(cleanCjkText('Haruo Sotozaki (外崎春雄)', 'he'), 'Haruo Sotozaki');
  assert.equal(cleanCjkText('外崎春雄 / Haruo Sotozaki', 'he'), 'Haruo Sotozaki');
  assert.equal(romanizeCjkPhonetic('ナツキ・ハナエ'), 'Natsuki Hanae');
  assert.equal(romanizeCjkPhonetic('あさくさ'), 'Asakusa');
  assert.equal(romanizeCjkPhonetic('봉준호'), 'Bongjunho');
  assert.equal(cleanCjkText('外崎春雄', 'he'), undefined);

  assert.deepEqual(
    sanitizePeopleNames(['Haruo Sotozaki', '外崎春雄', 'haruo sotozaki', 'ナツキ', 'Natsuki Hanae (花江夏樹)'], 'he'),
    ['Haruo Sotozaki', 'Natsuki', 'Natsuki Hanae'],
  );
});

test('resolveDetailTitles never leaks CJK in Detail headline or originalName subtitle', () => {
  const res = resolveDetailTitles({
    readableName: 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc',
    curName: '鬼滅の刃 浅草編',
    curOriginalName: '鬼滅の刃 浅草編',
    seasonArtName: '鬼滅の刃 浅草編',
    isSpin: false,
    lang: 'he',
  });
  assert.equal(res.title, 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc');
  assert.equal(res.origLine, null);
  assert.equal(res.searchTitle, 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc');

  const heCjkOrig = resolveDetailTitles({
    readableName: 'הטירה הנעה',
    curName: 'הטירה הנעה',
    curOriginalName: 'ハウルの動く城',
    seasonArtName: 'הטירה הנעה',
    isSpin: false,
    lang: 'he',
  });
  assert.equal(heCjkOrig.title, 'הטירה הנעה');
  assert.equal(heCjkOrig.origLine, null);

  const heEnOrig = resolveDetailTitles({
    readableName: 'הטירה הנעה',
    curName: 'הטירה הנעה',
    curOriginalName: "Howl's Moving Castle",
    seasonArtName: 'הטירה הנעה',
    isSpin: false,
    lang: 'he',
  });
  assert.equal(heEnOrig.title, 'הטירה הנעה');
  assert.equal(heEnOrig.origLine, "Howl's Moving Castle");

  const seriesSeason = resolveDetailTitles({
    readableName: 'Demon Slayer: Kimetsu no Yaiba',
    curName: 'Demon Slayer: Kimetsu no Yaiba',
    seasonArtName: '遊郭編',
    seasonEnName: 'Entertainment District Arc',
    isSpin: false,
    lang: 'he',
  });
  assert.equal(seriesSeason.title, 'Demon Slayer: Kimetsu no Yaiba'); // the series name stays the title
  assert.equal(seriesSeason.seasonSub, 'Entertainment District Arc');
  assert.equal(seriesSeason.seasonName, 'Entertainment District Arc');
});

test('tmdbMeta resolves Demon Slayer Asakusa Arc (2022) CJK title, director and cast in Hebrew mode', async () => {
  mockRoutes.clear();
  mockRoutes.set('/movie/999001?api_key=testkey&language=he-IL', {
    id: 999001,
    title: '鬼滅の刃 浅草編',
    original_title: '鬼滅の刃 浅草編',
    original_language: 'ja',
    release_date: '2022-09-01',
    poster_path: '/asakusa.jpg',
    backdrop_path: '/asakusa-bg.jpg',
    overview: '炭治郎は浅草へ行く。',
    genres: [{ id: 16, name: 'Animation' }],
    external_ids: { imdb_id: 'tt21999999' },
    credits: {
      crew: [{ id: 5001, job: 'Director', name: '外崎春雄', original_name: '外崎春雄' }],
      cast: [
        { id: 6001, name: '花江夏樹', original_name: '花江夏樹', character: '竈門炭治郎' },
        { id: 6002, name: '鬼頭明里', original_name: '鬼頭明里', character: '竈門禰豆子' },
        { id: 6003, name: '謎の声優', original_name: '謎の声優', character: '役' },
      ],
    },
    images: { posters: [], backdrops: [], logos: [] },
    videos: { results: [] },
    recommendations: { results: [] },
  });
  mockRoutes.set('/movie/999001?api_key=testkey&language=en-US', {
    id: 999001,
    title: 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc',
    original_title: '鬼滅の刃 浅草編',
    overview: 'Tanjiro heads to Asakusa in Tokyo.',
    credits: {
      crew: [{ id: 5001, job: 'Director', name: 'Haruo Sotozaki', original_name: '外崎春雄' }],
      cast: [
        { id: 6001, name: 'Natsuki Hanae', original_name: '花江夏樹', character: 'Tanjiro Kamado' },
        // Simulates a person whose en-US credit is still Kanji, resolved via /person/{id}
        { id: 6002, name: '鬼頭明里', original_name: '鬼頭明里', character: 'Nezuko Kamado' },
        // Simulates a person with no Latin name anywhere (must be omitted rather than leaking Kanji)
        { id: 6003, name: '謎の声優', original_name: '謎の声優', character: 'Role' },
      ],
    },
    translations: { translations: [] },
    alternative_titles: { titles: [] },
  });
  mockRoutes.set('/person/6002', {
    id: 6002,
    name: '鬼頭明里',
    also_known_as: ['きとう あかり', 'Акари Кито', 'Akari Kito'],
  });
  mockRoutes.set('/person/6003', {
    id: 6003,
    name: '謎の声優',
    also_known_as: ['謎の声優'],
  });

  const meta = await tmdbMeta('testkey', 'he', 'movie', 999001);
  assert.equal(meta.name, 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc');
  assert.equal(meta.originalName, 'Demon Slayer: Kimetsu no Yaiba - Asakusa Arc');
  assert.equal(meta.description, 'Tanjiro heads to Asakusa in Tokyo.');
  assert.deepEqual(meta.director, ['Haruo Sotozaki']);
  assert.deepEqual(meta.cast, ['Natsuki Hanae', 'Akari Kito']);
  assert.equal(hasCjk(meta.name), false);
  assert.equal(meta.director!.some(hasCjk), false);
  assert.equal(meta.cast!.some(hasCjk), false);
});

test('tmdbList and tmdbLocalize replace CJK titles with English in Hebrew mode', async () => {
  mockRoutes.clear();
  mockRoutes.set('/discover/movie?api_key=testkey&language=he-IL', {
    results: [
      { id: 777, title: '鬼滅の刃 浅草編', original_title: '鬼滅の刃 浅草編', original_language: 'ja', genre_ids: [16], poster_path: '/p.jpg' },
    ],
  });
  mockRoutes.set('/discover/movie?api_key=testkey&language=en-US', {
    results: [
      { id: 777, title: 'Demon Slayer: Asakusa Arc', original_title: '鬼滅の刃 浅草編', original_language: 'ja', genre_ids: [16], poster_path: '/p.jpg' },
    ],
  });
  const list = await tmdbList('testkey', 'he', 'movie', 'anime');
  assert.equal(list[0].name, 'Demon Slayer: Asakusa Arc');
  assert.equal(list[0].originalName, 'Demon Slayer: Asakusa Arc');

  mockRoutes.set('/movie/777?api_key=testkey&language=he-IL', {
    id: 777,
    title: '鬼滅の刃 浅草編',
    poster_path: '/p.jpg',
    overview: '日本語の説明',
  });
  mockRoutes.set('/movie/777?api_key=testkey&language=en-US', {
    id: 777,
    title: 'Demon Slayer: Asakusa Arc',
    overview: 'English description.',
    translations: { translations: [] },
    alternative_titles: { titles: [] },
  });
  const loc = await tmdbLocalize('testkey', 'he', 'movie', 777);
  assert.equal(loc.name, 'Demon Slayer: Asakusa Arc');
  assert.equal(loc.description, 'English description.');
});

test('selectDisplayLogo rejects metahub/non-TMDB logos in both Hebrew and English modes', () => {
  const metahubLogo = 'https://images.metahub.space/logo/medium/tt8014982/img';
  const tmdbEnLogo = 'https://wsrv.nl/?url=image.tmdb.org/t/p/w500/official-en.png';
  assert.equal(
    selectDisplayLogo({ lang: 'he', hasTmdbKey: true, itemLogo: metahubLogo, failed: {} }),
    undefined,
  );
  assert.equal(
    selectDisplayLogo({ lang: 'en', hasTmdbKey: true, itemLogo: metahubLogo, failed: {} }),
    undefined,
  );
  assert.equal(
    selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: tmdbEnLogo, itemLogo: metahubLogo, failed: {} }),
    tmdbEnLogo,
  );
  assert.equal(
    selectDisplayLogo({ lang: 'en', hasTmdbKey: true, metaLogo: tmdbEnLogo, failed: { [tmdbEnLogo]: true } }),
    undefined,
  );
});
