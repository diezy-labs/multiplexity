'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { AppIcon, Badge, Button } from '@/components/ui';
import Dialog from '@/components/Dialog';
import { executeOpsAction, requestOpsPreview, type OpsPreviewRequest, type OpsPreviewResponse } from '@/lib/ops-preview';

interface FileEditorModalProps {
  vmId: string;
  vmLabel: string;
  filePath: string;
  onClose: () => void;
  onSaved?: () => void;
}

export default function FileEditorModal({
  vmId,
  vmLabel,
  filePath,
  onClose,
  onSaved,
}: FileEditorModalProps) {
  const [content, setContent] = useState<string>('');
  const [initialContent, setInitialContent] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [createBackup, setCreateBackup] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [opsPreview, setOpsPreview] = useState<{ request: OpsPreviewRequest; preview: OpsPreviewResponse['preview'] } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumbersRef = useRef<HTMLDivElement>(null);

  const isDirty = content !== initialContent;
  const filename = filePath.split('/').pop() || filePath;

  // Fetch file content
  const loadFile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/vms/${vmId}/files/read?path=${encodeURIComponent(filePath)}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}: Failed to read file`);
      }
      const data = await res.json();
      setContent(data.content || '');
      setInitialContent(data.content || '');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load file.');
    } finally {
      setLoading(false);
    }
  }, [vmId, filePath]);

  useEffect(() => {
    loadFile();
  }, [loadFile]);

  // Save handler: request policy preview and show impact before mutating remote file
  const handleSave = useCallback(async () => {
    if (saving || !isDirty) return;
    setError(null);
    setSaveMessage(null);
    try {
      const prevLines = initialContent.split('\n').length;
      const nextLines = content.split('\n').length;
      const req: OpsPreviewRequest = {
        opType: 'vm_config',
        vmId,
        clusterId: vmId,
        clusterLabel: vmLabel,
        target: filePath,
        kind: filePath.endsWith('.service') ? 'SystemdUnitFile' : 'ConfigFile',
        environment: 'staging',
        diffPreview: `Before: ${prevLines} lines (${initialContent.length} bytes)\nAfter: ${nextLines} lines (${content.length} bytes)\nAuto-backup: ${createBackup ? 'enabled' : 'disabled'}`,
        payload: { path: filePath, content, createBackup },
      };
      const preview = await requestOpsPreview(req);
      setOpsPreview({ request: req, preview });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Preview blocked by policy');
    }
  }, [saving, isDirty, initialContent, vmId, vmLabel, filePath, content, createBackup]);

  const executePreviewSave = async () => {
    if (!opsPreview || saving) return;
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await executeOpsAction<{ backupPath?: string }>(opsPreview.request);
      if (!res.success) {
        throw new Error(res.receipt?.summary || 'Failed to save file.');
      }
      setOpsPreview(null);
      setInitialContent(content);
      const backupPath = res.result?.backupPath;
      const backupInfo = backupPath ? ` (Backup: ${backupPath.split('/').pop()})` : '';
      const receiptInfo = res.receipt?.status ? ` [${res.receipt.status}]` : '';
      setSaveMessage(`File saved!${backupInfo}${receiptInfo}`);
      onSaved?.();

      setTimeout(() => {
        setSaveMessage(null);
      }, 4000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setSaving(false);
    }
  };

  // Keyboard shortcut Ctrl+S / Cmd+S
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setShowSearch((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSave]);

  // Handle Tab key for indentation inside textarea
  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;

      // Insert 2 spaces
      const updated = content.substring(0, start) + '  ' + content.substring(end);
      setContent(updated);

      setTimeout(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      }, 0);
    }
  };

  // Sync scroll between textarea and line numbers
  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (lineNumbersRef.current) {
      lineNumbersRef.current.scrollTop = e.currentTarget.scrollTop;
    }
  };

  // Track cursor position
  const handleSelectOrChange = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    const pos = ta.selectionStart || 0;
    const textBefore = ta.value.substring(0, pos);
    const lines = textBefore.split('\n');
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;
    setCursorPos({ line, col });
  };

  // Safe close with unsaved changes prompt
  const handleSafeClose = () => {
    if (isDirty) {
      const confirmLeave = window.confirm(
        'You have unsaved changes. Discard changes and close?'
      );
      if (!confirmLeave) return;
    }
    onClose();
  };

  // Calculate total line count
  const lineCount = useMemo(() => {
    return Math.max(1, content.split('\n').length);
  }, [content]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6"
      data-testid="file-editor-modal"
    >
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
        onClick={handleSafeClose}
        aria-hidden="true"
      />

      <div role="dialog" aria-modal="true" className="relative w-full max-w-5xl h-[92vh] ui-dialog rounded-2xl flex flex-col overflow-hidden z-10">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--ui-border)] bg-[var(--ui-surface-muted)] flex-shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="p-1.5 rounded-lg bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)] flex-shrink-0">
              <AppIcon name="edit" size={16} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="font-mono font-bold text-base truncate">
                  {filename}
                </h3>
                {isDirty && (
                  <Badge tone="warning" title="Unsaved changes">
                    Unsaved
                  </Badge>
                )}
                <Badge className="flex-shrink-0">
                  {vmLabel}
                </Badge>
              </div>
              <p className="text-xs font-mono text-[var(--ui-text-muted)] truncate max-w-xl" title={filePath}>
                {filePath}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {/* Auto backup option */}
            <label className="hidden sm:flex items-center gap-1.5 text-xs text-[var(--ui-text-muted)] cursor-pointer hover:text-[var(--ui-text)]">
              <input
                type="checkbox"
                checked={createBackup}
                onChange={(e) => setCreateBackup(e.target.checked)}
                className="ui-checkbox ui-checkbox-sm"
              />
              <span>Auto-backup (.bak)</span>
            </label>

            {/* Search toggle */}
            <Button
              size="sm"
              variant={showSearch ? 'primary' : 'secondary'}
              leadingIcon={<AppIcon name="search" size={13} />}
              onClick={() => setShowSearch((prev) => !prev)}
              title="Find in file (Ctrl+F)"
            >
              Find
            </Button>

            {/* Save button */}
            <Button
              size="sm"
              variant="primary"
              onClick={handleSave}
              disabled={saving || !isDirty}
              leadingIcon={<AppIcon name="check" size={13} />}
              title="Save changes (Ctrl+S)"
            >
              <span>{saving ? 'Saving...' : 'Save (Ctrl+S)'}</span>
            </Button>

            {/* Close button */}
            <button
              type="button"
              onClick={handleSafeClose}
              className="icon-action text-[var(--ui-text-muted)]"
              aria-label="Close editor"
            >
              <AppIcon name="x" size={18} />
            </button>
          </div>
        </div>

        {/* Search bar inside editor */}
        {showSearch && (
          <div className="px-4 py-2 border-b border-[var(--ui-border)] bg-[var(--ui-surface)] flex items-center gap-2">
            <AppIcon name="search" size={14} className="text-[var(--ui-text-muted)]" />
            <input
              type="text"
              placeholder="Find text in file..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent text-xs placeholder:text-[var(--ui-text-muted)] focus:outline-none"
              autoFocus
            />
            {searchQuery && (
              <span className="text-[11px] text-[var(--ui-text-muted)] whitespace-nowrap">
                {(content.match(new RegExp(searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')) || []).length} matches
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setShowSearch(false);
              }}
              className="text-xs text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]"
            >
              Close
            </button>
          </div>
        )}

        {/* Notifications */}
        {saveMessage && (
          <div role="status" className="px-4 py-2 text-xs font-medium bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)] border-b border-[color-mix(in_srgb,var(--ui-success-fg)_30%,transparent)] flex items-center justify-between">
            <span>{saveMessage}</span>
            <button type="button" onClick={() => setSaveMessage(null)} className="underline ml-2">
              Close
            </button>
          </div>
        )}

        {error && (
          <div role="alert" className="px-4 py-2 text-xs font-medium bg-[var(--ui-danger-soft)] text-[var(--ui-danger-fg)] border-b border-[color-mix(in_srgb,var(--ui-danger)_30%,transparent)] flex items-center justify-between">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="underline ml-2">
              Close
            </button>
          </div>
        )}

        {/* Editor Body */}
        <div className="flex-1 flex overflow-hidden relative bg-[#0c0c0d]">
          {loading ? (
            <div className="flex-1 flex flex-col items-center justify-center text-neutral-400">
              <AppIcon name="reload" size={24} className="animate-spin text-[var(--ui-success-fg)] mb-3" />
              <p className="text-sm font-medium">Reading {filename} over SSH...</p>
            </div>
          ) : (
            <>
              {/* Line Numbers Column */}
              <div
                ref={lineNumbersRef}
                className="w-12 py-3 px-2 text-right font-mono text-xs text-neutral-500 bg-neutral-950/80 select-none border-r border-neutral-800 overflow-hidden leading-relaxed"
                aria-hidden="true"
              >
                {Array.from({ length: lineCount }, (_, i) => (
                  <div key={i + 1}>{i + 1}</div>
                ))}
              </div>

              {/* Textarea Code Editor */}
              <textarea
                ref={textareaRef}
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                  handleSelectOrChange(e);
                }}
                onSelect={handleSelectOrChange}
                onKeyDown={handleTextareaKeyDown}
                onScroll={handleScroll}
                spellCheck={false}
                className="flex-1 p-3 font-mono text-xs sm:text-sm text-neutral-200 bg-transparent resize-none focus:outline-none leading-relaxed overflow-y-auto select-text whitespace-pre"
                style={{
                  tabSize: 2,
                }}
              />
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-2.5 border-t border-[var(--ui-border)] bg-[var(--ui-surface-muted)] flex items-center justify-between text-xs text-[var(--ui-text-muted)] font-mono flex-shrink-0">
          <div className="flex items-center gap-4">
            <span>
              Ln {cursorPos.line}, Col {cursorPos.col}
            </span>
            <span>Total: {lineCount} lines</span>
            <span>Size: {Math.round(content.length / 1024 * 10) / 10} KB</span>
          </div>

          <div className="flex items-center gap-2 font-sans">
            <Button size="sm" onClick={handleSafeClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void handleSave()}
              disabled={saving || !isDirty}
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </div>
      </div>

      {opsPreview && (
        <Dialog title="Preview & Confirm Remote Config Save" onClose={() => { if (!saving) setOpsPreview(null); }}>
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] p-3 space-y-1">
              <div className="font-semibold flex items-center gap-1.5"><AppIcon name="warning" size={14} /> {vmLabel} · {opsPreview.preview.target}</div>
              <div>{opsPreview.preview.impact}</div>
            </div>
            {opsPreview.preview.diffPreview && (
              <pre className="rounded-lg bg-[var(--ui-hover)] p-2.5 font-mono whitespace-pre-wrap">{opsPreview.preview.diffPreview}</pre>
            )}
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setOpsPreview(null)} disabled={saving}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={() => void executePreviewSave()} disabled={saving}>
                {saving ? 'Saving...' : 'Confirm & Save'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
