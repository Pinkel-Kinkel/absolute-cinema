import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { toast } from './components/ui';
import { NativeUpdateBanner } from './components/NativeUpdate';
import { MotionConfig } from 'framer-motion';
import { PageGuard } from './components/PageGuard';
import {
  getAskProfileEveryLaunch,
  isProfileChosenThisSession,
  ProfilePicker,
  shouldShowProfileGate,
  useTotalProfileCount,
} from './components/Profiles';
import { useT } from './i18n';
import { cameBack, navigate, parseRoute, rememberedScroll, useRoute, watchHref } from './router';
import { onPartyMessage } from './lib/party';
import { fileToB64, setPending } from './lib/torrents';
import { cleanManualDiaryMarks, useStore } from './store';
import { Nav } from './components/Nav';
import { isCategoryChipsRoute, MobileCategoryChips, MobileTabs } from './components/MobileTabs';
import { Toasts } from './components/ui';
import { Browse } from './pages/Browse';
import { supportsDownloads } from './lib/downloads';
import { Downloads } from './pages/Downloads';
import { Detail } from './pages/Detail';
import { Search } from './pages/Search';
import { MyList } from './pages/MyList';
import { AccountPrompt } from './components/AccountPrompt';
import { NativeHomeHost, NativeHomeSlot, useNativeHomeOn } from './components/NativeHome';
import type { Kind } from './types';

