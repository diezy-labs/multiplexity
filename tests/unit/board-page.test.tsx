// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BoardPage from '@/pages/Board';
import type { AiProviderProfile, BoardDetail, BoardRole, EvidenceCaseSummary } from '@/lib/board';

function makeFixtures() {
  const profiles: AiProviderProfile[] = [
    {
      id: 'prof-claude',
      label: 'Claude Team Key',
      provider: 'claude',
      model: 'claude-sonnet-4-20250514',
      cliPath: '',
      endpoint: '',
      hasKey: true,
    },
  ];
  const roles: BoardRole[] = [
    {
      id: 'role-architect',
      name: 'Spec Architect',
      description: 'Writes specs',
      systemPrompt: 'Design the change',
      skillIds: ['plan'],
      providerProfileId: null,
      provider: 'openai',
      modelOverride: 'gpt-4o',
      effort: 'high',
      permission: 'read-only',
      executionMode: 'api_analyze',
      allowedMcp: [],
    },
    {
      id: 'role-implementer',
      name: 'Implementer',
      description: 'Writes code',
      systemPrompt: 'Implement cleanly',
      skillIds: ['tdd'],
      providerProfileId: 'prof-claude',
      provider: 'claude',
      modelOverride: 'claude-sonnet-4-20250514',
      effort: 'default',
      permission: 'allow-all',
      executionMode: 'cli_worktree',
      allowedMcp: [],
    },
  ];
  const evidenceCases: EvidenceCaseSummary[] = [
    {
      id: 'case-1',
      title: 'Checkout Timeout Incident',
      service_name: 'payments',
      environment: 'prod',
      evidence_count: 3,
    },
  ];
  const detail: BoardDetail = {
    board: {
      id: 'board-1',
      name: 'Core Delivery',
      project_id: '',
      repo_path: 'C:/repos/multiplexity',
      base_branch: 'main',
    },
    stages: [
      {
        id: 'stage-spec',
        board_id: 'board-1',
        name: 'Spec',
        position: 0,
        role_id: 'role-architect',
        auto_trigger: 0,
        requires_approval: 1,
        handoff_prompt_template: '',
      },
      {
        id: 'stage-build',
        board_id: 'board-1',
        name: 'Build',
        position: 1,
        role_id: 'role-implementer',
        auto_trigger: 1,
        requires_approval: 0,
        handoff_prompt_template: 'Focus on tests',
      },
    ],
    cards: [
      {
        id: 'card-1',
        board_id: 'board-1',
        stage_id: 'stage-spec',
        issue_key: 'WRK-1',
        title: 'Harden OAuth refresh lock',
        description: 'Avoid parallel refresh storms.',
        priority: 'high',
        position: 0,
        branch_name: 'board/wrk-1',
        worktree_path: 'C:/tmp/wt-wrk-1',
        linked_case_id: 'case-1',
      },
    ],
    runs: [
      {
        id: 'run-1',
        card_id: 'card-1',
        stage_id: 'stage-spec',
        role_id: 'role-architect',
        provider: 'openai',
        model: 'gpt-4o',
        status: 'waiting_approval',
        prompt_snapshot: 'prompt',
        output_markdown: 'Ready for review.',
        diff_patch: 'diff --git a/src/auth.ts b/src/auth.ts\n+lock()',
        error_message: '',
      },
    ],
  };
  return { profiles, roles, evidenceCases, detail };
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('BoardPage workflow & per-role AI providers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders role AI provider badges, edits cards with evidence cases, and triggers/approves runs', async () => {
    const fixtures = makeFixtures();
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];

    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, method, body });

      if (url === '/api/boards' && method === 'GET') {
        return jsonResponse({ boards: [fixtures.detail.board] });
      }
      if (url === '/api/boards/board-1' && method === 'GET') {
        return jsonResponse(fixtures.detail);
      }
      if (url === '/api/board-roles' && method === 'GET') {
        return jsonResponse({ roles: fixtures.roles });
      }
      if (url === '/api/ai/profiles' && method === 'GET') {
        return jsonResponse({ profiles: fixtures.profiles });
      }
      if (url === '/api/cases' && method === 'GET') {
        return jsonResponse({ cases: fixtures.evidenceCases });
      }
      if (url === '/api/board-roles/role-architect' && method === 'PATCH') {
        fixtures.roles[0] = { ...fixtures.roles[0], ...(body as Partial<BoardRole>) };
        return jsonResponse({ role: fixtures.roles[0] });
      }
      if (url === '/api/board-cards/card-1' && method === 'PATCH') {
        fixtures.detail.cards[0] = {
          ...fixtures.detail.cards[0],
          title: String(body?.title ?? fixtures.detail.cards[0].title),
        };
        return jsonResponse({ card: fixtures.detail.cards[0] });
      }
      if (url === '/api/boards/board-1/cards' && method === 'POST') {
        const created = {
          ...fixtures.detail.cards[0],
          id: 'card-2',
          issue_key: 'WRK-2',
          title: String(body?.title ?? 'New Task'),
          linked_case_id: String(body?.linkedCaseId ?? ''),
        };
        fixtures.detail.cards.push(created);
        return jsonResponse({ card: created }, 201);
      }
      if (url === '/api/board-runs/run-1/approve' && method === 'POST') {
        fixtures.detail.runs[0] = { ...fixtures.detail.runs[0], status: 'completed' };
        return jsonResponse({ run: fixtures.detail.runs[0] });
      }
      if (url === '/api/boards/board-1/stages' && method === 'PUT') {
        return jsonResponse({ stages: fixtures.detail.stages });
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });

    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('WRK-1')).toBeTruthy();
    });

    // Stages show distinct AI providers per role
    expect(screen.getByText('openai')).toBeTruthy();
    expect(screen.getByText('claude')).toBeTruthy();

    // Select card & verify evidence case badge, Workspace diff link, Edit Card, and Approve Gate
    fireEvent.click(screen.getByText('Harden OAuth refresh lock'));
    expect(screen.getByText('Case: Checkout Timeout Incident')).toBeTruthy();
    const diffLink = screen.getByRole('link', { name: 'Open Diff in Workspace' }) as HTMLAnchorElement;
    expect(diffLink.getAttribute('href')).toContain('/workspace?repo=C%3A%2Frepos%2Fmultiplexity');
    expect(diffLink.getAttribute('href')).toContain('&diff=');

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Edit Card Title'), {
      target: { value: 'Harden OAuth lock v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Card' }));

    await waitFor(() => {
      expect(calls.some(c => c.url === '/api/board-cards/card-1' && c.method === 'PATCH')).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Approve Gate' }));
    await waitFor(() => {
      expect(calls.some(c => c.url === '/api/board-runs/run-1/approve' && c.method === 'POST')).toBe(true);
    });

    // Open Roles & AI Providers modal, change AI Provider via Radix Select, and save
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
    if (!Element.prototype.hasPointerCapture) {
      Element.prototype.hasPointerCapture = () => false;
    }
    fireEvent.click(screen.getByRole('button', { name: 'Roles & AI Providers' }));
    expect(screen.getByRole('button', { name: 'Save Role' })).toBeTruthy();
    const providerTrigger = screen.getByRole('combobox', { name: 'AI Provider' });
    fireEvent.keyDown(providerTrigger, { key: 'ArrowDown' });
    const geminiOption = await screen.findByRole('option', { name: /Gemini/i });
    fireEvent.click(geminiOption);
    fireEvent.click(screen.getByRole('button', { name: 'Save Role' }));

    await waitFor(() => {
      const rolePatch = calls.find(c => c.url === '/api/board-roles/role-architect' && c.method === 'PATCH');
      expect(rolePatch?.body?.provider).toBe('gemini');
    });

    // Clicking + New Role enters create mode without stale Delete Role action
    fireEvent.click(screen.getByRole('button', { name: '+ New Role' }));
    expect(screen.getByRole('button', { name: 'Create Role' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Role' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Open Stage Pipeline modal and save stages
    fireEvent.click(screen.getByRole('button', { name: 'Stage Pipeline' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Pipeline' }));
    await waitFor(() => {
      expect(calls.some(c => c.url === '/api/boards/board-1/stages' && c.method === 'PUT')).toBe(true);
    });
  });
});
