import type { SVGProps } from 'react';
import type { TKey } from '../../i18n';
import type { Settings } from '../../types';

export type SettingsGroupId =
  | 'account'
  | 'profiles'
  | 'display'
  | 'playback'
  | 'subtitles'
  | 'sources'
  | 'data'
  | 'shortcuts'
  | 'about';

export interface SettingsGroupMeta {
  id: SettingsGroupId;
  titleKey: TKey;
  descKey: TKey;
  phoneBlock: 1 | 2 | 3;
  accent: string;
  aliases?: readonly string[];
}

export const DEFAULT_SETTINGS_GROUP: SettingsGroupId = 'account';

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  {
    id: 'account',
    titleKey: 'secAccount',
    descKey: 'setGrpAccountDesc',
    phoneBlock: 1,
    accent: '#ff5c66',
    aliases: ['stremio', 'secaccount', 'secstremio'],
  },
  {
    id: 'profiles',
    titleKey: 'profiles',
    descKey: 'setGrpProfilesDesc',
    phoneBlock: 1,
    accent: '#4c9aff',
    aliases: ['profile', 'secprofile'],
  },
  {
    id: 'display',
    titleKey: 'setGrpDisplay',
    descKey: 'setGrpDisplayDesc',
    phoneBlock: 2,
    accent: '#ffb347',
    aliases: ['home', 'language', 'brand', 'sechome', 'seclanguage', 'secbrand'],
  },
  {
    id: 'playback',
    titleKey: 'secPlayback',
    descKey: 'setGrpPlaybackDesc',
    phoneBlock: 2,
    accent: '#3ddc84',
    aliases: ['secplayback', 'torrent'],
  },
  {
    id: 'subtitles',
    titleKey: 'secSubtitles',
    descKey: 'setGrpSubtitlesDesc',
    phoneBlock: 2,
    accent: '#9d7bff',
    aliases: ['secsubtitles', 'subs'],
  },
  {
    id: 'sources',
    titleKey: 'setGrpSources',
    descKey: 'setGrpSourcesDesc',
    phoneBlock: 2,
    accent: '#2ec4b6',
    aliases: ['addons', 'services', 'secaddons', 'secservices', 'rd', 'realdebrid'],
  },
  {
    id: 'data',
    titleKey: 'setGrpData',
    descKey: 'setGrpDataDesc',
    phoneBlock: 3,
    accent: '#f2994a',
    aliases: ['import', 'secimport', 'secdata', 'backup'],
  },
  {
    id: 'shortcuts',
    titleKey: 'setGrpShortcuts',
    descKey: 'setGrpShortcutsDesc',
    phoneBlock: 3,
    accent: '#7c8aa6',
    aliases: ['secshortcuts', 'keys'],
  },
  {
    id: 'about',
    titleKey: 'secAbout',
    descKey: 'setGrpAboutDesc',
    phoneBlock: 3,
    accent: '#6c7790',
    aliases: ['secabout', 'updates'],
  },
];

const GROUP_LOOKUP = new Map<string, SettingsGroupId>();
for (const g of SETTINGS_GROUPS) {
  GROUP_LOOKUP.set(g.id, g.id);
  for (const alias of g.aliases || []) GROUP_LOOKUP.set(alias.toLowerCase(), g.id);
}

/** Resolves a URL slug (or legacy section name) to a valid SettingsGroupId, or null if blank/unknown. */
export function resolveSettingsGroup(raw?: string | null): SettingsGroupId | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  return GROUP_LOOKUP.get(norm) ?? null;
}

/**
 * Picks the displayed group for the current viewport:
 * - On phone (<=760px): null when no group is in the URL (shows the iOS-style category index).
 * - On PC and TV: always shows a group, defaulting to 'account'.
 */
export function getActiveSettingsGroup(
  raw: string | undefined | null,
  isPhone: boolean,
): SettingsGroupId | null {
  const resolved = resolveSettingsGroup(raw);
  if (resolved) return resolved;
  return isPhone ? null : DEFAULT_SETTINGS_GROUP;
}

/**
 * Effective state of 'חיפוש מקורות נוסף' (`settings.extraSources`).
 * ON by default for everyone (public sources, no keys), unless the user turned it off.
 */
