import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useT, type TKey } from '../i18n';
import { useStore } from '../store';
import { navigate } from '../router';
import { isTV } from '../lib/tvnav';
import { Avatar } from './Profiles';
import { IconCalendar, IconGear, IconHome, IconSearch, IconX } from './Icons';

export const PHONE_MAX_WIDTH = 760;
export const FOCUS_SEARCH_EVENT = 'marquee-focus-search';

export const PHONE_CATEGORIES = [
  { href: '/movies', key: 'movies' },
  { href: '/series', key: 'series' },
  { href: '/anime', key: 'anime' },
  { href: '/list', key: 'myList' },
  { href: '/search', key: 'discoverTab' },
] as const;

export type MobileTabId = 'home' | 'search' | 'diary' | 'settings';

export function isCategoryChipsRoute(path: string): boolean {
  return (
    path === '/' ||
    path === '/movies' ||
    path.startsWith('/movies/') ||
    path === '/series' ||
    path.startsWith('/series/') ||
    path === '/anime' ||
    path.startsWith('/anime/') ||
    path === '/list' ||
    path.startsWith('/list/')
  );
}

export function isPrimaryPhoneRoute(path: string): boolean {
  return (
    isCategoryChipsRoute(path) ||
    path === '/search' ||
    path.startsWith('/search/') ||
    path === '/diary' ||
    path.startsWith('/diary/') ||
    path === '/settings' ||
    path.startsWith('/settings/')
  );
}

export function phoneRouteTitleKey(path: string): TKey | null {
  if (path === '/') return 'home';
  if (path === '/movies' || path.startsWith('/movies/')) return 'movies';
  if (path === '/series' || path.startsWith('/series/')) return 'series';
  if (path === '/anime' || path.startsWith('/anime/')) return 'anime';
  if (path === '/list' || path.startsWith('/list/')) return 'myList';
  if (path === '/diary' || path.startsWith('/diary/')) return 'diary';
  if (path === '/search' || path.startsWith('/search/')) return 'search';
  if (path === '/settings' || path.startsWith('/settings/')) return 'settings';
  if (path === '/torrent' || path.startsWith('/torrent/')) return 'torrentPlayer';
  if (path === '/pair' || path.startsWith('/pair/')) return 'accountLinkDevice';
  return null;
}

export function activeMobileTab(path: string): MobileTabId | null {
  if (isCategoryChipsRoute(path)) return 'home';
  if (path === '/search' || path.startsWith('/search/')) return 'search';
  if (path === '/diary' || path.startsWith('/diary/')) return 'diary';
  if (
    path === '/settings' ||
    path.startsWith('/settings/') ||
    path === '/profiles' ||
    path.startsWith('/profiles/') ||
    path === '/pair' ||
    path.startsWith('/pair/')
  ) {
    return 'settings';
  }
  return null;
}

function detectPhoneViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (document.documentElement.classList.contains('tv') || isTV()) return false;
  return window.matchMedia(`(max-width: ${PHONE_MAX_WIDTH}px)`).matches;
}

/** Reactive phone-width check (<= 760px, never active on Android TV or desktop). */
export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState<boolean>(detectPhoneViewport);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(`(max-width: ${PHONE_MAX_WIDTH}px)`);
    const update = () => setPhone(mql.matches && !document.documentElement.classList.contains('tv') && !isTV());
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);
  return phone;
}

