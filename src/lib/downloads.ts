import { Capacitor, registerPlugin } from '@capacitor/core';
import type { Cue, Kind, StreamInfo } from '../types';
import { isLazyRdUrl } from '../core/rdResolve.ts';
import { qualityGateReason } from './qualityGate.ts';
import { isDebridPlaceholderUrl, isKnownNotCachedRd, isLikelyHardVideo, rankStreams } from './streams.ts';

export interface DownloadMeta {
  type: Kind; id: string; videoId: string; title: string; poster?: string;
  originalLang?: string; anime?: boolean;
  /** length in minutes, to judge how big a copy is for its length */
  runtimeMin?: number;
  /** the viewer agreed to a copy larger than the chosen download quality */
  allowLarge?: boolean;
}
export interface DownloadItem {
  id: string;
  status: 'downloading' | 'paused' | 'completed' | 'failed';
  downloadedBytes: number; totalBytes: number; progress: number;
  posterUrl?: string; streamUrl?: string; updatedAt: number;
  meta: DownloadMeta; subtitleLanguages: string[];
}
interface NativeItem extends Omit<DownloadItem, 'meta' | 'subtitleLanguages'> { metaJson?: string }
const native = registerPlugin<{
  startDownload(o: { id: string; url: string; filename: string; title: string; metaJson: string }): Promise<NativeItem>;
  listDownloads(): Promise<{ items: NativeItem[] }>;
  pauseDownload(o: { id: string }): Promise<NativeItem>;
  deleteDownload(o: { id: string }): Promise<{ ok: boolean }>;
  saveDownloadSidecar(o: { id: string; name: string; content: string }): Promise<unknown>;
  readDownloadSidecar(o: { id: string; name: string }): Promise<{ content: string | null }>;
  cacheDownloadImage(o: { id: string; name: string; url: string }): Promise<unknown>;
  getOfflineMedia(o: { id: string }): Promise<{ exists: boolean; streamUrl?: string }>;
}>('CinemaNative');

export function supportsDownloads(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('CinemaNative');
}

