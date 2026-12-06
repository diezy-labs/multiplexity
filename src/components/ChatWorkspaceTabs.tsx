import { useEffect, useId, useRef, useState } from 'react';
import MarkdownOutput from '@/components/MarkdownOutput';
import ChatChangesTab from './ChatChangesTab';
import ChatSideTab, { type SideExcerpt } from './ChatSideTab';
import ChatTerminalTab from './ChatTerminalTab';
import type { ProviderId } from '@/lib/ai/catalog';
import { AppIcon, Button, PanelTabs, SearchField } from '@/components/ui';
import {
  changesWorkspaceTab, closeWorkspaceTab, newWorkspaceTab, openWorkspaceTab, sideWorkspaceTab,
  sourcesWorkspaceTab, terminalWorkspaceTab, workspaceTabLabel,
  type WorkspaceTabsState,
} from '@/lib/ai/workspace-tabs';

interface WorkspaceTabsProps {
  state: WorkspaceTabsState;
  visible: boolean;
  onChange: (action: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  onHide: () => void;
  sources: { label: string; meta: string }[];
  artifacts: string[];
  conversation?: string;
  checkout?: string;
  parentBusy: boolean;
  provider: ProviderId;
  model: string;
  providerReady: boolean;
  sideSelection?: SideExcerpt;
  hosts: { id: string; label: string }[];
  onSideBusy: (busy: boolean) => void;
  canAddSource: boolean;
  onAddSource: () => void;
}

export default function ChatWorkspaceTabs({ state, visible, onChange, onHide, sources, artifacts, conversation,
  checkout, parentBusy, provider, model, providerReady, sideSelection, hosts, onSideBusy,
  canAddSource, onAddSource }: WorkspaceTabsProps) {
  const id = useId();
  const tablist = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');
  const [manage, setManage] = useState(false);
  const active = state.tabs.find(tab => tab.id === state.active);
  const search = filter.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(search);
  const tools = [sourcesWorkspaceTab, changesWorkspaceTab, sideWorkspaceTab, terminalWorkspaceTab]
    .filter(tab => matches(workspaceTabLabel(tab)));
  const openArtifact = (name: string) => onChange(previous => openWorkspaceTab(previous, {
    id: `artifact:${name}`, kind: 'artifact', name,
  }));

  function selectTab(tabId: string) {
    onChange(previous => ({ ...previous, active: tabId }));
  }

  function closeTab(tabId: string) {
    if (state.tabs.length === 1 && tabId === 'new') {
      onChange(previous => closeWorkspaceTab(previous, tabId));
      onHide();
      return;
    }
    onChange(previous => closeWorkspaceTab(previous, tabId));
    requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus());
  }

