// Copies the TMDB / OMDb / MDBList keys from data/state.json into the GitHub Actions secrets the
// Pages build reads (VITE_*), so every device gets them built in. Values are piped, never printed.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const settings = JSON.parse(readFileSync(new URL('../data/state.json', import.meta.url), 'utf8')).settings || {};
const map = { tmdbKey: 'VITE_TMDB_KEY', omdbKey: 'VITE_OMDB_KEY', mdblistKey: 'VITE_MDBLIST_KEY', geminiKey: 'VITE_GEMINI_KEY' };
for (const [k, secret] of Object.entries(map)) {
  if (!settings[k]) { console.log(`${secret}: no key saved, skipped`); continue; }
  execFileSync('gh', ['secret', 'set', secret], { input: settings[k], stdio: ['pipe', 'inherit', 'inherit'] });
  console.log(`${secret}: set`);
}
