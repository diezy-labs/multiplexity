// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/components/Select', () => ({ default: ({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) => <select {...props}>{children}</select> }));
import ChatWorkspace from '@/components/ChatWorkspace';
import BoardPage from '@/pages/Board';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const conv = (id: string) => ({ id, title: `Title ${id}`, runtime: '', archived: false });

function Jump({ to, label = 'jump' }: { to: string; label?: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>{label}</button>;
}

describe('Chat ?conversation deep link', () => {
  let chatGets: string[];
  beforeEach(() => {
    chatGets = [];
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('/api/ai/chat')) {
        chatGets.push(url);
        const id = new URLSearchParams(url.split('?')[1] ?? '').get('conversation');
        if (id === 'ghost') return { ok: false, status: 404, json: async () => ({ error: 'Conversation not found.' }) } as Response;
        return ok({ conversation: conv(id ?? 'c0'), messages: [] });
      }
      if (url === '/api/ai/settings') return ok({ connections: [{ provider: 'codex', model: '', configured: true, cliPath: '', apiKeyHint: '' }], provider: 'codex' });
      if (url === '/api/ai/conversations') return ok({ conversations: [conv('c0'), conv('c1'), conv('c2')] });
      if (url === '/api/ai/projects') return ok({ projects: [] });
      if (url === '/api/artifacts') return ok({ files: [] });
      return ok([]);
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const mount = (url: string) => render(
    <MemoryRouter initialEntries={[url]}><Jump to="/chat?conversation=c2" /><Jump to="/chat?conversation=c1" label="again" /><ChatWorkspace /></MemoryRouter>,
  );
  const selectedFetches = () => chatGets.filter(u => u.includes('conversation='));

  it('selects a valid id once and reacts to a param change while mounted', async () => {
    mount('/chat?conversation=c1');
    await waitFor(() => expect(selectedFetches()).toEqual(['/api/ai/chat?conversation=c1']));
    fireEvent.click(screen.getByText('jump'));
    await waitFor(() => expect(selectedFetches()).toContain('/api/ai/chat?conversation=c2'));
    expect(selectedFetches().filter(u => u.endsWith('c1'))).toHaveLength(1);
  });

  it('does not override a later manual pick', async () => {
    mount('/chat?conversation=c1');
    await waitFor(() => expect(selectedFetches()).toHaveLength(1));
    fireEvent.click((await screen.findAllByText('Title c0'))[0]);
    await waitFor(() => expect(selectedFetches()).toHaveLength(2));
    await new Promise(r => setTimeout(r, 50));
    expect(selectedFetches()).toEqual(['/api/ai/chat?conversation=c1', '/api/ai/chat?conversation=c0']);
  });

  it('re-selects when the same link is clicked again after a manual pick', async () => {
    mount('/chat?conversation=c1');
    await waitFor(() => expect(selectedFetches()).toHaveLength(1));
    fireEvent.click((await screen.findAllByText('Title c0'))[0]);
    await waitFor(() => expect(selectedFetches()).toHaveLength(2));
    fireEvent.click(screen.getByText('again'));
    await waitFor(() => expect(selectedFetches()).toHaveLength(3));
    expect(selectedFetches()[2]).toBe('/api/ai/chat?conversation=c1');
  });

  it('ignores ids that fail the allowlist', async () => {
    mount('/chat?conversation=' + encodeURIComponent('../x'));
    await screen.findByLabelText('Chat message');
    await new Promise(r => setTimeout(r, 50));
    expect(selectedFetches()).toEqual([]);
  });

  it('shows the existing error alert for an unknown id without crashing', async () => {
    mount('/chat?conversation=ghost');
    expect((await screen.findByRole('alert')).textContent).toContain('Conversation not found.');
  });
});

describe('Board ?card&run deep link', () => {
  const board = (id: string, cards: string[]) => ({
    board: { id, name: `Board ${id}`, project_id: '', repo_path: '', base_branch: 'main' },
    stages: [{ id: `s-${id}`, board_id: id, name: 'Spec', position: 0, role_id: null, auto_trigger: 0, requires_approval: 0, handoff_prompt_template: '' }],
    cards: cards.map(c => ({ id: c, board_id: id, stage_id: `s-${id}`, issue_key: `K-${c}`, title: `Card ${c}`, description: '', priority: 'low', position: 0, branch_name: '', worktree_path: '', linked_case_id: '' })),
    runs: cards.map(c => ({ id: `run-${c}`, card_id: c, stage_id: `s-${id}`, role_id: null, provider: 'openai', model: '', status: 'completed', prompt_snapshot: '', output_markdown: '', diff_patch: '', error_message: '' })),
  });
  const boards = { b1: board('b1', ['card1']), b2: board('b2', ['card2']) };
  const header = (key: string) => screen.findByText(key, { selector: 'div.font-mono' });

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/boards') return ok({ boards: [boards.b1.board, boards.b2.board] });
      const m = /^\/api\/boards\/(b\d)$/.exec(url);
      if (m) return ok(boards[m[1] as 'b1' | 'b2']);
      if (url === '/api/board-roles') return ok({ roles: [] });
      if (url === '/api/ai/profiles') return ok({ profiles: [] });
      return ok({ cases: [] });
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const mount = (url: string) => render(
    <MemoryRouter initialEntries={[url]}><Jump to="/board?card=card2&run=run-card2" /><Jump to="/board?card=card1" label="again" /><BoardPage /></MemoryRouter>,
  );

  it('selects a card and highlights its run on the loaded board', async () => {
    mount('/board?card=card1&run=run-card1');
    await header('K-card1');
    expect(document.getElementById('run-run-card1')?.className).toContain('--ui-brand');
  });

  it('switches to the board that owns the card', async () => {
    mount('/board?card=card2');
    await header('K-card2');
  });

  it('reacts to a param change while mounted', async () => {
    mount('/board?card=card1');
    await header('K-card1');
    fireEvent.click(screen.getByText('jump'));
    await header('K-card2');
  });

  it('re-selects the card when the same link is clicked again after a manual pick', async () => {
    mount('/board?card=card1');
    await header('K-card1');
    fireEvent.click(screen.getByText('jump'));
    await header('K-card2');
    fireEvent.click(screen.getByText('again'));
    await header('K-card1');
  });

  it('shows an alert for an unknown card and ignores bad ids', async () => {
    mount('/board?card=nope');
    expect((await screen.findByRole('alert')).textContent).toContain('Linked card was not found.');
    cleanup();
    mount('/board?card=' + encodeURIComponent('a b'));
    await screen.findByText('Select a card to inspect handoffs, AI runs, and diffs.');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
