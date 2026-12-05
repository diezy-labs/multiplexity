import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ConfirmDialog from '@/components/ConfirmDialog';
import IntegrationsSettings from '@/components/IntegrationsSettings';
import MarkdownOutput from '@/components/MarkdownOutput';
import McpToolRunnerModal from '@/components/McpToolRunnerModal';
import Select from '@/components/Select';
import { useLibraryApps } from '@/components/LibraryProvider';
import { AppIcon, Badge, Button, EmptyState, PanelTabs, ProviderLogo, SecondaryShell, SecondarySidebar, Skeleton, Switch } from '@/components/ui';
import {
  LIBRARY_APPS,
  appUrl,
  getAppMetadata,
  launchUrl,
  libraryRequest,
  type AppConnection,
  type AppState,
  type LibraryApp,
  type LibraryMcpServer,
  type LibraryMcpTool,
  type LibraryPolicySummary,
  type LibrarySkill,
  type LibrarySkillDetail,
} from '@/lib/library';
import '@/styles/library.css';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Request failed.');

type CategoryFilter = 'all' | 'Systems & Data' | 'Developer Tools' | 'ready';

function Toggle({ enabled, busy, label, change }: { enabled: boolean; busy?: boolean; label: string; change: () => void }) {
  return <Switch ariaLabel={label} checked={enabled} disabled={busy} size="sm" onCheckedChange={() => change()} />;
}

function StatusBadge({ status, tone = 'neutral' }: { status: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'accent' }) {
  return <Badge tone={tone} dot={tone === 'success' || tone === 'warning'}>{status}</Badge>;
}

function AppControl({ app, state, settings, onError }: {
  app: LibraryApp; state: AppState; settings: boolean; onError: (error: string) => void;
}) {
  const { update } = useLibraryApps();
  const [busy, setBusy] = useState(false);
  if (!state.ready) {
    return (
      <Link className="icon-action" to={appUrl(app, settings) + '&connect=1'} aria-label={'Connect ' + app.name} title={'Connect ' + app.name}>
        <AppIcon name="add" size={18} />
      </Link>
    );
  }
  return (
    <Toggle
      label={'Enable ' + app.name}
      enabled={state.enabled}
      busy={busy}
      change={() => {
        setBusy(true);
        onError('');
        void update(app.id, !state.enabled).catch(error => onError(errorText(error))).finally(() => setBusy(false));
      }}
    />
  );
}

/** Optional best-effort fetch for auxiliary Library panels so `/api/library/apps` never breaks if sub-endpoints fail. */
function useOptionalJson<T>(url: string | null, version = 0): T | undefined {
  const [value, setValue] = useState<T>();
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    void fetch(url, { signal: abort.signal })
      .then(async res => (res.ok ? (res.json() as Promise<T>) : undefined))
      .then(data => { if (!abort.signal.aborted && data !== undefined) setValue(data); })
      .catch(() => {});
    return () => abort.abort();
  }, [url, version]);
  return value;
}

