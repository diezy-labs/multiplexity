export type WorkspaceTab =
  | { id: 'new'; kind: 'new' }
  | { id: 'sources'; kind: 'sources' }
  | { id: 'changes'; kind: 'changes' }
  | { id: 'side'; kind: 'side' }
  | { id: 'terminal'; kind: 'terminal' }
  | { id: `artifact:${string}`; kind: 'artifact'; name: string };

export interface WorkspaceTabsState {
  view: 'hidden' | 'split' | 'full';
  tabs: WorkspaceTab[];
  active: string;
}

export const newWorkspaceTab: WorkspaceTab = { id: 'new', kind: 'new' };
export const sourcesWorkspaceTab: WorkspaceTab = { id: 'sources', kind: 'sources' };
export const changesWorkspaceTab: WorkspaceTab = { id: 'changes', kind: 'changes' };
export const sideWorkspaceTab: WorkspaceTab = { id: 'side', kind: 'side' };
export const terminalWorkspaceTab: WorkspaceTab = { id: 'terminal', kind: 'terminal' };
export const emptyWorkspaceTabs: WorkspaceTabsState = { view: 'hidden', tabs: [], active: '' };

export function openWorkspaceTab(state: WorkspaceTabsState, tab: WorkspaceTab): WorkspaceTabsState {
  const existing = state.tabs.some(item => item.id === tab.id);
  const replaceLauncher = state.active === 'new' && tab.kind !== 'new';
  const tabs = replaceLauncher || existing
    ? state.tabs.flatMap(item => item.kind === 'new' && replaceLauncher ? (existing ? [] : [tab]) : [item])
    : [...state.tabs, tab];
  return { view: state.view === 'hidden' ? 'split' : state.view, tabs, active: tab.id };
}

export function closeWorkspaceTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  if (!tabs.length) return id === 'new' ? emptyWorkspaceTabs
    : { ...state, tabs: [newWorkspaceTab], active: 'new' };
  return { ...state, tabs, active: state.active === id ? tabs[Math.min(index, tabs.length - 1)].id : state.active };
}

export function workspaceTabLabel(tab: WorkspaceTab): string {
  if (tab.kind === 'artifact') return tab.name.split('/').pop() || tab.name;
  if (tab.kind === 'changes') return 'Changes';
  if (tab.kind === 'side') return 'Side chat';
  if (tab.kind === 'terminal') return 'Terminal SSH';
  return tab.kind === 'new' ? 'New tab' : 'Sources';
}
