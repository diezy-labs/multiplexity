'use client';
import { useSearchParams } from 'react-router-dom';
import { PageActions } from '@/components/PageHeader';


import { useState, useEffect, useCallback, useMemo } from 'react';
import { lazy } from 'react';
import { getTabDisplayTitle, type TerminalTab } from '@/components/terminal-utils';
import { useVMStatusPolling } from '@/hooks/useVMStatusPolling';
import { useCardOrder } from '@/hooks/useCardOrder';

const TerminalPanel = lazy(() => import('@/components/TerminalPanel'));

const LogViewer = lazy(() => import('@/components/LogViewer'));

const ServicesModal = lazy(() => import('@/components/ServicesModal'));

import { Badge, Button, Card, EmptyState, IconButton, Skeleton, Tooltip, useSnackbar } from '@/components/ui';
import { AppIcon } from '@/components/ui';
import VMResourceBar from '@/components/VMResourceBar';

interface VM {
  id: string;
  label: string;
  host: string;
  port: number;
  username: string;
  authType?: 'password' | 'key';
  environment?: string;
  hasPrivateKey?: boolean;
  hasPassphrase?: boolean;
  createdAt: string;
  updatedAt: string;
}

interface VMWithStatus extends VM {
  status: 'online' | 'offline' | 'unreachable';
}

interface AddVMFormData {
  label: string;
  host: string;
  port: string;
  username: string;
  authType: 'password' | 'key';
  environment: string;
  password: string;
  privateKey: string;
  passphrase: string;
}

const initialFormData: AddVMFormData = {
  label: '',
  host: '',
  port: '22',
  username: '',
  authType: 'password',
  environment: '',
  password: '',
  privateKey: '',
  passphrase: '',
};

function StatusIndicator({ status }: { status: 'online' | 'offline' | 'unreachable' }) {
  const toneMap = {
    online: 'success',
    offline: 'danger',
    unreachable: 'warning',
  } as const;

  const labelMap = {
    online: 'Online',
    offline: 'Offline',
    unreachable: 'Unreachable',
  };

  return (
    <Badge dot tone={toneMap[status]} aria-label={`Status: ${labelMap[status]}`}>
      {labelMap[status]}
    </Badge>
  );
}