/** Absolute Cinema brand icon mark (matches public/favicon.svg) for the phone top bar. */
/** The app mark; `bare` draws only the A (no tile, rim or film holes), for the phone top bar. */
export function BrandMarkSvg({ className, bare }: { className?: string; bare?: boolean }) {
  return (
    <svg className={className} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id="ac-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#171521" />
          <stop offset="100%" stopColor="#09090e" />
        </linearGradient>
        <linearGradient id="ac-mark-rim" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffb88c" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#ff3b3b" stopOpacity="0.1" />
        </linearGradient>
        <linearGradient id="ac-mark-a" x1="18" y1="16" x2="82" y2="84" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff3b3b" />
          <stop offset="52%" stopColor="#ff6b26" />
          <stop offset="100%" stopColor="#ff9f1c" />
        </linearGradient>
        <linearGradient id="ac-mark-play" x1="42" y1="58" x2="62" y2="76" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ff5a2b" />
          <stop offset="100%" stopColor="#ffb32c" />
        </linearGradient>
      </defs>
      {bare ? null : (
        <>
          <rect width="100" height="100" rx="22" fill="url(#ac-mark-bg)" />
          <rect x="1.5" y="1.5" width="97" height="97" rx="20.5" fill="none" stroke="url(#ac-mark-rim)" strokeWidth="2" />
          <g fill="url(#ac-mark-a)" fillOpacity="0.32">
            <rect x="9" y="29.3" width="4.4" height="7.4" rx="1.6" />
            <rect x="9" y="46.3" width="4.4" height="7.4" rx="1.6" />
            <rect x="9" y="63.3" width="4.4" height="7.4" rx="1.6" />
            <rect x="86.6" y="29.3" width="4.4" height="7.4" rx="1.6" />
            <rect x="86.6" y="46.3" width="4.4" height="7.4" rx="1.6" />
            <rect x="86.6" y="63.3" width="4.4" height="7.4" rx="1.6" />
          </g>
        </>
      )}
      <polygon
        points="44.8,17.5 55.2,17.5 81.3,81.5 72.0,81.5 50.0,28.0 28.0,81.5 18.7,81.5"
        fill="url(#ac-mark-a)"
        stroke="url(#ac-mark-a)"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <polygon
        points="45.5,62.5 58.8,70.0 45.5,77.5"
        fill="url(#ac-mark-play)"
        stroke="url(#ac-mark-play)"
        strokeWidth="4.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Horizontally scrollable category chip strip directly under the phone top bar. */
export function MobileCategoryChips({ path }: { path: string }) {
  const t = useT();
  const filtered = path !== '/';

  return (
    <div className="phone-chips" role="navigation" aria-label={t('discoverCatalog')}>
      {filtered ? (
        <button
          type="button"
          className="phone-chip phone-chip-clear"
          onClick={() => navigate('/')}
          aria-label={t('clearCategory')}
          title={t('clearCategory')}
        >
          <IconX />
        </button>
      ) : null}
      {PHONE_CATEGORIES.map((c) => {
        const isActive = path === c.href || path.startsWith(c.href + '/');
        return (
          <a
            key={c.href}
            href={'#' + c.href}
            className={`phone-chip${isActive ? ' active' : ''}`}
            aria-current={isActive ? 'page' : undefined}
            onClick={(e) => {
              if (isActive) {
                e.preventDefault();
                navigate('/');
              }
            }}
          >
            {t(c.key)}
          </a>
        );
      })}
    </div>
  );
}

/** Floating rounded frosted-glass bottom tab pill for phone widths only. */
export function MobileTabs({ path }: { path: string }) {
  const t = useT();
  const profiles = useStore((s) => s.profiles);
  const activeId = useStore((s) => s.activeProfile);
  const profile = profiles.find((p) => p.id === activeId) || profiles[0];
  const current = activeMobileTab(path);

  const onHomeClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (path === '/') {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const onSearchClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (path === '/search' || path.startsWith('/search/')) {
      window.dispatchEvent(new CustomEvent(FOCUS_SEARCH_EVENT));
    } else {
      navigate('/search?focus=1');
    }
  };

  const renderPill = (id: MobileTabId) =>
    current === id ? (
      <motion.span
        layoutId="mobile-tab-pill"
        className="mobile-tab-pill"
        transition={{ type: 'spring', stiffness: 480, damping: 36 }}
      />
    ) : null;

  return (
    <div className="mobile-tabs-wrap">
      <nav className="mobile-tabs" aria-label={t('home')}>
        <a
          href="#/"
          className={`mobile-tab${current === 'home' ? ' active' : ''}`}
          aria-current={current === 'home' ? 'page' : undefined}
          onClick={onHomeClick}
        >
          {renderPill('home')}
          <span className="mobile-tab-icon"><IconHome /></span>
          <span className="mobile-tab-label">{t('home')}</span>
        </a>

        <a
          href="#/search?focus=1"
          className={`mobile-tab${current === 'search' ? ' active' : ''}`}
          aria-current={current === 'search' ? 'page' : undefined}
          onClick={onSearchClick}
        >
          {renderPill('search')}
          <span className="mobile-tab-icon"><IconSearch /></span>
          <span className="mobile-tab-label">{t('search')}</span>
        </a>

        <a
          href="#/diary"
          className={`mobile-tab${current === 'diary' ? ' active' : ''}`}
          aria-current={current === 'diary' ? 'page' : undefined}
        >
          {renderPill('diary')}
          <span className="mobile-tab-icon"><IconCalendar /></span>
          <span className="mobile-tab-label">{t('diary')}</span>
        </a>

        <a
          href="#/settings"
          className={`mobile-tab${current === 'settings' ? ' active' : ''}`}
          aria-current={current === 'settings' ? 'page' : undefined}
        >
          {renderPill('settings')}
          <span className="mobile-tab-icon mobile-tab-avatar">
            {profile ? <Avatar profile={profile} size={22} radius={6} /> : <IconGear />}
          </span>
          <span className="mobile-tab-label">{t('settings')}</span>
        </a>
      </nav>
    </div>
  );
}
