// Fills the "did you mean" index in the background with a few thousand well-known titles.
import { cinemetaCatalog } from './api/cinemeta';
import { fetchRow } from './api/meta';
import { addToSearchIndex, getState } from './store';
import type { Kind } from './types';

let done = '';

export async function warmSearchIndex() {
  const key = getState().settings.lang + '|' + (getState().settings.tmdbKey ? 1 : 0);
  if (done === key) return;
  done = key;
  const jobs: (() => Promise<unknown>)[] = [];
  for (const type of ['movie', 'series'] as Kind[]) {
    for (const cat of ['top', 'imdbRating'] as const) {
      for (let skip = 0; skip <= 400; skip += 50) {
        jobs.push(() => cinemetaCatalog(type, cat, { skip }).then(addToSearchIndex));
      }
    }
    // localized names (Hebrew) for the popular ones
    jobs.push(() => fetchRow({ kind: 'trending', type }));
    jobs.push(() => fetchRow({ kind: 'top', type }));
    jobs.push(() => fetchRow({ kind: 'popular', type }));
    jobs.push(() => fetchRow({ kind: 'anime', type }));
  }
  // a few at a time, so browsing stays fast
  for (let i = 0; i < jobs.length; i += 3) {
    await Promise.all(jobs.slice(i, i + 3).map((j) => j().catch(() => {})));
  }
}
