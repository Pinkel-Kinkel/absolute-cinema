// Where /api/* runs:
//  - on the computer: the local server (same core, Node)
//  - in the Android app: the core runs inside the app; requests go out through native HTTP (no CORS)
//  - in the Samsung TV app: the same, with plain fetch (a packaged TV app has no CORS limits)
//  - on iPhone (web app): the core runs in the page; requests go through a small online proxy
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { createBackend, type Resp } from '../core/backend';
import { canAskDirectly } from '../lib/directHosts.ts';
import { isTizenApp, siteFile } from '../lib/tizen.ts';

const native = Capacitor.isNativePlatform();
const tizen = isTizenApp();
const proxy: string | undefined = import.meta.env.VITE_PROXY;
export const runMode: 'server' | 'native' | 'proxy' = native || tizen ? 'native' : proxy ? 'proxy' : 'server';

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function makeResp(status: number, headers: Record<string, string>, bytes: Uint8Array): Resp {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) lower[k.toLowerCase()] = String(v);
  return {
    ok: status >= 200 && status < 300,
    status,
    contentType: lower['content-type'] || '',
    header: (n) => lower[n.toLowerCase()] ?? null,
    bytes: async () => bytes,
    json: async () => JSON.parse(new TextDecoder().decode(bytes)),
  };
}

async function nativeFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, ms = 20000): Promise<Resp> {
  const r = await CapacitorHttp.request({
    url,
    method: init.method || 'GET',
    headers: { 'User-Agent': 'AbsoluteCinema/1.0', ...(init.headers || {}) },
    data: init.body,
    responseType: 'arraybuffer',
    connectTimeout: ms,
    readTimeout: ms,
  });
  const d: any = r.data;
  const bytes = typeof d === 'string' ? b64ToBytes(d)
    : d instanceof ArrayBuffer ? new Uint8Array(d)
    : new TextEncoder().encode(JSON.stringify(d ?? null));
  return makeResp(r.status, r.headers as Record<string, string>, bytes);
}

async function directFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, ms = 20000): Promise<Resp> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { method: init.method || 'GET', headers: init.headers, body: init.body, credentials: 'omit', signal: ctrl.signal });
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    return makeResp(r.status, headers, new Uint8Array(await r.arrayBuffer()));
  } finally {
    clearTimeout(t);
  }
}

/** The Android app: straight from the web view where the service allows it, through native HTTP for the rest. */
async function appFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, ms = 20000): Promise<Resp> {
  if (canAskDirectly(url, init.method)) {
    try {
      return await directFetch(url, init, ms);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') throw e; // no answer in time: native HTTP would only wait again
    }
  }
  return nativeFetch(url, init, ms);
}

async function proxyFetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, ms = 20000): Promise<Resp> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers || {})) h['x-fwd-' + k.toLowerCase()] = v;
    const r = await fetch(`${proxy}?url=${encodeURIComponent(url)}`, { method: init.method || 'GET', headers: h, body: init.body, signal: ctrl.signal });
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => { headers[k] = v; });
    if (headers['x-content-range']) headers['content-range'] = headers['x-content-range'];
    return makeResp(r.status, headers, new Uint8Array(await r.arrayBuffer()));
  } finally {
    clearTimeout(t);
  }
}

let local: ReturnType<typeof createBackend> | null = null;
function localBackend() {
  return (local ??= createBackend({
    fetch: native ? appFetch : tizen ? directFetch : proxyFetch,
    imdbBinUrl: tizen ? siteFile('imdb-ratings.bin') : undefined,
    load: async (name) => { try { return JSON.parse(localStorage.getItem('ac-core-' + name) || 'null'); } catch { return null; } },
    save: (name, value) => { try { localStorage.setItem('ac-core-' + name, JSON.stringify(value)); } catch { /* storage full: cache only */ } },
  }));
}

/** fetch('/api/...') that works in all three places. */
export async function api(path: string, init: { method?: string; headers?: Record<string, string>; body?: string; keepalive?: boolean } = {}): Promise<Response> {
  if (runMode === 'server') return fetch(path, init);
  const u = new URL(path, 'http://app.local');
  const out = await localBackend().handle(u.pathname, u.searchParams, { method: init.method || 'GET', headers: lowerKeys(init.headers), body: init.body });
  if (!out) return new Response('{"error":"not found"}', { status: 404 });
  return new Response(out.body as BodyInit, { status: out.status, headers: { 'Content-Type': out.type } });
}

function lowerKeys(h?: Record<string, string>) {
  const o: Record<string, string> = {};
  for (const [k, v] of Object.entries(h || {})) o[k.toLowerCase()] = v;
  return o;
}
