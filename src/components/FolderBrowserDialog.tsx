'use client';
import { useCallback, useEffect, useState } from 'react';
import Dialog from './Dialog';
import { AppIcon, Button } from './ui';

interface FolderEntry {
  readonly name: string;
  readonly path: string;
}

interface RootShortcut {
  readonly label: string;
  readonly path: string;
}

export interface FolderBrowserDialogProps {
  readonly open: boolean;
  readonly sourceType: 'local' | 'ssh';
  readonly vmId?: string;
  readonly initialPath?: string;
  readonly title?: string;
  readonly onClose: () => void;
  readonly onSelect: (path: string) => void;
}

/** Interactive directory browser dialog backed by `/api/ai/projects/folders` for local and SSH workspaces. */
export default function FolderBrowserDialog({
  open,
  sourceType,
  vmId = '',
  initialPath = '',
  title = 'Open workspace',
  onClose,
  onSelect,
}: FolderBrowserDialogProps) {
  const [currentDir, setCurrentDir] = useState(initialPath);
  const [parentDir, setParentDir] = useState('');
  const [roots, setRoots] = useState<RootShortcut[]>([]);
  const [folders, setFolders] = useState<FolderEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState(initialPath);
  const [pathDraft, setPathDraft] = useState(initialPath);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadDir = useCallback(
    async (targetPath = '') => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ source: sourceType });
        if (sourceType === 'ssh' && vmId) params.set('vmId', vmId);
        if (targetPath.trim()) params.set('path', targetPath.trim());
        const res = await fetch(`/api/ai/projects/folders?${params.toString()}`);
        const data = (await res.json().catch(() => ({}))) as {
          dir?: string;
          parent?: string;
          roots?: RootShortcut[];
          folders?: FolderEntry[];
          error?: string;
        };
        if (!res.ok) {
          if (res.status === 404 && data.error === 'Not found') {
            throw new Error('Folder browser API returned 404 — rebuild/restart backend server or enter folder path above and click Select Folder.');
          }
          throw new Error(data.error || 'Unable to list folders.');
        }
        const resolvedDir = data.dir || targetPath;
        setCurrentDir(resolvedDir);
        setParentDir(data.parent || '');
        setRoots(data.roots || []);
        setFolders(data.folders || []);
        setSelectedPath(resolvedDir);
        setPathDraft(resolvedDir);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to browse folders.');
      } finally {
        setLoading(false);
      }
    },
    [sourceType, vmId],
  );

  useEffect(() => {
    if (open) {
      void loadDir(initialPath);
    }
  }, [open, initialPath, loadDir]);

  if (!open) return null;

  return (
    <Dialog title={title} onClose={onClose} className="max-w-2xl">
      <div className="space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={loading || !parentDir}
            aria-label="Parent folder"
            onClick={() => void loadDir(parentDir)}
            leadingIcon={<AppIcon name="arrow-up" size={13} />}
          >
            Up
          </Button>
          <form
            className="flex flex-1 items-center gap-2 min-w-0"
            onSubmit={e => {
              e.preventDefault();
              void loadDir(pathDraft);
            }}
          >
            <input
              aria-label="Browse path"
              className="ui-field ui-field-sm flex-1 min-w-0 font-mono"
              value={pathDraft}
              placeholder={sourceType === 'local' ? 'Workspace folder path' : '/workspace'}
              onChange={e => setPathDraft(e.target.value)}
            />
            <Button type="submit" size="sm" variant="secondary" disabled={loading}>
              Open
            </Button>
          </form>
        </div>

        <div className="grid gap-3 sm:grid-cols-[150px_minmax(0,1fr)] border border-[var(--ui-border)] rounded-xl overflow-hidden bg-[var(--ui-canvas)]">
          <div className="border-b sm:border-b-0 sm:border-r border-[var(--ui-border)] p-2 space-y-1">
            <div className="px-2 py-1 text-[11px] font-semibold text-[var(--ui-text-muted)]">
              {sourceType === 'local' ? 'Local Roots' : 'Remote Roots'}
            </div>
            {roots.map(root => (
              <button
                key={root.path}
                type="button"
                onClick={() => void loadDir(root.path)}
                className={`secondary-nav-item !min-h-[1.85rem] !py-1 !px-2 text-xs ${
                  currentDir === root.path ? 'font-semibold bg-[var(--ui-hover)]' : ''
                }`}
              >
                <AppIcon name={sourceType === 'ssh' ? 'command-line' : 'folder'} size={13} className="flex-none text-[var(--ui-brand)]" />
                <span className="truncate">{root.label}</span>
              </button>
            ))}
          </div>

          <div className="max-h-60 overflow-y-auto overflow-x-hidden p-2 space-y-0.5">
            {loading && <p className="p-3 text-[var(--ui-text-muted)]">Loading folders…</p>}
            {!loading && error && (
              <p role="alert" className="p-3 text-[var(--ui-danger-fg)]">
                {error}
              </p>
            )}
            {!loading && !error && folders.length === 0 && (
              <p className="p-3 text-[var(--ui-text-muted)]">No subfolders inside this directory.</p>
            )}
            {!loading &&
              !error &&
              folders.map(entry => {
                const isSelected = selectedPath === entry.path;
                return (
                  <div
                    key={entry.path}
                    data-selected={isSelected ? 'true' : undefined}
                    className="secondary-nav-item !min-h-[2rem] !py-1 !px-2 text-xs justify-between"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedPath(entry.path)}
                      onDoubleClick={() => void loadDir(entry.path)}
                      className="flex flex-1 min-w-0 items-center gap-2 text-left py-0.5 px-0.5 rounded focus:outline-none"
                    >
                      <AppIcon name="folder" size={14} className="flex-none text-[var(--ui-brand)]" />
                      <span className="truncate">{entry.name}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Open ${entry.name}`}
                      onClick={() => void loadDir(entry.path)}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-brand)] px-1.5 py-0.5 rounded transition-colors flex-none"
                    >
                      <span>Open</span>
                      <AppIcon name="caret-right-small" size={12} />
                    </button>
                  </div>
                );
              })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="min-w-0 flex-1 font-mono text-[11px] text-[var(--ui-text-muted)] truncate">
            Folder: <span className="text-[var(--ui-text)]">{selectedPath || currentDir || '—'}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={!selectedPath && !currentDir && !pathDraft.trim()}
              onClick={() => {
                onSelect(selectedPath || currentDir || pathDraft.trim());
                onClose();
              }}
            >
              Select Folder
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
