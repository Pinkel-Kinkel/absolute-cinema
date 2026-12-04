// The built-in free-films library: public-domain films and open movies (Blender) that the
// Internet Archive and the WebTorrent project distribute themselves. These are the only titles the
// BitTorrent engine plays.
import films from '../data/freeFilms.json';
import { parseStream } from '../lib/streams';
import { runMode } from './backendClient';
import type { Item, StreamInfo } from '../types';

export interface FreeFilm { imdb: string; title: string; year: number; ia: string; mp4: string; size: number; height?: string; torrent?: string }
export const FREE_FILMS = films as FreeFilm[];
const byImdb = new Map(FREE_FILMS.map((f) => [f.imdb, f]));

export const isFreeFilm = (imdbId?: string) => !!imdbId && byImdb.has(imdbId);

export function freeFilmItems(): Item[] {
  return FREE_FILMS.map((f) => ({
    id: f.imdb,
    imdbId: f.imdb,
    type: 'movie',
    name: f.title,
    year: String(f.year),
    poster: `https://images.metahub.space/poster/medium/${f.imdb}/img`,
    background: `https://images.metahub.space/background/medium/${f.imdb}/img`,
  }));
}

function gb(bytes: number) { return `${(bytes / 1024 ** 3).toFixed(bytes > 1024 ** 3 ? 1 : 2)} GB`; }

export function freeFilmStreams(videoId: string): StreamInfo[] {
  const f = byImdb.get(videoId);
  if (!f) return [];
  const q = f.height ? `${f.height}p` : /1080/.test(f.mp4) ? '1080p' : /720|800/.test(f.mp4) ? '720p' : '';
  const out: StreamInfo[] = [];
  // the engine runs on the computer's server (like Stremio's streaming server)
  if (runMode === 'server') {
    const s = parseStream({ name: `Absolute Cinema BitTorrent\n${q}`, title: `${f.title} (${f.year})\n💾 ${gb(f.size)}\n${f.torrent ? 'Official torrent' : 'Internet Archive torrent'}`, url: new URL(`./api/torrent/stream/${encodeURIComponent(f.ia)}`, location.href).href }, 'Absolute Cinema BitTorrent', 'en', false);
    out.push({ ...s, torrentId: f.ia });
  }
  out.push(parseStream({ name: `Internet Archive\n${q}`, title: `${f.title} (${f.year})\n💾 ${gb(f.size)}`, url: `https://archive.org/download/${encodeURIComponent(f.ia)}/${encodeURIComponent(f.mp4)}` }, 'Internet Archive', 'en', false));
  return out;
}
