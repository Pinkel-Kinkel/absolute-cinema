// A person's films and series: TMDB when a key exists (localized), otherwise Wikidata through the local server.
import { getState } from '../store';
import { getJson } from './http';
import { fromTmdb, img } from './tmdb';
import type { Item } from '../types';
import { api } from './backendClient';

export interface PersonInfo { name: string; otherName?: string; photo?: string; description?: string }
export type Role = 'cast' | 'director';
export interface Credit { item: Item; roles: Role[] }

export async function getPerson(name: string): Promise<{ person: PersonInfo | null; credits: Credit[] }> {
  const { tmdbKey, lang } = getState().settings;
  if (tmdbKey) {
    try { return await fromTmdbPerson(tmdbKey, lang, name); } catch { /* fall back to Wikidata */ }
  }
  const j = await api(`/api/person?name=${encodeURIComponent(name)}`).then((r) => r.json());
  if (!j.person) return { person: null, credits: [] };
  const he = lang === 'he';
  const person: PersonInfo = {
    name: (he && j.person.he) || j.person.en,
    otherName: he && j.person.he && j.person.he !== j.person.en ? j.person.en : undefined,
    photo: j.person.photo || undefined,
    description: j.person.description || undefined,
  };
  const credits: Credit[] = (j.credits || []).map((c: any) => ({
    roles: c.roles,
    item: {
      id: c.imdb,
      imdbId: c.imdb,
      type: c.type,
      name: (he && c.he) || c.en || c.he || c.imdb,
      originalName: he && c.he && c.en && c.en !== c.he ? c.en : undefined,
      year: c.year || undefined,
      poster: `https://images.metahub.space/poster/medium/${c.imdb}/img`,
      heArticle: c.article ? c.article.replace(/ /g, '_') : null,
    } as Item,
  }));
  return { person, credits };
}

async function fromTmdbPerson(key: string, lang: 'he' | 'en', name: string) {
  const bearer = key.startsWith('eyJ');
  const q = (path: string, params: Record<string, string>) => {
    const qs = new URLSearchParams(params);
    if (!bearer) qs.set('api_key', key);
    return getJson(`https://api.themoviedb.org/3${path}?${qs}`, { auth: bearer ? `Bearer ${key}` : undefined });
  };
  const language = lang === 'he' ? 'he-IL' : 'en-US';
  const s = await q('/search/person', { query: name, language });
  const p = s.results?.[0];
  if (!p) throw new Error('not found');
  const [d, c] = await Promise.all([q(`/person/${p.id}`, { language }), q(`/person/${p.id}/combined_credits`, { language })]);
  const map = new Map<string, Credit>();
  const add = (r: any, role: Role) => {
    if (r.media_type !== 'movie' && r.media_type !== 'tv') return;
    if (!r.poster_path) return;
    if (r.media_type === 'tv' && role === 'cast' && (r.genre_ids || []).some((g: number) => g === 10767 || g === 10763)) return; // talk shows, news
    const item = fromTmdb(r, r.media_type === 'tv' ? 'series' : 'movie');
    const cur = map.get(item.id);
    if (cur) { if (!cur.roles.includes(role)) cur.roles.push(role); } else map.set(item.id, { item, roles: [role] });
  };
  (c.cast || []).forEach((r: any) => add(r, 'cast'));
  (c.crew || []).filter((r: any) => r.job === 'Director' || r.job === 'Creator').forEach((r: any) => add(r, 'director'));
  const credits = [...map.values()].sort((a, b) => (b.item.year || '0').localeCompare(a.item.year || '0'));
  return {
    person: { name: d.name || p.name, photo: img(d.profile_path, 'w342'), description: (d.biography || '').split('\n')[0] || undefined } as PersonInfo,
    credits,
  };
}
