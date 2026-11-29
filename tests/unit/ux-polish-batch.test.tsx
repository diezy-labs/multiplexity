// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DashboardLayout from '@/client/DashboardLayout';
import ChatWorkspace from '@/components/ChatWorkspace';
import BoardRolesModal from '@/components/BoardRolesModal';
import BoardPage from '@/pages/Board';
import { LibraryProvider } from '@/components/LibraryProvider';

vi.mock('@/components/Select', () => ({
  default: ({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) => (
    <select {...props}>{children}</select>
  ),
}));

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('10-point UX Polish (WorkBoard, Layout, Chat Header & Composer)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('Points 1–3: Create Work Board, Board Roles & AI Provider Profiles use ui-field inputs, concise labels, and unified primary Button', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/boards') return jsonResponse({ boards: [] });
        if (url === '/api/board-roles') return jsonResponse({ roles: [] });
        if (url === '/api/ai/profiles') return jsonResponse({ profiles: [] });
        if (url === '/api/cases') return jsonResponse({ cases: [] });
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>,
    );

    const newBoardBtn = await screen.findByRole('button', { name: '+ New Board' });
    fireEvent.click(newBoardBtn);
    const dialog = screen.getByRole('dialog');
    const boardInput = within(dialog).getByPlaceholderText('e.g. Core API Delivery');
    expect(boardInput.className).toContain('ui-field');
    expect(boardInput.className).not.toContain('ui-input');
    const createBtn = within(dialog).getByRole('button', { name: 'Create Board' });
    expect(createBtn.className).toContain('ui-button-primary');

    cleanup();

    render(
      <BoardRolesModal
        roles={[
          {
            id: 'role-1',
            name: 'Architect',
            description: '',
            provider: 'claude',
            modelOverride: '',
            providerProfileId: null,
            effort: 'default',
            permission: 'read-only',
            systemPrompt: 'Specs',
            executionMode: 'api_analyze',
            skillIds: [],
          },
        ]}
        profiles={[]}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
      />,
    );

    const roleModal = screen.getByRole('dialog');
    expect(within(roleModal).getByRole('button', { name: 'Save Role' }).className).toContain('ui-button-primary');
    expect(within(roleModal).getByPlaceholderText('e.g. claude-sonnet-4-20250514').className).toContain('ui-field');

    fireEvent.click(within(roleModal).getByRole('tab', { name: /AI Provider Profiles/i }));
    expect(within(roleModal).getByLabelText('Profile Label').className).toContain('ui-field');
    expect(within(roleModal).getByLabelText('AI Provider')).toBeTruthy();
    expect(within(roleModal).getByLabelText('Model').className).toContain('ui-field');
    expect(within(roleModal).getByLabelText('API Key / Token').className).toContain('ui-field');
    expect(within(roleModal).getByLabelText('Custom Endpoint').className).toContain('ui-field');
    expect(within(roleModal).getByLabelText('CLI Path Override').className).toContain('ui-field');
    expect(within(roleModal).getByRole('button', { name: 'Save Profile' }).className).toContain('ui-button-primary');
  });

  it('Points 5–10: Chat places sidebar toggle next to title, exposes AI Provider dropdown, swaps Effort->Model in-place with bronze slider, and floats Summary', async () => {
    window.history.replaceState({}, '', '/chat');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/library/apps') return jsonResponse({ apps: {} });
        if (url === '/api/appearance') return jsonResponse({ theme: 'dark', colors: {} });
        if (url === '/api/ai/settings') {
          return jsonResponse({
            provider: 'codex',
            model: 'gpt-5.2',
            connections: [
              { provider: 'codex', model: 'gpt-5.2', configured: true, cliPath: '', apiKeyHint: '', profile: { enabled: true, models: ['gpt-5.2', 'gpt-5-mini'] } },
              { provider: 'openai', model: 'gpt-4o-mini', configured: true, cliPath: '', apiKeyHint: '', profile: { enabled: true, models: ['gpt-4o-mini'] } },
            ],
          });
        }
        if (url === '/api/ai/chat/conversations') return jsonResponse({ conversations: [] });
        if (url === '/api/ai/projects') return jsonResponse({ projects: [] });
        if (url === '/api/ai/chat') return jsonResponse({ messages: [] });
        if (url === '/api/vms') return jsonResponse([]);
        if (url === '/api/library/skills') return jsonResponse({ skills: [] });
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={['/chat']}>
        <LibraryProvider>
          <DashboardLayout>
            <ChatWorkspace />
          </DashboardLayout>
        </LibraryProvider>
      </MemoryRouter>,
    );

    const header = screen.getByTestId('page-header');
    const toggleBtn = await within(header).findByRole('button', { name: 'Toggle chat sidebar' });
    // Sidebar button sits beside the "Chat" h1 inside header left container (not in far-right page-actions)
    expect(toggleBtn.closest('.page-actions')).toBeNull();
    expect(toggleBtn.closest('.ui-tip-wrap')?.getAttribute('data-tip-pos')).toBe('bottom');

    // Point 7: AI Provider pill lists connected AI providers
    const providerPill = await screen.findByRole('button', { name: 'AI Provider' });
    fireEvent.click(providerPill);
    const providerList = screen.getByRole('listbox', { name: 'Connected AI Providers' });
    expect(within(providerList).getByRole('option', { name: /Codex CLI/i })).toBeTruthy();
    expect(within(providerList).getByRole('option', { name: /OpenAI/i })).toBeTruthy();

    // Point 8 & 9: Effort popover has bronze progress style & Effort -> Model swaps in-place without opening AI Provider menu
    fireEvent.click(screen.getByRole('button', { name: 'Effort' }));
    const effortBtn = screen.getByRole('button', { name: 'Effort' });
    expect(effortBtn.getAttribute('aria-expanded')).toBe('true');
    expect(providerPill.getAttribute('aria-expanded')).toBe('false');

    const slider = screen.getByRole('slider', { name: 'Effort' }) as HTMLInputElement;
    expect(slider.style.getPropertyValue('--effort-pct')).toBe('0%');

    const inlineModelBtn = within(screen.getByRole('dialog')).getByRole('button', { name: 'gpt-5.2' });
    fireEvent.click(inlineModelBtn);

    // Still inside Effort popover, now showing "Select model" back header — NOT opening AI Provider listbox!
    expect(providerPill.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox', { name: 'Connected AI Providers' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select model' })).toBeTruthy();

    // Point 10: Floating transparent Summary panel opens cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    const summaryAside = screen.getByLabelText('Conversation summary');
    expect(summaryAside.className).toContain('chat-summary-drawer');
    expect(summaryAside.querySelector('.ui-card')).toBeNull();
  });
});
