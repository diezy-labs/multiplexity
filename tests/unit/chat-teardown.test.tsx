// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Card, SecondaryShell, SecondarySidebar, SnackbarProvider, SpaLink } from '@/components/ui';
import ChatProjectModal from '@/components/ChatProjectModal';
import ChatWorkspace from '@/components/ChatWorkspace';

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

describe('Chat Workspace, Composer & General Components Teardown', () => {
  it('supports interactive transparent/selected Cards and shared SecondarySidebar rail', () => {
    render(
      <MemoryRouter>
        <SecondaryShell
          sidebar={
            <SecondarySidebar
              ariaLabel="Shared rail"
              items={[{ id: 'a', label: 'Section A', to: '/a', active: true }]}
            />
          }
        >
          <Card selected data-testid="sel-card">Selected body</Card>
          <Card data-testid="idle-card">Idle body</Card>
        </SecondaryShell>
      </MemoryRouter>,
    );

    expect(screen.getByLabelText('Shared rail')).toBeTruthy();
    expect(screen.getByTestId('sel-card').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('idle-card').getAttribute('data-selected')).toBeNull();
  });

  it('uses client-side React Router Links in routed context and safe anchor fallback outside router', () => {
    const preventMock = vi.fn();
    render(
      <MemoryRouter initialEntries={['/chat']}>
        <SpaLink to="/settings?section=policies" onClick={e => preventMock(e.defaultPrevented)}>Policies link</SpaLink>
      </MemoryRouter>,
    );
    const link = screen.getByText('Policies link').closest('a')!;
    expect(link.getAttribute('href')).toBe('/settings?section=policies');
    fireEvent.click(link);
    expect(preventMock).toHaveBeenCalled();

    cleanup();
    render(<SpaLink to="/vms">Standalone fallback</SpaLink>);
    expect(screen.getByText('Standalone fallback').getAttribute('href')).toBe('/vms');
  });

  it('creates local or Terminal SSH projects in ChatProjectModal and displays SSH hosts', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/ai/projects/folders')) {
        return new Response(
          JSON.stringify({
            dir: '/opt',
            parent: '/',
            roots: [{ label: 'Workspace', path: '/opt' }],
            folders: [{ name: 'services', path: '/opt/services' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/ai/projects' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({
          project: {
            id: 'proj-ssh-1',
            name: body.name,
            source_type: body.sourceType,
            folder_path: body.folderPath,
            vm_id: body.vmId,
          },
        }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onCreated = vi.fn();

    render(
      <ChatProjectModal
        open
        vms={[{ id: 'vm-1', label: 'prod-bastion', host: '10.0.1.5', username: 'ops' }]}
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Prod Ops' } });
    fireEvent.click(screen.getByLabelText('Select source device'));
    fireEvent.click(screen.getByText('prod-bastion'));
    fireEvent.click(screen.getByRole('button', { name: 'Browse workspace folder' }));
    const servicesBtn = await screen.findByRole('button', { name: 'services' });
    fireEvent.click(servicesBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Select Folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({
      id: 'proj-ssh-1',
      source_type: 'ssh',
      vm_id: 'vm-1',
      folder_path: '/opt/services',
    })));
  });

  it('shows No connected remotes and Terminal SSH link when zero VMs exist', () => {
    render(<ChatProjectModal open vms={[]} onClose={vi.fn()} onCreated={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('Select source device'));
    expect(screen.getByText('No connected remotes')).toBeTruthy();
    expect(screen.getByText('Add remote in Terminal SSH').closest('a')?.getAttribute('href')).toBe('/vms');
  });

  it('renders 2nd sidebar Projects+Recents, external user hover row below bubble, Summary drawer, More menu, and Effort slider', async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, opts?: RequestInit) => {
      calls.push({ url, method: opts?.method });
      if (url === '/api/ai/settings') {
        return new Response(JSON.stringify({
          provider: 'codex',
          model: 'gpt-5',
          connections: [{ provider: 'codex', model: 'gpt-5', configured: true, cliPath: '', apiKeyHint: '', profile: { enabled: true } }],
        }));
      }
      if (url === '/api/ai/projects') {
        return new Response(JSON.stringify({
          projects: [{ id: 'p1', name: 'Multiplexity', source_type: 'local', folder_path: 'workspaces/multiplexity', vm_id: '' }],
        }));
      }
      if (url === '/api/ai/conversations' && !opts?.method) {
        return new Response(JSON.stringify({
          conversations: [{ id: 'c1', title: 'Inspect payment logs', archived: 0, pinned: 1, project_id: 'p1', updated_at: '2026-11-29T10:00:00Z' }],
        }));
      }
      if (url === '/api/ai/conversations/fork') {
        return new Response(JSON.stringify({
          conversation: { id: 'c2', title: 'Inspect payment logs (fork)', archived: 0, pinned: 0, project_id: 'p1', updated_at: '2026-11-29T10:05:00Z' },
        }), { status: 201 });
      }
      if (url.startsWith('/api/ai/chat')) {
        return new Response(JSON.stringify({
          conversation: { id: 'c1', title: 'Inspect payment logs' },
          messages: [
            { id: 1, role: 'user', content: 'Audit payment logs', created_at: '2026-11-29T10:00:00Z' },
            { id: 2, role: 'assistant', content: 'Verified HikariPool timeout.', created_at: '2026-11-29T10:01:00Z', artifact: 'artifacts/rca.md', sources: [{ label: 'payment-api', kind: 'systemd' }] },
          ],
        }));
      }
      if (url === '/api/vms') return new Response(JSON.stringify([]));
      if (url === '/api/library/skills') return new Response(JSON.stringify({ skills: [] }));
      return new Response(JSON.stringify({}));
    }));

    render(
      <SnackbarProvider>
        <ChatWorkspace />
      </SnackbarProvider>,
    );

    const historyNav = await screen.findByLabelText('Chat history');
    expect(within(historyNav).getByText('Projects')).toBeTruthy();
    expect(within(historyNav).getByText('Recents')).toBeTruthy();
    expect(within(historyNav).getByText('Multiplexity')).toBeTruthy();

    // User request Copy & Edit sit OUTSIDE the user message bubble
    const userBubble = await screen.findByLabelText('Your message');
    expect(within(userBubble).queryByLabelText('Copy message')).toBeNull();
    expect(screen.getByLabelText('Copy message')).toBeTruthy();
    expect(screen.getByLabelText('Edit message')).toBeTruthy();

    // Summary button opens and hides Right Summary Drawer cleanly
    fireEvent.click(screen.getByLabelText('Summary'));
    const drawer = screen.getByLabelText('Conversation summary');
    expect(within(drawer).getByText('artifacts/rca.md')).toBeTruthy();
    expect(within(drawer).getByText('payment-api')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Summary'));
    expect(screen.queryByLabelText('Conversation summary')).toBeNull();

    // More (...) menu renders actions and triggers fork
    fireEvent.click(screen.getByLabelText('Conversation actions'));
    const menu = screen.getByLabelText('Conversation actions menu');
    expect(within(menu).getByText('Unpin chat')).toBeTruthy();
    expect(within(menu).getByText('Move to project')).toBeTruthy();
    fireEvent.click(within(menu).getByText('Fork chat'));
    await waitFor(() => expect(calls.some(c => c.url === '/api/ai/conversations/fork')).toBe(true));

    // Effort & Computing speed removed; Work environment, Connect repository & AI Provider sit cleanly around ChatComposer
    expect(screen.queryByLabelText(/effort$/i)).toBeNull();
    expect(screen.queryByLabelText('Computing speed')).toBeNull();
    expect(screen.getByLabelText(/^Work environment:/)).toBeTruthy();
    expect(screen.getByLabelText(/^Connect repository:/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('AI Provider'));
    expect(within(screen.getByRole('dialog')).getByText('Connected AI Providers')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByText('Select model')).toBeTruthy();

    // + menu includes connected apps with provider branding
    fireEvent.click(screen.getByLabelText('Add to chat'));
    expect(screen.getByText('Connected Apps & Providers')).toBeTruthy();
    expect(screen.getByText('OpenShift')).toBeTruthy();
  });
});
