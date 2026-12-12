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
  /** Only on live stream events: what the user's prefs allow outside the inbox. Absent on list/replay rows. */
  delivery?: { toast: boolean; os: boolean };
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
    delivery: parseDelivery(n.delivery),
  };
}

function parseDelivery(value: unknown): AppNotification['delivery'] {
  if (!value || typeof value !== 'object') return undefined;
  const d = value as Record<string, unknown>;
  return { toast: d.toast === true, os: d.os === true };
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

export interface CategoryPref {
  category: NotificationCategory;
  toast: boolean;
  inbox: boolean;
  os: boolean;
  minSeverity: NotificationSeverity;
}

export interface NotificationSettingsData {
  dndUntil: string | null;
  toastDurationMs: number | null;
  osOnlyWhenUnfocused: boolean;
  osContentLevel: 'generic' | 'detailed';
}

export interface NotificationPrefs {
  prefs: CategoryPref[];
  settings: NotificationSettingsData;
  /** True only when the desktop host can show OS notifications; the web server reports false. */
  osAvailable: boolean;
}

export const NOTIFICATION_CATEGORIES = CATEGORIES as readonly NotificationCategory[];
export const NOTIFICATION_SEVERITIES = SEVERITIES as readonly NotificationSeverity[];

/** Validates GET/PUT /api/notifications/prefs; null when the shape is unusable. */
export function parsePrefs(value: unknown): NotificationPrefs | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  const settings = data.settings;
  if (!Array.isArray(data.prefs) || !settings || typeof settings !== 'object') return null;
  const prefs: CategoryPref[] = [];
  for (const row of data.prefs) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (!CATEGORIES.includes(String(r.category)) || !SEVERITIES.includes(String(r.minSeverity))) continue;
    prefs.push({
      category: r.category as NotificationCategory,
      toast: r.toast === true,
      inbox: r.inbox === true,
      os: r.os === true,
      minSeverity: r.minSeverity as NotificationSeverity,
    });
  }
  const s = settings as Record<string, unknown>;
  return {
    prefs,
    osAvailable: data.osAvailable === true,
    settings: {
      dndUntil: nullableStr(s.dndUntil),
      toastDurationMs: typeof s.toastDurationMs === 'number' ? s.toastDurationMs : null,
      osOnlyWhenUnfocused: s.osOnlyWhenUnfocused !== false,
      osContentLevel: s.osContentLevel === 'detailed' ? 'detailed' : 'generic',
    },
  };
}