export function LibraryApps({ settings = false }: { settings?: boolean }) {
  const [params] = useSearchParams();
  const { data, error, loading, refresh } = useLibraryApps();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [actionError, setActionError] = useState('');
  const [skillVersion, setSkillVersion] = useState(0);

  const app = LIBRARY_APPS.find(item => item.id === params.get('app'));
  const skillsData = useOptionalJson<{ skills: LibrarySkill[] }>(app ? '/api/library/skills' : null, skillVersion);
  const state = app && data?.apps[app.id];
  const back = settings ? '/settings?section=apps' : '/library';
  const query = search.trim().toLowerCase();

  const items = LIBRARY_APPS.filter(item => {
    const appState = data?.apps[item.id];
    const matchesSearch = !query || [item.name, item.category, item.description].some(v => v.toLowerCase().includes(query));
    if (!matchesSearch) return false;
    if (categoryFilter === 'ready') return Boolean(appState?.ready);
    if (categoryFilter === 'Systems & Data' || categoryFilter === 'Developer Tools') return item.category === categoryFilter;
    return true;
  });

  const readyCount = data ? LIBRARY_APPS.filter(item => data.apps[item.id]?.ready).length : 0;

  return (
    <section className="library-surface space-y-4" aria-label="Apps">
      {(error || actionError) && (
        <div className="library-notice" role="alert">
          <span>{error || actionError}</span>
          {error && <Button variant="secondary" size="sm" onClick={refresh}>Reload</Button>}
        </div>
      )}
      {loading && !data && <Skeleton variant="grid" rows={3} cols={2} label="Loading connection status…" />}
      {params.has('app') && !app && (
        <p role="alert">
          App not found. <Link className="ui-button" to={back}>Back to Apps</Link>
        </p>
      )}
      {app && state ? (
        <AppDetail
          key={app.id}
          app={app}
          state={state}
          settings={settings}
          back={back}
          onError={setActionError}
          configure={params.get('connect') === '1'}
          skills={skillsData?.skills}
          onSkillUpdated={() => setSkillVersion(v => v + 1)}
        />
      ) : !params.has('app') && (
        <>
          <div className="library-heading">
            <div>
              <h2>Apps</h2>
              <p>Connect apps and choose which shortcuts appear in the sidebar.</p>
            </div>
            <SearchField value={search} change={setSearch} label="Search apps" />
          </div>

          <div className="library-toolbar">
            <PanelTabs
              ariaLabel="Filter library directory"
              size="sm"
              value={categoryFilter}
              onChange={setCategoryFilter}
              tabs={[
                { id: 'all', label: `All (${LIBRARY_APPS.length})` },
                { id: 'Systems & Data', label: `Systems & Data (${LIBRARY_APPS.filter(i => i.category === 'Systems & Data').length})` },
                { id: 'Developer Tools', label: `Developer Tools (${LIBRARY_APPS.filter(i => i.category === 'Developer Tools').length})` },
                { id: 'ready', label: `Connected (${readyCount})` },
              ]}
            />
          </div>

          {items.length === 0 && (
            <EmptyState
              icon={<AppIcon name="search" size={22} />}
              title="App not found."
              description="Try clearing the search term or switching category filters."
              action={<Button variant="secondary" size="sm" onClick={() => { setSearch(''); setCategoryFilter('all'); }}>Clear filters</Button>}
            />
          )}

          {(['Systems & Data', 'Developer Tools'] as const).map(category => {
            const group = items.filter(item => item.category === category);
            if (group.length === 0) return null;
            return (
              <section key={category} className="space-y-2 pb-4">
                <div className="library-group-head">
                  <h3 className="library-group">
                    <span>{category}</span>
                    <AppIcon name="caret-right-small" size={14} />
                  </h3>
                  <span className="library-muted text-xs">
                    {category === 'Systems & Data'
                      ? 'Remote SSH terminals, relational DBs, Kong Admin API, OpenShift & Kafka'
                      : 'Code review workflows, CI/CD, issue drafts, security & MCP tool servers'}
                  </span>
                </div>
                <div className="library-grid">
                  {group.map(item => {
                    const itemState = data?.apps[item.id];
                    const connCount = itemState?.connections.length ?? 0;
                    return (
                      <article className="library-card" key={item.id}>
                        <Link className="library-card-main" to={appUrl(item, settings)}>
                          <ProviderLogo appId={item.id} fallbackIcon={item.icon} size={22} />
                          <span className="min-w-0 flex-1 space-y-0.5">
                            <span className="flex items-center gap-1.5">
                              <strong className="truncate text-sm">{item.name}</strong>
                              {itemState?.ready && (
                                <Badge tone="success" dot>{connCount > 0 ? `${connCount} saved` : 'Connected'}</Badge>
                              )}
                            </span>
                            <span className="library-muted block truncate text-xs">{item.description}</span>
                          </span>
                        </Link>
                        <div className="library-card-actions">
                          {itemState && <AppControl app={item} state={itemState} settings={settings} onError={setActionError} />}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}

function SearchField({ value, change, label }: { value: string; change: (value: string) => void; label: string }) {
  return (
    <label className="library-search">
      <AppIcon name="search" size={16} />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={event => change(event.target.value)} />
    </label>
  );
}

function AppDetail({
  app,
  state,
  settings,
  back,
  onError,
  configure,
  skills,
  onSkillUpdated,
}: {
  app: LibraryApp;
  state: AppState;
  settings: boolean;
  back: string;
  onError: (error: string) => void;
  configure: boolean;
  skills?: LibrarySkill[];
  onSkillUpdated: () => void;
}) {
  const meta = getAppMetadata(app.id);
  const policies = useOptionalJson<LibraryPolicySummary>('/api/policies');
  const mcpData = useOptionalJson<{ servers?: LibraryMcpServer[] }>(app.id === 'mcp' ? '/api/mcp' : null);
  const mcpServers = mcpData?.servers;

  const [selectedConnId, setSelectedConnId] = useState<string>(state.connections[0]?.id ?? '');
  const [permFilter, setPermFilter] = useState<'all' | 'read' | 'write'>('all');
  const [permSearch, setPermSearch] = useState('');
  const [skillBusyId, setSkillBusyId] = useState('');
  const [runningMcp, setRunningMcp] = useState<{ server: LibraryMcpServer; tool: LibraryMcpTool } | null>(null);

  useEffect(() => {
    if (!state.connections.some(c => c.id === selectedConnId)) {
      setSelectedConnId(state.connections[0]?.id ?? '');
    }
  }, [state.connections, selectedConnId]);

  const activeConnection = state.connections.find(c => c.id === selectedConnId) ?? state.connections[0];
  const permQuery = permSearch.trim().toLowerCase();
  const filteredPermissions = meta.permissions.filter(p => {
    if (permFilter !== 'all' && p.group !== permFilter) return false;
    if (!permQuery) return true;
    return (p.name + ' ' + p.description).toLowerCase().includes(permQuery);
  });
  const readPerms = filteredPermissions.filter(p => p.group === 'read');
  const writePerms = filteredPermissions.filter(p => p.group === 'write');

  const relatedSkills = (skills ?? []).filter(skill => meta.skillIds.includes(skill.id) || skill.source === 'workspace');
  const showcaseSkills = relatedSkills.slice(0, 3);

  const toggleSkill = useCallback(async (skill: LibrarySkill) => {
    if (skillBusyId) return;
    setSkillBusyId(skill.id);
    onError('');
    try {
      const detail = await libraryRequest<LibrarySkillDetail>('/api/library/skill?' + new URLSearchParams({ id: skill.id }));
      await libraryRequest<LibrarySkillDetail>('/api/library/skill', 'PATCH', {
        id: skill.id,
        enabled: !skill.enabled,
        hash: detail.hash,
      });
      onSkillUpdated();
      window.dispatchEvent(new Event('library-skills-changed'));
    } catch (reason) {
      onError(errorText(reason));
    } finally {
      setSkillBusyId('');
    }
  }, [onError, onSkillUpdated, skillBusyId]);

  return (
    <div className="library-detail-stack">
      <div className="library-breadcrumb">
        <div className="flex items-center gap-2 library-muted">
          <Link className="hover:underline" to={back}>Library</Link>
          <span aria-hidden="true">/</span>
          <span className="font-medium text-[var(--ui-text)]">{app.name}</span>
        </div>
        <Link className="ui-button" to={back}><AppIcon name="arrow-left" size={14} /> All Apps</Link>
      </div>

      {/* Header matching Codex Detail */}
      <div className="library-detail-header">
        <ProviderLogo appId={app.id} fallbackIcon={app.icon} size={28} className="library-icon-lg" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold">{app.name}</h2>
            <StatusBadge status={state.ready ? 'Connected' : 'Needs setup'} tone={state.ready ? 'success' : 'neutral'} />
          </div>
          <p className="library-muted text-sm">{meta.adapter} · {app.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {settings && <Link className="ui-button" to={appUrl(app, false)}>View in Library</Link>}
          {app.id === 'code-review' && !state.ready && (
            <Link className="ui-button" to="/code-review?source=fixture&pr=demo%2Frelease-notes%2F17">Try demo</Link>
          )}
          {state.ready && 'href' in app && app.href && (
            <Link className="ui-button" to={launchUrl(app, state)}>Open {app.name}</Link>
          )}
          {state.ready && <AppControl app={app} state={state} settings={settings} onError={onError} />}
        </div>
      </div>

      {/* Codex Showcase Hero Banner (real linked skills or capability overview) */}
      <div className="library-hero-showcase" aria-label="Featured capabilities">
        {(showcaseSkills.length > 0
          ? showcaseSkills.map(skill => ({
              key: skill.id,
              title: `${app.name} · ${skill.name}`,
              subtitle: skill.source === 'builtin' ? 'Built-in skill workflow' : 'Workspace workflow instruction',
              to: '/library?' + new URLSearchParams({ section: 'skills', skill: skill.id }),
            }))
          : meta.overview.slice(0, 3).map((line, i) => ({
              key: String(i),
              title: line,
              subtitle: meta.adapter,
              to: 'href' in app && app.href ? app.href : appUrl(app, true),
            }))
        ).map(item => (
          <Link key={item.key} to={item.to} className="library-hero-row">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <ProviderLogo appId={app.id} fallbackIcon={app.icon} size={18} />
              <div className="min-w-0">
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                <span className="library-muted block truncate text-xs">{item.subtitle}</span>
              </div>
            </div>
            <span className="library-hero-arrow"><AppIcon name="arrow-right-small" size={15} /></span>
          </Link>
        ))}
      </div>

      {/* 1. Overview (clean borderless prose list) */}
      <section className="library-section-clean" aria-label="Overview">
        <h3 className="library-section-title">Overview</h3>
        <ul className="library-overview-list">
          {meta.overview.map(point => (
            <li key={point} className="library-overview-item">
              <span className="mt-0.5 library-muted"><AppIcon name="arrow-right-small" size={15} /></span>
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* 2. Active Account & Saved Connections (Transparent hover rows + sub-provider logos) */}
      <section className="library-section-clean" aria-label="Saved connections">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="library-section-title">Active account &amp; connections ({state.connections.length})</h3>
            <p className="library-muted text-xs">
              {state.connections.length > 0
                ? `${state.connections.length} saved connection${state.connections.length === 1 ? '' : 's'} registered for ${app.name}.`
                : `No saved connections configured yet for ${app.name}.`}
            </p>
          </div>
          {'connect' in app && app.connect && (
            <Link className="ui-button" to={app.connect}>
              <AppIcon name="add" size={15} /> {state.ready ? 'Manage connections' : 'Connect ' + app.name}
            </Link>
          )}
        </div>

        {state.connections.length > 0 ? (
          <>
            <div className="library-account-row">
              <div className="min-w-[16rem] flex-1">
                <Select
                  aria-label="Active account selector"
                  value={activeConnection?.id ?? ''}
                  onChange={e => setSelectedConnId(e.target.value)}
                >
                  {state.connections.map(conn => (
                    <option key={conn.id} value={conn.id}>
                      {(conn.label || conn.account || conn.kind || conn.id) + (conn.endpoint ? ` · ${conn.endpoint}` : '')}
                    </option>
                  ))}
                </Select>
              </div>
              {activeConnection && (
                <StatusBadge
                  status={activeConnection.enabled === 0 ? 'Disabled' : activeConnection.status === 'ok' ? 'Verified' : 'Configured'}
                  tone={activeConnection.enabled === 0 ? 'warning' : activeConnection.status === 'ok' ? 'success' : 'neutral'}
                />
              )}
            </div>
            <div className="library-grid">
              {state.connections.map(connection => (
                <ConnectionCard key={connection.id} app={app} connection={connection} />
              ))}
            </div>
          </>
        ) : (
          <p className="library-muted text-sm">No saved connections yet.</p>
        )}

        {'connectors' in app && app.connectors && (
          <details className="library-disclosure" open={configure || settings || !state.ready}>
            <summary className="cursor-pointer text-sm font-semibold">
              {state.connections.length ? 'Manage connections' : 'Connect ' + app.name}
            </summary>
            <div className="mt-4"><IntegrationsSettings kinds={app.connectors} onlyMcp={app.id === 'mcp'} /></div>
          </details>
        )}
      </section>

      {/* 3. Permissions & Guardrails (Transparent hover rows) */}
      <section className="library-section-clean" aria-label="Manage permissions">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="library-section-title">Permissions &amp; workspace guardrails</h3>
            <p className="library-muted text-xs">
              Runtime capabilities and approval boundaries enforced by workspace policy.
            </p>
          </div>
          <div className="library-perm-controls">
            <Select
              aria-label="Filter permissions"
              value={permFilter}
              onChange={e => setPermFilter(e.target.value as 'all' | 'read' | 'write')}
              style={{ minWidth: '8.5rem' }}
            >
              <option value="all">All ({meta.permissions.length})</option>
              <option value="read">Read-only</option>
              <option value="write">Approval-gated</option>
            </Select>
            <SearchField value={permSearch} change={setPermSearch} label="Search tools" />
          </div>
        </div>

        {filteredPermissions.length === 0 ? (
          <p className="library-muted text-sm" role="status">No matching permissions found.</p>
        ) : (
          <div className="space-y-2">
            {readPerms.length > 0 && (
              <details className="library-perm-group" open>
                <summary>
                  <span>Read-only inspection ({readPerms.length})</span>
                  <StatusBadge status="Allow" tone="success" />
                </summary>
                {readPerms.map(perm => <PermissionRow key={perm.id} perm={perm} />)}
              </details>
            )}
            {writePerms.length > 0 && (
              <details className="library-perm-group" open>
                <summary>
                  <span>Write &amp; approval-gated actions ({writePerms.length})</span>
                  <StatusBadge status="Always ask" tone="warning" />
                </summary>
                {writePerms.map(perm => <PermissionRow key={perm.id} perm={perm} />)}
              </details>
            )}
          </div>
        )}

        {app.id === 'mcp' && mcpServers && mcpServers.length > 0 && (
          <div className="space-y-2 pt-1">
            <h4 className="text-xs font-semibold uppercase tracking-wide library-muted">
              Discovered MCP Server Tools ({mcpServers.reduce((n, s) => n + s.tools.length, 0)})
            </h4>
            {mcpServers.map(srv => (
              <div key={srv.id} className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2">
                <div className="library-skill-row !p-0 !border-0 hover:!bg-transparent">
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-sm">{srv.label}</strong>
                    <span className="library-muted block truncate font-mono text-xs">{srv.transport} · {srv.target}</span>
                  </div>
                  <Badge tone={srv.tools.length > 0 ? 'success' : 'neutral'}>{srv.tools.length} tools</Badge>
                </div>
                {srv.tools.length > 0 && (
                  <ul className="divide-y divide-[var(--ui-border)] rounded-lg border border-[var(--ui-border)]">
                    {srv.tools.map((tool) => (
                      <li key={tool.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <span className="font-mono font-semibold">{tool.name}</span>
                          {tool.description && (
                            <span className="library-muted block truncate">{tool.description}</span>
                          )}
                          {tool.readOnly !== true && (
                            <span className="library-muted block">Run unavailable. Tool must declare read-only access.</span>
                          )}
                        </div>
                        <Button
                          size="sm"
                          leadingIcon={<AppIcon name="play" size={13} />}
                          disabled={srv.enabled === false || tool.readOnly !== true}
                          onClick={() => setRunningMcp({ server: srv, tool })}
                        >
                          Inspect / Run Tool
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}

        {runningMcp && (
          <McpToolRunnerModal
            server={runningMcp.server}
            tool={runningMcp.tool}
            onClose={() => setRunningMcp(null)}
          />
        )}

        {policies && (
          <div className="library-skill-row">
            <div className="text-xs space-y-0.5 min-w-0 flex-1">
              <strong className="block text-[var(--ui-text)]">Active Workspace Policies (/api/policies)</strong>
              <p className="library-muted">
                Non-prod environments: {(policies.allowedNonprodEnvs ?? []).join(', ') || 'Default allowlist'} · Max AI payload:{' '}
                {policies.maxAiPayloadChars ? `${policies.maxAiPayloadChars.toLocaleString('en-US')} chars` : 'Configured'}
              </p>
            </div>
            <Link className="text-xs underline shrink-0" to="/settings?section=policies">Configure</Link>
          </div>
        )}
      </section>

      {/* 4. Information & Included Skills (Codex bottom section) */}
      <section className="library-section-clean" aria-label="Information and included skills">
        <h3 className="library-section-title">Information</h3>
        <dl className="library-data">
          <dt>Capabilities</dt><dd>Read-only, Approval-gated</dd>
          <dt>Adapter</dt><dd>{meta.adapter}</dd>
          <dt>Category</dt><dd>{app.category}</dd>
          <dt>Settings path</dt><dd className="font-mono">{appUrl(app, true)}</dd>
          {app.href && <><dt>Workspace path</dt><dd className="font-mono">{app.href}</dd></>}
        </dl>

        {skills && (
          <div className="space-y-2 pt-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">Included in {relatedSkills.length} skill{relatedSkills.length === 1 ? '' : 's'}</h4>
              <Link className="text-xs underline" to="/library?section=skills">Open Skills catalog</Link>
            </div>
            {relatedSkills.length === 0 ? (
              <p className="library-muted text-sm">No linked AI skills registered for this category.</p>
            ) : (
              <div className="space-y-1">
                {relatedSkills.map(skill => (
                  <div key={skill.id} className="library-skill-row">
                    <Link
                      to={'/library?' + new URLSearchParams({ section: 'skills', skill: skill.id })}
                      className="flex min-w-0 flex-1 items-center gap-3 hover:underline"
                    >
                      <span className="library-icon" style={{ width: '2rem', height: '2rem' }}>
                        <AppIcon name="prompt" size={15} />
                      </span>
                      <span className="min-w-0">
                        <strong className="block truncate text-sm">{skill.name}</strong>
                        <span className="library-muted text-xs">{skill.source === 'builtin' ? 'Built-in skill' : 'Workspace skill'} · {skill.id}</span>
                      </span>
                    </Link>
                    <Switch
                      ariaLabel={'Enable included skill ' + skill.name}
                      checked={skill.enabled}
                      disabled={skillBusyId === skill.id}
                      size="sm"
                      onCheckedChange={() => void toggleSkill(skill)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function PermissionRow({ perm }: { perm: { id: string; name: string; description: string; state: 'allow' | 'ask' } }) {
  return (
    <div className="library-perm-row">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="text-sm font-medium">{perm.name}</div>
        <div className="library-muted text-xs">{perm.description}</div>
      </div>
      <div className="library-perm-pills" aria-label={`${perm.name} policy state`}>
        <span className="library-perm-pill">Disable</span>
        <span className="library-perm-pill" data-active={perm.state === 'ask' ? 'ask' : undefined}>Always ask</span>
        <span className="library-perm-pill" data-active={perm.state === 'allow' ? 'allow' : undefined}>Allow</span>
      </div>
    </div>
  );
}

function ConnectionCard({ app, connection }: { app: LibraryApp; connection: AppConnection }) {
  const providerAppId = connection.kind === 'bitbucket' ? 'bitbucket' : app.id;
  return (
    <article className="library-card--surface space-y-2">
      <div className="flex items-center gap-2.5">
        <ProviderLogo appId={providerAppId} fallbackIcon={app.icon} size={18} />
        <h4 className="font-medium break-words text-sm">{connection.label || connection.kind || 'Saved connection'}</h4>
      </div>
      <dl className="library-data">
        {connection.kind && <><dt>Provider</dt><dd>{connection.kind === 'ghes' ? 'GitHub Enterprise' : connection.kind === 'bitbucket' ? 'Bitbucket Data Center' : connection.kind}</dd></>}
        {connection.account && <><dt>Account</dt><dd>{connection.account}</dd></>}
        {connection.endpoint && <><dt>Endpoint</dt><dd className="font-mono">{connection.endpoint}{connection.port ? ':' + connection.port : ''}</dd></>}
        {connection.auth && <><dt>Authentication</dt><dd>{connection.auth}</dd></>}
        <dt>Status</dt><dd>{connection.enabled === 0 ? 'Disabled' : connection.status === 'ok' ? 'Verified' : connection.status === 'denied' ? 'Permission denied' : connection.status === 'error' ? 'Check failed' : 'Configured'}</dd>
        {connection.version && <><dt>Version</dt><dd>{connection.version}</dd></>}
        {connection.checked_at && <><dt>Last checked</dt><dd>{connection.checked_at} UTC</dd></>}
      </dl>
    </article>
  );
}

export function LibrarySkills() {
  const [params, setParams] = useSearchParams();
  const id = params.get('skill') || '';
  const [search, setSearch] = useState('');
  const [skills, setSkills] = useState<LibrarySkill[]>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const filtered = skills?.filter(skill => (skill.name + ' ' + skill.id).toLowerCase().includes(search.trim().toLowerCase()));
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void libraryRequest<{ skills: LibrarySkill[] }>('/api/library/skills', 'GET', undefined, abort.signal).then(result => {
      if (!abort.signal.aborted) setSkills(result.skills);
    }, reason => { if (!abort.signal.aborted) setError(errorText(reason)); });
    return () => abort.abort();
  }, [version]);

  return (
    <section className="library-surface space-y-4" aria-label="Skills">
      {id ? (
        <SkillDetail
          key={id}
          id={id}
          close={() => setParams({ section: 'skills' })}
          onChange={() => { setVersion(value => value + 1); window.dispatchEvent(new Event('library-skills-changed')); }}
        />
      ) : (
        <>
          <div className="library-heading">
            <div><h2>Skills</h2><p>Manage built-in workflows and workspace agent instructions.</p></div>
            <SearchField label="Search skill" value={search} change={setSearch} />
          </div>
          {error && <div role="alert" className="library-notice"><span>{error}</span><Button variant="secondary" size="sm" onClick={() => setVersion(value => value + 1)}>Retry</Button></div>}
          {!skills && !error && <Skeleton variant="grid" rows={3} cols={2} label="Loading skills…" />}
          {filtered?.length === 0 && (
            <EmptyState
              icon={<AppIcon name="book" size={22} />}
              title={search ? 'Skill not found.' : 'No skills yet.'}
              description={search ? 'No built-in or workspace skill matched your search.' : undefined}
              action={search ? <Button variant="secondary" size="sm" onClick={() => setSearch('')}>Clear search</Button> : undefined}
            />
          )}
          <div className="library-grid">
            {filtered?.map(skill => (
              <Link to={'/library?' + new URLSearchParams({ section: 'skills', skill: skill.id })} className="library-card library-skill-card" key={skill.id}>
                <span className="library-icon"><AppIcon name="prompt" size={18} /></span>
                <span className="flex-1 min-w-0">
                  <strong className="block break-words text-sm">{skill.name}</strong>
                  <span className="library-muted block text-xs">{skill.source === 'builtin' ? 'Built-in' : 'Workspace'}</span>
                </span>
                <StatusBadge status={skill.enabled ? 'Enabled' : 'Disabled'} tone={skill.enabled ? 'success' : 'neutral'} />
              </Link>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function SkillDetail({ id, close, onChange }: { id: string; close: () => void; onChange: () => void }) {
  const [skill, setSkill] = useState<LibrarySkillDetail>();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const url = '/api/library/skill?' + new URLSearchParams({ id });
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void libraryRequest<LibrarySkillDetail>(url, 'GET', undefined, abort.signal).then(result => {
      if (!abort.signal.aborted) { setSkill(result); setDraft(result.content); }
    }, reason => { if (!abort.signal.aborted) setError(errorText(reason)); });
    return () => abort.abort();
  }, [url, version]);

  async function update(patch: { content?: string; enabled?: boolean }) {
    if (!skill || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await libraryRequest<LibrarySkillDetail>('/api/library/skill', 'PATCH', { id, ...patch, hash: skill.hash });
      setSkill(result);
      setDraft(result.content);
      setEditing(false);
      onChange();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="ui-button" onClick={close}><AppIcon name="arrow-left" size={14} /> All Skills</button>
      {error && <div role="alert" className="library-notice"><span>{error}</span><Button variant="secondary" size="sm" onClick={() => { setEditing(false); setVersion(v => v + 1); }}>Reload</Button></div>}
      {!skill && !error && <Skeleton variant="card" rows={3} label="Loading skill…" />}
      {skill && (
        <>
          <div className="library-detail-header">
            <span className="library-icon"><AppIcon name="book" size={25} /></span>
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-xl font-semibold">{skill.name}</h2>
              <p className="font-mono text-xs break-all library-muted">{skill.id}</p>
            </div>
            <div className="flex items-center gap-3">
              <StatusBadge status={skill.enabled ? 'Enabled' : 'Disabled'} tone={skill.enabled ? 'success' : 'neutral'} />
              <Toggle label={'Enable skill ' + skill.name} enabled={skill.enabled} busy={busy || editing} change={() => void update({ enabled: !skill.enabled })} />
            </div>
          </div>
          {editing ? (
            <form className="library-card--surface space-y-3" onSubmit={event => { event.preventDefault(); void update({ content: draft }); }}>
              <label className="block text-sm font-medium">
                Skill instructions
                <textarea className="ui-textarea mt-2 block w-full font-mono" value={draft} onChange={event => setDraft(event.target.value)} rows={16} maxLength={512000} required />
              </label>
              <div className="flex gap-2">
                <button className="ui-button" type="submit" disabled={busy || !draft.trim()}><AppIcon name="check" size={15} /> Save</button>
                <button className="ui-button" type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(skill.content); }}>Cancel</button>
              </div>
            </form>
          ) : (
            <div className="library-card--surface"><MarkdownOutput content={skill.content} downloadable={false} /></div>
          )}
          {!editing && (
            <div className="flex gap-2">
              <button type="button" className="ui-button" onClick={() => setEditing(true)}>Edit</button>
              <button type="button" className="ui-button" onClick={() => setConfirmation(true)}>Delete</button>
            </div>
          )}
          {confirmation && (
            <ConfirmDialog
              onClose={() => setConfirmation(false)}
              confirmation={{
                title: 'Delete skill',
                target: skill.name,
                description: 'This skill will be removed from the catalog and Chat workflow picker.',
                action: async () => {
                  await libraryRequest(url + '&hash=' + encodeURIComponent(skill.hash), 'DELETE');
                  onChange();
                  close();
                },
              }}
            />
          )}
        </>
      )}
    </>
  );
}

export default function LibraryPage() {
  const [params] = useSearchParams();
  const { data } = useLibraryApps();
  const tab = params.get('section') === 'skills' ? 'skills' : 'apps';
  const activeApp = params.get('app');
  const installed = data ? LIBRARY_APPS.filter(item => data.apps[item.id]?.ready) : [];

  return (
    <SecondaryShell
      sidebar={(
        <SecondarySidebar
          ariaLabel="Library sections"
          items={[
            { id: 'apps', label: 'Apps', icon: 'tool', to: '/library', active: tab === 'apps' && !activeApp },
            { id: 'skills', label: 'Skills', icon: 'book', to: '/library?section=skills', active: tab === 'skills' },
          ]}
        >
          {installed.length > 0 && (
            <div className="library-nav-installed" aria-label="Installed apps">
              <span className="secondary-nav-heading">Installed</span>
              {installed.map(item => (
                <Link
                  key={item.id}
                  to={appUrl(item)}
                  className="secondary-nav-item"
                  aria-current={activeApp === item.id ? 'page' : undefined}
                  data-selected={activeApp === item.id ? 'true' : undefined}
                >
                  <ProviderLogo appId={item.id} fallbackIcon={item.icon} size={14} className="!h-6 !w-6 !rounded-md" />
                  <span className="truncate text-sm">{item.name}</span>
                </Link>
              ))}
            </div>
          )}
        </SecondarySidebar>
      )}
    >
      {tab === 'skills' ? <LibrarySkills /> : <LibraryApps />}
    </SecondaryShell>
  );
}
