// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LibraryProvider } from '@/components/LibraryProvider';
import { SnackbarProvider } from '@/components/ui';
import LibraryPage from '@/pages/Library';
import SettingsPage from '@/pages/Settings';
import { APP_METADATA, LIBRARY_APPS, getAppMetadata } from '@/lib/library';

const BUILTIN_SKILL_IDS = new Set([
  'linux-admin',
  'kong-admin',
  'database',
  'debugger',
  'diagnose',
  'summarize',
  'explain',
]);

function makeLibrarySnapshot() {
  return {
    apps: {
      'vm-machines': { connections: [{ id: 'ssh-1', label: 'stg-bastion', account: 'ops', endpoint: '10.1.0.8', status: 'ok' }], ready: true, enabled: true },
      databases: { connections: [], ready: false, enabled: false },
      konga: { connections: [], ready: false, enabled: false },
      openshift: { connections: [], ready: false, enabled: false },
      confluent: { connections: [], ready: false, enabled: false },
      'code-review': {
        connections: [
          { id: 'cr-1', kind: 'ghes', label: 'ghes-corp', account: 'alice', endpoint: 'https://git.corp.local', auth: 'pat', status: 'ok', enabled: 1 },
          { id: 'cr-2', kind: 'bitbucket', label: 'bb-staging', account: 'alice-bb', endpoint: 'https://bb.corp.local', status: 'ok', enabled: 0 },
        ],
        ready: true,
        enabled: true,
      },
      bamboo: { connections: [], ready: false, enabled: false },
      sonarqube: { connections: [], ready: false, enabled: false },
      jira: { connections: [], ready: false, enabled: false },
      checkmarx: { connections: [], ready: false, enabled: false },
      mcp: { connections: [], ready: false, enabled: false },
    },
  };
}

