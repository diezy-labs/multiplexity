'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AIRunPanel from '@/components/AIRunPanel';
import Dialog from '@/components/Dialog';
import MarkdownOutput from '@/components/MarkdownOutput';
import Select from '@/components/Select';
import { AppContainer, AppIcon, Badge, Button, Card, Checkbox, EmptyState, InlineCarousel, Skeleton } from '@/components/ui';
import { useChatReveal } from '@/hooks/useChatReveal';
import { readChatResponse } from '@/lib/ai/chat-stream-client';
import type { ProgressStage } from '@/lib/ai/stream-events';
import type { RunStep } from '@/components/RunTimeline';
import { openExternalUrl, opsDenialMessage } from '@/lib/ops-preview';

interface EvidenceCase {
  id: string;
  title: string;
  service_name: string;
  environment: string;
  namespace_name: string;
  workload_name: string;
  repo_path: string;
  revision: string;
  evidence_count?: number;
}

interface EvidenceItem {
  id: string;
  case_id: string;
  source_type: string;
  cluster_label: string;
  namespace_name: string;
  pod_name: string;
  source_url: string;
  source_time: string;
  redaction_status: string;
  content: string;
  metadata_json?: string;
}

interface ConnectorSummary {
  id: string;
  kind: 'bamboo' | 'sonarqube' | 'jira' | 'bitbucket' | 'ghes' | 'checkmarx' | 'confluent';
  label: string;
  baseUrl: string;
  enabled: boolean;
  lastStatus: string;
}

interface PreviewData {
  destination: { provider: string; model: string };
  redactedPayload: string;
  totalChars: number;
  promptInjectionGuard: string;
  evidenceRefs: { id: string; sourceType: string; pod: string; sourceTime: string }[];
}

interface CheckmarxFinding {
  findingId?: string;
  scanner?: string;
  severity?: string;
  ruleId?: string;
  ecosystem?: string;
  packageName?: string;
  installedVersion?: string;
  fixedVersion?: string;
  lockfileMatch?: LockfileMatch | null;
  lockfilePath?: string;
  file?: string;
  line?: number;
  dedupKey?: string;
  sarifMatchItemId?: string | null;
}

interface JiraIssueResult {
  key: string;
  summary: string;
  status: string;
  assignee?: string;
  priority?: string;
  updatedAt?: string;
  url?: string;
}

function parseEvidenceMeta(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function revisionsMismatch(caseRev?: string, targetSha?: string): boolean {
  const c = (caseRev || '').trim();
  const t = (targetSha || '').trim();
  if (!c || !t) return false;
  return !c.startsWith(t) && !t.startsWith(c);
}

function severityTone(severity?: string): 'danger' | 'warning' | 'neutral' {
  const s = (severity || '').toLowerCase();
  if (s === 'critical' || s === 'high') return 'danger';
  if (s === 'medium') return 'warning';
  return 'neutral';
}

/** Same enum as the API (`lockfileMatch`); null or absent means no local repo is linked. */
export type LockfileMatch = 'matched' | 'version_mismatch' | 'not_found';

export function lockfileBadgeInfo(
  match?: LockfileMatch | null,
  lockfilePath?: string | null,
): { label: string; tone: 'success' | 'warning' | 'neutral'; icon: 'check-circle' | 'warning' | 'info' } {
  const where = lockfilePath ? ` (${lockfilePath})` : '';
  switch (match) {
    case 'matched':
      return { label: `Matched${where}`, tone: 'success', icon: 'check-circle' };
    case 'version_mismatch':
      return { label: `Version mismatch${where}`, tone: 'warning', icon: 'warning' };
    case 'not_found':
      return { label: `Not in lockfile${where}`, tone: 'warning', icon: 'warning' };
    default:
      return { label: 'No Local Repo Linked', tone: 'neutral', icon: 'info' };
  }
}

function buildCodeReviewLink(meta: Record<string, unknown>, sourceUrl: string, caseId: string): string {
  const kind = typeof meta.kind === 'string' ? meta.kind : '';
  const prNumber = typeof meta.prNumber === 'number' || typeof meta.prNumber === 'string' ? String(meta.prNumber) : '';
  let owner = typeof meta.owner === 'string' ? meta.owner : '';
  let repo = typeof meta.repo === 'string' ? meta.repo : '';
  const urlStr = (typeof meta.url === 'string' ? meta.url : sourceUrl) || '';
  if (!owner || !repo) {
    const bb = urlStr.match(/\/projects\/([^/]+)\/repos\/([^/]+)\/pull-requests\/(\d+)/i);
    const gh = urlStr.match(/\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
    if (bb) {
      owner = owner || bb[1];
      repo = repo || bb[2];
    } else if (gh) {
      owner = owner || gh[1];
      repo = repo || gh[2];
    }
  }
  const params = new URLSearchParams();
  if (kind === 'bitbucket') params.set('source', 'bitbucket');
  if (owner && repo && prNumber) params.set('pr', `${owner}/${repo}/${prNumber}`);
  params.set('caseId', caseId);
  return `/code-review?${params.toString()}`;
}

function buildFindingFixPrompt(item: EvidenceItem, meta: Record<string, unknown>, activeCase: EvidenceCase): string {
  const findings = Array.isArray(meta.findings) ? (meta.findings as CheckmarxFinding[]) : [];
  const summaryLines = findings.slice(0, 5).map((f) => {
    const pkg = f.packageName
      ? `${f.packageName}@${f.installedVersion || '?'} -> ${f.fixedVersion || 'latest'}`
      : `${f.file || 'source'}${f.line ? `:${f.line}` : ''}`;
    return `- [${(f.severity || 'unknown').toUpperCase()}] ${f.ruleId || f.findingId || 'finding'}: ${pkg} (lockfile: ${f.lockfileMatch || 'unknown'})`;
  });
  return [
    `Propose a minimal safe fix for the selected ${item.source_type} finding(s) in repo "${activeCase.repo_path || 'linked workspace'}" at revision "${activeCase.revision || 'HEAD'}".`,
    summaryLines.length ? summaryLines.join('\n') : item.content.slice(0, 400),
  ].join('\n');
}

function extractProposal(text: string): { diff?: string; path?: string; content?: string } {
  const diffMatch = text.match(/```diff\s*([\s\S]*?)```/);
  if (diffMatch?.[1]?.trim()) {
    return { diff: diffMatch[1].trim() };
  }
  const jsonMatch = text.match(/```json\s*([\s\S]*?)```/);
  if (jsonMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonMatch[1]) as { patches?: { path?: string; content?: string }[] };
      const first = parsed.patches?.[0];
      if (first?.path && typeof first.content === 'string') {
        return { path: first.path, content: first.content };
      }
    } catch {
      // ignore invalid json block
    }
  }
  return {};
}

