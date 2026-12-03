import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useT } from '../i18n';
import { ProfileMenu } from './Profiles';
import { useStore } from '../store';
import type { Settings } from '../types';

/** The app's name and logo as set under Settings → Branding. */
export const brandOf = (s: Settings) => ({ name: s.appName?.trim() || 'Absolute Cinema', logo: s.appLogo || '', color: s.appNameColor || 'gradient', font: s.appNameFont || 'sans' });

function IconMagnet(p: { width?: number; height?: number }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" {...p}><path d="M6 3v8a6 6 0 0 0 12 0V3" /><path d="M6 3h3v8a3 3 0 0 0 6 0V3h3" /><path d="M6 7h3M15 7h3" /></svg>;
}
import { IconBack, IconBookmark, IconCalendar, IconFilm, IconGear, IconHome, IconSearch, IconSpark, IconTv, IconX } from './Icons';
import { back, navigate } from '../router';

const LINKS = [
  { href: '/', key: 'home', icon: IconHome },
  { href: '/movies', key: 'movies', icon: IconFilm },
  { href: '/series', key: 'series', icon: IconTv },
  { href: '/anime', key: 'anime', icon: IconSpark },
  { href: '/list', key: 'myList', icon: IconBookmark },
  { href: '/diary', key: 'diary', icon: IconCalendar },
] as const;

/** The search field lives in the top bar on every page: typing there opens the search page and fills it as you go. */
function NavSearch({ path }: { path: string }) {
  const t = useT();
  const onSearch = path.startsWith('/search');
  const fromRoute = () => new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
  const [val, setVal] = useState(() => (onSearch ? fromRoute() : ''));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!onSearch) setVal('');
    else if (document.activeElement !== input.current) { setVal(fromRoute()); input.current?.focus(); }
  }, [onSearch]);
  const change = (v: string) => {
    setVal(v);
    navigate('/search' + (v.trim() ? '?q=' + encodeURIComponent(v.trim()) : ''), onSearch);
  };
  return (
    <label className="nav-search">
      <IconSearch />
      {/* clicking the field again while results are shown goes back to browsing (types, categories, genres) */}
      <input ref={input} value={val} onChange={(e) => change(e.target.value)}
        onMouseDown={() => { if (onSearch && val && document.activeElement !== input.current) change(''); }}
        onFocus={() => { if (!onSearch) navigate('/search' + (val.trim() ? '?q=' + encodeURIComponent(val.trim()) : '')); }}
        placeholder={t('searchPlaceholder')} aria-label={t('search')} spellCheck={false} />
      {val ? <button type="button" className="nav-search-clear" onClick={() => { change(''); input.current?.focus(); }} aria-label="clear"><IconX /></button> : null}
    </label>
  );
}

export function Nav({ path }: { path: string }) {
  const t = useT();
  const brand = brandOf(useStore((x) => x.settings));
  useEffect(() => { document.title = brand.name; }, [brand.name]);
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    const on = () => setSolid(window.scrollY > 30);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [path]);
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  const alwaysSolid = path.startsWith('/search') || path.startsWith('/settings') || path.startsWith('/list') || path.startsWith('/diary');

  return (
    <>
      <nav className={`nav ${solid || alwaysSolid ? 'solid' : ''}`}>
        {/* The app runs in its own window with no browser bar, so every page but home gets its own way back. */}
        {path !== '/' ? <button type="button" className="icon-btn nav-back" onClick={() => back()} aria-label={t('back')} title={t('back')}><IconBack /></button> : null}
        <a href="#/" className="nav-logo" aria-label={brand.name}>
          {brand.logo ? <img className="mark mark-img" src={brand.logo} alt="" /> : <span className="mark">▶</span>}
          <span className={`word word-${brand.color} font-${brand.font}`}>{brand.name}</span>
        </a>
        <div className="nav-links">
          {LINKS.map((l) => (
            <a key={l.href} href={'#' + l.href} className={active(l.href) ? 'active' : ''}>
              {active(l.href) && <motion.span layoutId="nav-pill" className="pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
              {t(l.key)}
            </a>
          ))}
        </div>
        <NavSearch path={path} />
        <a href="#/settings" className="icon-btn hide-sm" aria-label={t('settings')} title={t('settings')}><IconGear /></a>
        <ProfileMenu />
      </nav>
      <div className="tabbar">
        {LINKS.filter((l) => l.href !== '/anime').map((l) => (
          <a key={l.href} href={'#' + l.href} className={active(l.href) ? 'active' : ''}>
            <l.icon />
            {t(l.key)}
          </a>
        ))}
      </div>
    </>
  );
}
