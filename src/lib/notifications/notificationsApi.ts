import {
  parseNotification,
  parsePage,
  parsePrefs,
  type AppNotification,
  type NotificationPage,
  type NotificationPrefs,
} from './types';

const BASE = '/api/notifications';

async function request(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: unknown }).error;
    throw new Error(typeof message === 'string' ? message : 'Notification request failed.');
  }
  return data;
}

export async function fetchNotifications(cursor?: number | null, signal?: AbortSignal): Promise<NotificationPage> {
  const params = new URLSearchParams({ limit: '30' });
  if (cursor != null) params.set('cursor', String(cursor));
  return parsePage(await request(`${BASE}?${params.toString()}`, { signal }));
}

export async function patchNotification(id: string, patch: { read?: boolean }): Promise<AppNotification | null> {
  const data = await request(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseNotification((data as { notification?: unknown }).notification);
}

export async function markAllNotificationsRead(): Promise<void> {
  await request(`${BASE}/read-all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
}

/** Single place that opens the stream; same-origin, so the session cookie is sent. */
export function openNotificationStream(): EventSource | null {
  return typeof EventSource === 'undefined' ? null : new EventSource(`${BASE}/stream`);
}

/** Fired on `window` after prefs are saved so the layout re-reads the toast duration. */
export const PREFS_UPDATED_EVENT = 'notification-prefs-updated';

export async function fetchPrefs(signal?: AbortSignal): Promise<NotificationPrefs | null> {
  return parsePrefs(await request(`${BASE}/prefs`, { signal }));
}

export async function savePrefs(body: {
  prefs?: NotificationPrefs['prefs'];
  settings?: Partial<NotificationPrefs['settings']>;
}): Promise<NotificationPrefs> {
  const saved = parsePrefs(
    await request(`${BASE}/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  if (!saved) throw new Error('Unexpected notification settings response.');
  window.dispatchEvent(new Event(PREFS_UPDATED_EVENT));
  return saved;
}
