/**
 * A local hit with few ratings (a Turkish or Chinese series trending on a few dozen votes) is not something
 * people abroad watch: kept out of the general rows and recommendations. English and Hebrew titles stay,
 * and Japanese animation (new anime seasons start with few votes).
 */
export function isNicheLocal(r: { original_language?: string; vote_count?: number; genre_ids?: number[]; name?: string; first_air_date?: string }): boolean {
  const lang = r.original_language;
  if (!lang || lang === 'en' || lang === 'he') return false;
  if (lang === 'ja' && (r.genre_ids || []).includes(16)) return false;
  const series = r.name !== undefined || r.first_air_date !== undefined;
  return Number(r.vote_count || 0) < (series ? 150 : 200);
}
