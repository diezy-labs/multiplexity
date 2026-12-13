// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ChatWorkspace from '@/components/ChatWorkspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fixture(signedIn = true, setup: {
  executable?: string | null;
  configured?: boolean;
  probeFails?: boolean;
  tools?: { available: boolean; message?: string };
} = {}) {
  const sent: Record<string, unknown>[] = [];
  const chat = { id: 'plain', title: 'Generic chat', runtime: '', archived: 0 };
  const agent = { id: 'agent', title: 'Investigate queue delay', runtime: 'codex-app-server', resume_model: 'saved-model', archived: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/ai/settings') return Response.json({
      provider: 'custom',
      connections: [
        { provider: 'custom', model: 'plain-model', configured: true },
        { provider: 'codex', model: 'agent-default', configured: setup.configured ?? true },
      ],
      agentRuntime: setup.executable === null ? undefined : { codexExecutable: setup.executable ?? '/fixture/codex' },
    });
    if (url === '/api/ai/conversations') return Response.json({ conversations: [chat, agent] });
    if (url === '/api/ai/runtime/probe') return setup.probeFails
      ? Response.json({ error: 'Fixture probe failure' }, { status: 503 })
      : Response.json({ signedIn, tools: setup.tools });
    if (url === '/api/ai/chat' && init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ message: 'Codex answer' });
    }
    if (url === '/api/ai/chat') return Response.json({ conversation: chat, messages: [] });
    if (url === '/api/ai/chat?conversation=agent') return Response.json({ conversation: agent, messages: [] });
    if (url === '/api/vms') return Response.json([]);
    if (url === '/api/ai/projects') return Response.json({ projects: [] });
    if (url === '/api/connectors') return Response.json({ connectors: [] });
    return Response.json({});
  }));
  return sent;
}

it('shows the agent identity and effective scope before Send and keeps the generic draft and runtime separate', async () => {
  const sent = fixture();
  render(<ChatWorkspace />);
  const genericInput = screen.getByRole('textbox', { name: 'Chat message' });
  await waitFor(() => expect((genericInput as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(genericInput, { target: { value: 'Generic draft' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Codex App Server' }));
  const runtime = screen.getByRole('region', { name: 'Codex runtime' });
  expect(await within(runtime).findByText('Ready')).toBeTruthy();
  expect(within(runtime).getByText('Local agent workspace')).toBeTruthy();
  expect(within(runtime).getByText('Read-only')).toBeTruthy();
  expect(screen.getByText('Resume available')).toBeTruthy();
  expect(screen.queryByText('Generic chat')).toBeNull();

  const agentInput = screen.getByPlaceholderText('Message Codex…') as HTMLTextAreaElement;
  expect(agentInput.value).toBe('');
  fireEvent.change(agentInput, { target: { value: 'Inspect evidence' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ provider: 'codex', runtime: 'codex-app-server', model: 'agent-default', message: 'Inspect evidence' });
  expect(sent[0]).not.toHaveProperty('conversationId');
  expect(await screen.findByText('Codex answer')).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop response' })).toBeNull());
  fireEvent.click(screen.getByRole('tab', { name: 'Chat', exact: true }));
  expect((screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement).value).toBe('Generic draft');
  expect(screen.queryByText('Codex answer')).toBeNull();
});

it('opens an eligible saved Codex conversation with its model selected', async () => {
  const sent = fixture();
  render(<ChatWorkspace />);
  const tab = screen.getByRole('tab', { name: 'Codex App Server' }) as HTMLButtonElement;
  await waitFor(() => expect(tab.disabled).toBe(false));
  fireEvent.click(tab);
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
  const input = screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: 'Continue checking the queue' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ conversationId: 'agent', model: 'saved-model', runtime: 'codex-app-server' });
});

it('keeps the Codex composer out of the sign-in state', async () => {
  const sent = fixture(false);
  render(<ChatWorkspace />);
  const tab = screen.getByRole('tab', { name: 'Codex App Server' }) as HTMLButtonElement;
  await waitFor(() => expect(tab.disabled).toBe(false));
  fireEvent.click(tab);
  expect(await screen.findByText('Sign-in required')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'AI Provider settings' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
  expect(sent).toHaveLength(0);
});

it.each([
  ['Unavailable', { executable: null }, false],
  ['Install required', { executable: '' }, false],
  ['Provider setup required', { configured: false }, false],
  ['Check failed', { probeFails: true }, true],
] as const)('reports %s before any prompt', async (label, setup, probes) => {
  const sent = fixture(true, setup);
  render(<ChatWorkspace />);
  const tab = screen.getByRole('tab', { name: 'Codex App Server' }) as HTMLButtonElement;
  await waitFor(() => expect(tab.disabled).toBe(false));
  fireEvent.click(tab);
  const runtime = screen.getByRole('region', { name: 'Codex runtime' });
  expect(await within(runtime).findByText(label)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send message' })).toBeNull();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/ai/runtime/probe')).toBe(probes);
  expect(sent).toHaveLength(0);
});

it('shows tools unavailable while Codex stays ready for chat', async () => {
  const message = 'Codex tools are unavailable: the code-mode host for Codex 0.174.0 was not found at ~/x/codex-code-mode-host.';
  fixture(true, { tools: { available: false, message } });
  render(<ChatWorkspace />);
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('tab', { name: 'Codex App Server' }));
  const runtime = screen.getByRole('region', { name: 'Codex runtime' });
  expect(await within(runtime).findByText('Ready')).toBeTruthy();
  expect(within(runtime).getByText('Tools unavailable')).toBeTruthy();
  expect(within(runtime).getByRole('note').textContent).toBe(message);
  expect((screen.getByPlaceholderText('Message Codex…') as HTMLTextAreaElement).disabled).toBe(false);
});

it('hides the tools notice when the tool host is present', async () => {
  fixture(true, { tools: { available: true, message: '' } });
  render(<ChatWorkspace />);
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('tab', { name: 'Codex App Server' }));
  const runtime = screen.getByRole('region', { name: 'Codex runtime' });
  expect(await within(runtime).findByText('Ready')).toBeTruthy();
  expect(within(runtime).queryByText('Tools unavailable')).toBeNull();
});
