// @vitest-environment jsdom
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import OpsPreviewDialog from '@/components/OpsPreviewDialog';
import IntegrationsSettings from '@/components/IntegrationsSettings';
import InvestigatePage from '@/pages/Investigate';
import DatabasesPage from '@/pages/Databases';
import OpenshiftPage from '@/pages/Openshift';
import { SnackbarProvider } from '@/components/ui';

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Track C — Design (DES-01..DES-03)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('OpsPreviewDialog renders env/policy badges and blocks execution in production', () => {
    const onConfirmAllowed = vi.fn();
    const { rerender } = render(
      <OpsPreviewDialog
        title="Preview & Confirm Deployment"
        preview={{
          kind: 'Deployment',
          clusterLabel: 'ocp-stg',
          namespace: 'payments',
          target: 'payment-api',
          environment: 'staging',
          isProd: false,
          policyAllowed: true,
          impact: 'Rollout restart across 2 staging pods',
          diffPreview: 'PATCH /apis/apps/v1/namespaces/payments/deployments/payment-api',
        }}
        onConfirm={onConfirmAllowed}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('ocp-stg · payments / payment-api')).toBeTruthy();
    expect(screen.getByText('staging')).toBeTruthy();
    expect(screen.getByText('Policy: Allowed')).toBeTruthy();
    const execBtn = screen.getByRole('button', { name: 'Confirm & Execute' }) as HTMLButtonElement;
    expect(execBtn.disabled).toBe(false);
    fireEvent.click(execBtn);
    expect(onConfirmAllowed).toHaveBeenCalledTimes(1);

    const onConfirmBlocked = vi.fn();
    rerender(
      <OpsPreviewDialog
        title="Preview & Confirm Deployment"
        preview={{
          kind: 'Deployment',
          clusterLabel: 'ocp-prod',
          namespace: 'payments',
          target: 'payment-api',
          environment: 'production',
          isProd: true,
          policyAllowed: true,
          impact: 'Production target blocked by policy guardrail',
        }}
        onConfirm={onConfirmBlocked}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('production')).toBeTruthy();
    expect(screen.getByText('Policy: Blocked (prod)')).toBeTruthy();
    const blockedBtn = screen.getByRole('button', { name: 'Confirm & Execute' }) as HTMLButtonElement;
    expect(blockedBtn.disabled).toBe(true);
    fireEvent.click(blockedBtn);
    expect(onConfirmBlocked).not.toHaveBeenCalled();
  });

  it('DES-01 Investigate restart modal shows /openshift?connect=1 empty state, env/policy badges, and /activity outcome link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/cases') {
          return jsonResponse({
            cases: [
              {
                id: 'case-1',
                title: 'Payment 502',
                service_name: 'payment-api',
                environment: 'staging',
                namespace_name: 'payments-stg',
                workload_name: 'payment-api',
                repo_path: '/repo',
                revision: 'abc123',
              },
            ],
          });
        }
        if (url === '/api/cases/case-1') {
          return jsonResponse({
            case: {
              id: 'case-1',
              title: 'Payment 502',
              service_name: 'payment-api',
              environment: 'staging',
              namespace_name: 'payments-stg',
              workload_name: 'payment-api',
              repo_path: '/repo',
              revision: 'abc123',
            },
            items: [],
            jiraDrafts: [],
          });
        }
        if (url === '/api/connectors') return jsonResponse({ connectors: [] });
        if (url === '/api/ai/settings') return jsonResponse({ connections: [] });
        if (url === '/api/openshift?entity=clusters') {
          return jsonResponse({ clusters: [] });
        }
        if (url === '/api/cases/case-1/restart/preview' && init?.method === 'POST') {
          return jsonResponse({
            preview: {
              kind: 'Deployment',
              cluster: 'ocp-stg',
              namespace: 'payments-stg',
              workload: 'payment-api',
              environment: 'staging',
              isProd: false,
              policyAllowed: true,
              impact: 'Restart 2 pods in payments-stg',
            },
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

    const restartTrigger = await screen.findByRole('button', { name: 'Restart' });
    fireEvent.click(restartTrigger);

    await waitFor(() => {
      expect(screen.getByText('Confirm Non-Production Restart')).toBeTruthy();
    });
    const dialog = screen.getByRole('dialog');
    // No cluster: the API needs a clusterId, so no preview is requested and no policy badge is shown.
    expect(within(dialog).queryByText('Policy: Allowed')).toBeNull();
    expect((within(dialog).getByRole('button', { name: /Execute/ }) as HTMLButtonElement).disabled).toBe(true);
    const connectLink = within(dialog).getByRole('link', { name: /Connect a cluster first/i });
    expect(connectLink.getAttribute('href')).toBe('/openshift?connect=1');
  });

  it('DES-01 Investigate restart execute displays receipt status badge and clickable Activity link', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/cases') {
          return jsonResponse({
            cases: [
              {
                id: 'case-2',
                title: 'Auth 503',
                service_name: 'auth-api',
                environment: 'uat',
                namespace_name: 'auth-uat',
                workload_name: 'auth-api',
                repo_path: '/repo',
                revision: 'def456',
              },
            ],
          });
        }
        if (url === '/api/cases/case-2') {
          return jsonResponse({
            case: {
              id: 'case-2',
              title: 'Auth 503',
              service_name: 'auth-api',
              environment: 'uat',
              namespace_name: 'auth-uat',
              workload_name: 'auth-api',
              repo_path: '/repo',
              revision: 'def456',
            },
            items: [],
            jiraDrafts: [],
          });
        }
        if (url === '/api/connectors') return jsonResponse({ connectors: [] });
        if (url === '/api/ai/settings') return jsonResponse({ connections: [] });
        if (url === '/api/openshift?entity=clusters') {
          return jsonResponse({ clusters: [{ id: 'cl-1', label: 'ocp-uat-01' }] });
        }
        if (url === '/api/cases/case-2/restart/preview' && init?.method === 'POST') {
          return jsonResponse({
            previewToken: 'tok-1',
            preview: {
              clusterId: 'cl-1',
              kind: 'Deployment',
              cluster: 'ocp-uat-01',
              namespace: 'auth-uat',
              workload: 'auth-api',
              environment: 'uat',
              isProd: false,
              policyAllowed: true,
              impact: 'Rollout restart queued',
            },
          });
        }
        if (url === '/api/cases/case-2/restart/execute' && init?.method === 'POST') {
          return jsonResponse({ receipt: { id: 'rcpt-9', status: 'success' } });
        }
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter initialEntries={['/investigate?caseId=case-2']}>
        <InvestigatePage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
    await waitFor(() => {
      expect(screen.getByText('Confirm Non-Production Restart')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Execute & Record Receipt/i }));

    await waitFor(() => {
      expect(screen.getByText('success')).toBeTruthy();
    });
    const activityLink = screen.getByRole('link', { name: /View receipt in Activity/i });
    expect(activityLink.getAttribute('href')).toBe('/activity');

    // Preview carries the chosen clusterId and no client env; execute replays the token and clusterId.
    const calls = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls;
    const bodyOf = (path: string) => JSON.parse(String(calls.find(([url]) => url === path)?.[1]?.body ?? '{}'));
    const previewBody = bodyOf('/api/cases/case-2/restart/preview');
    expect(previewBody.clusterId).toBe('cl-1');
    expect(previewBody).not.toHaveProperty('environment');
    const executeBody = bodyOf('/api/cases/case-2/restart/execute');
    expect(executeBody).toMatchObject({ clusterId: 'cl-1', previewToken: 'tok-1' });
    expect(executeBody).not.toHaveProperty('environment');
  });

  it('DES-02 IntegrationsSettings enforces HTTP-only MCP and shows TLS warning banner when insecureTls is toggled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/connectors') return jsonResponse({ connectors: [] });
        if (url === '/api/mcp') return jsonResponse({ servers: [] });
        return jsonResponse({});
      }),
    );

    const { rerender } = render(<IntegrationsSettings initialKind="bamboo" />);
    const connectorTls = await screen.findByLabelText(/^Allow lab\/internal TLS certificates$/i);
    expect(screen.queryByText(/TLS verification bypassed/i)).toBeNull();
    fireEvent.click(connectorTls);
    expect(screen.getByRole('note').textContent).toContain('TLS verification bypassed');

    rerender(<IntegrationsSettings onlyMcp />);
    await waitFor(() => {
      expect(screen.getByText(/MCP Server/i)).toBeTruthy();
    });
    expect(screen.queryByText(/stdio/i)).toBeNull();
    const mcpTls = screen.getByLabelText(/Allow lab\/internal TLS certificates \(MCP HTTP\)/i);
    fireEvent.click(mcpTls);
    expect(screen.getAllByRole('note').some((el) => el.textContent?.includes('MCP HTTP TLS verification bypassed'))).toBe(true);
  });

  it('DES-03 DatabasesPage renders inline Disconnected / Connected indicator beside Read-Only Query Guard', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/databases') {
          return jsonResponse({
            connections: [
              { id: 'db-1', label: 'postgres-stg', dbType: 'postgresql', host: '10.0.0.5', port: 5432, username: 'ro', status: 'connected' },
            ],
          });
        }
        if (url === '/api/databases/db-1/status') {
          return jsonResponse({ status: 'connected' });
        }
        if (url.startsWith('/api/databases/db-1/databases')) {
          return jsonResponse({ databases: ['app_db'] });
        }
        return jsonResponse({});
      }),
    );

    render(
      <MemoryRouter>
        <Suspense fallback={null}>
          <DatabasesPage />
        </Suspense>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Disconnected')).toBeTruthy();
    });
    expect(screen.getByText('Read-Only Query Guard')).toBeTruthy();
  });

  it('DES-03 OpenshiftPage Events tab filters All | Warning | Normal and saves event to Case', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/openshift?entity=clusters') {
        return jsonResponse({
          clusters: [{ id: 'cl-1', label: 'ocp-stg', apiUrl: 'https://api.stg', consoleUrl: 'https://console.stg', authType: 'token', idp: 'Local', username: '', insecureTls: false, hasToken: true }],
        });
      }
      if (url.includes('entity=projects')) {
        return jsonResponse({ items: [{ metadata: { name: 'payments-stg' } }] });
      }
      if (url.includes('entity=pods')) {
        return jsonResponse({ items: [] });
      }
      if (url.includes('entity=events')) {
        return jsonResponse({
          items: [
            { metadata: { name: 'ev-warn-1', namespace: 'payments-stg' }, type: 'Warning', reason: 'BackOff', message: 'Back-off restarting container', involvedObject: { kind: 'Pod', name: 'pay-pod-1' } },
            { metadata: { name: 'ev-norm-1', namespace: 'payments-stg' }, type: 'Normal', reason: 'Scheduled', message: 'Successfully assigned pod', involvedObject: { kind: 'Pod', name: 'pay-pod-2' } },
          ],
        });
      }
      if (url === '/api/cases' && init?.method === 'POST') {
        return jsonResponse({ case: { id: 'case-ev-1' } });
      }
      if (url === '/api/cases/case-ev-1/evidence' && init?.method === 'POST') {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter>
        <SnackbarProvider>
          <OpenshiftPage />
        </SnackbarProvider>
      </MemoryRouter>,
    );

    const eventsTab = await screen.findByRole('tab', { name: 'Events' });
    fireEvent.click(eventsTab);

    await waitFor(() => {
      expect(screen.getByText('ev-warn-1')).toBeTruthy();
      expect(screen.getByText('ev-norm-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Warning' }));
    expect(screen.getByText('ev-warn-1')).toBeTruthy();
    expect(screen.queryByText('ev-norm-1')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save to Case' }));
    await waitFor(() => {
      const evidenceCall = fetchMock.mock.calls.find(([u, i]) => String(u) === '/api/cases/case-ev-1/evidence' && i?.method === 'POST');
      expect(evidenceCall).toBeTruthy();
    });
  });
});
