// Series whose every season is a story of its own (Monster: Dahmer, then the Menendez brothers, then Ed Gein).
// IMDb keeps them under one id, which the add-ons need, so the app shows each season as a series by itself:
// its own name, pictures, cast and 'watched' mark, and the end of one story never leads into the next.
import type { HistoryEntry, Item, Lang } from '../types';

interface Story { tmdb: number; eps: number; en: string; he: string } // tmdb: the story's own show there, when TMDB keeps them apart
const MONSTER: Record<number, Story> = {
  1: { tmdb: 113988, eps: 10, en: 'The Jeffrey Dahmer Story', he: 'הסיפור של ג׳פרי דאהמר' },
  2: { tmdb: 225634, eps: 9, en: 'The Lyle and Erik Menendez Story', he: 'הסיפור של לייל ואריק מננדז' },
  3: { tmdb: 286801, eps: 8, en: 'The Ed Gein Story', he: 'הסיפור של אד גין' },
  4: { tmdb: 299939, eps: 8, en: 'The Lizzie Borden Story', he: 'הסיפור של ליזי בורדן' },
};
/** IMDb id -> [TMDB id, its seasons when TMDB has them as shows of their own]. Looked over on 2027-01-01 among TMDB's anthologies;
 *  series that are an anthology by episode (Black Mirror) or keep their characters (The Sinner) are ordinary series. */
const SHOWS: Record<string, [number?, Record<number, Story>?]> = {
  tt13207736: [undefined, MONSTER],
  tt1844624: [1413], // American Horror Story
  tt2788432: [64513], // American Crime Story
  tt2356777: [46648], // True Detective
  tt2802850: [60622], // Fargo
  tt1984119: [69851], // Feud
  tt5673782: [70128], // Genius
  tt2708480: [75191], // The Terror
  tt4820370: [67752], // Channel Zero
  tt4667888: [65784], // Slasher
  tt5618256: [72597], // Manhunt
  tt7945720: [83251], // Dirty John
  tt9054904: [87428], // Why Women Kill
  tt14403178: [154385], // Beef
  tt6548228: [71116], // Castle Rock
  tt9064858: [120462], // Them
  tt11083696: [98201], // Cruel Summer
  tt3488298: [60791], // American Crime
  tt3846642: [64387], // The Girlfriend Experience
  tt4131818: [86799], // The Hot Zone
  tt9179552: [93749], // Dr. Death
  tt10473306: [93693], // Are You Afraid of the Dark? (2019)
  tt7529770: [78950], // Miracle Workers
  tt8146754: [91425], // Infinity Train
};
const byTmdb = new Map(Object.entries(SHOWS).flatMap(([imdb, [tmdb]]) => (tmdb ? [[tmdb, imdb] as const] : [])));
const byStory = new Map(Object.entries(SHOWS).flatMap(([imdb, [, s]]) => Object.entries(s || {}).map(([n, x]) => [x.tmdb, { imdb, season: Number(n) }] as const)));

type Ref = Partial<Pick<Item, 'id' | 'imdbId' | 'tmdbId' | 'type'>>;
const tmdbOf = (it: Ref) => it.tmdbId || Number(/^tmdb:series:(\d+)$/.exec(it.id || '')?.[1]) || 0;

export function isStorySeries(it: Ref | null | undefined): boolean {
  if (!it || it.type === 'movie') return false;
  return !!SHOWS[it.imdbId || ''] || !!SHOWS[it.id || ''] || byTmdb.has(tmdbOf(it));
}
/** The TMDB show that holds just this season. */
export function storyShow(imdbId: string | undefined, season: number | undefined): number | undefined {
  return season === undefined ? undefined : SHOWS[imdbId || '']?.[1]?.[season]?.tmdb;
}
/** 'tmdb:series:225634' (the Menendez story as TMDB lists it) -> season 2 of Monster. */
export function storyOf(it: Ref): { imdb: string; season: number } | undefined {
  return it.type === 'movie' ? undefined : byStory.get(tmdbOf(it));
}
export function storyName(imdbId: string | undefined, season: number, lang: Lang): string | undefined {
  return SHOWS[imdbId || '']?.[1]?.[season]?.[lang];
}
/** A card of one story: watched once all its episodes were (kept in the history of the whole series). */
export function storyWatched(history: Record<string, HistoryEntry>, it: Ref): boolean {
  const st = storyOf(it);
  const videos = st && history[st.imdb]?.videos;
  if (!st || !videos) return false;
  const n = Object.entries(videos).filter(([id, v]) => v.finished && id.startsWith(`${st.imdb}:${st.season}:`)).length;
  return n >= SHOWS[st.imdb][1]![st.season].eps;
}
/** The stories of a series the viewer has begun, as TMDB show keys (so they are not recommended again). */
export function storyKeysSeen(h: HistoryEntry): string[] {
  const shows = SHOWS[h.item.imdbId || h.item.id]?.[1];
  if (!shows) return [];
  const seasons = new Set(Object.keys(h.videos || {}).map((id) => Number(id.split(':').slice(-2)[0])));
  return [...seasons].filter((n) => shows[n]).map((n) => `tmdb:series:${shows[n].tmdb}`);
}
