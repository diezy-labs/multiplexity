'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { RunningService, ServiceScanResult } from '@/lib/services/service-detector';
import type { GitRepoInfo } from '@/lib/services/git-manager';
import { AppIcon, Badge, Button, IconButton, SearchField } from '@/components/ui';
import OpsPreviewDialog from './OpsPreviewDialog';
import VMResourceBar from './VMResourceBar';
import ServiceLogsModal from './ServiceLogsModal';
import FileEditorModal from './FileEditorModal';
import { useCardOrder } from '@/hooks/useCardOrder';
import { executeOpsAction, requestOpsPreview, type OpsPreviewResponse } from '@/lib/ops-preview';

interface ServicesModalProps {
  vmId: string;
  vmLabel: string;
  vmHost: string;
  onClose: () => void;
  onOpenTerminal?: (command?: string) => void;
}

type FilterType = 'all' | 'listening' | 'systemd' | 'worker' | 'docker' | 'web';

interface PortTestResult {
  port: number;
  reachable: boolean;
  httpCode: number;
  responseTimeMs: number;
  status: string;
}

interface FileItem {
  name: string;
  path: string;
  isDir: boolean;
  isConfig: boolean;
  isCode?: boolean;
}

function PortTesterPill({ vmId, port }: { vmId: string; port: string }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<PortTestResult | null>(null);

  const testPort = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setTesting(true);
    try {
      const res = await fetch(`/api/vms/${vmId}/services/test-port`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port }),
      });
      if (res.ok) {
        const data = await res.json();
        setResult(data);
      }
    } catch {
      // Ignore transient network errors
    } finally {
      setTesting(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-1">
      <Badge tone="success" className="font-mono">:{port}</Badge>
      <button
        type="button"
        onClick={testPort}
        disabled={testing}
        className="px-1.5 py-0.5 text-[11px] rounded border border-[var(--ui-border)] bg-[var(--ui-surface-subtle)] hover:bg-[var(--ui-hover)] text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] font-medium transition-colors inline-flex items-center gap-1"
        title={`Run HTTP ping test on port :${port}`}
      >
        <AppIcon
          name={testing ? 'reload' : result ? (result.reachable ? 'check' : 'x') : 'activity'}
          size={11}
          className={
            testing
              ? 'animate-spin'
              : result
              ? result.reachable
                ? 'text-[var(--ui-success-fg)]'
                : 'text-[var(--ui-danger-fg)]'
              : ''
          }
        />
        <span>Ping</span>
      </button>
      {result && (
        <Badge
          tone={result.httpCode >= 200 && result.httpCode < 400 ? 'success' : 'warning'}
          className="font-mono text-[11px]"
          title={`Status: ${result.status} (${result.responseTimeMs}ms)`}
        >
          {result.httpCode > 0 ? `${result.httpCode} (${result.responseTimeMs}ms)` : 'Timeout'}
        </Badge>
      )}
    </span>
  );
}

