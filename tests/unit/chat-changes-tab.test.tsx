// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ChatChangesTab from '@/components/ChatChangesTab';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('selects staged and unstaged changes, shows stale revisions, and refreshes explicitly', async () => {
  let changed = false;
  const fetcher = vi.fn(async (url: string) => {
    const params = new URL(url, 'http://localhost').searchParams;
    if (params.has('file')) {
      if (params.get('revision') === 'initial') {
        changed = true;
        return Response.json({ error: 'Changes have moved. Refresh the snapshot.' }, { status: 409 });
      }
      return Response.json({ patch: '+ revised', nextOffset: null });
    }
    const paths = params.get('scope') === 'staged' ? ['staged.txt'] : ['working.txt'];
    return Response.json({ project: 'Operations', revision: changed ? 'new' : 'initial', branch: 'fixture',
      files: paths.map(path => ({ path, status: 'M', additions: 1, deletions: 0, patchAvailable: true })),
    });
  });
  vi.stubGlobal('fetch', fetcher);
  render(<ChatChangesTab conversation="example" eligible />);
  fireEvent.click(await screen.findByRole('button', { name: /working.txt/ }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/Refresh/);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  fireEvent.click(await screen.findByRole('button', { name: /working.txt/ }));
  expect(await screen.findByText('+ revised')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Staged' }));
  expect(await screen.findByRole('button', { name: /staged.txt/ })).toBeTruthy();
  expect(screen.queryByText('+ revised')).toBeNull();
});

it('keeps requests dormant without a local project and explains policy denial', async () => {
  const fetcher = vi.fn(async () => Response.json({ error: 'Checkout is outside allowed roots.' }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const screenElement = render(<ChatChangesTab conversation="example" eligible={false} />);
  expect(screen.getByRole('status').textContent).toContain('local Git checkout');
  expect(fetcher).not.toHaveBeenCalled();
  screenElement.rerender(<ChatChangesTab conversation="example" eligible />);
  expect((await screen.findByRole('alert')).textContent).toContain('allowed roots');
});
