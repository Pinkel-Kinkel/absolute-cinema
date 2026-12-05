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
