'use client';
import { useEffect, useMemo, useState } from 'react';
import Dialog from '@/components/Dialog';
import MarkdownOutput from '@/components/MarkdownOutput';
import Select from '@/components/Select';
import { AppIcon, Badge, Button } from '@/components/ui';
import type { LibraryMcpServer, LibraryMcpTool } from '@/lib/library';

interface SchemaProperty {
  type?: string;
  description?: string;
  enum?: readonly unknown[];
  default?: unknown;
}

interface McpCallResult {
  tool: string;
  isError: boolean;
  output: string;
  structuredContent?: unknown;
  truncated?: boolean;
}

interface CaseOption {
  id: string;
  title: string;
  service_name?: string;
  environment?: string;
}

const REPROBE_HINT = 'Re-probe server tools in Integrations if the tool list changed.';

function extractSchemaFields(inputSchema?: Record<string, unknown>): {
  properties: Record<string, SchemaProperty>;
  required: Set<string>;
} {
  if (!inputSchema || typeof inputSchema !== 'object') {
    return { properties: {}, required: new Set() };
  }
  const rawProps = inputSchema.properties;
  const properties: Record<string, SchemaProperty> = {};
  if (rawProps && typeof rawProps === 'object' && !Array.isArray(rawProps)) {
    for (const [key, val] of Object.entries(rawProps as Record<string, unknown>)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        properties[key] = val as SchemaProperty;
      }
    }
  }
  const req = Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((item): item is string => typeof item === 'string')
    : [];
  return { properties, required: new Set(req) };
}

function buildInitialArgs(properties: Record<string, SchemaProperty>): Record<string, unknown> {
  const initial: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(properties)) {
    if (prop.default !== undefined) {
      initial[key] = prop.default;
    } else if (prop.type === 'boolean') {
      initial[key] = false;
    }
  }
  return initial;
}

/**
 * Human-in-the-loop (HITL) read-only MCP tool runner modal (MCP 2025-11-25).
 * Never triggers POST /api/mcp/{id}/call until the user explicitly confirms.
 */
