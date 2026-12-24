/** TV rows draw only the posters on screen plus a few ahead of the remote; the rest join as the remote gets near. */
export const TV_ROW_FIRST = 10;
export const TV_ROW_AHEAD = 8;

/** How many posters a row draws once the remote is on number `focused` (never fewer than it already draws). */
export function tvRowLimit(current: number, focused: number, total: number): number {
  return Math.min(Math.max(total, 0), Math.max(current, TV_ROW_FIRST, focused < 0 ? 0 : focused + 1 + TV_ROW_AHEAD));
}

/** A held arrow key: skip repeats that queued up behind a slow frame or come faster than the screen can follow. */
export const TV_REPEAT_MS = 90;
export function skipRepeat(opts: { repeat: boolean; now: number; stamp: number; lastMoveAt: number }): boolean {
  if (!opts.repeat) return false;
  return opts.now - opts.lastMoveAt < TV_REPEAT_MS || opts.now - opts.stamp > 150;
}

/** A picture no larger than it is drawn (a TV decodes slowly): the image proxy resizes it. Other addresses stay as they are. */
export const TV_POSTER_PX = 230;
export const TV_WIDE_PX = 430;
export function tvSized(url: string | undefined, width: number): string | undefined {
  if (!url || !url.startsWith('https://wsrv.nl/?url=') || /[?&]w=/.test(url) || /\.svg(?:$|[?&])/i.test(url)) return url;
  return `${url}&w=${width}`;
}

/** A title logo for Android's own views, which cannot draw SVG: the image proxy hands over a PNG. */
export function tvLogo(url: string | undefined, width: number): string | undefined {
  if (!url) return undefined;
  if (!/\.svg(?:$|[?&])/i.test(url)) return tvSized(url, width);
  const bare = url.replace(/^https:\/\/wsrv\.nl\/\?url=/, '').replace(/^https?:\/\//, '').replace(/&.*$/, '');
  return `https://wsrv.nl/?url=${bare}&w=${width}&output=png`;
}
