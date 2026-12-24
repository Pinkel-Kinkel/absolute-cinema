/**
 * Saves to localStorage once things calm down. Several rows loading at the same moment used to rewrite
 * hundreds of KB each, on the main thread, in the middle of a remote press (visible as a freeze on a TV).
 */
const pending = new Map<string, () => string>();
let timer: ReturnType<typeof setTimeout> | undefined;

export function flushIdleSaves() {
  clearTimeout(timer);
  timer = undefined;
  for (const [key, make] of pending) {
    try { localStorage.setItem(key, make()); } catch { /* storage full or unavailable */ }
  }
  pending.clear();
}

export function idleSave(key: string, make: () => string, delayMs = 1500) {
  pending.set(key, make);
  clearTimeout(timer);
  timer = setTimeout(flushIdleSaves, delayMs);
  // Node (tests): a waiting save never keeps the process alive
  (timer as unknown as { unref?: () => void }).unref?.();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('pagehide', flushIdleSaves);
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushIdleSaves(); });
}
