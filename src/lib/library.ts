import type { McpIconName } from '@/lib/icons/mcp-icons';

export const LIBRARY_APPS: readonly {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: 'Systems & Data' | 'Developer Tools';
  readonly icon: McpIconName;
  readonly href?: string;
  readonly connect?: string;
  readonly connectors?: readonly ('bamboo' | 'sonarqube' | 'jira' | 'bitbucket' | 'ghes' | 'checkmarx' | 'confluent')[];
}[] = [
  { id: 'vm-machines', name: 'Terminal SSH', description: 'Manage remote SSH sessions, interactive terminals, and system service logs.', category: 'Systems & Data', icon: 'command-line', href: '/', connect: '/?connect=1' },
  { id: 'databases', name: 'Databases', description: 'Manage connections and query PostgreSQL, MySQL, and MariaDB.', category: 'Systems & Data', icon: 'database', href: '/databases', connect: '/databases?connect=1' },
  { id: 'konga', name: 'Konga', description: 'Manage services and routes via the Kong Admin API.', category: 'Systems & Data', icon: 'connectors', href: '/konga', connect: '/konga?connect=1' },
  { id: 'openshift', name: 'OpenShift', description: 'Explore clusters, workloads, and pod logs.', category: 'Systems & Data', icon: 'cloud', href: '/openshift', connect: '/openshift?connect=1' },
  { id: 'confluent', name: 'Confluent', description: 'Inspect Kafka cluster topics and Schema Registry metadata.', category: 'Systems & Data', icon: 'activity', href: '/confluent', connectors: ['confluent'] },
  { id: 'code-review', name: 'Code Review', description: 'Review pull requests across GitHub Enterprise and Bitbucket Data Center.', category: 'Developer Tools', icon: 'branch', href: '/code-review', connectors: ['ghes', 'bitbucket'] },
  { id: 'bamboo', name: 'Bamboo', description: 'Fetch build status and CI logs for Evidence Cases.', category: 'Developer Tools', icon: 'agent', connectors: ['bamboo'] },
  { id: 'sonarqube', name: 'SonarQube', description: 'Review quality gate results for Evidence Cases.', category: 'Developer Tools', icon: 'verified', connectors: ['sonarqube'] },
  { id: 'jira', name: 'Jira', description: 'Manage follow-up issue drafts for Evidence Cases.', category: 'Developer Tools', icon: 'checklist', connectors: ['jira'] },
  { id: 'checkmarx', name: 'Checkmarx', description: 'Manage SCA connections and security finding evidence.', category: 'Developer Tools', icon: 'evals', connectors: ['checkmarx'] },
  { id: 'mcp', name: 'MCP', description: 'Configure MCP server connections, probes, and available tools.', category: 'Developer Tools', icon: 'tool', connectors: [] },
  { id: 'work-board', name: 'Work Board', description: 'Board-driven multi-role Kanban workflow with per-role AI providers and isolated git worktrees.', category: 'Developer Tools', icon: 'checklist', href: '/board' },
];

export type LibraryApp = (typeof LIBRARY_APPS)[number];
export type AppConnection = { id: string; label?: string; endpoint?: string; port?: number; account?: string; auth?: string;
  kind?: string; status?: string; enabled?: number; version?: string; checked_at?: string };
export type AppState = { connections: AppConnection[]; ready: boolean; enabled: boolean };
export type LibrarySnapshot = { apps: Record<string, AppState> };
export type LibrarySkill = { id: string; name: string; enabled: boolean; source: 'builtin' | 'workspace' };
export type LibrarySkillDetail = LibrarySkill & { content: string; hash: string };

export function appUrl(app: LibraryApp, settings = false) {
  return (settings ? '/settings?section=apps&app=' : '/library?app=') + app.id;
}

export function launchUrl(app: LibraryApp, state: AppState) {
  if (app.id === 'code-review' && !state.connections.some(item => item.kind === 'ghes' && item.enabled !== 0)) {
    return '/code-review?source=bitbucket';
  }
  return app.href ?? appUrl(app);
}

export async function libraryRequest<T>(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method, signal, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Library is unavailable.');
  return data as T;
}

export interface AppPermissionSpec {
  readonly id: string;
  readonly group: 'read' | 'write';
  readonly name: string;
  readonly description: string;
  readonly state: 'allow' | 'ask';
}

export interface AppDetailMeta {
  readonly adapter: 'Native Workspace' | 'Enterprise Connector' | 'MCP Protocol';
  readonly overview: readonly string[];
  readonly permissions: readonly AppPermissionSpec[];
  readonly skillIds: readonly string[];
}

export interface LibraryMcpTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly readOnly?: boolean;
}

export interface LibraryMcpServer {
  readonly id: string;
  readonly label: string;
  readonly transport: 'stdio' | 'http';
  readonly target: string;
  readonly lastStatus: string;
  readonly enabled?: boolean;
  readonly tools: readonly LibraryMcpTool[];
}

