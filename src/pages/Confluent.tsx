'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, Card, EmptyState, PanelTabs } from '@/components/ui';
import { openExternalUrl } from '@/lib/ops-preview';

interface ConfluentConnector {
  id: string;
  label: string;
  baseUrl: string;
  enabled: boolean;
  lastStatus: string;
  configJson?: Record<string, unknown> | string | null;
}

interface TopicItem {
  name: string;
  partitionsCount?: number;
}

interface ConsumerGroupItem {
  groupId: string;
  state: string;
  totalLag: number | null;
  maxLag: number | null;
}

interface SchemaSubjectItem {
  subject: string;
  latestVersion: number;
  schemaType?: string;
  compatibility?: string;
}

interface ConfluentMetadata {
  connectorId: string;
  mode?: string;
  readOnly?: boolean;
  topics: TopicItem[];
  consumerGroups: ConsumerGroupItem[];
  schemas: SchemaSubjectItem[];
  partialErrors: {
    topics?: string | null;
    consumerGroups?: string | null;
    schemas?: string | null;
  };
}

interface CaseOption {
  id: string;
  title: string;
}

type ConfluentTab = 'topics' | 'lag' | 'schemas';

function parseConnectorConfig(raw: ConfluentConnector['configJson']): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function normalizeTopics(raw: unknown): TopicItem[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      if (typeof item === 'string') return { name: item };
      if (item && typeof item === 'object') {
        const obj = item as { name?: unknown; topic_name?: unknown; partitionsCount?: unknown; partitions_count?: unknown };
        const name = typeof obj.name === 'string' ? obj.name : typeof obj.topic_name === 'string' ? obj.topic_name : JSON.stringify(item);
        const partitions = typeof obj.partitionsCount === 'number'
          ? obj.partitionsCount
          : typeof obj.partitions_count === 'number'
            ? obj.partitions_count
            : undefined;
        return { name, partitionsCount: partitions };
      }
      return { name: String(item) };
    });
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)) {
    return normalizeTopics((raw as { data: unknown[] }).data);
  }
  return [];
}

function formatLag(lag: number | null): string {
  return lag?.toLocaleString('en-US') ?? 'Unavailable';
}

function lagTone(totalLag: number | null): 'neutral' | 'warning' | 'danger' {
  if (totalLag === null) return 'neutral';
  if (totalLag >= 1000) return 'danger';
  if (totalLag > 0) return 'warning';
  return 'neutral';
}

// Lag text carries a !/!! prefix so severity is not colour-only (WCAG 1.4.1).
function lagLabel(totalLag: number | null): string {
  if (totalLag === null) return 'Unavailable';
  const n = formatLag(totalLag);
  if (totalLag >= 1000) return `!! ${n} lag`;
  if (totalLag > 0) return `! ${n} lag`;
  return '0 lag';
}

function groupStateTone(state: string): 'success' | 'warning' | 'neutral' {
  switch (state.toUpperCase()) {
    case 'STABLE': return 'success';
    case 'REBALANCING': return 'warning';
    default: return 'neutral';
  }
}

const PARTIAL_ERROR_CLASS = 'rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-3';

