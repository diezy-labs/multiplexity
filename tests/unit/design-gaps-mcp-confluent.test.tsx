// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import McpToolRunnerModal from '@/components/McpToolRunnerModal';
import ConfluentPage from '@/pages/Confluent';

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

const server = { id: 'm1', label: 'SAC MCP', transport: 'http' as const, target: 'https://mcp.example/rpc', lastStatus: 'ok', tools: [] };
const tool = { name: 'smoke_inspect', description: 'Inspect', readOnly: true };

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('McpToolRunnerModal design gaps D1-D4', () => {
  it('shows spec copy, identity rows, guardrail banner and re-probe hint on 400', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/call')) return json({ error: 'Unknown tool' }, 400);
      return json({});
    }));
    render(<McpToolRunnerModal server={server} tool={tool} onClose={() => {}} />);
    expect(screen.getByText('Run MCP Tool (Read-Only)')).toBeTruthy();
    expect(screen.getByText('Origin')).toBeTruthy();
    expect(screen.getByText('http')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Confirm that you trust the server and its credentials grant only read access.');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Execute (Read-Only)' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Re-probe server tools in Integrations');
  });

  it('marks the live region busy while executing and announces completion', async () => {
    let finish!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith('/call')) return new Promise<Response>((res) => { finish = res; });
      return Promise.resolve(json({ cases: [] }));
    }));
    render(<McpToolRunnerModal server={server} tool={tool} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Execute (Read-Only)' }));
    const live = await screen.findByText('Executing tool…');
    expect(live.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Executing…' })).toBeTruthy();
    finish(json({ tool: 'smoke_inspect', isError: false, output: 'ok' }));
    await waitFor(() => expect(screen.getByText('Tool call completed.').getAttribute('role')).toBe('status'));
    expect(screen.getByText('Completed · Read-Only')).toBeTruthy();
  });
});

describe('ConfluentPage design gaps D5-D9', () => {
  function stub(config: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/connectors') {
        return json({ connectors: [{ id: 'c1', kind: 'confluent', label: 'K', baseUrl: 'https://k', enabled: true, lastStatus: 'ok', configJson: config }] });
      }
      if (url === '/api/cases') return json({ cases: [] });
      if (url.endsWith('/confluent-metadata')) {
        return json({
          connectorId: 'c1', mode: 'platform', topics: [],
          consumerGroups: [
            { groupId: 'g-low', state: 'EMPTY', totalLag: 5, maxLag: 5 },
            { groupId: 'g-zero', state: 'REBALANCING', totalLag: 0, maxLag: 0 },
          ],
          schemas: [], partialErrors: { consumerGroups: 'lag partial' },
        });
      }
      return json({});
    }));
  }

  it('renders header note, badges, lag prefixes, state tones, status role and settings link', async () => {
    stub({});
    render(<MemoryRouter><ConfluentPage /></MemoryRouter>);
    expect(screen.getByRole('note').textContent).toContain('Metadata Only — message payloads are never consumed.');
    expect(screen.getByText('Read-Only')).toBeTruthy();
    const load = await screen.findByRole('button', { name: 'Load Metadata' });
    await waitFor(() => expect((load as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(load);
    expect(await screen.findByText('Platform')).toBeTruthy();
    fireEvent.click(await screen.findByRole('tab', { name: /Consumer Groups & Lag/i }));
    expect(screen.getByText('! 5 lag')).toBeTruthy();
    expect(screen.getByText('0 lag')).toBeTruthy();
    expect(screen.getByText('EMPTY').closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral');
    expect(screen.getByText('REBALANCING').closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(screen.getByRole('status').textContent).toContain('lag partial');
    fireEvent.click(screen.getByRole('tab', { name: /Schema Registry/i }));
    const link = screen.getByRole('link', { name: 'Configure Schema Registry in Settings' });
    expect(link.getAttribute('href')).toBe('/settings?section=integrations');
  });
});
