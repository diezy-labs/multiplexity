'use client';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { PageActions } from '@/components/PageHeader';
import Select from '@/components/Select';
import Dialog from '@/components/Dialog';
import ConfirmDialog, { type Confirmation } from '@/components/ConfirmDialog';
import OpenshiftLogsModal from '@/components/OpenshiftLogsModal';
import OpsPreviewDialog from '@/components/OpsPreviewDialog';
import { AppIcon, Badge, Button, Card, EmptyState, Pagination, PanelTabs, useSnackbar, type BadgeTone } from '@/components/ui';
import { executeOpsAction, openExternalUrl, requestOpsPreview, type OpsPreviewRequest, type OpsPreviewResponse } from '@/lib/ops-preview';

const OpenshiftTerminalModal = lazy(() => import('@/components/OpenshiftTerminalModal'));

type ResourceKind = 'pods' | 'deployments' | 'configmaps' | 'services' | 'routes' | 'events';

interface ClusterSummary {
  id: string;
  label: string;
  apiUrl: string;
  consoleUrl: string;
  authType: 'oauth_password' | 'token';
  idp: string;
  username: string;
  insecureTls: boolean;
  hasToken: boolean;
  environment?: string;
}

interface K8sMetadata {
  name: string;
  namespace?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
}

interface PodItem {
  metadata: K8sMetadata;
  spec?: {
    nodeName?: string;
    containers?: { name: string; image?: string }[];
  };
  status?: {
    phase?: string;
    podIP?: string;
    hostIP?: string;
    containerStatuses?: {
      name: string;
      ready?: boolean;
      restartCount?: number;
      state?: Record<string, { reason?: string }>;
    }[];
  };
}

interface DeploymentItem {
  kind?: string;
  metadata: K8sMetadata;
  spec?: {
    replicas?: number;
    strategy?: { type?: string };
    template?: { spec?: { containers?: { name: string; image?: string }[] } };
  };
  status?: {
    readyReplicas?: number;
    replicas?: number;
    availableReplicas?: number;
  };
}

interface ConfigMapItem {
  metadata: K8sMetadata;
  data?: Record<string, string>;
}

interface ServiceItem {
  metadata: K8sMetadata;
  spec?: {
    type?: string;
    clusterIP?: string;
    ports?: { name?: string; port: number; targetPort?: number | string; protocol?: string }[];
    selector?: Record<string, string>;
  };
}

interface RouteItem {
  metadata: K8sMetadata;
  spec?: {
    host?: string;
    path?: string;
    to?: { kind?: string; name?: string };
    port?: { targetPort?: number | string };
    tls?: { termination?: string };
  };
}

interface EventItem {
  metadata: K8sMetadata;
  reason?: string;
  message?: string;
  type?: string;
  count?: number;
  lastTimestamp?: string;
  eventTime?: string;
  involvedObject?: { kind?: string; name?: string };
}

type ResourceItem = PodItem & DeploymentItem & ConfigMapItem & ServiceItem & RouteItem & EventItem;

const field = 'ui-field w-full';
const PAGE_SIZE = 10;

const RESOURCE_TABS: { id: ResourceKind; label: string }[] = [
  { id: 'pods', label: 'Pods' },
  { id: 'deployments', label: 'Deployments' },
  { id: 'configmaps', label: 'ConfigMaps' },
  { id: 'services', label: 'Services' },
  { id: 'routes', label: 'Routes' },
  { id: 'events', label: 'Events' },
];

function podBadge(pod: PodItem): { label: string; tone: BadgeTone } {
  const waitingReason = pod.status?.containerStatuses?.find(c => c.state?.waiting?.reason)?.state?.waiting?.reason;
  const phase = waitingReason || pod.status?.phase || 'Unknown';
  if (phase === 'Running' || phase === 'Succeeded') {
    return { label: phase, tone: 'success' };
  }
  if (phase === 'Pending' || phase === 'ContainerCreating') {
    return { label: phase, tone: 'warning' };
  }
  return { label: phase, tone: 'danger' };
}

