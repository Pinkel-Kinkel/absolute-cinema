import { createContext, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { MotionConfig } from 'framer-motion';
import { Browse } from '../pages/Browse';
import { useActiveProfileDisplay } from './Profiles';
import { useStore } from '../store';
import { useT } from '../i18n';
import { nativeHomeOn, setNativeHomeHead, setNativeHomeWanted, setNhHandlers, startNativeHome, subscribeNativeHome, type NhCard, type NhHandlers } from '../lib/nativeHome';

/** True inside the hidden Home that feeds the APK's own Home screen. */
export const NativeHomeContext = createContext(false);
export const useInNativeHome = () => useContext(NativeHomeContext);
export const useNativeHomeOn = () => useSyncExternalStore(subscribeNativeHome, nativeHomeOn);

/** One card for the APK: its attribute is the card. */
export function NhCardMark({ card, open, focus }: { card: NhCard } & NhHandlers) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => { setNhHandlers(ref.current, { open, focus }); });
  return <i hidden ref={ref} data-nh-card={JSON.stringify(card)} />;
}

/** Stands where Home's page would be: while it is there, the APK's Home is on screen. */
export function NativeHomeSlot() {
  useEffect(() => { setNativeHomeWanted(true); return () => setNativeHomeWanted(false); }, []);
  return <div style={{ minHeight: '100vh' }} />;
}

/** Kept mounted while other screens are open, so coming back Home finds everything as it was. */
export function NativeHomeHost() {
  const lang = useStore((s) => s.settings.lang);
  const profile = useStore((s) => s.activeProfile);
  return <Host key={`${lang}|${profile}`} rtl={lang === 'he'} />;
}

function Host({ rtl }: { rtl: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const me = useActiveProfileDisplay();
  const photo = me.photo || null;
  useEffect(() => {
    setNativeHomeHead({
      rtl,
      exitText: t('pressBackAgainToExit'),
      rail: ([['/', 'home'], ['/search', 'search'], ['/movies', 'movies'], ['/series', 'series'], ['/anime', 'anime'], ['/list', 'myList'], ['/settings', 'settings']] as const)
        .map(([href, key]) => ({ href, icon: key, label: t(key), active: href === '/' })),
      avatar: { text: (me.name || '?').trim()[0]?.toUpperCase() || '?', color: me.color, img: photo },
    });
  }, [rtl, me.name, me.color, photo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => (ref.current ? startNativeHome(ref.current) : undefined), []);
  return (
    <MotionConfig reducedMotion="always">
      <NativeHomeContext.Provider value>
        <div ref={ref}><Browse tab="home" /></div>
      </NativeHomeContext.Provider>
    </MotionConfig>
  );
}
