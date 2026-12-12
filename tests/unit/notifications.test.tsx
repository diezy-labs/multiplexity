// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import DashboardLayout from '@/client/DashboardLayout';
import { LibraryProvider } from '@/components/LibraryProvider';
import NotificationBell from '@/components/notifications/NotificationBell';
import { isSafeTargetUrl } from '@/lib/notifications/targetUrl';
import { parseNotification } from '@/lib/notifications/types';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 1;
  closed = false;
  onerror: (() => void) | null = null;
  listeners = new Map<string, ((e: MessageEvent) => void)[]>();
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(name: string, data: unknown) {
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const note = (over: Record<string, unknown> = {}) => ({
  id: 'n1', seq: 1, category: 'ops', eventType: 'receipt.denied', severity: 'critical',
  title: 'vm_service denied', body: 'Blocked by policy', sourceType: 'operation_receipt', sourceId: 'r1',
  targetUrl: '/activity?id=r1', caseId: null, environment: 'prod', groupKey: '', occurrences: 1,
  createdAt: new Date().toISOString(), readAt: null, doneAt: null, saved: false, ...over,
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

let listBody: unknown;
let prefsBody: unknown;
const toastOn = { delivery: { toast: true, os: false } };
let calls: { url: string; method: string }[];

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname + loc.search}</output>;
}

function mount(path = '/activity') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LibraryProvider>
        <DashboardLayout><Where /></DashboardLayout>
      </LibraryProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  FakeEventSource.instances = [];
  calls = [];
  listBody = { notifications: [note()], nextCursor: null, unreadCount: 1 };
  prefsBody = {};
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === '/api/notifications/prefs' && !init?.method) return json(prefsBody);
    if (url.startsWith('/api/notifications') && !init?.method) return json(listBody);
    if (url.startsWith('/api/notifications/')) return json({ notification: note({ readAt: '2026-12-12 10:00:00' }) });
    if (url === '/api/library/apps') return json({ apps: {} });
    return json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('target_url allowlist (mirror of stage_redact.rs)', () => {
  it.each(['http://x', 'https://x', '//x', '/\\x', 'javascript:alert(1)', '/activity?x=<script>', '/evil', '/activity?id=a b', '/activity?', '', '/chat\n'])('rejects %j', url => {
    expect(isSafeTargetUrl(url)).toBe(false);
  });
  it.each(['/activity?id=abc-123_X', '/chat?conversation=c1', '/board?card=k1&run=r2', '/', '/settings?section=policies'])('accepts %j', url => {
    expect(isSafeTargetUrl(url)).toBe(true);
  });
  it('drops malformed payloads', () => {
    expect(parseNotification({ id: 'x' })).toBeNull();
    expect(parseNotification({ ...note(), severity: 'bogus' })).toBeNull();
  });
});

describe('NotificationBell', () => {
  it('shows 9+ above 9 and keeps the accessible name', () => {
    const { rerender } = render(<NotificationBell unreadCount={3} open={false} onToggle={() => {}} />);
    expect(screen.getByRole('button', { name: 'Notification center' })).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    rerender(<NotificationBell unreadCount={10} open={false} onToggle={() => {}} />);
    expect(screen.getByText('9+')).toBeTruthy();
    rerender(<NotificationBell unreadCount={0} open={false} onToggle={() => {}} />);
    expect(screen.queryByText('0')).toBeNull();
  });
});

