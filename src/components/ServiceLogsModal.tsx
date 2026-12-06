'use client';

import { useState, useEffect, useCallback, useMemo, useRef, lazy } from 'react';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, IconButton } from '@/components/ui';

const AIAnalyzeModal = lazy(() => import('./AIAnalyzeModal'));

interface ServiceLogsModalProps {
  vmId: string;
  vmLabel: string;
  unitName: string;
  onClose: () => void;
}

export default function ServiceLogsModal({
  vmId,
  vmLabel,
  unitName,
  onClose,
}: ServiceLogsModalProps) {
  const [logs, setLogs] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<number>(100);
  const [autoRefresh, setAutoRefresh] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [showAIModal, setShowAIModal] = useState<boolean>(false);
  const [selectedLogText, setSelectedLogText] = useState<string>('');
  const logContainerRef = useRef<HTMLDivElement>(null);

  const fetchLogs = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/vms/${vmId}/services/logs?unit=${encodeURIComponent(unitName)}&lines=${lines}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}: Failed to fetch logs`);
      }
      const data = await res.json();
      setLogs(data.logs || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch logs.');
    } finally {
      if (!isSilent) setLoading(false);
    }
  }, [vmId, unitName, lines]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      fetchLogs(true);
    }, 3000);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchLogs]);

  useEffect(() => {
    if (!loading && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [loading]);

  const handleCopy = useCallback(() => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(logs);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }, [logs]);

  const filteredLogLines = useMemo(() => {
    if (!logs) return [];
    const allLines = logs.split('\n');
    if (!searchQuery.trim()) return allLines;
    const q = searchQuery.toLowerCase();
    return allLines.filter((line) => line.toLowerCase().includes(q));
  }, [logs, searchQuery]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6" data-testid="service-logs-modal">
      <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} aria-hidden="true" />

      <div className="relative w-full max-w-5xl h-[88vh] bg-[var(--ui-surface)] border border-[var(--ui-border)] rounded-xl shadow-2xl flex flex-col overflow-hidden z-10 text-[var(--ui-text)]">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--ui-border)] bg-[var(--ui-surface-subtle)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--ui-info-soft)] text-[var(--ui-info-fg)] shrink-0">
              <AppIcon name="file" size={16} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-mono font-semibold text-base text-[var(--ui-text)] truncate">{unitName}</h3>
                <Badge tone="neutral">{vmLabel}</Badge>
              </div>
              <p className="text-xs text-[var(--ui-text-muted)] font-mono">journalctl -u {unitName} -n {lines}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-[var(--ui-text-muted)] cursor-pointer hover:text-[var(--ui-text)]">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="ui-checkbox ui-checkbox-sm"
              />
              <span>Live (3s)</span>
            </label>

            <Select
              aria-label="Log line count"
              value={lines}
              onChange={(e) => setLines(Number(e.target.value))}
              className="w-28 !h-8 text-xs"
            >
              <option value={50}>50 lines</option>
              <option value={100}>100 lines</option>
              <option value={200}>200 lines</option>
              <option value={500}>500 lines</option>
            </Select>

            <IconButton
              icon="reload"
              size="sm"
              onClick={() => fetchLogs(false)}
              disabled={loading}
              ariaLabel="Refresh logs"
            />

            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<AppIcon name={copied ? 'check' : 'copy'} size={14} />}
              onClick={handleCopy}
              title="Copy all logs"
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>

            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<AppIcon name="lightbulb" size={14} />}
              onClick={() => {
                setSelectedLogText(logs.slice(-2000));
                setShowAIModal(true);
              }}
              title="Analyze errors with AI"
            >
              AI Analyze
            </Button>

            <IconButton
              icon="x"
              size="sm"
              onClick={onClose}
              ariaLabel="Close"
            />
          </div>
        </div>

        {/* Search bar inside logs */}
        <div className="px-4 py-2 border-b border-[var(--ui-border)] bg-[var(--ui-surface)] flex items-center gap-2">
          <AppIcon name="search" size={15} className="text-[var(--ui-text-muted)] shrink-0" />
          <input
            type="text"
            placeholder="Filter logs by keyword (e.g. error, panic, failed, status)..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-transparent text-xs text-[var(--ui-text)] placeholder-[var(--ui-text-muted)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-xs text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]"
            >
              Clear
            </button>
          )}
        </div>

        {/* Logs Viewer (kept dark terminal canvas for log legibility) */}
        <div
          ref={logContainerRef}
          className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed select-text bg-[#0c0c0d] text-[#d4d4d8]"
        >
          {loading && !logs && (
            <div className="flex flex-col items-center justify-center py-20 text-[#a1a1aa] gap-2">
              <AppIcon name="reload" size={20} className="animate-spin text-[var(--ui-accent)]" />
              <span>Loading logs for {unitName}...</span>
            </div>
          )}

          {!loading && error && (
            <div className="p-4 text-[var(--ui-danger-fg)] bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-lg">
              Failed to load logs: {error}
            </div>
          )}

          {!loading && !error && filteredLogLines.length === 0 && (
            <div className="text-[#a1a1aa] text-center py-10 italic">
              No log lines found.
            </div>
          )}

          {filteredLogLines.map((line, idx) => {
            const isError = /error|fatal|panic|failed|exception/i.test(line);
            const isWarn = /warn|warning/i.test(line);

            return (
              <div
                key={idx}
                className={`py-0.5 px-1.5 rounded hover:bg-white/5 transition-colors whitespace-pre-wrap break-all ${
                  isError ? 'text-red-400 bg-red-950/25' : isWarn ? 'text-amber-300' : 'text-[#d4d4d8]'
                }`}
              >
                {line}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-5 py-2.5 border-t border-[var(--ui-border)] bg-[var(--ui-surface-subtle)] text-xs text-[var(--ui-text-muted)] flex items-center justify-between">
          <span>Showing {filteredLogLines.length} log lines</span>
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {showAIModal && (
        <AIAnalyzeModal
          isOpen={showAIModal}
          onClose={() => setShowAIModal(false)}
          logText={selectedLogText}
        />
      )}
    </div>
  );
}
