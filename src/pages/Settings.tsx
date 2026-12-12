import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { useStore } from '../store';
import { useT } from '../i18n';
import { navigate } from '../router';
import { useAccount } from '../api/firebase';
import { Avatar, useActiveProfileDisplay } from '../components/Profiles';
import { usePhoneLayout } from '../components/MobileTabs';
import { IconBack } from '../components/Icons';
import {
  DEFAULT_SETTINGS_GROUP,
  GroupIcon,
  SETTINGS_GROUPS,
  getActiveSettingsGroup,
  isBackKey,
  isTextInputElement,
  resolveBackAction,
  type SettingsGroupId,
} from './settings/groups';
import { isSettingsModalOpen, isTvMode } from './settings/controls';
import { AccountGroup } from './settings/AccountGroup';
import { ProfilesGroup } from './settings/ProfilesGroup';
import { DisplayGroup } from './settings/DisplayGroup';
import { PlaybackGroup } from './settings/PlaybackGroup';
import { SubtitlesGroup } from './settings/SubtitlesGroup';
import { SourcesGroup } from './settings/SourcesGroup';
import { DataGroup } from './settings/DataGroup';
import { ShortcutsGroup } from './settings/ShortcutsGroup';
import { AboutGroup } from './settings/AboutGroup';
import './settings.css';

const CONTENT_FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]), select, [tabindex]:not([tabindex="-1"])';

function renderGroupContent(id: SettingsGroupId) {
  switch (id) {
    case 'account': return <AccountGroup />;
    case 'profiles': return <ProfilesGroup />;
    case 'display': return <DisplayGroup />;
    case 'playback': return <PlaybackGroup />;
    case 'subtitles': return <SubtitlesGroup />;
    case 'sources': return <SourcesGroup />;
    case 'data': return <DataGroup />;
    case 'shortcuts': return <ShortcutsGroup />;
    case 'about': return <AboutGroup />;
  }
}