function mockFetch(routes: Record<string, unknown>, onPatchSkill?: (body: Record<string, unknown>) => void) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/library/apps')) {
      return new Response(JSON.stringify(routes.apps), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/library/skills') {
      return new Response(JSON.stringify(routes.skills), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith('/api/library/skill?')) {
      const id = new URL('http://localhost' + url).searchParams.get('id') ?? 'debugger';
      return new Response(JSON.stringify({ id, name: id, enabled: true, source: 'builtin', hash: 'h-' + id, content: '# skill' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/library/skill' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      onPatchSkill?.(body);
      return new Response(JSON.stringify({ id: body.id, name: String(body.id), enabled: Boolean(body.enabled), source: 'builtin', hash: 'h-next', content: '# skill' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/policies') {
      return new Response(JSON.stringify({ allowedNonprodEnvs: ['dev', 'sit', 'uat'], maxAiPayloadChars: 32000 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/connectors') {
      return new Response(JSON.stringify({ connectors: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/mcp') {
      return new Response(JSON.stringify(routes.mcp ?? { servers: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
}

describe('Library teardown directory & detail layout', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('defines factual metadata for every registered LIBRARY_APPS entry', () => {
    for (const app of LIBRARY_APPS) {
      const meta = APP_METADATA[app.id];
      expect(meta, `missing metadata for ${app.id}`).toBeDefined();
      expect(meta.overview.length).toBeGreaterThanOrEqual(2);
      expect(meta.permissions.some(p => p.group === 'read')).toBe(true);
      expect(meta.permissions.some(p => p.group === 'write')).toBe(true);
      for (const skillId of meta.skillIds) {
        expect(BUILTIN_SKILL_IDS.has(skillId)).toBe(true);
      }
    }
    expect(getAppMetadata('unknown').overview.length).toBe(1);
  });

  it('renders category directory, filter pills, skills shelf, and clearable empty state', async () => {
    mockFetch({
      apps: makeLibrarySnapshot(),
      skills: {
        skills: [
          { id: 'debugger', name: 'Debugger', enabled: true, source: 'builtin' },
          { id: 'explain', name: 'Explain', enabled: false, source: 'builtin' },
        ],
      },
    });

    render(
      <MemoryRouter initialEntries={['/library']}>
        <LibraryProvider><LibraryPage /></LibraryProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getAllByText('Terminal SSH').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('Connected (2)')).toBeTruthy();
    // Remediation: Apps page no longer renders 'Manage in Settings' button or 'AI Skills & Prompt Workflows' section
    expect(screen.queryByText(/Manage in Settings/i)).toBeNull();
    expect(screen.queryByText(/AI Skills & Prompt Workflows/i)).toBeNull();
    // Provider SVG marks rendered for third-party providers; Terminal SSH uses fallback icon
    expect(document.querySelector('[data-provider-logo="postgresql"]')).toBeTruthy();
    expect(document.querySelector('[data-provider-logo="github"]')).toBeTruthy();
    expect(document.querySelector('[data-provider-logo="modelcontextprotocol"]')).toBeTruthy();
    expect(document.querySelector('[data-provider-logo="vm-machines"]')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Systems & Data (5)' }));
    expect(screen.getAllByText('Terminal SSH').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Bamboo')).toBeNull();

    const search = screen.getByRole('searchbox', { name: 'Search apps' });
    fireEvent.change(search, { target: { value: 'nonexistent-app-xyz' } });
    expect(screen.getByText('App not found.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Bamboo')).toBeTruthy();
  });

  it('renders detail view with overview, active account, searchable permissions, policy summary, and toggleable skills', async () => {
    const patches: Record<string, unknown>[] = [];
    mockFetch({
      apps: makeLibrarySnapshot(),
      skills: {
        skills: [
          { id: 'debugger', name: 'Debugger', enabled: true, source: 'builtin' },
          { id: 'diagnose', name: 'Diagnose', enabled: true, source: 'builtin' },
        ],
      },
    }, body => patches.push(body));

    render(
      <MemoryRouter initialEntries={['/library?app=code-review']}>
        <LibraryProvider><LibraryPage /></LibraryProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Code Review' })).toBeTruthy());
    expect(screen.queryByText('Open in Settings')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Information' })).toBeTruthy();
    expect(document.querySelector('[data-provider-logo="bitbucket"]')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Active account/i })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Permissions/i })).toBeTruthy();
    expect(screen.getByText(/dev, sit, uat/i)).toBeTruthy();
    expect(screen.getByText(/32,000 chars/i)).toBeTruthy();

    const toolSearch = screen.getByRole('searchbox', { name: 'Search tools' });
    fireEvent.change(toolSearch, { target: { value: 'publish' } });
    expect(screen.getByText('Publish PR review comments upstream')).toBeTruthy();
    expect(screen.queryByText('List pull requests & diff hunks')).toBeNull();

    const skillSwitch = await screen.findByRole('switch', { name: 'Enable included skill Debugger' });
    fireEvent.click(skillSwitch);
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0]).toMatchObject({ id: 'debugger', enabled: false });
  });

  it('renders enhanced Settings page with side navigation matching Library and removes Open in Settings from AppDetail', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/account') return new Response(JSON.stringify({ account: { username: 'adiet95' } }), { status: 200 });
      if (url === '/api/appearance') return new Response(JSON.stringify({ theme: 'light', fontFamily: 'Geist', fontSize: 14, terminalFontSize: 13, colors: {} }), { status: 200 });
      if (url === '/api/artifacts') return new Response(JSON.stringify({ root: 'C:/workspace' }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    }));

    render(
      <MemoryRouter initialEntries={['/settings?section=appearance']}>
        <SnackbarProvider>
          <LibraryProvider><SettingsPage /></LibraryProvider>
        </SnackbarProvider>
      </MemoryRouter>,
    );

    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(nav.querySelectorAll('a').length).toBe(7);
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByLabelText('Font size')).toBeTruthy();
  });

  it('renders /api/mcp servers and discovered tool counts on Library MCP detail view', async () => {
    mockFetch({
      apps: makeLibrarySnapshot(),
      skills: { skills: [] },
      mcp: {
        servers: [
          {
            id: 'mcp-1',
            label: 'Internal SAC MCP',
            transport: 'http',
            target: 'https://mcp.internal/rpc',
            lastStatus: 'ok',
            tools: [{ name: 'smoke_inspect', description: 'Inspect service' }],
          },
        ],
      },
    });

    render(
      <MemoryRouter initialEntries={['/library?app=mcp']}>
        <LibraryProvider><LibraryPage /></LibraryProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Discovered MCP Server Tools (1)')).toBeTruthy();
    expect(screen.getAllByText('Internal SAC MCP').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('http · https://mcp.internal/rpc')).toBeTruthy();
    expect(screen.getByText('1 tools')).toBeTruthy();
  });
});
