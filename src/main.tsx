import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/heebo';
import '@fontsource-variable/inter';
import './styles.css';
import { App } from './App';
import { getState, loadFromServer } from './store';
import { startTvNav } from './lib/tvnav';

startTvNav();

// the web app on iPhone/Android home screens keeps its files on the device
if ('serviceWorker' in navigator && location.protocol === 'https:' && !(window as any).Capacitor?.isNativePlatform?.()) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

const s = getState().settings;
document.documentElement.lang = s.lang;
document.documentElement.dir = s.lang === 'he' ? 'rtl' : 'ltr';

loadFromServer().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
