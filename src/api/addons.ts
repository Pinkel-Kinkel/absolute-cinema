// Stremio addon protocol: manifests, streams and subtitles from whatever addons the owner installed.
import { getJson, withTimeout } from './http';
import { getState } from '../store';
import { parseStream } from '../lib/streams';
import { freeFilmStreams } from './freeFilms';
import { runMode } from './backendClient';
import { buildEngineStream } from '../lib/engineStream';
import {
  decorateLazyRdStream,
  fetchTorrentioStreams,
  isExtraSourcesEnabled,
  mergeStreams,
  rdBlocked,
  rdCache,
  torrentioStreamUrl,
  type ExtraSourcesSettings,
} from './sources';
import type { Kind, StreamInfo, SubtitleTrack } from '../types';

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce', 'udp://open.demonii.com:1337/announce', 'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce', 'udp://exodus.desync.com:6969/announce', 'wss://tracker.openwebtorrent.com',
];

export function activeRdKey(): string {
  if (runMode !== 'server' && runMode !== 'native') return '';
  const { rdKey, rdEnabled } = getState().settings;
  if (rdEnabled === false || rdBlocked()) return '';
  return (rdKey || '').trim();
}

function parseEpisodeId(type: Kind, videoId: string): { season?: number; episode?: number } {
  if (type !== 'series') return {};
  const parts = videoId.split(':');
  if (parts.length >= 3) {
    const season = Number(parts[parts.length - 2]);
    const episode = Number(parts[parts.length - 1]);
    if (Number.isInteger(season) && season >= 0 && Number.isInteger(episode) && episode > 0) {
      return { season, episode };
    }
  } else if (parts.length === 2) {
    const episode = Number(parts[1]);
    if (Number.isInteger(episode) && episode > 0) return { season: 1, episode };
  }
  return {};
}

/** A torrent source from an addon plays through Real-Debrid (when configured) or the built-in BitTorrent engine. */
function withEngine(
  raw: any,
  s: StreamInfo,
  ep: { season?: number; episode?: number },
  rdKey: string,
  allowWebTorrent = true,
): StreamInfo {
  const magnetMatch = !raw?.infoHash && typeof s.url === 'string'
    ? /^magnet:\?[^#]*\bxt=urn:btih:([0-9a-f]{40})\b/i.exec(s.url)
    : null;
  if (magnetMatch) {
    s = { ...s, url: undefined, infoHash: magnetMatch[1].toLowerCase() };
  }
  const rawHash = raw?.infoHash || s.infoHash;
  if (s.url || !rawHash) return s;
  const hash = String(rawHash).trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return s;
  const fileIdx = Number.isInteger(raw.fileIdx) && raw.fileIdx >= 0 ? raw.fileIdx : s.fileIdx;
  if (rdKey) {
    return decorateLazyRdStream({ ...s, infoHash: hash, fileIdx }, ep, rdCache);
  }
  if (runMode !== 'server' || !allowWebTorrent) return { ...s, infoHash: hash, fileIdx };
  const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
  const fromAddon = (raw.sources || []).filter((x: string) => typeof x === 'string' && x.startsWith('tracker:')).map((x: string) => x.slice(8));
  const trackers = [...new Set([...fromAddon, ...PUBLIC_TRACKERS])];
  const dn = raw.behaviorHints?.filename || s.title.split(/\r?\n/)[0] || hash;
  const magnet = `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(dn)}${trackers.map((t) => '&tr=' + encodeURIComponent(t)).join('')}`;
  const url = new URL(`./api/torrent/stream/${hash}${fileIdx !== undefined ? `?f=${fileIdx}` : ''}`, base).href;
  return { ...s, url, infoHash: hash, torrentId: hash, magnet, fileIdx };
}

/** The same torrent with the app's own BitTorrent engine (PC only): see lib/engineStream. */
export function engineStreamFor(s: StreamInfo): StreamInfo | null {
  if (runMode !== 'server') return null;
  return buildEngineStream(s, typeof location !== 'undefined' ? location.href : 'http://localhost/', PUBLIC_TRACKERS);
}

export interface Manifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  logo?: string;
  types?: string[];
  idPrefixes?: string[];
  resources: (string | { name: string; types?: string[]; idPrefixes?: string[] })[];
}