export default function InvestigatePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCaseId = searchParams.get('caseId') || '';

  const [cases, setCases] = useState<EvidenceCase[]>([]);
  const [selectedCase, setSelectedCase] = useState<EvidenceCase | null>(null);
  const [items, setItems] = useState<EvidenceItem[]>([]);
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [clusters, setClusters] = useState<{ id: string; label: string }[]>([]);
  const [restartClusterId, setRestartClusterId] = useState('');
  const [restartOutcome, setRestartOutcome] = useState<string>('');
  const [aiProviders, setAiProviders] = useState<{ provider: string; model: string; configured?: boolean; profile?: { label?: string; enabled?: boolean } }[]>([]);
  const [jiraDrafts, setJiraDrafts] = useState<{ id: string; project_key: string; summary: string; body: string; acceptance_criteria: string; status: string; issue_key?: string }[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [caseError, setCaseError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [environment, setEnvironment] = useState('staging');
  const [namespace, setNamespace] = useState('');
  const [workload, setWorkload] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [revision, setRevision] = useState('');

  const [aiPrompt, setAiPrompt] = useState('Analyze the root cause from selected evidence, separate facts from hypotheses, and propose a patch.');
  const [aiProvider, setAiProvider] = useState('openai');
  const [previewData, setPreviewData] = useState<PreviewData | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiStage, setAiStage] = useState<ProgressStage>('connecting');
  const [aiSteps, setAiSteps] = useState<RunStep[]>([]);
  const [aiAnswer, setAiAnswer] = useState('');
  const [aiArtifact, setAiArtifact] = useState('');
  const aiAbort = useRef<AbortController | null>(null);
  const reveal = useChatReveal();

  const [sarifOpen, setSarifOpen] = useState(false);
  const [sarifText, setSarifText] = useState('');

  const [ciConnectorId, setCiConnectorId] = useState('');
  const [ciRunKey, setCiRunKey] = useState('');

  const [jiraLookupConnectorId, setJiraLookupConnectorId] = useState('');
  const [jiraQuery, setJiraQuery] = useState('');
  const [jiraResults, setJiraResults] = useState<JiraIssueResult[]>([]);
  const [jiraLookupError, setJiraLookupError] = useState('');

  const [jiraOpen, setJiraOpen] = useState(false);
  const [jiraProject, setJiraProject] = useState('');
  const [jiraSummary, setJiraSummary] = useState('');
  const [jiraBody, setJiraBody] = useState('');
  const [jiraAc, setJiraAc] = useState('');
  const [jiraConnectorId, setJiraConnectorId] = useState('');

  const [restartOpen, setRestartOpen] = useState(false);
  const [restartPreview, setRestartPreview] = useState<{
    clusterId: string;
    cluster: string;
    namespace: string;
    workload: string;
    kind: string;
    environment: string;
    isProd: boolean;
    policyAllowed: boolean;
    impact: string;
    previewToken: string;
  } | null>(null);

  const loadList = useCallback(async () => {
    const [casesRes, connRes, ocpRes, aiRes] = await Promise.all([
      fetch('/api/cases'),
      fetch('/api/connectors'),
      fetch('/api/openshift?entity=clusters'),
      fetch('/api/ai/settings'),
    ]);
    if (casesRes.ok) {
      const data = await casesRes.json();
      setCases(data.cases || []);
    }
    if (connRes.ok) {
      const data = await connRes.json();
      setConnectors(data.connectors || []);
    }
    if (ocpRes.ok) {
      const data = await ocpRes.json();
      const list = (data.clusters || []) as { id: string; label: string }[];
      setClusters(list);
      setRestartClusterId((prev) => (prev && list.some((c) => c.id === prev) ? prev : list[0]?.id || ''));
    }
    if (aiRes.ok) {
      const data = await aiRes.json();
      const list = (data.connections || []) as { provider: string; model: string; configured?: boolean; profile?: { label?: string; enabled?: boolean } }[];
      setAiProviders(list);
      if (data.provider) setAiProvider(data.provider);
    }
  }, []);

  const loadCase = useCallback(async (id: string) => {
    if (!id) {
      setSelectedCase(null);
      setItems([]);
      setJiraDrafts([]);
      setCaseError('');
      return;
    }
    setLoading(true);
    setCaseError('');
    try {
      const [res, draftsRes] = await Promise.all([
        fetch(`/api/cases/${encodeURIComponent(id)}`),
        fetch(`/api/cases/${encodeURIComponent(id)}/jira-drafts`),
      ]);
      const data = await res.json().catch(() => ({}));
      if (res.status === 404) {
        setSelectedCase(null);
        setItems([]);
        setCaseError('Case not found or has been deleted.');
        return;
      }
      if (res.status === 401 || res.status === 403) {
        setSelectedCase(null);
        setItems([]);
        setCaseError('Your account does not have permission to open this case.');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to load case.');
      setSelectedCase(data.case);
      setItems(data.items || []);
      setSelectedIds((data.items || []).slice(0, 3).map((i: EvidenceItem) => i.id));
      if (draftsRes.ok) {
        const dData = await draftsRes.json().catch(() => ({}));
        setJiraDrafts(dData.drafts || []);
      }
    } catch (err) {
      setCaseError(err instanceof Error ? err.message : 'Failed to load case.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList().finally(() => {
      if (!activeCaseId) setLoading(false);
    });
  }, [loadList, activeCaseId]);

  useEffect(() => {
    if (activeCaseId) void loadCase(activeCaseId);
  }, [activeCaseId, loadCase]);

  useEffect(() => () => aiAbort.current?.abort(), []);

  const readConnectors = useMemo(
    () =>
      connectors.filter(
        (c) =>
          c.enabled &&
          ['bamboo', 'sonarqube', 'bitbucket', 'ghes', 'checkmarx'].includes(c.kind),
      ),
    [connectors],
  );
  const activeJiraConnectors = useMemo(
    () => connectors.filter((c) => c.enabled && c.kind === 'jira'),
    [connectors],
  );
  const selectedCiConnector = useMemo(
    () => readConnectors.find((c) => c.id === ciConnectorId) ?? null,
    [readConnectors, ciConnectorId],
  );
  const effectiveJiraLookupId = useMemo(
    () => (jiraLookupConnectorId && activeJiraConnectors.some((c) => c.id === jiraLookupConnectorId)
      ? jiraLookupConnectorId
      : activeJiraConnectors[0]?.id || ''),
    [activeJiraConnectors, jiraLookupConnectorId],
  );
  const proposal = useMemo(() => extractProposal(aiAnswer), [aiAnswer]);

  async function createCase(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          serviceName,
          environment,
          namespace,
          workload,
          repoPath,
          revision,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create case.');
      setNewOpen(false);
      setTitle('');
      await loadList();
      setSearchParams({ caseId: data.case.id });
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to create case.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteItem(itemId: string) {
    if (!selectedCase) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/cases/${encodeURIComponent(selectedCase.id)}/evidence/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) throw new Error('Failed to delete evidence.');
      await loadCase(selectedCase.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to delete evidence.');
    } finally {
      setBusy(false);
    }
  }

  async function requestAiPreview(overrideIds?: string[], overridePrompt?: string) {
    if (!selectedCase) return;
    const evidenceIds = overrideIds ?? selectedIds;
    const message = overridePrompt ?? aiPrompt;
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await fetch('/api/ai/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: aiProvider,
          caseId: selectedCase.id,
          evidenceIds,
          message,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate preview.');
      setPreviewData(data);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to generate preview.');
    } finally {
      setBusy(false);
    }
  }

  function sendFindingToAiFix(item: EvidenceItem, meta: Record<string, unknown>) {
    if (!selectedCase) return;
    const prompt = buildFindingFixPrompt(item, meta, selectedCase);
    setSelectedIds([item.id]);
    setAiPrompt(prompt);
    void requestAiPreview([item.id], prompt);
  }

  async function runAiChat() {
    if (!selectedCase || !previewData || aiBusy) return;
    const abort = new AbortController();
    aiAbort.current = abort;
    setPreviewData(null);
    setAiBusy(true);
    setAiAnswer('');
    setAiArtifact('');
    setAiSteps([]);
    reveal.reset();
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          provider: aiProvider,
          message: aiPrompt,
          caseId: selectedCase.id,
          evidenceIds: selectedIds,
          model: '',
          effort: 'default',
          permission: 'ask',
          approved: true,
          sources: [],
          attachments: [],
          skill: 'diagnose',
        }),
      });
      const data = await readChatResponse(res, (event) => {
        if (event.type === 'delta') reveal.append(event.text);
        else if (event.type === 'status') {
          setAiStage(event.stage);
          setAiSteps((prev) =>
            [...prev, { stage: event.stage, at: new Date().toISOString() }].slice(-100),
          );
        }
      });
      await reveal.finish(data.message);
      setAiAnswer(data.message);
      setAiArtifact(data.artifact || '');
    } catch (err) {
      setStatusMessage(
        abort.signal.aborted
          ? 'AI request canceled.'
          : err instanceof Error
            ? err.message
            : 'AI analysis failed.',
      );
    } finally {
      setAiBusy(false);
      reveal.reset();
      aiAbort.current = null;
    }
  }

  async function saveSummaryArtifact() {
    if (!selectedCase || !previewData) return;
    setBusy(true);
    try {
      const name = `artifacts/case-${selectedCase.id.slice(0, 8)}-${Date.now()}.md`;
      const content = [
        `# Case Summary: ${selectedCase.title}`,
        `- Service: ${selectedCase.service_name || '-'} (${selectedCase.environment || '-'})`,
        `- Evidence: ${previewData.evidenceRefs.map((r) => r.id).join(', ') || '-'}`,
        '',
        '## Redacted Excerpt',
        '```text',
        previewData.redactedPayload.slice(0, 8000),
        '```',
      ].join('\n');
      const res = await fetch('/api/artifacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, content }),
      });
      if (!res.ok) throw new Error('Failed to save Artifact.');
      setPreviewData(null);
      setStatusMessage(`Artifact saved: ${name}`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to save Artifact.');
    } finally {
      setBusy(false);
    }
  }

  async function submitSarif(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCase) return;
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/import-sarif`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sarif: sarifText, revision: selectedCase.revision }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'SARIF import failed.');
      setSarifOpen(false);
      setSarifText('');
      setStatusMessage(`Imported SARIF: ${data.imported} new, ${data.duplicates} duplicates.`);
      await loadCase(selectedCase.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'SARIF import failed.');
    } finally {
      setBusy(false);
    }
  }

  async function fetchCiRun(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCase || !ciConnectorId || !ciRunKey) return;
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/ci-run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectorId: ciConnectorId, runKey: ciRunKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch evidence.');
      setCiRunKey('');
      const dedupText = typeof data.duplicatesSkipped === 'number' && data.duplicatesSkipped > 0
        ? ` (${data.duplicatesSkipped} SARIF duplicates skipped)`
        : '';
      setStatusMessage(`Evidence added from ${data.sourceUrl}${dedupText}`);
      await loadCase(selectedCase.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to fetch evidence.');
    } finally {
      setBusy(false);
    }
  }

  async function lookupJiraIssues(e: React.FormEvent) {
    e.preventDefault();
    const query = jiraQuery.trim();
    if (!effectiveJiraLookupId || !query) return;
    setBusy(true);
    setJiraLookupError('');
    try {
      const isIssueKey = /^[A-Z][A-Z0-9_]+-\d+$/i.test(query);
      const res = await fetch(`/api/connectors/${encodeURIComponent(effectiveJiraLookupId)}/jira/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isIssueKey ? { issueKey: query.toUpperCase() } : { jql: query }),
      });
      const data = (await res.json().catch(() => ({}))) as { issues?: JiraIssueResult[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Jira lookup failed.');
      setJiraResults(Array.isArray(data.issues) ? data.issues : []);
    } catch (err) {
      setJiraLookupError(err instanceof Error ? err.message : 'Jira lookup failed.');
    } finally {
      setBusy(false);
    }
  }

  async function attachJiraIssueToCase(issue: JiraIssueResult) {
    if (!selectedCase) return;
    setBusy(true);
    setStatusMessage('');
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'note',
          clusterLabel: 'jira',
          namespace: 'jira',
          pod: issue.key,
          source: issue.url || issue.key,
          sourceTime: issue.updatedAt || new Date().toISOString(),
          content: `[${issue.key}] ${issue.summary}\nStatus: ${issue.status}${issue.assignee ? ` · Assignee: ${issue.assignee}` : ''}${issue.priority ? ` · Priority: ${issue.priority}` : ''}`,
          metadata: {
            kind: 'jira_issue',
            ...issue,
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to attach Jira issue.');
      setStatusMessage(`Attached Jira issue ${issue.key} to case.`);
      await loadCase(selectedCase.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to attach Jira issue.');
    } finally {
      setBusy(false);
    }
  }

  async function saveJiraDraft(submitRemote: boolean) {
    if (!selectedCase) return;
    setBusy(true);
    setStatusMessage('');
    try {
      const links = items.filter((i) => selectedIds.includes(i.id)).map((i) => i.source_url || i.id);
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/jira-drafts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectKey: jiraProject,
          summary: jiraSummary,
          body: jiraBody,
          acceptanceCriteria: jiraAc,
          evidenceLinks: links,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save Jira draft.');
      if (submitRemote && jiraConnectorId) {
        const sub = await fetch(
          `/api/cases/${encodeURIComponent(selectedCase.id)}/jira-drafts/${encodeURIComponent(data.draft.id)}/submit`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ connectorId: jiraConnectorId }),
          },
        );
        const subData = await sub.json();
        if (!sub.ok) throw new Error(subData.error || 'Jira submission failed.');
        setStatusMessage(`Jira issue created: ${subData.issueKey}`);
      } else {
        setStatusMessage('Jira draft saved locally.');
      }
      setJiraOpen(false);
      await loadCase(selectedCase.id);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Failed to process Jira draft.');
    } finally {
      setBusy(false);
    }
  }

  // The token is bound to the cluster, so changing the cluster asks the API for a new preview.
  async function openRestartPreview(clusterId: string = restartClusterId) {
    if (!selectedCase) return;
    setRestartOpen(true);
    if (!clusterId) {
      setRestartPreview(null);
      return;
    }
    setBusy(true);
    setStatusMessage('');
    try {
      const activeCluster = clusters.find((c) => c.id === clusterId);
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/restart/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clusterId,
          clusterLabel: activeCluster?.label || '',
          namespace: selectedCase.namespace_name || 'default',
          workload: selectedCase.workload_name || selectedCase.service_name || 'app',
          kind: 'Deployment',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Target denied.');
      setRestartClusterId(clusterId);
      setRestartPreview({ ...data.preview, previewToken: data.previewToken });
    } catch (err) {
      setRestartPreview(null);
      setRestartOpen(false);
      setStatusMessage(err instanceof Error ? err.message : 'Restart preview denied.');
    } finally {
      setBusy(false);
    }
  }

  async function executeRestart() {
    if (!selectedCase || !restartPreview) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(selectedCase.id)}/restart/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clusterId: restartPreview.clusterId,
          clusterLabel: restartPreview.cluster,
          namespace: restartPreview.namespace,
          workload: restartPreview.workload,
          kind: restartPreview.kind,
          previewToken: restartPreview.previewToken,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(opsDenialMessage(data, 'Restart failed.'));
      const outcome = String(data.receipt?.status || 'recorded');
      setRestartOutcome(outcome);
      setRestartPreview(null);
      setRestartOpen(false);
      setStatusMessage(`Receipt recorded (${outcome}).`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Restart failed.');
    } finally {
      setBusy(false);
    }
  }

  function stashProposalForWorkspace() {
    if (!selectedCase || (!proposal.diff && !proposal.path)) return;
    try {
      sessionStorage.setItem(
        'multiplexity-workspace-draft',
        JSON.stringify({
          caseId: selectedCase.id,
          repo: selectedCase.repo_path,
          rev: selectedCase.revision,
          diff: proposal.diff || '',
          patchPath: proposal.path || '',
          patchContent: proposal.content || '',
        }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  function closeRestart() {
    setRestartOpen(false);
    setRestartPreview(null);
  }

  const restartBlocked = restartPreview ? restartPreview.isProd || !restartPreview.policyAllowed : false;

  const workspaceChangeHref = useMemo(() => {
    if (!selectedCase) return '/workspace?tab=changes';
    const p = new URLSearchParams({
      tab: 'changes',
      caseId: selectedCase.id,
      repo: selectedCase.repo_path,
      rev: selectedCase.revision,
    });
    return `/workspace?${p.toString()}`;
  }, [selectedCase]);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Cases &amp; Evidence</h2>
          <p className="text-xs text-[var(--ui-text-muted)]">Manage redacted evidence, AI analysis, and local patch drafts.</p>
        </div>
        <Button variant="primary" leadingIcon={<AppIcon name="add" size={15} />} onClick={() => setNewOpen(true)}>
          New Case
        </Button>
      </div>

      {statusMessage && (
        <div role="status" className="ui-card px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {restartOutcome && (
              <Badge tone={restartOutcome === 'success' ? 'success' : restartOutcome === 'denied' ? 'danger' : 'warning'}>
                {restartOutcome}
              </Badge>
            )}
            <span>{statusMessage}</span>
          </div>
          {restartOutcome && (
            <Link to="/activity" className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 text-[var(--ui-brand)]">
              <span>View receipt in Activity</span>
              <AppIcon name="caret-right-small" size={12} />
            </Link>
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[270px,1fr]">
        <Card as="aside" className="p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Local Cases</span>
            <button type="button" aria-label="Refresh cases" className="icon-action" onClick={() => void loadList()}>
              <AppIcon name="reload" size={14} />
            </button>
          </div>
          {!cases.length ? (
            <EmptyState title="No cases yet" description="Create a new case to start collecting evidence." />
          ) : (
            <ul className="space-y-1.5">
              {cases.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    data-selected={c.id === activeCaseId ? 'true' : undefined}
                    onClick={() => setSearchParams({ caseId: c.id })}
                    className={`w-full text-left rounded-xl px-3 py-2 text-xs border transition ${
                      c.id === activeCaseId
                        ? 'bg-[var(--ui-hover)] border-[var(--ui-border-strong)] font-semibold'
                        : 'border-transparent bg-transparent hover:bg-[var(--ui-hover)] hover:border-[var(--ui-border)]'
                    }`}
                  >
                    <div className="truncate">{c.title}</div>
                    <div className="text-[var(--ui-text-muted)] mt-0.5 truncate">
                      {c.service_name || 'service'} · {c.environment || 'env'} · {c.evidence_count ?? 0} items
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card as="section" className="p-4 space-y-4 min-w-0">
          {loading && <Skeleton variant="card" label="Loading case…" />}
          {!loading && caseError && (
            <div role="alert" className="rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-4 text-sm flex items-center gap-2">
              <AppIcon name="warning" size={16} />
              <span>{caseError}</span>
            </div>
          )}
          {!loading && !caseError && !selectedCase && (
            <EmptyState
              icon={<AppIcon name="folder" size={18} />}
              title="Select a case on the left"
              description="Or create a new case to import OpenShift logs, CI runs, and SARIF findings."
              action={<Button variant="primary" size="sm" leadingIcon={<AppIcon name="add" size={14} />} onClick={() => setNewOpen(true)}>New Case</Button>}
            />
          )}
          {!loading && selectedCase && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ui-border)] pb-3">
                <div>
                  <h2 className="text-base font-semibold">{selectedCase.title}</h2>
                  <p className="text-xs text-[var(--ui-text-muted)] mt-0.5">
                    {selectedCase.service_name || '-'} · {selectedCase.environment || '-'} · {selectedCase.namespace_name || '-'} / {selectedCase.workload_name || '-'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" leadingIcon={<AppIcon name="code" size={14} />} onClick={() => setSarifOpen(true)}>
                    Import SARIF
                  </Button>
                  <Button size="sm" leadingIcon={<AppIcon name="paper-plane" size={14} />} onClick={() => { setJiraSummary(selectedCase.title); setJiraOpen(true); }}>
                    Jira Draft
                  </Button>
                  <Button size="sm" leadingIcon={<AppIcon name="play" size={14} />} onClick={() => void openRestartPreview()} disabled={busy}>
                    Restart
                  </Button>
                  <Link to={workspaceChangeHref} onClick={stashProposalForWorkspace} className="ui-button ui-button-sm ui-button-primary inline-flex items-center gap-1">
                    <AppIcon name="folder" size={14} /> Workspace
                  </Link>
                </div>
              </div>

              {readConnectors.length > 0 && (
                <form onSubmit={(e) => void fetchCiRun(e)} className="flex flex-wrap items-end gap-2 rounded-xl border border-[var(--ui-border)] p-3 text-xs">
                  <div className="min-w-[180px]">
                    <Select value={ciConnectorId} onChange={(e) => setCiConnectorId(e.target.value)} aria-label="Select source connector">
                      <option value="">Select enterprise source…</option>
                      {readConnectors.map((c) => (
                        <option key={c.id} value={c.id}>{c.label} ({c.kind})</option>
                      ))}
                    </Select>
                  </div>
                  <input
                    className="ui-field flex-1 min-w-[180px]"
                    value={ciRunKey}
                    onChange={(e) => setCiRunKey(e.target.value)}
                    placeholder={
                      selectedCiConnector?.kind === 'bitbucket' || selectedCiConnector?.kind === 'ghes'
                        ? 'PR ref (owner/repo#123 or PROJ/repos/slug/pull-requests/123)'
                        : selectedCiConnector?.kind === 'checkmarx'
                          ? 'Checkmarx Scan ID (e.g. scan-123)'
                          : 'Key (PROJ-PLAN-1 / owner/repo / scan-id)'
                    }
                    aria-label="Enterprise source key"
                  />
                  <Button type="submit" size="sm" disabled={busy || !ciConnectorId || !ciRunKey}>
                    {selectedCiConnector?.kind === 'bitbucket' || selectedCiConnector?.kind === 'ghes'
                      ? 'Fetch PR (Bitbucket / GHES)'
                      : 'Fetch'}
                  </Button>
                </form>
              )}

              {activeJiraConnectors.length > 0 && (
                <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2.5 text-xs">
                  <div className="font-semibold">Import Jira Issue / JQL (Read-Only)</div>
                  <form onSubmit={(e) => void lookupJiraIssues(e)} className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[160px]">
                      <Select
                        value={effectiveJiraLookupId}
                        onChange={(e) => setJiraLookupConnectorId(e.target.value)}
                        aria-label="Select Jira connector"
                      >
                        {activeJiraConnectors.map((c) => (
                          <option key={c.id} value={c.id}>{c.label}</option>
                        ))}
                      </Select>
                    </div>
                    <input
                      className="ui-field flex-1 min-w-[200px]"
                      value={jiraQuery}
                      onChange={(e) => setJiraQuery(e.target.value)}
                      placeholder="Issue key (PAY-412) or JQL query"
                      aria-label="Jira issue key or JQL"
                    />
                    <Button type="submit" size="sm" disabled={busy || !jiraQuery.trim()}>
                      Lookup Jira
                    </Button>
                  </form>
                  {jiraLookupError && <p role="alert" className="text-[var(--ui-danger-fg)]">{jiraLookupError}</p>}
                  {jiraResults.length > 0 && (
                    <div className="space-y-1.5">
                      {jiraResults.map((issue) => (
                        <div key={issue.key} className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface-elevated)] p-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-semibold">{issue.key}</span>
                              <Badge tone="accent">{issue.status}</Badge>
                              {issue.priority && <Badge>{issue.priority}</Badge>}
                              {issue.assignee && <span className="text-[var(--ui-text-muted)]">Assignee: {issue.assignee}</span>}
                            </div>
                            <div className="truncate font-medium">{issue.summary}</div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            {issue.url && (
                              <Button size="sm" leadingIcon={<AppIcon name="arrow-up-right" size={13} />} onClick={() => void openExternalUrl(issue.url!)}>
                                Open
                              </Button>
                            )}
                            <Button size="sm" variant="primary" disabled={busy} onClick={() => void attachJiraIssueToCase(issue)}>
                              Attach to Case
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                <h3 className="text-sm font-semibold">Evidence ({items.length})</h3>
                {items.length > 1 ? (
                  <InlineCarousel ariaLabel="Case evidence summary" className="pb-2">
                    {items.map((item) => (
                      <Card key={`card-${item.id}`} tone="elevated" className="p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold truncate">[{item.source_type}]</span>
                          <Badge dot tone={item.redaction_status === 'redacted' ? 'success' : 'neutral'}>{item.redaction_status}</Badge>
                        </div>
                        <p className="text-[11px] text-[var(--ui-text-muted)] truncate">{item.pod_name ? `${item.namespace_name}/${item.pod_name}` : item.source_time}</p>
                        <pre className="text-[11px] font-mono line-clamp-3 rounded-lg bg-[var(--ui-hover)] p-2 overflow-hidden">{item.content}</pre>
                      </Card>
                    ))}
                  </InlineCarousel>
                ) : null}
                {items.map((item) => {
                  const checked = selectedIds.includes(item.id);
                  const meta = parseEvidenceMeta(item.metadata_json);
                  const metaKind = typeof meta?.kind === 'string' ? meta.kind : '';
                  const isCheckmarx = metaKind === 'checkmarx' || item.source_type === 'checkmarx';
                  const isPr = metaKind === 'bitbucket' || metaKind === 'ghes' || item.source_type === 'bitbucket' || item.source_type === 'ghes';
                  const isJira = metaKind === 'jira_issue';
                  const cxFindings = isCheckmarx && Array.isArray(meta?.findings)
                    ? (meta.findings as CheckmarxFinding[])
                    : [];
                  const itemCommit = typeof meta?.commitSha === 'string' ? meta.commitSha : '';
                  const hasMismatch = revisionsMismatch(selectedCase.revision, itemCommit);

                  return (
                    <Card key={item.id} id={`evidence-${item.id}`} tone="elevated" className="p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <Checkbox
                          size="sm"
                          checked={checked}
                          onCheckedChange={(next) =>
                            setSelectedIds((prev) =>
                              next ? [...prev, item.id] : prev.filter((x) => x !== item.id),
                            )
                          }
                          label={
                            <>
                              <span className="font-medium">[{item.source_type}]</span>
                              {item.pod_name && <span className="font-medium">{item.namespace_name}/{item.pod_name}</span>}
                            </>
                          }
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          {hasMismatch && (
                            <Badge tone="warning" iconName="warning" title="Revision mismatch">
                              PR {itemCommit.slice(0, 7)} ≠ Case {selectedCase.revision.slice(0, 7)}
                            </Badge>
                          )}
                          <span className="text-[var(--ui-text-muted)]">{item.source_time}</span>
                          <Badge dot tone={item.redaction_status === 'redacted' ? 'success' : 'neutral'}>{item.redaction_status}</Badge>
                          <button type="button" aria-label={`Delete evidence ${item.id}`} className="icon-action" onClick={() => void deleteItem(item.id)}>
                            <AppIcon name="trash" size={13} />
                          </button>
                        </div>
                      </div>

                      {isCheckmarx && meta && (
                        <div className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] p-2.5 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone="accent">{typeof meta.edition === 'string' ? meta.edition.toUpperCase() : 'Checkmarx'}</Badge>
                              {typeof meta.runKey === 'string' && <span className="font-mono text-[var(--ui-text-muted)]">Scan: {meta.runKey}</span>}
                              {itemCommit && <span className="font-mono text-[var(--ui-text-muted)]">@{itemCommit.slice(0, 8)}</span>}
                            </div>
                            <Button
                              size="sm"
                              leadingIcon={<AppIcon name="agent" size={13} />}
                              onClick={() => sendFindingToAiFix(item, meta)}
                            >
                              Send Finding to Workspace Changes / AI Fix
                            </Button>
                          </div>
                          {cxFindings.length > 0 && (
                            <ul className="divide-y divide-[var(--ui-border)] rounded-lg border border-[var(--ui-border)]">
                              {cxFindings.map((f, idx) => {
                                const lockBadge = lockfileBadgeInfo(f.lockfileMatch, f.lockfilePath);
                                return (
                                  <li key={f.findingId || f.dedupKey || idx} className="px-2.5 py-2 flex flex-wrap items-center justify-between gap-2">
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge tone={severityTone(f.severity)}>{(f.severity || 'info').toUpperCase()}</Badge>
                                        {f.scanner && <Badge>{f.scanner.toUpperCase()}</Badge>}
                                        {f.ecosystem && <Badge>{f.ecosystem}</Badge>}
                                        {f.ruleId && <span className="font-mono font-semibold">{f.ruleId}</span>}
                                      </div>
                                      {f.packageName && (
                                        <div className="font-mono">
                                          {f.packageName}@{f.installedVersion || '?'} → <span className="font-semibold text-[var(--ui-success-fg)]">{f.fixedVersion || 'upgrade'}</span>
                                        </div>
                                      )}
                                      {f.file && (
                                        <div className="font-mono text-[var(--ui-text-muted)]">
                                          {f.file}{f.line ? `:${f.line}` : ''}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge tone={lockBadge.tone} iconName={lockBadge.icon}>{lockBadge.label}</Badge>
                                      {f.sarifMatchItemId && (
                                        <button
                                          type="button"
                                          className="ui-badge hover:underline cursor-pointer"
                                          data-tone="accent"
                                          onClick={() => {
                                            setSelectedIds((prev) => (prev.includes(f.sarifMatchItemId!) ? prev : [...prev, f.sarifMatchItemId!]));
                                            document.getElementById(`evidence-${f.sarifMatchItemId}`)?.scrollIntoView({ block: 'nearest' });
                                          }}
                                        >
                                          Matched SARIF Finding
                                        </button>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      )}

                      {isPr && meta && (
                        <div className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {meta.prNumber !== undefined && <span className="font-mono font-semibold">PR #{String(meta.prNumber)}</span>}
                              {typeof meta.state === 'string' && <Badge tone={meta.state.toLowerCase() === 'open' ? 'success' : 'neutral'}>{meta.state}</Badge>}
                              {typeof meta.author === 'string' && <span className="text-[var(--ui-text-muted)]">by {meta.author}</span>}
                            </div>
                            {typeof meta.title === 'string' && <div className="font-medium truncate">{meta.title}</div>}
                            {(typeof meta.sourceBranch === 'string' || typeof meta.targetBranch === 'string') && (
                              <div className="font-mono text-[var(--ui-text-muted)]">
                                {String(meta.sourceBranch || '?')} → {String(meta.targetBranch || '?')}
                                {itemCommit ? ` · ${itemCommit.slice(0, 8)}` : ''}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link className="ui-button ui-button-sm" to={buildCodeReviewLink(meta, item.source_url, selectedCase.id)}>
                              Open in Code Review
                            </Link>
                          </div>
                        </div>
                      )}

                      {isJira && meta && (
                        <div className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="font-mono font-semibold">{typeof meta.key === 'string' ? meta.key : item.pod_name}</span>
                            {typeof meta.status === 'string' && <Badge tone="accent">{meta.status}</Badge>}
                            {typeof meta.priority === 'string' && <Badge>{meta.priority}</Badge>}
                            {typeof meta.assignee === 'string' && <span className="text-[var(--ui-text-muted)]">{meta.assignee}</span>}
                          </div>
                          {typeof meta.url === 'string' && meta.url && (
                            <Button size="sm" leadingIcon={<AppIcon name="arrow-up-right" size={13} />} onClick={() => void openExternalUrl(String(meta.url))}>
                              Open Jira
                            </Button>
                          )}
                        </div>
                      )}

                      <pre className="text-xs font-mono whitespace-pre-wrap max-h-36 overflow-auto rounded-lg bg-[var(--ui-hover)] p-2">
                        {item.content}
                      </pre>
                    </Card>
                  );
                })}
              </div>

              <AppContainer
                title="AI Analysis"
                icon="extended-thinking"
                countLabel={`${selectedIds.length} items`}
                tone="elevated"
                allowFullscreen
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    <Select value={aiProvider} onChange={(e) => setAiProvider(e.target.value)} aria-label="AI Provider">
                      {(aiProviders.length > 0
                        ? aiProviders.filter((p) => p.profile?.enabled !== false)
                        : [
                            { provider: 'openai', model: '', profile: { label: 'OpenAI' } },
                            { provider: 'claude', model: '', profile: { label: 'Claude' } },
                            { provider: 'codex', model: '', profile: { label: 'Codex CLI' } },
                          ]
                      ).map((p) => (
                        <option key={p.provider} value={p.provider}>
                          {p.profile?.label || p.provider}
                          {p.configured === false ? ' (not configured)' : ''}
                        </option>
                      ))}
                    </Select>
                    <input className="ui-field flex-1 min-w-[240px]" value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} aria-label="AI summary prompt" />
                    <Button variant="primary" disabled={busy || aiBusy || !selectedIds.length} onClick={() => void requestAiPreview()}>
                      Preview ({selectedIds.length})
                    </Button>
                  </div>
                  {(aiBusy || aiAnswer) && (
                    <div className="space-y-2 border-t border-[var(--ui-border)] pt-3">
                      {aiBusy ? (
                        <AIRunPanel text={reveal.text} busy stage={aiStage} steps={aiSteps} />
                      ) : (
                        <MarkdownOutput content={aiAnswer} />
                      )}
                      <div className="flex flex-wrap gap-2">
                        {aiArtifact && (
                          <Link className="ui-button ui-button-sm inline-flex items-center gap-1" to={`/artifacts?name=${encodeURIComponent(aiArtifact)}`}>
                            <span>Open Artifact</span>
                            <AppIcon name="arrow-up-right" size={12} />
                          </Link>
                        )}
                        {(proposal.diff || proposal.path) && (
                          <Link to={workspaceChangeHref} onClick={stashProposalForWorkspace} className="ui-button ui-button-sm inline-flex items-center gap-1">
                            <span>Open Patch in Workspace</span>
                            <AppIcon name="caret-right-small" size={12} />
                          </Link>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </AppContainer>
            </>
          )}
        </Card>
      </div>

      {newOpen && (
        <Dialog title="New Case" onClose={() => setNewOpen(false)}>
          <form onSubmit={(e) => void createCase(e)} className="space-y-2.5 text-xs">
            <label className="block">Title *<input className="ui-field w-full mt-1" required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">Service<input className="ui-field w-full mt-1" value={serviceName} onChange={(e) => setServiceName(e.target.value)} /></label>
              <label className="block">Environment<input className="ui-field w-full mt-1" value={environment} onChange={(e) => setEnvironment(e.target.value)} /></label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">Namespace<input className="ui-field w-full mt-1" value={namespace} onChange={(e) => setNamespace(e.target.value)} /></label>
              <label className="block">Workload<input className="ui-field w-full mt-1" value={workload} onChange={(e) => setWorkload(e.target.value)} /></label>
            </div>
            <label className="block">Local Repo<input className="ui-field w-full mt-1 font-mono" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} /></label>
            <label className="block">Revision<input className="ui-field w-full mt-1 font-mono" value={revision} onChange={(e) => setRevision(e.target.value)} /></label>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" onClick={() => setNewOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy}>Save</Button>
            </div>
          </form>
        </Dialog>
      )}

      {previewData && (
        <Dialog title="AI Send Preview" onClose={() => setPreviewData(null)} className="max-w-2xl">
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-[var(--ui-border)] p-2.5 space-y-1">
              <div><strong>Destination:</strong> {previewData.destination.provider} ({previewData.destination.model || 'default'}) · {previewData.totalChars} chars</div>
              <div className="text-[var(--ui-text-muted)]">{previewData.promptInjectionGuard}</div>
            </div>
            <pre className="max-h-64 overflow-auto rounded-lg bg-[var(--ui-hover)] p-2.5 font-mono whitespace-pre-wrap">
              {previewData.redactedPayload}
            </pre>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" onClick={() => setPreviewData(null)}>Cancel</Button>
              <Button type="button" onClick={() => void saveSummaryArtifact()} disabled={busy}>
                Save Local Artifact
              </Button>
              <Button type="button" variant="primary" leadingIcon={<AppIcon name="check-circle" size={14} />} onClick={() => void runAiChat()} disabled={aiBusy}>
                Send to AI
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {sarifOpen && (
        <Dialog title="Import SARIF 2.1.0" onClose={() => setSarifOpen(false)}>
          <form onSubmit={(e) => void submitSarif(e)} className="space-y-3 text-xs">
            <input type="file" accept=".json,.sarif" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setSarifText); }} />
            <textarea className="ui-field ui-textarea w-full h-48 font-mono" value={sarifText} onChange={(e) => setSarifText(e.target.value)} placeholder="Paste SARIF 2.1.0 JSON…" />
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setSarifOpen(false)}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={busy || !sarifText.trim()}>Import</Button>
            </div>
          </form>
        </Dialog>
      )}

      {jiraOpen && (
        <Dialog title="Jira Draft" onClose={() => setJiraOpen(false)}>
          <div className="space-y-2.5 text-xs">
            {jiraDrafts.length > 0 && (
              <div className="rounded-lg border border-[var(--ui-border)] p-2 space-y-1">
                <div className="font-semibold">Saved Drafts ({jiraDrafts.length})</div>
                <div className="flex flex-wrap gap-1.5">
                  {jiraDrafts.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className="ui-button ui-button-sm"
                      onClick={() => {
                        setJiraProject(d.project_key || '');
                        setJiraSummary(d.summary || '');
                        setJiraBody(d.body || '');
                        setJiraAc(d.acceptance_criteria || '');
                      }}
                    >
                      {d.issue_key ? `${d.issue_key}: ` : ''}{d.summary || d.id.slice(0, 8)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="block">Project Key<input className="ui-field w-full mt-1" value={jiraProject} onChange={(e) => setJiraProject(e.target.value)} /></label>
            <label className="block">Summary<input className="ui-field w-full mt-1" value={jiraSummary} onChange={(e) => setJiraSummary(e.target.value)} /></label>
            <label className="block">Description<textarea className="ui-field ui-textarea w-full mt-1 h-24" value={jiraBody} onChange={(e) => setJiraBody(e.target.value)} /></label>
            <label className="block">Acceptance Criteria<textarea className="ui-field ui-textarea w-full mt-1 h-20" value={jiraAc} onChange={(e) => setJiraAc(e.target.value)} /></label>
            {activeJiraConnectors.length > 0 && (
              <Select value={jiraConnectorId} onChange={(e) => setJiraConnectorId(e.target.value)} aria-label="Jira connector">
                <option value="">Save locally only</option>
                {activeJiraConnectors.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => setJiraOpen(false)}>Cancel</Button>
              <Button type="button" onClick={() => void saveJiraDraft(false)} disabled={busy || !jiraSummary.trim()}>Save Local</Button>
              {jiraConnectorId && <Button type="button" variant="primary" onClick={() => void saveJiraDraft(true)} disabled={busy || !jiraProject.trim()}>Submit</Button>}
            </div>
          </div>
        </Dialog>
      )}

      {restartOpen && (
        <Dialog title="Confirm Non-Production Restart" onClose={closeRestart}>
          <div className="space-y-3 text-xs">
            {restartPreview && (
            <div className="rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] p-3 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold"><AppIcon name="warning" size={14} /> Preview</span>
                <div className="flex items-center gap-1.5">
                  <Badge tone={restartBlocked ? 'danger' : 'accent'}>
                    {restartPreview.environment}
                  </Badge>
                  <Badge tone={restartBlocked ? 'danger' : 'success'}>
                    {restartPreview.isProd ? 'Policy: Blocked (prod)' : restartBlocked ? 'Policy: Blocked' : 'Policy: Allowed'}
                  </Badge>
                </div>
              </div>
              <div>{restartPreview.namespace} / {restartPreview.kind}/{restartPreview.workload}</div>
              <div className="opacity-90">{restartPreview.impact}</div>
            </div>
            )}
            {clusters.length > 0 ? (
              <label className="block">
                Target OpenShift Cluster
                <Select value={restartClusterId} onChange={(e) => void openRestartPreview(e.target.value)} disabled={busy} aria-label="Target OpenShift Cluster" className="mt-1">
                  {clusters.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </Select>
              </label>
            ) : (
              <p className="text-[var(--ui-danger-fg)]">
                No OpenShift cluster connected. <Link to="/openshift?connect=1" className="underline">Connect a cluster first</Link>.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={closeRestart}>Cancel</Button>
              <Button
                type="button"
                variant="primary"
                leadingIcon={<AppIcon name="branch" size={13} />}
                onClick={() => void executeRestart()}
                disabled={busy || !restartPreview || restartBlocked}
              >
                Execute &amp; Record Receipt
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
