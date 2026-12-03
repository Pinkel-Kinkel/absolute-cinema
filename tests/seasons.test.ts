import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isGenericEpisodeTitle,
  isMetahubUrl,
  isOwnSeasonName,
  parseMetahubUrl,
  pickEpisodeTitle,
  seasonOwnName,
  seasonSubtitle,
} from '../src/api/seasons.ts';

test('isOwnSeasonName rejects generic stage/part/season/cour labels', () => {
  const show = ["Steel Ball Run: JoJo's Bizarre Adventure"];
  for (const name of [
    '1st STAGE',
    '2nd-3rd STAGE',
    '2nd–3rd STAGE',
    'Part 2',
    'Part II',
    'Part 1-2',
    '2nd Season',
    '1st Season',
    'Cour 2',
    '1st Cour',
    'Season 1',
    'Final Season',
    'The Final Season',
    'The Final Season Part 2',
    'Season 4 - Part 2',
    '1st STAGE (Part 1)',
    'Specials',
    'מיוחדים',
    'עונה 1',
    'עונה אחרונה',
    'חלק 2',
    'עונה 2 חלק 1',
    'Steel Ball Run: 1st STAGE',
    "Steel Ball Run: JoJo's Bizarre Adventure",
    'Dexter, season 3',
  ]) {
    assert.equal(isOwnSeasonName(name, show), false, `expected "${name}" to be generic`);
  }
  assert.equal(isOwnSeasonName('Dexter, season 3', ['דקסטר']), false);
  assert.equal(isOwnSeasonName('Attack on Titan: Final Season', ['Attack on Titan']), false);
  assert.equal(isOwnSeasonName('', show), false);
  assert.equal(isOwnSeasonName(null, show), false);
});

test('isOwnSeasonName keeps real part and story names', () => {
  const jojo = ["JoJo's Bizarre Adventure", 'ההרפתקה המוזרה של ג׳וג׳ו'];
  for (const name of [
    'Phantom Blood',
    'Phantom Blood & Battle Tendency',
    'Stardust Crusaders',
    'Diamond Is Unbreakable',
    'Golden Wind',
    'Stone Ocean',
    'Steel Ball Run',
    'Season 1: Phantom Blood',
    'Part 3: Stardust Crusaders',
    'Book 1: Water',
    'Mugen Train Arc',
    'Thousand-Year Blood War - Part 2',
    'Coven',
  ]) {
    assert.equal(isOwnSeasonName(name, jojo), true, `expected "${name}" to be an own name`);
  }
});

test('seasonSubtitle shows non-plain generic labels as subtitles and omits own names & plain Season N', () => {
  const sbr = ["Steel Ball Run: JoJo's Bizarre Adventure"];
  assert.equal(seasonSubtitle('1st STAGE', sbr), '1st STAGE');
  assert.equal(seasonSubtitle('2nd-3rd STAGE', sbr), '2nd-3rd STAGE');
  assert.equal(seasonSubtitle('Steel Ball Run: 1st STAGE', sbr), '1st STAGE');
  assert.equal(seasonSubtitle('Part 2', ['Attack on Titan']), 'Part 2');
  assert.equal(seasonSubtitle('2nd Season', ['Jujutsu Kaisen']), '2nd Season');
  assert.equal(seasonSubtitle('Cour 2', ['Spy x Family']), 'Cour 2');
  assert.equal(seasonSubtitle('Final Season', ['Attack on Titan']), 'Final Season');

  // Plain season numbers and real part names do not become subtitles
  assert.equal(seasonSubtitle('Season 1', ['Breaking Bad']), null);
  assert.equal(seasonSubtitle('עונה 1', ['שובר שורות']), null);
  assert.equal(seasonSubtitle('Specials', ['JoJo']), null);
  assert.equal(seasonSubtitle('Dexter, season 3', ['Dexter']), null);
  assert.equal(seasonSubtitle('Phantom Blood', ["JoJo's Bizarre Adventure"]), null);
  assert.equal(seasonSubtitle('Stardust Crusaders', ["JoJo's Bizarre Adventure"]), null);
});

