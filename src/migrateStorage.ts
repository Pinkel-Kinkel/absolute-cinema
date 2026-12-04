// One-time move of saved data from the app's old 'marquee-*' storage names to 'ac-*'.
// Imported first in main.tsx so it runs before anything reads storage.
for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
  try {
    if (!store || store.getItem('ac-storage-migrated') === '1') continue;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k && k.startsWith('marquee-')) keys.push(k); }
    for (const k of keys) {
      const to = 'ac-' + k.slice('marquee-'.length);
      if (store.getItem(to) === null) store.setItem(to, store.getItem(k) as string);
      store.removeItem(k);
    }
    store.setItem('ac-storage-migrated', '1');
  } catch { /* storage unavailable or full: keep going with defaults */ }
}
export {};
