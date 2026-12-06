import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';
import { IconButton } from './IconButton';

export type SnackbarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface SnackbarOptions {
  message: string;
  tone?: SnackbarTone;
  icon?: McpIconName;
  /** 0 = stays until dismissed. */
  durationMs?: number;
  action?: { label: string; onClick: () => void };
  /** Lets a consumer match a toast to an Operation Receipt. */
  receiptId?: string;
  /** true ignores durationMs. Defaults to true for tone 'danger' or when an action is set. */
  persistent?: boolean;
}

export interface SnackbarItem extends SnackbarOptions {
  id: number;
}

export interface SnackbarEvictInfo {
  id: number;
  message: string;
  tone: SnackbarTone;
  receiptId?: string;
  reason: 'overflow' | 'timeout' | 'dismiss';
}

export interface SnackbarProviderProps {
  children: ReactNode;
  /** Most toasts shown at once; older ones are evicted. */
  maxVisible?: number;
  defaultDurationMs?: number;
  /** Called for 'overflow' and 'timeout' evictions only, not for user dismissals. */
  onEvict?: (info: SnackbarEvictInfo) => void;
}

interface SnackbarContextValue {
  notify: (options: SnackbarOptions) => number;
  dismiss: (id: number) => void;
  /** Toasts evicted by overflow since the stack was last empty. */
  overflowCount: number;
}

const DEFAULT_MAX_VISIBLE = 3;
const DEFAULT_DURATION_MS = 4500;

const DEFAULT_ICON: Record<SnackbarTone, McpIconName> = {
  neutral: 'info',
  accent: 'info',
  success: 'check-circle-filled',
  warning: 'warning',
  danger: 'warning',
};

const SnackbarContext = createContext<SnackbarContextValue>({
  notify: () => 0,
  dismiss: () => {},
  overflowCount: 0,
});

function isPersistent(item: SnackbarOptions): boolean {
  return item.persistent ?? (item.tone === 'danger' || !!item.action);
}

/** Global hook to emit non-blocking snackbars from any client page or panel. */
export function useSnackbar() {
  return useContext(SnackbarContext);
}

/** Visual snackbar toast capsule. Screen readers hear it through the provider's persistent live regions. */
export function Snackbar({
  item,
  onDismiss,
  defaultDurationMs = DEFAULT_DURATION_MS,
}: {
  item: SnackbarItem;
  onDismiss: (id: number, reason: SnackbarEvictInfo['reason']) => void;
  defaultDurationMs?: number;
}) {
  const tone = item.tone ?? 'neutral';
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const duration = item.durationMs ?? defaultDurationMs;
    if (isPersistent(item) || duration <= 0 || paused) return;
    const timer = window.setTimeout(() => onDismiss(item.id, 'timeout'), duration);
    return () => window.clearTimeout(timer);
  }, [item, defaultDurationMs, paused, onDismiss]);

  return (
    <div
      data-tone={tone}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="ui-snackbar"
    >
      <span className="ui-snackbar-icon" aria-hidden="true">
        <AppIcon name={item.icon ?? DEFAULT_ICON[tone]} size={16} />
      </span>
      <span className="ui-snackbar-msg">{item.message}</span>
      {item.action && (
        <button
          type="button"
          className="ui-snackbar-action"
          onClick={() => {
            item.action?.onClick();
            onDismiss(item.id, 'dismiss');
          }}
        >
          {item.action.label}
        </button>
      )}
      <IconButton
        icon="x-small"
        size="sm"
        variant="ghost"
        ariaLabel="Dismiss notification"
        onClick={() => onDismiss(item.id, 'dismiss')}
      />
    </div>
  );
}

let nextToastId = 1;

/** Root provider mounting a persistent bottom-right snackbar notification region. */
export function SnackbarProvider({
  children,
  maxVisible = DEFAULT_MAX_VISIBLE,
  defaultDurationMs = DEFAULT_DURATION_MS,
  onEvict,
}: SnackbarProviderProps) {
  const [items, setItems] = useState<SnackbarItem[]>([]);
  const [overflowCount, setOverflowCount] = useState(0);
  const [announce, setAnnounce] = useState<{ id: number; text: string; alert: boolean }[]>([]);
  const itemsRef = useRef<SnackbarItem[]>([]);
  const onEvictRef = useRef(onEvict);
  useEffect(() => {
    onEvictRef.current = onEvict;
  }, [onEvict]);

  const commit = useCallback((next: SnackbarItem[]) => {
    itemsRef.current = next;
    setItems(next);
    if (next.length === 0) setOverflowCount(0);
  }, []);

  const remove = useCallback(
    (id: number, reason: SnackbarEvictInfo['reason']) => {
      const gone = itemsRef.current.find((item) => item.id === id);
      if (!gone) return;
      commit(itemsRef.current.filter((item) => item.id !== id));
      setAnnounce((prev) => prev.filter((a) => a.id !== id));
      if (reason !== 'dismiss') {
        onEvictRef.current?.({ id, message: gone.message, tone: gone.tone ?? 'neutral', receiptId: gone.receiptId, reason });
      }
    },
    [commit],
  );

  const dismiss = useCallback((id: number) => remove(id, 'dismiss'), [remove]);

  const notify = useCallback(
    (options: SnackbarOptions) => {
      const id = nextToastId++;
      const limit = Math.max(1, maxVisible);
      const all = [...itemsRef.current, { ...options, id }];
      const evicted = all.slice(0, Math.max(0, all.length - limit));
      commit(all.slice(evicted.length));
      if (evicted.length) setOverflowCount((n) => n + evicted.length);
      for (const gone of evicted) {
        onEvictRef.current?.({ id: gone.id, message: gone.message, tone: gone.tone ?? 'neutral', receiptId: gone.receiptId, reason: 'overflow' });
      }
      // One keyed node per announcement, so identical text and same-tick notifies are each announced.
      const evictedIds = new Set(evicted.map((gone) => gone.id));
      setAnnounce((prev) => [...prev.filter((a) => !evictedIds.has(a.id)), { id, text: options.message, alert: options.tone === 'danger' }]);
      return id;
    },
    [commit, maxVisible],
  );

  const value = useMemo(() => ({ notify, dismiss, overflowCount }), [notify, dismiss, overflowCount]);

  return (
    <SnackbarContext.Provider value={value}>
      {children}
      <div role="region" aria-label="Notifications" className="ui-snackbar-region">
        <div role="status" className="ui-snackbar-live">
          {announce.filter((a) => !a.alert).map((a) => <span key={a.id}>{a.text}</span>)}
        </div>
        <div role="alert" className="ui-snackbar-live">
          {announce.filter((a) => a.alert).map((a) => <span key={a.id}>{a.text}</span>)}
        </div>
        {items.map((item) => (
          <Snackbar key={item.id} item={item} onDismiss={remove} defaultDurationMs={defaultDurationMs} />
        ))}
        {overflowCount > 0 && (
          <span className="ui-snackbar-more">
            <span aria-hidden="true">+{overflowCount}</span>
            <span className="ui-snackbar-live">{overflowCount} more {overflowCount === 1 ? 'notification' : 'notifications'}</span>
          </span>
        )}
      </div>
    </SnackbarContext.Provider>
  );
}
