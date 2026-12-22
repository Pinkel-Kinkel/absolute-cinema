import { siteFile } from '../lib/tizen';
import { useEffect } from 'react';
import { runMode } from '../api/backendClient';
import { getState } from '../store';
import { toast } from './ui';

const LAST_BUILD_KEY = 'ac-last-build';
const RELOADED_BUILD_KEY = 'ac-reloaded-build';

interface VersionInfo {
  version?: string;
  build?: string;
  commit?: string;
}

interface UpdatedInfo {
  updated?: boolean;
  build?: string | null;
}

function isWatching() {
  const h = location.hash || '';
  return h.startsWith('#/watch') || h.startsWith('#/torrent-play');
}

function readStorage(storage: Storage, key: string): string | null {
  try { return storage.getItem(key); } catch { return null; }
}

function writeStorage(storage: Storage, key: string, value: string) {
  try { storage.setItem(key, value); } catch { /* ignore */ }
}

export function UpdateToast() {
  useEffect(() => {
    let cancelled = false;
    let loadedBuild: string | null = null;
    let pendingReloadBuild: string | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const showUpdatedToast = () => {
      const lang = getState().settings.lang;
      toast(lang === 'he' ? 'עודכן לגרסה חדשה' : 'Updated to a new version', undefined, 5000);
    };

    const reloadOnceForBuild = (nextBuild: string) => {
      if (readStorage(sessionStorage, RELOADED_BUILD_KEY) === nextBuild) return;
      if (isWatching()) {
        pendingReloadBuild = nextBuild;
        return;
      }
      writeStorage(sessionStorage, RELOADED_BUILD_KEY, nextBuild);
      location.reload();
    };

    const onHashChange = () => {
      if (pendingReloadBuild && !isWatching()) {
        const b = pendingReloadBuild;
        pendingReloadBuild = null;
        reloadOnceForBuild(b);
      }
    };

    const checkLocalVersion = async () => {
      try {
        const r = await fetch(siteFile('version.json'), { cache: 'no-store' });
        if (!r.ok || cancelled) return;
        const info: VersionInfo = await r.json();
        if (!info || typeof info.build !== 'string' || !info.build || cancelled) return;
        loadedBuild = info.build;
        // the toast follows the commit: the daily ratings redeploy makes a new build time, not a new version
        const id = info.commit && info.commit !== 'local' ? info.commit : info.build;

        const prev = readStorage(localStorage, LAST_BUILD_KEY);
        const reloadedFor = readStorage(sessionStorage, RELOADED_BUILD_KEY);
        if (prev !== id) {
          writeStorage(localStorage, LAST_BUILD_KEY, id);
          if (prev !== null || reloadedFor === info.build) {
            showUpdatedToast();
          }
        }
      } catch { /* offline or dev server without dist/version.json */ }
    };

    const pollServerUpdate = async (attemptsLeft: number) => {
      if (cancelled || runMode !== 'server' || attemptsLeft <= 0) return;
      try {
        const r = await fetch('/api/updated', { cache: 'no-store' });
        if (r.ok && !cancelled) {
          const info: UpdatedInfo = await r.json();
          if (info?.updated && typeof info.build === 'string' && info.build && info.build !== loadedBuild) {
            reloadOnceForBuild(info.build);
            return;
          }
        }
      } catch { /* ignore */ }
      if (!cancelled) {
        // quickly right after start, then every 10 minutes (the PC server looks for updates every 20)
        pollTimer = setTimeout(() => { void pollServerUpdate(Math.max(1, attemptsLeft - 1)); }, attemptsLeft > 1 ? 5000 : 10 * 60 * 1000);
      }
    };

    window.addEventListener('hashchange', onHashChange);
    void checkLocalVersion().then(() => {
      if (!cancelled && runMode === 'server') {
        pollTimer = setTimeout(() => { void pollServerUpdate(24); }, 3000);
      }
    });

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  return null;
}