  function moveTab(tabId: string, direction: number) {
    onChange(previous => {
      const from = previous.tabs.findIndex(tab => tab.id === tabId);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= previous.tabs.length) return previous;
      const tabs = [...previous.tabs];
      [tabs[from], tabs[to]] = [tabs[to], tabs[from]];
      return { ...previous, tabs };
    });
  }

  return (
    <aside className="chat-workspace-tabs" aria-label="Chat workspace tabs">
      <div className="chat-tools-header">
        <h2 className="text-sm font-semibold">Workspace tabs</h2>
        <Button variant="ghost" size="sm" onClick={() => { setFilter(''); onChange(previous => openWorkspaceTab(previous, newWorkspaceTab)); }}>
          <AppIcon name="add" size={13} /> New tab
        </Button>
        <Button variant="ghost" size="sm" className="chat-tools-expand"
          onClick={() => onChange(previous => ({ ...previous, view: previous.view === 'full' ? 'split' : 'full' }))}>
          {state.view === 'full' ? 'Back to split' : 'Expand'}
        </Button>
        <Button variant="ghost" size="sm" className="chat-tools-back" onClick={onHide}>Back to Chat</Button>
      </div>
      <div className="chat-tools-strip"
        onKeyDown={event => {
          if (event.key === 'Delete' && active && (event.target as HTMLElement).getAttribute('role') === 'tab') {
            event.preventDefault();
            closeTab(active.id);
          }
        }}>
        <PanelTabs containerRef={tablist} ariaLabel="Workspace tools" className="chat-tools-tablist" size="sm"
          idPrefix={id} value={state.active}
          tabs={state.tabs.map(tab => ({ id: tab.id, label: workspaceTabLabel(tab) }))} onChange={selectTab} />
        {active && <Button variant="ghost" className="chat-tools-strip-button" size="sm" aria-label={`Close ${workspaceTabLabel(active)} tab`}
          onClick={() => closeTab(active.id)}><AppIcon name="x-small" size={14} /></Button>}
        <Button variant="ghost" className="chat-tools-strip-button" size="sm" aria-expanded={manage} aria-controls={`${id}-manage`}
          aria-label="All workspace tabs" onClick={() => setManage(value => !value)}>
          <AppIcon name="dots-horizontal" size={16} />
        </Button>
      </div>
      <div id={`${id}-manage`} hidden={!manage} className="chat-tools-manage">
        {state.tabs.map((tab, index) => (
          <div className="chat-tools-manage-row" key={tab.id}>
            <Button variant="ghost" size="sm" onClick={() => { selectTab(tab.id); setManage(false); requestAnimationFrame(() => tablist.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus()); }}>
              {workspaceTabLabel(tab)}
            </Button>
            <Button variant="ghost" size="sm" disabled={index === 0} aria-label={`Move ${workspaceTabLabel(tab)} left`} onClick={() => moveTab(tab.id, -1)}>←</Button>
            <Button variant="ghost" size="sm" disabled={index === state.tabs.length - 1} aria-label={`Move ${workspaceTabLabel(tab)} right`} onClick={() => moveTab(tab.id, 1)}>→</Button>
            <Button variant="ghost" size="sm" aria-label={`Remove ${workspaceTabLabel(tab)} tab`} onClick={() => closeTab(tab.id)}>×</Button>
          </div>
        ))}
      </div>
      {state.tabs.map(tab => (
        <section key={tab.id} role="tabpanel" aria-labelledby={`${id}-${tab.id}`}
          id={`${id}-${tab.id}-panel`} tabIndex={0} hidden={tab.id !== active?.id}
          className="chat-tools-body">
          {tab.id === active?.id && tab.kind === 'new' && <>
            <h3 className="font-semibold">Open a workspace tool</h3>
            <SearchField aria-label="Find a tool or output" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Find a tool or output…" />
            {tools.map(tool => <Button key={tool.id}
              onClick={() => onChange(previous => openWorkspaceTab(previous, tool))}>{workspaceTabLabel(tool)}</Button>)}
            {artifacts.filter(matches).map(name => <Button key={name} onClick={() => openArtifact(name)}>{name.split('/').pop()}</Button>)}
            {search && !tools.length && !artifacts.some(matches) && <p className="text-sm text-[var(--ui-text-muted)]">No matching tools or outputs.</p>}
          </>}
          {tab.id === active?.id && tab.kind === 'sources' && <>
            <div className="chat-tools-header p-0">
              <h3 className="font-semibold">Conversation sources</h3>
              <Button size="sm" disabled={!canAddSource} onClick={onAddSource}>Add source</Button>
            </div>
            {!sources.length && <p className="text-sm text-[var(--ui-text-muted)]">No sources in this conversation.</p>}
            {sources.length > 0 && <ul className="space-y-2">
              {sources.map(source => <li key={`${source.meta}:${source.label}`} className="break-all text-sm">
                {source.label}<span className="block text-xs text-[var(--ui-text-muted)]">{source.meta}</span>
              </li>)}
            </ul>}
            {artifacts.length > 0 && <div className="space-y-2 border-t border-[var(--ui-border)] pt-3">
              <h4 className="text-sm font-semibold">Outputs</h4>
              {artifacts.map(name => <Button className="block max-w-full break-all" key={name} onClick={() => openArtifact(name)}>{name.split('/').pop()}</Button>)}
            </div>}
          </>}
          {visible && tab.id === active?.id && tab.kind === 'artifact' && (conversation && artifacts.includes(tab.name)
            ? <ChatArtifactPreview key={tab.name} conversation={conversation} name={tab.name} />
            : <p role="status">This output is unavailable in the current conversation.</p>)}
          {visible && tab.id === active?.id && tab.kind === 'changes' && <ChatChangesTab key={checkout}
            conversation={conversation} eligible={!!checkout} />}
          {tab.kind === 'side' && <ChatSideTab parent={conversation} parentBusy={parentBusy}
            provider={provider} model={model} ready={providerReady} selection={sideSelection} onBusy={onSideBusy} />}
          {visible && tab.id === active?.id && tab.kind === 'terminal' && <ChatTerminalTab hosts={hosts} />}
        </section>
      ))}
    </aside>
  );
}

function ChatArtifactPreview({ conversation, name }: { conversation: string; name: string }) {
  const url = `/api/artifacts?${new URLSearchParams({ name, conversation })}`;
  const [result, setResult] = useState<{ content?: string; downloadOnly?: boolean; failure?: true }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Output unavailable');
      const data = await response.json();
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ failure: true });
    });
    return () => controller.abort();
  }, [url, retry]);

  return <>
    <h3 className="break-all font-semibold">{name.split('/').pop()}</h3>
    {!result && <p role="status">Loading output…</p>}
    {result?.failure && <div role="alert">
      <p>Unable to read this output.</p>
      <Button size="sm" onClick={() => { setResult(undefined); setRetry(value => value + 1); }}>Retry</Button>
    </div>}
    {result?.downloadOnly && <p>Preview unavailable for this file type.</p>}
    {typeof result?.content === 'string' && !result.downloadOnly && <MarkdownOutput content={result.content} downloadable={false} />}
    {result && !result.failure && <a className="ui-button" href={url + '&download=1'} download>Download</a>}
  </>;
}
