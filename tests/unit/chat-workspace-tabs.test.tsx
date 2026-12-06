// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ChatWorkspace from '@/components/ChatWorkspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const one = { id: 'one', title: 'First conversation', archived: 0, runtime: '' };
const two = { id: 'two', title: 'Second conversation', archived: 0, runtime: '' };

function fixture() {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/ai/chat' && init?.method === 'POST') return Response.json({ message: 'Sent' });
    if (url === '/api/ai/chat' || url === '/api/ai/chat?conversation=one') return Response.json({
      conversation: one, messages: [{ id: 1, role: 'assistant', content: 'An earlier response.',
        created_at: '2026-12-06T00:00:00Z', artifact: 'artifacts/incident-summary.md',
        sources: [{ label: 'queue.log', kind: 'file' }] }],
    });
    if (url === '/api/ai/chat?conversation=two') return Response.json({ conversation: two, messages: [] });
    if (url === '/api/ai/settings') return Response.json({ provider: 'custom', connections: [{ provider: 'custom', model: 'fixture', configured: true }] });
    if (url === '/api/ai/conversations') return Response.json({ conversations: [one, two] });
    if (url === '/api/ai/projects') return Response.json({ projects: [] });
    if (url === '/api/connectors') return Response.json({ connectors: [] });
    if (url === '/api/vms') return Response.json([]);
    if (url.startsWith('/api/artifacts?')) return Response.json({ content: '# Scoped artifact' });
    return Response.json({ skills: [] });
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

const button = (name: string) => screen.getByRole('button', { name, exact: true });
const toolTab = (name: string) => within(screen.getByRole('tablist', { name: 'Workspace tools' }))
  .getByRole('tab', { name, exact: true });

it('retains the mounted composer and tab order through hide, layout, keyboard selection, and close', async () => {
  const fetcher = fixture();
  render(<ChatWorkspace />);
  const input = screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value: 'Draft stays with Chat' } });
  fireEvent.click(button('Show tabs'));
  fireEvent.click(button('Sources'));
  expect(within(screen.getByRole('tabpanel', { name: 'Sources' })).getByText('queue.log')).toBeTruthy();
  fireEvent.click(button('New tab'));
  fireEvent.click(button('incident-summary.md'));
  expect(await screen.findByText('Scoped artifact')).toBeTruthy();
  const expectedArtifact = '/api/artifacts?name=artifacts%2Fincident-summary.md&conversation=one';
  expect(fetcher.mock.calls.some(([url]) => url === expectedArtifact)).toBe(true);
  expect(screen.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe(expectedArtifact + '&download=1');

  fireEvent.click(button('Expand'));
  expect(screen.getByRole('textbox', { name: 'Chat message' })).toBe(input);
  fireEvent.click(button('Back to split'));
  fireEvent.click(button('Hide tabs'));
  expect(screen.queryByRole('tablist', { name: 'Workspace tools' })).toBeNull();
  expect(document.activeElement).toBe(button('Show tabs'));
  fireEvent.click(button('Show tabs'));
  expect(toolTab('incident-summary.md').getAttribute('aria-selected')).toBe('true');
  fireEvent.keyDown(toolTab('incident-summary.md'), { key: 'ArrowLeft' });
  expect(toolTab('Sources').getAttribute('aria-selected')).toBe('true');
  fireEvent.click(button('All workspace tabs'));
  fireEvent.click(button('Move Sources right'));
  expect(within(screen.getByRole('tablist', { name: 'Workspace tools' })).getAllByRole('tab').map(tab => tab.textContent))
    .toEqual(['incident-summary.md', 'Sources']);
  fireEvent.click(button('Close Sources tab'));
  expect(toolTab('incident-summary.md').getAttribute('aria-selected')).toBe('true');
  expect(input.value).toBe('Draft stays with Chat');
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
});

it('keeps tool state per conversation and aborts the preview when switching conversations', async () => {
  const fetcher = fixture();
  render(<ChatWorkspace />);
  await waitFor(() => expect((button('Show tabs') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button('Show tabs'));
  fireEvent.click(button('incident-summary.md'));
  expect(await screen.findByText('Scoped artifact')).toBeTruthy();
  const composer = screen.getByRole('textbox', { name: 'Chat message' }) as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: 'Draft for the first conversation' } });
  const preview = fetcher.mock.calls.find(([url]) => url.startsWith('/api/artifacts?'))?.[1];
  fireEvent.click(button('Second conversation'));
  await waitFor(() => expect(screen.queryByText('Scoped artifact')).toBeNull());
  expect(preview?.signal?.aborted).toBe(true);
  fireEvent.click(button('Show tabs'));
  expect(toolTab('New tab').getAttribute('aria-selected')).toBe('true');
  expect(screen.queryByRole('button', { name: 'incident-summary.md' })).toBeNull();
  expect(composer.value).toBe('');
  fireEvent.click(button('First conversation'));
  expect(await screen.findByText('Scoped artifact')).toBeTruthy();
  expect(composer.value).toBe('Draft for the first conversation');
});