// Heavy screens load the first time they are opened, so the app starts faster (TVs above all)
const Player = lazy(() => import('./pages/Player').then((m) => ({ default: m.Player })));
const Diary = lazy(() => import('./pages/Diary').then((m) => ({ default: m.Diary })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Pair = lazy(() => import('./pages/Pair').then((m) => ({ default: m.Pair })));
const Person = lazy(() => import('./pages/Person').then((m) => ({ default: m.Person })));
const TorrentPlayerPage = lazy(() => import('./pages/TorrentPlayer').then((m) => ({ default: m.TorrentPlayerPage })));
import { warmSearchIndex } from './warm';

/** With the APK's own Home on, the hidden Home that feeds it stays mounted beside whatever screen is open. */
export function App({ introActive = false }: { introActive?: boolean }) {
  const native = useNativeHomeOn();
  return (
    <>
      <Screens introActive={introActive} />
      {native ? <NativeHomeHost /> : null}
    </>
  );
}

function Screens({ introActive }: { introActive: boolean }) {
  const nativeHome = useNativeHomeOn();
  const t = useT();
  const route = useRoute();
  const { parts, query, path } = parseRoute(route);
  const lang = useStore((s) => s.settings.lang);
  // TVs: no motion animations at all (their CPUs drop to a few frames a second on them)
  const reduce = useStore((s) => s.settings.reduceMotion) || document.documentElement.classList.contains('tv');
  const profileCount = useTotalProfileCount();
  const [picked, setPicked] = useState(isProfileChosenThisSession);
  const [askEveryLaunch] = useState(getAskProfileEveryLaunch);

  useLayoutEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  }, [lang]);

  // Skip eager 44-request search-index crawl on TV (it blocks the slow ARM CPU & eMMC storage during browsing)
  useEffect(() => {
    if (document.documentElement.classList.contains('tv')) return;
    const id = setTimeout(warmSearchIndex, 5000);
    return () => clearTimeout(id);
  }, [lang]);
  // titles you reacted to but that came without genres are filled in quietly, so the match % learns from all of them
  useEffect(() => {
    const id = setTimeout(() => { void import('./lib/tasteFill').then((m) => m.fillTaste()).catch(() => {}); }, 15000);
    return () => clearTimeout(id);
  }, []);
  // the player's code is fetched quietly once the home screen is up, so opening a film stays instant
  useEffect(() => { const id = setTimeout(() => { void import('./pages/Player'); }, 6000); return () => clearTimeout(id); }, []);
  // old manual "watched" marks leave the diary; re-checked after the account sync has brought the cloud copy
  const profileId = useStore((s) => s.activeProfile);
  useEffect(() => {
    const ids = [2000, 20000, 90000].map((ms) => setTimeout(() => { cleanManualDiaryMarks(); }, ms));
    return () => ids.forEach(clearTimeout);
  }, [profileId]);
  // Real-Debrid refusing every torrent (error 35): say so once, playback carries on with the app's engine
  useEffect(() => {
    const on = () => toast(t('rdBlocked'), undefined, 9000);
    window.addEventListener('rd-blocked', on);
    return () => window.removeEventListener('rd-blocked', on);
  }, [t]);
  // TV home double-Back exit confirmation so a stray Back press never leaves the app silently
  useEffect(() => {
    const on = () => toast(t('pressBackAgainToExit'), undefined, 2500);
    window.addEventListener('tv-exit-prompt', on);
    return () => window.removeEventListener('tv-exit-prompt', on);
  }, [t]);

  // a magnet link pasted, or a .torrent file dropped, anywhere in the app plays it
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      const text = e.clipboardData?.getData('text')?.trim() || '';
      if (/^magnet:\?/i.test(text)) { e.preventDefault(); setPending({ magnet: text }); navigate('/torrent?go=' + Date.now()); }
    };
    const isFile = (e: DragEvent) => [...(e.dataTransfer?.types || [])].includes('Files');
    const over = (e: DragEvent) => { if (isFile(e)) { e.preventDefault(); setDropping(true); } };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDropping(false); };
    const drop = async (e: DragEvent) => {
      setDropping(false);
      const f = [...(e.dataTransfer?.files || [])].find((x) => /\.torrent$/i.test(x.name));
      if (!f) return;
      e.preventDefault();
      setPending({ torrentB64: await fileToB64(f) });
      navigate('/torrent?go=' + Date.now());
    };
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('paste', onPaste); window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, []);

  // a new screen starts at the top; Back returns to where that screen was scrolled (waiting for its
  // content to load back in); and if a screen ever comes out empty, it is rebuilt by itself
  const [heal, setHeal] = useState(0);
  useEffect(() => {
    const target = cameBack() ? rememberedScroll(route) : 0;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    let restore: ReturnType<typeof setInterval> | undefined;
    if (target > 0) {
      const started = Date.now();
      const tryRestore = () => {
        const max = document.documentElement.scrollHeight - window.innerHeight;
        if (max >= target - 2 || Date.now() - started > 4000) {
          window.scrollTo({ top: Math.min(target, Math.max(0, max)), behavior: 'instant' as ScrollBehavior });
          if (restore) clearInterval(restore);
          restore = undefined;
        }
      };
      restore = setInterval(tryRestore, 60);
      requestAnimationFrame(tryRestore);
    }
    const id = setTimeout(() => {
      const m = document.querySelector('main');
      if (m && (m.getBoundingClientRect().height < 150 || Number(getComputedStyle(m).opacity) < 0.5)) setHeal((h) => h + 1);
    }, 1200);
    return () => { clearTimeout(id); if (restore) clearInterval(restore); };
  }, [route]);

  // watch together: when someone in the room opens a title, open it here too
  useEffect(() => onPartyMessage((m) => {
    if (m.k !== 'title') return;
    const target = watchHref(m.type, m.id, m.videoId);
    if (decodeURIComponent(location.hash.slice(1)) !== decodeURIComponent(target)) navigate(target);
  }), []);

  const head = parts[0] || '';
  // "Who's watching?" first after intro when the account has 2+ profiles (or 'ask every launch' is enabled)
  if (shouldShowProfileGate({ profileCount, picked, askEveryLaunch, head })) {
    return (
      <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
        <ProfilePicker autoFocus={!introActive} onDone={() => setPicked(true)} />
        <Toasts />
      </MotionConfig>
    );
  }
  if (head === 'profiles') {
    return (
      <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
        <ProfilePicker startManaging={query.get('manage') === '1'} startAdding={query.get('add') === '1'} autoFocus={!introActive} onDone={() => { setPicked(true); navigate('/', true); }} />
        <Toasts />
      </MotionConfig>
    );
  }
  if (head === 'torrent-play') {
    const name = query.get('name') || 'Torrent';
    const url = new URL(`./api/torrent/stream/${parts[1]}?f=${parts[2]}`, location.href).href;
    return (
      <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
        <Suspense fallback={<div className="player-loading-shell" />}>
          <Player key={parts[1] + parts[2]} type="movie" id={'torrent:' + parts[1]} videoId={'torrent:' + parts[1] + ':' + parts[2]} direct={{ url, name, torrentId: parts[1] }} />
        </Suspense>
        <Toasts />
      </MotionConfig>
    );
  }
  if (head === 'watch') {
    return (
      <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
        <Suspense fallback={<div className="player-loading-shell" />}>
          <Player key={parts[3]} type={parts[1] as Kind} id={parts[2]} videoId={parts[3]} />
        </Suspense>
        <Toasts />
      </MotionConfig>
    );
  }

  let page: JSX.Element;
  let key = head + '|' + lang;
  switch (head) {
    case 'movies': page = <Browse tab="movies" />; break;
    case 'series': page = <Browse tab="series" />; break;
    case 'anime': page = <Browse tab="anime" />; break;
    case 'title': page = <Detail type={parts[1] as Kind} id={parts[2]} autoplay={query.get('play') === '1'} season={Number(query.get('season')) || undefined} />; key = path + (query.get('season') || '') + lang; break;
    case 'search': page = <Search initial={query.get('q') || ''} autoFocus={query.get('focus') === '1'} />; break;
    case 'downloads': page = <Downloads />; break;
    case 'list': page = <MyList />; break;
    case 'diary': page = <Diary />; break;
    case 'settings': page = <Settings group={parts[1]} />; break;
    case 'pair': page = <Pair initialCode={query.get('code') || ''} />; key = 'pair|' + lang; break;
    case 'torrent': page = <TorrentPlayerPage key={query.get('go') || 't'} />; key = 'torrent' + (query.get('go') || ''); break;
    case 'person': page = <Person name={parts[1] || ''} />; key = path + lang; break;
    default: page = nativeHome ? <NativeHomeSlot /> : <Browse tab="home" />;
  }

  const showPhoneChips = isCategoryChipsRoute(path);

  return (
    <MotionConfig reducedMotion={reduce ? 'always' : 'user'}>
    <div className={`app${showPhoneChips ? ' has-phone-chips' : ''}`}>
      <Nav path={path} />
      {showPhoneChips ? <MobileCategoryChips path={path} /> : null}
      {/* a plain fade-in per page: no exit stage, so a quick second navigation can never leave an empty screen */}
      <main key={key + ':' + heal} className="page-fade">
        <PageGuard key={key}><Suspense fallback={null}>{page}</Suspense></PageGuard>
      </main>
      <MobileTabs path={path} />
      <NativeUpdateBanner />
      <Toasts />
      {/* Settings and Profiles show a pairing code of their own: two at once cancelled each other, and the code on the screen was dead */}
      {head !== 'pair' && head !== 'settings' && head !== 'profiles' ? <AccountPrompt /> : null}
      {dropping ? <div className="drop-overlay"><div>{t('dropToPlay')}</div></div> : null}
    </div>
    </MotionConfig>
  );
}
