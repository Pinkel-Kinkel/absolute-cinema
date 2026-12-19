export type Kind = 'movie' | 'series';
export type Lang = 'he' | 'en';

export interface Item {
  id: string; // 'tt123' (Cinemeta) or 'tmdb:movie:123' / 'tmdb:series:123'
  type: Kind;
  name: string;
  originalName?: string;
  /** the catalog's own name, kept for ranking search results */
  searchName?: string;
  poster?: string;
  background?: string;
  logo?: string;
  year?: string;
  description?: string;
  genres?: string[]; // canonical English genre names (see genres.ts)
  imdbRating?: number;
  tmdbRating?: number;
  votes?: number;
  votesSource?: 'imdb' | 'tmdb';
  originalLanguage?: string;
  imdbId?: string;
  tmdbId?: number;
  cast?: string[];
  director?: string[];
  country?: string;
  anime?: boolean;
  popularity?: number;
  /** first release / first air date (YYYY-MM-DD) when the source gives one */
  released?: string;
  heArticle?: string | null; // Hebrew Wikipedia article (no-key Hebrew mode)
}

export interface Episode {
  id: string; // stremio video id: tt123:1:2
  season: number;
  episode: number;
  title: string;
  overview?: string;
  thumbnail?: string;
  released?: string;
}

export interface CastMember { name: string; character?: string; photo?: string }

export interface SeasonMeta {
  season: number;
  name?: string;
  poster?: string;
  overview?: string;
  year?: string;
}

export interface Meta extends Item {
  runtime?: string;
  trailers?: string[]; // YouTube ids
  episodes?: Episode[]; // may hold only the loaded season (TMDB)
  seasons?: number[];
  seasonMetas?: Record<number, SeasonMeta>;
  originalLanguage?: string;
  releaseDate?: string; // first release, YYYY-MM-DD; in the future for a film not out yet
  digitalDate?: string; // earliest digital/streaming release (TMDB type 4) on or before today, e.g. a Netflix film
  similar?: Item[];
  tagline?: string;
  castFull?: CastMember[];
  certification?: string;
}

export interface Ratings {
  imdb?: number;
  rt?: number; // Rotten Tomatoes critics %
  rta?: number; // Rotten Tomatoes audience %
  metacritic?: number;
  tmdb?: number;
}

export interface SpotlightCatalogKey {
  addonUrl: string;
  type: string;
  id: string;
}

export interface StremioAccountInfo {
  authKey: string;
  email: string;
  name?: string;
  avatar?: string;
  lastSyncAt?: number;
  syncedAddons?: number;
  syncedLibrary?: number;
}

export interface Settings {
  /** the TV's last native playback report (decoder, picture, dropped frames): synced so it can be read from the PC */
  tvPlaybackReport?: string;
  /** offline downloads like Netflix: 'standard' (about 1 GB an hour, 720p/1080p) or 'higher' (up to ~3 GB an hour) */
  downloadQuality?: 'standard' | 'higher';
  lang: Lang;
  tmdbKey: string;
  omdbKey: string;
  mdblistKey: string;
  geminiKey?: string;
  rdKey?: string;
  rdEnabled?: boolean;
  extraSources?: boolean; // default on when an RD key exists
  stremio?: StremioAccountInfo | null;
  addons: string[]; // manifest URLs
  subtitleSize: number; // 0.7 .. 1.6
  preferredSub: 'heb' | 'eng' | 'off';
  animeAudio: 'ja' | 'en';
  autoplayNext: boolean;
  defaultQuality: number; // 1080 unless changed
  subColor: 'white' | 'yellow';
  subBackground: number; // 0 .. 0.9 opacity behind subtitle lines
  reduceMotion: boolean;
  appName: string; // shown in the top bar and the tab title ('' = Absolute Cinema)
  appLogo: string; // data: URL of an uploaded image ('' = the ▶ mark)
  appNameColor: 'gradient' | 'white' | 'accent' | 'gold';
  appNameFont: 'sans' | 'serif' | 'mono';
  spotlightOn: boolean;
  spotlightCatalogs: SpotlightCatalogKey[]; // empty = default (Popular Movie + Popular Series + Top Rated Anime)
  spotlightRows: boolean;
}