export function normalizeAddonUrl(u: string) {
  let url = u.trim();
  if (url.startsWith('stremio://')) url = 'https://' + url.slice('stremio://'.length);
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  if (!/manifest\.json(\?.*)?$/i.test(url)) url = url.replace(/\/+$/, '') + '/manifest.json';
  return url;
}

export function addonBase(manifestUrl: string) {
  return manifestUrl.replace(/\/manifest\.json(\?.*)?$/i, '');
}

export async function loadManifest(url: string): Promise<Manifest> {
  const m = await getJson<Manifest>(url, { ttl: 3600 });
  if (!m || !m.id || !m.resources) throw new Error('not a manifest');
  return m;
}

export function supports(m: Manifest, resource: string, type: string, id: string) {
  for (const r of m.resources) {
    const name = typeof r === 'string' ? r : r.name;
    if (name !== resource) continue;
    const types = (typeof r === 'object' && r.types) || m.types || [];
    const prefixes = (typeof r === 'object' && r.idPrefixes) || m.idPrefixes;
    if (types.length && !types.includes(type)) continue;
    if (prefixes && prefixes.length && !prefixes.some((p) => id.startsWith(p))) continue;
    return true;
  }
  return false;
}

export function resourcesOf(m: Manifest) {
  return m.resources.map((r) => (typeof r === 'string' ? r : r.name));
}

async function installed(): Promise<{ url: string; m: Manifest }[]> {
  const urls = getState().settings.addons;
  const res = await Promise.all(urls.map(async (url) => {
    try { return { url, m: await loadManifest(url) }; } catch { return null; }
  }));
  return res.filter(Boolean) as { url: string; m: Manifest }[];
}

export interface StreamResult { streams: StreamInfo[]; streamAddons: number; failed: number }

const STREAM_ADDON_TIMEOUT = 8000;
const STREAM_GRACE_MS = 3000;

/** Starts the stream requests early (same URLs as getStreams, answers memoised by getJson) so they run while the title info loads. */
export async function warmStreams(type: Kind, videoId: string): Promise<void> {
  try {
    const all = await installed();
    for (const a of all) {
      if (supports(a.m, 'stream', type, videoId)) void getJson(`${addonBase(a.url)}/stream/${type}/${encodeURIComponent(videoId)}.json`, { ttl: 1800 }).catch(() => {});
    }
    if (isExtraSourcesEnabled(getState().settings as ExtraSourcesSettings)) {
      const u = torrentioStreamUrl(type, videoId, videoId.split(':')[0]);
      if (u) void getJson(u, { ttl: 1800 }).catch(() => {});
    }
  } catch { /* warm-up only */ }
}

