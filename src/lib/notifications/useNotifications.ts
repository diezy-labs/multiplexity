import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PREFS_UPDATED_EVENT,
  fetchNotifications,
  fetchPrefs,
  markAllNotificationsRead,
  openNotificationStream,
  patchNotification,
} from './notificationsApi';
import { parseNotification, type AppNotification } from './types';

export type NotificationsStatus = 'loading' | 'ready' | 'error';

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
const EVENT_SOURCE_CLOSED = 2;

export interface UseNotificationsOptions {
  /** Called once for each notification first seen on the live stream. */
  onIncoming?: (notification: AppNotification) => void;
}

export interface NotificationsApi {
  items: AppNotification[];
  unreadCount: number;
  status: NotificationsStatus;
  /** Saved toast duration, or null for the Snackbar default. */
  toastDurationMs: number | null;
  hasMore: boolean;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  markRead: (id: string, read: boolean) => Promise<void>;
  markAllRead: () => Promise<void>;
}

function upsert(list: AppNotification[], next: AppNotification): AppNotification[] {
  const rest = list.filter(item => item.id !== next.id);
  return [...rest, next].sort((a, b) => b.seq - a.seq);
}

/** One EventSource per mount: closed on unmount, backoff reconnect, full resync on `resync`. */
export function useNotifications({ onIncoming }: UseNotificationsOptions = {}): NotificationsApi {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [status, setStatus] = useState<NotificationsStatus>('loading');
  const [toastDurationMs, setToastDurationMs] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const incomingRef = useRef(onIncoming);
  incomingRef.current = onIncoming;
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const page = await fetchNotifications();
      if (!aliveRef.current) return;
      setItems(page.notifications.filter(n => !n.doneAt));
      setNextCursor(page.nextCursor);
      setUnreadCount(page.unreadCount);
      setStatus('ready');
    } catch {
      if (aliveRef.current) setStatus(current => (current === 'ready' ? current : 'error'));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetchPrefs()
        .then(prefs => {
          if (alive && prefs) setToastDurationMs(prefs.settings.toastDurationMs);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener(PREFS_UPDATED_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(PREFS_UPDATED_EVENT, load);
    };
  }, []);

  const loadMore = useCallback(async () => {
    if (nextCursor == null) return;
    try {
      const page = await fetchNotifications(nextCursor);
      if (!aliveRef.current) return;
      setItems(current => page.notifications.filter(n => !n.doneAt).reduce(upsert, current));
      setNextCursor(page.nextCursor);
      setUnreadCount(page.unreadCount);
    } catch {
      // Keep the current list; the user can press the button again.
    }
  }, [nextCursor]);

  useEffect(() => {
    aliveRef.current = true;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    // A fresh connection has no Last-Event-ID, so the list is reloaded once it is ready.
    let needsResync = true;

    const schedule = () => {
      if (!aliveRef.current) return;
      needsResync = true;
      const delay = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
      attempt += 1;
      timer = setTimeout(connect, delay);
    };

    function connect() {
      if (!aliveRef.current) return;
      const es = openNotificationStream();
      if (!es) return;
      source = es;
      es.addEventListener('ready', event => {
        attempt = 0;
        const data = parseJson((event as MessageEvent).data);
        if (typeof data?.unreadCount === 'number') setUnreadCount(data.unreadCount);
        if (needsResync) {
          needsResync = false;
          void refresh();
        }
      });
      es.addEventListener('notification', event => {
        const notification = parseNotification(parseJson((event as MessageEvent).data));
        if (!notification) return;
        const known = itemsRef.current.find(item => item.id === notification.id);
        // A done row (e.g. a VM that came back) leaves the list; it never toasts.
        if (notification.doneAt) {
          if (!known) void refresh();
          else {
            setItems(current => current.filter(item => item.id !== notification.id));
            if (!known.readAt) setUnreadCount(count => Math.max(0, count - 1));
          }
          return;
        }
        setItems(current => upsert(current, notification));
        if (!notification.readAt && !notification.doneAt && (!known || known.readAt)) {
          setUnreadCount(count => count + 1);
        }
        if (!known) incomingRef.current?.(notification);
      });
      es.addEventListener('resync', () => {
        es.close();
        source = null;
        needsResync = false;
        void refresh().finally(() => {
          timer = setTimeout(connect, 0);
        });
      });
      es.onerror = () => {
        // CONNECTING: the browser retries itself and sends Last-Event-ID. CLOSED: back off ourselves.
        if (es.readyState === EVENT_SOURCE_CLOSED) {
          es.close();
          source = null;
          schedule();
        }
      };
    }

    void refresh();
    connect();
    return () => {
      aliveRef.current = false;
      if (timer) clearTimeout(timer);
      source?.close();
      source = null;
    };
  }, [refresh]);

  const markRead = useCallback(
    async (id: string, read: boolean) => {
      const target = itemsRef.current.find(item => item.id === id);
      if (!target || Boolean(target.readAt) === read) return;
      const stamp = read ? new Date().toISOString() : null;
      setItems(current => current.map(item => (item.id === id ? { ...item, readAt: stamp } : item)));
      setUnreadCount(count => Math.max(0, count + (read ? -1 : 1)));
      try {
        await patchNotification(id, { read });
      } catch {
        await refresh();
      }
    },
    [refresh],
  );

  const markAllRead = useCallback(async () => {
    const stamp = new Date().toISOString();
    setItems(current => current.map(item => (item.readAt ? item : { ...item, readAt: stamp })));
    setUnreadCount(0);
    try {
      await markAllNotificationsRead();
    } catch {
      await refresh();
    }
  }, [refresh]);

  return { items, unreadCount, status, toastDurationMs, hasMore: nextCursor != null, refresh, loadMore, markRead, markAllRead };
}

function parseJson(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