/** Each profile keeps its own of these; keys and addons belong to the whole account. */
export const PROFILE_PREFS = ['lang', 'preferredSub', 'animeAudio', 'autoplayNext', 'subtitleSize', 'defaultQuality', 'subColor', 'subBackground', 'reduceMotion'] as const;
export interface ProfileMeta { id: string; name: string; color: string; photo?: string; kids?: boolean; /** family member's Gmail: signing in with it opens this profile */ email?: string }
export interface ProfileData {
  myList: Item[];
  history: Record<string, HistoryEntry>;
  watchLog: WatchLogEntry[];
  ratings: Record<string, Rating>;
  items: Record<string, Item>;
  seriesPrefs: Record<string, SeriesPrefs>;
  prefs: Partial<Settings>;
}

export interface EpisodeProgress { position: number; duration: number; finished: boolean; updatedAt: number }

export interface HistoryEntry {
  item: Item;
  lastVideoId: string;
  season?: number;
  episode?: number;
  epTitle?: string;
  epThumb?: string;
  position: number;
  duration: number;
  updatedAt: number;
  finished: boolean;
  videos: Record<string, EpisodeProgress>;
  /** Hidden from Continue Watching (X); cleared by the next real playback. Not 'watched'. */
  hiddenAt?: number;
  /** Series: every released episode was watched (worked out on the title page; a new episode clears it). */
  allWatched?: boolean;
}

export interface WatchLogEntry {
  date: string; // YYYY-MM-DD (local)
  at: number;
  itemId: string;
  videoId: string;
  type: Kind;
  name: string;
  poster?: string;
  season?: number;
  episode?: number;
}

export interface AppState {
  settings: Settings;
  myList: Item[];
  history: Record<string, HistoryEntry>;
  watchLog: WatchLogEntry[];
  ratings: Record<string, Rating>; // -1 not for me, 1 like, 2 love
  items: Record<string, Item>; // snapshots of things you interacted with (for recommendations)
  savedAt?: number;
  seriesPrefs: Record<string, SeriesPrefs>; // per anime/series: chosen audio, and subtitles for each audio
  profiles: ProfileMeta[];
  activeProfile: string;
  otherProfiles: Record<string, ProfileData>; // everything of the profiles not in use right now
}

export type Rating = 1 | -1 | 2;
export type AudioLang = 'ja' | 'en';
/** lang 'off' = no subtitles; dub = English subtitles written for the English dub */
export interface SubPref { lang: string; dub?: boolean }
export interface SeriesPrefs { audio?: AudioLang; subs?: Partial<Record<AudioLang, SubPref>> }

export interface IndexEntry { n: string; id: string; t: Kind; y?: string; p?: string }

export interface StreamInfo {
  addon: string;
  name: string;
  title: string;
  url?: string;
  externalUrl?: string;
  infoHash?: string;
  quality: number; // 2160, 1080, 720, 480, 0
  qualityLabel: string;
  sizeBytes?: number;
  sizeLabel?: string;
  audio: 'original' | 'dub' | 'dual' | 'multi' | 'unknown';
  audioLangs: string[]; // e.g. ['ja','en']
  filename?: string;
  hdr?: string;
  codec?: string;
  notWebReady?: boolean;
  seeders?: number;
  isHls: boolean;
  headers?: Record<string, string>;
  torrentId?: string; // played by the built-in BitTorrent engine
  magnet?: string; // for torrents from addons: the link the engine opens
  fileIdx?: number;
}

export interface SubtitleTrack {
  embedded?: boolean;
  forced?: boolean;
  id: string;
  lang: 'heb' | 'eng' | string;
  url: string;
  label: string;
  synced: boolean; // matched to this exact file by hash
  score: number;
}

export interface Cue { s: number; e: number; t: string }
