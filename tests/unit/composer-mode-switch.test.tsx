// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import ChatComposer from '@/components/ChatComposer';
import { AI_CAPABILITY_MODES, type AICapabilityModeId, type ComposerMenu, type ComposerModeOption } from '@/lib/ai/composer';

afterEach(cleanup);

function ToolSwitchingHarness({
  modes = AI_CAPABILITY_MODES,
  busy = false,
  initialError = '',
}: {
  modes?: readonly ComposerModeOption<AICapabilityModeId>[];
  busy?: boolean;
  initialError?: string;
}) {
  const [draft, setDraft] = useState('Draft awal');
  const [mode, setMode] = useState<AICapabilityModeId | null>(null);
  const [menu, setMenu] = useState<ComposerMenu>(null);
  const [error, setError] = useState<string | null>(initialError || null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  return (
    <ChatComposer<AICapabilityModeId>
      draft={draft}
      mode={mode}
      modes={modes}
      menu={menu}
      sources={[]}
      attachments={[]}
      skill=""
      provider="openai"
      model="gpt-5"
      models={[{ id: 'gpt-5', name: 'GPT-5' }]}
      connections={[{ provider: 'openai', model: 'gpt-5', configured: true, cliPath: '', apiKeyHint: '' }]}
      effort="default"
      permission="read-only"
      busy={busy}
      loading={false}
      attaching={false}
      stopping={false}
      loadingModels={false}
      modelMessage=""
      status=""
      error={error}
      inputRef={inputRef}
      onDraft={setDraft}
      onMode={setMode}
      onMenu={setMenu}
      onProvider={vi.fn()}
      onModel={vi.fn()}
      onEffort={vi.fn()}
      onPermission={vi.fn()}
      onRemoveSource={vi.fn()}
      onRemoveAttachment={vi.fn()}
      onRemoveSkill={vi.fn()}
      onDismissError={() => setError(null)}
      onAttach={async () => {}}
      onArtifacts={vi.fn()}
      onLoadModels={vi.fn()}
      onSend={vi.fn()}
      onStop={vi.fn()}
    />
  );
}

describe('Tool Switching in Composer pattern', () => {
  it('arms one exclusive capability from + menu with latency disclosure and replaces instead of stacking', () => {
    render(<ToolSwitchingHarness />);

    fireEvent.click(screen.getByLabelText('Add to chat'));
    expect(screen.getByText('+web latency')).toBeTruthy();
    expect(screen.getByText('+latency & tokens')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Search', exact: true }));
    expect(screen.getAllByTestId('composer-mode')).toHaveLength(1);
    expect(screen.getByTestId('composer-mode').textContent).toContain('Search');

    fireEvent.click(screen.getByLabelText('Add to chat'));
    fireEvent.click(screen.getByRole('button', { name: 'Thinking', exact: true }));
    expect(screen.getAllByTestId('composer-mode')).toHaveLength(1);
    expect(screen.getByTestId('composer-mode').textContent).toContain('Thinking');
    expect(screen.getByTestId('composer-mode').textContent).not.toContain('Search');
  });

  it('clears active mode back to null via menu re-click or chip X without losing draft text', () => {
    render(<ToolSwitchingHarness />);

    fireEvent.click(screen.getByLabelText('Add to chat'));
    fireEvent.click(screen.getByRole('button', { name: 'Image', exact: true }));
    expect(screen.getByTestId('composer-mode').textContent).toContain('Image');

    // Toggle off directly from menu re-click
    fireEvent.click(screen.getByLabelText('Add to chat'));
    fireEvent.click(screen.getByRole('button', { name: 'Image', exact: true }));
    expect(screen.queryByTestId('composer-mode')).toBeNull();
    expect((screen.getByLabelText('Chat message') as HTMLTextAreaElement).value).toBe('Draft awal');

    // Re-arm and clear via chip remove button
    fireEvent.click(screen.getByLabelText('Add to chat'));
    fireEvent.click(screen.getByRole('button', { name: 'Connectors', exact: true }));
    fireEvent.click(screen.getByLabelText('Remove mode Connectors'));
    expect(screen.queryByTestId('composer-mode')).toBeNull();
  });

  it('respects disabled capabilities, busy lock, and dismissible error alert', () => {
    const customModes: ComposerModeOption<AICapabilityModeId>[] = [
      ...AI_CAPABILITY_MODES.slice(0, 2),
      { id: 'image', label: 'Image', latencyHint: '+render cost', disabled: true, disabledReason: 'Provider does not support images yet' },
      AI_CAPABILITY_MODES[3],
    ];
    const { rerender } = render(<ToolSwitchingHarness modes={customModes} initialError="Image mode is not supported by this model." />);

    expect(screen.getByRole('alert').textContent).toContain('Image mode is not supported by this model.');
    fireEvent.click(screen.getByLabelText('Dismiss error'));
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByLabelText('Add to chat'));
    const imgBtn = screen.getByRole('button', { name: 'Image', exact: true }) as HTMLButtonElement;
    expect(imgBtn.disabled).toBe(true);

    rerender(<ToolSwitchingHarness modes={customModes} busy />);
    expect((screen.getByLabelText('Add to chat') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText('Stop response')).toBeTruthy();
  });
});