function VMCard({
  vm,
  activeTabCount = 0,
  isDragging = false,
  isDragTarget = false,
  dragHandleProps,
  onConnect,
  onEdit,
  onDelete,
  onNotes,
  onServices,
}: {
  vm: VMWithStatus;
  activeTabCount?: number;
  isDragging?: boolean;
  isDragTarget?: boolean;
  dragHandleProps?: React.HTMLAttributes<HTMLButtonElement>;
  onConnect: (vm: VMWithStatus) => void;
  onNewTab?: (vm: VMWithStatus) => void;
  onEdit: (vm: VMWithStatus) => void;
  onDelete: (vm: VMWithStatus) => void;
  onNotes: (vm: VMWithStatus) => void;
  onServices: (vm: VMWithStatus) => void;
}) {
  return (
    <Card
      className={`p-4 flex flex-col gap-3 transition-[border-color,box-shadow,transform,opacity] duration-200 ${
        isDragTarget
          ? 'border-[var(--ui-brand)] ring-2 ring-[color-mix(in_srgb,var(--ui-brand)_30%,transparent)] scale-[1.01]'
          : 'hover:border-[var(--ui-border-strong)]'
      } ${isDragging ? 'opacity-45 scale-[0.98]' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {dragHandleProps && (
            <Tooltip content="Drag to reorder" side="top">
              <button
                type="button"
                {...dragHandleProps}
                className="icon-action !h-6 !w-6 cursor-grab active:cursor-grabbing text-[var(--ui-text-muted)] hover:text-[var(--ui-brand)]"
              >
                <span aria-hidden="true" className="text-xs leading-none tracking-tighter">⋮⋮</span>
              </button>
            </Tooltip>
          )}
          <h3 className="text-base font-semibold tracking-tight truncate">{vm.label}</h3>
        </div>
        <StatusIndicator status={vm.status} />
      </div>

      <div className="space-y-0.5 text-xs text-[var(--ui-text-muted)]">
        <p>
          <span>Host:</span>{' '}
          <span className="text-[var(--ui-text)] font-mono">{vm.host}:{vm.port}</span>
        </p>
        <p>
          <span>User:</span>{' '}
          <span className="text-[var(--ui-text)]">{vm.username}</span>
        </p>
      </div>

      <VMResourceBar vmId={vm.id} isOnline={vm.status === 'online'} />

      <div className="pt-1 flex flex-wrap items-center gap-1.5">
        <Button
          variant="primary"
          size="sm"
          leadingIcon={<AppIcon name="command-line" size={14} />}
          onClick={() => onConnect(vm)}
          aria-label={`Connect to ${vm.label}`}
        >
          {activeTabCount > 0 ? 'Terminal' : 'Connect'}
        </Button>
        <IconButton
          icon="tool"
          variant="outline"
          size="sm"
          onClick={() => onServices(vm)}
          ariaLabel={`Services for ${vm.label}`}
          title="Services"
        />
        <IconButton
          icon="file"
          variant="outline"
          size="sm"
          onClick={() => onNotes(vm)}
          ariaLabel={`Notes for ${vm.label}`}
          title="Notes"
        />
        <IconButton
          icon="edit"
          variant="outline"
          size="sm"
          onClick={() => onEdit(vm)}
          ariaLabel={`Edit ${vm.label}`}
          title="Edit"
        />
        <IconButton
          icon="trash"
          variant="ghost"
          size="sm"
          onClick={() => onDelete(vm)}
          ariaLabel={`Delete ${vm.label}`}
          title="Delete"
          className="ml-auto text-[var(--ui-danger-fg)]"
        />
      </div>
    </Card>
  );
}

function AddVMModal({
  isOpen,
  onClose,
  onSubmit,
  isSubmitting,
}: {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: AddVMFormData) => void;
  isSubmitting: boolean;
}) {
  const [formData, setFormData] = useState<AddVMFormData>(initialFormData);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setFormData(initialFormData);
      setError('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!formData.label.trim()) {
      setError('Label is required');
      return;
    }
    if (!formData.host.trim()) {
      setError('Host is required');
      return;
    }
    if (!formData.username.trim()) {
      setError('Username is required');
      return;
    }
    if (formData.authType === 'password' && !formData.password.trim()) {
      setError('Password is required');
      return;
    }
    if (formData.authType === 'key' && !formData.privateKey.trim()) {
      setError('SSH Private Key (PEM) is required');
      return;
    }

    const port = parseInt(formData.port, 10);
    if (isNaN(port) || port < 1 || port > 65535) {
      setError('Port must be between 1 and 65535');
      return;
    }

    onSubmit(formData);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-4">
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-host-title"
        className="relative w-full max-w-md ui-dialog rounded-2xl p-5 md:p-6 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="add-host-title" className="text-lg font-semibold">Add SSH Host</h2>
          <IconButton icon="x" size="sm" variant="ghost" onClick={onClose} ariaLabel="Close modal" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="vm-label" className="block text-sm font-medium mb-1">
              Label
            </label>
            <input
              id="vm-label"
              type="text"
              value={formData.label}
              onChange={(e) => setFormData({ ...formData, label: e.target.value })}
              className="ui-field w-full"
              placeholder="e.g. Staging App Server"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label htmlFor="vm-environment" className="block text-sm font-medium mb-1">
              Environment
            </label>
            <input
              id="vm-environment"
              type="text"
              value={formData.environment}
              onChange={(e) => setFormData({ ...formData, environment: e.target.value })}
              className="ui-field w-full"
              placeholder="e.g. staging (mutations are blocked when empty or production)"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label htmlFor="vm-host" className="block text-sm font-medium mb-1">
              Host
            </label>
            <input
              id="vm-host"
              type="text"
              value={formData.host}
              onChange={(e) => setFormData({ ...formData, host: e.target.value })}
              className="ui-field w-full"
              placeholder="e.g. 192.168.1.100"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label htmlFor="vm-port" className="block text-sm font-medium mb-1">
              Port
            </label>
            <input
              id="vm-port"
              type="number"
              min="1"
              max="65535"
              value={formData.port}
              onChange={(e) => setFormData({ ...formData, port: e.target.value })}
              className="ui-field w-full"
              placeholder="22"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <label htmlFor="vm-username" className="block text-sm font-medium mb-1">
              Username
            </label>
            <input
              id="vm-username"
              type="text"
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              className="ui-field w-full"
              placeholder="e.g. deploy"
              disabled={isSubmitting}
            />
          </div>

          <div>
            <span className="block text-sm font-medium mb-1">Authentication</span>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={formData.authType === 'password' ? 'primary' : 'secondary'}
                onClick={() => setFormData({ ...formData, authType: 'password' })}
              >
                Password
              </Button>
              <Button
                type="button"
                size="sm"
                variant={formData.authType === 'key' ? 'primary' : 'secondary'}
                onClick={() => setFormData({ ...formData, authType: 'key' })}
              >
                SSH Key (PEM)
              </Button>
            </div>
          </div>

          {formData.authType === 'key' ? (
            <>
              <div>
                <label htmlFor="vm-private-key" className="block text-sm font-medium mb-1">
                  Private Key (PEM)
                </label>
                <textarea
                  id="vm-private-key"
                  value={formData.privateKey}
                  onChange={(e) => setFormData({ ...formData, privateKey: e.target.value })}
                  className="ui-field ui-textarea w-full h-28 font-mono text-xs"
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  disabled={isSubmitting}
                />
              </div>
              <div>
                <label htmlFor="vm-passphrase" className="block text-sm font-medium mb-1">
                  Key Passphrase <span className="text-[var(--ui-text-muted)] font-normal">(optional)</span>
                </label>
                <input
                  id="vm-passphrase"
                  type="password"
                  value={formData.passphrase}
                  onChange={(e) => setFormData({ ...formData, passphrase: e.target.value })}
                  className="ui-field w-full"
                  placeholder="Optional key passphrase"
                  disabled={isSubmitting}
                />
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="vm-password" className="block text-sm font-medium mb-1">
                Password
              </label>
              <input
                id="vm-password"
                type="password"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                className="ui-field w-full"
                placeholder="Enter password"
                disabled={isSubmitting}
              />
            </div>
          )}

          {error && (
            <div role="alert" className="text-xs text-[var(--ui-danger-fg)] bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex gap-2 justify-end pt-2">
            <Button type="button" onClick={onClose} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={isSubmitting}>
              {isSubmitting ? 'Adding…' : 'Add Host'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EditVMModal({
  vm,
  onClose,
  onSubmit,
}: {
  vm: VMWithStatus;
  onClose: () => void;
  onSubmit: (data: {
    label: string;
    host: string;
    port: number;
    username: string;
    authType: 'password' | 'key';
    environment: string;
    password: string;
    privateKey: string;
    passphrase: string;
  }) => void;
}) {
  const [label, setLabel] = useState(vm.label);
  const [host, setHost] = useState(vm.host);
  const [port, setPort] = useState(String(vm.port));
  const [username, setUsername] = useState(vm.username);
  const [authType, setAuthType] = useState<'password' | 'key'>(vm.authType || 'password');
  const [environment, setEnvironment] = useState(vm.environment || '');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSubmit({
        label: label.trim(),
        host: host.trim(),
        port: parseInt(port, 10) || 22,
        username: username.trim(),
        authType,
        environment: environment.trim(),
        password,
        privateKey,
        passphrase,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-host-title"
        className="relative w-full max-w-md ui-dialog rounded-2xl p-6 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id="edit-host-title" className="text-lg font-semibold">Edit SSH Host</h2>
          <IconButton icon="x" size="sm" variant="ghost" onClick={onClose} ariaLabel="Close" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="edit-vm-label" className="block text-sm font-medium mb-1">Label</label>
            <input
              id="edit-vm-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="ui-field w-full"
              required
            />
          </div>
          <div>
            <label htmlFor="edit-vm-environment" className="block text-sm font-medium mb-1">Environment</label>
            <input
              id="edit-vm-environment"
              type="text"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              className="ui-field w-full"
              placeholder="e.g. staging (mutations are blocked when empty or production)"
            />
          </div>
          <div>
            <label htmlFor="edit-vm-host" className="block text-sm font-medium mb-1">Host</label>
            <input
              id="edit-vm-host"
              type="text"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              className="ui-field w-full"
              required
            />
          </div>
          <div>
            <label htmlFor="edit-vm-port" className="block text-sm font-medium mb-1">Port</label>
            <input
              id="edit-vm-port"
              type="number"
              min="1"
              max="65535"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="ui-field w-full"
            />
          </div>
          <div>
            <label htmlFor="edit-vm-username" className="block text-sm font-medium mb-1">Username</label>
            <input
              id="edit-vm-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="ui-field w-full"
              required
            />
          </div>
          <div>
            <span className="block text-sm font-medium mb-1">Authentication</span>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={authType === 'password' ? 'primary' : 'secondary'}
                onClick={() => setAuthType('password')}
              >
                Password
              </Button>
              <Button
                type="button"
                size="sm"
                variant={authType === 'key' ? 'primary' : 'secondary'}
                onClick={() => setAuthType('key')}
              >
                SSH Key (PEM)
              </Button>
            </div>
          </div>
          {authType === 'key' && (
            <>
              <div>
                <label htmlFor="edit-vm-private-key" className="block text-sm font-medium mb-1">
                  Private Key (PEM) <span className="text-[var(--ui-text-muted)] font-normal">({vm.hasPrivateKey ? 'leave blank to keep current' : 'required'})</span>
                </label>
                <textarea
                  id="edit-vm-private-key"
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="ui-field ui-textarea w-full h-24 font-mono text-xs"
                />
              </div>
              <div>
                <label htmlFor="edit-vm-passphrase" className="block text-sm font-medium mb-1">
                  Key Passphrase <span className="text-[var(--ui-text-muted)] font-normal">(optional, leave blank to keep)</span>
                </label>
                <input
                  id="edit-vm-passphrase"
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="••••••••"
                  className="ui-field w-full"
                />
              </div>
            </>
          )}
          <div>
            <label htmlFor="edit-vm-password" className="block text-sm font-medium mb-1">
              {authType === 'key' ? 'Sudo Password ' : 'Password '}
              <span className="text-[var(--ui-text-muted)] font-normal">(leave blank to keep current)</span>
            </label>
            <input
              id="edit-vm-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="ui-field w-full"
            />
          </div>
          <div className="flex gap-2 justify-end pt-2">
            <Button type="button" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving…' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const { notify } = useSnackbar();
  const [vms, setVms] = useState<VMWithStatus[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [params] = useSearchParams();
  const connectFromLibrary = params.get('connect') === '1';
  const [isModalOpen, setIsModalOpen] = useState(connectFromLibrary);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([]);
  const [activeTerminalTabId, setActiveTerminalTabId] = useState<string | null>(null);
  const [isSplitView, setIsSplitView] = useState(false);
  const [splitTerminalTabId, setSplitTerminalTabId] = useState<string | null>(null);
  const [focusedPane, setFocusedPane] = useState<'left' | 'right'>('left');
  const [isFullscreenTerminal, setIsFullscreenTerminal] = useState(false);
  const [cardsCollapsed, setCardsCollapsed] = useState(false);
  const [logViewerVm, setLogViewerVm] = useState<VMWithStatus | null>(null);
  const [servicesVm, setServicesVm] = useState<VMWithStatus | null>(null);
  const [editVm, setEditVm] = useState<VMWithStatus | null>(null);
  const [deleteVm, setDeleteVm] = useState<VMWithStatus | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => { if (terminalTabs.length === 0) setCardsCollapsed(false); }, [terminalTabs.length]);

  // Keyboard shortcut: Escape to exit fullscreen terminal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreenTerminal) {
        setIsFullscreenTerminal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreenTerminal]);

  const fetchVMs = useCallback(async () => {
    try {
      const res = await fetch('/api/vms');
      if (!res.ok) {
        throw new Error('Failed to fetch VMs');
      }
      const data: VM[] = await res.json();

      // Fetch status for each VM
      const vmsWithStatus: VMWithStatus[] = await Promise.all(
        data.map(async (vm) => {
          try {
            const statusRes = await fetch(`/api/vms/${vm.id}/status`);
            if (statusRes.ok) {
              const statusData = await statusRes.json();
              return { ...vm, status: statusData.status };
            }
          } catch {
            // Ignore status fetch errors
          }
          return { ...vm, status: 'offline' as const };
        })
      );

      setVms(vmsWithStatus);
      setError('');
    } catch {
      setError('Failed to load VM list');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchVMs();
  }, [fetchVMs]);

  // Extract VM IDs for status polling
  const vmIds = useMemo(() => vms.map((vm) => vm.id), [vms]);

  // Real-time status polling via API (60s interval) and Socket.IO events
  const { statusMap } = useVMStatusPolling({
    vmIds,
    enabled: vmIds.length > 0,
  });

  // Merge real-time status updates with the VM list
  const vmsWithLiveStatus = useMemo<VMWithStatus[]>(() => {
    if (statusMap.size === 0) return vms;
    return vms.map((vm) => {
      const liveStatus = statusMap.get(vm.id);
      if (liveStatus) {
        return { ...vm, status: liveStatus.status };
      }
      return vm;
    });
  }, [vms, statusMap]);

  const cardOrder = useCardOrder('vm-cards', vmsWithLiveStatus);

  const handleConnect = useCallback((vm: VMWithStatus, initialCommand?: string, forceNewTab?: boolean) => {
    setCardsCollapsed(true);
    // If not forcing a new tab, check if a tab for this VM already exists
    if (!forceNewTab) {
      const existingTab = terminalTabs.find(tab => tab.vmId === vm.id);
      if (existingTab) {
        // Tab already exists, activate it
        if (isSplitView && focusedPane === 'right') {
          setSplitTerminalTabId(existingTab.id);
        } else {
          setActiveTerminalTabId(existingTab.id);
        }
        if (initialCommand) {
          setTerminalTabs(prev =>
            prev.map(tab =>
              tab.id === existingTab.id
                ? { ...tab, pendingCommand: { command: initialCommand, timestamp: Date.now() } }
                : tab
            )
          );
        }
        return;
      }
    }

    // Create a new terminal tab (generates unique ID)
    const newTab: TerminalTab = {
      id: `${vm.id}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      vmId: vm.id,
      vmLabel: vm.label,
      pendingCommand: initialCommand ? { command: initialCommand, timestamp: Date.now() } : undefined,
    };

    setTerminalTabs(prev => [...prev, newTab]);
    if (isSplitView && focusedPane === 'right') {
      setSplitTerminalTabId(newTab.id);
    } else {
      setActiveTerminalTabId(newTab.id);
    }
  }, [terminalTabs, isSplitView, focusedPane]);

  const handleNewTab = useCallback((vm: VMWithStatus) => {
    handleConnect(vm, undefined, true);
  }, [handleConnect]);

  const handleCloseTab = useCallback((tabId: string) => {
    setTerminalTabs(prev => {
      const remaining = prev.filter(tab => tab.id !== tabId);

      // If closing the active tab (Left pane)
      if (activeTerminalTabId === tabId) {
        const idx = prev.findIndex(t => t.id === tabId);
        const nextActive = remaining.find(t => t.id !== splitTerminalTabId) 
          || remaining[Math.min(idx, Math.max(0, remaining.length - 1))];
        setActiveTerminalTabId(nextActive ? nextActive.id : null);
      }

      // If closing the split tab (Right pane)
      if (splitTerminalTabId === tabId) {
        const nextSplit = remaining.find(t => t.id !== activeTerminalTabId && t.id !== tabId);
        if (nextSplit) {
          setSplitTerminalTabId(nextSplit.id);
        } else {
          setSplitTerminalTabId(null);
          setIsSplitView(false);
        }
      } else if (remaining.length < 2 && isSplitView) {
        setIsSplitView(false);
        setSplitTerminalTabId(null);
      }

      return remaining;
    });
  }, [activeTerminalTabId, splitTerminalTabId, isSplitView]);

  const handleToggleSplit = useCallback(() => {
    setIsSplitView(prev => {
      const next = !prev;
      if (next) {
        // When activating split view, ensure right pane has a tab
        if (!splitTerminalTabId || splitTerminalTabId === activeTerminalTabId) {
          const otherTab = terminalTabs.find(t => t.id !== activeTerminalTabId);
          if (otherTab) {
            setSplitTerminalTabId(otherTab.id);
          } else if (activeTerminalTabId) {
            // Only 1 tab exists: automatically create Tab #2 for the same VM!
            const currentTab = terminalTabs.find(t => t.id === activeTerminalTabId);
            if (currentTab) {
              const vm = vmsWithLiveStatus.find(v => v.id === currentTab.vmId);
              if (vm) {
                const newTab: TerminalTab = {
                  id: `${vm.id}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                  vmId: vm.id,
                  vmLabel: vm.label,
                };
                setTerminalTabs(prevTabs => [...prevTabs, newTab]);
                setSplitTerminalTabId(newTab.id);
              }
            }
          }
        }
      }
      return next;
    });
  }, [splitTerminalTabId, activeTerminalTabId, terminalTabs, vmsWithLiveStatus]);

  const handleSelectTabForPane = useCallback((pane: 'left' | 'right', tabId: string) => {
    if (pane === 'left') {
      setActiveTerminalTabId(tabId);
    } else {
      setSplitTerminalTabId(tabId);
    }
  }, []);

  const handleAddNewTabFromBar = useCallback(() => {
    if (activeTerminalTabId) {
      const currentTab = terminalTabs.find(t => t.id === activeTerminalTabId);
      if (currentTab) {
        const vm = vmsWithLiveStatus.find(v => v.id === currentTab.vmId);
        if (vm) {
          handleNewTab(vm);
          return;
        }
      }
    }
    const firstVm = vmsWithLiveStatus.find(v => v.status === 'online') || vmsWithLiveStatus[0];
    if (firstVm) {
      handleNewTab(firstVm);
    }
  }, [activeTerminalTabId, terminalTabs, vmsWithLiveStatus, handleNewTab]);

  const handleCloseLogViewer = useCallback(() => {
    setLogViewerVm(null);
  }, []);

  const handleOpenServices = useCallback((vm: VMWithStatus) => {
    setServicesVm(vm);
  }, []);

  const handleCloseServices = useCallback(() => {
    setServicesVm(null);
  }, []);

  const handleEdit = useCallback((vm: VMWithStatus) => {
    setEditVm(vm);
  }, []);

  const handleDelete = useCallback((vm: VMWithStatus) => {
    setDeleteVm(vm);
  }, []);

  // Notes state
  const [notesVm, setNotesVm] = useState<VMWithStatus | null>(null);
  const [notesText, setNotesText] = useState('');

  const handleOpenNotes = useCallback((vm: VMWithStatus) => {
    setNotesVm(vm);
    const saved = localStorage.getItem(`vm-notes-${vm.id}`) || '';
    setNotesText(saved);
  }, []);

  const handleSaveNotes = useCallback(() => {
    if (!notesVm) return;
    localStorage.setItem(`vm-notes-${notesVm.id}`, notesText);
    notify({ message: `Notes saved for ${notesVm.label}`, tone: 'success' });
    setNotesVm(null);
  }, [notesVm, notesText, notify]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteVm) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/vms/${deleteVm.id}`, { method: 'DELETE' });
      if (res.ok) {
        const deletedLabel = deleteVm.label;
        setDeleteVm(null);
        window.dispatchEvent(new Event('library-apps-changed'));
        setTerminalTabs(prev => prev.filter(tab => tab.vmId !== deleteVm.id));
        notify({ message: `Deleted ${deletedLabel}`, tone: 'success' });
        await fetchVMs();
      } else {
        notify({ message: 'Failed to delete SSH host', tone: 'danger' });
      }
    } catch {
      notify({ message: 'Failed to delete SSH host', tone: 'danger' });
    } finally {
      setIsDeleting(false);
    }
  }, [deleteVm, fetchVMs, notify]);

  const handleEditSubmit = useCallback(async (data: {
    label: string;
    host: string;
    port: number;
    username: string;
    authType: 'password' | 'key';
    environment: string;
    password: string;
    privateKey: string;
    passphrase: string;
  }) => {
    if (!editVm) return;
    const body: Record<string, string | number> = {};
    if (data.label !== editVm.label) body.label = data.label;
    if (data.host !== editVm.host) body.host = data.host;
    if (data.port !== editVm.port) body.port = data.port;
    if (data.username !== editVm.username) body.username = data.username;
    if (data.authType !== (editVm.authType || 'password')) body.authType = data.authType;
    if (data.environment !== (editVm.environment || '')) body.environment = data.environment;
    if (data.password) body.password = data.password;
    if (data.privateKey.trim()) body.privateKey = data.privateKey.trim();
    if (data.passphrase) body.passphrase = data.passphrase;

    if (Object.keys(body).length === 0) {
      setEditVm(null);
      return;
    }

    const res = await fetch(`/api/vms/${editVm.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      setEditVm(null);
      notify({ message: `Updated ${data.label}`, tone: 'success' });
      await fetchVMs();
    } else {
      const err = await res.json().catch(() => ({ error: 'Failed to update SSH host' }));
      notify({ message: err.error || 'Failed to update SSH host', tone: 'danger' });
    }
  }, [editVm, fetchVMs, notify]);

  async function handleAddVM(formData: AddVMFormData) {
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/vms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: formData.label.trim(),
          host: formData.host.trim(),
          port: parseInt(formData.port, 10),
          username: formData.username.trim(),
          authType: formData.authType,
          environment: formData.environment.trim(),
          password: formData.password,
          privateKey: formData.privateKey.trim(),
          passphrase: formData.passphrase,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Failed to add SSH host');
      }

      setIsModalOpen(false);
      window.dispatchEvent(new Event('library-apps-changed'));
      notify({ message: `Added ${formData.label.trim()}`, tone: 'success' });
      await fetchVMs();
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* SSH Host list section */}
      <div className={`${terminalTabs.length > 0 ? 'flex-shrink-0' : 'flex-1'}`}>
        {/* Page header */}
        <PageActions>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setCardsCollapsed(value => !value)}
              aria-expanded={!cardsCollapsed} aria-controls={!cardsCollapsed && !isLoading && vms.length > 0 ? 'vm-card-grid' : undefined}
              aria-label={cardsCollapsed ? 'Show SSH hosts' : 'Hide SSH hosts'}
              className="icon-action text-[var(--ui-text-muted)]">
              <AppIcon name={cardsCollapsed ? 'caret-right' : 'caret-down'} size={16} />
            </button>

            {cardsCollapsed && <Badge>{vms.length}</Badge>}
          </div>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<AppIcon name="add-small" size={14} />}
            onClick={() => setIsModalOpen(true)}
          >
            Add SSH Host
          </Button>
        </PageActions>

        {/* Error state */}
        {error && (
          <div role="alert" className="mb-4 text-xs text-[var(--ui-danger-fg)] bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-xl px-4 py-3">
            {error}
          </div>
        )}

        {/* Loading state */}
        {isLoading && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 py-2">
            <Skeleton variant="card" label="Loading SSH hosts…" />
            <Skeleton variant="card" label="Loading SSH hosts…" />
          </div>
        )}

        {/* Empty state */}
        {!isLoading && !error && vms.length === 0 && (
          <Card className="my-4">
            <EmptyState
              icon={<AppIcon name="command-line" size={20} />}
              title="No SSH hosts configured yet"
              description='Click "Add SSH Host" to get started'
            />
          </Card>
        )}

        {/* SSH host grid */}
        {cardOrder.error && <p role="status" className="text-xs text-[var(--ui-warning-fg)] mb-2">{cardOrder.error}</p>}
        {!cardsCollapsed && !isLoading && vms.length > 0 && (
          <div id="vm-card-grid" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 gap-4">
            {cardOrder.ordered.map((vm) => (
              <div key={vm.id} {...cardOrder.dropProps(vm.id)} className="rounded-xl">
              <VMCard
                vm={vm}
                activeTabCount={terminalTabs.filter(t => t.vmId === vm.id).length}
                isDragging={cardOrder.dragging === vm.id}
                isDragTarget={cardOrder.dragOver === vm.id}
                dragHandleProps={cardOrder.handleProps(vm.id, vm.label)}
                onConnect={handleConnect}
                onNewTab={handleNewTab}
                onServices={handleOpenServices}
                onEdit={handleEdit}
                onDelete={handleDelete}
                onNotes={handleOpenNotes}
              />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Terminal panel */}
      {terminalTabs.length > 0 && (
        <div
          className={`${
            isFullscreenTerminal
              ? 'fixed inset-0 z-50 bg-[var(--ui-canvas)] flex flex-col p-2'
              : 'flex-1 min-h-[300px] md:min-h-[360px] mt-4 flex flex-col'
          }`}
        >
          {/* SSH Terminal Tabs & Toolbar */}
          <div className="flex items-center justify-between bg-[var(--ui-surface-subtle)] border border-[var(--ui-border)] rounded-t-lg overflow-x-auto flex-shrink-0 select-none">
            {/* Tabs List */}
            <div className="flex items-center min-w-0 flex-1 overflow-x-auto">
              {terminalTabs.map((tab) => {
                const isLeftActive = activeTerminalTabId === tab.id;
                const isRightActive = isSplitView && splitTerminalTabId === tab.id;
                const isSelected = isLeftActive || isRightActive;

                return (
                  <div
                    key={tab.id}
                    onClick={() => {
                      if (isSplitView) {
                        if (focusedPane === 'right') {
                          setSplitTerminalTabId(tab.id);
                        } else {
                          setActiveTerminalTabId(tab.id);
                        }
                      } else {
                        setActiveTerminalTabId(tab.id);
                      }
                    }}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-[var(--ui-border)] min-w-0 transition-colors ${
                      isSelected
                        ? 'bg-[var(--ui-surface)] text-[var(--ui-text)] border-b-2 border-b-[var(--ui-accent)] font-medium'
                        : 'text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] hover:bg-[var(--ui-hover)]'
                    }`}
                    title={tab.vmLabel}
                  >
                    <AppIcon name="command-line" size={14} className="flex-shrink-0 text-[var(--ui-success-fg)]" />
                    <span className="truncate max-w-[120px]">{getTabDisplayTitle(tab, terminalTabs)}</span>

                    {/* Split pane badge indicator */}
                    {isSplitView && isLeftActive && (
                      <span className="text-[11px] font-mono px-1 rounded bg-[var(--ui-accent-soft)] text-[var(--ui-accent)]">L</span>
                    )}
                    {isSplitView && isRightActive && (
                      <span className="text-[11px] font-mono px-1 rounded bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)]">R</span>
                    )}

                    {/* Duplicate tab button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const vm = vmsWithLiveStatus.find(v => v.id === tab.vmId);
                        if (vm) handleNewTab(vm);
                      }}
                      className="ml-0.5 text-[var(--ui-text-muted)] hover:text-[var(--ui-success-fg)] p-0.5 rounded hover:bg-[var(--ui-hover)] flex-shrink-0"
                      title="Open another tab for this host"
                      aria-label={`Open another tab for ${tab.vmLabel}`}
                    >
                      <AppIcon name="add-small" size={12} />
                    </button>

                    {/* Close tab button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseTab(tab.id);
                      }}
                      className="text-[var(--ui-text-muted)] hover:text-[var(--ui-danger-fg)] p-0.5 rounded hover:bg-[var(--ui-hover)] flex-shrink-0"
                      aria-label={`Close terminal for ${tab.vmLabel}`}
                    >
                      <AppIcon name="x-small" size={12} />
                    </button>
                  </div>
                );
              })}

              {/* Add New Tab Button (+) */}
              <button
                type="button"
                onClick={handleAddNewTabFromBar}
                className="px-2.5 py-1.5 text-xs text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] hover:bg-[var(--ui-hover)] transition-colors flex items-center gap-1 border-r border-[var(--ui-border)] flex-shrink-0"
                title="Open new terminal tab"
                aria-label="Add new terminal tab"
              >
                <AppIcon name="add-small" size={14} />
                <span className="hidden sm:inline text-[11px] font-medium">Tab</span>
              </button>
            </div>

            {/* Right toolbar controls: Split View & Fullscreen */}
            <div className="flex items-center gap-1.5 px-2 flex-shrink-0">
              <button
                type="button"
                onClick={handleToggleSplit}
                className={`flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  isSplitView
                    ? 'bg-[var(--ui-brand)] text-[var(--ui-brand-fg)]'
                    : 'text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] hover:bg-[var(--ui-hover)]'
                }`}
                title={isSplitView ? 'Switch to single view' : 'Split terminal side by side'}
                aria-label="Toggle split view"
              >
                <AppIcon name="sidebar" size={14} />
                <span className="hidden md:inline">{isSplitView ? 'Dual Pane' : 'Split'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsFullscreenTerminal(prev => !prev)}
                className={`flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  isFullscreenTerminal
                    ? 'bg-[var(--ui-accent)] text-white'
                    : 'text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] hover:bg-[var(--ui-hover)]'
                }`}
                title={isFullscreenTerminal ? 'Exit fullscreen (Esc)' : 'Maximize terminal'}
                aria-label="Toggle fullscreen terminal"
              >
                <AppIcon name={isFullscreenTerminal ? 'x-small' : 'expand'} size={14} />
                <span className="hidden md:inline">{isFullscreenTerminal ? 'Exit' : 'Full'}</span>
              </button>
            </div>
          </div>

          {/* Terminal content */}
          <div className="flex-1 min-h-0">
            <TerminalPanel
              tabs={terminalTabs}
              activeTabId={activeTerminalTabId}
              onCloseTab={handleCloseTab}
              isSplit={isSplitView}
              splitTabId={splitTerminalTabId}
              focusedPane={focusedPane}
              onFocusPane={setFocusedPane}
              onSelectTabForPane={handleSelectTabForPane}
            />
          </div>
        </div>
      )}

      {/* Log viewer panel */}
      {logViewerVm && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-2 md:p-4">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={handleCloseLogViewer}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-full md:max-w-3xl lg:max-w-4xl h-[85vh] md:h-[80vh] z-50">
            <LogViewer
              vmId={logViewerVm.id}
              vmLabel={logViewerVm.label}
              onClose={handleCloseLogViewer}
            />
          </div>
        </div>
      )}

      {/* Services Modal */}
      {servicesVm && (
        <ServicesModal
          vmId={servicesVm.id}
          vmLabel={servicesVm.label}
          vmHost={servicesVm.host}
          onClose={handleCloseServices}
          onOpenTerminal={(cmd) => {
            handleConnect(servicesVm, cmd);
            handleCloseServices();
            if (typeof window !== 'undefined') {
              setTimeout(() => {
                window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
              }, 100);
            }
          }}
        />
      )}

      {/* Add VM Modal */}
      <AddVMModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSubmit={handleAddVM}
        isSubmitting={isSubmitting}
      />

      {/* Edit VM Modal */}
      {editVm && (
        <EditVMModal
          vm={editVm}
          onClose={() => setEditVm(null)}
          onSubmit={handleEditSubmit}
        />
      )}

      {/* Delete Confirmation */}
      {deleteVm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={() => setDeleteVm(null)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-labelledby="delete-host-title" className="relative w-full max-w-sm ui-dialog rounded-2xl p-6">
            <h2 id="delete-host-title" className="text-base font-semibold mb-2">Delete SSH Host</h2>
            <p className="text-xs text-[var(--ui-text-muted)] mb-4">
              Delete <span className="text-[var(--ui-text)] font-medium">{deleteVm.label}</span>? This action cannot be undone.
            </p>
            <div className="flex gap-2 justify-end">
              <Button onClick={() => setDeleteVm(null)} disabled={isDeleting}>
                Cancel
              </Button>
              <Button variant="danger" onClick={handleConfirmDelete} disabled={isDeleting}>
                {isDeleting ? 'Deleting…' : 'Delete'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Host Notes Modal */}
      {notesVm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={() => setNotesVm(null)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-labelledby="notes-host-title" className="relative w-full max-w-lg ui-dialog rounded-2xl p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 id="notes-host-title" className="text-base font-semibold inline-flex items-center gap-2">
                <AppIcon name="file" size={16} /> Notes — {notesVm.label}
              </h2>
              <IconButton
                icon="x"
                size="sm"
                variant="ghost"
                onClick={() => setNotesVm(null)}
                ariaLabel="Close"
              />
            </div>
            <p className="text-xs text-[var(--ui-text-muted)] mb-3">
              Keep track of services running on this SSH host. Saved locally per user.
            </p>
            <textarea
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              placeholder="Example:&#10;- Go API service port 8080&#10;- MySQL 8.0&#10;- Redis&#10;- Nginx reverse proxy"
              className="ui-field ui-textarea w-full h-[200px] resize-none font-mono"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <Button onClick={() => setNotesVm(null)}>Cancel</Button>
              <Button variant="primary" onClick={handleSaveNotes}>
                Save Notes
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
