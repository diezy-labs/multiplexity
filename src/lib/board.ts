import type { Effort, Permission, ProviderId } from '@/lib/ai/catalog';

export type ExecutionMode = 'api_analyze' | 'cli_worktree';
export type CardPriority = 'low' | 'medium' | 'high' | 'urgent';
export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';

export interface AiProviderProfile {
  id: string;
  label: string;
  provider: ProviderId;
  model: string;
  cliPath: string;
  endpoint: string;
  hasKey: boolean;
  updatedAt?: string;
}

export interface BoardRole {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  skillIds: string[];
  providerProfileId: string | null;
  provider: ProviderId;
  modelOverride: string;
  effort: Effort;
  permission: Permission;
  executionMode: ExecutionMode;
  allowedMcp: string[];
  updatedAt?: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  project_id: string;
  repo_path: string;
  base_branch: string;
  created_at?: string;
  updated_at?: string;
}

export interface BoardStage {
  id: string;
  board_id: string;
  name: string;
  position: number;
  role_id: string | null;
  auto_trigger: number;
  requires_approval: number;
  handoff_prompt_template: string;
}

export interface BoardCard {
  id: string;
  board_id: string;
  stage_id: string;
  issue_key: string;
  title: string;
  description: string;
  priority: CardPriority;
  position: number;
  branch_name: string;
  worktree_path: string;
  linked_case_id: string;
  created_at?: string;
  updated_at?: string;
}

export interface BoardCardRun {
  id: string;
  card_id: string;
  stage_id: string;
  role_id: string | null;
  provider: string;
  model: string;
  status: RunStatus;
  prompt_snapshot: string;
  output_markdown: string;
  diff_patch: string;
  error_message: string;
  started_at?: string;
  completed_at?: string | null;
}

export interface BoardDetail {
  board: BoardSummary;
  stages: BoardStage[];
  cards: BoardCard[];
  runs: BoardCardRun[];
}

export interface EvidenceCaseSummary {
  id: string;
  title: string;
  service_name: string;
  environment: string;
  evidence_count: number;
}

async function apiJson<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(payload.error || 'Board request failed.');
  }
  return payload;
}

export const boardApi = {
  listProfiles: () => apiJson<{ profiles: AiProviderProfile[] }>('/api/ai/profiles'),
  saveProfile: (input: {
    id?: string;
    label: string;
    provider: ProviderId;
    model: string;
    apiKey?: string;
    cliPath?: string;
    endpoint?: string;
    clearKey?: boolean;
  }) => apiJson<{ profile: AiProviderProfile }>('/api/ai/profiles', 'POST', input),
  deleteProfile: (id: string) => apiJson<{ deleted: boolean }>(`/api/ai/profiles/${id}`, 'DELETE'),

  listRoles: () => apiJson<{ roles: BoardRole[] }>('/api/board-roles'),
  createRole: (input: Omit<BoardRole, 'id' | 'updatedAt'>) =>
    apiJson<{ role: BoardRole }>('/api/board-roles', 'POST', input),
  updateRole: (id: string, input: Partial<Omit<BoardRole, 'id' | 'updatedAt'>>) =>
    apiJson<{ role: BoardRole }>(`/api/board-roles/${id}`, 'PATCH', input),
  deleteRole: (id: string) => apiJson<{ deleted: boolean }>(`/api/board-roles/${id}`, 'DELETE'),

  listBoards: () => apiJson<{ boards: BoardSummary[] }>('/api/boards'),
  createBoard: (input: { name: string; repoPath?: string; baseBranch?: string }) =>
    apiJson<BoardDetail>('/api/boards', 'POST', input),
  getBoard: (id: string) => apiJson<BoardDetail>(`/api/boards/${id}`),
  updateBoard: (id: string, input: { name?: string; repoPath?: string; baseBranch?: string }) =>
    apiJson<BoardDetail>(`/api/boards/${id}`, 'PATCH', input),
  deleteBoard: (id: string) => apiJson<{ deleted: boolean }>(`/api/boards/${id}`, 'DELETE'),

  saveStages: (
    boardId: string,
    stages: Array<{
      id?: string;
      name: string;
      roleId: string | null;
      autoTrigger: boolean;
      requiresApproval: boolean;
      handoffPromptTemplate: string;
    }>
  ) => apiJson<{ stages: BoardStage[] }>(`/api/boards/${boardId}/stages`, 'PUT', { stages }),

  createCard: (
    boardId: string,
    input: { title: string; description?: string; priority?: CardPriority; stageId?: string; linkedCaseId?: string }
  ) => apiJson<{ card: BoardCard }>(`/api/boards/${boardId}/cards`, 'POST', input),
  updateCard: (
    cardId: string,
    input: { title?: string; description?: string; priority?: CardPriority; linkedCaseId?: string }
  ) => apiJson<{ card: BoardCard }>(`/api/board-cards/${cardId}`, 'PATCH', input),
  deleteCard: (cardId: string) => apiJson<{ deleted: boolean }>(`/api/board-cards/${cardId}`, 'DELETE'),

  transitionCard: (cardId: string, targetStageId: string, force = false) =>
    apiJson<{ card: BoardCard; triggeredRun: unknown }>(`/api/board-cards/${cardId}/transition`, 'POST', {
      targetStageId,
      force,
    }),
  runCard: (cardId: string, instruction = '') =>
    apiJson<{ runId: string; status: string; provider: string; model: string }>(
      `/api/board-cards/${cardId}/run`,
      'POST',
      { instruction }
    ),
  approveRun: (runId: string) => apiJson<{ run: BoardCardRun }>(`/api/board-runs/${runId}/approve`, 'POST'),
  cancelRun: (runId: string) => apiJson<{ cancelled: boolean }>(`/api/board-runs/${runId}/cancel`, 'POST'),
  listEvidenceCases: () => apiJson<{ cases: EvidenceCaseSummary[] }>('/api/cases'),
};