export interface LibraryPolicySummary {
  readonly allowedNonprodEnvs?: readonly string[];
  readonly customRedactionPatterns?: readonly string[];
  readonly maxAiPayloadChars?: number;
  readonly allowedTestCommands?: readonly string[];
  readonly allowedRepoRoots?: readonly string[];
}

export const APP_METADATA: Record<string, AppDetailMeta> = {
  'vm-machines': {
    adapter: 'Native Workspace',
    overview: [
      'Open interactive PTY SSH terminals backed by encrypted host credentials.',
      'Tail live system service logs and inspect CPU, RAM, and disk metrics.',
      'Attach host telemetry and terminal excerpts to AI Investigate and Chat threads.',
    ],
    permissions: [
      { id: 'ssh-stats', group: 'read', name: 'Read host system telemetry', description: 'Inspect OS metrics, uptime, and service logs via SSH.', state: 'allow' },
      { id: 'ssh-pty', group: 'write', name: 'Execute commands in SSH PTY', description: 'Interactive terminal sessions require user confirmation for AI-suggested actions.', state: 'ask' },
    ],
    skillIds: ['linux-admin', 'debugger', 'diagnose', 'explain'],
  },
  databases: {
    adapter: 'Native Workspace',
    overview: [
      'Manage encrypted PostgreSQL, MySQL, and MariaDB connection profiles.',
      'Browse schemas, tables, indexes, and execute SQL queries with safe limits.',
      'Feed schema context into AI workflows for query tuning and troubleshooting.',
    ],
    permissions: [
      { id: 'db-schema', group: 'read', name: 'Inspect schemas & SELECT queries', description: 'Browse tables, columns, and read-only result sets.', state: 'allow' },
      { id: 'db-write', group: 'write', name: 'Run mutating SQL statements', description: 'Non-SELECT statements obey workspace database & non-prod guardrails.', state: 'ask' },
    ],
    skillIds: ['database', 'debugger', 'diagnose', 'summarize'],
  },
  konga: {
    adapter: 'Native Workspace',
    overview: [
      'Connect to Kong Admin API endpoints and monitor gateway health.',
      'Inspect services, routes, upstreams, and plugin chains across clusters.',
      'Pair gateway configuration snapshots with Kong Admin AI diagnostic skills.',
    ],
    permissions: [
      { id: 'kong-read', group: 'read', name: 'List services, routes & plugins', description: 'Read Kong Admin API entities and upstream health status.', state: 'allow' },
      { id: 'kong-mutate', group: 'write', name: 'Modify gateway routes or plugins', description: 'Explicit confirmation required before mutating Kong Admin config.', state: 'ask' },
    ],
    skillIds: ['kong-admin', 'diagnose', 'explain'],
  },
  openshift: {
    adapter: 'Native Workspace',
    overview: [
      'Connect OpenShift clusters via saved kube/token profiles.',
      'Inspect namespaces, pods, deployments, events, and container logs.',
      'Escalate failing pod diagnostics into Chat or Investigate Evidence Cases.',
    ],
    permissions: [
      { id: 'ocp-read', group: 'read', name: 'List workloads & read pod logs', description: 'Read cluster namespaces, pod status, and log streams.', state: 'allow' },
      { id: 'ocp-exec', group: 'write', name: 'Scale or modify cluster workloads', description: 'Cluster state changes always require explicit confirmation.', state: 'ask' },
    ],
    skillIds: ['linux-admin', 'debugger', 'diagnose'],
  },
  confluent: {
    adapter: 'Enterprise Connector',
    overview: [
      'Inspect Kafka cluster topics, partitions, consumer groups, and lag.',
      'Browse Schema Registry subjects and payload version compatibility.',
      'Include topic diagnostics in service troubleshooting and Evidence Cases.',
    ],
    permissions: [
      { id: 'kafka-read', group: 'read', name: 'Read Kafka topics & Schema Registry', description: 'Inspect cluster metadata, subjects, and schema versions.', state: 'allow' },
      { id: 'kafka-write', group: 'write', name: 'Connector config & test probe', description: 'Adding or testing cluster credentials is logged locally.', state: 'ask' },
    ],
    skillIds: ['diagnose', 'summarize', 'explain'],
  },
  'code-review': {
    adapter: 'Enterprise Connector',
    overview: [
      'Browse GitHub Enterprise and Bitbucket Data Center pull requests, diffs, and commits.',
      'Correlate PR revisions with Bamboo CI builds, SonarQube gates, and Checkmarx findings.',
      'Review draft feedback safely before publishing comments upstream.',
    ],
    permissions: [
      { id: 'cr-read', group: 'read', name: 'List pull requests & diff hunks', description: 'Fetch PR metadata, commits, and file patches from GHES / Bitbucket.', state: 'allow' },
      { id: 'cr-evidence', group: 'read', name: 'Inspect CI, SonarQube & Checkmarx evidence', description: 'Read linked build status, quality gates, and vulnerability summaries.', state: 'allow' },
      { id: 'cr-publish', group: 'write', name: 'Publish PR review comments upstream', description: 'Posting comments or approvals requires explicit reviewer confirmation.', state: 'ask' },
    ],
    skillIds: ['debugger', 'diagnose', 'summarize', 'explain'],
  },
  bamboo: {
    adapter: 'Enterprise Connector',
    overview: [
      'Retrieve CI build plans, stage outcomes, and step logs from Bamboo.',
      'Correlate failing build logs with Code Review Evidence Cases.',
    ],
    permissions: [
      { id: 'bamboo-read', group: 'read', name: 'Fetch build plans & CI logs', description: 'Query Bamboo build results and failed job logs.', state: 'allow' },
      { id: 'bamboo-trigger', group: 'write', name: 'Manage connector & auth tokens', description: 'Updating connector endpoints requires explicit save.', state: 'ask' },
    ],
    skillIds: ['debugger', 'diagnose', 'summarize'],
  },
  sonarqube: {
    adapter: 'Enterprise Connector',
    overview: [
      'Fetch project quality gate statuses, code smells, coverage, and blocker issues.',
      'Attach quality gate verification evidence to Pull Request reviews.',
    ],
    permissions: [
      { id: 'sonar-read', group: 'read', name: 'Read quality gates & analysis metrics', description: 'Query SonarQube project status and issue severity breakdowns.', state: 'allow' },
      { id: 'sonar-cfg', group: 'write', name: 'Manage connector & project tokens', description: 'Token updates are stored encrypted on local database.', state: 'ask' },
    ],
    skillIds: ['debugger', 'summarize'],
  },
  jira: {
    adapter: 'Enterprise Connector',
    overview: [
      'Search existing issues and inspect sprint/ticket context.',
      'Create reviewable follow-up Jira issue drafts directly from Evidence Cases.',
    ],
    permissions: [
      { id: 'jira-read', group: 'read', name: 'Search & inspect Jira issues', description: 'Fetch linked ticket status and descriptions for context.', state: 'allow' },
      { id: 'jira-write', group: 'write', name: 'Create follow-up Jira issues', description: 'Submitting new Jira tickets always previews a draft first.', state: 'ask' },
    ],
    skillIds: ['summarize', 'explain'],
  },
  checkmarx: {
    adapter: 'Enterprise Connector',
    overview: [
      'Retrieve SCA dependency vulnerabilities and SAST scan summaries.',
      'Track high/critical security findings inside Code Review Evidence Cases.',
    ],
    permissions: [
      { id: 'cx-read', group: 'read', name: 'Read SCA/SAST scan findings', description: 'Fetch scan summaries and CVE remediation pointers.', state: 'allow' },
      { id: 'cx-cfg', group: 'write', name: 'Manage Checkmarx connector tokens', description: 'Token & CA bundle changes are validated before saving.', state: 'ask' },
    ],
    skillIds: ['debugger', 'diagnose', 'summarize'],
  },
  mcp: {
    adapter: 'MCP Protocol',
    overview: [
      'Register stdio or HTTP Model Context Protocol (MCP) tool servers.',
      'Probe server health and inspect dynamically discovered MCP tool schemas.',
      'Inspect and confirm read-only tool calls from Library.',
    ],
    permissions: [
      { id: 'mcp-probe', group: 'read', name: 'Probe servers & list discovered tools', description: 'Inspect tool names, descriptions, and input schemas.', state: 'allow' },
      { id: 'mcp-exec', group: 'write', name: 'Confirm read-only MCP tool calls', description: 'Run eligible tools manually against a trusted server with read-only credentials.', state: 'ask' },
    ],
    skillIds: ['debugger', 'diagnose', 'explain', 'summarize'],
  },
  'work-board': {
    adapter: 'Native Workspace',
    overview: [
      'Organize engineering work on a board-driven Kanban workflow where each column maps to a dedicated Role.',
      'Bind each Role to its own AI Provider, model override, system prompt, and isolated git worktree execution mode.',
    ],
    permissions: [
      { id: 'board-read', group: 'read', name: 'Read boards, cards & role run outputs', description: 'Inspect Kanban stages, card history, AI role outputs, and captured diffs.', state: 'allow' },
      { id: 'board-exec', group: 'write', name: 'Execute role agents & git worktrees', description: 'Stage runs obey per-role permissions and approval gates before transitions.', state: 'ask' },
    ],
    skillIds: ['debugger', 'linux-admin', 'explain', 'summarize'],
  },
};

export function getAppMetadata(appId: string): AppDetailMeta {
  return APP_METADATA[appId] ?? {
    adapter: 'Native Workspace',
    overview: ['Inspect connected endpoints and workspace capabilities.'],
    permissions: [],
    skillIds: [],
  };
}
