/**
 * TV: the pictures of the next rows are decoded while the remote rests. Left to the browser, the ~10 pictures of a row
 * were decoded one after another inside the press that brought it on screen (about 80 ms before anything moved).
 */
const REST_MS = 250;
const ROWS_AHEAD = 3;
const PICTURES = 8;
const done = new WeakMap<HTMLImageElement, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let run = 0;

/** Pure: the rows to prepare, the nearest first; from the banner or the side menu, the first ones. */
export function rowsAhead<R>(rows: readonly R[], current: R | null, count = ROWS_AHEAD): R[] {
  const i = current === null ? -1 : rows.indexOf(current);
  return rows.slice(i + 1, i + 1 + count);
}

async function decodeAhead() {
  const mine = ++run;
  if (document.querySelector('.player')) return;
  const rows = [...document.querySelectorAll('.row')];
  for (const row of rowsAhead(rows, document.activeElement?.closest('.row') || null)) {
    for (const im of [...row.querySelectorAll<HTMLImageElement>('.row-track img')].slice(0, PICTURES)) {
      if (mine !== run) return; // the remote moved: its press comes first
      if (!im.src || done.get(im) === im.src) continue;
      const src = im.src;
      im.loading = 'eager';
      // a picture that is slow to arrive does not hold up the rest
      const ok = im.decode().then(() => { done.set(im, src); }, () => {});
      if (im.complete) await ok;
    }
  }
}

export function startDecodeAhead() {
  const later = () => { run++; clearTimeout(timer); timer = setTimeout(() => void decodeAhead(), REST_MS); };
  window.addEventListener('keydown', later, true);
  // after opening, rows fill in over several seconds
  for (const ms of [2500, 4500, 7000]) setTimeout(() => void decodeAhead(), ms);
}
