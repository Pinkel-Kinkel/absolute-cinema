// Torrents the user opened: where each video stopped, and a link or file waiting to be opened
// (pasted or dropped anywhere in the app).
export interface TorrentSource { magnet?: string; torrentB64?: string }
export interface TorrentProgress { id: string; file: number; name: string; position: number; duration: number; at: number; source?: TorrentSource }

const KEY = 'marquee-torrent-progress';

export function allProgress(): TorrentProgress[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}

export function getProgress(id: string, file: number) {
  return allProgress().find((p) => p.id === id && p.file === file);
}

export function saveProgress(p: Omit<TorrentProgress, 'source'>) {
  const list = allProgress();
  const old = list.find((x) => x.id === p.id && x.file === p.file);
  const source = old?.source || sourceOf(p.id);
  const next = [{ ...p, source }, ...list.filter((x) => !(x.id === p.id && x.file === p.file))].slice(0, 30);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* full */ }
}

export function removeProgress(id: string, file: number) {
  try { localStorage.setItem(KEY, JSON.stringify(allProgress().filter((x) => !(x.id === id && x.file === file)))); } catch { /* */ }
}

// the link / file each torrent came from, so it can be opened again later (the engine forgets after a restart)
const SRC_KEY = 'marquee-torrent-sources';
export function rememberSource(id: string, s: TorrentSource) {
  try {
    const m = JSON.parse(localStorage.getItem(SRC_KEY) || '{}');
    m[id] = s;
    const keys = Object.keys(m);
    if (keys.length > 40) delete m[keys[0]];
    localStorage.setItem(SRC_KEY, JSON.stringify(m));
  } catch { /* */ }
}
export function sourceOf(id: string): TorrentSource | undefined {
  try { return JSON.parse(localStorage.getItem(SRC_KEY) || '{}')[id]; } catch { return undefined; }
}

/** Opens a magnet link or .torrent bytes on the engine; returns its id and files. */
export async function openTorrent(src: TorrentSource) {
  const r = await fetch('./api/torrent/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(src) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'failed');
  rememberSource(j.id, src);
  return j as { id: string; name: string; size: number; files: { i: number; name: string; path: string; size: number; video: boolean; browser: boolean }[] };
}

// a link or file handed over from anywhere in the app
let pending: TorrentSource | null = null;
export function setPending(s: TorrentSource) { pending = s; }
export function takePending() { const p = pending; pending = null; return p; }

export async function fileToB64(f: File) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