export default function ConfluentPage() {
  const [connectors, setConnectors] = useState<ConfluentConnector[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [activeTab, setActiveTab] = useState<ConfluentTab>('topics');
  const [loadedMetadata, setMetadata] = useState<ConfluentMetadata | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);

  const [cases, setCases] = useState<CaseOption[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState('');
  const [savingCase, setSavingCase] = useState(false);
  const [caseStatus, setCaseStatus] = useState('');

  const loadConnectors = useCallback(async () => {
    const [cRes, casesRes] = await Promise.all([
      fetch('/api/connectors'),
      fetch('/api/cases'),
    ]);
    if (cRes.ok) {
      const data = await cRes.json();
      const list = (data.connectors || []).filter(
        (c: ConfluentConnector & { kind: string }) => c.kind === 'confluent' && c.enabled,
      ) as ConfluentConnector[];
      setConnectors(list);
      setSelectedId((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0]?.id || ''));
    }
    if (casesRes.ok) {
      const data = await casesRes.json();
      const list = (Array.isArray(data.cases) ? data.cases : []) as CaseOption[];
      setCases(list);
      setSelectedCaseId((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0]?.id || ''));
    }
  }, []);

  useEffect(() => {
    void loadConnectors();
    return () => request.current?.abort();
  }, [loadConnectors]);

  const activeConnector = useMemo(
    () => connectors.find((c) => c.id === selectedId) ?? null,
    [connectors, selectedId],
  );
  const metadata = loadedMetadata?.connectorId === selectedId ? loadedMetadata : null;
  const connectorConfig = useMemo(
    () => parseConnectorConfig(activeConnector?.configJson),
    [activeConnector],
  );
  const consoleUrl = typeof connectorConfig.consoleUrl === 'string' ? connectorConfig.consoleUrl.trim() : '';
  const schemaRegistryConfigured = typeof connectorConfig.schemaRegistryUrl === 'string' && connectorConfig.schemaRegistryUrl.trim().length > 0;

  const rawMode = metadata?.mode ?? (typeof connectorConfig.mode === 'string' ? connectorConfig.mode : '');
  const modeLabel = rawMode === 'cloud' ? 'Confluent Cloud' : rawMode === 'platform' ? 'Platform' : '';

  function selectConnector(id: string) {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setSelectedId(id);
    setMetadata(null);
    setError('');
    setCaseStatus('');
  }

  async function loadMetadata() {
    if (!selectedId || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setCaseStatus('');
    try {
      const res = await fetch(`/api/connectors/${encodeURIComponent(selectedId)}/confluent-metadata`, {
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error(data.error || 'Failed to load metadata.');
      if (data.connectorId !== undefined && data.connectorId !== selectedId) {
        throw new Error('The response belongs to a different Confluent connector.');
      }

      const partial = (data.partialErrors && typeof data.partialErrors === 'object'
        ? data.partialErrors
        : {}) as ConfluentMetadata['partialErrors'];

      setMetadata({
        connectorId: selectedId,
        mode: typeof data.mode === 'string' ? data.mode : undefined,
        readOnly: data.readOnly !== false,
        topics: normalizeTopics(data.topics),
        consumerGroups: Array.isArray(data.consumerGroups) ? (data.consumerGroups as ConsumerGroupItem[]) : [],
        schemas: Array.isArray(data.schemas) ? (data.schemas as SchemaSubjectItem[]) : [],
        partialErrors: {
          topics: typeof partial.topics === 'string' ? partial.topics : null,
          consumerGroups: typeof partial.consumerGroups === 'string' ? partial.consumerGroups : null,
          schemas: typeof partial.schemas === 'string' ? partial.schemas : null,
        },
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Failed to load metadata.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function saveSnapshotToCase() {
    if (!activeConnector || !metadata || busy || savingCase) return;
    setSavingCase(true);
    setCaseStatus('');
    try {
      let targetCaseId = selectedCaseId;
      if (!targetCaseId) {
        const createRes = await fetch('/api/cases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `Confluent Metadata: ${activeConnector.label}`,
            serviceName: activeConnector.label,
            environment: 'staging',
          }),
        });
        const created = (await createRes.json().catch(() => ({}))) as { case?: { id: string }; error?: string };
        if (!createRes.ok || !created.case?.id) {
          throw new Error(created.error || 'Failed to create Evidence Case.');
        }
        targetCaseId = created.case.id;
        setSelectedCaseId(targetCaseId);
        setCases((prev) => [{ id: targetCaseId, title: `Confluent Metadata: ${activeConnector.label}` }, ...prev]);
      }

      const snapshotSummary = [
        `Cluster: ${activeConnector.label} (${activeConnector.baseUrl})`,
        `Topics (${metadata.topics.length}): ${metadata.topics.map((t) => `${t.name}${t.partitionsCount !== undefined ? ` (${t.partitionsCount}p)` : ''}`).join(', ') || 'none'}`,
        `Consumer Groups (${metadata.consumerGroups.length}): ${metadata.consumerGroups.map((g) => `${g.groupId} [${g.state}] totalLag=${formatLag(g.totalLag)} maxLag=${formatLag(g.maxLag)}`).join('; ') || 'none'}`,
        `Schema Subjects (${metadata.schemas.length}): ${metadata.schemas.map((s) => `${s.subject}@v${s.latestVersion} (${s.schemaType || 'SCHEMA'})`).join(', ') || 'none'}`,
      ].join('\n');

      const res = await fetch(`/api/cases/${encodeURIComponent(targetCaseId)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'note',
          clusterLabel: activeConnector.label,
          namespace: 'confluent',
          pod: metadata.mode || 'kafka',
          source: activeConnector.baseUrl,
          sourceTime: new Date().toISOString(),
          content: snapshotSummary,
          metadata: {
            kind: 'confluent_metadata',
            connectorId: activeConnector.id,
            mode: metadata.mode,
            topicsCount: metadata.topics.length,
            consumerGroupsCount: metadata.consumerGroups.length,
            schemasCount: metadata.schemas.length,
            partialErrors: metadata.partialErrors,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to save snapshot to Evidence Case.');
      setCaseStatus(`Snapshot saved to Evidence Case ${targetCaseId}.`);
    } catch (err) {
      setCaseStatus(err instanceof Error ? err.message : 'Failed to save snapshot to Evidence Case.');
    } finally {
      setSavingCase(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-base font-semibold">Confluent Topics, Lag &amp; Schemas</h2>
          {modeLabel && <Badge tone="accent">{modeLabel}</Badge>}
          <Badge tone="neutral" iconName="trust">Read-Only</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {consoleUrl && (
            <Button
              size="sm"
              leadingIcon={<AppIcon name="arrow-up-right" size={14} />}
              onClick={() => void openExternalUrl(consoleUrl)}
            >
              Open Console
            </Button>
          )}
          <Button
            variant="primary"
            leadingIcon={<AppIcon name="reload" size={14} />}
            disabled={busy || savingCase || !selectedId}
            onClick={() => void loadMetadata()}
          >
            {busy ? 'Loading…' : 'Load Metadata'}
          </Button>
        </div>
      </div>

      <p role="note" className="flex items-center gap-1.5 text-xs text-[var(--ui-text-muted)]">
        <AppIcon name="trust" size={14} className="shrink-0" />
        <span>Metadata Only — message payloads are never consumed.</span>
      </p>

      {!connectors.length ? (
        <Card as="section" className="p-4">
          <EmptyState title="No Confluent connectors yet" description="Add a Confluent connector in Settings → Integrations first." />
        </Card>
      ) : (
        <Card as="section" className="p-4 space-y-4 text-xs">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-[16rem] max-w-sm flex-1">
              <Select value={selectedId} onChange={(e) => selectConnector(e.target.value)} disabled={savingCase} aria-label="Select Confluent cluster">
                {connectors.map((c) => (
                  <option key={c.id} value={c.id}>{c.label} ({c.baseUrl})</option>
                ))}
              </Select>
            </div>
            {metadata && (
              <div className="flex flex-wrap items-center gap-2">
                {cases.length > 0 && (
                  <div className="min-w-[13rem]">
                    <Select aria-label="Target Evidence Case" value={selectedCaseId} onChange={(e) => setSelectedCaseId(e.target.value)}>
                      {cases.map((c) => (
                        <option key={c.id} value={c.id}>{c.title}</option>
                      ))}
                    </Select>
                  </div>
                )}
                <Button
                  size="sm"
                  leadingIcon={<AppIcon name="folder" size={13} />}
                  disabled={busy || savingCase}
                  onClick={() => void saveSnapshotToCase()}
                >
                  {savingCase ? 'Saving…' : 'Save Metadata to Evidence Case'}
                </Button>
              </div>
            )}
          </div>

          {error && <p role="alert" className="text-[var(--ui-danger-fg)]">{error}</p>}
          {caseStatus && <p role="status" className="text-[var(--ui-text-muted)]">{caseStatus}</p>}

          {metadata && (
            <div className="space-y-3">
              <PanelTabs
                ariaLabel="Confluent metadata sections"
                size="sm"
                value={activeTab}
                onChange={setActiveTab}
                tabs={[
                  { id: 'topics', label: 'Topics', badge: <Badge className="ml-1">{metadata.topics.length}</Badge> },
                  { id: 'lag', label: 'Consumer Groups & Lag', badge: <Badge className="ml-1">{metadata.consumerGroups.length}</Badge> },
                  { id: 'schemas', label: 'Schema Registry', badge: <Badge className="ml-1">{metadata.schemas.length}</Badge> },
                ]}
              />

              {activeTab === 'topics' && (
                <div className="space-y-2">
                  {metadata.partialErrors.topics && (
                    <div role="status" className={PARTIAL_ERROR_CLASS}>
                      {metadata.partialErrors.topics}
                    </div>
                  )}
                  {metadata.topics.length === 0 ? (
                    <EmptyState title="No topics returned" description="No Kafka topics were returned for this cluster." />
                  ) : (
                    <ul className="divide-y divide-[var(--ui-border)] rounded-xl border border-[var(--ui-border)]">
                      {metadata.topics.map((topic) => (
                        <li key={topic.name} className="px-3 py-2 flex items-center justify-between gap-2">
                          <span className="font-mono font-medium">{topic.name}</span>
                          {topic.partitionsCount !== undefined && (
                            <Badge>{topic.partitionsCount} partitions</Badge>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {activeTab === 'lag' && (
                <div className="space-y-2">
                  {metadata.partialErrors.consumerGroups && (
                    <div role="status" className={PARTIAL_ERROR_CLASS}>
                      {metadata.partialErrors.consumerGroups}
                    </div>
                  )}
                  {metadata.consumerGroups.length === 0 ? (
                    <EmptyState title="No consumer group lag entries" description="No consumer group lag metrics were returned." />
                  ) : (
                    <div
                      role="region"
                      aria-label="Consumer group lag"
                      tabIndex={0}
                      className="overflow-x-auto rounded-xl border border-[var(--ui-border)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-ring)]"
                    >
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--ui-border)] bg-[var(--ui-surface-elevated)]">
                            <th className="px-3 py-2 font-semibold">Group ID</th>
                            <th className="px-3 py-2 font-semibold">State</th>
                            <th className="px-3 py-2 font-semibold">Total Lag</th>
                            <th className="px-3 py-2 font-semibold">Max Partition Lag</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--ui-border)]">
                          {metadata.consumerGroups.map((group) => (
                            <tr key={group.groupId}>
                              <td className="px-3 py-2 font-mono">{group.groupId}</td>
                              <td className="px-3 py-2">
                                <Badge tone={groupStateTone(group.state)}>{group.state}</Badge>
                              </td>
                              <td className="px-3 py-2">
                                <Badge tone={lagTone(group.totalLag)} dot>
                                  {lagLabel(group.totalLag)}
                                </Badge>
                              </td>
                              <td className="px-3 py-2 font-mono">{formatLag(group.maxLag)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'schemas' && (
                <div className="space-y-2">
                  {metadata.partialErrors.schemas && (
                    <div role="status" className={PARTIAL_ERROR_CLASS}>
                      {metadata.partialErrors.schemas}
                    </div>
                  )}
                  {metadata.schemas.length === 0 && !metadata.partialErrors.schemas ? (
                    <EmptyState
                      title="No Schema Registry subjects"
                      description={schemaRegistryConfigured ? 'Schema Registry returned zero subjects.' : undefined}
                      action={!schemaRegistryConfigured ? (
                        <Link className="underline" to="/settings?section=integrations">Configure Schema Registry in Settings</Link>
                      ) : undefined}
                    />
                  ) : metadata.schemas.length > 0 ? (
                    <div
                      role="region"
                      aria-label="Schema Registry subjects"
                      tabIndex={0}
                      className="overflow-x-auto rounded-xl border border-[var(--ui-border)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ui-ring)]"
                    >
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--ui-border)] bg-[var(--ui-surface-elevated)]">
                            <th className="px-3 py-2 font-semibold">Subject</th>
                            <th className="px-3 py-2 font-semibold">Latest Version</th>
                            <th className="px-3 py-2 font-semibold">Type</th>
                            <th className="px-3 py-2 font-semibold">Compatibility</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--ui-border)]">
                          {metadata.schemas.map((schema) => (
                            <tr key={schema.subject}>
                              <td className="px-3 py-2 font-mono">{schema.subject}</td>
                              <td className="px-3 py-2 font-mono">v{schema.latestVersion}</td>
                              <td className="px-3 py-2"><Badge>{schema.schemaType || 'AVRO'}</Badge></td>
                              <td className="px-3 py-2 font-mono">{schema.compatibility || 'DEFAULT'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
