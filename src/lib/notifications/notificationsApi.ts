import { parseNotification, parsePage, type AppNotification, type NotificationPage } from './types';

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
