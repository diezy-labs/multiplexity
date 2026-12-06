import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeOpsAction, openExternalUrl, requestOpsPreview } from '@/lib/ops-preview';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('openExternalUrl', () => {
  it('does not open a window when the backend rejects the URL', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'blocked' }, 400)));
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await openExternalUrl('http://internal.blocked.example/');
    expect(open).not.toHaveBeenCalled();
  });

  it('skips window.open when the desktop shell opened the URL', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ desktop: true })));
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    await openExternalUrl('https://example.com');
    expect(open).not.toHaveBeenCalled();
  });

  it('falls back to window.open on a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    await openExternalUrl('https://example.com');
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');
  });
});

describe('preview token flow', () => {
  it('returns the preview token and sends it on execute without an environment', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ previewToken: 'tok-1', preview: { opType: 'vm_service' } }))
      .mockResolvedValueOnce(json({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const req = { opType: 'vm_service' as const, vmId: 'vm-1', target: 'app' };
    const preview = await requestOpsPreview(req);
    expect(preview.previewToken).toBe('tok-1');
    await executeOpsAction(req, preview.previewToken);
    const sent = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(sent.previewToken).toBe('tok-1');
    expect(sent).not.toHaveProperty('environment');
  });
});
