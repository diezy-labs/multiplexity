'use client';
import { useSyncExternalStore } from 'react';

function subscribe(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => { window.removeEventListener('online', notify); window.removeEventListener('offline', notify); };
}

/** Shared offline/stale indicator shown when the browser loses its network connection. */
export default function ConnectionBanner() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  if (online) return null;
  return <div role="status" className="shrink-0 border-b border-[var(--ui-border)] bg-[var(--ui-warning-soft)] px-4 py-1.5 text-xs text-[var(--ui-warning-fg)]">You are offline. Data on this page may be out of date.</div>;
}
