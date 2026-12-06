'use client';
import { useState } from 'react';
import Dialog from './Dialog';
import { AppIcon, Badge, PanelTabs, SearchField } from './ui';
import type { AiProject, Conversation } from '@/lib/ai/conversations';

type FilterTab = 'all' | 'active' | 'archived' | 'project';

export default function ConversationPicker({
  disabled,
  onSelect,
  activeId,
  projects = [],
}: {
  activeId?: string;
  projects?: AiProject[];
  disabled: boolean;
  onSelect: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Conversation[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterTab>('active');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [projectId, setProjectId] = useState('');

  async function load() {
    const response = await fetch('/api/ai/conversations');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    setItems((data.conversations as Conversation[] | undefined)?.filter(item => !item.runtime) ?? []);
  }

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load conversations.');
    } finally {
      setPending(false);
    }
  }

  async function update(item: Conversation, change: Record<string, unknown>) {
    const response = await fetch('/api/ai/conversations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, ...change }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    await load();
    setEditingId(null);

    if (change.archived && item.id === activeId) {
      const next = items.find(row => row.id !== item.id && !row.archived);
      if (next) {
        await onSelect(next.id);
      } else {
        const created = await fetch('/api/ai/conversations', { method: 'POST' });
        const body = await created.json();
        if (!created.ok) throw new Error(body.error);
        await onSelect(body.conversation.id);
      }
      setOpen(false);
    }
  }

  const openProject = projects.find(project => project.id === projectId);
  const matchedProjects = projects.filter(project => project.name.toLowerCase().includes(search.toLowerCase()));
  const projectListMode = filter === 'project' && !openProject;
  const filteredItems = items.filter(item => {
    const matchesSearch = item.title.toLowerCase().includes(search.toLowerCase());
    if (!matchesSearch) return false;
    if (filter === 'project') return !!openProject && item.project_id === openProject.id;
    if (filter === 'active') return !item.archived;
    if (filter === 'archived') return !!item.archived;
    return true;
  });

  const activeCount = items.filter(item => !item.archived).length;
  const archivedCount = items.filter(item => !!item.archived).length;

  return (
    <>
      <button
        type="button"
        className="ui-button ui-button-ghost"
        disabled={disabled || pending}
        onClick={() =>
          void run(async () => {
            const response = await fetch('/api/ai/conversations', { method: 'POST' });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            await onSelect(data.conversation.id);
          })
        }
      >
        <AppIcon name="add-small" size={14} />
        New chat
      </button>
      <button
        type="button"
        className="ui-button ui-button-ghost"
        disabled={disabled || pending}
        onClick={() => {
          setOpen(true);
          setEditingId(null);
          void run(load);
        }}
      >
        <AppIcon name="chats" size={14} />
        Conversations
      </button>

      {error && !open && (
        <span role="alert" className="text-xs text-[var(--ui-danger-fg)]">
          {error}
        </span>
      )}

      {open && (
        <Dialog title="Conversations" onClose={() => setOpen(false)} className="max-w-xl">
          <div className="space-y-4">
            <SearchField
              aria-label="Search conversations"
              placeholder="Search conversations…"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />

            <div className="flex items-center justify-between gap-2">
              <PanelTabs
                ariaLabel="Filter conversations"
                size="sm"
                value={filter}
                onChange={next => { setFilter(next); setProjectId(''); }}
                tabs={[
                  { id: 'active', label: `Active (${activeCount})` },
                  { id: 'archived', label: `Archived (${archivedCount})` },
                  { id: 'all', label: `All (${items.length})` },
                  { id: 'project', label: `Project (${projects.length})` },
                ]}
              />
            </div>

            {error && (
              <p role="alert" className="text-xs text-[var(--ui-danger-fg)]">
                {error}
              </p>
            )}

            {openProject && (
              <div className="flex items-center gap-2">
                <button type="button" className="ui-button ui-button-ghost ui-button-sm" onClick={() => setProjectId('')}>
                  <AppIcon name="arrow-left" size={13} />
                  All projects
                </button>
                <span className="truncate text-sm font-medium">{openProject.name}</span>
              </div>
            )}

            <div className="space-y-1.5 max-h-[55dvh] overflow-y-auto pr-1">
              {projectListMode && matchedProjects.map(project => {
                const count = items.filter(item => item.project_id === project.id).length;
                return (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => setProjectId(project.id)}
                    className="flex w-full items-center gap-2 rounded-xl border border-[var(--ui-border)] px-3 py-2.5 text-left hover:bg-[var(--ui-hover)]"
                  >
                    <AppIcon name="folder" size={14} />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.name}</span>
                    <Badge tone="neutral">{count}</Badge>
                  </button>
                );
              })}
              {projectListMode && !matchedProjects.length && (
                <div className="rounded-xl border border-dashed border-[var(--ui-border)] py-8 text-center">
                  <p className="text-sm text-[var(--ui-text-muted)]">{search ? 'No matching projects.' : 'No projects yet.'}</p>
                </div>
              )}
              {!projectListMode && filteredItems.map(item => {
                const isActive = item.id === activeId;
                const isEditing = editingId === item.id;

                return (
                  <div
                    key={item.id}
                    className={`group flex items-center gap-2 rounded-xl border px-3 py-2.5 transition-colors ${
                      isActive
                        ? 'border-[var(--ui-accent)] bg-[var(--ui-accent-soft)]'
                        : 'border-[var(--ui-border)] hover:bg-[var(--ui-hover)]'
                    }`}
                  >
                    {isEditing ? (
                      <form
                        className="flex flex-1 items-center gap-2 min-w-0"
                        onSubmit={event => {
                          event.preventDefault();
                          if (editingTitle.trim()) {
                            void run(() => update(item, { title: editingTitle.trim() }));
                          }
                        }}
                      >
                        <input
                          autoFocus
                          aria-label={`Rename ${item.title}`}
                          className="ui-field min-w-0 flex-1 py-1 text-sm"
                          value={editingTitle}
                          maxLength={120}
                          onChange={event => setEditingTitle(event.target.value)}
                        />
                        <button
                          type="submit"
                          aria-label="Save name"
                          disabled={pending || !editingTitle.trim()}
                          className="icon-action text-[var(--ui-success-fg)]"
                        >
                          <AppIcon name="check" size={15} />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel rename"
                          disabled={pending}
                          onClick={() => setEditingId(null)}
                          className="icon-action text-[var(--ui-text-muted)]"
                        >
                          <AppIcon name="x" size={15} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={pending || !!item.archived}
                          aria-current={isActive ? 'true' : undefined}
                          onClick={() =>
                            void run(async () => {
                              await onSelect(item.id);
                              setOpen(false);
                            })
                          }
                          className="flex-1 min-w-0 text-left disabled:opacity-60"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="truncate text-sm font-medium">{item.title}</span>
                            {isActive && (
                              <Badge tone="neutral">
                                Active
                              </Badge>
                            )}
                            {item.archived ? (
                              <Badge tone="neutral">
                                Archived
                              </Badge>
                            ) : null}
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0 opacity-75 group-hover:opacity-100 focus-within:opacity-100">
                          <button
                            type="button"
                            aria-label={`Rename ${item.title}`}
                            title="Rename"
                            disabled={pending}
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingTitle(item.title);
                            }}
                            className="icon-action text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]"
                          >
                            <AppIcon name="edit" size={14} />
                          </button>
                          <button
                            type="button"
                            aria-label={item.archived ? `Restore ${item.title}` : `Archive ${item.title}`}
                            title={item.archived ? 'Restore' : 'Archive'}
                            disabled={pending}
                            onClick={() => void run(() => update(item, { archived: !item.archived }))}
                            className="icon-action text-[var(--ui-text-muted)] hover:text-[var(--ui-warning-fg)]"
                          >
                            <AppIcon name={item.archived ? 'reload' : 'archive'} size={14} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              {!projectListMode && !filteredItems.length && (
                <div className="rounded-xl border border-dashed border-[var(--ui-border)] py-8 text-center">
                  <p className="text-sm text-[var(--ui-text-muted)]">
                    {search ? 'No matching conversations.' : 'No conversations in this category yet.'}
                  </p>
                </div>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
