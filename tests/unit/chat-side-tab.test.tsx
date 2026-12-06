// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatSideTab from '@/components/ChatSideTab';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('holds a separate draft while the parent is busy and sends its selected excerpt only on explicit Send', async () => {
  const parent = { parentTitle: 'Queue delay', conversation: null, messages: [] };
  const selection = { messageId: 7, text: 'Context from the parent' };
  const calls: Record<string, unknown>[] = [];
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method !== 'POST') return Response.json(parent);
    calls.push(JSON.parse(String(options.body)));
    return url.endsWith('/side-chat')
      ? Response.json({ ...parent, conversation: { id: 'child', runtime: 'codex-app-server' }, excerpt: selection.text })
      : Response.json({ message: '# Side answer' });
  });
  vi.stubGlobal('fetch', fetcher);
  const args = { parent: 'parent', provider: 'codex' as const, model: 'fixture', ready: true, selection, onBusy: vi.fn() };
  const view = render(<ChatSideTab {...args} parentBusy />);
  await screen.findByText('Parent chat · Queue delay');
  fireEvent.change(screen.getByRole('textbox', { name: 'Side chat message' }), { target: { value: 'Follow-up' } });
  expect((screen.getByRole('button', { name: 'Send to side chat' }) as HTMLButtonElement).disabled).toBe(true);
  expect(calls).toHaveLength(0);
  view.rerender(<ChatSideTab {...args} parentBusy={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send to side chat' }));
  expect(await screen.findByText('Side answer')).toBeTruthy();
  expect(calls[0]).toEqual({ excerpt: selection });
  expect(calls[1]).toMatchObject({ conversationId: 'child', runtime: 'codex-app-server', permission: 'read-only',
    sources: [], attachments: [], message: 'Parent chat excerpt:\nContext from the parent\n\nFollow-up:\nFollow-up' });
});
