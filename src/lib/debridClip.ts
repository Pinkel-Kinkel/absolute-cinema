// A debrid add-on answers a refused request with a short clip instead of the film. Which clip it is shows only in the
// address it redirects to, which a phone's or TV's <video> does not tell: without it "your account is refused" looked
// like "the file is being prepared", and every film waited in silence (the TV, 2027-01-01).
import { CapacitorHttp } from '@capacitor/core';
import { runMode } from '../api/backendClient';
import { withTimeout } from '../api/http';
import { debridClip, type DebridClip } from './streams.ts';

/** Call it only for an address already known to play a short clip (a film would be downloaded whole). */
export async function askDebridClip(url?: string | null): Promise<DebridClip | null> {
  const known = debridClip(url);
  if (known || !url || runMode !== 'native' || !/^https?:/i.test(url)) return known;
  try {
    const r = await withTimeout(CapacitorHttp.request({
      url, method: 'GET', headers: { Range: 'bytes=0-0' }, responseType: 'text', disableRedirects: true, connectTimeout: 5000, readTimeout: 5000,
    }), 6000);
    const to = Object.entries(r.headers || {}).find(([k]) => k.toLowerCase() === 'location')?.[1];
    return debridClip(to ? new URL(String(to), url).href : r.url);
  } catch { return null; }
}
