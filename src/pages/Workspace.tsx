'use client';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ArtifactPage from '@/pages/Artifacts';
import ChangePreview from '@/components/ChangePreview';
import ToolboxPanel from '@/components/ToolboxPanel';
import { AppIcon, Badge, Button, Card, PanelTabs } from '@/components/ui';

interface RepoInfo {
  repoPath: string;
  branch: string;
  head: string;
  dirtyFiles: string[];
}

export default function WorkspacePage({ defaultTab = 'changes' }: { defaultTab?: 'changes' | 'artifacts' | 'toolbox' }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const artifactName = searchParams.get('name');
  const initialTab = artifactName
    ? 'artifacts'
    : ((searchParams.get('tab') as 'changes' | 'artifacts' | 'toolbox') || defaultTab);
  const [tab, setTab] = useState<'changes' | 'artifacts' | 'toolbox'>(initialTab);

  const caseId = searchParams.get('caseId') || '';
  const [mode, setMode] = useState<'file' | 'diff'>(searchParams.get('diff') ? 'diff' : 'file');
  const [repoPath, setRepoPath] = useState(searchParams.get('repo') || '');
  const [expectedHead, setExpectedHead] = useState(searchParams.get('rev') || '');
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const [repoError, setRepoError] = useState('');
  const [patchPath, setPatchPath] = useState(searchParams.get('patchPath') || '');
  const [patchContent, setPatchContent] = useState(searchParams.get('patchContent') || '');
  const [diffText, setDiffText] = useState(searchParams.get('diff') || '');
  const [testCommand, setTestCommand] = useState('');
  const [worktreeStatus, setWorktreeStatus] = useState<{
    applicable: boolean;
    touchedFiles?: string[];
    testPassed?: boolean | null;
    testOutput?: string;
    error?: string;
  } | null>(null);
  const [previewBefore, setPreviewBefore] = useState('');
  const [applyResult, setApplyResult] = useState<{
    actualDiff: string;
    undoCommand: string;
    appliedFiles: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (artifactName) {
      setTab('artifacts');
    } else {
      const nextTab = searchParams.get('tab');
      if (nextTab === 'changes' || nextTab === 'artifacts' || nextTab === 'toolbox') {
        setTab(nextTab);
      }
    }
    const repo = searchParams.get('repo');
    const rev = searchParams.get('rev');
    const qDiff = searchParams.get('diff');
    const qPath = searchParams.get('patchPath');
    const qContent = searchParams.get('patchContent');
    if (repo !== null) setRepoPath(repo);
    if (rev !== null) setExpectedHead(rev);
    if (qDiff) {
      setDiffText(qDiff);
      setMode('diff');
    }
    if (qPath !== null) setPatchPath(qPath);
    if (qContent !== null) setPatchContent(qContent);
    try {
      const rawDraft = sessionStorage.getItem('multiplexity-workspace-draft');
      if (rawDraft) {
        const draft = JSON.parse(rawDraft) as {
          caseId?: string;
          repo?: string;
          rev?: string;
          diff?: string;
          patchPath?: string;
          patchContent?: string;
        };
        if (!draft.caseId || !caseId || draft.caseId === caseId) {
          if (draft.repo) setRepoPath(draft.repo);
          if (draft.rev) setExpectedHead(draft.rev);
          if (draft.diff) {
            setDiffText(draft.diff);
            setMode('diff');
          } else if (draft.patchPath) {
            setPatchPath(draft.patchPath);
            setPatchContent(draft.patchContent || '');
            setMode('file');
          }
          sessionStorage.removeItem('multiplexity-workspace-draft');
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }, [artifactName, caseId, searchParams]);

  async function inspectRepo() {
    setBusy(true);
    setRepoError('');
    try {
      const res = await fetch('/api/workspace/git/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Git checkout is unreachable.');
      setRepoInfo(data);
      if (!expectedHead) setExpectedHead(data.head);
    } catch (err) {
      setRepoInfo(null);
      setRepoError(err instanceof Error ? err.message : 'Local backend could not access checkout.');
    } finally {
      setBusy(false);
    }
  }

  async function previewPatch() {
    setBusy(true);
    setRepoError('');
    try {
      const res = await fetch('/api/workspace/git/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoPath,
          expectedHead,
          files: [{ path: patchPath, content: patchContent }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Patch preview failed.');
      setPreviewBefore(data.files?.[0]?.before ?? '');
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : 'Patch preview failed.');
    } finally {
      setBusy(false);
    }
  }

  async function runWorktreeCheck() {
    setBusy(true);
    setRepoError('');
    setWorktreeStatus(null);
    try {
      const res = await fetch('/api/workspace/git/worktree-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath, expectedHead, diffText, testCommand }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Worktree check failed.');
      setWorktreeStatus(data);
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : 'Worktree check failed.');
    } finally {
      setBusy(false);
    }
  }

  async function applyPatch() {
    setBusy(true);
    setRepoError('');
    try {
      const endpoint = mode === 'diff' ? '/api/workspace/git/apply-diff' : '/api/workspace/git/apply';
      const payload =
        mode === 'diff'
          ? { repoPath, expectedHead, diffText }
          : { repoPath, expectedHead, files: [{ path: patchPath, content: patchContent }] };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Local apply failed.');
      setApplyResult(data);
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : 'Local apply failed.');
    } finally {
      setBusy(false);
    }
  }

  async function undoPatch() {
    if (!applyResult) return;
    setBusy(true);
    setRepoError('');
    try {
      const res = await fetch('/api/workspace/git/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath, paths: applyResult.appliedFiles }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Undo failed.');
      setApplyResult(null);
      await inspectRepo();
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : 'Undo failed.');
    } finally {
      setBusy(false);
    }
  }

  function selectTab(next: 'changes' | 'artifacts' | 'toolbox') {
    setTab(next);
    setSearchParams((prev) => {
      prev.set('tab', next);
      return prev;
    });
  }

  return (
    <div className="h-full min-h-0 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PanelTabs
          ariaLabel="Workspace tabs"
          value={tab}
          onChange={selectTab}
          tabs={[
            { id: 'changes', label: 'Changes' },
            { id: 'artifacts', label: 'Artifacts' },
            { id: 'toolbox', label: 'Toolbox' },
          ]}
        />
        {caseId && (
          <Link to={`/investigate?caseId=${encodeURIComponent(caseId)}`} className="ui-button ui-button-sm">
            Back to Case
          </Link>
        )}
      </div>

      {tab === 'artifacts' && (
        <div className="flex-1 min-h-0">
          <ArtifactPage />
        </div>
      )}

      {tab === 'toolbox' && <ToolboxPanel />}

      {tab === 'changes' && (
        <Card as="section" className="p-4 space-y-4 overflow-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <AppIcon name="branch" size={16} /> Patch Local Checkout
            </div>
            <PanelTabs
              ariaLabel="Patch mode"
              size="sm"
              value={mode}
              onChange={setMode}
              tabs={[
                { id: 'file', label: 'Per File' },
                { id: 'diff', label: 'Unified Diff (Worktree)' },
              ]}
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <input
              className="ui-field flex-1 min-w-[260px] font-mono text-xs"
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              placeholder="Local Git checkout path (e.g. C:\repo\service)"
              aria-label="Local Git checkout path"
            />
            <input
              className="ui-field w-44 font-mono text-xs"
              value={expectedHead}
              onChange={(e) => setExpectedHead(e.target.value)}
              placeholder="HEAD revision (optional)"
              aria-label="HEAD revision"
            />
            <Button disabled={busy || !repoPath.trim()} onClick={() => void inspectRepo()}>
              Inspect Checkout
            </Button>
          </div>

          {repoError && (
            <div role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-3 text-xs">
              {repoError}
            </div>
          )}

          {repoInfo && (
            <Card tone="elevated" className="p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span><strong>Repo:</strong> <span className="font-mono">{repoInfo.repoPath}</span></span>
                <Badge dot tone={repoInfo.dirtyFiles.length ? 'warning' : 'success'}>
                  {repoInfo.dirtyFiles.length ? `${repoInfo.dirtyFiles.length} modified` : 'clean'}
                </Badge>
              </div>
              <div><strong>Branch:</strong> {repoInfo.branch} · <strong>HEAD:</strong> <span className="font-mono">{repoInfo.head}</span></div>
              <div><strong>Local changes:</strong> {repoInfo.dirtyFiles.length ? repoInfo.dirtyFiles.join(', ') : 'clean'}</div>
            </Card>
          )}

          {mode === 'file' ? (
            <div className="space-y-2">
              <input
                className="ui-field w-full font-mono text-xs"
                value={patchPath}
                onChange={(e) => setPatchPath(e.target.value)}
                placeholder="Relative file path in repo (e.g. src/handler.ts)"
                aria-label="Patch file path"
              />
              <textarea
                className="ui-field ui-textarea w-full h-40 font-mono text-xs"
                value={patchContent}
                onChange={(e) => setPatchContent(e.target.value)}
                placeholder="Proposed file content…"
                aria-label="Patch file content"
              />
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !repoPath.trim() || !patchPath.trim()} onClick={() => void previewPatch()}>
                  Preview Diff
                </Button>
                <Button variant="primary" disabled={busy || !repoPath.trim() || !patchPath.trim()} onClick={() => void applyPatch()}>
                  Apply Local
                </Button>
              </div>
              {previewBefore !== '' && <ChangePreview before={previewBefore} after={patchContent} />}
            </div>
          ) : (
            <div className="space-y-2">
              <textarea
                className="ui-field ui-textarea w-full h-44 font-mono text-xs"
                value={diffText}
                onChange={(e) => setDiffText(e.target.value)}
                placeholder="--- a/file.ts&#10;+++ b/file.ts&#10;@@ ..."
                aria-label="Unified diff"
              />
              <input
                className="ui-field w-full font-mono text-xs"
                value={testCommand}
                onChange={(e) => setTestCommand(e.target.value)}
                placeholder="Optional test command (must be allowlisted in Settings → Policies)"
                aria-label="Worktree test command"
              />
              <div className="flex flex-wrap gap-2">
                <Button leadingIcon={<AppIcon name="trust" size={14} />} disabled={busy || !repoPath.trim() || !diffText.trim()} onClick={() => void runWorktreeCheck()}>
                  Check Worktree
                </Button>
                <Button variant="primary" disabled={busy || !repoPath.trim() || !diffText.trim()} onClick={() => void applyPatch()}>
                  Apply Diff
                </Button>
              </div>
              {worktreeStatus && (
                <Card tone="elevated" className="p-3 text-xs space-y-1">
                  <div>
                    <strong>Worktree Check:</strong>{' '}
                    {worktreeStatus.applicable ? 'Clean (applicable)' : `Failed (${worktreeStatus.error || 'conflict'})`}
                  </div>
                  {worktreeStatus.testPassed !== undefined && worktreeStatus.testPassed !== null && (
                    <div><strong>Test:</strong> {worktreeStatus.testPassed ? 'Passed' : 'Failed'}</div>
                  )}
                  {worktreeStatus.testOutput && (
                    <pre className="rounded-lg bg-[var(--ui-hover)] p-2 font-mono max-h-40 overflow-auto">{worktreeStatus.testOutput}</pre>
                  )}
                </Card>
              )}
            </div>
          )}

          {applyResult && (
            <Card tone="elevated" className="p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold">Actual Diff After Apply</span>
                <Button size="sm" leadingIcon={<AppIcon name="arrow-left" size={13} />} onClick={() => void undoPatch()} disabled={busy}>
                  Undo
                </Button>
              </div>
              <div className="font-mono text-[var(--ui-text-muted)]">Undo CLI: {applyResult.undoCommand}</div>
              <pre className="rounded-lg bg-[var(--ui-hover)] p-2.5 font-mono max-h-48 overflow-auto">
                {applyResult.actualDiff || '(no diff)'}
              </pre>
            </Card>
          )}
        </Card>
      )}
    </div>
  );
}
