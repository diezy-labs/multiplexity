// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AppContainer,
  AppIcon,
  AskInput,
  Badge,
  Checkbox,
  IconButton,
  Radio,
  Skeleton,
  SnackbarProvider,
  Switch,
  useSnackbar,
} from '@/components/ui';
import Dialog from '@/components/Dialog';
import { ThemeToggle } from '@/components/ThemeToggle';
import { MCP_ICON_NAMES, MCP_ICONS } from '@/lib/icons/mcp-icons';
import { themePresets } from '@/lib/themes';
import { defaultAppearance, validAppearance } from '@/lib/appearance';

afterEach(cleanup);

describe('Extracted MCP SVG Icon catalog & 4-Part UI Kit', () => {
  it('bundles normalized 20x20 currentColor icons without third-party brand marks', () => {
    expect(MCP_ICON_NAMES.length).toBe(163);
    for (const name of MCP_ICON_NAMES) {
      expect(name).not.toMatch(/^(claude|owl|anthropic|ant)$/i);
      expect(MCP_ICONS[name].paths.length).toBeGreaterThan(0);
    }
  });

  it('renders AppIcon decoratively by default and exposes role=img + title when labeled', () => {
    const { container, rerender } = render(<AppIcon name="extended-thinking" size={20} />);
    const svgDec = container.querySelector('svg');
    expect(svgDec?.getAttribute('aria-hidden')).toBe('true');
    expect(svgDec?.getAttribute('viewBox')).toBe('0 0 20 20');

    rerender(<AppIcon name="connectors" size={20} label="MCP Connectors" />);
    const img = screen.getByRole('img', { name: 'MCP Connectors' });
    expect(img.querySelector('title')?.textContent).toBe('MCP Connectors');
  });

  it('supports Controls Kit primitives: IconButton, Switch, Checkbox (with indeterminate), and Radio', () => {
    const onIconClick = vi.fn();
    const onSwitch = vi.fn();
    const onCheck = vi.fn();
    const onRadio = vi.fn();

    render(
      <div>
        <IconButton icon="add" ariaLabel="Tambah item" variant="outline" size="sm" active onClick={onIconClick} />
        <Switch label="Enable telemetry" checked={false} onCheckedChange={onSwitch} />
        <Checkbox label="Pilih semua" checked={false} indeterminate onCheckedChange={onCheck} />
        <Radio name="mode" value="inline" checked onChange={onRadio} label="Inline card" />
        <Radio name="mode" value="fullscreen" checked={false} onChange={onRadio} label="Fullscreen" />
      </div>,
    );

    const iconBtn = screen.getByRole('button', { name: 'Tambah item' });
    expect(iconBtn.className).toContain('ui-icon-btn-outline');
    expect(iconBtn.className).toContain('ui-icon-btn-sm');
    expect(iconBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(iconBtn);
    expect(onIconClick).toHaveBeenCalledTimes(1);

    const sw = screen.getByRole('switch', { name: 'Enable telemetry' }) as HTMLInputElement;
    fireEvent.click(sw);
    expect(onSwitch).toHaveBeenCalledWith(true);

    const chk = screen.getByRole('checkbox', { name: 'Pilih semua' }) as HTMLInputElement;
    expect(chk.indeterminate).toBe(true);
    fireEvent.click(chk);
    expect(onCheck).toHaveBeenCalledWith(true);

    const radioFs = screen.getByRole('radio', { name: 'Fullscreen' }) as HTMLInputElement;
    fireEvent.click(radioFs);
    expect(onRadio).toHaveBeenCalledWith('fullscreen');
  });

  it('supports AskInput contextual prompt submission and prevents empty submit', () => {
    const onAsk = vi.fn();
    const onAdd = vi.fn();
    render(<AskInput placeholder="Ask App..." onAsk={onAsk} onAddAction={onAdd} />);

    const sendBtn = screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    expect(onAdd).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText('Ask app') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Check pod OOMKilled' } });
    expect(sendBtn.disabled).toBe(false);
    fireEvent.submit(input.closest('form')!);
    expect(onAsk).toHaveBeenCalledWith('Check pod OOMKilled');
    expect(input.value).toBe('');
  });

  it('supports AppContainer inline, fullscreen toggle + Escape exit, confirm action, AskInput, and Skeleton loading', () => {
    const onConfirm = vi.fn();
    const onAsk = vi.fn();
    const { rerender } = render(
      <AppContainer
        title="Kubernetes Pod Inspector"
        icon="database"
        countLabel="5 pages found"
        loading
        allowFullscreen
        confirmLabel="Confirm"
        onConfirm={onConfirm}
        onAsk={onAsk}
      >
        <div>Loaded table</div>
      </AppContainer>,
    );

    expect(screen.getByRole('region', { name: 'Kubernetes Pod Inspector' })).toBeTruthy();
    expect(screen.getByText('5 pages found')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Loading Kubernetes Pod Inspector…' })).toBeTruthy();
    expect(screen.queryByText('Loaded table')).toBeNull();

    // Expand to Fullscreen and dismiss with Escape
    fireEvent.click(screen.getByLabelText('Expand app view'));
    const dlg = screen.getByRole('dialog', { name: 'Kubernetes Pod Inspector' });
    expect(dlg.getAttribute('data-fullscreen')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Confirm action button
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    rerender(
      <AppContainer title="Kubernetes Pod Inspector" loading={false}>
        <div>Loaded table</div>
      </AppContainer>,
    );
    expect(screen.getByText('Loaded table')).toBeTruthy();

    render(<Skeleton variant="card" label="Loading card" />);
    expect(screen.getByRole('status', { name: 'Loading card' })).toBeTruthy();
  });

  it('includes valid warm light and charcoal dark theme presets aligned with Color.svg tokens', () => {
    const paper = themePresets.find((item) => item.id === 'paper-warm');
    const charcoal = themePresets.find((item) => item.id === 'charcoal-warm');
    const slate = themePresets.find((item) => item.id === 'slate-classic');
    expect(paper?.theme).toBe('light');
    expect(charcoal?.theme).toBe('dark');
    expect(slate?.theme).toBe('dark');
    expect(validAppearance({ ...defaultAppearance, theme: paper!.theme, colors: paper!.colors })).toBe(true);
    expect(validAppearance({ ...defaultAppearance, theme: charcoal!.theme, colors: charcoal!.colors })).toBe(true);
    expect(validAppearance({ ...defaultAppearance, theme: slate!.theme, colors: slate!.colors })).toBe(true);
  });

  it('supports removable Badge/Chip, SnackbarProvider notifications, ThemeToggle, and Dialog', () => {
    const onRemove = vi.fn();
    const onUndo = vi.fn();

    function SnackbarHarness() {
      const { notify } = useSnackbar();
      return (
        <div>
          <Badge tone="accent" iconName="search" removable removeLabel="Hapus chip Search" onRemove={onRemove}>
            Search
          </Badge>
          <ThemeToggle showLabel />
          <button
            type="button"
            onClick={() => notify({ message: 'Tersimpan', tone: 'success', action: { label: 'Undo', onClick: onUndo } })}
          >
            Trigger Toast
          </button>
        </div>
      );
    }

    render(
      <SnackbarProvider>
        <SnackbarHarness />
      </SnackbarProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hapus chip Search' }));
    expect(onRemove).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Toast' }));
    expect(screen.getByRole('region', { name: 'Notifications' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Tersimpan');
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);

    // Dialog renders clean semantic close control using IconButton
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    const onClose = vi.fn();
    render(
      <Dialog title="Popup Demo" onClose={onClose}>
        <p>Popup content</p>
      </Dialog>,
    );
    expect(screen.getByRole('heading', { name: 'Popup Demo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });
});
