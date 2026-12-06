// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DashboardLayout from '@/client/DashboardLayout';
import ChatWorkspace from '@/components/ChatWorkspace';
import CodexChatPanel from '@/components/CodexChatPanel';
import { Card, SnackbarProvider } from '@/components/ui';
import KongaPage from '@/pages/Konga';
import OpenshiftPage from '@/pages/Openshift';

vi.mock('@/components/LibraryProvider', () => ({
  useLibraryApps: () => ({ data: { apps: {} }, loading: false, refresh: vi.fn() }),
}));

vi.mock('@/components/AppearanceProvider', () => ({
  default: () => null,
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UI/UX Remediation Round 2 (Points 1-6)', () => {
  it('Points 1-3: excludes project chats from Recents, highlights active child only, uses icon tabs toggle, and closes Summary when Snippets opens', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.startsWith('/api/ai/settings')) {
        return jsonResponse({
          provider: 'codex',
          model: 'gpt-5-codex',
          connections: [{ provider: 'codex', model: 'gpt-5-codex', configured: true, saved: true, available: true, profile: { models: [{ id: 'gpt-5-codex', name: 'GPT-5 Codex' }], disabledModels: [] } }],
          agentRuntime: { codexExecutable: '/usr/bin/codex', windows: false, codexHome: '/tmp/codex', managedCodex: false, managedCodexVersion: '0.174.0', managedCodexInstalled: false },
        });
      }
      if (url.startsWith('/api/ai/projects')) {
        return jsonResponse({
          projects: [{ id: 'proj-1', name: 'Multiplexity', source_type: 'local', folder_path: '/tmp/repo' }],
        });
      }
      if (url.startsWith('/api/ai/conversations')) {
        return jsonResponse({
          conversations: [
            { id: 'c-proj', title: 'Project scoped chat', project_id: 'proj-1', archived: 0, pinned: 0, updated_at: '2026-12-06T10:00:00Z', runtime: '' },
            { id: 'c-recent', title: 'Standalone recent chat', project_id: null, archived: 0, pinned: 0, updated_at: '2026-12-06T09:00:00Z', runtime: '' },
          ],
        });
      }
      if (url.startsWith('/api/ai/chat?conversation=c-proj')) {
        return jsonResponse({
          conversation: { id: 'c-proj', title: 'Project scoped chat', project_id: 'proj-1', runtime: '' },
          messages: [{ id: 1, role: 'user', content: 'Hello project' }],
        });
      }
      if (url.startsWith('/api/ai/chat')) {
        return jsonResponse({
          conversation: { id: 'c-recent', title: 'Standalone recent chat', project_id: null, runtime: '' },
          messages: [],
        });
      }
      if (url.startsWith('/api/vms')) return jsonResponse([]);
      if (url.startsWith('/api/connectors')) return jsonResponse({ connectors: [] });
      if (url.startsWith('/api/library/skills')) return jsonResponse({ skills: [] });
      if (url.startsWith('/api/snippets')) return jsonResponse({ snippets: [] });
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/chat']}>
        <DashboardLayout>
          <ChatWorkspace />
        </DashboardLayout>
      </MemoryRouter>,
    );

    const projectBtn = await screen.findByRole('button', { name: 'Multiplexity' });
    const historySidebar = projectBtn.closest('.secondary-nav') as HTMLElement | null;
    expect(historySidebar).not.toBeNull();
    expect(within(historySidebar!).getAllByText('Standalone recent chat').length).toBe(1);
    expect(within(historySidebar!).queryByText('Project scoped chat')).toBeNull();

    // Expand Multiplexity project and activate child chat
    fireEvent.click(projectBtn);
    const childBtn = await within(historySidebar!).findByRole('button', { name: 'Project scoped chat' });
    fireEvent.click(childBtn);

    await waitFor(() => {
      const childRow = childBtn.closest('[data-sidebar-menu]');
      const projectRow = projectBtn.closest('[data-sidebar-menu]');
      expect(childRow?.className.split(' ')).toContain('bg-[var(--ui-hover)]');
      expect(projectRow?.className.split(' ')).not.toContain('bg-[var(--ui-hover)]');
    });
    // Project chat still appears only once in sidebar (under Projects, not duplicated under Recents)
    expect(within(historySidebar!).getAllByText('Project scoped chat').length).toBe(1);

    // Point 2: Show tabs button is icon-only while preserving aria-label="Show tabs"
    const showTabsBtn = screen.getByRole('button', { name: 'Show tabs' });
    expect(showTabsBtn.textContent?.trim()).toBe('');
    expect(showTabsBtn.querySelector('svg')).not.toBeNull();

    // Point 3: Opening Summary and then Snippets enforces mutual exclusivity
    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(screen.getByRole('complementary', { name: 'Conversation summary' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Snippets' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Snippets popup' })).toBeTruthy();
      expect(screen.queryByRole('complementary', { name: 'Conversation summary' })).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    await waitFor(() => {
      expect(screen.getByRole('complementary', { name: 'Conversation summary' })).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: 'Snippets popup' })).toBeNull();
    });
  });

  it('Point 4: CodexChatPanel displays saved Codex sessions during setup and lets ready sessions import runtime threads', () => {
    const onContinue = vi.fn();
    const onImport = vi.fn();
    const savedSession = {
      id: 'codex-1',
      title: 'Existing Codex investigation',
      archived: 0,
      pinned: 0,
      updated_at: '2026-12-06T10:00:00Z',
      runtime: 'codex-app-server' as const,
      resume_model: 'gpt-5-codex',
    };

    const { rerender } = render(
      <MemoryRouter>
        <CodexChatPanel
          readiness="unavailable"
          empty
          sessions={[savedSession]}
          onRetry={vi.fn()}
          onContinue={onContinue}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Existing Codex investigation')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onContinue).toHaveBeenCalledWith(savedSession);

    rerender(
      <MemoryRouter>
        <CodexChatPanel
          readiness="ready"
          empty
          resumable={savedSession}
          sessions={[savedSession]}
          runtimeThreads={[{ id: 'thr-99', title: 'Native Codex Thread', preview: 'Check logs', cwd: '/tmp/brimo', conversationId: null }]}
          onRetry={vi.fn()}
          onContinue={onContinue}
          onImportThread={onImport}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Native Codex Thread')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load session' }));
    expect(onImport).toHaveBeenCalledWith('thr-99');
  });

  it('Points 5-6: Konga and OpenShift render borderless list items with pagination and static Cards do not apply hover styles in globals.css', async () => {
    const globalsCss = readFileSync(resolve(process.cwd(), 'src/styles/globals.css'), 'utf8');
    expect(globalsCss).not.toContain('.ui-card:hover');
    expect(globalsCss).not.toContain('.ui-card:focus-within');

    const { container: cardContainer } = render(
      <Card as="section">
        <div>Static content</div>
      </Card>,
    );
    expect(cardContainer.querySelector('section')?.className).not.toContain('ui-card-interactive');

    const services = Array.from({ length: 12 }, (_, idx) => ({
      id: `svc-${idx + 1}`,
      name: `service-${String(idx + 1).padStart(2, '0')}`,
      protocol: 'http',
      host: '10.0.0.10',
      port: 8080,
      path: '/api',
    }));
    const pods = Array.from({ length: 12 }, (_, idx) => ({
      metadata: { name: `pod-${String(idx + 1).padStart(2, '0')}` },
      status: { phase: 'Running', podIP: `10.1.0.${idx + 1}` },
      spec: { nodeName: 'worker-1', containers: [{ name: 'app' }] },
    }));

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : String(input);
      if (url.includes('/api/konga?entity=connection')) {
        return jsonResponse({ adminUrl: 'http://localhost:8001', hasToken: false, connected: true });
      }
      if (url.includes('/api/konga?entity=services')) {
        return jsonResponse({ data: services, offset: null });
      }
      if (url === '/api/openshift?entity=clusters') {
        return jsonResponse({ clusters: [{ id: 'c1', label: 'Dev Cluster', apiUrl: 'https://api.dev', consoleUrl: '', authType: 'token', idp: '', username: '', insecureTls: false, hasToken: true }] });
      }
      if (url.includes('/api/openshift') && url.includes('entity=projects')) {
        return jsonResponse({ items: [{ metadata: { name: 'brimo' } }] });
      }
      if (url.includes('/api/openshift') && url.includes('entity=pods')) {
        return jsonResponse({ items: pods });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter>
        <KongaPage />
      </MemoryRouter>,
    );

    const kongaList = await screen.findByRole('list');
    expect(kongaList.closest('.ui-card')).toBeNull();
    expect(within(kongaList).getAllByRole('listitem').length).toBe(10);
    expect(screen.getByText('service-01')).toBeTruthy();
    expect(screen.queryByText('service-11')).toBeNull();

    const kongaPagination = screen.getByRole('navigation', { name: 'Pagination' });
    fireEvent.click(within(kongaPagination).getByRole('button', { name: 'Page 2' }));
    expect(screen.getByText('service-11')).toBeTruthy();

    cleanup();
    render(
      <MemoryRouter>
        <SnackbarProvider>
          <OpenshiftPage />
        </SnackbarProvider>
      </MemoryRouter>,
    );

    const ocpList = await screen.findByRole('list');
    expect(ocpList.closest('.ui-card')).toBeNull();
    expect(within(ocpList).getAllByRole('listitem').length).toBe(10);
    expect(screen.getByText('pod-01')).toBeTruthy();
    expect(screen.queryByText('pod-11')).toBeNull();

    const ocpPagination = screen.getByRole('navigation', { name: 'Pagination' });
    fireEvent.click(within(ocpPagination).getByRole('button', { name: 'Page 2' }));
    expect(screen.getByText('pod-11')).toBeTruthy();
  });
});
