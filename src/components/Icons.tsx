import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, ...p });

export const IconPlay = (p: P) => <svg {...base(p)} fill="currentColor" stroke="none"><path d="M7 4.5v15a1 1 0 0 0 1.52.85l12.2-7.5a1 1 0 0 0 0-1.7L8.52 3.65A1 1 0 0 0 7 4.5Z" /></svg>;
export const IconPause = (p: P) => <svg {...base(p)} fill="currentColor" stroke="none"><rect x="6" y="4" width="4.2" height="16" rx="1.2" /><rect x="13.8" y="4" width="4.2" height="16" rx="1.2" /></svg>;
export const IconInfo = (p: P) => <svg {...base(p)}><circle cx="12" cy="12" r="9.5" /><path d="M12 16.5v-5M12 7.6v.1" /></svg>;
export const IconPlus = (p: P) => <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>;
export const IconCheck = (p: P) => <svg {...base(p)} strokeWidth={2.6}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
export const IconSearch = (p: P) => <svg {...base(p)}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></svg>;
export const IconGear = (p: P) => <svg {...base(p)}><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.54V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.54 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.54-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.54-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.54V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.54 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.54 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.54 1Z" /></svg>;
export const IconBack = (p: P) => <svg {...base(p)}><path d="M15 18l-6-6 6-6" /></svg>;
export const IconFwd = (p: P) => <svg {...base(p)}><path d="M9 18l6-6-6-6" /></svg>;
export const IconX = (p: P) => <svg {...base(p)}><path d="M18 6 6 18M6 6l12 12" /></svg>;
export const IconThumbUp = (p: P) => <svg {...base(p)}><path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3Zm0 0 4-7.5a2.2 2.2 0 0 1 2.9 2.6L13 10h6.1a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 17.7 21H7" /></svg>;
export const IconThumbDown = (p: P) => <svg {...base(p)}><path d="M17 14V3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3Zm0 0-4 7.5a2.2 2.2 0 0 1-2.9-2.6L11 14H4.9a2 2 0 0 1-2-2.4l1.4-7A2 2 0 0 1 6.3 3H17" /></svg>;
export const IconLove = (p: P) => <svg {...base(p)} viewBox="0 0 28 24"><path d="M6 11v10H3.5a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1H6Zm0 0 3.6-7a2 2 0 0 1 2.7 2.4L11.4 11h5.5a1.8 1.8 0 0 1 1.8 2.2l-1.3 6.3a1.8 1.8 0 0 1-1.8 1.5H6" /><path d="M14.5 6.5 16.4 3a2 2 0 0 1 2.7 2.4l-.9 3.6h5.5a1.8 1.8 0 0 1 1.8 2.2l-1.3 6.3a1.8 1.8 0 0 1-1.8 1.5h-2.6" /></svg>;
export const IconFilm = (p: P) => <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" /></svg>;
export const IconTv = (p: P) => <svg {...base(p)}><rect x="2.5" y="6" width="19" height="13" rx="2.5" /><path d="m8 2.5 4 3.5 4-3.5" /></svg>;
export const IconHome = (p: P) => <svg {...base(p)}><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1Z" /></svg>;
export const IconSpark = (p: P) => <svg {...base(p)}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" /><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8Z" /></svg>;
export const IconEye = ({ seen, ...p }: P & { seen?: boolean }) => <svg {...base(p)}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" fill={seen ? 'currentColor' : 'none'} /></svg>;
export const IconStack = (p: P) => <svg {...base(p)}><rect x="3" y="7" width="13" height="14" rx="2" /><path d="M7 3h11a3 3 0 0 1 3 3v11" /></svg>;
export const IconBookmark = (p: P) => <svg {...base(p)}><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1Z" /></svg>;
export const IconCalendar = (p: P) => <svg {...base(p)}><rect x="3" y="4.5" width="18" height="16.5" rx="2.5" /><path d="M3 9.5h18M8 2.5v4M16 2.5v4" /></svg>;
export const IconVolume = (p: P) => <svg {...base(p)}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /></svg>;
export const IconMute = (p: P) => <svg {...base(p)}><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" /><path d="m16.5 9.5 5 5M21.5 9.5l-5 5" /></svg>;
export const IconFull = (p: P) => <svg {...base(p)}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>;
export const IconExitFull = (p: P) => <svg {...base(p)}><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>;
export const IconSubs = (p: P) => <svg {...base(p)}><rect x="2.5" y="4.5" width="19" height="15" rx="3" /><path d="M7 12h3M13 12h4M7 15.5h6M15 15.5h2" /></svg>;
export const IconAudio = (p: P) => <svg {...base(p)}><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="13.5" width="3.5" height="6.5" rx="1.5" /><rect x="17.5" y="13.5" width="3.5" height="6.5" rx="1.5" /></svg>;
export const IconHD = (p: P) => <svg {...base(p)}><rect x="2.5" y="5" width="19" height="14" rx="3" /><path d="M7 9v6M7 12h3.5M10.5 9v6M14 9v6h1.5a3 3 0 0 0 0-6Z" /></svg>;
export const IconRewind = (p: P) => <svg {...base(p)}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><text x="12" y="15.5" fontSize="7.5" fontWeight="800" textAnchor="middle" fill="currentColor" stroke="none">10</text></svg>;
export const IconForward = (p: P) => <svg {...base(p)}><path d="M21 12a9 9 0 1 1-3-6.7L21 8" /><path d="M21 3v5h-5" /><text x="12" y="15.5" fontSize="7.5" fontWeight="800" textAnchor="middle" fill="currentColor" stroke="none">10</text></svg>;
export const IconNext = (p: P) => <svg {...base(p)} fill="currentColor" stroke="none"><path d="M5 5.5v13a1 1 0 0 0 1.55.83L16 13v5.5a1 1 0 0 0 2 0v-13a1 1 0 0 0-2 0V11L6.55 4.67A1 1 0 0 0 5 5.5Z" /></svg>;
export const IconSpeed = (p: P) => <svg {...base(p)}><path d="M12 13.5 16 9" /><path d="M3.5 17a9 9 0 1 1 17 0" /></svg>;
export const IconMore = (p: P) => <svg {...base(p)} fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
export const IconList = (p: P) => <svg {...base(p)}><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></svg>;
export const IconAlert = (p: P) => <svg {...base(p)}><path d="M12 3 2 20h20Z" /><path d="M12 10v4.5M12 17.5v.1" /></svg>;
export const IconPuzzle = (p: P) => <svg {...base(p)}><path d="M10 4a2 2 0 1 1 4 0v1h4a1 1 0 0 1 1 1v4h1a2 2 0 1 1 0 4h-1v4a1 1 0 0 1-1 1h-4v-1a2 2 0 1 0-4 0v1H6a1 1 0 0 1-1-1v-4h1a2 2 0 1 0 0-4H5V6a1 1 0 0 1 1-1h4Z" /></svg>;
export const IconTrash = (p: P) => <svg {...base(p)}><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" /></svg>;

