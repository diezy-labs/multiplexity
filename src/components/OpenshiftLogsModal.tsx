'use client';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Dialog from '@/components/Dialog';
import Select from '@/components/Select';
import { AppIcon, Badge, Button } from '@/components/ui';
import { formatLogsForCopy, parseLogLineForBeautify } from '@/lib/ocp/log-beautifier';

const AIAnalyzeModal = lazy(() => import('./AIAnalyzeModal'));

interface OpenshiftLogsModalProps {
  clusterId?: string;
  project: string;
  pod: string;
  containers: string[];
  onClose: () => void;
}

export default function OpenshiftLogsModal({
  clusterId,
  project,
  pod,
  containers,
  onClose,
}: OpenshiftLogsModalProps) {
  const [container, setContainer] = useState(containers[0] || '');
  const [tail, setTail] = useState('300');
  const [logs, setLogs] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [beautify, setBeautify] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [showAIModal, setShowAIModal] = useState(false);
  const [savingCase, setSavingCase] = useState(false);
  const [savedCaseId, setSavedCaseId] = useState('');
  const logContainerRef = useRef<HTMLDivElement>(null);

  async function saveToCase() {
    if (!logs) return;
    setSavingCase(true);
    try {
      const selected = window.getSelection()?.toString().trim();
      const excerpt = (selected || logs).slice(-16000);
      const created = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Log ${pod}`,
          serviceName: pod,
          environment: project,
          namespace: project,
          workload: pod,
        }),
      });
      const caseData = await created.json();
      if (!created.ok) throw new Error(caseData.error || 'Failed to create case.');
      const caseId = caseData.case.id as string;
      const ev = await fetch(`/api/cases/${encodeURIComponent(caseId)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'openshift_log',
          clusterLabel: clusterId || 'default',
          namespace: project,
          pod,
          source: `/openshift/${project}/pods/${pod}/log`,
          sourceTime: new Date().toISOString(),
          content: excerpt,
        }),
      });
      if (!ev.ok) throw new Error('Failed to save excerpt to case.');
      setSavedCaseId(caseId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save to case.');
    } finally {
      setSavingCase(false);
    }
  }

  const fetchLogs = useCallback(
    async (isSilent = false) => {
      if (!isSilent) setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          entity: 'logs',
          project,
          pod,
          tail,
        });
        if (clusterId) params.set('clusterId', clusterId);
        if (container) params.set('container', container);
        const res = await fetch(`/api/openshift?${params.toString()}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}: Failed to fetch logs.`);
        }
        setLogs(data.logs || '');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fetch logs.');
      } finally {
        if (!isSilent) setLoading(false);
      }
    },
    [clusterId, project, pod, container, tail],
  );

  useEffect(() => {
    void fetchLogs(false);
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchLogs(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchLogs]);

  useEffect(() => {
    if (!loading && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [loading]);

  const filteredLogLines = useMemo(() => {
    if (!logs) return [];
    const allLines = logs.split('\n');
    if (!searchQuery.trim()) return allLines;
    const q = searchQuery.toLowerCase();
    return allLines.filter(line => line.toLowerCase().includes(q));
  }, [logs, searchQuery]);

  const handleCopy = useCallback(() => {
    if (!navigator?.clipboard) return;
    void navigator.clipboard.writeText(formatLogsForCopy(filteredLogLines, beautify));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }, [filteredLogLines, beautify]);

  return (
    <>
      <Dialog title={`Logs — ${pod}`} onClose={onClose} className="max-w-5xl">
        <div className="flex flex-col h-[74dvh] min-h-0 -mt-2">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--ui-border)]">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-1.5 rounded-lg bg-[var(--ui-accent-soft)] text-[var(--ui-accent)] shrink-0">
                <AppIcon name="file" size={18} />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-sm truncate">{pod}</span>
                  <Badge>{project}</Badge>
                </div>
                <p className="text-xs text-[var(--ui-text-muted)] font-mono truncate">
                  oc logs {pod} -n {project}{container ? ` -c ${container}` : ''} --tail={tail}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs text-[var(--ui-text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  className="ui-checkbox ui-checkbox-sm"
                  checked={autoRefresh}
                  onChange={e => setAutoRefresh(e.target.checked)}
                />
                <span>Live (3s)</span>
              </label>

              {containers.length > 1 && (
                <Select
                  aria-label="Container"
                  value={container}
                  onChange={e => setContainer(e.target.value)}
                  className="ui-field text-xs py-1 px-2.5"
                >
                  {containers.map(c => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}

              <Select
                aria-label="Log line limit"
                value={tail}
                onChange={e => setTail(e.target.value)}
                className="ui-field text-xs py-1 px-2.5"
              >
                <option value="100">100 lines</option>
                <option value="300">300 lines</option>
                <option value="500">500 lines</option>
                <option value="1000">1000 lines</option>
              </Select>

              <button
                type="button"
                onClick={() => void fetchLogs(false)}
                disabled={loading}
                className="ui-button"
                title="Refresh logs"
                aria-label="Refresh logs"
              >
                <AppIcon name="reload" size={14} className={loading ? 'animate-spin text-[var(--ui-accent)]' : ''} />
              </button>

              <button
                type="button"
                aria-pressed={beautify}
                onClick={() => setBeautify(b => !b)}
                className={`ui-button ${beautify ? 'border-[var(--ui-accent)] bg-[var(--ui-accent-soft)] text-[var(--ui-accent)]' : ''}`}
                title="Auto-format JSON logs"
              >
                <AppIcon name="code-brackets" size={13} />
                <span>Beautify</span>
              </button>

              <button
                type="button"
                onClick={handleCopy}
                className="ui-button"
                title="Copy visible logs"
              >
                <AppIcon name={copied ? 'check' : 'copy'} size={13} className={copied ? 'text-[var(--ui-success-fg)]' : ''} />
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>

              <button
                type="button"
                onClick={() => void saveToCase()}
                disabled={!logs || savingCase}
                className="ui-button"
                title="Save log excerpt to an Evidence Case"
              >
                <AppIcon name="file" size={13} />
                <span>{savingCase ? 'Saving…' : 'Save to Case'}</span>
              </button>

              {savedCaseId && (
                <Link to={`/investigate?caseId=${encodeURIComponent(savedCaseId)}`} className="ui-button text-[var(--ui-success-fg)]">
                  Open Case
                </Link>
              )}

              <Button
                size="sm"
                variant="primary"
                leadingIcon={<AppIcon name="extended-thinking" size={13} />}
                onClick={() => setShowAIModal(true)}
                disabled={!logs}
                title="Analyze errors with AI"
              >
                AI Analyze
              </Button>
            </div>
          </div>

          {/* Search bar */}
          <div className="py-2 border-b border-[var(--ui-border)] flex items-center gap-2">
            <AppIcon name="search" size={14} className="text-[var(--ui-text-muted)] shrink-0" />
            <input
              type="text"
              aria-label="Search keywords in logs"
              placeholder="Search keywords in logs (e.g. error, panic, failed, status)…"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full bg-transparent text-xs focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs text-[var(--ui-text-muted)] hover:text-[var(--ui-text)] shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          {/* Log Viewer */}
          <div
            ref={logContainerRef}
            className="flex-1 min-h-0 overflow-y-auto p-3 my-2 rounded-xl border border-[var(--ui-border)] bg-[#0c0c0d] text-neutral-200 font-mono text-xs leading-relaxed select-text"
          >
            {loading && !logs && (
              <div className="flex flex-col items-center justify-center py-20 text-neutral-400 gap-2">
                <AppIcon name="reload" size={22} className="animate-spin text-[var(--ui-accent)]" />
                <span>Fetching logs from {pod}…</span>
              </div>
            )}

            {!loading && error && (
              <div role="alert" className="p-4 text-[var(--ui-danger-fg)] bg-[var(--ui-danger-soft)] border border-[color-mix(in_srgb,var(--ui-danger)_35%,transparent)] rounded-lg">
                Failed to load logs: {error}
              </div>
            )}

            {!loading && !error && filteredLogLines.length === 0 && (
              <div className="text-neutral-400 text-center py-10 italic">
                No matching logs found.
              </div>
            )}

            {filteredLogLines.map((line, idx) => {
              if (beautify) {
                const parsed = parseLogLineForBeautify(line);
                const color =
                  parsed.level === 'error'
                    ? 'text-red-400 bg-red-950/20'
                    : parsed.level === 'warn'
                      ? 'text-yellow-400'
                      : parsed.level === 'info'
                        ? 'text-sky-300'
                        : 'text-neutral-300';

                if (parsed.kind === 'json') {
                  return (
                    <div key={idx} className={`my-1 rounded-lg border border-neutral-800 p-2 ${color}`}>
                      {(parsed.prefix || parsed.tags.length > 0) && (
                        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] opacity-80">
                          {parsed.prefix && <span>{parsed.prefix}</span>}
                          {parsed.tags.map(tag => (
                            <span key={tag} className="rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-200">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      <pre className="whitespace-pre-wrap break-all text-neutral-200">{parsed.formattedJson}</pre>
                    </div>
                  );
                }
              }

              const isError = /error|fatal|panic|failed|exception/i.test(line);
              const isWarn = /warn|warning/i.test(line);
              return (
                <div
                  key={idx}
                  className={`py-0.5 px-1.5 rounded hover:bg-neutral-800/60 whitespace-pre-wrap break-all ${
                    isError ? 'text-red-400 bg-red-950/20' : isWarn ? 'text-yellow-400' : 'text-neutral-300'
                  }`}
                >
                  {line}
                </div>
              );
            })}
          </div>

          {/* Footer */}
          <div className="pt-2 border-t border-[var(--ui-border)] text-xs text-[var(--ui-text-muted)] flex items-center justify-between">
            <span>Showing {filteredLogLines.length} log lines</span>
            <Button size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      </Dialog>

      {showAIModal && (
        <Suspense fallback={null}>
          <AIAnalyzeModal
            isOpen={showAIModal}
            onClose={() => setShowAIModal(false)}
            logText={logs.slice(-4000)}
          />
        </Suspense>
      )}
    </>
  );
}
