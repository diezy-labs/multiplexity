import { Badge, type BadgeTone, type McpIconName } from '@/components/ui';
import type { AppNotification, NotificationSeverity } from '@/lib/notifications/types';

const SEVERITY: Record<NotificationSeverity, { label: string; tone: BadgeTone; icon: McpIconName }> = {
  info: { label: 'Info', tone: 'neutral', icon: 'info' },
  success: { label: 'Success', tone: 'success', icon: 'check-circle-filled' },
  warning: { label: 'Warning', tone: 'warning', icon: 'warning' },
  critical: { label: 'Critical', tone: 'danger', icon: 'warning' },
};

/** SQLite CURRENT_TIMESTAMP is UTC without a zone marker. */
export function parseCreatedAt(value: string): number {
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

export function formatAge(createdAt: string, now: number = Date.now()): string {
  const then = parseCreatedAt(createdAt);
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export default function NotificationItem({
  notification,
  onOpen,
}: {
  notification: AppNotification;
  onOpen: (notification: AppNotification) => void;
}) {
  const unread = !notification.readAt;
  const meta = SEVERITY[notification.severity];
  return (
    <li className="ui-notif-item" data-unread={unread ? 'true' : undefined}>
      <button type="button" className="ui-notif-item-btn" onClick={() => onOpen(notification)}>
        <span className="ui-notif-meta">
          {unread && <span aria-hidden="true" className="ui-notif-dot" />}
          <Badge tone={meta.tone} iconName={meta.icon}>{meta.label}</Badge>
          <span className="ui-notif-cat">{notification.category}</span>
          {notification.occurrences > 1 && <span className="ui-notif-cat">×{notification.occurrences}</span>}
          <span className="ui-notif-time">{formatAge(notification.createdAt)}</span>
        </span>
        <span className="ui-notif-title">
          {unread && <span className="sr-only">Unread: </span>}
          {notification.title}
        </span>
        {notification.body && <span className="ui-notif-body">{notification.body}</span>}
      </button>
    </li>
  );
}