export default function McpToolRunnerModal({
  server,
  tool,
  onClose,
}: {
  server: LibraryMcpServer;
  tool: LibraryMcpTool;
  onClose: () => void;
}) {
  const { properties, required } = useMemo(() => extractSchemaFields(tool.inputSchema), [tool.inputSchema]);
  const propertyEntries = useMemo(() => Object.entries(properties), [properties]);

  const [jsonText, setJsonText] = useState(() => JSON.stringify(buildInitialArgs(properties), null, 2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<McpCallResult | null>(null);
  const [copied, setCopied] = useState(false);

  const [cases, setCases] = useState<CaseOption[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState('');
  const [savingCase, setSavingCase] = useState(false);
  const [caseStatus, setCaseStatus] = useState('');

  useEffect(() => {
    setJsonText(JSON.stringify(buildInitialArgs(properties), null, 2));
    setError('');
    setResult(null);
    setCaseStatus('');
  }, [properties, server.id, tool.name]);

  useEffect(() => {
    if (!result) return;
    const abort = new AbortController();
    fetch('/api/cases', { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (abort.signal.aborted || !data) return;
        const list = (Array.isArray(data.cases) ? data.cases : []) as CaseOption[];
        setCases(list);
        if (list.length > 0) {
          setSelectedCaseId((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0].id));
        }
      })
      .catch(() => {});
    return () => abort.abort();
  }, [result]);

  const parsedJson = useMemo((): { value: Record<string, unknown> | null; error: string } => {
    const trimmed = jsonText.trim();
    if (!trimmed) return { value: {}, error: '' };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { value: null, error: 'Arguments must be a JSON object.' };
      }
      return { value: parsed as Record<string, unknown>, error: '' };
    } catch {
      return { value: null, error: 'Invalid JSON syntax in arguments.' };
    }
  }, [jsonText]);

  const serverDisabled = server.enabled === false;
  const canSubmit = !busy && !serverDisabled && tool.readOnly === true && parsedJson.value !== null && !parsedJson.error;

  function updateFieldValue(field: string, nextVal: unknown) {
    const base = parsedJson.value ? { ...parsedJson.value } : {};
    if (nextVal === '' || nextVal === undefined) {
      delete base[field];
    } else {
      base[field] = nextVal;
    }
    setJsonText(JSON.stringify(base, null, 2));
  }

  async function executeToolCall() {
    if (!canSubmit || !parsedJson.value) return;
    setBusy(true);
    setError('');
    setCaseStatus('');
    try {
      const res = await fetch(`/api/mcp/${encodeURIComponent(server.id)}/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: tool.name,
          arguments: parsedJson.value,
          confirmed: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<McpCallResult> & { error?: string; detail?: string };
      if (!res.ok) {
        const msg = data.error || data.detail || `MCP call failed (HTTP ${res.status}).`;
        if (res.status === 428 || res.status === 412) {
          throw new Error(`${res.status} Precondition Required: ${msg} Review parameters and confirm again. ${REPROBE_HINT}`);
        }
        if (res.status === 400) throw new Error(`${msg} ${REPROBE_HINT}`);
        throw new Error(msg);
      }
      setResult({
        tool: data.tool || tool.name,
        isError: Boolean(data.isError),
        output: typeof data.output === 'string' ? data.output : JSON.stringify(data.structuredContent ?? '', null, 2),
        structuredContent: data.structuredContent ?? null,
        truncated: Boolean(data.truncated),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MCP tool execution failed.');
    } finally {
      setBusy(false);
    }
  }

  async function copyOutput() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.output);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCaseStatus('Clipboard unavailable.');
    }
  }

  async function saveToEvidenceCase() {
    if (!result) return;
    setSavingCase(true);
    setCaseStatus('');
    try {
      let targetCaseId = selectedCaseId;
      if (!targetCaseId) {
        const createRes = await fetch('/api/cases', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `MCP ${server.label}: ${tool.name}`,
            serviceName: server.label,
            environment: 'staging',
          }),
        });
        const created = (await createRes.json().catch(() => ({}))) as { case?: { id: string }; error?: string };
        if (!createRes.ok || !created.case?.id) {
          throw new Error(created.error || 'Failed to create Evidence Case.');
        }
        targetCaseId = created.case.id;
        setSelectedCaseId(targetCaseId);
      }

      const evRes = await fetch(`/api/cases/${encodeURIComponent(targetCaseId)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'note',
          clusterLabel: server.label,
          namespace: 'mcp',
          pod: tool.name,
          source: server.target,
          sourceTime: new Date().toISOString(),
          content: result.output,
          metadata: {
            kind: 'mcp_tool_call',
            serverId: server.id,
            tool: tool.name,
            arguments: parsedJson.value ?? {},
            isError: result.isError,
            truncated: result.truncated,
          },
        }),
      });
      const evData = (await evRes.json().catch(() => ({}))) as { error?: string };
      if (!evRes.ok) {
        throw new Error(evData.error || 'Failed to save MCP output to Evidence Case.');
      }
      setCaseStatus(`Saved output to Evidence Case ${targetCaseId}.`);
    } catch (err) {
      setCaseStatus(err instanceof Error ? err.message : 'Failed to save to Evidence Case.');
    } finally {
      setSavingCase(false);
    }
  }

  return (
    <Dialog title="Run MCP Tool (Read-Only)" onClose={onClose} className="max-w-2xl">
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-[var(--ui-border)] bg-[var(--ui-surface-elevated)] p-3 space-y-1.5">
          <Badge tone="accent" iconName="trust">Read-Only MCP Call</Badge>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-[var(--ui-text-muted)]">Server</dt>
            <dd className="font-semibold">{server.label}</dd>
            <dt className="text-[var(--ui-text-muted)]">Origin</dt>
            <dd className="flex flex-wrap items-center gap-2">
              <span className="font-mono break-all">{server.target}</span>
              <Badge>{server.transport}</Badge>
            </dd>
            <dt className="text-[var(--ui-text-muted)]">Tool</dt>
            <dd className="font-mono">{tool.name}</dd>
          </dl>
          {tool.description && <p className="text-[var(--ui-text-secondary)]">{tool.description}</p>}
        </div>

        <p role="note" className="flex items-start gap-1.5 rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-3">
          <AppIcon name="warning" size={14} className="mt-0.5 shrink-0" />
          <span>The server declares this tool read-only. Confirm that you trust the server and its credentials grant only read access. Text output is capped at 24k characters and redacted.</span>
        </p>

        {serverDisabled && (
          <div role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-3">
            This MCP server is currently disabled. Enable it before running tools.
          </div>
        )}

        {propertyEntries.length > 0 && (
          <div className="space-y-2 rounded-xl border border-[var(--ui-border)] p-3">
            <div className="font-semibold">Tool Parameters (JSON Schema)</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {propertyEntries.map(([field, prop]) => {
                const currentVal = parsedJson.value?.[field];
                const isReq = required.has(field);
                if (Array.isArray(prop.enum) && prop.enum.length > 0) {
                  return (
                    <label key={field} className="block space-y-1">
                      <span>{field}{isReq ? ' *' : ''}</span>
                      <Select
                        aria-label={`Argument ${field}`}
                        value={currentVal === undefined ? '' : String(currentVal)}
                        onChange={(e) => updateFieldValue(field, e.target.value)}
                      >
                        <option value="">Select…</option>
                        {prop.enum.map((opt) => (
                          <option key={String(opt)} value={String(opt)}>{String(opt)}</option>
                        ))}
                      </Select>
                      {prop.description && <span className="block text-[11px] text-[var(--ui-text-muted)]">{prop.description}</span>}
                    </label>
                  );
                }
                if (prop.type === 'boolean') {
                  return (
                    <label key={field} className="flex items-center gap-2 pt-2">
                      <input
                        type="checkbox"
                        className="ui-checkbox ui-checkbox-sm"
                        aria-label={`Argument ${field}`}
                        checked={Boolean(currentVal)}
                        onChange={(e) => updateFieldValue(field, e.target.checked)}
                      />
                      <span>{field}{isReq ? ' *' : ''}</span>
                    </label>
                  );
                }
                return (
                  <label key={field} className="block space-y-1">
                    <span>{field}{isReq ? ' *' : ''}</span>
                    <input
                      type={prop.type === 'number' || prop.type === 'integer' ? 'number' : 'text'}
                      aria-label={`Argument ${field}`}
                      className="ui-field ui-field-sm w-full font-mono"
                      value={currentVal === undefined ? '' : String(currentVal)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (prop.type === 'number' || prop.type === 'integer') {
                          updateFieldValue(field, raw === '' ? '' : Number(raw));
                        } else {
                          updateFieldValue(field, raw);
                        }
                      }}
                    />
                    {prop.description && <span className="block text-[11px] text-[var(--ui-text-muted)]">{prop.description}</span>}
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <label className="block space-y-1">
          <span className="font-semibold">Arguments JSON Preview &amp; Editor</span>
          <textarea
            aria-label="MCP tool arguments JSON"
            className="ui-field ui-textarea w-full font-mono text-xs"
            rows={4}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
          />
        </label>

        {parsedJson.error && (
          <p role="alert" className="text-[var(--ui-danger-fg)]">{parsedJson.error}</p>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--ui-danger)_40%,transparent)] bg-[var(--ui-danger-soft)] text-[var(--ui-danger-fg)] p-3">
            {error}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            leadingIcon={<AppIcon name="play" size={14} />}
            disabled={!canSubmit}
            onClick={() => void executeToolCall()}
          >
            {busy ? 'Executing…' : 'Confirm & Execute (Read-Only)'}
          </Button>
        </div>

        <div aria-live="polite" aria-busy={busy} role="status" className="sr-only">
          {busy ? 'Executing tool…' : result ? (result.isError ? 'Tool returned an error.' : 'Tool call completed.') : ''}
        </div>

        {result && (
          <div aria-busy={busy} className="border-t border-[var(--ui-border)] pt-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">Redacted Output</span>
                {result.isError && <Badge tone="danger" iconName="warning">Tool Returned Error (isError)</Badge>}
                {result.truncated && <Badge tone="warning" iconName="warning">Output truncated at 24k chars</Badge>}
                {!result.isError && <Badge tone="success" dot>Completed · Read-Only</Badge>}
              </div>
              <Button size="sm" leadingIcon={<AppIcon name="copy" size={13} />} onClick={() => void copyOutput()}>
                {copied ? 'Copied' : 'Copy Output'}
              </Button>
            </div>

            <div className="max-h-64 overflow-y-auto rounded-xl border border-[var(--ui-border)] bg-[var(--ui-surface-elevated)] p-3">
              <MarkdownOutput content={result.output || '_Empty tool response._'} downloadable={false} />
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--ui-border)] p-2.5">
              {cases.length > 0 && (
                <div className="min-w-[14rem] flex-1">
                  <Select
                    aria-label="Target Evidence Case"
                    value={selectedCaseId}
                    onChange={(e) => setSelectedCaseId(e.target.value)}
                  >
                    {cases.map((c) => (
                      <option key={c.id} value={c.id}>{c.title}</option>
                    ))}
                  </Select>
                </div>
              )}
              <Button
                type="button"
                size="sm"
                leadingIcon={<AppIcon name="folder" size={13} />}
                disabled={savingCase}
                onClick={() => void saveToEvidenceCase()}
              >
                {savingCase ? 'Saving…' : 'Save to Evidence Case'}
              </Button>
            </div>
            {caseStatus && <p role="status" className="text-[var(--ui-text-muted)]">{caseStatus}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}
