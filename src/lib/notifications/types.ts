export type NotificationSeverity = 'info' | 'success' | 'warning' | 'critical';
export type NotificationCategory = 'ops' | 'guard' | 'agent' | 'board' | 'job' | 'connection' | 'system';

/** Notification `N` as returned by /api/notifications (camelCase). */
export interface AppNotification {
  id: string;
  seq: number;
  category: NotificationCategory;
  eventType: string;
  severity: NotificationSeverity;
  title: string;
  body: string;
  sourceType: string;
  sourceId: string;
  targetUrl: string;
  caseId: string | null;
  environment: string;
  groupKey: string;
  occurrences: number;
  createdAt: string;
  readAt: string | null;
  doneAt: string | null;
  saved: boolean;
}

export interface NotificationPage {
  notifications: AppNotification[];
  nextCursor: number | null;
  unreadCount: number;
}

const SEVERITIES: readonly string[] = ['info', 'success', 'warning', 'critical'];
const CATEGORIES: readonly string[] = ['ops', 'guard', 'agent', 'board', 'job', 'connection', 'system'];

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const nullableStr = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** Validates one untrusted payload; returns null when it is not a usable notification. */
export function parseNotification(value: unknown): AppNotification | null {
  if (!value || typeof value !== 'object') return null;
  const n = value as Record<string, unknown>;
  if (typeof n.id !== 'string' || !n.id || typeof n.seq !== 'number') return null;
  if (!SEVERITIES.includes(String(n.severity)) || !CATEGORIES.includes(String(n.category))) return null;
  return {
    id: n.id,
    seq: n.seq,
    category: n.category as NotificationCategory,
    eventType: str(n.eventType),
    severity: n.severity as NotificationSeverity,
    title: str(n.title),
    body: str(n.body),
    sourceType: str(n.sourceType),
    sourceId: str(n.sourceId),
    targetUrl: str(n.targetUrl),
    caseId: nullableStr(n.caseId),
    environment: str(n.environment),
    groupKey: str(n.groupKey),
    occurrences: typeof n.occurrences === 'number' ? n.occurrences : 1,
    createdAt: str(n.createdAt),
    readAt: nullableStr(n.readAt),
    doneAt: nullableStr(n.doneAt),
    saved: n.saved === true,
  };
}

export function parsePage(value: unknown): NotificationPage {
  const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const rows = Array.isArray(data.notifications) ? data.notifications : [];
  return {
    notifications: rows.map(parseNotification).filter((n): n is AppNotification => n !== null),
    nextCursor: typeof data.nextCursor === 'number' ? data.nextCursor : null,
    unreadCount: typeof data.unreadCount === 'number' ? data.unreadCount : 0,
  };
}
