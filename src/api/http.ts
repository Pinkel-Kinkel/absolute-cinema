// All outside requests go through the local server (/api/fetch), which avoids CORS
// problems and caches answers.
import { api } from './backendClient';

const memo = new Map<string, Promise<any>>();

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function getJson<T = any>(url: string, opts: { auth?: string; ttl?: number; fresh?: boolean } = {}): Promise<T> {
  const key = url + '|' + (opts.auth || '');
  if (!opts.fresh && memo.has(key)) return memo.get(key)!;
  const p = (async () => {
    const q = `/api/fetch?url=${encodeURIComponent(url)}${opts.ttl ? `&ttl=${opts.ttl}` : ''}`;
    const r = await api(q, { headers: opts.auth ? { 'x-auth': opts.auth } : {} });
    if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status}`);
    return r.json();
  })();
  memo.set(key, p);
  p.catch(() => memo.delete(key));
  if (memo.size > 1500) memo.delete(memo.keys().next().value!);
  return p;
}

export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); }),
  ]);
}