function GitInfoBlock({ vmId, vmLabel, workingDir }: { vmId: string; vmLabel: string; workingDir: string }) {
  const [gitInfo, setGitInfo] = useState<GitRepoInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pullPreview, setPullPreview] = useState<OpsPreviewResponse['preview'] | null>(null);
  const [pullResult, setPullResult] = useState<string | null>(null);

  const fetchGitInfo = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/vms/${vmId}/services/git?path=${encodeURIComponent(workingDir)}`);
      if (res.ok) {
        const data = await res.json();
        setGitInfo(data);
      }
    } catch {
      // Ignore unavailable git metadata
    } finally {
      setLoading(false);
    }
  }, [vmId, workingDir]);

  useEffect(() => {
    fetchGitInfo();
  }, [fetchGitInfo]);

  const pullRequest = {
    opType: 'vm_git_pull' as const,
    vmId,
    clusterId: vmId,
    clusterLabel: vmLabel,
    target: workingDir,
    kind: 'GitRepo',
    summary: `Run git pull --ff-only in ${workingDir}`,
    payload: { path: workingDir },
  };

  const openPullPreview = async () => {
    setPullResult(null);
    try {
      setPullPreview(await requestOpsPreview(pullRequest));
    } catch (err: unknown) {
      setPullResult(`Error: ${err instanceof Error ? err.message : 'Preview blocked by policy'}`);
    }
  };

  const handlePull = async (previewToken?: string) => {
    setPulling(true);
    setPullPreview(null);
    setPullResult(null);
    try {
      const res = await executeOpsAction<{ output?: string }>(pullRequest, previewToken);
      const output = res.result?.output;
      setPullResult(output || (res.success ? 'Git pull succeeded' : res.receipt?.summary || 'Git pull failed'));
      fetchGitInfo();
    } catch (err: unknown) {
      setPullResult(`Error: ${err instanceof Error ? err.message : 'Git pull failed'}`);
    } finally {
      setPulling(false);
    }
  };

  if (loading) {
    return <span className="text-[11px] text-[var(--ui-text-muted)]">Checking Git...</span>;
  }

  if (!gitInfo || !gitInfo.isRepo) {
    return null;
  }

  return (
    <div className="mt-2 p-2 rounded-lg bg-[var(--ui-surface-subtle)] border border-[var(--ui-border)] text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Badge tone="accent" className="font-mono text-[11px]">
            <AppIcon name="branch" size={12} />
            <span>{gitInfo.branch || 'main'}</span>
          </Badge>
          {gitInfo.commitHash && (
            <span className="font-mono text-[var(--ui-text-muted)] text-[11px]">
              ({gitInfo.commitHash})
            </span>
          )}
          {gitInfo.commitMessage && (
            <span className="text-[var(--ui-text)] truncate max-w-[280px]" title={gitInfo.commitMessage}>
              &quot;{gitInfo.commitMessage}&quot;
            </span>
          )}
          {gitInfo.date && (
            <span className="text-[var(--ui-text-muted)] text-[11px]">
              • {gitInfo.date}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            leadingIcon={<AppIcon name="download" size={12} className={pulling ? 'animate-spin' : ''} />}
            onClick={() => void openPullPreview()}
            disabled={pulling}
            title="Preview, then run git pull --ff-only in this directory"
          >
            {pulling ? 'Pulling...' : 'Git Pull'}
          </Button>
        </div>
      </div>

      {pullPreview && (
        <OpsPreviewDialog
          title="Preview & Confirm GIT PULL"
          preview={pullPreview}
          targetLabel={`${vmLabel} · ${workingDir}`}
          busy={pulling}
          onConfirm={() => void handlePull(pullPreview.previewToken)}
          onClose={() => setPullPreview(null)}
        />
      )}

      {pullResult && (
        <div className="mt-1.5 p-2 bg-[#0c0c0d] text-emerald-400 font-mono text-[11px] rounded overflow-x-auto whitespace-pre-wrap border border-[var(--ui-border)]">
          {pullResult}
        </div>
      )}
    </div>
  );
}

function FolderFilesBrowser({
  vmId,
  workingDir,
  onOpenFile,
}: {
  vmId: string;
  workingDir: string;
  onOpenFile: (filePath: string) => void;
}) {
  const [currentDir, setCurrentDir] = useState<string>(workingDir);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [activeTab, setActiveTab] = useState<'folder' | 'go' | 'all'>('folder');

  useEffect(() => {
    setCurrentDir(workingDir);
    setActiveTab('folder');
    setFilter('');
  }, [workingDir]);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let url = `/api/vms/${vmId}/files/list?`;
      if (activeTab === 'go') {
        url += `dir=${encodeURIComponent(workingDir)}&recursive=true&search=.go`;
      } else if (activeTab === 'all') {
        url += `dir=${encodeURIComponent(workingDir)}&recursive=true`;
      } else {
        url += `dir=${encodeURIComponent(currentDir)}`;
      }

      const res = await fetch(url);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to load file list');
      }
      const data = await res.json();
      setFiles(data.files || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to read directory contents');
    } finally {
      setLoading(false);
    }
  }, [vmId, workingDir, currentDir, activeTab]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  const filtered = useMemo(() => {
    if (!filter.trim()) return files;
    const q = filter.toLowerCase();
    return files.filter(
      (f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
    );
  }, [files, filter]);

  const configFiles = useMemo(() => files.filter((f) => f.isConfig), [files]);

  const relativeSubpath = useMemo(() => {
    if (currentDir === workingDir) return '';
    if (currentDir.startsWith(workingDir)) {
      return currentDir.slice(workingDir.length).replace(/^\/+/, '');
    }
    return currentDir;
  }, [currentDir, workingDir]);

  const pathSegments = useMemo(() => {
    return relativeSubpath ? relativeSubpath.split('/').filter(Boolean) : [];
  }, [relativeSubpath]);

  const handleNavigateUp = () => {
    if (currentDir === workingDir) return;
    const lastSlash = currentDir.lastIndexOf('/');
    if (lastSlash > workingDir.length) {
      setCurrentDir(currentDir.substring(0, lastSlash));
    } else {
      setCurrentDir(workingDir);
    }
  };

  const getFileBadge = (f: FileItem) => {
    const lower = f.name.toLowerCase();
    if (lower.endsWith('.go')) {
      return <Badge tone="accent" className="text-[11px] font-mono">Go</Badge>;
    }
    if (f.isConfig) {
      return <Badge tone="warning" className="text-[11px] font-mono">Config</Badge>;
    }
    if (lower === 'dockerfile' || lower.endsWith('.dockerfile')) {
      return <Badge tone="accent" className="text-[11px] font-mono">Docker</Badge>;
    }
    if (lower.endsWith('.mod') || lower.endsWith('.sum')) {
      return <Badge tone="neutral" className="text-[11px] font-mono">Module</Badge>;
    }
    return null;
  };

  return (
    <div className="mt-2 p-2.5 rounded-lg bg-[var(--ui-surface-subtle)] border border-[var(--ui-border)] text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2 pb-2 border-b border-[var(--ui-border)]">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant={activeTab === 'folder' ? 'primary' : 'secondary'}
            leadingIcon={<AppIcon name="folder" size={12} />}
            onClick={() => setActiveTab('folder')}
          >
            Browse Folder
          </Button>
          <Button
            size="sm"
            variant={activeTab === 'go' ? 'primary' : 'secondary'}
            leadingIcon={<AppIcon name="code" size={12} />}
            onClick={() => setActiveTab('go')}
            title="Show all .go files across the project folder (recursive)"
          >
            All .go Files
          </Button>
          <Button
            size="sm"
            variant={activeTab === 'all' ? 'primary' : 'secondary'}
            leadingIcon={<AppIcon name="files" size={12} />}
            onClick={() => setActiveTab('all')}
            title="Show all files in project recursively"
          >
            All Files
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            placeholder="Filter files (.go, json, etc.)..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="ui-field ui-field-sm w-44 sm:w-56"
          />
          {filter && (
            <IconButton icon="x" size="sm" onClick={() => setFilter('')} ariaLabel="Clear file filter" />
          )}
        </div>
      </div>

      {activeTab === 'folder' && (
        <div className="flex items-center gap-1.5 text-[11px] font-mono mb-2 py-1 px-2 bg-[var(--ui-surface)] rounded border border-[var(--ui-border)] overflow-x-auto">
          {currentDir !== workingDir && (
            <Button
              size="sm"
              onClick={handleNavigateUp}
              title="Back to parent directory"
              className="shrink-0 font-sans"
            >
              ↑ Up (..)
            </Button>
          )}

          <button
            type="button"
            onClick={() => setCurrentDir(workingDir)}
            className="flex items-center gap-1 font-semibold text-[var(--ui-accent)] hover:underline shrink-0"
            title="Return to project root folder"
          >
            <AppIcon name="folder" size={12} />
            <span>{workingDir.split('/').filter(Boolean).pop() || 'root'}</span>
          </button>

          {pathSegments.map((segment, idx) => {
            const segmentPath =
              workingDir.replace(/\/+$/, '') +
              '/' +
              pathSegments.slice(0, idx + 1).join('/');
            const isLast = idx === pathSegments.length - 1;

            return (
              <span key={segmentPath} className="flex items-center gap-1 shrink-0">
                <span className="text-[var(--ui-text-muted)]">/</span>
                {isLast ? (
                  <span className="font-semibold text-[var(--ui-text)] bg-[var(--ui-info-soft)] px-1.5 py-0.5 rounded">
                    {segment}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCurrentDir(segmentPath)}
                    className="text-[var(--ui-accent)] hover:underline"
                  >
                    {segment}
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {loading && (
        <div className="py-3 flex items-center justify-center gap-2 text-[var(--ui-text-muted)] text-xs">
          <AppIcon name="reload" size={14} className="animate-spin text-[var(--ui-accent)]" />
          <span>Loading files from remote host...</span>
        </div>
      )}

      {error && (
        <div className="p-2 mb-2 rounded bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] text-[var(--ui-danger-fg)] text-xs flex items-center gap-1.5">
          <AppIcon name="warning" size={13} />
          <span>{error}</span>
        </div>
      )}

      {!loading && configFiles.length > 0 && activeTab === 'folder' && currentDir === workingDir && !filter && (
        <div className="mb-2">
          <p className="text-[11px] text-[var(--ui-text-muted)] mb-1 font-medium">
            Config Files (Click to edit):
          </p>
          <div className="flex flex-wrap gap-1.5">
            {configFiles.map((f) => (
              <Button
                key={f.path}
                size="sm"
                leadingIcon={<AppIcon name="settings" size={12} />}
                onClick={() => onOpenFile(f.path)}
                title={`Open and edit ${f.name} in the file editor`}
                className="font-mono"
              >
                {f.name}
              </Button>
            ))}
          </div>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && (
        <p className="text-[var(--ui-text-muted)] py-3 text-center text-xs">
          {filter ? 'No files match the current filter.' : 'This folder is empty.'}
        </p>
      )}

      {!loading && filtered.length > 0 && (
        <div className="max-h-56 overflow-y-auto space-y-1 pr-1 font-mono text-[11px] border-t border-[var(--ui-border)] pt-1.5 divide-y divide-[var(--ui-border)]">
          {filtered.map((f) => (
            <div
              key={f.path}
              className="flex items-center justify-between p-1.5 rounded hover:bg-[var(--ui-hover)] transition-colors gap-2"
            >
              {f.isDir ? (
                <button
                  type="button"
                  onClick={() => setCurrentDir(f.path)}
                  className="flex items-center gap-2 text-left group hover:text-[var(--ui-accent)] transition-colors w-full min-w-0"
                  title={`Open folder ${f.name}`}
                >
                  <AppIcon name="folder" size={14} className="text-[var(--ui-warning-fg)] shrink-0" />
                  <span className="font-semibold text-[var(--ui-text)] group-hover:underline truncate">
                    {f.name}
                  </span>
                  <span className="ml-auto shrink-0 inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--ui-surface)] border border-[var(--ui-border)] text-[var(--ui-text-muted)] font-sans font-medium">
                    <span>Open</span>
                    <AppIcon name="caret-right-small" size={11} />
                  </span>
                </button>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 truncate min-w-0">
                    <AppIcon
                      name={f.isConfig ? 'settings' : 'file'}
                      size={13}
                      className="text-[var(--ui-text-muted)] shrink-0"
                    />
                    <span
                      className={`truncate ${
                        f.name.endsWith('.go') || f.isConfig
                          ? 'font-semibold text-[var(--ui-text)]'
                          : 'text-[var(--ui-text-muted)]'
                      }`}
                      title={f.path}
                    >
                      {f.name}
                    </span>
                    {getFileBadge(f)}
                  </div>

                  <Button
                    size="sm"
                    leadingIcon={<AppIcon name="edit" size={11} />}
                    onClick={() => onOpenFile(f.path)}
                    title={`Edit ${f.name} in the file editor`}
                    className="shrink-0 font-sans"
                  >
                    Edit
                  </Button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ServicesModal({
  vmId,
  vmLabel,
  vmHost,
  onClose,
  onOpenTerminal,
}: ServicesModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [services, setServices] = useState<RunningService[]>([]);
  const cardOrder = useCardOrder(`service-cards:${vmId}`, services);
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);

  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [opsPreview, setOpsPreview] = useState<{
    serviceName: string;
    action: 'restart' | 'stop' | 'start';
    preview: OpsPreviewResponse['preview'];
  } | null>(null);
  const [actionMessage, setActionMessage] = useState<{ text: string; success: boolean; uncertain?: boolean } | null>(null);

  const openServiceActionPreview = async (serviceName: string, action: 'restart' | 'stop' | 'start') => {
    setActionMessage(null);
    try {
      const preview = await requestOpsPreview({
        opType: 'vm_service',
        vmId,
        clusterId: vmId,
        clusterLabel: vmLabel,
        target: serviceName,
        kind: 'SystemdUnit',
        summary: `Run systemctl ${action} on ${serviceName}`,
        payload: { serviceName, action },
      });
      setOpsPreview({ serviceName, action, preview });
    } catch (err: unknown) {
      setActionMessage({ text: err instanceof Error ? err.message : 'Preview blocked by policy', success: false });
    }
  };

  const [selectedLogsUnit, setSelectedLogsUnit] = useState<string | null>(null);
  const [selectedEditFilePath, setSelectedEditFilePath] = useState<string | null>(null);

  const fetchServices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/vms/${vmId}/services`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}: Failed to fetch services`);
      }
      const data: ServiceScanResult = await res.json();
      setServices(data.services || []);
      setScannedAt(data.scannedAt || new Date().toISOString());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load service data.');
    } finally {
      setLoading(false);
    }
  }, [vmId]);

  useEffect(() => {
    fetchServices();
  }, [fetchServices]);

  const handleCopy = useCallback((text: string) => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedPath(text);
      setTimeout(() => {
        setCopiedPath(null);
      }, 2000);
    }
  }, []);

  const handleServiceAction = async (serviceName: string, action: 'restart' | 'stop' | 'start', previewToken?: string) => {
    setActionLoading(`${serviceName}:${action}`);
    setOpsPreview(null);
    setActionMessage(null);
    try {
      const res = await executeOpsAction({
        opType: 'vm_service',
        vmId,
        clusterId: vmId,
        clusterLabel: vmLabel,
        target: serviceName,
        kind: 'SystemdUnit',
        payload: { serviceName, action },
      }, previewToken);
      const status = res.receipt?.status || (res.success ? 'success' : 'unknown');
      if (res.success) {
        setActionMessage({ text: `Successfully ran ${action} on ${serviceName} (${status})`, success: true });
        setTimeout(() => fetchServices(), 1500);
      } else {
        // timeout/unknown mean the target state is not confirmed, so warn instead of claiming failure.
        const uncertain = status === 'timeout' || status === 'unknown';
        setActionMessage({
          text: res.receipt?.summary || (uncertain ? `Could not confirm ${action} on ${serviceName}; check the service state` : `Failed to ${action} service`),
          success: false,
          uncertain,
        });
      }
    } catch (err: unknown) {
      setActionMessage({ text: err instanceof Error ? err.message : 'System error occurred', success: false });
    } finally {
      setActionLoading(null);
      setTimeout(() => setActionMessage(null), 5000);
    }
  };

  const counts = useMemo(() => {
    const total = services.length;
    const listening = services.filter((s) => s.type === 'listening').length;
    const systemd = services.filter((s) => s.type === 'systemd').length;
    const workers = services.filter((s) => s.type === 'worker').length;
    const docker = services.filter((s) => s.type === 'docker').length;
    const web = services.filter((s) => s.type === 'web').length;
    return { total, listening, systemd, workers, docker, web };
  }, [services]);

  const filteredServices = useMemo(() => {
    return cardOrder.ordered.filter((s) => {
      if (activeFilter !== 'all' && s.type !== activeFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        s.name.toLowerCase().includes(q) ||
        s.ports.some((p) => p.includes(q) || `:${p}`.includes(q)) ||
        s.workingDir?.toLowerCase().includes(q) ||
        s.execPath?.toLowerCase().includes(q) ||
        s.unitFile?.toLowerCase().includes(q) ||
        s.user?.toLowerCase().includes(q) ||
        (s.pid ? String(s.pid).includes(q) : false) ||
        s.description?.toLowerCase().includes(q)
      );
    });
  }, [cardOrder.ordered, activeFilter, searchQuery]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6"
      data-testid="services-modal"
    >
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative w-full max-w-5xl h-[92vh] bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl shadow-2xl flex flex-col overflow-hidden z-10 text-[var(--ui-text)]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-[var(--ui-border)] bg-[var(--ui-surface-subtle)]">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--ui-info-soft)] text-[var(--ui-info-fg)]">
                <AppIcon name="cache" size={18} />
              </span>
              <h2 className="text-lg font-semibold text-[var(--ui-text)]">
                Running Services & Paths
              </h2>
              <Badge tone="neutral">
                {vmLabel} ({vmHost})
              </Badge>
            </div>
            {scannedAt && (
              <p className="text-xs text-[var(--ui-text-muted)] mt-0.5">
                Last scanned: {new Date(scannedAt).toLocaleTimeString()} ({new Date(scannedAt).toLocaleDateString()})
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              leadingIcon={<AppIcon name="reload" size={14} className={loading ? 'animate-spin' : ''} />}
              onClick={fetchServices}
              disabled={loading}
              title="Rescan services"
            >
              Refresh
            </Button>
            <IconButton
              icon="x"
              size="sm"
              onClick={onClose}
              ariaLabel="Close"
            />
          </div>
        </div>

        {/* Resource Monitoring Banner */}
        <div className="px-6 py-2.5 bg-[var(--ui-surface-subtle)] border-b border-[var(--ui-border)]">
          <VMResourceBar vmId={vmId} isOnline={true} compact={false} />
        </div>

        {/* Action Banner */}
        {actionMessage && (
          <div
            className={`px-4 py-2 text-xs font-medium flex items-center justify-between border-b ${
              actionMessage.success
                ? 'bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)] border-[color-mix(in_srgb,var(--ui-success)_35%,transparent)]'
                : actionMessage.uncertain
                  ? 'bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] border-[color-mix(in_srgb,var(--ui-warning)_35%,transparent)]'
                  : 'bg-[var(--ui-danger-soft)] text-[var(--ui-danger-fg)] border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)]'
            }`}
          >
            <span>{actionMessage.text}</span>
            <button type="button" onClick={() => setActionMessage(null)} className="underline ml-2">
              Dismiss
            </button>
          </div>
        )}

        {/* Search & Filter Bar */}
        <div className="p-4 border-b border-[var(--ui-border)] flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          <SearchField
            placeholder="Search service, port (e.g. :8080), folder path, or binary..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            wrapperClassName="flex-1"
          />

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            <Button
              size="sm"
              variant={activeFilter === 'all' ? 'primary' : 'secondary'}
              onClick={() => setActiveFilter('all')}
            >
              All ({counts.total})
            </Button>
            <Button
              size="sm"
              variant={activeFilter === 'listening' ? 'primary' : 'secondary'}
              onClick={() => setActiveFilter('listening')}
            >
              Ports / Apps ({counts.listening})
            </Button>
            <Button
              size="sm"
              variant={activeFilter === 'systemd' ? 'primary' : 'secondary'}
              onClick={() => setActiveFilter('systemd')}
            >
              Systemd ({counts.systemd})
            </Button>
            <Button
              size="sm"
              variant={activeFilter === 'worker' ? 'primary' : 'secondary'}
              onClick={() => setActiveFilter('worker')}
            >
              Workers ({counts.workers})
            </Button>
            {counts.docker > 0 && (
              <Button
                size="sm"
                variant={activeFilter === 'docker' ? 'primary' : 'secondary'}
                onClick={() => setActiveFilter('docker')}
              >
                Docker ({counts.docker})
              </Button>
            )}
            {counts.web > 0 && (
              <Button
                size="sm"
                variant={activeFilter === 'web' ? 'primary' : 'secondary'}
                onClick={() => setActiveFilter('web')}
              >
                Web / PHP ({counts.web})
              </Button>
            )}
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3">
          {loading && (
            <div className="flex flex-col items-center justify-center py-20 text-[var(--ui-text-muted)] gap-3">
              <AppIcon name="reload" size={24} className="animate-spin text-[var(--ui-accent)]" />
              <p className="text-sm font-medium">Scanning services and paths on host...</p>
            </div>
          )}

          {!loading && error && (
            <div className="bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-lg p-4 text-sm text-[var(--ui-danger-fg)]">
              <p className="font-semibold">Failed to scan services: {error}</p>
              <Button
                size="sm"
                variant="danger"
                onClick={fetchServices}
                className="mt-3"
              >
                Retry
              </Button>
            </div>
          )}

          {cardOrder.error && (
            <p role="status" className="text-xs text-[var(--ui-warning-fg)] mb-2">
              {cardOrder.error}
            </p>
          )}

          {!loading && !error && filteredServices.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 text-center text-[var(--ui-text-muted)]">
              <p className="text-sm font-medium">No services match the current filter.</p>
            </div>
          )}

          {!loading &&
            !error &&
            filteredServices.map((service) => {
              const isExpanded = expandedId === service.id;
              const isFolderOpen = expandedFolderId === service.id;

              const unitName = service.unitFile
                ? service.unitFile.split('/').pop()
                : service.name.endsWith('.service')
                ? service.name
                : null;

              const typeTone: 'accent' | 'success' | 'warning' | 'neutral' =
                service.type === 'listening'
                  ? 'accent'
                  : service.type === 'docker'
                  ? 'success'
                  : service.type === 'worker'
                  ? 'warning'
                  : 'neutral';

              return (
                <div
                  key={service.id}
                  {...cardOrder.dropProps(service.id)}
                  className="bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl p-4 hover:border-[var(--ui-accent)] transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center flex-wrap gap-2 mb-1.5">
                        <button
                          type="button"
                          {...cardOrder.handleProps(service.id, service.name)}
                          className="cursor-grab active:cursor-grabbing px-1 text-[var(--ui-text-muted)] rounded focus-visible:ring-2 focus-visible:ring-[var(--ui-accent)]"
                        >
                          ⠿
                        </button>
                        <span className="inline-block w-2.5 h-2.5 rounded-full bg-[var(--ui-success-fg)]" title="Running" />
                        <h3 className="text-base font-semibold text-[var(--ui-text)] font-mono truncate">
                          {service.name}
                        </h3>
                        {(unitName || service.type === 'docker') && (
                          <Link
                            to={`/chat?vm=${encodeURIComponent(vmId)}&kind=${service.type === 'docker' ? 'docker' : 'systemd'}&target=${encodeURIComponent(unitName || service.name)}`}
                            className="ui-button ui-button-sm"
                          >
                            Chat ↗
                          </Link>
                        )}
                        {!!service.ports?.length && (
                          <Link
                            to={`/konga?name=${encodeURIComponent(service.name)}&upstream=${encodeURIComponent(`http://${vmHost}:${service.ports[0]}`)}`}
                            className="ui-button ui-button-sm"
                          >
                            Konga ↗
                          </Link>
                        )}

                        <Badge tone={typeTone} className="uppercase tracking-wider">
                          {service.type === 'web' ? 'Web / PHP' : service.type}
                        </Badge>

                        {service.ports && service.ports.length > 0 && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {service.ports.map((port) => (
                              <PortTesterPill key={port} vmId={vmId} port={port} />
                            ))}
                          </div>
                        )}

                        {service.pid && (
                          <span className="text-xs font-mono text-[var(--ui-text-muted)]">
                            PID: {service.pid}
                          </span>
                        )}

                        {service.user && (
                          <span className="text-xs text-[var(--ui-text-muted)]">
                            User: <strong className="font-mono text-[var(--ui-text)]">{service.user}</strong>
                          </span>
                        )}
                      </div>

                      {service.description && (
                        <p className="text-xs text-[var(--ui-text-muted)] mb-2.5">
                          {service.description}
                        </p>
                      )}

                      <div className="space-y-1.5 text-xs mt-3">
                        {service.workingDir && (
                          <div>
                            <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--ui-surface-subtle)] p-2 rounded-lg border border-[var(--ui-border)]">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <AppIcon name="folder" size={14} className="text-[var(--ui-warning-fg)] shrink-0" />
                                <span className="text-[var(--ui-text-muted)] font-medium shrink-0">Folder:</span>
                                <span className="font-mono text-[var(--ui-text)] truncate select-all">
                                  {service.workingDir}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <Button
                                  size="sm"
                                  variant={isFolderOpen ? 'primary' : 'secondary'}
                                  leadingIcon={<AppIcon name="file" size={12} />}
                                  onClick={() => setExpandedFolderId(isFolderOpen ? null : service.id)}
                                  title="Browse files and configuration in this folder"
                                >
                                  {isFolderOpen ? 'Close Files' : 'Config / Files'}
                                </Button>

                                <Button
                                  size="sm"
                                  leadingIcon={<AppIcon name={copiedPath === service.workingDir ? 'check' : 'copy'} size={12} />}
                                  onClick={() => handleCopy(service.workingDir!)}
                                  title="Copy folder path"
                                >
                                  {copiedPath === service.workingDir ? 'Copied' : 'Copy'}
                                </Button>

                                {onOpenTerminal && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    leadingIcon={<AppIcon name="command-line" size={12} />}
                                    onClick={() => {
                                      if (service.workingDir) {
                                        try {
                                          localStorage.setItem(`terminal-lastdir-${vmId}`, service.workingDir);
                                        } catch {
                                          // Ignore storage quota errors
                                        }
                                      }
                                      onOpenTerminal(`cd "${service.workingDir}"`);
                                    }}
                                    title="Open terminal in this folder"
                                  >
                                    Terminal
                                  </Button>
                                )}
                              </div>
                            </div>

                            {isFolderOpen && (
                              <FolderFilesBrowser
                                vmId={vmId}
                                workingDir={service.workingDir}
                                onOpenFile={(filePath) => setSelectedEditFilePath(filePath)}
                              />
                            )}

                            <GitInfoBlock vmId={vmId} vmLabel={vmLabel} workingDir={service.workingDir} />
                          </div>
                        )}

                        {service.execPath && (
                          <div className="flex items-center justify-between gap-2 bg-[var(--ui-surface-subtle)] p-2 rounded-lg border border-[var(--ui-border)]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <AppIcon name="settings" size={14} className="text-[var(--ui-text-muted)] shrink-0" />
                              <span className="text-[var(--ui-text-muted)] font-medium shrink-0">Binary:</span>
                              <span className="font-mono text-[var(--ui-text)] truncate select-all">
                                {service.execPath}
                              </span>
                            </div>
                            <Button
                              size="sm"
                              leadingIcon={<AppIcon name={copiedPath === service.execPath ? 'check' : 'copy'} size={12} />}
                              onClick={() => handleCopy(service.execPath!)}
                              title="Copy executable path"
                              className="shrink-0"
                            >
                              {copiedPath === service.execPath ? 'Copied' : 'Copy'}
                            </Button>
                          </div>
                        )}

                        {service.unitFile && (
                          <div className="flex items-center justify-between gap-2 bg-[var(--ui-surface-subtle)] p-2 rounded-lg border border-[var(--ui-border)]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <AppIcon name="file" size={14} className="text-[var(--ui-text-muted)] shrink-0" />
                              <span className="text-[var(--ui-text-muted)] font-medium shrink-0">Unit File:</span>
                              <span className="font-mono text-[var(--ui-text)] truncate select-all">
                                {service.unitFile}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <Button
                                size="sm"
                                leadingIcon={<AppIcon name="edit" size={12} />}
                                onClick={() => setSelectedEditFilePath(service.unitFile!)}
                                title="Edit this unit file in the editor"
                              >
                                Edit
                              </Button>

                              <Button
                                size="sm"
                                leadingIcon={<AppIcon name={copiedPath === service.unitFile ? 'check' : 'copy'} size={12} />}
                                onClick={() => handleCopy(service.unitFile!)}
                                title="Copy unit file path"
                              >
                                {copiedPath === service.unitFile ? 'Copied' : 'Copy'}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>

                      {service.cmdline && (
                        <div className="mt-2.5">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : service.id)}
                            className="text-xs text-[var(--ui-accent)] hover:underline flex items-center gap-1"
                          >
                            <span>{isExpanded ? 'Hide Command Line' : 'Show Full Command Line'}</span>
                            <AppIcon
                              name="caret-down"
                              size={13}
                              className={`transform transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            />
                          </button>
                          {isExpanded && (
                            <div className="mt-1.5 p-2.5 bg-[#0c0c0d] text-emerald-400 font-mono text-xs rounded-lg overflow-x-auto select-all border border-[var(--ui-border)]">
                              {service.cmdline}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {unitName && (
                      <div className="flex flex-row sm:flex-col items-end gap-1.5 shrink-0 pt-1 sm:pt-0">
                        <Button
                          size="sm"
                          leadingIcon={<AppIcon name="file" size={13} />}
                          onClick={() => setSelectedLogsUnit(unitName)}
                          title="View live journalctl logs"
                        >
                          Logs
                        </Button>

                        <Button
                          size="sm"
                          variant="secondary"
                          leadingIcon={
                            <AppIcon
                              name="reload"
                              size={13}
                              className={actionLoading === `${unitName}:restart` ? 'animate-spin' : ''}
                            />
                          }
                          onClick={() => void openServiceActionPreview(unitName, 'restart')}
                          disabled={actionLoading === `${unitName}:restart`}
                          title="Restart service via systemctl"
                        >
                          Restart
                        </Button>

                        <button
                          type="button"
                          onClick={() =>
                            void openServiceActionPreview(
                              unitName,
                              service.status === 'running' || service.status === 'active' ? 'stop' : 'start',
                            )
                          }
                          className="px-2 py-0.5 text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-danger-fg)] transition-colors"
                        >
                          {service.status === 'running' || service.status === 'active' ? 'Stop service' : 'Start service'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-[var(--ui-border)] bg-[var(--ui-surface-subtle)] flex items-center justify-between text-xs text-[var(--ui-text-muted)]">
          <span>Showing {filteredServices.length} of {services.length} services</span>
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {opsPreview && (
        <OpsPreviewDialog
          title={`Preview & Confirm ${opsPreview.action.toUpperCase()}`}
          preview={opsPreview.preview}
          targetLabel={`${vmLabel} · ${opsPreview.serviceName}`}
          busy={Boolean(actionLoading)}
          onConfirm={() => void handleServiceAction(opsPreview.serviceName, opsPreview.action, opsPreview.preview.previewToken)}
          onClose={() => setOpsPreview(null)}
        />
      )}

      {selectedLogsUnit && (
        <ServiceLogsModal
          vmId={vmId}
          vmLabel={vmLabel}
          unitName={selectedLogsUnit}
          onClose={() => setSelectedLogsUnit(null)}
        />
      )}

      {selectedEditFilePath && (
        <FileEditorModal
          vmId={vmId}
          vmLabel={vmLabel}
          filePath={selectedEditFilePath}
          onClose={() => setSelectedEditFilePath(null)}
          onSaved={() => {
            if (selectedEditFilePath.endsWith('.service')) {
              fetchServices();
            }
          }}
        />
      )}
    </div>
  );
}