describe('Notification center in DashboardLayout', () => {
  it('opens a non-modal list panel, marks read with more than colour, closes on Escape, and renders text only', async () => {
    listBody = { notifications: [note({ title: '<img src=x onerror=alert(1)>' })], nextCursor: null, unreadCount: 1 };
    mount();
    await waitFor(() => expect(screen.getByText('1')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Notification center' }));
    const panel = await screen.findByRole('complementary', { name: 'Notifications panel' });
    expect(panel.querySelector('ul li')).toBeTruthy();
    expect(panel.getAttribute('aria-modal')).toBeNull();
    expect(panel.querySelector('img')).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeTruthy();
    expect(panel.textContent).toContain('Unread:');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Notifications panel' })).toBeNull());
  });

  it('navigates in the app for an allowed target and ignores an unsafe one', async () => {
    listBody = {
      notifications: [note({ id: 'a', seq: 2, title: 'Safe one' }), note({ id: 'b', seq: 1, title: 'Unsafe one', targetUrl: 'https://evil.example/x' })],
      nextCursor: null, unreadCount: 2,
    };
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    mount('/chat');
    fireEvent.click(await screen.findByRole('button', { name: 'Notification center' }));
    fireEvent.click(await screen.findByRole('button', { name: /Unsafe one/ }));
    expect(screen.getByTestId('where').textContent).toBe('/chat');
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /Safe one/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/activity?id=r1'));
    expect(calls.some(c => c.method === 'PATCH' && c.url === '/api/notifications/a')).toBe(true);
  });

  it('shows an empty state and no prefs controls', async () => {
    listBody = { notifications: [], nextCursor: null, unreadCount: 0 };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notification center' }));
    expect(await screen.findByText('No notifications yet')).toBeTruthy();
    expect(screen.queryByText(/preferences|do not disturb/i)).toBeNull();
  });

  it('toasts live warning and critical events, never an agent event on /chat, and skips info', async () => {
    mount('/chat');
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
    const es = FakeEventSource.instances[0];
    act(() => {
      es.emit('ready', { unreadCount: 1 });
      es.emit('notification', note({ id: 'w', seq: 5, severity: 'warning', category: 'ops', title: 'Timeout happened', ...toastOn }));
      es.emit('notification', note({ id: 'g', seq: 6, severity: 'critical', category: 'agent', title: 'Agent done loud', ...toastOn }));
      es.emit('notification', note({ id: 'i', seq: 7, severity: 'info', category: 'ops', title: 'Just info', ...toastOn }));
    });
    expect((await screen.findAllByText('Timeout happened')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Agent done loud')).toHaveLength(0);
    expect(screen.queryAllByText('Just info')).toHaveLength(0);
  });

  it('does not toast when the server says delivery.toast is off, or when there is no delivery (replay)', async () => {
    mount('/activity');
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
    const es = FakeEventSource.instances[0];
    act(() => {
      es.emit('notification', note({ id: 'd', seq: 8, severity: 'critical', title: 'Muted by DND', delivery: { toast: false, os: false } }));
      es.emit('notification', note({ id: 'r', seq: 9, severity: 'critical', title: 'Replayed row' }));
      es.emit('notification', note({ id: 'v', seq: 10, severity: 'critical', title: 'Allowed row', ...toastOn }));
    });
    expect((await screen.findAllByText('Allowed row')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('Muted by DND')).toHaveLength(0);
    expect(screen.queryAllByText('Replayed row')).toHaveLength(0);
  });

  it('uses the saved toast duration for the snackbar', async () => {
    prefsBody = { prefs: [], settings: { dndUntil: null, toastDurationMs: 1000, osOnlyWhenUnfocused: true, osContentLevel: 'generic' } };
    mount('/activity');
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
    await waitFor(() => expect(calls.some(c => c.url === '/api/notifications/prefs')).toBe(true));
    await act(async () => { await Promise.resolve(); });
    act(() => FakeEventSource.instances[0].emit('notification', note({ id: 't', seq: 11, severity: 'warning', title: 'Short toast', ...toastOn })));
    await screen.findAllByText('Short toast');
    await waitFor(() => expect(screen.queryAllByText('Short toast')).toHaveLength(0), { timeout: 3000 });
  });

  it('merges a re-published id: replaces the row, re-sorts by seq, counts unread only if the old row was read', async () => {
    listBody = {
      notifications: [
        note({ id: 'b', seq: 2, title: 'Row B', readAt: null }),
        note({ id: 'a', seq: 1, title: 'Row A', readAt: '2026-12-12 10:00:00' }),
      ],
      nextCursor: null, unreadCount: 1,
    };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notification center' }));
    const panel = await screen.findByRole('complementary', { name: 'Notifications panel' });
    await screen.findByText('Row A');
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
    const es = FakeEventSource.instances[0];
    const titles = () => Array.from(panel.querySelectorAll('.ui-notif-title')).map(el => el.textContent?.replace('Unread: ', ''));
    expect(titles()).toEqual(['Row B', 'Row A']);

    // Old row was read, merge makes it unread with a larger seq: +1 and moves to the top.
    act(() => es.emit('notification', note({ id: 'a', seq: 3, title: 'Row A', occurrences: 2, readAt: null })));
    await waitFor(() => expect(titles()).toEqual(['Row A', 'Row B']));
    expect(panel.querySelectorAll('li')).toHaveLength(2);
    expect(panel.textContent).toContain('×2');
    expect(screen.getByText('2', { selector: '.ui-notif-bell-badge span' })).toBeTruthy();

    // Old row was already unread: no further increment.
    act(() => es.emit('notification', note({ id: 'b', seq: 4, title: 'Row B', occurrences: 2, readAt: null })));
    await waitFor(() => expect(titles()).toEqual(['Row B', 'Row A']));
    expect(screen.getByText('2', { selector: '.ui-notif-bell-badge span' })).toBeTruthy();
  });

  it('drops a row announced as done, lowers the unread count and never toasts it', async () => {
    listBody = {
      notifications: [
        note({ id: 'off', seq: 2, severity: 'warning', title: 'Box is offline', readAt: null }),
        note({ id: 'keep', seq: 1, title: 'Other row', readAt: null }),
      ],
      nextCursor: null, unreadCount: 2,
    };
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notification center' }));
    const panel = await screen.findByRole('complementary', { name: 'Notifications panel' });
    await screen.findByText('Box is offline');
    await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
    const es = FakeEventSource.instances[0];
    expect(screen.getByText('2', { selector: '.ui-notif-bell-badge span' })).toBeTruthy();
    act(() => es.emit('notification', note({
      id: 'off', seq: 3, severity: 'warning', title: 'Box is offline', readAt: null,
      doneAt: '2026-12-12 10:00:00', delivery: { toast: false, os: false },
    })));
    await waitFor(() => expect(screen.queryByText('Box is offline')).toBeNull());
    expect(panel.querySelectorAll('li')).toHaveLength(1);
    expect(screen.getByText('1', { selector: '.ui-notif-bell-badge span' })).toBeTruthy();
    expect(screen.queryByText('Box is offline', { selector: '[role="status"] *' })).toBeNull();
  });

  it('closes the one EventSource on unmount, resyncs on `resync`, and backs off after a closed error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { unmount } = mount();
      await waitFor(() => expect(FakeEventSource.instances.length).toBe(1));
      const first = FakeEventSource.instances[0];
      expect(first.url).toBe('/api/notifications/stream');
      const before = calls.filter(c => c.url.startsWith('/api/notifications?')).length;
      await act(async () => {
        first.emit('resync', {});
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(first.closed).toBe(true);
      expect(calls.filter(c => c.url.startsWith('/api/notifications?')).length).toBeGreaterThan(before);
      expect(FakeEventSource.instances.length).toBe(2);
      const second = FakeEventSource.instances[1];
      await act(async () => {
        second.readyState = 2;
        second.onerror?.();
        await vi.advanceTimersByTimeAsync(1100);
      });
      expect(FakeEventSource.instances.length).toBe(3);
      unmount();
      expect(FakeEventSource.instances[2].closed).toBe(true);
      const count = FakeEventSource.instances.length;
      await vi.advanceTimersByTimeAsync(40_000);
      expect(FakeEventSource.instances.length).toBe(count);
    } finally {
      vi.useRealTimers();
    }
  });
});
