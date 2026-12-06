// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { lockfileBadgeInfo } from '@/pages/Investigate';
import BoardRolesModal from '@/components/BoardRolesModal';
import type { BoardRole } from '@/lib/board';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('lockfileBadgeInfo uses the API enum', () => {
  it.each([
    ['matched', 'package-lock.json', 'Matched (package-lock.json)', 'success', 'check-circle'],
    ['version_mismatch', 'package-lock.json', 'Version mismatch (package-lock.json)', 'warning', 'warning'],
    ['not_found', undefined, 'Not in lockfile', 'warning', 'warning'],
    [null, undefined, 'No Local Repo Linked', 'neutral', 'info'],
  ] as const)('%s', (match, path, label, tone, icon) => {
    expect(lockfileBadgeInfo(match, path)).toEqual({ label, tone, icon });
  });
});

describe('BoardRolesModal CLI allow-all', () => {
  const role = (provider: BoardRole['provider'], permission: BoardRole['permission']): BoardRole => ({
    id: 'r1', name: 'Fixer', description: '', systemPrompt: '', skillIds: [], providerProfileId: null,
    provider, modelOverride: '', effort: 'default', permission, executionMode: 'api_analyze', allowedMcp: [], updatedAt: '',
  } as BoardRole);

  it('warns on a stored CLI role with allow-all and shows the API error on save', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'CLI providers cannot run with Allow All (sandbox bypass).' }, 403)));
    render(<BoardRolesModal roles={[role('codex', 'allow-all')]} profiles={[]} onClose={vi.fn()} onUpdated={vi.fn(async () => {})} />);
    expect(screen.getAllByText(/Allow All/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Fails: Allow All on a CLI provider/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(screen.getByText(/CLI providers cannot run with Allow All \(sandbox bypass\)\./)).toBeTruthy());
  });

  it('shows no warning for an API provider with allow-all', () => {
    render(<BoardRolesModal roles={[role('openai', 'allow-all')]} profiles={[]} onClose={vi.fn()} onUpdated={vi.fn(async () => {})} />);
    expect(screen.queryByText(/Fails: Allow All/)).toBeNull();
  });
});

describe('call sites use the guarded ops path', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '../../', path), 'utf-8');

  it('git pull goes through /api/ops and the old route is not called', () => {
    const modal = read('src/components/ServicesModal.tsx');
    expect(modal).toContain("opType: 'vm_git_pull'");
    expect(modal).not.toContain('git-pull');
  });

  it('Code Review opens remote URLs through openExternalUrl, never a raw anchor', () => {
    const page = read('src/pages/CodeReview.tsx');
    expect(page).toContain('openExternalUrl');
    expect(page).not.toContain('target="_blank"');
  });
});
