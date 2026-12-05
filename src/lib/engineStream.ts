// A torrent played by the app's own BitTorrent engine (the local server's /api/torrent/stream):
// the fallback when Real-Debrid has no stored copy, so a missing Real-Debrid copy never stops playback.
import type { StreamInfo } from '../types';

export function buildEngineStream(s: StreamInfo, base: string, trackers: string[]): StreamInfo | null {
  const hash = s.infoHash?.toLowerCase();
  if (!hash || !/^[0-9a-f]{40}$/.test(hash)) return null;
  const dn = s.filename || s.title.split(String.fromCharCode(10))[0].trim() || hash;
  const magnet = `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(dn)}${trackers.map((t) => '&tr=' + encodeURIComponent(t)).join('')}`;
  const url = new URL(`./api/torrent/stream/${hash}${s.fileIdx !== undefined ? `?f=${s.fileIdx}` : ''}`, base).href;
  return { ...s, url, infoHash: hash, torrentId: hash, magnet };
}
