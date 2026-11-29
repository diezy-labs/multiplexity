import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';
import { IconButton } from './IconButton';

export type SnackbarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface SnackbarOptions {
  message: string;
  tone?: SnackbarTone;
  icon?: McpIconName;
  durationMs?: number;
  action?: { label: string; onClick: () => void };
}

export interface SnackbarItem extends SnackbarOptions {
  id: number;
}

interface SnackbarContextValue {
  notify: (options: SnackbarOptions) => number;
  dismiss: (id: number) => void;
}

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
});

/** Global hook to emit non-blocking snackbars from any client page or panel. */
export function useSnackbar() {
  return useContext(SnackbarContext);
}

/** Single accessible snackbar toast capsule matching FigCraft Page 11 spec. */
export function Snackbar({
  item,
  onDismiss,
}: {
  item: SnackbarItem;
  onDismiss: (id: number) => void;
}) {
  const tone = item.tone ?? 'neutral';
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const duration = item.durationMs ?? 4500;
    if (duration <= 0 || paused) return;
    const timer = window.setTimeout(() => onDismiss(item.id), duration);
    return () => window.clearTimeout(timer);
  }, [item.id, item.durationMs, paused, onDismiss]);

  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      aria-live={tone === 'danger' ? 'assertive' : 'polite'}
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
            onDismiss(item.id);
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
        onClick={() => onDismiss(item.id)}
      />
    </div>
  );
}

let nextToastId = 1;

/** Root provider mounting a persistent bottom-right snackbar notification region. */
export function SnackbarProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<SnackbarItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback((options: SnackbarOptions) => {
    const id = nextToastId++;
    setItems((prev) => [...prev.slice(-2), { ...options, id }]);
    return id;
  }, []);

  return (
    <SnackbarContext.Provider value={{ notify, dismiss }}>
      {children}
      <div role="region" aria-label="Notifications" className="ui-snackbar-region">
        {items.map((item) => (
          <Snackbar key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </SnackbarContext.Provider>
  );
}
