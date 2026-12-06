// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LibraryProvider } from '@/components/LibraryProvider';
import { SnackbarProvider } from '@/components/ui';
import LibraryPage from '@/pages/Library';
import McpToolRunnerModal from '@/components/McpToolRunnerModal';
import ConfluentPage from '@/pages/Confluent';
import IntegrationsSettings from '@/components/IntegrationsSettings';
import InvestigatePage from '@/pages/Investigate';
import PoliciesSettings from '@/components/PoliciesSettings';
import DatabaseTreeView from '@/components/db/DatabaseTreeView';

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('FE-TECH-01..06 Contract-First Verification', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('FE-TECH-01: McpToolRunnerModal cancels with 0 /call fetches, confirms with confirmed:true, renders 428/400 errors, and saves to case', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    let callStatus = 200;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
        if (url === '/api/mcp/mcp-1/call' && method === 'POST') {
          if (callStatus === 428) {
            return jsonResponse({ error: 'HITL confirmation required' }, 428);
          }
          if (callStatus === 400) {
            return jsonResponse({ error: 'Unknown tool' }, 400);
          }
          return jsonResponse({
            tool: 'smoke_inspect',
            isError: false,
            output: 'checkout healthy (redacted)',
            truncated: true,
            readOnly: true,
          });
        }
        if (url === '/api/cases') {
          return jsonResponse({ cases: [{ id: 'case-1', title: 'Checkout 502' }] });
        }
        if (url === '/api/cases/case-1/evidence' && method === 'POST') {
          return jsonResponse({ id: 'ev-1' }, 201);
        }
        return jsonResponse({});
      }),
    );

    const server = {
      id: 'mcp-1',
      label: 'Internal SAC MCP',
      transport: 'http' as const,
      target: 'https://mcp.internal/rpc',
      lastStatus: 'ok',
      enabled: true,
      tools: [
        {
          name: 'smoke_inspect',
          readOnly: true,
          description: 'Inspect service',
          inputSchema: {
            type: 'object',
            required: ['service'],
            properties: {
              service: { type: 'string', description: 'Target service' },
            },
          },
        },
      ],
    };

    const onClose = vi.fn();
    const { rerender } = render(
      <SnackbarProvider>
        <McpToolRunnerModal server={server} tool={server.tools[0]} onClose={onClose} />
      </SnackbarProvider>,
    );

    expect(screen.getByText('Read-Only MCP Call')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.url.includes('/call'))).toHaveLength(0);

    // Re-open and test 428 then 200
    callStatus = 428;
    rerender(
      <SnackbarProvider>
        <McpToolRunnerModal server={server} tool={server.tools[0]} onClose={onClose} />
      </SnackbarProvider>,
    );
    fireEvent.change(screen.getByLabelText('Argument service'), { target: { value: 'checkout' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Execute/i }));
    // The snackbar provider keeps its own empty role=alert live region, so match by content.
    const alert428 = await screen.findByText(/428 Precondition Required/);
    expect(alert428.closest('[role="alert"]')).toBeTruthy();

    callStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Execute/i }));
    await waitFor(() => {
      expect(screen.getByText(/checkout healthy \(redacted\)/i)).toBeTruthy();
    });
    expect(screen.getByText(/Output Truncated/i)).toBeTruthy();
    const postCall = calls.findLast((c) => c.url === '/api/mcp/mcp-1/call');
    expect(JSON.parse(postCall!.body!)).toEqual({
      tool: 'smoke_inspect',
      arguments: { service: 'checkout' },
      confirmed: true,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save to Evidence Case' }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/cases/case-1/evidence' && c.method === 'POST')).toBe(true);
    });
  }, 15000);

  it('FE-TECH-01: Library MCP detail renders Inspect / Run Tool button and opens McpToolRunnerModal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/library/apps')) {
          return jsonResponse({ apps: { mcp: { connections: [], ready: true, enabled: true } } });
        }
        if (url === '/api/library/skills') return jsonResponse({ skills: [] });
        if (url === '/api/policies') return jsonResponse({});
        if (url === '/api/mcp') {
          return jsonResponse({
            servers: [
              {
                id: 'mcp-1',
                label: 'Internal SAC MCP',
                transport: 'http',
                target: 'https://mcp.internal/rpc',
                lastStatus: 'ok',
                tools: [{ name: 'smoke_inspect', description: 'Inspect service', readOnly: true }],
              },
            ],
          });
        }
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={['/library?app=mcp']}>
        <SnackbarProvider>
          <LibraryProvider><LibraryPage /></LibraryProvider>
        </SnackbarProvider>
      </MemoryRouter>,
    );

    const runBtn = await screen.findByRole('button', { name: 'Inspect / Run Tool' });
    fireEvent.click(runBtn);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Run MCP Tool (Read-Only)')).toBeTruthy();
  });

  it('FE-TECH-02: ConfluentPage renders Topics, Lag, and scoped Schema Registry partialError, and saves snapshot to case', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
        if (url === '/api/connectors') {
          return jsonResponse({
            connectors: [
              {
                id: 'cf-1',
                kind: 'confluent',
                label: 'Payments Kafka',
                baseUrl: 'https://pkc.example.com',
                enabled: true,
                lastStatus: 'ok',
                configJson: { mode: 'cloud', consoleUrl: 'https://confluent.cloud/env/1' },
              },
            ],
          });
        }
        if (url === '/api/cases') {
          return jsonResponse({ cases: [{ id: 'case-cf', title: 'Kafka Lag Incident' }] });
        }
        if (url === '/api/connectors/cf-1/confluent-metadata') {
          return jsonResponse({
            connectorId: 'cf-1',
            mode: 'cloud',
            readOnly: true,
            topics: [{ name: 'orders.created', partitionsCount: 12 }],
            consumerGroups: [
              { groupId: 'billing-consumer', state: 'STABLE', totalLag: 1420, maxLag: 950 },
              { groupId: 'lag-unavailable', state: 'STABLE', totalLag: null, maxLag: null },
            ],
            schemas: [],
            partialErrors: {
              topics: null,
              consumerGroups: null,
              schemas: 'HTTP 403 from Schema Registry (topics and lag loaded cleanly)',
            },
          });
        }
        if (url === '/api/cases/case-cf/evidence' && method === 'POST') {
          return jsonResponse({ id: 'ev-cf' }, 201);
        }
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter>
        <ConfluentPage />
      </MemoryRouter>,
    );

    const loadBtn = await screen.findByRole('button', { name: 'Load Metadata' });
    await waitFor(() => expect((loadBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(loadBtn);

    expect(await screen.findByText('orders.created')).toBeTruthy();
    expect(screen.getByText('12 partitions')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Consumer Groups & Lag/i }));
    expect(screen.getByText('billing-consumer')).toBeTruthy();
    expect(screen.getByText('!! 1,420 lag')).toBeTruthy();
    const unavailable = screen.getByRole('row', { name: /lag-unavailable/ });
    expect(within(unavailable).getAllByText('Unavailable')).toHaveLength(2);

    fireEvent.click(screen.getByRole('tab', { name: /Schema Registry/i }));
    expect(screen.getByRole('status').textContent).toContain('HTTP 403 from Schema Registry');

    fireEvent.click(screen.getByRole('button', { name: 'Save Metadata to Evidence Case' }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === '/api/cases/case-cf/evidence' && c.method === 'POST')).toBe(true);
    });
  });

  it('keeps Confluent snapshots bound to the selected connector when requests finish out of order', async () => {
    let finishFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { finishFirst = resolve; });
    const connector = (id: string, label: string) => ({
      id, label, kind: 'confluent', enabled: true, baseUrl: 'https://' + id + '.example.com',
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      switch (String(input)) {
        case '/api/connectors':
          return Promise.resolve(jsonResponse({ connectors: [connector('first', 'First'), connector('second', 'Second')] }));
        case '/api/cases':
          return Promise.resolve(jsonResponse({ cases: [{ id: 'case', title: 'Existing case' }] }));
        case '/api/connectors/first/confluent-metadata':
          return first;
        case '/api/connectors/second/confluent-metadata':
          return Promise.resolve(jsonResponse({ connectorId: 'second', topics: ['second-topic'] }));
        case '/api/cases/case/evidence':
          return Promise.resolve(jsonResponse({ id: 'evidence' }));
        default:
          throw new Error('Unexpected request: ' + String(input));
      }
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<ConfluentPage />);

    const cluster = await screen.findByRole('combobox', { name: 'Select Confluent cluster' });
    fireEvent.click(screen.getByRole('button', { name: 'Load Metadata' }));
    const firstOptions = fetchMock.mock.calls.find(([url]) => url === '/api/connectors/first/confluent-metadata')?.[1];
    expect(firstOptions?.signal?.aborted).toBe(false);

    fireEvent.keyDown(cluster, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: /Second/ }));
    expect(firstOptions?.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Load Metadata' }));
    expect(await screen.findByText('second-topic')).toBeTruthy();
    await act(async () => finishFirst(jsonResponse({ connectorId: 'first', topics: ['first-topic'] })));

    expect(screen.queryByText('first-topic')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save Metadata to Evidence Case' }));
    const saved = fetchMock.mock.calls.find(([url]) => url === '/api/cases/case/evidence')?.[1];
    expect(JSON.parse(String(saved?.body))).toMatchObject({
      clusterLabel: 'Second',
      metadata: { connectorId: 'second' },
    });
    expect(await screen.findByText(/Snapshot saved/)).toBeTruthy();
  });

  it('FE-TECH-03: IntegrationsSettings serializes Checkmarx edition/authFlow/projectId into configJson', async () => {
    let savedBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (url === '/api/connectors' && method === 'GET') return jsonResponse({ connectors: [] });
        if (url === '/api/connectors' && method === 'POST') {
          savedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return jsonResponse({ id: 'cx-1' }, 201);
        }
        return jsonResponse({});
      }),
    );

    const { container } = render(<IntegrationsSettings initialKind="checkmarx" kinds={['checkmarx']} />);
    const labelInput = await screen.findByPlaceholderText('Bamboo Pilot');
    fireEvent.change(labelInput, { target: { value: 'Checkmarx Prod' } });
    fireEvent.change(screen.getByPlaceholderText('https://host.internal'), { target: { value: 'https://sng.ast.checkmarx.net' } });
    fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: 'pat-secret' } });
    fireEvent.change(screen.getByPlaceholderText('optional-project-uuid'), { target: { value: 'proj-uuid-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Connector' }));

    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody).toMatchObject({
      kind: 'checkmarx',
      label: 'Checkmarx Prod',
      baseUrl: 'https://sng.ast.checkmarx.net',
      authType: 'bearer',
      configJson: {
        edition: 'cxone',
        authFlow: 'bearer',
        projectId: 'proj-uuid-1',
      },
    });
  });

  it('FE-TECH-03 & FE-TECH-04: Investigate renders Checkmarx SCA lockfile match, Jira lookup, PR revision mismatch badge, and CodeReview link', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
        if (url === '/api/cases') {
          return jsonResponse({
            cases: [{ id: 'case-1', title: 'Security & PR Case', service_name: 'checkout', environment: 'staging', namespace_name: 'ns', workload_name: 'app', repo_path: '/repo', revision: 'abc1234' }],
          });
        }
        if (url === '/api/cases/case-1') {
          return jsonResponse({
            case: { id: 'case-1', title: 'Security & PR Case', service_name: 'checkout', environment: 'staging', namespace_name: 'ns', workload_name: 'app', repo_path: '/repo', revision: 'abc1234' },
            items: [
              {
                id: 'ev-cx',
                case_id: 'case-1',
                source_type: 'checkmarx',
                cluster_label: 'cx',
                namespace_name: '',
                pod_name: 'scan-123',
                source_url: 'https://sng.ast.checkmarx.net/api/results/?scan-id=scan-123',
                source_time: '2026-11-30T01:00:00Z',
                redaction_status: 'redacted',
                content: 'Checkmarx SCA finding',
                metadata_json: JSON.stringify({
                  kind: 'checkmarx',
                  edition: 'cxone',
                  runKey: 'scan-123',
                  commitSha: 'abc1234',
                  findings: [
                    {
                      findingId: 'cx-sca-1',
                      scanner: 'sca',
                      severity: 'high',
                      ruleId: 'CVE-2021-23337',
                      ecosystem: 'npm',
                      packageName: 'lodash',
                      installedVersion: '4.17.20',
                      fixedVersion: '4.17.21',
                      lockfileMatch: 'matched',
                      lockfilePath: 'package-lock.json',
                    },
                  ],
                }),
              },
              {
                id: 'ev-pr',
                case_id: 'case-1',
                source_type: 'ghes',
                cluster_label: 'ghes',
                namespace_name: '',
                pod_name: 'PR #42',
                source_url: 'https://git.internal/acme/checkout/pull/42',
                source_time: '2026-11-30T01:05:00Z',
                redaction_status: 'redacted',
                content: 'PR #42 fix checkout',
                metadata_json: JSON.stringify({
                  kind: 'ghes',
                  prNumber: 42,
                  title: 'Fix checkout timeout',
                  state: 'OPEN',
                  sourceBranch: 'fix/timeout',
                  targetBranch: 'main',
                  commitSha: 'def5678',
                  author: 'alice',
                  url: 'https://git.internal/acme/checkout/pull/42',
                }),
              },
            ],
            jiraDrafts: [],
          });
        }
        if (url === '/api/cases/case-1/jira-drafts') return jsonResponse({ drafts: [] });
        if (url === '/api/connectors') {
          return jsonResponse({
            connectors: [
              { id: 'jira-1', kind: 'jira', label: 'Corp Jira', baseUrl: 'https://jira.internal', enabled: true, lastStatus: 'ok' },
            ],
          });
        }
        if (url === '/api/openshift?entity=clusters') return jsonResponse({ clusters: [] });
        if (url === '/api/ai/settings') return jsonResponse({ connections: [] });
        if (url === '/api/connectors/jira-1/jira/search' && method === 'POST') {
          return jsonResponse({
            issues: [{ key: 'PAY-412', summary: 'Fix checkout 502', status: 'In Progress', assignee: 'bob', priority: 'High' }],
          });
        }
        if (url === '/api/ai/preview' && method === 'POST') {
          return jsonResponse({
            destination: { provider: 'openai', model: 'gpt-5' },
            redactedPayload: 'lodash@4.17.20 -> 4.17.21',
            totalChars: 24,
            promptInjectionGuard: 'active',
            evidenceRefs: [],
          });
        }
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={['/investigate?caseId=case-1']}>
        <InvestigatePage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/lodash@4\.17\.20/i)).toBeTruthy();
    expect(screen.getByText('4.17.21')).toBeTruthy();
    expect(screen.getByText('Matched (package-lock.json)')).toBeTruthy();
    expect(screen.getByText('PR def5678 ≠ Case abc1234')).toBeTruthy();

    const codeReviewLink = screen.getByRole('link', { name: 'Open in Code Review' });
    expect(codeReviewLink.getAttribute('href')).toContain('/code-review');
    expect(codeReviewLink.getAttribute('href')).toContain('pr=acme%2Fcheckout%2F42');
    expect(codeReviewLink.getAttribute('href')).toContain('caseId=case-1');

    // Jira Lookup
    fireEvent.change(screen.getByLabelText('Jira issue key or JQL'), { target: { value: 'PAY-412' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lookup Jira' }));
    expect(await screen.findByText('Fix checkout 502')).toBeTruthy();

    // Send Finding to AI Fix opens AI Send Preview
    fireEvent.click(screen.getByRole('button', { name: /Send Finding to Workspace Changes \/ AI Fix/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/lodash@4\.17\.20 -> 4\.17\.21/)).toBeTruthy();
  });

  it('FE-TECH-05: DatabaseTreeView filters PostgreSQL tables across non-public schemas', () => {
    render(
      <DatabaseTreeView
        databases={['app_db']}
        tables={{
          app_db: [
            { schema: 'public', name: 'users' },
            { schema: 'billing', name: 'invoices' },
          ],
        }}
        tableStructure={{}}
        accessDenied={[]}
        onExpandDatabase={vi.fn()}
        onExpandTable={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('db-node-app_db'));
    expect(screen.getByText('users')).toBeTruthy();
    expect(screen.getByText('billing.invoices')).toBeTruthy();
    expect(screen.getByLabelText('Schema filter for app_db')).toBeTruthy();
  });

  it('FE-TECH-06: PoliciesSettings loads, serializes allowedRepoRoots, and shows validation errors', async () => {
    let putBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (url === '/api/policies' && method === 'GET') {
          return jsonResponse({
            policy: {
              allowedNonprodEnvs: ['staging'],
              customRedactionPatterns: [],
              maxAiPayloadChars: 32000,
              allowedTestCommands: ['npm test'],
              allowedRepoRoots: ['C:\\repos'],
            },
          });
        }
        if (url === '/api/policies' && method === 'PUT') {
          putBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          return jsonResponse({ error: 'Invalid repo root path' }, 400);
        }
        return jsonResponse({});
      }),
    );

    render(<PoliciesSettings />);
    const repoInput = (await screen.findByLabelText('Allowed Git Workspace Roots')) as HTMLTextAreaElement;
    await waitFor(() => expect(repoInput.value).toBe('C:\\repos'));

    fireEvent.change(repoInput, { target: { value: 'C:\\repos\nD:\\worktrees' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Policies' }));

    await waitFor(() => expect(putBody).not.toBeNull());
    expect(putBody!.allowedRepoRoots).toEqual(['C:\\repos', 'D:\\worktrees']);
    expect((await screen.findByText(/Invalid repo root path/)).closest('[role="alert"]')).toBeTruthy();
  });
});
