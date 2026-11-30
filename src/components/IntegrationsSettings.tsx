'use client';
import { useCallback, useEffect, useState } from 'react';
import Select from '@/components/Select';
import { AppIcon, Checkbox } from '@/components/ui';

type ConnectorKind = 'bamboo' | 'sonarqube' | 'jira' | 'bitbucket' | 'ghes' | 'checkmarx' | 'confluent';
type CheckmarxEdition = 'cxone' | 'cxsast' | 'sca';
type CheckmarxAuthFlow = 'bearer' | 'oauth_client';
type ConfluentMode = 'cloud' | 'platform';
type ConfluentAuthType = 'basic' | 'bearer';

interface Connector {
  id: string;
  kind: ConnectorKind;
  label: string;
  baseUrl: string;
  authType?: string;
  configJson?: Record<string, unknown> | string | null;
  enabled: boolean;
  hasToken: boolean;
  hasCa: boolean;
  lastStatus: string;
  lastVersion: string;
}

function parseConfigJson(raw: Connector['configJson']): Record<string, unknown> {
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

interface McpServer {
  id: string;
  label: string;
  transport: 'stdio' | 'http';
  target: string;
  lastStatus: string;
  tools: { name: string; description?: string }[];
}

export default function IntegrationsSettings({ initialKind = 'bamboo', kinds, onlyMcp = false }: { initialKind?: ConnectorKind; kinds?: readonly ConnectorKind[]; onlyMcp?: boolean }) {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [kind, setKind] = useState<ConnectorKind>(kinds?.[0] ?? initialKind);
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [token, setToken] = useState('');
  const scm = kind === 'ghes' || kind === 'bitbucket';
  const [insecureTls, setInsecureTls] = useState(false);
  const [editing, setEditing] = useState<Connector | null>(null);
  const [caPem, setCaPem] = useState('');
  const [removeCa, setRemoveCa] = useState(false);

  // Checkmarx configuration fields (FE-TECH-03)
  const [cxEdition, setCxEdition] = useState<CheckmarxEdition>('cxone');
  const [cxAuthFlow, setCxAuthFlow] = useState<CheckmarxAuthFlow>('bearer');
  const [cxProjectId, setCxProjectId] = useState('');
  const [cxIamTokenUrl, setCxIamTokenUrl] = useState('');

  // Confluent configuration fields (FE-TECH-02)
  const [cfMode, setCfMode] = useState<ConfluentMode>('cloud');
  const [cfAuthType, setCfAuthType] = useState<ConfluentAuthType>('basic');
  const [cfClusterId, setCfClusterId] = useState('');
  const [cfSchemaRegistryUrl, setCfSchemaRegistryUrl] = useState('');
  const [cfConsoleUrl, setCfConsoleUrl] = useState('');

  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [mcpLabel, setMcpLabel] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'http'>('http');
  const [mcpTarget, setMcpTarget] = useState('');
  const [mcpToken, setMcpToken] = useState('');
  const [mcpCaPem, setMcpCaPem] = useState('');
  const [mcpInsecureTls, setMcpInsecureTls] = useState(false);

  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [cRes, mRes] = await Promise.all([!onlyMcp ? fetch('/api/connectors') : null, (!kinds || onlyMcp) ? fetch('/api/mcp') : null]);
    if (cRes?.ok) {
      const data = await cRes.json();
      setConnectors(data.connectors || []);
    }
    if (mRes?.ok) {
      const data = await mRes.json();
      setMcpServers(data.servers || []);
    }
  }, [kinds, onlyMcp]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveConnector(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      let authType: string | undefined;
      let configJson: Record<string, unknown> | undefined;
      if (kind === 'checkmarx') {
        authType = 'bearer';
        configJson = {
          edition: cxEdition,
          authFlow: cxAuthFlow,
          ...(cxProjectId.trim() ? { projectId: cxProjectId.trim() } : {}),
          ...(cxAuthFlow === 'oauth_client' && cxIamTokenUrl.trim()
            ? { iamTokenUrl: cxIamTokenUrl.trim() }
            : {}),
        };
      } else if (kind === 'confluent') {
        authType = cfAuthType;
        configJson = {
          mode: cfMode,
          ...(cfClusterId.trim() ? { clusterId: cfClusterId.trim() } : {}),
          ...(cfSchemaRegistryUrl.trim() ? { schemaRegistryUrl: cfSchemaRegistryUrl.trim() } : {}),
          ...(cfConsoleUrl.trim() ? { consoleUrl: cfConsoleUrl.trim() } : {}),
        };
      }

      const res = await fetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editing?.id,
          kind,
          label,
          baseUrl,
          token,
          insecureTls,
          ...(authType ? { authType } : {}),
          ...(configJson ? { configJson } : {}),
          caPem: removeCa || caPem.trim() ? (removeCa ? '' : caPem) : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save connector.');
      resetConnector();
      setMessage('Connector saved encrypted.');
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to save connector.');
    } finally {
      setBusy(false);
    }
  }

  function resetConnector() {
    setEditing(null);
    setLabel('');
    setBaseUrl('');
    setToken('');
    setCaPem('');
    setRemoveCa(false);
    setCxEdition('cxone');
    setCxAuthFlow('bearer');
    setCxProjectId('');
    setCxIamTokenUrl('');
    setCfMode('cloud');
    setCfAuthType('basic');
    setCfClusterId('');
    setCfSchemaRegistryUrl('');
    setCfConsoleUrl('');
  }

  function editScm(connector: Connector) {
    resetConnector();
    setKind(connector.kind);
    setEditing(connector);
    setLabel(connector.label);
    setBaseUrl(connector.baseUrl);
    const cfg = parseConfigJson(connector.configJson);
    if (connector.kind === 'checkmarx') {
      const edition = cfg.edition;
      if (edition === 'cxone' || edition === 'cxsast' || edition === 'sca') setCxEdition(edition);
      const authFlow = cfg.authFlow;
      if (authFlow === 'bearer' || authFlow === 'oauth_client') setCxAuthFlow(authFlow);
      if (typeof cfg.projectId === 'string') setCxProjectId(cfg.projectId);
      if (typeof cfg.iamTokenUrl === 'string') setCxIamTokenUrl(cfg.iamTokenUrl);
    } else if (connector.kind === 'confluent') {
      const mode = cfg.mode;
      if (mode === 'cloud' || mode === 'platform') setCfMode(mode);
      if (connector.authType === 'bearer' || connector.authType === 'basic') setCfAuthType(connector.authType);
      if (typeof cfg.clusterId === 'string') setCfClusterId(cfg.clusterId);
      if (typeof cfg.schemaRegistryUrl === 'string') setCfSchemaRegistryUrl(cfg.schemaRegistryUrl);
      if (typeof cfg.consoleUrl === 'string') setCfConsoleUrl(cfg.consoleUrl);
    }
    document.getElementById('enterprise-connector-form')?.scrollIntoView({ block: 'nearest' });
    document.getElementById('enterprise-connector-label')?.focus({ preventScroll: true });
  }

  async function testConn(id: string) {
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(`/api/connectors/${encodeURIComponent(id)}/test`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Connection test failed.');
      setMessage(`${data.message}${data.version ? ` (v${data.version})` : ''}`);
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  }

  async function toggle(conn: Connector) {
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/connectors/${encodeURIComponent(conn.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !conn.enabled }),
      });
      if (!response.ok) throw new Error((await response.json()).error || 'Failed to update connector status.');
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to update connector status.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/connectors/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveMcp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: mcpLabel,
          transport: mcpTransport,
          target: mcpTarget,
          token: mcpToken,
          caPem: mcpCaPem.trim() || undefined,
          insecureTls: mcpInsecureTls,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save MCP server.');
      setMcpLabel('');
      setMcpTarget('');
      setMcpToken('');
      setMcpCaPem('');
      setMcpInsecureTls(false);
      setMessage('Read-only MCP server saved.');
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to save MCP server.');
    } finally {
      setBusy(false);
    }
  }

  async function probeMcp(id: string) {
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(`/api/mcp/${encodeURIComponent(id)}/probe`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'MCP probe failed.');
      setMessage(`MCP ${data.status} (${(data.tools || []).length} tools)`);
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'MCP probe failed.');
    } finally {
      setBusy(false);
    }
  }

  async function removeMcp(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/mcp/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await load();
      window.dispatchEvent(new Event("library-apps-changed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5 text-xs">
      {!onlyMcp && <form id="enterprise-connector-form" onSubmit={(e) => void saveConnector(e)} className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2.5">
        <div className="font-semibold">
          {editing
            ? `Edit ${kind === 'ghes' ? 'GitHub Enterprise' : kind === 'bitbucket' ? 'Bitbucket Data Center' : kind === 'checkmarx' ? 'Checkmarx / SCA' : kind === 'confluent' ? 'Confluent Metadata' : kind} profile`
            : 'Enterprise Connectors (Encrypted Local Tokens)'}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            Type
            <Select value={kind} disabled={!!editing} onChange={(e) => setKind(e.target.value as ConnectorKind)} aria-label="Connector type">
              {(!kinds || kinds.includes("bamboo")) && <option value="bamboo">Bamboo Data Center</option>}
              {(!kinds || kinds.includes("sonarqube")) && <option value="sonarqube">SonarQube Server</option>}
              {(!kinds || kinds.includes("jira")) && <option value="jira">Jira Data Center</option>}
              {(!kinds || kinds.includes("bitbucket")) && <option value="bitbucket">Bitbucket Data Center</option>}
              {(!kinds || kinds.includes("ghes")) && <option value="ghes">GitHub Enterprise Server</option>}
              {(!kinds || kinds.includes("checkmarx")) && <option value="checkmarx">Checkmarx / SCA</option>}
              {(!kinds || kinds.includes("confluent")) && <option value="confluent">Confluent Metadata</option>}
            </Select>
          </label>
          <label className="block">
            Label
            <input id="enterprise-connector-label" className="ui-field w-full mt-1" required value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === 'ghes' ? 'GitHub Enterprise' : kind === 'bitbucket' ? 'Bitbucket Data Center' : 'Bamboo Pilot'} />
          </label>
        </div>
        <label className="block">
          Base URL
          <input className="ui-field w-full mt-1 font-mono" required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={kind === 'bitbucket' ? 'https://git.internal/bitbucket' : 'https://host.internal'} />
        </label>
        <label className="block">
          {kind === 'bitbucket'
            ? 'Personal HTTP access token (PAT)'
            : kind === 'checkmarx' && cxAuthFlow === 'oauth_client'
              ? 'OAuth Client Credentials (client_id:client_secret)'
              : kind === 'confluent' && cfAuthType === 'basic'
                ? 'API Key : Secret (key:secret)'
                : 'Access Token'}
          <input className="ui-field w-full mt-1 font-mono" type="password" autoComplete="new-password" required={!editing || editing.baseUrl !== baseUrl.trim()} value={token} onChange={(e) => setToken(e.target.value)} placeholder={editing ? 'Leave blank to keep token' : undefined} />
        </label>
        {kind === 'checkmarx' && (
          <div className="rounded-lg border border-[var(--ui-border)] p-2.5 space-y-2">
            <div className="font-semibold">Checkmarx Configuration</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                Checkmarx Edition
                <Select value={cxEdition} onChange={(e) => setCxEdition(e.target.value as CheckmarxEdition)} aria-label="Checkmarx Edition">
                  <option value="cxone">Checkmarx One</option>
                  <option value="cxsast">CxSAST Self-Managed</option>
                  <option value="sca">SCA Standalone</option>
                </Select>
              </label>
              <label className="block">
                Auth Flow
                <Select value={cxAuthFlow} onChange={(e) => setCxAuthFlow(e.target.value as CheckmarxAuthFlow)} aria-label="Checkmarx Auth Flow">
                  <option value="bearer">Bearer / PAT</option>
                  <option value="oauth_client">OAuth Client</option>
                </Select>
              </label>
            </div>
            <label className="block">
              Project ID (optional)
              <input className="ui-field w-full mt-1 font-mono" value={cxProjectId} onChange={(e) => setCxProjectId(e.target.value)} placeholder="optional-project-uuid" />
            </label>
            {cxAuthFlow === 'oauth_client' && (
              <label className="block">
                IAM Token URL
                <input
                  className="ui-field w-full mt-1 font-mono"
                  value={cxIamTokenUrl}
                  onChange={(e) => setCxIamTokenUrl(e.target.value)}
                  placeholder="https://sng.iam.checkmarx.net/auth/realms/<tenant>/protocol/openid-connect/token"
                />
              </label>
            )}
          </div>
        )}
        {kind === 'confluent' && (
          <div className="rounded-lg border border-[var(--ui-border)] p-2.5 space-y-2">
            <div className="font-semibold">Confluent Cluster &amp; Schema Registry</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                Cluster Mode
                <Select value={cfMode} onChange={(e) => setCfMode(e.target.value as ConfluentMode)} aria-label="Confluent Cluster Mode">
                  <option value="cloud">Confluent Cloud</option>
                  <option value="platform">Self-Managed Platform</option>
                </Select>
              </label>
              <label className="block">
                Auth Type
                <Select value={cfAuthType} onChange={(e) => setCfAuthType(e.target.value as ConfluentAuthType)} aria-label="Confluent Auth Type">
                  <option value="basic">Basic (API Key : Secret)</option>
                  <option value="bearer">Bearer Token</option>
                </Select>
              </label>
            </div>
            <label className="block">
              Cluster ID (optional)
              <input className="ui-field w-full mt-1 font-mono" value={cfClusterId} onChange={(e) => setCfClusterId(e.target.value)} placeholder="lkc-12345" />
            </label>
            <label className="block">
              Schema Registry URL (optional)
              <input className="ui-field w-full mt-1 font-mono" value={cfSchemaRegistryUrl} onChange={(e) => setCfSchemaRegistryUrl(e.target.value)} placeholder="https://psrc-xxxx.ap-southeast-1.aws.confluent.cloud" />
            </label>
            <label className="block">
              Control Center URL (optional)
              <input className="ui-field w-full mt-1 font-mono" value={cfConsoleUrl} onChange={(e) => setCfConsoleUrl(e.target.value)} placeholder="https://confluent.cloud/environments/..." />
            </label>
          </div>
        )}
        {scm && (
          <p className="text-[var(--ui-text-muted)]">{kind === 'bitbucket' ? 'Use the Bitbucket HTTPS base URL (including install path) and a personal PAT with Repository read permission. Enable one Bitbucket profile for Code Review.' : 'Use an HTTPS origin and token with read permission for Pull requests, Checks, and Commit statuses on reviewed repositories.'}</p>
        )}
        <label className="block">Enterprise CA (PEM, optional)
          <textarea className="ui-field ui-textarea w-full mt-1 font-mono" rows={3} maxLength={32768} value={caPem} disabled={removeCa}
            placeholder={editing?.hasCa ? 'Leave blank to keep CA' : '-----BEGIN CERTIFICATE-----'}
            onChange={(event) => setCaPem(event.target.value)} />
        </label>
        {editing?.hasCa && <Checkbox size="sm" checked={removeCa} onCheckedChange={setRemoveCa} label="Remove custom CA" />}
        {!scm && <Checkbox size="sm" checked={insecureTls} onCheckedChange={setInsecureTls} label="Allow lab/internal TLS certificates" />}
        {!scm && insecureTls && (
          <p role="note" className="rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] px-3 py-2 flex items-center gap-2">
            <AppIcon name="warning" size={14} className="flex-none" />
            <span>TLS verification bypassed: use only in isolated non-production networks; prefer Enterprise CA (PEM) above.</span>
          </p>
        )}
        <div className="flex gap-2">
          <button type="submit" className="ui-button" disabled={busy}>{editing ? 'Save Changes' : 'Save Connector'}</button>
          {editing && <button type="button" className="ui-button" onClick={resetConnector}>Cancel</button>}
        </div>
      </form>}

      {message && <p role="status" className="text-[var(--ui-text-muted)]">{message}</p>}

      <div className="space-y-2">
        {connectors.filter(c => !kinds || kinds.includes(c.kind)).map((c) => (
          <div key={c.id} className="rounded-xl border border-[var(--ui-border)] p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold flex items-center gap-1.5">
                <AppIcon name="connectors" size={13} />
                <span>{c.label}</span>
                <span className="text-[var(--ui-text-muted)]">({c.kind})</span>
                {c.lastStatus === 'ok' && <AppIcon name="check-circle" size={13} className="text-[var(--ui-success-fg)]" />}
                {(c.lastStatus === 'error' || c.lastStatus === 'denied') && <AppIcon name="stop-circle" size={13} className="text-[var(--ui-danger-fg)]" />}
              </div>
              <div className="font-mono text-[var(--ui-text-muted)] mt-0.5">{c.baseUrl}</div>
              <div className="text-[var(--ui-text-muted)] mt-0.5">
                {c.enabled ? 'Enabled' : 'Disabled'} · {c.lastStatus}{c.lastVersion ? ` · v${c.lastVersion}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button type="button" className="ui-button" disabled={busy} onClick={() => editScm(c)}>Edit</button>
              <button type="button" className="ui-button" disabled={busy || !c.enabled} onClick={() => void testConn(c.id)}>Test</button>
              <button type="button" className="icon-action" disabled={busy} aria-label={c.enabled ? 'Disable connector' : 'Enable connector'} onClick={() => void toggle(c)}>
                <AppIcon name="activity" size={14} />
              </button>
              <button type="button" className="icon-action" disabled={busy} aria-label="Delete connector" onClick={() => void remove(c.id)}>
                <AppIcon name="trash" size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {(!kinds || onlyMcp) && <form onSubmit={(e) => void saveMcp(e)} className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2.5">
        <div className="font-semibold">Read-Only MCP Server (Internal Extensions)</div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            Label
            <input className="ui-field w-full mt-1" required value={mcpLabel} onChange={(e) => setMcpLabel(e.target.value)} placeholder="SAC Internal MCP" />
          </label>
          <label className="block">
            Transport
            <Select value={mcpTransport} onChange={(e) => setMcpTransport(e.target.value as 'http')} aria-label="MCP Transport">
              <option value="http">Streamable HTTP</option>
            </Select>
          </label>
        </div>
        <label className="block">
          Endpoint URL
          <input className="ui-field w-full mt-1 font-mono" required value={mcpTarget} onChange={(e) => setMcpTarget(e.target.value)} placeholder="https://mcp.internal/rpc" />
        </label>
        <label className="block">
          Bearer Token (Optional)
          <input className="ui-field w-full mt-1 font-mono" type="password" value={mcpToken} onChange={(e) => setMcpToken(e.target.value)} />
        </label>
        <label className="block">
          Enterprise CA (PEM, Optional)
          <textarea className="ui-field ui-textarea w-full mt-1 font-mono" rows={2} maxLength={32768} value={mcpCaPem} onChange={(e) => setMcpCaPem(e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />
        </label>
        <Checkbox size="sm" checked={mcpInsecureTls} onCheckedChange={setMcpInsecureTls} label="Allow lab/internal TLS certificates (MCP HTTP)" />
        {mcpInsecureTls && (
          <p role="note" className="rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] px-3 py-2 flex items-center gap-2">
            <AppIcon name="warning" size={14} className="flex-none" />
            <span>MCP HTTP TLS verification bypassed: attach Enterprise CA (PEM) for trusted corporate endpoints.</span>
          </p>
        )}
        <button type="submit" className="ui-button" disabled={busy}>Add MCP</button>
      </form>}

      {mcpServers.length > 0 && (
        <div className="space-y-2">
          {mcpServers.map((m) => (
            <div key={m.id} className="rounded-xl border border-[var(--ui-border)] p-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold flex items-center gap-1.5">
                  <AppIcon name="capacity" size={13} />
                  <span>{m.label}</span>
                  <span className="text-[var(--ui-text-muted)]">({m.transport} · read-only)</span>
                </div>
                <div className="font-mono text-[var(--ui-text-muted)]">{m.target}</div>
                <div className="text-[var(--ui-text-muted)]">Status: {m.lastStatus} · Tools: {m.tools.length}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <button type="button" className="ui-button" disabled={busy} onClick={() => void probeMcp(m.id)}>Probe</button>
                <button type="button" className="icon-action" aria-label="Delete MCP" onClick={() => void removeMcp(m.id)}>
                  <AppIcon name="trash" size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
