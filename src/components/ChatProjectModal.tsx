'use client';
import { useEffect, useState } from 'react';
import Dialog from './Dialog';
import FolderBrowserDialog from './FolderBrowserDialog';
import { AppIcon, Button, Card, SpaLink } from './ui';
import type { AiProject } from '@/lib/ai/conversations';

export interface ProjectVmHost {
  id: string;
  label: string;
  host?: string;
  username?: string;
}

export interface ChatProjectModalProps {
  readonly open: boolean;
  readonly vms: readonly ProjectVmHost[];
  readonly initialProject?: AiProject | null;
  readonly onClose: () => void;
  readonly onCreated: (project: AiProject) => void;
  readonly onUpdated?: (project: AiProject) => void;
}

export default function ChatProjectModal({
  open,
  vms,
  initialProject = null,
  onClose,
  onCreated,
  onUpdated,
}: ChatProjectModalProps) {
  const [name, setName] = useState('');
  const [sourceType, setSourceType] = useState<'local' | 'ssh'>('local');
  const [vmId, setVmId] = useState(() => vms[0]?.id ?? '');
  const [folderPath, setFolderPath] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    if (initialProject) {
      setName(initialProject.name);
      setSourceType(initialProject.source_type);
      setVmId(initialProject.vm_id || vms[0]?.id || '');
      setFolderPath(initialProject.folder_path);
    } else {
      setName('');
      setSourceType('local');
      setVmId(vms[0]?.id ?? '');
      setFolderPath('');
    }
    setPickerOpen(false);
    setBrowseOpen(false);
    setError('');
  }, [open, initialProject, vms]);

  if (!open) return null;

  const isEdit = Boolean(initialProject);
  const activeVm = vms.find(v => v.id === vmId) ?? vms[0];
  const deviceLabel = sourceType === 'local'
    ? 'this computer'
    : activeVm
      ? `${activeVm.label} (Terminal SSH)`
      : 'Terminal SSH';

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Enter a project name.');
      return;
    }
    if (sourceType === 'ssh' && !activeVm?.id) {
      setError('Select a Terminal SSH host or add one in Terminal SSH.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/ai/projects', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isEdit && initialProject ? { id: initialProject.id } : {}),
          name: trimmedName,
          sourceType,
          folderPath: folderPath.trim() || (sourceType === 'local' ? `workspaces/${trimmedName.toLowerCase().replace(/[^a-z0-9-_]+/g, '-')}` : '/workspace'),
          vmId: sourceType === 'ssh' ? activeVm?.id ?? '' : '',
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.project) {
        throw new Error(payload.error || (isEdit ? 'Failed to update project.' : 'Failed to create project.'));
      }
      if (isEdit && onUpdated) onUpdated(payload.project as AiProject);
      else onCreated(payload.project as AiProject);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save project.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog title={isEdit ? 'Project settings' : 'Create project'} onClose={() => { if (!busy) onClose(); }} className="max-w-md">
        <form className="space-y-4" onSubmit={submit}>
          <label className="flex items-center gap-2.5 rounded-xl border border-[var(--ui-border-strong)] bg-transparent px-3 py-2 transition-colors focus-within:border-[var(--custom-focus,var(--ui-brand))] focus-within:outline focus-within:outline-1 focus-within:outline-[var(--custom-focus,var(--ui-brand))]">
            <AppIcon name="folder" size={16} className="text-[var(--ui-text-muted)] flex-none" />
            <input
              aria-label="Project name"
              className="w-full min-w-0 bg-transparent text-sm text-[var(--ui-text)] placeholder:opacity-55 focus:outline-none"
              placeholder="Project name"
              value={name}
              maxLength={80}
              autoFocus
              onChange={e => setName(e.target.value)}
            />
          </label>

        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[var(--ui-text-muted)]">Source folders</span>
          <Card tone="subtle" className="border border-[var(--ui-border)] rounded-xl p-4 space-y-3 relative">
            <div className="flex flex-col items-center gap-2 text-center">
              <button
                type="button"
                aria-expanded={pickerOpen}
                aria-label="Select source device"
                onClick={() => setPickerOpen(v => !v)}
                className="inline-flex items-center gap-1.5 text-sm text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] transition-colors"
              >
                <span>Add a folder on</span>
                <strong className="font-semibold text-[var(--ui-text)] inline-flex items-center gap-1">
                  {deviceLabel}
                  <AppIcon name="caret-down-small" size={14} />
                </strong>
              </button>

              {pickerOpen && (
                <Card
                  tone="elevated"
                  role="menu"
                  aria-label="Source device options"
                  className="w-full max-w-xs border border-[var(--ui-border-strong)] rounded-xl p-1.5 text-left space-y-0.5 shadow-xl"
                >
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sourceType === 'local'}
                    onClick={() => { setSourceType('local'); setPickerOpen(false); }}
                    className="composer-menu-item justify-between"
                  >
                    <span className="inline-flex items-center gap-2">
                      <AppIcon name="computer" size={15} />
                      <span>This computer</span>
                    </span>
                    {sourceType === 'local' && <AppIcon name="check" size={14} />}
                  </button>

                  <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--ui-text-muted)]">
                    Terminal SSH (Remote devices)
                  </div>

                  {vms.length === 0 ? (
                    <div className="px-2.5 py-1.5 space-y-1.5">
                      <p className="text-xs text-[var(--ui-text-muted)]">No connected remotes</p>
                      <SpaLink
                        to="/vms"
                        onClick={onClose}
                        className="composer-menu-item text-xs text-[var(--ui-text)]"
                      >
                        <AppIcon name="add-small" size={14} />
                        <span>Add remote in Terminal SSH</span>
                      </SpaLink>
                    </div>
                  ) : (
                    vms.map(vm => (
                      <button
                        key={vm.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={sourceType === 'ssh' && vmId === vm.id}
                        onClick={() => {
                          setSourceType('ssh');
                          setVmId(vm.id);
                          setPickerOpen(false);
                        }}
                        className="composer-menu-item justify-between"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <AppIcon name="command-line" size={15} className="flex-none" />
                          <span className="truncate">{vm.label}</span>
                          {vm.host && (
                            <span className="text-[11px] text-[var(--ui-text-muted)] truncate">
                              {vm.username ? `${vm.username}@` : ''}{vm.host}
                            </span>
                          )}
                        </span>
                        {sourceType === 'ssh' && vmId === vm.id && <AppIcon name="check" size={14} />}
                      </button>
                    ))
                  )}
                </Card>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ui-border)] bg-transparent px-3 py-2 text-xs transition-colors hover:border-[var(--ui-border-strong)] focus-within:border-[var(--custom-focus,var(--ui-brand))]">
              <button
                type="button"
                aria-label="Browse workspace folder"
                disabled={sourceType === 'ssh' && !activeVm?.id}
                onClick={() => setBrowseOpen(true)}
                className="flex flex-1 min-w-0 items-center gap-2 text-left disabled:opacity-50"
              >
                <AppIcon name="folder-plus" size={14} className="text-[var(--ui-brand)] flex-none" />
                <span className={`truncate font-mono ${folderPath ? 'text-[var(--ui-text)]' : 'text-[var(--ui-text-muted)]'}`}>
                  {folderPath || (sourceType === 'local' ? 'Select local workspace folder…' : 'Select remote SSH folder…')}
                </span>
              </button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={sourceType === 'ssh' && !activeVm?.id}
                onClick={() => setBrowseOpen(true)}
              >
                Browse
              </Button>
            </div>
          </Card>
        </div>

        {error && <p role="alert" className="text-xs text-[var(--ui-danger-fg)]">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {busy ? (isEdit ? 'Saving…' : 'Creating…') : (isEdit ? 'Save changes' : 'Create project')}
          </Button>
        </div>
      </form>
    </Dialog>
      <FolderBrowserDialog
        open={browseOpen}
        sourceType={sourceType}
        vmId={activeVm?.id}
        initialPath={folderPath}
        title={sourceType === 'local' ? 'Open local folder' : `Browse ${activeVm?.label || 'SSH'} folder`}
        onClose={() => setBrowseOpen(false)}
        onSelect={picked => setFolderPath(picked)}
      />
    </>
  );
}
