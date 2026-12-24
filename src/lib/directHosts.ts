const DIRECT_HOSTS = new Set(['api.themoviedb.org', 'v3-cinemeta.strem.io', 'api.tvmaze.com']);

/**
 * Android app: these services answer web pages directly (they allow any origin) and mark how long an answer stays
 * good. Asked through the web view, a request does not hold the screen the way a call into native code does, and the
 * answer is kept on the device: the TV used to ask for the same ~60 film details again on every start.
 */
export function canAskDirectly(url: string, method = 'GET'): boolean {
  if (method !== 'GET') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && DIRECT_HOSTS.has(u.hostname);
  } catch { return false; }
}