/** Hex encoding avoids collisions when native sanitizeSegment replaces punctuation. */
export function downloadId(type: Kind, videoId: string): string {
  const bytes = new TextEncoder().encode(videoId);
  if (bytes.length > 54) throw new Error('download_id_too_long');
  return `${type}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function isDownloadableSource(s: StreamInfo): boolean {
  if (!s.url || s.isHls || s.torrentId || Object.keys(s.headers || {}).length
    || /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(s.url) || isDebridPlaceholderUrl(s.url)
    || isKnownNotCachedRd(s)) return false;
  if (isLazyRdUrl(s.url)) return true;
  try {
    const u = new URL(s.url);
    return /^https?:$/.test(u.protocol) && !/^(localhost|127\.|\[?::1)/i.test(u.hostname)
      && !/\/api\/(?:torrent|remux|transcode)/i.test(u.pathname);
  } catch { return false; }
}

// Netflix-like download sizes: nobody wants 12 GB for a flight. Gigabytes per hour of video.
const GB = 1024 ** 3;
export const DOWNLOAD_GB_PER_HOUR = { standard: 1.3, higher: 3 } as const;
const HEAVY_NAME_RE = /(remux|bdremux|2160p|4k|uhd|bluray[s._-]?(?:full|complete)|iso)/i;

export interface DownloadPick { stream?: StreamInfo; tooBig?: StreamInfo }

/**
 * The copy to download: within the chosen quality's size for this length ('standard' prefers 720p, then
 * 1080p; 'higher' prefers 1080p). When only bigger copies exist, `tooBig` is the smallest of them, so the
 * viewer can be asked first.
 */
export function pickDownloadSource(streams: StreamInfo[], title = '', opts: { quality?: 'standard' | 'higher'; runtimeMin?: number; allowLarge?: boolean } = {}): DownloadPick {
  const quality = opts.quality || 'standard';
  const hours = Math.max(0.3, (opts.runtimeMin || 0) / 60 || 1.5);
  const cap = DOWNLOAD_GB_PER_HOUR[quality] * hours * GB;
  const ranked = rankStreams(streams.filter((s) => isDownloadableSource(s) && !qualityGateReason(s, title, streams)));
  const label = (s: StreamInfo) => `${s.name} ${s.title} ${s.filename || ''}`;
  const usable = ranked.filter((s) => (s.quality === 720 || s.quality === 1080 || (s.quality > 0 && s.quality < 720)) && !HEAVY_NAME_RE.test(label(s)));
  const fits = (s: StreamInfo) => (s.sizeBytes ? s.sizeBytes <= cap : true);
  const order = quality === 'standard' ? [720, 1080, 576, 480] : [1080, 720, 576, 480];
  const byPref = (a: StreamInfo, b: StreamInfo) => {
    const qa = order.indexOf(a.quality), qb = order.indexOf(b.quality);
    if (qa !== qb) return (qa < 0 ? 9 : qa) - (qb < 0 ? 9 : qb);
    // H.264 plays on every phone/TV offline; then known sizes first, the smaller the better
    const ha = isLikelyHardVideo(a) ? 1 : 0, hb = isLikelyHardVideo(b) ? 1 : 0;
    if (ha !== hb) return ha - hb;
    return (a.sizeBytes || cap * 0.9) - (b.sizeBytes || cap * 0.9);
  };
  const ok = usable.filter(fits).sort(byPref);
  if (ok.length) return { stream: ok[0] };
  const big = [...usable, ...ranked.filter((s) => !usable.includes(s))].filter((s) => s.sizeBytes).sort((a, b) => (a.sizeBytes || 0) - (b.sizeBytes || 0));
  if (opts.allowLarge) return { stream: big[0] || ranked[0] };
  return { tooBig: big[0] };
}

export function selectDownloadSource(streams: StreamInfo[], title = ''): StreamInfo | undefined {
  const ranked = rankStreams(streams.filter((s) => isDownloadableSource(s) && !qualityGateReason(s, title, streams)));
  const hd = ranked.filter((s) => s.quality === 1080 || s.quality === 720);
  // H.264 plays on every phone/TV offline (HEVC/AV1/10-bit often shows sound only); then the smallest file.
  const easy = hd.filter((s) => !isLikelyHardVideo(s));
  const preferred = easy.length ? easy : hd;
  if (preferred.length) return preferred.sort((a, b) => (a.sizeBytes || Infinity) - (b.sizeBytes || Infinity))[0];
  return ranked.find((s) => s.quality > 0 && s.quality < 1080) || ranked[0];
}

export function cuesToVtt(cues: Cue[]): string {
  const time = (s: number) => {
    const ms = Math.round(Math.max(0, s) * 1000);
    return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  };
  return 'WEBVTT\n\n' + cues.filter((c) => Number.isFinite(c.s) && Number.isFinite(c.e) && c.e > c.s && typeof c.t === 'string')
    .map((c) => `${time(c.s)} --> ${time(c.e)}\n${c.t.replace(/-->/g, '→').replace(/\n\s*\n/g, '\n')}\n`).join('\n');
}

function decodeItem(raw: NativeItem): DownloadItem | null {
  try {
    const meta = JSON.parse(raw.metaJson || '{}');
    if (!['movie', 'series'].includes(meta.type) || typeof meta.id !== 'string'
      || typeof meta.videoId !== 'string' || typeof meta.title !== 'string') return null;
    return { ...raw, meta, subtitleLanguages: Array.isArray(meta.subtitleLanguages) ? meta.subtitleLanguages.filter((x: string) => x === 'heb' || x === 'eng') : [] };
  } catch { return null; }
}

export async function listDownloads(): Promise<DownloadItem[]> {
  if (!supportsDownloads()) return [];
  const { items } = await native.listDownloads();
  return items.map(decodeItem).filter((x): x is DownloadItem => !!x).sort((a, b) => b.updatedAt - a.updatedAt);
}

const pending = new Map<string, Promise<DownloadItem>>();
export function startDownload(meta: DownloadMeta): Promise<DownloadItem> {
  if (!supportsDownloads()) return Promise.reject(new Error('downloads_unsupported'));
  const id = downloadId(meta.type, meta.videoId);
  const existing = pending.get(id);
  if (existing) return existing;
  const task = prepareDownload(meta, id).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}

async function prepareDownload(meta: DownloadMeta, id: string): Promise<DownloadItem> {
  const previous = (await listDownloads()).find((x) => x.id === id);
  if (previous?.status === 'completed' || previous?.status === 'downloading') return previous;
  const { getStreams, getSubtitles, activeRdKey } = await import('../api/addons');
  const { resolveSingleLazyStream } = await import('../api/sources');
  const { api } = await import('../api/backendClient');
  const result = await getStreams(meta.type, meta.videoId, { originalLang: meta.originalLang, anime: meta.anime });
  let candidates = result.streams;
  let selected: StreamInfo | undefined;
  const quality = (await import('../store')).getState().settings.downloadQuality || 'standard';
  let tooBig: StreamInfo | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    const pick = pickDownloadSource(candidates, meta.title, { quality, runtimeMin: meta.runtimeMin, allowLarge: meta.allowLarge });
    if (pick.tooBig && !tooBig) tooBig = pick.tooBig;
    const candidate = pick.stream;
    if (!candidate) break;
    candidates = candidates.filter((s) => s !== candidate);
    try {
      const resolved = await resolveSingleLazyStream(candidate, activeRdKey());
      if (resolved.cached !== false && !isLazyRdUrl(resolved.stream.url) && isDownloadableSource(resolved.stream)
        && !qualityGateReason(resolved.stream, meta.title, result.streams)) { selected = resolved.stream; break; }
    } catch { /* try another usable copy without exposing its URL */ }
  }
  if (!selected?.url && tooBig?.sizeBytes) {
    // only copies bigger than the chosen quality: ask first (the size is in the message)
    throw new Error('download_too_big:' + (tooBig.sizeBytes / GB).toFixed(1));
  }
  if (!selected?.url) {
    // say why when Real-Debrid is refusing every torrent on this account (see api/sources rdBlocked)
    const { rdBlocked } = await import('../api/sources');
    throw new Error(rdBlocked() ? 'download_rd_blocked' : 'download_no_source');
  }
  const subtitles: { lang: 'heb' | 'eng'; content: string }[] = [];
  try {
    const r = await api(`/api/hash?url=${encodeURIComponent(selected.url)}`);
    const file = r.ok ? await r.json() : {};
    const tracks = await getSubtitles(meta.type, meta.videoId, { hash: file.hash, size: file.size || selected.sizeBytes, filename: selected.filename });
    for (const lang of ['heb', 'eng'] as const) {
      // An addon hash match is the only timing guarantee available without watching the file.
      const track = tracks.find((t) => t.lang === lang && t.synced && !!file.hash);
      if (!track) continue;
      try {
        const response = await api(`/api/subtitle?url=${encodeURIComponent(track.url)}&lang=${lang}`);
        if (!response.ok) continue;
        const body = await response.json();
        if (Array.isArray(body.cues) && body.cues.length) subtitles.push({ lang, content: cuesToVtt(body.cues) });
      } catch { /* display missing subtitles explicitly in the download UI */ }
    }
  } catch { /* video remains available when subtitles cannot be matched */ }
  // Store metadata, never signed stream URLs, addon credentials or RD keys.
  const savedMeta = { ...meta, subtitleLanguages: subtitles.map((s) => s.lang) };
  const raw = await native.startDownload({ id, url: selected.url, filename: 'video.mp4', title: meta.title, metaJson: JSON.stringify(savedMeta) });
  const saved: ('heb' | 'eng')[] = [];
  for (const sub of subtitles) {
    try { await native.saveDownloadSidecar({ id, name: `${sub.lang}.vtt`, content: sub.content }); saved.push(sub.lang); } catch { /* report only successfully saved tracks */ }
  }
  savedMeta.subtitleLanguages = saved;
  await native.saveDownloadSidecar({ id, name: 'meta.json', content: JSON.stringify(savedMeta) });
  if (meta.poster) await native.cacheDownloadImage({ id, name: 'poster.jpg', url: meta.poster }).catch(() => {});
  return { ...raw, meta, subtitleLanguages: saved };
}

export async function pauseDownload(id: string): Promise<void> { await native.pauseDownload({ id }); }
export async function deleteDownload(id: string): Promise<void> { await native.deleteDownload({ id }); }
/** Android DownloadManager removes partial bytes on pause; restart resolves a fresh URL. */
export function restartDownload(item: DownloadItem): Promise<DownloadItem> { return startDownload(item.meta); }

export async function getDownloadPlayback(item: DownloadItem): Promise<{ url: string; subtitles: { lang: 'heb' | 'eng'; content: string }[] }> {
  const current = (await listDownloads()).find((x) => x.id === item.id);
  if (current?.status !== 'completed') throw new Error('download_incomplete');
  const media = await native.getOfflineMedia({ id: item.id });
  if (!media.exists || !media.streamUrl) throw new Error('download_missing');
  const subtitles: { lang: 'heb' | 'eng'; content: string }[] = [];
  for (const lang of ['heb', 'eng'] as const) {
    if (!current.subtitleLanguages.includes(lang)) continue;
    const sidecar = await native.readDownloadSidecar({ id: item.id, name: `${lang}.vtt` }).catch(() => ({ content: null }));
    if (sidecar.content?.startsWith('WEBVTT')) subtitles.push({ lang, content: sidecar.content });
  }
  return { url: media.streamUrl, subtitles };
}

/** Sequential preparation avoids flooding addons; existing downloads are reused on retry. */
export async function startSeasonDownload(requests: DownloadMeta[], start = startDownload): Promise<{ started: number; failed: number }> {
  let started = 0, failed = 0;
  for (const request of new Map(requests.map(r => [r.videoId, r])).values()) {
    try { await start(request); started++; } catch { failed++; }
  }
  return { started, failed };
}