test('seasonOwnName respects language and rejects generic stage names', () => {
  assert.equal(seasonOwnName({ he: null, en: '1st STAGE' }, 'he', ['Steel Ball Run']), null);
  assert.equal(seasonOwnName({ he: null, en: 'Stardust Crusaders' }, 'he', ["JoJo's Bizarre Adventure"]), 'Stardust Crusaders');
  assert.equal(seasonOwnName({ he: 'דם פנטום', en: 'Phantom Blood' }, 'he', ["JoJo's Bizarre Adventure"]), 'דם פנטום');
  assert.equal(seasonOwnName({ he: 'דם פנטום', en: 'Phantom Blood' }, 'en', ["JoJo's Bizarre Adventure"]), 'Phantom Blood');
});

test('parseMetahubUrl parses title art and episode still URLs', () => {
  assert.deepEqual(
    parseMetahubUrl('https://images.metahub.space/poster/medium/tt38268282/img'),
    { kind: 'poster', imdbId: 'tt38268282' },
  );
  assert.deepEqual(
    parseMetahubUrl('https://images.metahub.space/background/large/tt38268282/img'),
    { kind: 'background', imdbId: 'tt38268282' },
  );
  assert.deepEqual(
    parseMetahubUrl('https://images.metahub.space/logo/medium/tt38268282/img'),
    { kind: 'logo', imdbId: 'tt38268282' },
  );
  assert.deepEqual(
    parseMetahubUrl('https://episodes.metahub.space/tt38268282/1/2/w780.jpg'),
    { kind: 'episode', imdbId: 'tt38268282', season: 1, episode: 2 },
  );
  assert.equal(isMetahubUrl('https://wsrv.nl/?url=image.tmdb.org/t/p/w500/abc.jpg'), false);
  assert.equal(parseMetahubUrl(undefined), null);
});

test('pickEpisodeTitle prefers TMDB (he, then en) over TVmaze and romaji Cinemeta names', () => {
  assert.equal(isGenericEpisodeTitle('פרק 1'), true);
  assert.equal(isGenericEpisodeTitle('Episode 12'), true);
  assert.equal(isGenericEpisodeTitle('Steel Ball Run'), false);

  // Hebrew TMDB wins when translated
  assert.equal(
    pickEpisodeTitle({ tmdbHe: 'מירוץ כדור הפלדה', tmdbEn: 'Steel Ball Run', cinemeta: 'Sutīru Bōru Ran', lang: 'he' }),
    'מירוץ כדור הפלדה',
  );
  // Generic Hebrew placeholder falls back to TMDB English over Cinemeta romaji
  assert.equal(
    pickEpisodeTitle({ tmdbHe: 'פרק 1', tmdbEn: 'Steel Ball Run', cinemeta: 'Sutīru Bōru Ran', lang: 'he' }),
    'Steel Ball Run',
  );
  // Untranslated Japanese in TMDB he falls back to TMDB English
  assert.equal(
    pickEpisodeTitle({ tmdbHe: 'スティール・ボール・ラン', tmdbEn: 'Steel Ball Run', cinemeta: 'Sutīru Bōru Ran', lang: 'he' }),
    'Steel Ball Run',
  );
  // Romaji with macrons in TMDB he prefers clean TMDB English
  assert.equal(
    pickEpisodeTitle({ tmdbHe: 'Sutīru Bōru Ran', tmdbEn: 'Steel Ball Run', cinemeta: 'Sutīru Bōru Ran', lang: 'he' }),
    'Steel Ball Run',
  );
  // Without TMDB, TVmaze beats Cinemeta romaji
  assert.equal(
    pickEpisodeTitle({ tvmaze: 'Steel Ball Run', cinemeta: 'Sutīru Bōru Ran', lang: 'he' }),
    'Steel Ball Run',
  );
  // Real Cinemeta title beats generic TMDB placeholder
  assert.equal(
    pickEpisodeTitle({ tmdbHe: 'פרק 1', tmdbEn: 'Episode 1', cinemeta: 'Pilot', lang: 'he' }),
    'Pilot',
  );
});
