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
  width?: number;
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
  return { ...state, view: state.view === 'hidden' ? 'split' : state.view, tabs, active: tab.id };
}

export function closeWorkspaceTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  if (!tabs.length) return id === 'new' ? { ...emptyWorkspaceTabs, width: state.width }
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

const layoutPrefix = 'multiplexity.chat-layout.v1:';
const layoutId = /^[a-z0-9_-]{1,80}$/i;
export const WORKSPACE_WIDTH = { min: 36, default: 44, max: 54 };

export function clampWorkspaceWidth(width: number): number {
  return Math.max(WORKSPACE_WIDTH.min, Math.min(WORKSPACE_WIDTH.max, Math.round(width)));
}

function decodeTab(id: unknown): WorkspaceTab | undefined {
  const known = [newWorkspaceTab, sourcesWorkspaceTab, changesWorkspaceTab, sideWorkspaceTab, terminalWorkspaceTab]
    .find(tab => tab.id === id);
  if (known) return known;
  // Only generated output namespaces are eligible. Chat still rechecks the live association.
  if (typeof id !== 'string' || !/^artifact:artifacts\/[a-z0-9_-][a-z0-9._-]{0,179}$/i.test(id)) return;
  return { id: id as `artifact:${string}`, kind: 'artifact', name: id.slice('artifact:'.length) };
}

function storageKey(account: string, conversation: string, runtime: string): string | undefined {
  if (!layoutId.test(account) || !layoutId.test(conversation) || !layoutId.test(runtime)) return;
  return `${layoutPrefix}${account}:${runtime}:${conversation}`;
}

export function restoreWorkspaceLayout(account: string, conversation: string, runtime: string): WorkspaceTabsState {
  const key = storageKey(account, conversation, runtime);
  if (!key) return emptyWorkspaceTabs;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!value || !Array.isArray(value.tabs)) return emptyWorkspaceTabs;
    const ids = new Set<string>();
    const tabs = value.tabs.slice(0, 110).map(decodeTab).filter((tab: WorkspaceTab | undefined): tab is WorkspaceTab => {
      if (!tab || ids.has(tab.id)) return false;
      ids.add(tab.id);
      return true;
    });
    return {
      view: !tabs.length || !['split', 'full'].includes(value.view) ? 'hidden' : value.view,
      tabs,
      active: ids.has(value.active) ? value.active : tabs[0]?.id ?? '',
      width: Number.isFinite(value.width) ? clampWorkspaceWidth(value.width) : undefined,
    };
  } catch {
    return emptyWorkspaceTabs;
  }
}

export function saveWorkspaceLayout(account: string, conversation: string, runtime: string, state: WorkspaceTabsState) {
  const key = storageKey(account, conversation, runtime);
  if (!key) return;
  try {
    sessionStorage.setItem(key, JSON.stringify({
      view: state.view, active: state.active, width: state.width,
      tabs: state.tabs.map(tab => tab.id).filter(id => decodeTab(id)).slice(0, 110),
    }));
  } catch {
    // Layout still works in memory if browser storage is unavailable.
  }
}

export function clearWorkspaceLayouts() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(layoutPrefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage may be denied by the browser.
  }
}
