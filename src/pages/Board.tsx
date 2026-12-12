'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import BoardRolesModal from '@/components/BoardRolesModal';
import { BoardSettingsModal, StageSettingsModal } from '@/components/BoardSettingsModals';
import Dialog from '@/components/Dialog';
import MarkdownOutput from '@/components/MarkdownOutput';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui';
import {
  boardApi,
  type AiProviderProfile,
  type BoardCard,
  type BoardDetail,
  type BoardRole,
  type BoardSummary,
  type CardPriority,
  type EvidenceCaseSummary,
} from '@/lib/board';

function statusTone(status: string): 'neutral' | 'success' | 'warning' | 'danger' | 'accent' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'waiting_approval':
      return 'warning';
    case 'running':
      return 'accent';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

// Same rule as the BE notification target_url allowlist.
const LINK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const linkParam = (value: string | null) => (value && LINK_ID.test(value) ? value : '');

export default function BoardPage() {
  const [params] = useSearchParams();
  const { key: navKey } = useLocation();
  const linkedCardId = linkParam(params.get('card'));
  const linkedRunId = linkParam(params.get('run'));
  const handledLink = useRef('');
  const handledRun = useRef('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState('');
  const [detail, setDetail] = useState<BoardDetail | null>(null);
  const [roles, setRoles] = useState<BoardRole[]>([]);
  const [profiles, setProfiles] = useState<AiProviderProfile[]>([]);
  const [evidenceCases, setEvidenceCases] = useState<EvidenceCaseSummary[]>([]);
  const [selectedCardId, setSelectedCardId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [showRolesModal, setShowRolesModal] = useState(false);
  const [showBoardSettings, setShowBoardSettings] = useState(false);
  const [showStageSettings, setShowStageSettings] = useState(false);
  const [showCreateBoard, setShowCreateBoard] = useState(false);
  const [showCreateCard, setShowCreateCard] = useState(false);

  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardRepo, setNewBoardRepo] = useState('');
  const [newBoardBranch, setNewBoardBranch] = useState('main');

  const [newCardTitle, setNewCardTitle] = useState('');
  const [newCardDesc, setNewCardDesc] = useState('');
  const [newCardPriority, setNewCardPriority] = useState<CardPriority>('medium');
  const [newCardCaseId, setNewCardCaseId] = useState('');
  const [editingCard, setEditingCard] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPriority, setEditPriority] = useState<CardPriority>('medium');
  const [editCaseId, setEditCaseId] = useState('');
  const [runInstruction, setRunInstruction] = useState('');

  const loadAll = useCallback(async (targetBoardId?: string) => {
    setError('');
    try {
      const [boardsRes, rolesRes, profilesRes, casesRes] = await Promise.all([
        boardApi.listBoards(),
        boardApi.listRoles(),
        boardApi.listProfiles(),
        boardApi.listEvidenceCases().catch(() => ({ cases: [] })),
      ]);
      setBoards(boardsRes.boards);
      setRoles(rolesRes.roles);
      setProfiles(profilesRes.profiles);
      setEvidenceCases(casesRes.cases);

      const activeId =
        targetBoardId !== undefined
          ? targetBoardId || boardsRes.boards[0]?.id || ''
          : selectedBoardId || boardsRes.boards[0]?.id || '';
      if (activeId) {
        setSelectedBoardId(activeId);
        const boardDetail = await boardApi.getBoard(activeId);
        setDetail(boardDetail);
      } else {
        setSelectedBoardId('');
        setDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Work Board.');
    } finally {
      setLoading(false);
    }
  }, [selectedBoardId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Deep link /board?card=&run=: use the loaded board, else find the card's board via existing board reads.
  useEffect(() => {
    if (!linkedCardId || loading || handledLink.current === `${navKey}:${linkedCardId}`) return;
    handledLink.current = `${navKey}:${linkedCardId}`;
    if (detail?.cards.some(c => c.id === linkedCardId)) {
      setSelectedCardId(linkedCardId);
      return;
    }
    void (async () => {
      for (const board of boards) {
        if (board.id === selectedBoardId) continue;
        const other = await boardApi.getBoard(board.id).catch(() => null);
        if (!mounted.current) return;
        if (other?.cards.some(c => c.id === linkedCardId)) {
          setSelectedBoardId(board.id);
          setDetail(other);
          setSelectedCardId(linkedCardId);
          return;
        }
      }
      if (mounted.current) setError('Linked card was not found.');
    })();
  }, [linkedCardId, navKey, loading, detail, boards, selectedBoardId]);

  // Poll gently while any card run is active
  const hasActiveRun = useMemo(
    () => detail?.runs.some(run => run.status === 'running' || run.status === 'queued') ?? false,
    [detail]
  );

  useEffect(() => {
    if (!hasActiveRun || !selectedBoardId) return;
    const timer = window.setInterval(() => {
      void boardApi.getBoard(selectedBoardId).then(setDetail).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, selectedBoardId]);

  useEffect(() => {
    setEditingCard(false);
  }, [selectedCardId]);

  const roleMap = useMemo(() => new Map(roles.map(r => [r.id, r])), [roles]);
  const evidenceCaseMap = useMemo(
    () => new Map(evidenceCases.map(c => [c.id, c])),
    [evidenceCases]
  );
  const selectedCard: BoardCard | undefined = useMemo(
    () => detail?.cards.find(c => c.id === selectedCardId),
    [detail, selectedCardId]
  );
  const selectedCardRuns = useMemo(
    () => (detail?.runs ?? []).filter(r => r.card_id === selectedCardId),
    [detail, selectedCardId]
  );

  useEffect(() => {
    if (!linkedRunId || handledRun.current === `${navKey}:${linkedRunId}` || !selectedCardRuns.some(r => r.id === linkedRunId)) return;
    handledRun.current = `${navKey}:${linkedRunId}`;
    document.getElementById(`run-${linkedRunId}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [linkedRunId, navKey, selectedCardRuns]);

  const startEditCard = () => {
    if (!selectedCard) return;
    setEditTitle(selectedCard.title);
    setEditDesc(selectedCard.description);
    setEditPriority(selectedCard.priority);
    setEditCaseId(selectedCard.linked_case_id || '');
    setEditingCard(true);
  };

  const handleSaveCardEdit = async () => {
    if (!detail || !selectedCard || !editTitle.trim()) return;
    setBusy(true);
    setError('');
    try {
      await boardApi.updateCard(selectedCard.id, {
        title: editTitle.trim(),
        description: editDesc.trim(),
        priority: editPriority,
        linkedCaseId: editCaseId,
      });
      setEditingCard(false);
      await loadAll(detail.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update card.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBoard = async () => {
    if (!newBoardName.trim()) return;
    setBusy(true);
    setError('');
    try {
      const created = await boardApi.createBoard({
        name: newBoardName.trim(),
        repoPath: newBoardRepo.trim() || undefined,
        baseBranch: newBoardBranch.trim() || 'main',
      });
      setShowCreateBoard(false);
      setNewBoardName('');
      setNewBoardRepo('');
      setSelectedBoardId(created.board.id);
      setDetail(created);
      await loadAll(created.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create board.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCard = async () => {
    if (!detail || !newCardTitle.trim()) return;
    setBusy(true);
    setError('');
    try {
      const res = await boardApi.createCard(detail.board.id, {
        title: newCardTitle.trim(),
        description: newCardDesc.trim(),
        priority: newCardPriority,
        linkedCaseId: newCardCaseId || undefined,
      });
      setShowCreateCard(false);
      setNewCardTitle('');
      setNewCardDesc('');
      setNewCardPriority('medium');
      setNewCardCaseId('');
      setSelectedCardId(res.card.id);
      await loadAll(detail.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create card.');
    } finally {
      setBusy(false);
    }
  };

  const handleStageRoleChange = async (stageId: string, nextRoleId: string) => {
    if (!detail) return;
    setBusy(true);
    try {
      await boardApi.saveStages(
        detail.board.id,
        detail.stages.map(s => ({
          id: s.id,
          name: s.name,
          roleId: s.id === stageId ? nextRoleId || null : s.role_id,
          autoTrigger: s.auto_trigger === 1,
          requiresApproval: s.requires_approval === 1,
          handoffPromptTemplate: s.handoff_prompt_template,
        }))
      );
      await loadAll(detail.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update stage role.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunCard = async (cardId: string) => {
    if (!detail) return;
    setBusy(true);
    setError('');
    try {
      await boardApi.runCard(cardId, runInstruction);
      setRunInstruction('');
      await loadAll(detail.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start role execution.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (cardId: string, targetStageId: string) => {
    if (!detail) return;
    setBusy(true);
    setError('');
    try {
      await boardApi.transitionCard(cardId, targetStageId);
      await loadAll(detail.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to transition card.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <Skeleton variant="grid" rows={2} cols={4} label="Loading Work Board…" />;
  }

  return (
    <section className="flex flex-col gap-4 p-4 lg:h-full lg:overflow-hidden" aria-label="Work Board">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ui-border)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Select work board"
            value={selectedBoardId}
            onChange={e => {
              setSelectedBoardId(e.target.value);
              setSelectedCardId('');
              void loadAll(e.target.value);
            }}
          >
            {boards.map(b => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
            {boards.length === 0 && <option value="">No boards yet</option>}
          </Select>
          {detail?.board.repo_path && (
            <Badge tone="neutral">{detail.board.repo_path}</Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setShowRolesModal(true)}>
            Roles & AI Providers
          </Button>
          {detail && (
            <>
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowStageSettings(true)}>
                Stage Pipeline
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowBoardSettings(true)}>
                Board Settings
              </Button>
            </>
          )}
          <Button type="button" size="sm" variant="secondary" onClick={() => setShowCreateBoard(true)}>
            + New Board
          </Button>
          {detail && (
            <Button type="button" size="sm" variant="primary" onClick={() => setShowCreateCard(true)}>
              + New Card
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-[color-mix(in_srgb,var(--ui-danger)_40%,transparent)] bg-[var(--ui-danger-soft)] px-3 py-2 text-xs text-[var(--ui-danger-fg)]">
          {error}
        </div>
      )}

      {!detail ? (
        <EmptyState
          icon={<AppIcon name="checklist" size={24} />}
          title="No Work Board yet"
          description="Create a board to assign Roles and AI Providers to each stage."
          action={
            <Button type="button" size="sm" variant="primary" onClick={() => setShowCreateBoard(true)}>
              Create First Board
            </Button>
          }
        />
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[1fr_360px]">
          <div className="flex min-h-0 gap-3 overflow-x-auto pb-2">
            {detail.stages.map((stage, idx) => {
              const role = stage.role_id ? roleMap.get(stage.role_id) : undefined;
              const stageCards = detail.cards.filter(c => c.stage_id === stage.id);
              const nextStage = detail.stages[idx + 1];

              return (
                <Card
                  as="div"
                  key={stage.id}
                  className="flex w-72 shrink-0 flex-col p-3"
                >
                  <div className="mb-2 space-y-2 border-b border-[var(--ui-border)] pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="truncate text-sm font-semibold">{stage.name}</h2>
                      <Badge tone="neutral">{stageCards.length}</Badge>
                    </div>
                    <Select
                      aria-label={`Role for ${stage.name}`}
                      value={stage.role_id ?? ''}
                      onChange={e => void handleStageRoleChange(stage.id, e.target.value)}
                    >
                      <option value="">Unassigned</option>
                      {roles.map(r => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.provider})
                        </option>
                      ))}
                    </Select>
                    {role && (
                      <div className="flex flex-wrap items-center gap-1 text-[11px] text-[var(--ui-text-muted)]">
                        <Badge tone="accent">{role.provider}</Badge>
                        {role.modelOverride && <span className="truncate">{role.modelOverride}</span>}
                        <span>· {role.executionMode === 'cli_worktree' ? 'Worktree' : 'API'}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
                    {stageCards.map(card => {
                      const latestRun = detail.runs.find(r => r.card_id === card.id);
                      const isSelected = card.id === selectedCardId;
                      return (
                        <Card
                          key={card.id}
                          className={`cursor-pointer p-3 transition-colors ${
                            isSelected ? 'border-[var(--ui-brand)] bg-[var(--ui-hover)]' : ''
                          }`}
                          onClick={() => setSelectedCardId(card.id)}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--ui-text-muted)]">
                            <span className="font-mono">{card.issue_key}</span>
                            <Badge tone={card.priority === 'urgent' || card.priority === 'high' ? 'warning' : 'neutral'}>
                              {card.priority}
                            </Badge>
                          </div>
                          <div className="mt-1 text-xs font-semibold leading-snug">{card.title}</div>
                          {card.branch_name && (
                            <div className="mt-1 truncate font-mono text-[11px] text-[var(--ui-text-muted)]">
                              {card.branch_name}
                            </div>
                          )}
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                            {latestRun ? (
                              <Badge tone={statusTone(latestRun.status)}>{latestRun.status}</Badge>
                            ) : (
                              <span className="text-[11px] text-[var(--ui-text-muted)]">Idle</span>
                            )}
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={busy || !stage.role_id}
                                onClick={e => {
                                  e.stopPropagation();
                                  setSelectedCardId(card.id);
                                  void handleRunCard(card.id);
                                }}
                              >
                                Run
                              </Button>
                              {nextStage && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  disabled={busy}
                                  onClick={e => {
                                    e.stopPropagation();
                                    void handleTransition(card.id, nextStage.id);
                                  }}
                                >
                                  Next
                                </Button>
                              )}
                            </div>
                          </div>
                        </Card>
                      );
                    })}
                  </div>
                </Card>
              );
            })}
          </div>

          <Card as="aside" className="flex min-h-0 flex-col p-4 overflow-y-auto">
            {!selectedCard ? (
              <div className="flex flex-1 items-center justify-center text-center text-xs text-[var(--ui-text-muted)]">
                Select a card to inspect handoffs, AI runs, and diffs.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-xs text-[var(--ui-text-muted)]">{selectedCard.issue_key}</div>
                    <h3 className="text-sm font-semibold">{selectedCard.title}</h3>
                    {selectedCard.linked_case_id && (
                      <div className="mt-1">
                        <Badge tone="accent">
                          Case: {evidenceCaseMap.get(selectedCard.linked_case_id)?.title ?? selectedCard.linked_case_id}
                        </Badge>
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={startEditCard}>
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await boardApi.deleteCard(selectedCard.id);
                          setSelectedCardId('');
                          await loadAll(detail.board.id);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                </div>

                {editingCard && (
                  <div className="space-y-2 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-canvas)] p-3 text-xs">
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--ui-text-muted)]">Title</span>
                      <input
                        aria-label="Edit Card Title"
                        className="ui-field w-full"
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--ui-text-muted)]">Description</span>
                      <textarea
                        aria-label="Edit Card Description"
                        rows={3}
                        className="ui-field ui-textarea w-full"
                        value={editDesc}
                        onChange={e => setEditDesc(e.target.value)}
                      />
                    </label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-[var(--ui-text-muted)]">Priority</span>
                        <Select
                          aria-label="Edit Card Priority"
                          value={editPriority}
                          onChange={e => setEditPriority(e.target.value as CardPriority)}
                        >
                          <option value="low">Low</option>
                          <option value="medium">Medium</option>
                          <option value="high">High</option>
                          <option value="urgent">Urgent</option>
                        </Select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[var(--ui-text-muted)]">Evidence Case</span>
                        <Select
                          aria-label="Edit Card Evidence Case"
                          value={editCaseId}
                          onChange={e => setEditCaseId(e.target.value)}
                        >
                          <option value="">None</option>
                          {evidenceCases.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.title}
                            </option>
                          ))}
                        </Select>
                      </label>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditingCard(false)}>
                        Cancel
                      </Button>
                      <Button type="button" size="sm" variant="primary" disabled={busy || !editTitle.trim()} onClick={() => void handleSaveCardEdit()}>
                        Save Card
                      </Button>
                    </div>
                  </div>
                )}

                {selectedCard.description && (
                  <p className="whitespace-pre-wrap text-xs text-[var(--ui-text-muted)]">
                    {selectedCard.description}
                  </p>
                )}

                <div className="space-y-2 border-t border-[var(--ui-border)] pt-3">
                  <label className="block space-y-1 text-xs">
                    <span className="text-[var(--ui-text-muted)]">Move to Stage</span>
                    <Select
                      value={selectedCard.stage_id}
                      onChange={e => void handleTransition(selectedCard.id, e.target.value)}
                    >
                      {detail.stages.map(s => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-[var(--ui-text-muted)]">Run Instruction</span>
                    <textarea
                      rows={2}
                      className="ui-field ui-textarea w-full text-xs"
                      placeholder="Optional stage instructions..."
                      value={runInstruction}
                      onChange={e => setRunInstruction(e.target.value)}
                    />
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    className="w-full"
                    disabled={busy}
                    onClick={() => void handleRunCard(selectedCard.id)}
                  >
                    Run Assigned Role
                  </Button>
                </div>

                <div className="space-y-3 border-t border-[var(--ui-border)] pt-3">
                  <h4 className="text-xs font-semibold text-[var(--ui-text-muted)]">
                    Role execution history ({selectedCardRuns.length})
                  </h4>
                  {selectedCardRuns.map(run => (
                    <div
                      key={run.id}
                      id={`run-${run.id}`}
                      className={`space-y-2 rounded-lg border p-3 text-xs ${
                        run.id === linkedRunId ? 'border-[var(--ui-brand)]' : 'border-[var(--ui-border)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">
                          {run.provider} {run.model ? `/ ${run.model}` : ''}
                        </span>
                        <Badge tone={statusTone(run.status)}>{run.status}</Badge>
                      </div>
                      {run.error_message && (
                        <div className="rounded bg-[var(--ui-danger-soft)] p-2 text-[11px] text-[var(--ui-danger-fg)]">
                          {run.error_message}
                        </div>
                      )}
                      {run.output_markdown && (
                        <div className="max-h-56 overflow-y-auto rounded bg-[var(--ui-canvas)] p-2">
                          <MarkdownOutput content={run.output_markdown} />
                        </div>
                      )}
                      {run.diff_patch && (
                        <div className="space-y-1.5">
                          <pre className="max-h-40 overflow-auto rounded bg-[var(--ui-canvas)] p-2 font-mono text-[11px]">
                            {run.diff_patch}
                          </pre>
                          {detail.board.repo_path && (
                            <Link
                              to={`/workspace?repo=${encodeURIComponent(detail.board.repo_path)}${
                                run.diff_patch.length <= 12000 ? `&diff=${encodeURIComponent(run.diff_patch)}` : ''
                              }`}
                              className="inline-block text-[11px] font-medium text-[var(--ui-brand)] hover:underline"
                            >
                              Open Diff in Workspace
                            </Link>
                          )}
                        </div>
                      )}
                      <div className="flex justify-end gap-2">
                        {run.status === 'running' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              await boardApi.cancelRun(run.id);
                              await loadAll(detail.board.id);
                            }}
                          >
                            Cancel
                          </Button>
                        )}
                        {run.status === 'waiting_approval' && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={async () => {
                              await boardApi.approveRun(run.id);
                              await loadAll(detail.board.id);
                            }}
                          >
                            Approve Gate
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {showRolesModal && (
        <BoardRolesModal
          roles={roles}
          profiles={profiles}
          onClose={() => setShowRolesModal(false)}
          onUpdated={async () => {
            await loadAll(selectedBoardId);
          }}
        />
      )}

      {showBoardSettings && detail && (
        <BoardSettingsModal
          board={detail.board}
          onClose={() => setShowBoardSettings(false)}
          onUpdated={loadAll}
        />
      )}

      {showStageSettings && detail && (
        <StageSettingsModal
          boardId={detail.board.id}
          stages={detail.stages}
          cards={detail.cards}
          roles={roles}
          onClose={() => setShowStageSettings(false)}
          onUpdated={loadAll}
        />
      )}

      {showCreateBoard && (
        <Dialog title="Create Work Board" onClose={() => setShowCreateBoard(false)}>
          <div className="space-y-4 text-xs">
            <label className="block space-y-1.5">
              <span className="block font-medium text-[var(--ui-text-muted)]">Board Name</span>
              <input
                className="ui-field w-full"
                placeholder="e.g. Core API Delivery"
                value={newBoardName}
                onChange={e => setNewBoardName(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-[var(--ui-text-muted)]">Git Repository Path</span>
              <input
                className="ui-field w-full font-mono"
                placeholder="~/projects/my-service (optional)"
                value={newBoardRepo}
                onChange={e => setNewBoardRepo(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-[var(--ui-text-muted)]">Base Branch</span>
              <input
                className="ui-field w-full font-mono"
                placeholder="main"
                value={newBoardBranch}
                onChange={e => setNewBoardBranch(e.target.value)}
              />
            </label>
            <div className="flex justify-end gap-2 border-t border-[var(--ui-border)] pt-3">
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowCreateBoard(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" variant="primary" disabled={busy || !newBoardName.trim()} onClick={() => void handleCreateBoard()}>
                Create Board
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {showCreateCard && (
        <Dialog title="New Work Card" onClose={() => setShowCreateCard(false)}>
          <div className="space-y-4 text-xs">
            <label className="block space-y-1.5">
              <span className="block font-medium text-[var(--ui-text-muted)]">Title</span>
              <input
                className="ui-field w-full"
                placeholder="e.g. Fix OAuth token refresh race"
                value={newCardTitle}
                onChange={e => setNewCardTitle(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="block font-medium text-[var(--ui-text-muted)]">Description</span>
              <textarea
                rows={4}
                className="ui-field ui-textarea w-full"
                placeholder="Acceptance criteria and context..."
                value={newCardDesc}
                onChange={e => setNewCardDesc(e.target.value)}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="block font-medium text-[var(--ui-text-muted)]">Priority</span>
                <Select value={newCardPriority} onChange={e => setNewCardPriority(e.target.value as CardPriority)}>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </Select>
              </label>
              <label className="block space-y-1.5">
                <span className="block font-medium text-[var(--ui-text-muted)]">Evidence Case</span>
                <Select value={newCardCaseId} onChange={e => setNewCardCaseId(e.target.value)}>
                  <option value="">None</option>
                  {evidenceCases.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--ui-border)] pt-3">
              <Button type="button" size="sm" variant="secondary" onClick={() => setShowCreateCard(false)}>
                Cancel
              </Button>
              <Button type="button" size="sm" variant="primary" disabled={busy || !newCardTitle.trim()} onClick={() => void handleCreateCard()}>
                Create Card
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