export function TomatoIcon({ fresh }: { fresh: boolean }) {
  return fresh ? (
    <svg className="tomato" viewBox="0 0 24 24"><circle cx="12" cy="13.5" r="8.5" fill="#fa320a" /><path d="M12 5c-1.5-2-4-2-5-1.5 1.5.3 2.6 1 3.2 2.2-1.8-.4-3.4.2-4.2 1.3 2-.3 3.6.2 4.6 1 .4-1 1-1.6 1.4-2 .4.4 1 1 1.4 2 1-.8 2.6-1.3 4.6-1-.8-1.1-2.4-1.7-4.2-1.3.6-1.2 1.7-1.9 3.2-2.2-1-.5-3.5-.5-5 1.5Z" fill="#00912d" /></svg>
  ) : (
    <svg className="tomato" viewBox="0 0 24 24"><path d="M4 9c2-1 4 1 6 0s2-4 5-3 2 4 4 5-1 5-3 6-3 3-6 3-5-2-6-4 1-3 0-4-2-2 0-3Z" fill="#0fc755" /></svg>
  );
}
/** Anime: a cherry blossom (five notched petals), not a generic sparkle. */
export const IconAnime = (p: P) => (
  <svg {...base(p)} strokeWidth={1.7}>
    {[0, 72, 144, 216, 288].map((a) => (
      <path key={a} transform={`rotate(${a} 12 12)`} d="M12 10.2C9.9 8.6 9.5 5.4 10.9 3.2L12 4.5l1.1-1.3c1.4 2.2 1 5.4-1.1 7Z" />
    ))}
    <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
  </svg>
);