export function isExtraSourcesEnabled(s: Pick<Settings, 'extraSources' | 'rdKey'>): boolean {
  if (typeof s.extraSources === 'boolean') return s.extraSources;
  return true; // on for everyone by default (public sources, no keys)
}

/** Floating-point-safe slider step clamped to [min, max]. */
export function stepSliderValue(
  current: number,
  deltaSteps: number,
  min: number,
  max: number,
  step: number,
): number {
  const raw = current + deltaSteps * step;
  const clamped = Math.max(min, Math.min(max, raw));
  const decimals = (String(step).split('.')[1] || '').length;
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

export type SettingsBackAction = 'close-modal' | 'focus-sidebar' | 'phone-index' | 'leave';

/** Decides what Back / Escape / Backspace should do inside Settings. */
export function resolveBackAction(ctx: {
  modalOpen: boolean;
  isTv: boolean;
  isPhone: boolean;
  inContent: boolean;
  hasGroup: boolean;
}): SettingsBackAction {
  if (ctx.modalOpen) return 'close-modal';
  if (ctx.isTv && ctx.inContent) return 'focus-sidebar';
  if (ctx.isPhone && ctx.hasGroup) return 'phone-index';
  return 'leave';
}

export function isBackKey(key: string): boolean {
  return key === 'Escape' || key === 'Backspace' || key === 'GoBack' || key === 'BrowserBack';
}

export function isTextInputElement(
  el: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined,
): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file'].includes(t);
  }
  return false;
}

type P = SVGProps<SVGSVGElement>;
const svgBase = (p: P) => ({
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  ...p,
});

export function GroupIcon({ id, ...p }: { id: SettingsGroupId } & P) {
  switch (id) {
    case 'account':
      return (
        <svg {...svgBase(p)}>
          <path d="M17.5 19H7a4.5 4.5 0 0 1-.4-8.98A6 6 0 0 1 18.2 8.2 4 4 0 0 1 17.5 19Z" />
        </svg>
      );
    case 'profiles':
      return (
        <svg {...svgBase(p)}>
          <circle cx="9.5" cy="8.5" r="3.5" />
          <path d="M3 19.5c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5" />
          <circle cx="17.5" cy="9.5" r="2.3" />
          <path d="M18.2 14.2c1.8.6 3.1 2 3.3 4.3" />
        </svg>
      );
    case 'display':
      return (
        <svg {...svgBase(p)}>
          <rect x="3" y="4" width="18" height="12.5" rx="2.4" />
          <path d="M8.5 20h7M12 16.5V20" />
          <path d="M7.5 10.5h3.5M14 8.5l2.5 2-2.5 2" />
        </svg>
      );
    case 'playback':
      return (
        <svg {...svgBase(p)}>
          <circle cx="12" cy="12" r="9.2" />
          <path d="M10 8.5 16 12l-6 3.5V8.5Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'subtitles':
      return (
        <svg {...svgBase(p)}>
          <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
          <path d="M7 12h3M13 12h4M7 15.5h6M15 15.5h2" />
        </svg>
      );
    case 'sources':
      return (
        <svg {...svgBase(p)}>
          <path d="M10 4a2 2 0 1 1 4 0v1h4a1 1 0 0 1 1 1v4h1a2 2 0 1 1 0 4h-1v4a1 1 0 0 1-1 1h-4v-1a2 2 0 1 0-4 0v1H6a1 1 0 0 1-1-1v-4h1a2 2 0 1 0 0-4H5V6a1 1 0 0 1 1-1h4Z" />
        </svg>
      );
    case 'data':
      return (
        <svg {...svgBase(p)}>
          <ellipse cx="12" cy="5.5" rx="7.5" ry="3" />
          <path d="M4.5 5.5v6.5c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V5.5" />
          <path d="M4.5 12v6.5c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V12" />
        </svg>
      );
    case 'shortcuts':
      return (
        <svg {...svgBase(p)}>
          <rect x="2.5" y="5.5" width="19" height="13" rx="2.5" />
          <path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17.5 9.5h.01M6.5 12.5h.01M10 12.5h.01M13.5 12.5h.01M17.5 12.5h.01M8 15.5h8" />
        </svg>
      );
    case 'about':
      return (
        <svg {...svgBase(p)}>
          <circle cx="12" cy="12" r="9.2" />
          <path d="M12 16.2v-4.7M12 7.8v.1" />
        </svg>
      );
  }
}
