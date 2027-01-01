// The banner's picture at the size this screen really draws it: a 1280 px picture over a 1920 px (or a sharper) screen is a blur.
/** Widths TMDB serves ('w1920' is not in its list but answers, 2027-01-01); past the last one the original is asked for. */
const WIDTHS = [780, 1280, 1920];
const SLACK = 1.1; // a tenth of enlargement does not show

export function artWidth(cssWidth: number, dpr = 1): string {
  const w = WIDTHS.find((x) => x * SLACK >= cssWidth * Math.min(dpr || 1, 3));
  return w ? `w${w}` : 'original';
}
/** Any TMDB picture address (also through the image proxy) at the width needed; other addresses stay as they are. */
export function artAt(url: string | undefined, cssWidth: number, dpr = 1): string | undefined {
  return url?.replace(/\/t\/p\/(?:w\d+|original)\//, `/t/p/${artWidth(cssWidth, dpr)}/`);
}
/** The picture's share of the window's height (hero.css): it ends above the first row. */
const ART_VH = 0.8;
/** The whole 16:9 picture inside a banner of this size: as wide as the banner, unless the banner is flatter than the picture. */
export function wholeArtWidth(vw: number, vh: number): number {
  return Math.min(vw, (vh * ART_VH * 16) / 9);
}
