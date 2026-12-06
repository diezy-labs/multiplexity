// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatTerminalTab from '@/components/ChatTerminalTab';

const harness = vi.hoisted(() => ({
  events: new Map<string, (...args: unknown[]) => void>(),
  emit: vi.fn(),
  disconnect: vi.fn(),
  create: vi.fn(),
  input: undefined as ((value: string) => void) | undefined,
}));

vi.mock('socket.io-client', () => ({
  io: (options: unknown) => {
    harness.create(options);
    const socket = {
      connected: true,
      on: (event: string, listener: (...args: unknown[]) => void) => harness.events.set(event, listener),
      emit: harness.emit,
      disconnect: harness.disconnect,
    };
    return socket;
  },
}));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    loadAddon() {}
    open() {}
    onData(callback: (value: string) => void) { harness.input = callback; }
    onSelectionChange() {}
    write() {}
    clear() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); harness.events.clear(); });

it('opens only on Connect, waits for PTY readiness, closes on unmount and reconnects only when requested', async () => {
  await import('@/components/Terminal');
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  const view = render(<ChatTerminalTab hosts={[{ id: 'host-a', label: 'Staging' }]} />);
  expect(harness.create).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'SSH host' }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'Staging' }));
  expect(harness.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await screen.findByText('Connecting to Staging...', {}, { timeout: 5_000 });
  act(() => harness.events.get('connect')?.());
  expect(harness.create).toHaveBeenCalledWith(expect.objectContaining({ reconnection: false, forceNew: true }));
  expect(harness.emit).toHaveBeenCalledWith('terminal:open', 'host-a', { cols: 80, rows: 24 });
  act(() => harness.input?.('text'));
  expect(harness.emit).not.toHaveBeenCalledWith('terminal:input', expect.any(String));
  act(() => harness.events.get('terminal:ready')?.());
  act(() => harness.input?.('text'));
  expect(harness.emit).toHaveBeenCalledWith('terminal:input', 'text');
  act(() => harness.events.get('disconnect')?.('transport close'));
  expect(harness.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(harness.create).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(harness.emit).toHaveBeenCalledWith('terminal:close');
  expect(harness.disconnect).toHaveBeenCalledTimes(2);
});
