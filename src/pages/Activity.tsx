'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import Select from '@/components/Select';
import { AppIcon, Badge, Button, Card, EmptyState, Skeleton, type BadgeTone, type McpIconName } from '@/components/ui';

interface OperationReceipt {
  id: string;
  case_id: string | null;
  actor: string;
  action_type: string;
  cluster_label: string;
  namespace_name: string;
  workload_name: string;
  workload_kind: string;
  environment: string;
  status: 'success' | 'denied' | 'timeout' | 'unknown';
  summary: string;
  post_check: string;
  created_at: string;
}

const STATUS_META: Record<OperationReceipt['status'], { label: string; icon: McpIconName; tone: BadgeTone }> = {
  success: { label: 'Success', icon: 'check-circle', tone: 'success' },
  denied: { label: 'Denied', icon: 'warning', tone: 'danger' },
  timeout: { label: 'Timeout', icon: 'clock', tone: 'warning' },
  unknown: { label: 'Unknown', icon: 'help', tone: 'neutral' },
};

export default function ActivityPage() {
  const [receipts, setReceipts] = useState<OperationReceipt[]>([]);
  const [selected, setSelected] = useState<OperationReceipt | null>(null);
  const [envFilter, setEnvFilter] = useState('');
  const [targetFilter, setTargetFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [params] = useSearchParams();
  const linkedId = params.get('id') || '';
  const [linkedMissing, setLinkedMissing] = useState(false);
  const handledId = useRef('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (envFilter) params.set('environment', envFilter);
      if (targetFilter) params.set('target', targetFilter);
      if (statusFilter) params.set('status', statusFilter);
      const res = await fetch(`/api/activity?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setReceipts(data.receipts || []);
      }
    } finally {
      setLoading(false);
    }
  }, [envFilter, targetFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  // Deep link /activity?id=: select from the list, else fetch the one receipt.
  useEffect(() => {
    if (!linkedId || loading || handledId.current === linkedId) return;
    const inList = receipts.find((r) => r.id === linkedId);
    if (inList) {
      handledId.current = linkedId;
      setLinkedMissing(false);
      setSelected(inList);
      document.getElementById(`receipt-${linkedId}`)?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const abort = new AbortController();
    void fetch(`/api/activity?id=${encodeURIComponent(linkedId)}`, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const found = (data?.receipts as OperationReceipt[] | undefined)?.[0];
        handledId.current = linkedId;
        setLinkedMissing(!found);
        setSelected(found ?? null);
      })
      .catch(() => {
        if (!abort.signal.aborted) setLinkedMissing(true);
      });
    return () => abort.abort();
  }, [linkedId, loading, receipts]);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Operation Receipts</h2>
          <p className="text-xs text-[var(--ui-text-muted)]">Sanitized Operation Receipt log for non-production operational actions.</p>
        </div>
        <Button variant="ghost" leadingIcon={<AppIcon name="reload" size={14} />} onClick={() => void load()}>
          Refresh
        </Button>
      </div>

      <Card as="section" className="flex flex-wrap items-center gap-2 p-3">
        <input
          className="ui-field flex-1 min-w-[180px] text-xs"
          value={targetFilter}
          onChange={(e) => setTargetFilter(e.target.value)}
          placeholder="Filter target workload / namespace…"
          aria-label="Filter target"
        />
        <input
          className="ui-field w-40 text-xs"
          value={envFilter}
          onChange={(e) => setEnvFilter(e.target.value)}
          placeholder="Environment"
          aria-label="Filter environment"
        />
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter status">
          <option value="">All statuses</option>
          <option value="success">Success</option>
          <option value="denied">Denied</option>
          <option value="timeout">Timeout</option>
          <option value="unknown">Unknown</option>
        </Select>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1fr,340px]">
        <Card as="section" className="p-3 space-y-2">
          {loading ? (
            <Skeleton variant="grid" rows={4} cols={2} label="Loading history…" />
          ) : !receipts.length ? (
            <EmptyState
              icon={<AppIcon name="activity" size={18} />}
              title="No Operation Receipts yet"
              description="Non-production actions executed from Investigate will appear here in sanitized form."
            />
          ) : (
            <ul className="space-y-2">
              {receipts.map((r) => {
                const meta = STATUS_META[r.status] || STATUS_META.unknown;
                return (
                  <li key={r.id} id={`receipt-${r.id}`}>
                    <button
                      type="button"
                      data-selected={selected?.id === r.id ? 'true' : undefined}
                      onClick={() => setSelected(r)}
                      className={`w-full text-left rounded-xl border p-3 text-xs transition ${
                        selected?.id === r.id
                          ? 'bg-[var(--ui-hover)] border-[var(--ui-border-strong)]'
                          : 'border-transparent bg-transparent hover:bg-[var(--ui-hover)] hover:border-[var(--ui-border)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          {r.action_type} · {r.namespace_name}/{r.workload_name}
                        </span>
                        <Badge tone={meta.tone} icon={<AppIcon name={meta.icon} size={12} />}>
                          {meta.label}
                        </Badge>
                      </div>
                      <div className="text-[var(--ui-text-muted)] mt-1">
                        Env: {r.environment} · Actor: {r.actor} · {r.created_at}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card as="aside" className="p-4 text-xs space-y-2">
          <h3 className="text-sm font-semibold">Receipt Details</h3>
          {!selected ? (
            <p className="text-[var(--ui-text-muted)]">
              {linkedId && linkedMissing ? 'Receipt not found.' : 'Select a receipt to view sanitized details.'}
            </p>
          ) : (
            <>
              <div><strong>Status:</strong> {STATUS_META[selected.status]?.label || selected.status}</div>
              <div><strong>Actor:</strong> {selected.actor}</div>
              <div><strong>Target:</strong> {selected.cluster_label || 'default'} / {selected.namespace_name} / {selected.workload_kind} {selected.workload_name}</div>
              <div><strong>Environment:</strong> {selected.environment}</div>
              <div><strong>Timestamp:</strong> {selected.created_at}</div>
              <div className="pt-1"><strong>Summary:</strong><p className="mt-0.5 text-[var(--ui-text-muted)]">{selected.summary}</p></div>
              <div><strong>Post-action Check:</strong><p className="mt-0.5 text-[var(--ui-text-muted)]">{selected.post_check}</p></div>
              {selected.case_id && (
                <div className="pt-2">
                  <Link to={`/investigate?caseId=${encodeURIComponent(selected.case_id)}`} className="ui-button inline-flex">
                    Back to Case
                  </Link>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
