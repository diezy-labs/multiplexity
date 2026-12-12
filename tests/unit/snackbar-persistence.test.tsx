// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SnackbarProvider, useSnackbar, type SnackbarEvictInfo, type SnackbarOptions } from '@/components/ui';

let api: ReturnType<typeof useSnackbar>;
function Capture() {
  api = useSnackbar();
  return null;
}

function mount(props: { maxVisible?: number; defaultDurationMs?: number; onEvict?: (i: SnackbarEvictInfo) => void } = {}) {
  render(
    <SnackbarProvider {...props}>
      <Capture />
    </SnackbarProvider>,
  );
}

function fire(options: SnackbarOptions) {
  act(() => {
    api.notify(options);
  });
}

describe('Snackbar persistence and live regions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('auto-dismisses a neutral toast after the default duration', () => {
    mount();
    fire({ message: 'Saved', tone: 'success' });
    expect(screen.getByText('Saved', { selector: '.ui-snackbar-msg' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(4500));
    expect(screen.queryByText('Saved', { selector: '.ui-snackbar-msg' })).toBeNull();
  });

  it('keeps danger and action toasts until dismissed', () => {
    mount();
    fire({ message: 'Restart failed', tone: 'danger' });
    fire({ message: 'Saved', tone: 'success', action: { label: 'View', onClick: () => {} } });
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByText('Restart failed', { selector: '.ui-snackbar-msg' })).toBeTruthy();
    expect(screen.getByText('Saved', { selector: '.ui-snackbar-msg' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    expect(screen.queryByText('Restart failed', { selector: '.ui-snackbar-msg' })).toBeNull();
  });

  it('honours persistent:false, durationMs and defaultDurationMs', () => {
    mount({ defaultDurationMs: 1000 });
    fire({ message: 'Soft danger', tone: 'danger', persistent: false });
    fire({ message: 'Sticky', durationMs: 0 });
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByText('Soft danger', { selector: '.ui-snackbar-msg' })).toBeNull();
    expect(screen.getByText('Sticky', { selector: '.ui-snackbar-msg' })).toBeTruthy();
  });

  it('reports overflow and timeout evictions, not dismissals, and shows +N', () => {
    const onEvict = vi.fn();
    mount({ maxVisible: 2, onEvict });
    fire({ message: 'one', durationMs: 0, receiptId: 'r1' });
    fire({ message: 'two', durationMs: 0 });
    fire({ message: 'three', durationMs: 0 });
    expect(onEvict).toHaveBeenCalledWith(expect.objectContaining({ message: 'one', reason: 'overflow', receiptId: 'r1', tone: 'neutral' }));
    expect(screen.getByText('+1')).toBeTruthy();
    fire({ message: 'timed', durationMs: 100 });
    act(() => void vi.advanceTimersByTime(100));
    expect(onEvict).toHaveBeenCalledWith(expect.objectContaining({ message: 'timed', reason: 'timeout' }));
    onEvict.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss notification' })[0]);
    expect(onEvict).not.toHaveBeenCalled();
  });

  it('keeps two persistent live regions and announces without duplicate roles on toasts', () => {
    mount();
    const status = screen.getByRole('status');
    const alert = screen.getByRole('alert');
    fire({ message: 'Hello' });
    expect(status.textContent).toBe('Hello');
    expect(alert.textContent).toBe('');
    fire({ message: 'Broken', tone: 'danger' });
    expect(screen.getByRole('status')).toBe(status);
    expect(screen.getByRole('alert')).toBe(alert);
    expect(alert.textContent).toBe('Broken');
    expect(document.querySelectorAll('.ui-snackbar[role], .ui-snackbar[aria-live]').length).toBe(0);
  });

  it('announces identical text and same-tick notifies each time', () => {
    mount({ maxVisible: 10 });
    const status = screen.getByRole('status');
    fire({ message: 'Same', durationMs: 0 });
    fire({ message: 'Same', durationMs: 0 });
    act(() => {
      api.notify({ message: 'A' });
      api.notify({ message: 'B' });
    });
    expect(Array.from(status.querySelectorAll('span')).map((n) => n.textContent)).toEqual(['Same', 'Same', 'A', 'B']);
  });

  it('gives the +N indicator an accessible name', () => {
    mount({ maxVisible: 1 });
    fire({ message: 'one', durationMs: 0 });
    fire({ message: 'two', durationMs: 0 });
    expect(screen.getByText('1 more notification')).toBeTruthy();
    fire({ message: 'three', durationMs: 0 });
    expect(screen.getByText('2 more notifications')).toBeTruthy();
  });
});
