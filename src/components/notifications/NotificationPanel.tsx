import { useEffect, useRef } from 'react';
import { AppIcon, Button, EmptyState, Skeleton } from '@/components/ui';
import type { NotificationsApi } from '@/lib/notifications/useNotifications';
import type { AppNotification } from '@/lib/notifications/types';
import NotificationItem from './NotificationItem';

export interface NotificationPanelProps {
  notifications: NotificationsApi;
  onClose: () => void;
  onOpenItem: (notification: AppNotification) => void;
}

/** Non-modal dock panel. Escape is handled by the dock owner (DashboardLayout). */
export default function NotificationPanel({ notifications, onClose, onOpenItem }: NotificationPanelProps) {
  const { items, status, unreadCount, hasMore } = notifications;
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    return () => {
      document.querySelector<HTMLElement>('[data-notif-bell] button')?.focus();
    };
  }, []);

  return (
    <aside aria-label="Notifications panel" className="floating-popover-panel dock-reveal-panel ui-notif-panel">
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2 border-b border-[var(--ui-border)]">
        <h2 className="inline-flex items-center gap-2 text-xs font-semibold">
          <AppIcon name="notification" size={14} className="text-[var(--ui-brand)]" />
          Notifications
        </h2>
        <span className="inline-flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={unreadCount === 0} onClick={() => void notifications.markAllRead()}>
            Mark all read
          </Button>
          <button ref={closeRef} type="button" aria-label="Close notifications panel" onClick={onClose} className="chat-msg-icon-btn">
            <AppIcon name="x-small" size={14} />
          </button>
        </span>
      </div>
      <div className="ui-notif-scroll">
        {status === 'loading' ? (
          <div className="p-3"><Skeleton variant="card" label="Loading notifications…" /></div>
        ) : status === 'error' && !items.length ? (
          <EmptyState
            icon={<AppIcon name="warning" size={18} />}
            title="Could not load notifications"
            action={<Button variant="ghost" size="sm" onClick={() => void notifications.refresh()}>Retry</Button>}
          />
        ) : !items.length ? (
          <EmptyState
            icon={<AppIcon name="notification" size={18} />}
            title="No notifications yet"
            description="Denied or timed-out operations and finished agent runs appear here."
          />
        ) : (
          <ul className="ui-notif-list">
            {items.map(item => (
              <NotificationItem key={item.id} notification={item} onOpen={onOpenItem} />
            ))}
          </ul>
        )}
        {hasMore && status === 'ready' && (
          <div className="p-2 flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => void notifications.loadMore()}>Load more</Button>
          </div>
        )}
      </div>
    </aside>
  );
}
