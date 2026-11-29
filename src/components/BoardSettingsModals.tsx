'use client';
import { useState } from 'react';
import Dialog from '@/components/Dialog';
import Select from '@/components/Select';
import { Badge, Button } from '@/components/ui';
import { boardApi, type BoardCard, type BoardRole, type BoardStage, type BoardSummary } from '@/lib/board';

interface BoardSettingsProps {
  board: BoardSummary;
  onClose: () => void;
  onUpdated: (nextBoardId?: string) => Promise<void>;
}

export function BoardSettingsModal({ board, onClose, onUpdated }: BoardSettingsProps) {
  const [name, setName] = useState(board.name);
  const [repoPath, setRepoPath] = useState(board.repo_path);
  const [baseBranch, setBaseBranch] = useState(board.base_branch || 'main');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await boardApi.updateBoard(board.id, {
        name: name.trim(),
        repoPath: repoPath.trim(),
        baseBranch: baseBranch.trim() || 'main',
      });
      await onUpdated(board.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update board.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    setError('');
    try {
      await boardApi.deleteBoard(board.id);
      await onUpdated('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete board.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Board Settings" onClose={onClose}>
      <div className="space-y-3 text-xs">
        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-400">
            {error}
          </div>
        )}
        <label className="block space-y-1.5">
          <span className="block font-medium text-[var(--ui-text-muted)]">Board Name</span>
          <input className="ui-field w-full" value={name} onChange={e => setName(e.target.value)} />
        </label>
        <label className="block space-y-1.5">
          <span className="block font-medium text-[var(--ui-text-muted)]">Git Repository Path</span>
          <input className="ui-field w-full font-mono" value={repoPath} onChange={e => setRepoPath(e.target.value)} />
        </label>
        <label className="block space-y-1.5">
          <span className="block font-medium text-[var(--ui-text-muted)]">Base Branch</span>
          <input className="ui-field w-full font-mono" value={baseBranch} onChange={e => setBaseBranch(e.target.value)} />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ui-border)] pt-3">
          {!confirmDelete ? (
            <Button type="button" size="sm" variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
              Delete Board
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="danger" disabled={busy} onClick={() => void handleDelete()}>
                Confirm Delete
              </Button>
              <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="primary" disabled={busy || !name.trim()} onClick={() => void handleSave()}>
              Save Board
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

interface StageDraft {
  id?: string;
  key: string;
  name: string;
  roleId: string | null;
  autoTrigger: boolean;
  requiresApproval: boolean;
  handoffPromptTemplate: string;
}

interface StageSettingsProps {
  boardId: string;
  stages: BoardStage[];
  cards: BoardCard[];
  roles: BoardRole[];
  onClose: () => void;
  onUpdated: (nextBoardId?: string) => Promise<void>;
}

export function StageSettingsModal({ boardId, stages, cards, roles, onClose, onUpdated }: StageSettingsProps) {
  const [drafts, setDrafts] = useState<StageDraft[]>(() =>
    stages.map(s => ({
      id: s.id,
      key: s.id,
      name: s.name,
      roleId: s.role_id,
      autoTrigger: s.auto_trigger === 1,
      requiresApproval: s.requires_approval === 1,
      handoffPromptTemplate: s.handoff_prompt_template,
    }))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const updateStage = (idx: number, patch: Partial<StageDraft>) => {
    setDrafts(prev => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const addStage = () => {
    setDrafts(prev => [
      ...prev,
      {
        key: `new-${Date.now()}-${prev.length}`,
        name: `Stage ${prev.length + 1}`,
        roleId: null,
        autoTrigger: false,
        requiresApproval: false,
        handoffPromptTemplate: '',
      },
    ]);
  };

  const removeStage = (idx: number) => {
    if (drafts.length <= 1) return;
    setDrafts(prev => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async () => {
    setBusy(true);
    setError('');
    try {
      await boardApi.saveStages(
        boardId,
        drafts.map(s => ({
          ...(s.id ? { id: s.id } : {}),
          name: s.name.trim() || 'Stage',
          roleId: s.roleId || null,
          autoTrigger: s.autoTrigger,
          requiresApproval: s.requiresApproval,
          handoffPromptTemplate: s.handoffPromptTemplate,
        }))
      );
      await onUpdated(boardId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save stage pipeline.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Pipeline Stage Settings" onClose={onClose} className="max-w-2xl">
      <div className="space-y-3 text-xs">
        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-400">
            {error}
          </div>
        )}
        <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
          {drafts.map((stage, idx) => {
            const cardCount = stage.id ? cards.filter(c => c.stage_id === stage.id).length : 0;
            return (
              <div key={stage.key} className="space-y-2 rounded-lg border border-[var(--ui-border)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge tone="neutral">#{idx + 1}</Badge>
                    {cardCount > 0 && <span className="text-[11px] text-[var(--ui-text-muted)]">{cardCount} card(s)</span>}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy || drafts.length <= 1 || cardCount > 0}
                    onClick={() => removeStage(idx)}
                  >
                    Remove
                  </Button>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="font-medium text-[var(--ui-text-muted)]">Stage Name</span>
                    <input
                      aria-label={`Stage ${idx + 1} Name`}
                      className="ui-field w-full"
                      value={stage.name}
                      onChange={e => updateStage(idx, { name: e.target.value })}
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[var(--ui-text-muted)]">Assigned Role</span>
                    <Select
                      aria-label={`Stage ${idx + 1} Role`}
                      value={stage.roleId ?? ''}
                      onChange={e => updateStage(idx, { roleId: e.target.value || null })}
                    >
                      <option value="">Unassigned</option>
                      {roles.map(r => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.provider})
                        </option>
                      ))}
                    </Select>
                  </label>
                </div>

                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={stage.autoTrigger}
                      onChange={e => updateStage(idx, { autoTrigger: e.target.checked })}
                    />
                    <span>Auto-run role on card entry</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={stage.requiresApproval}
                      onChange={e => updateStage(idx, { requiresApproval: e.target.checked })}
                    />
                    <span>Require approval gate</span>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="font-medium text-[var(--ui-text-muted)]">Handoff Instructions</span>
                  <textarea
                    rows={2}
                    className="ui-field ui-textarea w-full font-mono text-xs"
                    placeholder="Instructions injected on stage entry..."
                    value={stage.handoffPromptTemplate}
                    onChange={e => updateStage(idx, { handoffPromptTemplate: e.target.value })}
                  />
                </label>
              </div>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ui-border)] pt-3">
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={addStage}>
            + Add Stage
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant="primary" disabled={busy} onClick={() => void handleSave()}>
              Save Pipeline
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
