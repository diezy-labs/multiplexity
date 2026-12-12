// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotificationSettings from '@/components/NotificationSettings';
import SettingsPage from '@/pages/Settings';
import { SnackbarProvider } from '@/components/ui';
import { parsePrefs } from '@/lib/notifications/types';

const CATEGORIES = ['ops', 'guard', 'agent', 'board', 'job', 'connection', 'system'];
const row = (category: string, over: Record<string, unknown> = {}) => ({
  category, toast: true, inbox: true, os: false, minSeverity: 'info', ...over,
});
const settings = (over: Record<string, unknown> = {}) => ({
  dndUntil: null, toastDurationMs: null, osOnlyWhenUnfocused: true, osContentLevel: 'generic', ...over,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let getBody: unknown;
let puts: Record<string, unknown>[];
let putStatus: number;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  getBody = { prefs: CATEGORIES.map(c => row(c)), settings: settings() };
  puts = [];
  putStatus = 200;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/notifications/prefs' && init?.method === 'PUT') {
      if (putStatus !== 200) return json({ error: 'toast requires inbox.' }, putStatus);
      const body = JSON.parse(String(init.body)) as { prefs: ReturnType<typeof row>[]; settings: Record<string, unknown> };
      puts.push(body);
      return json({ ...(getBody as object), prefs: body.prefs, settings: settings(body.settings) });
    }
    if (url === '/api/notifications/prefs') return json(getBody);
    return json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () => render(<SnackbarProvider><NotificationSettings /></SnackbarProvider>);

describe('parsePrefs', () => {
  it('drops unknown categories and rejects a missing settings object', () => {
    expect(parsePrefs({ prefs: [] })).toBeNull();
    const parsed = parsePrefs({ prefs: [row('ops'), row('bogus')], settings: settings() });
    expect(parsed?.prefs.map(p => p.category)).toEqual(['ops']);
  });
});

describe('NotificationSettings', () => {
  it('renders every category and no Desktop column in the web build', async () => {
    mount();
    expect(await screen.findByRole('switch', { name: 'Operations notification list' })).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(8);
    expect(screen.queryByRole('columnheader', { name: 'Desktop' })).toBeNull();
    expect(screen.queryByRole('switch', { name: /desktop/i })).toBeNull();
    expect(screen.getByText('Toasts show only for warning and critical notifications.')).toBeTruthy();
  });

  it('shows the Desktop column and focus switch when the host can notify, and saves them', async () => {
    getBody = { prefs: CATEGORIES.map(c => row(c)), settings: settings(), osAvailable: true };
    mount();
    expect(await screen.findByRole('columnheader', { name: 'Desktop' })).toBeTruthy();
    const ops = screen.getByRole('switch', { name: 'Operations desktop' }) as HTMLInputElement;
    expect(ops.checked).toBe(false);
    fireEvent.click(ops);
    fireEvent.click(screen.getByRole('switch', { name: 'Desktop alerts only when the app is in the background' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save notification settings' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const saved = puts[0].prefs as ReturnType<typeof row>[];
    expect(saved.find(p => p.category === 'ops')?.os).toBe(true);
    expect(saved.filter(p => p.os)).toHaveLength(1);
    expect((puts[0].settings as { osOnlyWhenUnfocused: boolean }).osOnlyWhenUnfocused).toBe(false);
    expect(await screen.findByRole('columnheader', { name: 'Desktop' })).toBeTruthy();
  });

  it('locks the toast to the list and saves the rows with os unchanged', async () => {
    mount();
    const list = await screen.findByRole('switch', { name: 'Agent notification list' });
    fireEvent.click(list);
    const toast = screen.getByRole('switch', { name: 'Agent toast' }) as HTMLInputElement;
    expect(toast.disabled).toBe(true);
    expect(toast.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save notification settings' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const agent = (puts[0].prefs as ReturnType<typeof row>[]).find(p => p.category === 'agent');
    expect(agent).toMatchObject({ inbox: false, toast: false, os: false });
    expect(await screen.findByText('Notification settings saved.')).toBeTruthy();
  });

  it('sets do-not-disturb from a preset and resumes it', async () => {
    mount();
    fireEvent.click(await screen.findByRole('combobox', { name: 'Pause toasts for' }));
    fireEvent.click(await screen.findByRole('option', { name: '4 hours' }));
    expect(await screen.findByText(/Toasts are paused until/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save notification settings' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    const until = Date.parse(String((puts[0].settings as { dndUntil: string }).dndUntil));
    expect(until - Date.now()).toBeGreaterThan(3.9 * 3_600_000);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save notification settings' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect((puts[1].settings as { dndUntil: unknown }).dndUntil).toBeNull();
  });

  it('shows the server error when saving fails', async () => {
    putStatus = 400;
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Save notification settings' }));
    expect(await screen.findByText('toast requires inbox.')).toBeTruthy();
  });

  it('shows a load error', async () => {
    getBody = { nope: true };
    mount();
    expect(await screen.findByText('Unable to load notification settings.')).toBeTruthy();
  });
});

describe('Settings page', () => {
  it('opens the Notifications section from ?section=notifications', async () => {
    render(
      <MemoryRouter initialEntries={['/settings?section=notifications']}>
        <SnackbarProvider><SettingsPage /></SnackbarProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Notifications' })).toBeTruthy();
    expect(await screen.findByText('Do not disturb')).toBeTruthy();
  });
});
