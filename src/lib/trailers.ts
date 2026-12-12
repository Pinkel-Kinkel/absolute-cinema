interface TmdbVideo { site?: string; type?: string; key?: string; iso_639_1?: string; official?: boolean }

/**
 * YouTube keys, best first. With `extras` (a season's own videos), its openings/clips/featurettes come
 * after its trailers, so a season never falls back to the show's season-1 trailer.
 */
export function rankTrailerVideos(results: TmdbVideo[] | undefined, lang: string, extras = false): string[] {
  const rankLang = (v: TmdbVideo) => v.iso_639_1 === lang ? 0 : v.iso_639_1 === 'en' ? 1 : 2;
  const main = rankVideos(results, (t) => t === 'Trailer' || t === 'Teaser', rankLang);
  if (!extras) return main;
  return [...new Set([...main, ...rankVideos(results, (t) => t === 'Opening Credits' || t === 'Clip' || t === 'Featurette', rankLang)])];
}

function rankVideos(results: TmdbVideo[] | undefined, ok: (type?: string) => boolean, rankLang: (v: TmdbVideo) => number): string[] {
  return [...new Set((results || [])
    .filter(v => v.site === 'YouTube' && ok(v.type) && v.key)
    .sort((a, b) => rankLang(a) - rankLang(b)
      || Number(a.type !== 'Trailer') - Number(b.type !== 'Trailer')
      || Number(!a.official) - Number(!b.official))
    .map(v => v.key!))];
}

export function trailerKeys(values: string[]): string[] {
  return [...new Set(values.map(value => {
    if (/^[\w-]{11}$/.test(value)) return value;
    try {
      const url = new URL(value);
      if (url.hostname === 'youtu.be') return url.pathname.slice(1);
      if (/(^|\.)youtube(?:-nocookie)?\.com$/.test(url.hostname)) {
        return url.searchParams.get('v') || /^\/(?:embed|shorts)\/([\w-]+)/.exec(url.pathname)?.[1] || '';
      }
    } catch { /* Not a YouTube URL. */ }
    return '';
  }).filter(key => /^[\w-]{11}$/.test(key)))];
}

export function shouldSkipTrailer(error: number): boolean {
  return [2, 5, 100, 101, 150].includes(error);
}

/**
 * Deterministic trailer key list for the Detail page.
 * Never optimistically reports a trailer while `seasonTrailers` is still `undefined` (prevents a
 * ghost Trailer button appearing on one load and vanishing on the next).
 */
export function resolveDetailTrailerKeys(opts: {
  spinTrailers?: string[];
  metaTrailers?: string[];
  seasonTrailers?: string[];
  fallbackTrailers?: string[];
  isSpin: boolean;
  laterSeason: boolean;
  failed: boolean;
}): string[] {
  if (opts.failed) return [];
  if (opts.isSpin) {
    return trailerKeys([...(opts.spinTrailers || []), ...(opts.metaTrailers || []), ...(opts.fallbackTrailers || [])]);
  }
  if (opts.laterSeason) {
    return trailerKeys(opts.seasonTrailers || []);
  }
  return trailerKeys([
    ...(opts.seasonTrailers || []),
    ...(opts.metaTrailers || []),
    ...(opts.fallbackTrailers || []),
  ]);
}

export type TrailerRemoteAction = 'close' | 'toggle-play' | 'play' | 'pause' | 'seek-back' | 'seek-fwd' | 'show-hud' | null;

/** Build YouTube playerVars: clean chromeless remote-driven playback on TV, standard embed controls on phone/desktop. */
export function buildTrailerPlayerVars(lang: string, isTv: boolean, origin = ''): Record<string, string | number> {
  const base: Record<string, string | number> = {
    autoplay: 1,
    rel: 0,
    playsinline: 1,
    hl: lang,
    cc_lang_pref: lang,
  };
  if (/^https?:\/\//i.test(origin)) base.origin = origin;
  if (isTv) {
    base.controls = 0;
    base.disablekb = 1;
    base.fs = 0;
    base.iv_load_policy = 3;
    base.modestbranding = 1;
  }
  return base;
}

/** Return `prev` unchanged when time values are identical or non-finite, avoiding idle re-renders. */
export function nextTrailerTimeState(
  prev: { cur: number; dur: number },
  cur: number,
  dur: number,
): { cur: number; dur: number } {
  if (!Number.isFinite(cur) || !Number.isFinite(dur)) return prev;
  if (prev.cur === cur && prev.dur === dur) return prev;
  return { cur, dur };
}

/** Map TV remote keys to trailer player actions. */
export function resolveTrailerRemoteAction(key: string): TrailerRemoteAction {
  if (key === 'Escape' || key === 'GoBack' || key === 'BrowserBack') return 'close';
  if (key === 'Enter' || key === ' ' || key === 'Select' || key === 'MediaPlayPause') return 'toggle-play';
  if (key === 'MediaPlay') return 'play';
  if (key === 'MediaPause') return 'pause';
  if (key === 'ArrowLeft' || key === 'MediaRewind') return 'seek-back';
  if (key === 'ArrowRight' || key === 'MediaFastForward') return 'seek-fwd';
  if (key === 'ArrowUp' || key === 'ArrowDown') return 'show-hud';
  return null;
}
