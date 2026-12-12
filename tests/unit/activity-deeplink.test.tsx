// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ActivityPage from '@/pages/Activity';

const receipt = (id: string, workload: string) => ({
  id, case_id: null, actor: 'alice', action_type: 'ocp_restart', cluster_label: 'c', namespace_name: 'ns',
  workload_name: workload, workload_kind: 'Deployment', environment: 'staging', status: 'success',
  summary: `summary-${id}`, post_check: 'ok', created_at: '2026-12-07',
});

const json = (body: unknown) => Promise.resolve({ ok: true, json: async () => body } as Response);

function Jump({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>jump</button>;
}

function mount(url: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={[url]}>
      <Jump to="/activity?id=missing" />
      <ActivityPage />
    </MemoryRouter>,
  );
}

describe('Activity ?id deep link', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('selects the linked receipt once and keeps a later manual choice across reloads', async () => {
    const fetchMock = vi.fn(() => json({ receipts: [receipt('r1', 'api'), receipt('r2', 'web')] }));
    mount('/activity?id=r2', fetchMock);
    expect((await screen.findByText('summary-r2'))).toBeTruthy();
    fireEvent.click(screen.getByText(/ns\/api/));
    expect(screen.getByText('summary-r1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.getByText('summary-r1')).toBeTruthy());
    expect(screen.queryByText('summary-r2')).toBeNull();
  });

  it('fetches a linked receipt missing from the list', async () => {
    const fetchMock = vi.fn((url: string) =>
      json({ receipts: url.includes('id=old') ? [receipt('old', 'legacy')] : [receipt('r1', 'api')] }),
    );
    mount('/activity?id=old', fetchMock);
    expect(await screen.findByText('summary-old')).toBeTruthy();
  });

  it('clears the previous selection and says not found for an unknown id', async () => {
    const fetchMock = vi.fn((url: string) => json({ receipts: url.includes('id=') ? [] : [receipt('r1', 'api')] }));
    mount('/activity?id=r1', fetchMock);
    expect(await screen.findByText('summary-r1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'jump' }));
    await waitFor(() => expect(screen.getByText('Receipt not found.')).toBeTruthy());
    expect(screen.queryByText('summary-r1')).toBeNull();
  });
});
