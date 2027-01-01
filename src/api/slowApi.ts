/** Lookups at Wikidata can take a minute. The server says "later" instead of keeping the line open: a browser has six
 *  lines to it, and five such lookups left the whole app waiting behind them. An older server (an installed PC app)
 *  still holds the line, so at most two are asked at a time. */
const LINES = 2;
let busy = 0;
const queue: (() => void)[] = [];
async function inLine<T>(run: () => Promise<T>): Promise<T> {
  if (busy >= LINES) await new Promise<void>((r) => queue.push(r));
  else busy++;
  // a freed line is handed straight to the next in the queue, so `busy` stays as it is then
  try { return await run(); } finally { const next = queue.shift(); if (next) next(); else busy--; }
}

export async function slowApi(path: string, call?: (p: string) => Promise<{ json(): Promise<any> }>, pause = 6000): Promise<any> {
  const ask = call || (await import('./backendClient.ts')).api;
  for (let i = 0; ; i++) {
    const j = await inLine(() => ask(path).then((r) => r.json()));
    if (!j?.later) return j;
    if (i >= 20) return { error: 'timeout' };
    await new Promise((r) => setTimeout(r, pause));
  }
}