export default function OpenshiftPage() {
  const { notify } = useSnackbar();
  const navigate = useNavigate();
  const [clusters, setClusters] = useState<ClusterSummary[]>([]);
  const [activeClusterId, setActiveClusterId] = useState<string>('');
  const [editingClusterId, setEditingClusterId] = useState<string | undefined>(undefined);

  const [label, setLabel] = useState('');
  const [consoleUrl, setConsoleUrl] = useState('');
  const [apiUrl, setApiUrl] = useState('');
  const [authMode, setAuthMode] = useState<'token' | 'credentials'>('credentials');
  const [idp, setIdp] = useState('Local Login');
  const [token, setToken] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [insecureTls, setInsecureTls] = useState(false);
  const [environment, setEnvironment] = useState('');
  const [params] = useSearchParams();
  const connectFromLibrary = params.get('connect') === '1';
  const connectOnInitialLoad = useRef(connectFromLibrary);
  const [connectionOpen, setConnectionOpen] = useState(connectFromLibrary);

  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState('');
  const [kind, setKind] = useState<ResourceKind>('pods');
  const [items, setItems] = useState<ResourceItem[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [eventTypeFilter, setEventTypeFilter] = useState<'all' | 'Warning' | 'Normal'>('all');
  const [savingEventName, setSavingEventName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const [detailItem, setDetailItem] = useState<ResourceItem | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [cmEntries, setCmEntries] = useState<{ key: string; value: string }[]>([]);
  const [cmDeletedKeys, setCmDeletedKeys] = useState<string[]>([]);
  const [cmNewKey, setCmNewKey] = useState('');
  const [cmSaving, setCmSaving] = useState(false);
  const [cmError, setCmError] = useState('');

  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [opsPreview, setOpsPreview] = useState<{ request: OpsPreviewRequest; preview: OpsPreviewResponse['preview'] } | null>(null);
  const [logTarget, setLogTarget] = useState<{ pod: string; containers: string[] } | null>(null);
  const [execTarget, setExecTarget] = useState<{ pod: string; containers: string[] } | null>(null);

  const activeCluster = clusters.find(c => c.id === activeClusterId) ?? clusters[0];
  const connected = clusters.length > 0;

  const populateFormFromCluster = useCallback((cluster?: ClusterSummary) => {
    if (!cluster) {
      setEditingClusterId(undefined);
      setLabel('');
      setConsoleUrl('');
      setApiUrl('');
      setAuthMode('credentials');
      setIdp('Local Login');
      setUsername('');
      setPassword('');
      setToken('');
      setHasToken(false);
      setInsecureTls(false);
      setEnvironment('');
      return;
    }
    setEditingClusterId(cluster.id);
    setLabel(cluster.label);
    setConsoleUrl(cluster.consoleUrl);
    setApiUrl(cluster.apiUrl);
    setAuthMode(cluster.authType === 'token' ? 'token' : 'credentials');
    setIdp(cluster.idp || 'Local Login');
    setUsername(cluster.username || '');
    setPassword('');
    setToken('');
    setHasToken(cluster.hasToken);
    setInsecureTls(cluster.insecureTls);
    setEnvironment(cluster.environment || '');
  }, []);

  const loadClusters = useCallback(async () => {
    const res = await fetch('/api/openshift?entity=clusters');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const list = (data.clusters ?? []) as ClusterSummary[];
    setClusters(list);
    if (list.length > 0) {
      setActiveClusterId(prev => (prev && list.some(c => c.id === prev) ? prev : list[0].id));
      setConnectionOpen(connectOnInitialLoad.current);
    } else {
      setActiveClusterId('');
      setConnectionOpen(true);
    }
    connectOnInitialLoad.current = false;
    return list;
  }, []);

  const loadProjects = useCallback(async (targetClusterId = activeClusterId) => {
    if (!targetClusterId) return [];
    const res = await fetch(`/api/openshift?entity=projects&clusterId=${encodeURIComponent(targetClusterId)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    const names = ((data.items ?? []) as { metadata?: { name?: string } }[])
      .map(item => item.metadata?.name || '')
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    setProjects(names);
    setProject(prev => (prev && names.includes(prev) ? prev : names[0] || ''));
    return names;
  }, [activeClusterId]);

  const loadResources = useCallback(
    async (targetProject = project, targetKind = kind, targetClusterId = activeClusterId) => {
      if (!targetClusterId || !targetProject) {
        setItems([]);
        return;
      }
      setBusy(true);
      setMessage('');
      try {
        const res = await fetch(
          `/api/openshift?entity=${targetKind}&clusterId=${encodeURIComponent(targetClusterId)}&project=${encodeURIComponent(targetProject)}`,
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setItems((data.items ?? []) as ResourceItem[]);
      } catch (error) {
        setItems([]);
        setMessage(error instanceof Error ? error.message : 'Failed to load OpenShift resources.');
      } finally {
        setBusy(false);
      }
    },
    [activeClusterId, project, kind],
  );

  useEffect(() => {
    void loadClusters().catch(error => {
      setMessage(error instanceof Error ? error.message : 'Failed to load cluster list.');
    });
  }, [loadClusters]);

  useEffect(() => {
    if (!activeClusterId) return;
    setProjects([]);
    setProject('');
    setItems([]);
    void loadProjects(activeClusterId).catch(error => {
      setMessage(error instanceof Error ? error.message : 'Failed to load projects.');
    });
  }, [activeClusterId, loadProjects]);

  useEffect(() => {
    if (activeClusterId && project) {
      void loadResources(project, kind, activeClusterId);
    }
  }, [activeClusterId, project, kind, loadResources]);

  async function connect() {
    setBusy(true);
    setMessage('');
    try {
      const payload =
        authMode === 'credentials'
          ? { clusterId: editingClusterId, label, apiUrl, consoleUrl, username, password, idp, insecureTls, environment }
          : { clusterId: editingClusterId, label, apiUrl, consoleUrl, token, insecureTls, environment };
      const res = await fetch('/api/openshift', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setToken('');
      setPassword('');
      setConnectionOpen(false);
      await loadClusters();
      window.dispatchEvent(new Event('library-apps-changed'));
      if (data.cluster?.id) {
        setActiveClusterId(data.cluster.id);
      }
      notify({ message: `Connected to cluster ${data.cluster?.label || label}`, tone: 'success' });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Connection failed.');
    } finally {
      setBusy(false);
    }
  }

  function requestDeleteCluster(cluster: ClusterSummary) {
    setConfirmation({
      title: 'Delete Cluster',
      target: cluster.label,
      description: 'Remove this OpenShift cluster configuration from your account?',
      action: async () => {
        const res = await fetch(`/api/openshift?clusterId=${encodeURIComponent(cluster.id)}`, {
          method: 'DELETE',
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to delete cluster.');
        notify({ message: `Deleted cluster ${cluster.label}`, tone: 'success' });
        await loadClusters();
        window.dispatchEvent(new Event('library-apps-changed'));
      },
    });
  }

  function openDetail(item: ResourceItem) {
    setDetailItem(item);
    setShowRawJson(false);
    setCmError('');
    setCmNewKey('');
    setCmDeletedKeys([]);
    if (kind === 'configmaps') {
      setCmEntries(Object.entries(item.data ?? {}).map(([key, value]) => ({ key, value })));
    }
  }

  async function reloadConfigMap(name: string) {
    if (!project || !activeClusterId) return;
    setCmSaving(true);
    setCmError('');
    try {
      const res = await fetch(
        `/api/openshift?entity=configmap&clusterId=${encodeURIComponent(activeClusterId)}&project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      const refreshed = data.item as ResourceItem;
      setDetailItem(refreshed);
      setCmEntries(Object.entries(refreshed.data ?? {}).map(([key, value]) => ({ key, value })));
      setCmDeletedKeys([]);
      notify({ message: 'ConfigMap reloaded', tone: 'success' });
      await loadResources(project, 'configmaps', activeClusterId);
    } catch (err) {
      setCmError(err instanceof Error ? err.message : 'Failed to reload ConfigMap.');
    } finally {
      setCmSaving(false);
    }
  }

  async function saveConfigMap(name: string) {
    if (!project || !activeClusterId) return;
    setCmError('');
    try {
      const payloadData: Record<string, string | null> = {};
      for (const delKey of cmDeletedKeys) {
        payloadData[delKey] = null;
      }
      for (const entry of cmEntries) {
        if (!entry.key.trim()) continue;
        payloadData[entry.key.trim()] = entry.value;
      }
      const req: OpsPreviewRequest = {
        opType: 'ocp_configmap',
        clusterId: activeClusterId,
        clusterLabel: activeCluster?.label || '',
        namespace: project,
        target: name,
        kind: 'ConfigMap',
        diffPreview: Object.entries(payloadData)
          .map(([k, v]) => (v === null ? `- ${k}` : `+ ${k}=${v}`))
          .join('\n') || '(no key changes)',
        payload: { data: payloadData },
      };
      const preview = await requestOpsPreview(req);
      setOpsPreview({ request: req, preview });
    } catch (err) {
      setCmError(err instanceof Error ? err.message : 'ConfigMap preview denied.');
    }
  }

  function requestRolloutRestart(item: DeploymentItem) {
    const depName = item.metadata.name;
    const depKind = item.kind === 'DeploymentConfig' ? 'DeploymentConfig' : 'Deployment';
    const req: OpsPreviewRequest = {
      opType: 'ocp_rollout',
      clusterId: activeClusterId,
      clusterLabel: activeCluster?.label || '',
      namespace: project,
      target: depName,
      kind: depKind,
      payload: {},
    };
    void requestOpsPreview(req)
      .then((preview) => setOpsPreview({ request: req, preview }))
      .catch((err) => setMessage(err instanceof Error ? err.message : 'Preview denied.'));
  }

  async function executePreviewedOcpMutation() {
    if (!opsPreview) return;
    const req = opsPreview.request;
    setBusy(true);
    setCmSaving(true);
    setCmError('');
    try {
      const res = await executeOpsAction<ResourceItem>(req, opsPreview.preview.previewToken);
      const status = res.receipt?.status || 'recorded';
      if (!res.success) {
        const failure = res.receipt?.summary || `OpenShift action ended with status: ${status}`;
        const receiptId = res.receipt?.id;
        notify({
          message: failure,
          tone: status === 'timeout' || status === 'unknown' ? 'warning' : 'danger',
          receiptId,
          action: receiptId ? { label: 'View', onClick: () => navigate(`/activity?id=${encodeURIComponent(receiptId)}`) } : undefined,
        });
        throw new Error(failure);
      }
      setOpsPreview(null);
      if (req.opType === 'ocp_configmap') {
        if (res.result) setDetailItem(res.result);
        setCmDeletedKeys([]);
        notify({ message: 'ConfigMap saved', tone: 'success' });
        await loadResources(project, 'configmaps', activeClusterId);
      } else {
        notify({ message: `Rollout restart sent for ${req.target}`, tone: 'success' });
        await loadResources(project, 'deployments', activeClusterId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OpenShift action failed.';
      if (req.opType === 'ocp_configmap') setCmError(msg);
      else setMessage(msg);
    } finally {
      setBusy(false);
      setCmSaving(false);
    }
  }

  async function saveEventToCase(item: ResourceItem) {
    const eventName = item.metadata?.name || `${item.reason || 'event'}-${Date.now()}`;
    const targetObj = [item.involvedObject?.kind, item.involvedObject?.name].filter(Boolean).join('/');
    setSavingEventName(eventName);
    try {
      const created = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Event ${item.reason || eventName}`,
          serviceName: item.involvedObject?.name || eventName,
          environment: project || 'default',
          namespace: project || item.metadata?.namespace || 'default',
          workload: item.involvedObject?.name || eventName,
        }),
      });
      const caseData = (await created.json().catch(() => ({}))) as { case?: { id: string }; error?: string };
      if (!created.ok || !caseData.case?.id) {
        throw new Error(caseData.error || 'Failed to create Evidence Case.');
      }
      const evidenceRes = await fetch(`/api/cases/${encodeURIComponent(caseData.case.id)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'openshift_event',
          clusterLabel: activeCluster?.label || activeClusterId || 'default',
          namespace: project || item.metadata?.namespace || 'default',
          pod: item.involvedObject?.name || eventName,
          source: `/openshift/${project || 'default'}/events/${eventName}`,
          sourceTime: new Date().toISOString(),
          content: `[${item.type || 'Normal'}] ${item.reason || '-'} (${targetObj || '-'}): ${item.message || '-'}`,
        }),
      });
      if (!evidenceRes.ok) {
        throw new Error('Failed to attach OpenShift event evidence.');
      }
      notify({
        message: `Event saved to Evidence Case ${caseData.case.id}`,
        tone: 'success',
      });
    } catch (error) {
      notify({
        message: error instanceof Error ? error.message : 'Failed to save event to case.',
        tone: 'danger',
      });
    } finally {
      setSavingEventName('');
    }
  }

  const filteredItems = items.filter(item => {
    if (kind === 'events' && eventTypeFilter !== 'all') {
      const itemType = item.type === 'Warning' ? 'Warning' : 'Normal';
      if (itemType !== eventTypeFilter) return false;
    }
    return JSON.stringify([
      item.metadata?.name,
      item.spec?.host,
      item.status?.phase,
      item.spec?.clusterIP,
      item.type,
      item.reason,
      item.message,
      item.involvedObject?.name,
    ])
      .toLowerCase()
      .includes(search.toLowerCase());
  });

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedItems = filteredItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {confirmation && (
        <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(undefined)} />
      )}

      <PageActions>
        <div className="flex flex-wrap items-center gap-1.5">
          {(activeCluster?.consoleUrl || consoleUrl) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void openExternalUrl(activeCluster?.consoleUrl || consoleUrl)}
            >
              Open Console
              <AppIcon name="arrow-up-right" size={13} />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<AppIcon name="add-small" size={13} />}
            onClick={() => {
              populateFormFromCluster(undefined);
              setConnectionOpen(true);
            }}
          >
            Add Cluster
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (connectionOpen) {
                setConnectionOpen(false);
              } else {
                populateFormFromCluster(activeCluster);
                setConnectionOpen(true);
              }
            }}
          >
            Connection
          </Button>
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<AppIcon name="reload" size={13} className={busy ? 'animate-spin' : ''} />}
            disabled={busy || !connected || !project}
            onClick={() => void loadResources(project, kind, activeClusterId)}
          >
            Refresh
          </Button>
        </div>
      </PageActions>

      {connectionOpen && (
        <Card as="section" className="p-4 max-w-xl">
          <form
            onSubmit={event => {
              event.preventDefault();
              void connect();
            }}
            className="grid gap-3"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {editingClusterId ? 'Edit OpenShift Cluster' : 'Add OpenShift Cluster'}
              </h2>
              {editingClusterId && activeCluster && (
                <Button
                  size="sm"
                  variant="danger"
                  leadingIcon={<AppIcon name="trash" size={13} />}
                  onClick={() => requestDeleteCluster(activeCluster)}
                >
                  Delete Cluster
                </Button>
              )}
            </div>

            <label className="text-sm">
              Cluster Name / Label
              <input
                aria-label="Cluster Label"
                type="text"
                required
                className={`${field} mt-1`}
                value={label}
                onChange={event => setLabel(event.target.value)}
                placeholder="e.g. Nonprod App Cluster"
              />
            </label>
            <label className="text-sm">
              Web Console URL
              <input
                aria-label="OpenShift Console URL"
                type="url"
                required
                className={`${field} mt-1`}
                value={consoleUrl}
                onChange={event => setConsoleUrl(event.target.value)}
                placeholder="https://console-openshift-console.apps.cluster.internal"
              />
            </label>
            <label className="text-sm">
              Cluster API URL (optional, derived from Console URL)
              <input
                aria-label="OpenShift API URL"
                type="url"
                className={`${field} mt-1 font-mono`}
                value={apiUrl}
                onChange={event => setApiUrl(event.target.value)}
                placeholder="https://api.cluster.internal:6443"
              />
            </label>

            <PanelTabs
              ariaLabel="OpenShift login method"
              size="sm"
              value={authMode}
              onChange={setAuthMode}
              tabs={[
                { id: 'credentials', label: 'Local Login' },
                { id: 'token', label: 'Bearer Token' },
              ]}
            />

            <label className="block text-sm">
              Environment
              <input
                aria-label="OpenShift environment"
                className={`${field} mt-1`}
                value={environment}
                onChange={event => setEnvironment(event.target.value)}
                placeholder="e.g. staging (mutations blocked when empty or production)"
              />
            </label>

            {authMode === 'token' ? (
              <label className="text-sm">
                Bearer Token (`oc whoami -t`)
                <input
                  aria-label="OpenShift Bearer Token"
                  type="password"
                  autoComplete="off"
                  className={`${field} mt-1 font-mono`}
                  value={token}
                  onChange={event => setToken(event.target.value)}
                  placeholder={hasToken ? 'Token saved (leave blank to keep)' : 'sha256~...'}
                />
              </label>
            ) : (
              <div className="space-y-3">
                <label className="block text-sm">
                  Identity Provider
                  <input
                    aria-label="OpenShift Identity Provider"
                    type="text"
                    required
                    className={`${field} mt-1`}
                    value={idp}
                    onChange={event => setIdp(event.target.value)}
                    placeholder="Local Login"
                  />
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-sm">
                    Username
                    <input
                      aria-label="OpenShift Username"
                      type="text"
                      required
                      autoComplete="username"
                      className={`${field} mt-1`}
                      value={username}
                      onChange={event => setUsername(event.target.value)}
                    />
                  </label>
                  <label className="text-sm">
                    Password
                    <input
                      aria-label="OpenShift Password"
                      type="password"
                      required={!hasToken}
                      autoComplete="current-password"
                      className={`${field} mt-1`}
                      value={password}
                      onChange={event => setPassword(event.target.value)}
                      placeholder={hasToken ? 'Leave blank to keep token' : ''}
                    />
                  </label>
                </div>
              </div>
            )}

            <label className="text-xs flex items-center gap-2">
              <input
                type="checkbox"
                className="ui-checkbox ui-checkbox-sm"
                checked={insecureTls}
                onChange={event => setInsecureTls(event.target.checked)}
              />
              Allow lab/internal TLS certificates (development/nonprod only)
            </label>
            {insecureTls && (
              <div
                role="note"
                className="inline-flex items-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] px-3 py-1.5 text-xs text-[var(--ui-warning-fg)]"
              >
                <AppIcon name="warning" size={14} className="shrink-0" />
                <span>TLS verification disabled — lab / non-production use only.</span>
              </div>
            )}

            <Button variant="primary" type="submit" disabled={busy} className="justify-self-start">
              {busy ? 'Connecting…' : 'Connect'}
            </Button>
          </form>
        </Card>
      )}

      <div className="flex flex-wrap xl:flex-nowrap gap-2.5 items-center">
        {clusters.length > 0 && (
          <div className="w-40 sm:w-44 shrink-0">
            <Select
              aria-label="OpenShift Cluster"
              value={activeClusterId}
              disabled={busy}
              onChange={event => {
                setActiveClusterId(event.target.value);
                setPage(1);
              }}
              className={field}
            >
              {clusters.map(c => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </div>
        )}

        <div className="w-40 sm:w-44 shrink-0">
          <Select
            aria-label="OpenShift Project"
            value={project}
            disabled={!connected || !projects.length || busy}
            onChange={event => {
              setProject(event.target.value);
              setPage(1);
            }}
            className={field}
          >
            {!projects.length && <option value="">Select Project</option>}
            {projects.map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        </div>

        <div className="min-w-0 shrink">
          <PanelTabs
            ariaLabel="OpenShift Resources"
            size="sm"
            value={kind}
            onChange={next => {
              setKind(next);
              setSearch('');
              setPage(1);
            }}
            tabs={RESOURCE_TABS}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 ml-auto shrink-0">
          {kind === 'events' && (
            <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--ui-surface)] p-0.5" role="group" aria-label="Filter OpenShift events by severity">
              {(['all', 'Warning', 'Normal'] as const).map(filterOption => (
                <button
                  key={filterOption}
                  type="button"
                  onClick={() => {
                    setEventTypeFilter(filterOption);
                    setPage(1);
                  }}
                  aria-pressed={eventTypeFilter === filterOption}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    eventTypeFilter === filterOption
                      ? 'bg-[var(--ui-hover)] text-[var(--ui-text)]'
                      : 'bg-transparent text-[var(--ui-text-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]'
                  }`}
                >
                  {filterOption === 'all' ? 'All' : filterOption}
                </button>
              ))}
            </div>
          )}
          <input
            aria-label="Search OpenShift resources"
            value={search}
            onChange={event => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Search…"
            className={`${field} ui-field-sm w-44 xl:w-52 shrink-0`}
          />
        </div>
      </div>

      {message || busy ? (
        <p role="status" className="text-sm text-[var(--ui-text-muted)]">
          {busy ? 'Loading…' : message}
        </p>
      ) : null}

      <section aria-label="OpenShift resources list">
        {pagedItems.length > 0 ? (
          <ul className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)] divide-y divide-[color-mix(in_srgb,var(--ui-border)_70%,transparent)]">
            {pagedItems.map(item => {
              const name = item.metadata?.name || '';
              const badge = kind === 'pods' ? podBadge(item) : null;
              const containers = (item.spec?.containers ?? []).map(c => c.name);
              const restarts =
                kind === 'pods'
                  ? (item.status?.containerStatuses ?? []).reduce((sum, c) => sum + (c.restartCount ?? 0), 0)
                  : 0;
              const routeHref =
                kind === 'routes' && item.spec?.host
                  ? `${item.spec?.tls ? 'https' : 'http'}://${item.spec.host}${item.spec.path || ''}`
                  : '';

              return (
                <li
                  key={`${kind}-${name}`}
                  className="flex flex-wrap gap-3 px-3 py-3.5 items-center hover:bg-[var(--ui-hover)] transition-colors rounded-lg"
                >
                  <button
                    type="button"
                    onClick={() => openDetail(item)}
                    className="flex-1 min-w-0 text-left focus:outline-none"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="text-sm font-medium truncate">{name}</h2>
                      {badge && (
                        <Badge dot tone={badge.tone}>
                          {badge.label}
                        </Badge>
                      )}
                      {kind === 'routes' && item.spec?.tls && (
                        <Badge tone="neutral">
                          TLS ({item.spec.tls.termination || 'edge'})
                        </Badge>
                      )}
                    </div>

                    <p className="text-xs text-[var(--ui-text-muted)] font-mono break-all mt-1">
                      {kind === 'pods' &&
                        `IP: ${item.status?.podIP || '-'} · Node: ${item.spec?.nodeName || '-'} · Restarts: ${restarts}`}
                      {kind === 'deployments' &&
                        `Ready: ${item.status?.readyReplicas ?? 0}/${item.spec?.replicas ?? item.status?.replicas ?? 0} · Strategy: ${item.spec?.strategy?.type || 'RollingUpdate'}`}
                      {kind === 'configmaps' &&
                        `${Object.keys(item.data ?? {}).length} keys: ${Object.keys(item.data ?? {}).slice(0, 6).join(', ') || '-'}`}
                      {kind === 'services' &&
                        `${item.spec?.type || 'ClusterIP'} · ${item.spec?.clusterIP || '-'} · Ports: ${(item.spec?.ports ?? []).map(p => `${p.port}->${p.targetPort ?? p.port}/${p.protocol ?? 'TCP'}`).join(', ') || '-'}`}
                      {kind === 'routes' &&
                        `${routeHref || '-'} → ${item.spec?.to?.name || '-'}`}
                      {kind === 'events' &&
                        `[${item.type || 'Normal'}] ${item.reason || '-'} (${item.involvedObject?.kind || ''}/${item.involvedObject?.name || '-'}): ${item.message || '-'}`}
                    </p>
                  </button>

                  {kind === 'routes' && routeHref && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void openExternalUrl(routeHref)}
                    >
                      Open
                      <AppIcon name="arrow-up-right" size={13} />
                    </Button>
                  )}
                  {kind === 'pods' && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        leadingIcon={<AppIcon name="file" size={13} />}
                        onClick={() => setLogTarget({ pod: name, containers })}
                      >
                        Logs
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        leadingIcon={<AppIcon name="command-line" size={13} />}
                        onClick={() => setExecTarget({ pod: name, containers })}
                      >
                        Exec
                      </Button>
                    </>
                  )}
                  {kind === 'deployments' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      leadingIcon={<AppIcon name="reload" size={13} />}
                      onClick={() => requestRolloutRestart(item)}
                    >
                      Restart Rollout
                    </Button>
                  )}
                  {kind === 'events' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={savingEventName === name}
                      leadingIcon={<AppIcon name="file" size={13} />}
                      onClick={() => void saveEventToCase(item)}
                    >
                      {savingEventName === name ? 'Saving…' : 'Save to Case'}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    leadingIcon={<AppIcon name="file" size={13} />}
                    onClick={() => openDetail(item)}
                  >
                    {kind === 'configmaps' ? 'Edit / Detail' : 'Detail'}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)]">
            <EmptyState
              title={connected ? 'No resources in this project yet.' : 'Connect OpenShift API'}
              description={connected
                ? 'Switch projects or resource tabs to inspect cluster workloads.'
                : 'Connect an OpenShift cluster to view Pods, Deployments, ConfigMaps, Services, and Routes.'}
            />
          </div>
        )}
      </section>

      <Pagination
        page={safePage}
        totalItems={filteredItems.length}
        pageSize={PAGE_SIZE}
        onPageChange={setPage}
        itemLabel={kind}
      />

      {logTarget && (
        <OpenshiftLogsModal
          clusterId={activeClusterId}
          project={project}
          pod={logTarget.pod}
          containers={logTarget.containers}
          onClose={() => setLogTarget(null)}
        />
      )}

      {execTarget && (
        <Suspense fallback={null}>
          <OpenshiftTerminalModal
            clusterId={activeClusterId}
            project={project}
            pod={execTarget.pod}
            containers={execTarget.containers}
            onClose={() => setExecTarget(null)}
          />
        </Suspense>
      )}

      {detailItem && (
        <Dialog
          title={`${kind === 'configmaps' ? 'ConfigMap' : 'Detail'} — ${detailItem.metadata?.name}`}
          onClose={() => setDetailItem(null)}
          className="max-w-4xl"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ui-text-muted)] border-b border-[var(--ui-border)] pb-3">
              <div className="flex flex-wrap gap-3 font-mono">
                <span>Namespace: <strong className="text-[var(--ui-text)]">{detailItem.metadata?.namespace || project}</strong></span>
                {detailItem.metadata?.creationTimestamp && (
                  <span>Created: <strong className="text-[var(--ui-text)]">{new Date(detailItem.metadata.creationTimestamp).toLocaleString()}</strong></span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {kind === 'deployments' && (
                  <Button
                    size="sm"
                    leadingIcon={<AppIcon name="reload" size={13} />}
                    onClick={() => requestRolloutRestart(detailItem)}
                  >
                    Restart Rollout
                  </Button>
                )}
                {kind === 'configmaps' && (
                  <Button
                    size="sm"
                    leadingIcon={<AppIcon name="reload" size={13} className={cmSaving ? 'animate-spin' : ''} />}
                    disabled={cmSaving}
                    onClick={() => void reloadConfigMap(detailItem.metadata.name)}
                  >
                    Reload
                  </Button>
                )}
                <Button size="sm" onClick={() => setShowRawJson(v => !v)}>
                  {showRawJson ? 'Summary' : 'Raw JSON'}
                </Button>
              </div>
            </div>

            {showRawJson ? (
              <pre className="max-h-[60dvh] overflow-auto rounded-xl border border-[var(--ui-border)] bg-[var(--ui-surface-subtle)] p-4 text-xs font-mono whitespace-pre-wrap break-all">
                {JSON.stringify(detailItem, null, 2)}
              </pre>
            ) : kind === 'configmaps' ? (
              <div className="space-y-4">
                {cmError && (
                  <p role="alert" className="text-xs text-[var(--ui-danger-fg)]">
                    {cmError}
                  </p>
                )}
                <div className="space-y-3 max-h-[52dvh] overflow-y-auto pr-1">
                  {cmEntries.map((entry, idx) => (
                    <div key={entry.key} className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono font-semibold text-[var(--ui-accent)]">{entry.key}</span>
                        <button
                          type="button"
                          aria-label={`Delete key ${entry.key}`}
                          onClick={() => {
                            setCmDeletedKeys(prev => [...prev, entry.key]);
                            setCmEntries(prev => prev.filter((_, i) => i !== idx));
                          }}
                          className="icon-action text-[var(--ui-danger-fg)]"
                        >
                          <AppIcon name="trash" size={14} />
                        </button>
                      </div>
                      <textarea
                        aria-label={`Value ${entry.key}`}
                        rows={Math.min(Math.max(entry.value.split('\n').length, 2), 10)}
                        value={entry.value}
                        onChange={e =>
                          setCmEntries(prev =>
                            prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row)),
                          )
                        }
                        className="ui-field ui-textarea w-full font-mono text-xs"
                      />
                    </div>
                  ))}
                  {!cmEntries.length && (
                    <p className="text-xs text-[var(--ui-text-muted)]">This ConfigMap has no data keys yet.</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--ui-border)]">
                  <input
                    aria-label="New key"
                    value={cmNewKey}
                    onChange={e => setCmNewKey(e.target.value)}
                    placeholder="New key (e.g. application.properties)"
                    className="ui-field flex-1 min-w-[200px] font-mono text-xs"
                  />
                  <Button
                    size="sm"
                    leadingIcon={<AppIcon name="add-small" size={13} />}
                    disabled={!cmNewKey.trim() || cmEntries.some(e => e.key === cmNewKey.trim())}
                    onClick={() => {
                      setCmEntries(prev => [...prev, { key: cmNewKey.trim(), value: '' }]);
                      setCmDeletedKeys(prev => prev.filter(k => k !== cmNewKey.trim()));
                      setCmNewKey('');
                    }}
                  >
                    Add Key
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    leadingIcon={<AppIcon name="check" size={13} />}
                    disabled={cmSaving}
                    onClick={() => void saveConfigMap(detailItem.metadata.name)}
                    className="ml-auto"
                  >
                    {cmSaving ? 'Saving…' : 'Save'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                {kind === 'pods' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-1">
                      <p className="text-[var(--ui-text-muted)]">Status &amp; Network</p>
                      <p className="font-mono">Phase: {detailItem.status?.phase || '-'}</p>
                      <p className="font-mono">Pod IP: {detailItem.status?.podIP || '-'}</p>
                      <p className="font-mono">Host IP: {detailItem.status?.hostIP || '-'}</p>
                      <p className="font-mono">Node: {detailItem.spec?.nodeName || '-'}</p>
                    </div>
                    <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-1">
                      <p className="text-[var(--ui-text-muted)]">Containers</p>
                      {(detailItem.spec?.containers ?? []).map(c => (
                        <p key={c.name} className="font-mono break-all">
                          {c.name}: {c.image}
                        </p>
                      ))}
                    </div>
                  </div>
                )}

                {kind === 'deployments' && (
                  <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-1.5 font-mono">
                    <p>Kind: {detailItem.kind || 'Deployment'}</p>
                    <p>Replicas: {detailItem.status?.readyReplicas ?? 0} ready / {detailItem.spec?.replicas ?? 0} desired</p>
                    <p>Strategy: {detailItem.spec?.strategy?.type || 'RollingUpdate'}</p>
                    {(detailItem.spec?.template?.spec?.containers ?? []).map(c => (
                      <p key={c.name} className="break-all">Container {c.name}: {c.image}</p>
                    ))}
                  </div>
                )}

                {kind === 'services' && (
                  <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-1.5 font-mono">
                    <p>Type: {detailItem.spec?.type || 'ClusterIP'}</p>
                    <p>Cluster IP: {detailItem.spec?.clusterIP || '-'}</p>
                    <p>Ports: {(detailItem.spec?.ports ?? []).map(p => `${p.name || ''} ${p.port}->${p.targetPort ?? p.port}/${p.protocol ?? 'TCP'}`).join(', ') || '-'}</p>
                    {detailItem.spec?.selector && (
                      <p>Selector: {Object.entries(detailItem.spec.selector).map(([k, v]) => `${k}=${v}`).join(', ')}</p>
                    )}
                  </div>
                )}

                {kind === 'routes' && (
                  <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-1.5 font-mono">
                    <p>Host: {detailItem.spec?.host || '-'}</p>
                    <p>Path: {detailItem.spec?.path || '/'}</p>
                    <p>Target: {detailItem.spec?.to?.kind || 'Service'} / {detailItem.spec?.to?.name || '-'}</p>
                    <p>TLS: {detailItem.spec?.tls?.termination || 'None'}</p>
                  </div>
                )}

                {detailItem.metadata?.labels && (
                  <div className="rounded-xl border border-[var(--ui-border)] p-3">
                    <p className="text-[var(--ui-text-muted)] mb-2">Labels</p>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(detailItem.metadata.labels).map(([k, v]) => (
                        <span key={k} className="rounded-md bg-[var(--ui-surface-subtle)] px-2 py-0.5 font-mono">
                          {k}={v}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}
      {opsPreview && (
        <OpsPreviewDialog
          title={`Preview & Confirm ${opsPreview.request.kind}`}
          preview={opsPreview.preview}
          targetLabel={`${opsPreview.preview.clusterLabel || activeCluster?.label || 'OpenShift'} · ${opsPreview.preview.namespace ? `${opsPreview.preview.namespace} / ` : ''}${opsPreview.preview.target}`}
          method={opsPreview.request.method}
          busy={busy || cmSaving}
          onConfirm={() => void executePreviewedOcpMutation()}
          onClose={() => setOpsPreview(null)}
        />
      )}
    </div>
  );
}
