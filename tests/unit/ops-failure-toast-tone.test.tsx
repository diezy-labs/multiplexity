// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import KongaPage from '@/pages/Konga';
import { SnackbarProvider } from '@/components/ui';

const json = (body: unknown, ok = true) => Promise.resolve({ ok, json: async () => body } as Response);

function stub(receiptStatus: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/konga?entity=connection')) return json({ adminUrl: 'http://k', hasToken: false, connected: true });
      if (url.includes('/api/konga?entity=services')) return json({ data: [{ id: 's1', name: 'svc-one', host: 'h', port: 1 }], offset: null });
      if (url === '/api/ops/preview') return json({ preview: { opType: 'kong_mutate', target: 'svc-one', kind: 'KongService', environment: 'staging', isProd: false, policyAllowed: true, impact: 'x' }, previewToken: 't' });
      if (url === '/api/ops/execute' && init?.method === 'POST') return json({ success: false, receipt: { id: 'rc1', status: receiptStatus, summary: `ended ${receiptStatus}` } });
      return json({});
    }),
  );
}

async function failDelete(receiptStatus: string) {
  stub(receiptStatus);
  render(
    <MemoryRouter>
      <SnackbarProvider>
        <KongaPage />
      </SnackbarProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Delete/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Confirm & Execute/ }));
  return waitFor(() => {
    const toast = document.querySelector('.ui-snackbar');
    expect(toast).toBeTruthy();
    return toast as HTMLElement;
  });
}

describe('ops failure toast tone', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['timeout', 'unknown'])('shows a persistent warning toast with View for %s', async (status) => {
    const toast = await failDelete(status);
    expect(toast.getAttribute('data-tone')).toBe('warning');
    expect(toast.textContent).toContain('View');
  });

  it('keeps danger for denied and other failures', async () => {
    const toast = await failDelete('denied');
    expect(toast.getAttribute('data-tone')).toBe('danger');
  });
});