export function Settings({ group }: { group?: string } = {}) {
  const t = useT();
  const isPhone = usePhoneLayout();
  const tv = isTvMode();
  const s = useStore((x) => x.settings);
  const me = useActiveProfileDisplay();
  const account = useAccount();

  const activeGroup = getActiveSettingsGroup(group, isPhone);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const navBtnRefs = useRef<Partial<Record<SettingsGroupId, HTMLButtonElement | null>>>({});

  const focusFirstInContent = () => {
    const first = contentRef.current?.querySelector<HTMLElement>(CONTENT_FOCUSABLE);
    if (first) {
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: 'nearest', behavior: tv ? 'auto' : 'smooth' });
    }
  };

  const selectGroup = (id: SettingsGroupId, enterContentOnTv = false) => {
    if (isPhone) {
      navigate(`/settings/${id}`);
      return;
    }
    if (id !== activeGroup) {
      navigate(`/settings/${id}`, true);
    } else if (tv && enterContentOnTv) {
      focusFirstInContent();
    }
  };

  // On TV, place initial focus on the active sidebar item when entering Settings
  useEffect(() => {
    if (!tv || !activeGroup) return;
    const cur = document.activeElement as HTMLElement | null;
    if (cur && (sidebarRef.current?.contains(cur) || contentRef.current?.contains(cur))) return;
    const id = window.setTimeout(() => {
      navBtnRefs.current[activeGroup]?.focus({ preventScroll: true });
    }, 40);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tv]);

  // Handle TV Back (content -> sidebar, both keyboard and Android ac-back) and Phone Escape (group -> index)
  useEffect(() => {
    const handleBack = (e: Event): boolean => {
      const target = document.activeElement as HTMLElement | null;
      const action = resolveBackAction({
        modalOpen: isSettingsModalOpen(),
        isTv: tv,
        isPhone,
        inContent: Boolean(target && contentRef.current?.contains(target)),
        hasGroup: Boolean(activeGroup),
      });

      if (action === 'focus-sidebar') {
        e.preventDefault();
        e.stopPropagation();
        const btn = navBtnRefs.current[activeGroup || DEFAULT_SETTINGS_GROUP];
        btn?.focus({ preventScroll: true });
        btn?.scrollIntoView({ block: 'nearest', behavior: tv ? 'auto' : 'smooth' });
        return true;
      } else if (action === 'phone-index') {
        e.preventDefault();
        e.stopPropagation();
        navigate('/settings');
        return true;
      }
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isBackKey(e.key)) return;
      const target = document.activeElement as HTMLElement | null;
      if (e.key === 'Backspace' && isTextInputElement(target)) return;
      handleBack(e);
    };
    const onAcBack = (e: Event) => {
      if (isSettingsModalOpen()) return;
      handleBack(e);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('ac-back', onAcBack);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('ac-back', onAcBack);
    };
  }, [tv, isPhone, activeGroup]);

  // Phone iOS-style category index when on #/settings with no group selected
  if (isPhone && !activeGroup) {
    const statusFor = (id: SettingsGroupId): string => {
      switch (id) {
        case 'account':
          if (account.status === 'signedIn') return account.profile?.email || t('statusConnected');
          if (s.stremio?.authKey) return 'Stremio';
          return t('statusSignedOut');
        case 'profiles':
          return me.name;
        case 'display':
          return s.lang === 'he' ? 'עברית' : 'English';
        case 'playback':
          return s.defaultQuality === 2160 ? '4K' : `${s.defaultQuality}p`;
        case 'subtitles': {
          const subLbl = s.preferredSub === 'heb' ? t('hebrew') : s.preferredSub === 'eng' ? t('english') : t('off');
          return `${subLbl} · ${Math.round(s.subtitleSize * 100)}%`;
        }
        case 'sources':
          return `${s.addons.length} ${t('stremioAddonsCount')}${s.rdKey?.trim() ? ' · RD' : ''}`;
        case 'about':
          return 'v1.2';
        default:
          return '';
      }
    };

    const blocks: (1 | 2 | 3)[] = [1, 2, 3];

    return (
      <div className="page-pad set-page">
        <div className="set-mob-index">
          <button
            type="button"
            className="set-mob-profile"
            onClick={() => selectGroup('account')}
          >
            <Avatar profile={me} size={50} radius={13} />
            <div className="set-mob-profile-info">
              <div className="set-mob-profile-name">{me.name}</div>
              <div className="set-mob-profile-sub">
                {account.status === 'signedIn' ? (
                  <>
                    <span className="acct-dot" />
                    <span dir="ltr">{account.profile?.email || t('accountSynced')}</span>
                  </>
                ) : (
                  <span>{t('accountSignInGmail')}</span>
                )}
              </div>
            </div>
            <span className="set-mob-chev" aria-hidden="true"><IconBack /></span>
          </button>

          {blocks.map((block) => (
            <div key={block} className="set-mob-group" role="list">
              {SETTINGS_GROUPS.filter((g) => g.phoneBlock === block).map((g) => {
                const val = statusFor(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    role="listitem"
                    className="set-mob-row"
                    onClick={() => selectGroup(g.id)}
                  >
                    <span className="set-mob-ico" style={{ ['--grp-accent' as any]: g.accent }}>
                      <GroupIcon id={g.id} />
                    </span>
                    <span className="set-mob-row-main">
                      <span className="set-mob-row-title">{t(g.titleKey)}</span>
                    </span>
                    {val ? <span className="set-mob-row-val" dir="auto">{val}</span> : null}
                    <span className="set-mob-chev" aria-hidden="true"><IconBack /></span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const currentId = activeGroup || DEFAULT_SETTINGS_GROUP;
  const currentMeta = SETTINGS_GROUPS.find((g) => g.id === currentId) || SETTINGS_GROUPS[0];

  // Phone group detail subpage (#/settings/<group>)
  if (isPhone) {
    return (
      <div className="page-pad set-page">
        <div className="set-mob-detail">
          <div className="set-mob-bar">
            <button
              type="button"
              className="set-mob-back"
              onClick={() => navigate('/settings')}
              aria-label={t('back')}
            >
              <IconBack />
            </button>
            <span className="set-mob-ico" style={{ ['--grp-accent' as any]: currentMeta.accent }}>
              <GroupIcon id={currentMeta.id} />
            </span>
            <h1 className="set-mob-bar-title">{t(currentMeta.titleKey)}</h1>
          </div>
          <div ref={contentRef} className="set-stack">
            {renderGroupContent(currentId)}
          </div>
        </div>
      </div>
    );
  }

  // PC & TV two-column layout: sticky sidebar + active group content panel (max-width 760px)
  return (
    <div className="page-pad set-page">
      <div className="set-shell">
        <aside ref={sidebarRef} className="set-sidebar" aria-label={t('settings')}>
          <h1 className="set-sidebar-title">{t('settings')}</h1>
          <nav className="set-nav-list">
            {SETTINGS_GROUPS.map((g) => {
              const isOn = g.id === currentId;
              return (
                <button
                  key={g.id}
                  ref={(el) => { navBtnRefs.current[g.id] = el; }}
                  type="button"
                  className={`set-nav-btn${isOn ? ' on' : ''}`}
                  aria-current={isOn ? 'page' : undefined}
                  onClick={() => selectGroup(g.id, true)}
                  onFocus={() => {
                    if (tv && g.id !== currentId) {
                      navigate(`/settings/${g.id}`, true);
                    }
                  }}
                >
                  {isOn ? (
                    <motion.span
                      layoutId="set-nav-pill"
                      className="set-nav-pill"
                      transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                    />
                  ) : null}
                  <span className="set-nav-ico" style={{ ['--grp-accent' as any]: g.accent }}>
                    <GroupIcon id={g.id} />
                  </span>
                  <span className="set-nav-label">{t(g.titleKey)}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div ref={contentRef} className="set-main" role="region" aria-label={t(currentMeta.titleKey)}>
          <header className="set-head">
            <span className="set-head-ico" style={{ ['--grp-accent' as any]: currentMeta.accent }}>
              <GroupIcon id={currentMeta.id} />
            </span>
            <div className="set-head-text">
              <h2>{t(currentMeta.titleKey)}</h2>
              <p>{t(currentMeta.descKey)}</p>
            </div>
          </header>

          <div key={currentId} className="set-stack">
            {renderGroupContent(currentId)}
          </div>
        </div>
      </div>
    </div>
  );
}