export async function getStreams(
  type: Kind,
  videoId: string,
  ctx: { originalLang?: string; anime?: boolean; imdbId?: string },
): Promise<StreamResult> {
  const all = await installed();
  const targets = all.filter((a) => supports(a.m, 'stream', type, videoId));
  const rdKey = activeRdKey();
  const ep = parseEpisodeId(type, videoId);
  const extraEnabled = isExtraSourcesEnabled(getState().settings as ExtraSourcesSettings);
  let failed = 0;

  const lists: StreamInfo[][] = targets.map(() => []);
  let extraStreams: StreamInfo[] = [];
  // One slow add-on must not stall the start: each answer gets STREAM_ADDON_TIMEOUT, and once something
  // useful is in, the others get only a short grace window.
  await new Promise<void>((resolve) => {
    let pending = targets.length + 1;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const one = (nonEmpty: boolean) => {
      if (--pending <= 0) { clearTimeout(grace); resolve(); return; }
      if (nonEmpty && !grace) grace = setTimeout(resolve, STREAM_GRACE_MS);
    };
    targets.forEach(async ({ url, m }, i) => {
      try {
        const j = await withTimeout(getJson(`${addonBase(url)}/stream/${type}/${encodeURIComponent(videoId)}.json`, { ttl: 1800 }), STREAM_ADDON_TIMEOUT);
        lists[i] = (j.streams || []).map((s: any) => withEngine(s, parseStream(s, m.name, ctx.originalLang, !!ctx.anime), ep, rdKey, true));
      } catch {
        failed++;
      }
      one(lists[i].length > 0);
    });
    (extraEnabled
      ? fetchTorrentioStreams(type, videoId, ctx).then((list) =>
          // without Real-Debrid the PC plays these with its own torrent engine
          list.map((s) => withEngine({ infoHash: s.infoHash, fileIdx: s.fileIdx }, s, ep, rdKey, true)))
      : Promise.resolve([] as StreamInfo[])
    ).catch(() => [] as StreamInfo[]).then((list) => { extraStreams = list; one(list.length > 0); });
  });
  const free = freeFilmStreams(videoId);
  const streams = mergeStreams([...free, ...lists.flat()], extraStreams);
  const hasOwnSearch = extraEnabled && (extraStreams.length > 0 || !!rdKey);
  return { streams, streamAddons: targets.length + (free.length ? 1 : 0) + (hasOwnSearch ? 1 : 0), failed };
}

const LANGS: Record<string, string> = { heb: 'heb', he: 'heb', eng: 'eng', en: 'eng', jpn: 'jpn', ja: 'jpn' };

export async function getSubtitles(type: Kind, videoId: string, file: { hash?: string | null; size?: number | null; filename?: string }): Promise<SubtitleTrack[]> {
  const all = await installed();
  const targets = all.filter((a) => supports(a.m, 'subtitles', type, videoId));
  const extra: string[] = [];
  if (file.hash) extra.push(`videoHash=${file.hash}`);
  if (file.size) extra.push(`videoSize=${file.size}`);
  if (file.filename) extra.push(`filename=${encodeURIComponent(file.filename)}`);
  const tail = extra.length ? '/' + extra.join('&') : '';
  const lists = await Promise.all(targets.map(async ({ url }) => {
    try {
      const j = await withTimeout(getJson(`${addonBase(url)}/subtitles/${type}/${encodeURIComponent(videoId)}${tail}.json`, { ttl: 3600 }), 10000);
      return (j.subtitles || []) as any[];
    } catch { return []; }
  }));
  const release = releaseTokens(file.filename || '');
  const out: SubtitleTrack[] = [];

  // Hebrew subtitles come from the installed addons (Personal Cinema), so the built-in Wizdom lookup is off.
  for (const s of lists.flat()) {
    const lang = LANGS[String(s.lang || '').toLowerCase()];
    if (!lang) continue;
    const synced = s.m === 'h' || s.hashMatch === true;
    const sname = String(s.subtitleFileName || s.movieReleaseName || s.id || '').replace(/^\[\w+\]\s*/, '');
    const overlap = release.size ? jaccard(release, releaseTokens(sname)) : 0;
    const score = (synced ? 100 : 0) + overlap * 60 + (Number(s.g) ? Math.min(10, Number(s.g) / 10) : 0)
      - (/\b(cam|hdcam|telesync|ts)\b/i.test(sname) ? 20 : 0);
    const label = (sname || String(s.id || lang)).replace(/^\[(\w+)\]\s*/, (_m: string, src: string) => src.charAt(0) + src.slice(1).toLowerCase() + ' · ');
    out.push({ id: String(s.id || s.url), lang, url: s.url, label, synced, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

function releaseTokens(name: string) {
  return new Set(name.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').split(/[^a-z0-9]+/).filter((x) => x.length > 1 && !/^(19|20)\d\d$/.test(x)));
}
function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((x) => { if (b.has(x)) inter++; });
  return inter / (a.size + b.size - inter);
}

export { isDubSub } from '../lib/subs';
