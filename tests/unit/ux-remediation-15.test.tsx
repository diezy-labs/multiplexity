// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DashboardLayout from '@/client/DashboardLayout';
import ChatWorkspace from '@/components/ChatWorkspace';
import ChatProjectModal from '@/components/ChatProjectModal';
import ChatComposer from '@/components/ChatComposer';
import { LibraryProvider } from '@/components/LibraryProvider';
import { SnackbarProvider } from '@/components/ui';
import ArtifactPage from '@/pages/Artifacts';
import ActivityPage from '@/pages/Activity';
import CodeReview from '@/pages/CodeReview';

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('15-Point UIUX Remediation Verification', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/chat');
    Element.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.open = false;
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('Points 6, 9, 10, 12, 13, 14: DashboardLayout floats transparent right utility bar without Docked Chat on /chat, and ChatWorkspace animates 2nd sidebar with Project & Chat hover actions', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        calls.push({ url, method, body: init?.body ? String(init.body) : undefined });

        if (url === '/api/library/apps') return jsonResponse({ apps: {} });
        if (url === '/api/appearance') return jsonResponse({ theme: 'dark', colors: {} });
        if (url === '/api/ai/settings') {
          return jsonResponse({
            provider: 'codex',
            model: 'gpt-5.2',
            connections: [
              { provider: 'codex', model: 'gpt-5.2', configured: true, cliPath: '', apiKeyHint: '', profile: { enabled: true, models: ['gpt-5.2', 'gpt-5-mini'] } },
            ],
          });
        }
        if (url === '/api/ai/projects') {
          return jsonResponse({
            projects: [{ id: 'proj-1', name: 'Multiplexity', source_type: 'local', folder_path: 'workspaces/multiplexity', vm_id: '' }],
          });
        }
        if (url === '/api/ai/conversations' && method === 'GET') {
          return jsonResponse({
            conversations: [
              { id: 'c1', title: 'Diagnose OOM', archived: 0, pinned: 0, project_id: 'proj-1', updated_at: '2026-11-29T10:00:00Z' },
              { id: 'c2', title: 'Recent ad-hoc check', archived: 0, pinned: 0, project_id: null, updated_at: '2026-11-29T09:00:00Z' },
            ],
          });
        }
        if (url === '/api/ai/conversations' && method === 'POST') {
          return jsonResponse({
            conversation: { id: 'c3', title: 'New chat', archived: 0, pinned: 0, project_id: 'proj-1', updated_at: '2026-11-29T10:05:00Z' },
          }, 201);
        }
        if (url.startsWith('/api/ai/chat')) {
          return jsonResponse({
            conversation: { id: 'c1', title: 'Diagnose OOM' },
            messages: [],
          });
        }
        if (url === '/api/vms') return jsonResponse([]);
        if (url === '/api/library/skills') return jsonResponse({ skills: [] });
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={['/chat']}>
        <SnackbarProvider>
          <LibraryProvider>
            <DashboardLayout>
              <ChatWorkspace />
            </DashboardLayout>
          </LibraryProvider>
        </SnackbarProvider>
      </MemoryRouter>,
    );

    // Points 3, 4 & 9: Top utility actions in PageHeader omit Docked Chat on /chat, and Snippets opens a translucent floating popup
    expect(screen.queryByLabelText('Right utility bar')).toBeNull();
    const utilityBar = await screen.findByLabelText('Top utility actions');
    const snippetsBtn = within(utilityBar).getByRole('button', { name: 'Open Snippets' });
    expect(within(utilityBar).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(within(utilityBar).queryByRole('button', { name: 'Open Docked Chat' })).toBeNull();
    fireEvent.click(snippetsBtn);
    expect(screen.getByRole('dialog', { name: 'Snippets popup' }).className).toContain('floating-popover-panel');
    fireEvent.click(snippetsBtn);
    expect(screen.queryByRole('dialog', { name: 'Snippets popup' })).toBeNull();

    // Points 6 & 14: 2nd sidebar stays mounted with data-sidebar-open animation attribute and toggles smoothly
    const historyNav = await screen.findByLabelText('Chat history');
    const shell = historyNav.closest('.secondary-shell-chat') as HTMLElement;
    expect(shell.getAttribute('data-sidebar-open')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Toggle chat sidebar' }));
    expect(shell.getAttribute('data-sidebar-open')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Toggle chat sidebar' }));
    expect(shell.getAttribute('data-sidebar-open')).toBe('true');

    // Point 13: Project hover actions include More (...) & New chat (+)
    const newProjectChatBtn = within(historyNav).getByRole('button', { name: 'New chat in Multiplexity' });
    fireEvent.click(newProjectChatBtn);
    await waitFor(() =>
      expect(calls.some(c => c.url === '/api/ai/conversations' && c.method === 'POST' && c.body?.includes('proj-1'))).toBe(true),
    );

    const projectMoreBtn = within(historyNav).getByRole('button', { name: 'Project actions for Multiplexity' });
    fireEvent.click(projectMoreBtn);
    expect(screen.getByRole('menuitem', { name: 'Project Settings' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Delete Project' })).toBeTruthy();

    // Point 12: Chat row hover actions expose Archive, Pin, and More (...)
    expect(within(historyNav).getAllByRole('button', { name: 'Archive Diagnose OOM' }).length).toBeGreaterThanOrEqual(1);
    expect(within(historyNav).getAllByRole('button', { name: 'Pin Diagnose OOM' }).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(historyNav).getAllByRole('button', { name: 'Chat actions for Diagnose OOM' })[0]);
    expect(screen.getAllByRole('menuitem', { name: 'Fork' }).length).toBeGreaterThanOrEqual(1);
  });

  it('Points 2, 3 & 11: ChatComposer shows SSH and GitHub/Bitbucket context, AI Provider & models without Effort/Computing speed', () => {
    function ControlledComposer() {
      const [menu, setMenu] = React.useState<'add' | 'artifacts' | 'source' | 'skills' | 'models' | 'settings' | 'commands' | 'permission' | 'work-in' | 'repos' | null>(null);
      const inputRef = React.useRef<HTMLTextAreaElement>(null);
      return (
        <ChatComposer
          draft=""
          mode={null}
          sources={[]}
          attachments={[]}
          menu={menu}
          skill=""
          provider="codex"
          model="gpt-5.2"
          models={[
            { id: 'gpt-5.2', name: 'gpt-5.2' },
            { id: 'gpt-5-mini', name: 'gpt-5-mini' },
          ]}
          connections={[
            { provider: 'codex', model: 'gpt-5.2', configured: true, cliPath: '', apiKeyHint: '', profile: { enabled: true, models: ['gpt-5.2', 'gpt-5-mini'] } },
          ]}
          vms={[{ id: 'vm-1', label: 'Prod API', host: '10.0.1.5', username: 'ops' }]}
          repoConnectors={[{ id: 'gh-1', kind: 'ghes', label: 'diezy-labs/multiplexity', baseUrl: 'https://github.com', enabled: true }]}
          effort="low"
          permission="read-only"
          busy={false}
          loading={false}
          attaching={false}
          stopping={false}
          loadingModels={false}
          modelMessage=""
          status=""
          inputRef={inputRef}
          onDraft={vi.fn()}
          onMode={vi.fn()}
          onMenu={setMenu}
          onProvider={vi.fn()}
          onModel={vi.fn()}
          onEffort={vi.fn()}
          onPermission={vi.fn()}
          onRemoveSource={vi.fn()}
          onRemoveAttachment={vi.fn()}
          onRemoveSkill={vi.fn()}
          onAttach={vi.fn()}
          onArtifacts={vi.fn()}
          onLoadModels={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />
      );
    }

    render(<ControlledComposer />);

    expect(screen.queryByRole('button', { name: /effort$/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Computing speed' })).toBeNull();

    // Floating SSH log source picker
    fireEvent.click(screen.getByRole('button', { name: /^SSH source:/ }));
    let dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('option', { name: /No SSH source/i })).toBeTruthy();
    expect(within(dialog).getByRole('option', { name: /Prod API/i })).toBeTruthy();

    // Floating Folder / Repo (GitHub & Bitbucket)
    fireEvent.click(screen.getByRole('button', { name: /^Repository connector:/ }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('option', { name: /diezy-labs\/multiplexity/i })).toBeTruthy();

    // AI Provider -> models list + Reasoning effort slider cleanly inside one dialog without combobox
    fireEvent.click(screen.getByRole('button', { name: /^AI Provider:/ }));
    dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('option', { name: /Codex CLI/i })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'gpt-5-mini' })).toBeTruthy();
    expect(within(dialog).getByRole('slider', { name: 'Reasoning effort' })).toBeTruthy();
    expect(within(dialog).queryByPlaceholderText(/model/i)).toBeNull();
    expect(within(dialog).queryByRole('combobox')).toBeNull();
  });

  it('Point 11: ChatProjectModal edits an existing project via PATCH /api/ai/projects using FolderBrowserDialog', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        calls.push({ url, method, body: init?.body ? String(init.body) : undefined });

        if (url.startsWith('/api/ai/projects/folders')) {
          return jsonResponse({
            dir: 'C:/Users/demo/Github',
            parent: 'C:/Users/demo',
            roots: [{ label: 'Workspace', path: 'C:/Users/demo/Github' }],
            folders: [{ name: 'multiplexity', path: 'C:/Users/demo/Github/multiplexity' }],
          });
        }
        if (url === '/api/ai/projects' && method === 'PATCH') {
          const body = JSON.parse(String(init?.body));
          return jsonResponse({
            project: {
              id: body.id,
              name: body.name,
              source_type: body.sourceType,
              folder_path: body.folderPath,
              vm_id: body.vmId || '',
            },
          });
        }
        return jsonResponse({});
      }),
    );

    const onUpdated = vi.fn();
    render(
      <ChatProjectModal
        open
        vms={[]}
        initialProject={{ id: 'proj-1', name: 'Multiplexity', source_type: 'local', folder_path: 'C:/Users/demo/Github', vm_id: '' }}
        onClose={vi.fn()}
        onCreated={vi.fn()}
        onUpdated={onUpdated}
      />,
    );

    expect(screen.getByText('Project settings')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Multiplexity Core' } });
    fireEvent.click(screen.getByRole('button', { name: 'Browse workspace folder' }));
    const folderBtn = await screen.findByRole('button', { name: 'multiplexity' });
    fireEvent.click(folderBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Select Folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(onUpdated).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'proj-1',
          name: 'Multiplexity Core',
          folder_path: 'C:/Users/demo/Github/multiplexity',
        }),
      ),
    );
    expect(calls.some(c => c.url === '/api/ai/projects' && c.method === 'PATCH')).toBe(true);
  });

  it('Page alignment: Artifacts uses SecondaryShell/SecondarySidebar + primary Save, Activity rows toggle data-selected with transparent rest, and CodeReview Select uses ui-field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/artifacts') {
          return jsonResponse({ files: [{ name: 'AGENTS.md', size: 64 }] });
        }
        if (url.startsWith('/api/artifacts?name=')) {
          return jsonResponse({ name: 'AGENTS.md', content: '# Rules', hash: 'abc123' });
        }
        if (url.startsWith('/api/activity')) {
          return jsonResponse({
            receipts: [
              {
                id: 'rec-1',
                case_id: null,
                actor: 'adiet95',
                action_type: 'restart',
                cluster_label: 'stg-ocp',
                namespace_name: 'payments',
                workload_name: 'payment-api',
                workload_kind: 'Deployment',
                environment: 'staging',
                status: 'success',
                summary: 'Restarted cleanly',
                post_check: '2/2 ready',
                created_at: '2026-11-30T01:00:00Z',
              },
            ],
          });
        }
        if (url.startsWith('/api/scm/profile')) {
          return jsonResponse({ profile: null, desktopOpen: false });
        }
        return jsonResponse({});
      }),
    );

    render(<ArtifactPage />);
    const fileNav = await screen.findByLabelText('Artifact files');
    expect(fileNav.className).toContain('secondary-nav');
    const docBtn = within(fileNav).getByTitle('AGENTS.md');
    fireEvent.click(docBtn);
    await waitFor(() => expect(docBtn.getAttribute('data-selected')).toBe('true'));
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('ui-button-primary');

    cleanup();

    render(
      <MemoryRouter>
        <ActivityPage />
      </MemoryRouter>,
    );
    const receiptBtn = (await screen.findByText(/restart · payments\/payment-api/)).closest('button')!;
    expect(receiptBtn.className).toContain('border-transparent');
    expect(receiptBtn.getAttribute('data-selected')).toBeNull();
    fireEvent.click(receiptBtn);
    expect(receiptBtn.getAttribute('data-selected')).toBe('true');

    cleanup();

    render(
      <MemoryRouter>
        <CodeReview />
      </MemoryRouter>,
    );
    const providerCombo = await screen.findByRole('combobox', { name: 'Code Review Provider' });
    expect(providerCombo.className).toContain('ui-field');
    expect(providerCombo.className).not.toContain('ui-button');
  });
});
