import './migrateStorage';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/heebo';
import '@fontsource-variable/inter';
import './styles.css';
import { App } from './App';
import { IntroSplash, shouldPlayIntro } from './components/IntroSplash';
import { UpdateToast } from './components/UpdateToast';
import { getState, loadFromServer, useStore } from './store';
import { peekImdbTmdbMap } from './api/tmdb';
import { setTmdbLookup } from './lib/historyIndex';
import { initAccountSystem } from './api/accountSync';
import { fontsReady, onFirstScreen } from './lib/firstScreen';
import { startTvNav } from './lib/tvnav';
import { startTizen } from './lib/tizen';

setTmdbLookup((id) => peekImdbTmdbMap().get(id));
startTizen(); // first: its key names feed the TV navigation
startTvNav();

// Android fallback: if loaded from the bundled assets while offline, switch to the hosted UI once reachable
const HOSTED_ORIGIN = 'https://pinkel-kinkel.github.io';
const HOSTED_URL = `${HOSTED_ORIGIN}/absolute-cinema/`;
const isCapacitorBundle =
  location.origin === 'https://localhost' ||
  (Boolean((window as any).Capacitor?.isNativePlatform?.()) && location.origin !== HOSTED_ORIGIN);
if (isCapacitorBundle) {
  let switching = false;
  const trySwitchToHosted = async () => {
    if (switching) return;
    switching = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetch(`${HOSTED_URL}version.json`, { cache: 'no-store', signal: ctrl.signal });
      if (r.ok) {
        const v = await r.json();
        if (v && typeof v.build === 'string' && v.build) {
          location.replace(HOSTED_URL + location.hash);
          return;
        }
      }
    } catch { /* offline: keep using the bundled UI */ }
    finally { clearTimeout(timer); switching = false; }
  };
  void trySwitchToHosted();
  window.addEventListener('online', () => { void trySwitchToHosted(); });
}

// the app keeps its own files on the device (home-screen web app, and the phone/TV app too, which loads
// this site): it opens without downloading them again each time
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

const applyDocumentLang = (lang: string) => {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
};

applyDocumentLang(getState().settings.lang);

const fonts = fontsReady();
const bootReady = loadFromServer().finally(() => {
  applyDocumentLang(getState().settings.lang);
  initAccountSystem();
}).finally(() => fonts);

function Root() {
  const [ready, setReady] = useState(false);
  const [painted, setPainted] = useState(false);
  const [showIntro, setShowIntro] = useState(() => shouldPlayIntro(location.hash));
  const reduce = useStore((st) => st.settings.reduceMotion);

  useEffect(() => {
    let alive = true;
    void bootReady.then(() => {
      if (alive) setReady(true);
    });
    return () => { alive = false; };
  }, []);

  // the intro leaves when the banner has its title and picture; a screen without a banner ("Who's watching?") is ready at once
  useEffect(() => {
    if (!ready) return;
    const off = onFirstScreen(() => setPainted(true));
    const id = setTimeout(() => { if (!document.querySelector('.hero, .hero-phone')) setPainted(true); }, 300);
    return () => { off(); clearTimeout(id); };
  }, [ready]);

  return (
    <>
      {ready ? (
        <>
          <App introActive={showIntro} />
          <UpdateToast />
        </>
      ) : null}
      {showIntro ? (
        <IntroSplash ready={ready && painted} reduced={reduce} onDone={() => setShowIntro(false)} />
      ) : null}
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
