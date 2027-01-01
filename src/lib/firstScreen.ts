// The app is shown once its letters and the first banner's title are there, rather than changing them under the viewer's eyes.
let shown = false;
const waiting = new Set<() => void>();
export function markFirstScreen() { shown = true; waiting.forEach((f) => f()); waiting.clear(); }
export function onFirstScreen(f: () => void): () => void {
  if (shown) { f(); return () => {}; }
  waiting.add(f);
  return () => { waiting.delete(f); };
}

const capped = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, ms))]);

/** The app's own letters, Hebrew and English. They come with the app, so this is a moment; never longer than `ms`. */
export function fontsReady(ms = 2000): Promise<unknown> {
  const f = typeof document !== 'undefined' ? document.fonts : undefined;
  if (!f?.load) return Promise.resolve();
  return capped(Promise.all([f.load('400 16px "Heebo Variable"', 'אבג'), f.load('400 16px "Heebo Variable"', 'abc'), f.load('600 16px "Inter Variable"', 'ABC')]), ms);
}

/** Pictures fetched and ready to draw (a broken one does not hold anything up). */
export function picturesReady(urls: (string | undefined | null)[]): Promise<unknown> {
  return Promise.all(urls.filter((u): u is string => !!u).map((u) => {
    const im = new Image();
    im.src = u;
    return im.decode ? im.decode().catch(() => {}) : Promise.resolve();
  }));
}
