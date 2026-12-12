'use client';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { IconButton } from '@/components/ui/IconButton';

const PROBE_URL = '/api/notifications/unread-count';
const PROBE_INTERVAL_MS = 15_000;
const PROBE_TIMEOUT_MS = 8_000;
// Several failures in a row, so one blip or a 30-minute SSE reconnect never shows "down".
export const DOWN_AFTER_FAILURES = 3;
const DISMISS_KEY = 'mx.connection-banner.dismissed';

type Kind = 'offline' | 'session' | 'down';
type Probe = 'ok' | 'unauthorized' | 'fail';

const COPY: Record<Kind, string> = {
  offline: 'You are offline. Data on this page may be out of date.',
  session: 'Your session has expired. Sign in again to keep data current.',
  down: 'Cannot reach the server. Check your VPN or network. Retrying.',
};

// Full class names so Tailwind can see them statically.
const TONE_CLASS = {
  warning: 'bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)]',
  danger: 'bg-[var(--ui-danger-soft)] text-[var(--ui-danger-fg)]',
} as const;

function subscribe(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => { window.removeEventListener('online', notify); window.removeEventListener('offline', notify); };
}

function readDismissed(): Kind[] {
  try { return JSON.parse(sessionStorage.getItem(DISMISS_KEY) ?? '[]') as Kind[]; } catch { return []; }
}

async function probe(): Promise<Probe> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(PROBE_URL, { signal: ctl.signal, credentials: 'same-origin' });
    if (res.status === 401) return 'unauthorized';
    return res.ok ? 'ok' : 'fail';
  } catch {
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

/** Polls the lightweight unread-count endpoint; backend is "down" only after consecutive failures. */
function useBackendState(enabled: boolean, onOk: () => void): 'up' | 'session' | 'down' {
  const [state, setState] = useState<'up' | 'session' | 'down'>('up');
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    // A hidden tab stops probing; it resumes at once when the tab is shown again.
    const schedule = () => {
      if (!stopped && !document.hidden) timer = setTimeout(tick, PROBE_INTERVAL_MS);
    };
    const tick = async () => {
      if (running || document.hidden) return;
      running = true;
      const result = await probe();
      running = false;
      if (stopped) return;
      failures = result === 'fail' ? failures + 1 : 0;
      if (result === 'unauthorized') setState('session');
      else if (result === 'ok') { setState('up'); onOk(); }
      else if (failures >= DOWN_AFTER_FAILURES) setState('down');
      schedule();
    };
    const onVisibility = () => {
      if (document.hidden) { clearTimeout(timer); return; }
      clearTimeout(timer);
      void tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void tick();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [enabled, onOk]);
  return enabled ? state : 'up';
}

/** Shared offline / session-expired / backend-down indicator. One banner at a time; offline wins. */
export default function ConnectionBanner() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const [dismissed, setDismissed] = useState<Kind[]>(readDismissed);
  // A healthy probe ends the incident, so the next one shows its banner again.
  const resetDismissed = useCallback(() => {
    setDismissed(current => (current.length ? [] : current));
    try { sessionStorage.removeItem(DISMISS_KEY); } catch { /* storage unavailable */ }
  }, []);
  const backend = useBackendState(online, resetDismissed);
  const kind: Kind | null = !online ? 'offline' : backend === 'up' ? null : backend;
  if (!kind || dismissed.includes(kind)) return null;
  const dismiss = () => {
    const next = [...dismissed, kind];
    setDismissed(next);
    try { sessionStorage.setItem(DISMISS_KEY, JSON.stringify(next)); } catch { /* storage unavailable: dismiss for this mount only */ }
  };
  const tone = kind === 'down' ? TONE_CLASS.danger : TONE_CLASS.warning;
  return (
    <div
      role={kind === 'down' ? 'alert' : 'status'}
      className={`flex shrink-0 items-center justify-between gap-2 border-b border-[var(--ui-border)] px-4 py-1.5 text-xs ${tone}`}
    >
      <span>{COPY[kind]}</span>
      <IconButton icon="x-small" size="sm" variant="ghost" ariaLabel="Dismiss connection banner" onClick={dismiss} />
    </div>
  );
}
