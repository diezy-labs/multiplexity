// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectionBanner, { DOWN_AFTER_FAILURES } from '@/components/ConnectionBanner';

const reply = (status: number) => ({ ok: status >= 200 && status < 300, status }) as Response;
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('ConnectionBanner', () => {
  let online = true;
  beforeEach(() => {
    vi.useFakeTimers();
    online = true;
    sessionStorage.clear();
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('stays hidden while the probe succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(200)));
    render(<ConnectionBanner />);
    await tick(60_000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not show "down" for fewer than the failure threshold, then does', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    render(<ConnectionBanner />);
    await tick(0);
    expect(screen.queryByRole('alert')).toBeNull();
    await tick(15_000 * (DOWN_AFTER_FAILURES - 1));
    expect(screen.getByRole('alert').textContent).toContain('Cannot reach the server');
  });

  it('a success resets the failure streak and hides the banner', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('network'));
    vi.stubGlobal('fetch', f);
    render(<ConnectionBanner />);
    await tick(15_000 * (DOWN_AFTER_FAILURES - 1));
    expect(screen.getByRole('alert')).toBeTruthy();
    f.mockResolvedValue(reply(200));
    await tick(15_000);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('treats 5xx as failure and 401 as session expired, not down', async () => {
    const f = vi.fn().mockResolvedValue(reply(401));
    vi.stubGlobal('fetch', f);
    render(<ConnectionBanner />);
    await tick(0);
    expect(screen.getByRole('status').textContent).toContain('session has expired');
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    f.mockResolvedValue(reply(503));
    render(<ConnectionBanner />);
    await tick(15_000 * DOWN_AFTER_FAILURES);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('shows only the offline banner when offline and failures also occur', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    render(<ConnectionBanner />);
    await tick(15_000 * DOWN_AFTER_FAILURES);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    act(() => { online = false; window.dispatchEvent(new Event('offline')); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('offline');
  });

  it('remembers a dismissal for the session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network')));
    const { unmount } = render(<ConnectionBanner />);
    await tick(15_000 * DOWN_AFTER_FAILURES);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss connection banner' }));
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();
    render(<ConnectionBanner />);
    await tick(15_000 * DOWN_AFTER_FAILURES);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears the dismissal when the probe is ok again, so the next outage shows', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('network'));
    vi.stubGlobal('fetch', f);
    render(<ConnectionBanner />);
    await tick(15_000 * DOWN_AFTER_FAILURES);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss connection banner' }));
    expect(sessionStorage.getItem('mx.connection-banner.dismissed')).not.toBeNull();
    f.mockResolvedValue(reply(200));
    await tick(15_000);
    expect(sessionStorage.getItem('mx.connection-banner.dismissed')).toBeNull();
    f.mockRejectedValue(new TypeError('network'));
    await tick(15_000 * DOWN_AFTER_FAILURES);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('pauses the probe while the tab is hidden and resumes when shown', async () => {
    const f = vi.fn().mockResolvedValue(reply(200));
    vi.stubGlobal('fetch', f);
    let hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    render(<ConnectionBanner />);
    await tick(0);
    expect(f).toHaveBeenCalledTimes(1);
    act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
    await tick(60_000);
    expect(f).toHaveBeenCalledTimes(1);
    act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    await tick(0);
    expect(f).toHaveBeenCalledTimes(2);
    await tick(15_000);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('renders nothing extra with no props while online', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(200)));
    render(<ConnectionBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
