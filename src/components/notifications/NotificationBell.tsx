import { Badge, IconButton, Tooltip } from '@/components/ui';

const BADGE_MAX = 9;

export function badgeText(count: number): string {
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
}

export interface NotificationBellProps {
  unreadCount: number;
  open: boolean;
  onToggle: () => void;
}

/** Top bar bell: IconButton + count Badge; the label stays "Notification center", the count is in the description. */
export default function NotificationBell({ unreadCount, open, onToggle }: NotificationBellProps) {
  const describedBy = unreadCount > 0 ? 'ui-notif-bell-count' : undefined;
  return (
    <Tooltip content="Notification center" side="bottom">
      <span className="ui-notif-bell" data-notif-bell>
        <IconButton
          icon="notification"
          ariaLabel="Notification center"
          aria-expanded={open}
          aria-pressed={open}
          aria-describedby={describedBy}
          onClick={onToggle}
        />
        {unreadCount > 0 && (
          <>
            <Badge tone="accent" className="ui-notif-bell-badge" aria-hidden="true">
              {badgeText(unreadCount)}
            </Badge>
            <span id="ui-notif-bell-count" className="sr-only">
              {unreadCount} unread {unreadCount === 1 ? 'notification' : 'notifications'}
            </span>
          </>
        )}
      </span>
    </Tooltip>
  );
}
