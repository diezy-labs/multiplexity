'use client';
import { PageActions, PageTitleExtra } from '@/components/PageHeader';
import { readChatResponse } from '@/lib/ai/chat-stream-client';
import { useChatReveal } from '@/hooks/useChatReveal';
import AIRunPanel from './AIRunPanel';
import ConfirmDialog,{type Confirmation} from './ConfirmDialog';
import AgentActivity from './AgentActivity';
import CodexChatPanel, { useCodexReadiness, type CodexReadiness, type CodexRuntimeThread } from './CodexChatPanel';
import type { ActivityItem, ProgressStage } from '@/lib/ai/stream-events';

import ActionIcon from './ActionIcon';
import { AppIcon, Button, PanelTabs, SearchField, SecondaryShell, SecondarySidebar, Skeleton, SpaLink, Tooltip, useSnackbar } from '@/components/ui';
import Select from '@/components/Select';

import { useInRouterContext, useLocation, useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PROVIDERS, supportsEffort, type ProviderId, type Connection, type ChatMessage, type LogSource, type ChatAttachment, type Effort, type Permission } from '@/lib/ai/catalog';
import { CODEX_CHAT_RUNTIME, formatMessageTimestamp, type AiProject, type Conversation } from '@/lib/ai/conversations';
import type { RunningService } from '@/lib/services/service-detector';
import MarkdownOutput from '@/components/MarkdownOutput';
import ProviderBrandIcon from './ProviderBrandIcon';
import ConversationPicker from './ConversationPicker';
import ChatProjectModal from './ChatProjectModal';
import RunTimeline,{type RunStep} from './RunTimeline';
import SourceEvidence, {type Evidence} from './SourceEvidence';
import { providerCapabilities } from '@/lib/ai/capabilities';
import { announceRightDrawerOpen, RIGHT_DRAWER_OPEN_EVENT, type RightDrawerSource } from '@/lib/right-drawer';
import ChatComposer, { type ComposerRepoConnector } from './ChatComposer';
import ChatWorkspaceTabs from './ChatWorkspaceTabs';
import ChatWorkspaceDivider from './ChatWorkspaceDivider';
import type { SideExcerpt } from './ChatSideTab';
import { emptyWorkspaceTabs, newWorkspaceTab, openWorkspaceTab, restoreWorkspaceLayout, saveWorkspaceLayout, sideWorkspaceTab,
  WORKSPACE_WIDTH, type WorkspaceTabsState } from '@/lib/ai/workspace-tabs';
import type { LibrarySkill } from '@/lib/library';
import { enabledProvider, providerSettingsEvent, type ProviderSettings } from '@/lib/ai/provider-settings';
import { composerContext, parseComposerInput, type ComposerMode, type ComposerMenu } from '@/lib/ai/composer';

interface Message extends ChatMessage { activity?:ActivityItem[];runtime?:string;id?:number; sources?:Evidence[]; artifact?:string; provider?:string; model?:string; variantOf?:number;steps?:RunStep[];attachments?:{name:string}[];contextSources?:LogSource[] }
interface RunRequest {runtime?:typeof CODEX_CHAT_RUNTIME;provider:ProviderId;model:string;effort:Effort;permission:Permission;approved:boolean;message:string;sources:LogSource[];attachments:ChatAttachment[];skill:string;diagnostic:string;includeResources:boolean;conversationId?:string;regenerateFrom?:number;historyVersions?:number[]}
interface VM { id: string; label: string; host?: string; username?: string }
type ChatSurface = 'chat' | typeof CODEX_CHAT_RUNTIME;
interface SurfaceSnapshot {
  conversation?: string;
  title: string;
  messages: Message[];
  draft: string;
  sources: LogSource[];
  attachments: ChatAttachment[];
  skill: string;
  mode: ComposerMode;
  permission: Permission;
  model: string;
  effort: Effort;
  selectedWorkVmId: string;
  selectedRepoConnectorId: string;
}

const smallControl = 'icon-action text-[var(--ui-text-muted)] disabled:opacity-40';
const field = 'ui-field w-full';

// Same rule as the BE notification target_url allowlist.
const LINK_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Renders nothing; opens /chat?conversation=<id> once per id. Separate so ChatWorkspace still mounts without a Router.
function ConversationDeepLink({ ready, onOpen }: { ready: boolean; onOpen: (id: string) => void }) {
  const [params] = useSearchParams();
  const raw = params.get('conversation');
  const id = raw && LINK_ID.test(raw) ? raw : '';
  const { key } = useLocation();
  const handled = useRef('');
  useEffect(() => {
    // location.key changes on every navigation, so re-clicking the same link re-selects.
    if (!id || !ready || handled.current === `${key}:${id}`) return;
    handled.current = `${key}:${id}`;
    onOpen(id);
  }, [id, key, ready, onOpen]);
  return null;
}

export default function ChatWorkspace({ embedded = false }: { embedded?: boolean }) {
  const inRouter = useInRouterContext();
  const { notify } = useSnackbar();
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const conversationId=useRef<string>();
  const [conversationTitle,setConversationTitle]=useState('');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [projects, setProjects] = useState<AiProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(!embedded);
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<AiProject | null>(null);
  const [openProjectMenuId, setOpenProjectMenuId] = useState('');
  const [openChatMenuId, setOpenChatMenuId] = useState('');
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [workspaceByConversation, setWorkspaceByConversation] = useState<Record<string, WorkspaceTabsState>>({});
  const [workspaceAccount, setWorkspaceAccount] = useState('');
  const workspaceDrafts = useRef(new Map<string, string>());
  const [sideSelections, setSideSelections] = useState<Record<string, SideExcerpt>>({});
  const [sideRunning, setSideRunning] = useState<string>();
  const workspaceToggle = useRef<HTMLButtonElement>(null);
  const workspaceId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingSidebarId, setRenamingSidebarId] = useState('');
  const [renameSidebarDraft, setRenameSidebarDraft] = useState('');
  const moreRef = useRef<HTMLDivElement>(null);
  const [failedRequest,setFailedRequest]=useState<RunRequest>();
  const [versionIndex,setVersionIndex]=useState<Record<string,number>>({});
  const [steps,setSteps]=useState<RunStep[]>([]);
  const [agentActivities, setAgentActivities] = useState<ActivityItem[]>([]);
  const [agentRuntime, setAgentRuntime] = useState<ProviderSettings['agentRuntime']>();
  const panelId = useId();
  const [surface, setSurface] = useState<ChatSurface>('chat');
  const surfaceRef = useRef<ChatSurface>('chat');
  const snapshots = useRef<Partial<Record<ChatSurface, SurfaceSnapshot>>>({});
  const codexPanel = surface === CODEX_CHAT_RUNTIME;
  const workspaceConversation = conversationId.current;
  const workspaceKey = `${surface}:${workspaceConversation ?? ''}`;
  const savedLayout = useMemo(() => workspaceAccount && workspaceConversation
    ? restoreWorkspaceLayout(workspaceAccount, workspaceConversation, surface) : emptyWorkspaceTabs,
  [workspaceAccount, workspaceConversation, surface]);
  const localLayout = workspaceByConversation[workspaceKey];
  const workspace = localLayout ?? savedLayout;
  const workspaceVisible = !embedded && workspace.view !== 'hidden';
  const [settingsPending, setSettingsPending] = useState(true);
  const [settingsFailed, setSettingsFailed] = useState(false);
  useEffect(() => {
    if (embedded) return;
    const controller = new AbortController();
    void fetch('/api/auth/session', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        const session = response.ok ? await response.json() : undefined;
        if (!controller.signal.aborted && typeof session?.user?.id === 'string') setWorkspaceAccount(session.user.id);
      }).catch(() => {});
    return () => controller.abort();
  }, [embedded]);
  useEffect(() => {
    if (workspaceAccount && workspaceConversation && localLayout) {
      saveWorkspaceLayout(workspaceAccount, workspaceConversation, surface, localLayout);
    }
  }, [workspaceAccount, workspaceConversation, surface, localLayout]);
  const updateWorkspace = useCallback((change: (state: WorkspaceTabsState) => WorkspaceTabsState) => {
    setWorkspaceByConversation(previous => ({
      ...previous, [workspaceKey]: change(previous[workspaceKey] ?? savedLayout),
    }));
  }, [workspaceKey, savedLayout]);
  const [probeRevision, setProbeRevision] = useState(0);
  const [selection,setSelection]=useState<{key:string;text:string}>();
  const [failureKind,setFailureKind]=useState('');
  const [confirmation,setConfirmation]=useState<Confirmation>();
  const [chatProvider, setProvider] = useState<ProviderId>('openai');
  const provider = codexPanel ? 'codex' : chatProvider;
  const [connections, setConnections] = useState<Connection[]>([]);
  const [model, setModel] = useState('');
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  const [effort, setEffort] = useState<Effort>('default');
  const [permission, setPermission] = useState<Permission>('read-only');
  const [sources, setSources] = useState<LogSource[]>([]);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [skill, setSkill] = useState('');
  const [skills, setSkills] = useState<LibrarySkill[]>([]);
  const [skillCatalogError, setSkillCatalogError] = useState(false);
  const [skillCatalogVersion, setSkillCatalogVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setSkillCatalogVersion(version => version + 1);
    window.addEventListener('library-skills-changed', refresh);
    return () => window.removeEventListener('library-skills-changed', refresh);
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    setSkillCatalogError(false);
    void fetch('/api/library/skills', { signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Skill catalog is unavailable.');
        const result: { skills: LibrarySkill[] } = await response.json();
        if (abort.signal.aborted) return;
        const active = result.skills.filter(entry => entry.enabled);
        setSkills(active);
        setSkill(current => active.some(entry => entry.id === current) ? current : '');
      }).catch(() => { if (!abort.signal.aborted) setSkillCatalogError(true); });
    return () => abort.abort();
  }, [skillCatalogVersion]);
  const [menu, setMenu] = useState<ComposerMenu>(null);
  const [artifactFiles, setArtifactFiles] = useState<{ name:string; size:number }[]>([]);
  const [mode, setMode] = useState<ComposerMode>(null);
  const [attaching,setAttaching] = useState(false);
  const [stopping,setStopping] = useState(false);
  const [composerStatus,setComposerStatus] = useState('');
  const [artifactLoading,setArtifactLoading] = useState(false);
  const attachmentCount=useRef(0);
  attachmentCount.current=attachments.length;
  const [vms, setVms] = useState<VM[]>([]);
  const [vmId, setVmId] = useState('');
  const [selectedWorkVmId, setSelectedWorkVmId] = useState('');
  const [repoConnectors, setRepoConnectors] = useState<ComposerRepoConnector[]>([]);
  const [selectedRepoConnectorId, setSelectedRepoConnectorId] = useState('');
  const [services, setServices] = useState<RunningService[]>([]);
  const [sourceKind, setSourceKind] = useState<'service' | 'file'>('service');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage,setStage]=useState<ProgressStage>('connecting');
  const reveal=useChatReveal();
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [approval, setApproval] = useState(false);
  const [modelMessage, setModelMessage] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const followOutput=useRef(true);
  const receivedResult=useRef(false);
  const controller = useRef<AbortController | null>(null);
  const modelController = useRef<AbortController | null>(null);
  const [loadingModels,setLoadingModels] = useState(false);
  const [codexThreads, setCodexThreads] = useState<CodexRuntimeThread[]>([]);
  const [codexThreadsLoading, setCodexThreadsLoading] = useState(false);
  const [importingThreadId, setImportingThreadId] = useState('');

  const codexConnection = connections.find(item => item.provider === 'codex');
  let codexPrerequisite: CodexReadiness = 'checking';
  if (!settingsPending) {
    if (settingsFailed) codexPrerequisite = 'error';
    else if (!agentRuntime) codexPrerequisite = 'unavailable';
    else if (!agentRuntime.codexExecutable) codexPrerequisite = 'install';
    else if (!codexConnection?.configured || !enabledProvider(codexConnection)) codexPrerequisite = 'configure';
  }
  const { status: codexReadiness, toolsIssue: codexToolsIssue } = useCodexReadiness(codexPanel, codexPrerequisite, probeRevision);

  useEffect(() => {
    if (!codexPanel || codexReadiness !== 'ready') {
      setCodexThreads([]);
      setCodexThreadsLoading(false);
      return;
    }
    const abort = new AbortController();
    setCodexThreadsLoading(true);
    void fetch('/api/ai/runtime/threads?provider=codex', { signal: abort.signal })
      .then(async response => {
        if (!response.ok) return;
        const data = await response.json() as { threads?: CodexRuntimeThread[] };
        if (!abort.signal.aborted && Array.isArray(data.threads)) {
          setCodexThreads(data.threads);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!abort.signal.aborted) setCodexThreadsLoading(false);
      });
    return () => abort.abort();
  }, [codexPanel, codexReadiness, probeRevision, conversations]);

  const reloadSettings = useCallback(async () => {
    setSettingsPending(true);
    setSettingsFailed(false);
    try {
      const response = await fetch('/api/ai/settings');
      const data: ProviderSettings & { error?: string } = await response.json();
      if (!response.ok) throw new Error(data.error);
      const options = data.connections.filter(item => item.configured && enabledProvider(item));
      const selected = options.find(item => item.provider === data.provider) ?? options[0];
      const current = surfaceRef.current === CODEX_CHAT_RUNTIME
        ? options.find(item => item.provider === 'codex')
        : selected;
      modelController.current?.abort();
      setLoadingModels(false);
      setConnections(data.connections);
      setAgentRuntime(data.agentRuntime);
      setProvider(selected?.provider ?? data.provider);
      setModel(previous => surfaceRef.current === CODEX_CHAT_RUNTIME && previous &&
        !current?.profile?.disabledModels.includes(previous) ? previous : current?.model ?? '');
      setModels(current?.profile?.models.filter(item => !current.profile?.disabledModels.includes(item.id)) ?? []);
      setEffort('default');
      setApproval(false);
      setProbeRevision(value => value + 1);
    } catch (failure) {
      setSettingsFailed(true);
      throw failure;
    } finally {
      setSettingsPending(false);
    }
  }, []);

  const reloadSidebar = useCallback(async () => {
    try {
      const [convRes, projRes] = await Promise.all([
        fetch('/api/ai/conversations').catch(() => null),
        fetch('/api/ai/projects').catch(() => null),
      ]);
      if (convRes?.ok) {
        const data = await convRes.json();
        if (Array.isArray(data?.conversations)) setConversations(data.conversations);
      }
      if (projRes?.ok) {
        const data = await projRes.json();
        if (Array.isArray(data?.projects)) setProjects(data.projects);
      }
    } catch {
      // Optional sidebar metadata failure must not interrupt chat streaming
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([reloadSettings(), reloadSidebar(), fetch('/api/ai/chat').then(async response => {
      if (!response.ok) throw new Error('Unable to load chat history.');
      const data = await response.json(); if (active) {setMessages(data.messages);conversationId.current=data.conversation?.id;setConversationTitle(data.conversation?.title??'');}
    }), fetch('/api/vms').then(async response => {
      if (!response.ok) throw new Error('Unable to load SSH host list.');
      const data = await response.json(); if (active) setVms(data);
    }), fetch('/api/connectors').then(async response => {
      if (!response.ok) return;
      const data: { connectors?: Array<{ id: string; kind: string; label: string; baseUrl: string; enabled?: boolean }> } = await response.json();
      if (!active || !Array.isArray(data.connectors)) return;
      setRepoConnectors(
        data.connectors
          .filter(c => c.enabled !== false && (c.kind === 'ghes' || c.kind === 'bitbucket'))
          .map(c => ({ id: c.id, kind: c.kind === 'bitbucket' ? 'bitbucket' : 'ghes', label: c.label, baseUrl: c.baseUrl, enabled: true })),
      );
    }).catch(() => {})]).catch(error => { if (active) setError(error.message); }).finally(() => { if (active) setLoading(false); });
    const updated = () => { void reloadSettings().catch(() => setError('Unable to load AI Provider.')); };
    window.addEventListener(providerSettingsEvent, updated);
    const query = new URLSearchParams(window.location.search);
    const sourceVm = query.get('vm'); const kind = query.get('kind'); const sourceTarget = query.get('target');
    if (sourceVm && sourceTarget && (kind === 'systemd' || kind === 'docker' || kind === 'file')) {
      setSources([{ vmId: sourceVm, kind, target: sourceTarget, label: sourceTarget }]); setMode('logs');
    }
    return () => { active = false; window.removeEventListener(providerSettingsEvent, updated); controller.current?.abort(); modelController.current?.abort(); };
  }, [reloadSettings, reloadSidebar]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!followOutput.current || !container) return;
    const behavior = busy || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    container.scrollTo({ top: container.scrollHeight, behavior });
  }, [messages, busy, reveal.text]);
  useEffect(() => {
    if (embedded) return;
    const onDrawerOpen = (event: Event) => {
      const source = (event as CustomEvent<{ source?: RightDrawerSource }>).detail?.source;
      if (source === 'snippets' || source === 'chat') {
        setSummaryOpen(false);
        updateWorkspace(previous => (previous.view === 'hidden' ? previous : { ...previous, view: 'hidden' }));
      }
    };
    window.addEventListener(RIGHT_DRAWER_OPEN_EVENT, onDrawerOpen);
    return () => window.removeEventListener(RIGHT_DRAWER_OPEN_EVENT, onDrawerOpen);
  }, [embedded, updateWorkspace]);

  useEffect(() => {
    const abort = new AbortController();
    const refresh = () => {
      void reloadSidebar();
      const selected = conversationId.current;
      if (!selected) return;
      void fetch(`/api/ai/chat?conversation=${encodeURIComponent(selected)}`, { signal: abort.signal }).then(async response => {
        if (response.ok&&selected===conversationId.current) { const data=await response.json();if(selected!==conversationId.current)return;setMessages(data.messages);setConversationTitle(data.conversation?.title??''); }
      }).catch(() => {});
    };
    window.addEventListener('chat-updated', refresh);
    return () => { abort.abort(); window.removeEventListener('chat-updated', refresh); };
  }, [reloadSidebar]);

  useEffect(() => {
    if (!moreOpen && !openProjectMenuId && !openChatMenuId) return;
    const onPointerDown = (event: MouseEvent) => {
      if (moreOpen && moreRef.current && !moreRef.current.contains(event.target as Node)) setMoreOpen(false);
      const el = event.target as HTMLElement | null;
      if (!el?.closest('[data-sidebar-menu]')) {
        setOpenProjectMenuId('');
        setOpenChatMenuId('');
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        setOpenProjectMenuId('');
        setOpenChatMenuId('');
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('mousedown', onPointerDown); document.removeEventListener('keydown', onKeyDown); };
  }, [moreOpen, openProjectMenuId, openChatMenuId]);
  useEffect(() => {
    if (!vmId || sourceKind !== 'service' || menu !== 'source') return;
    const abort = new AbortController(); setScanning(true); setServices([]); setTarget('');
    fetch(`/api/vms/${vmId}/services`, { signal: abort.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Unable to read services.');
      setServices(data.services.filter((item: RunningService) => item.type === 'systemd' || item.type === 'docker' || item.unitFile));
    }).catch(error => { if (error.name !== 'AbortError') setError(error.message); }).finally(() => { if (!abort.signal.aborted) setScanning(false); });
    return () => abort.abort();
  }, [vmId, sourceKind, menu]);

  const invalidateApproval = () => setApproval(false);

  function hideWorkspace() {
    updateWorkspace(previous => ({ ...previous, view: 'hidden' }));
    workspaceToggle.current?.focus();
  }

  function openSideFromSelection(excerpt: SideExcerpt) {
    setSideSelections(previous => ({ ...previous, [workspaceKey]: excerpt }));
    setSummaryOpen(false);
    if (!embedded) announceRightDrawerOpen('workspace');
    updateWorkspace(previous => openWorkspaceTab(previous, sideWorkspaceTab));
  }

  function toggleWorkspace() {
    if (workspaceVisible) {
      hideWorkspace();
      return;
    }
    setSummaryOpen(false);
    if (!embedded) announceRightDrawerOpen('workspace');
    updateWorkspace(previous => previous.tabs.length
      ? { ...previous, view: 'split' }
      : openWorkspaceTab(previous, newWorkspaceTab));
  }
  function chooseMode(value:ComposerMode){
    setMode(value);setApproval(false);
    setDraft(previous=>previous.replace(/^!(logs|status|resources)(?:\s+|$)/,''));
    setComposerStatus(value?'Mode updated.':'Standard chat; sources will not be sent.');
  }
  function changeDraft(value:string){
    const parsed=parseComposerInput(value, skills);
    setDraft(parsed.draft);setApproval(false);
    if(parsed.mode){setMode(parsed.mode);setMenu(null);}
    else if(parsed.skill){setSkill(parsed.skill);setMenu(null);}
    else if(/(^|\s)@[^\s]*$/.test(value))setMenu('source');
    else if(/^\/[^\s]*$/.test(value))setMenu('skills');
    else if(/^![^\s]*$/.test(value))setMenu('commands');
  }
  function changeSurface(next: ChatSurface) {
    if (next === surface || busy || loading || attaching) return;
    snapshots.current[surface] = {
      conversation: conversationId.current, title: conversationTitle, messages, draft,
      sources, attachments, skill, mode, permission, model, effort,
      selectedWorkVmId, selectedRepoConnectorId,
    };
    const saved = snapshots.current[next];
    const nextProvider = next === CODEX_CHAT_RUNTIME ? 'codex' : chatProvider;
    const connection = connections.find(item => item.provider === nextProvider);
    surfaceRef.current = next;
    setSurface(next);
    conversationId.current = saved?.conversation;
    setConversationTitle(saved?.title ?? '');
    setMessages(saved?.messages ?? []);
    setDraft(saved?.draft ?? '');
    setSources(saved?.sources ?? []);
    setAttachments(saved?.attachments ?? []);
    setSkill(saved?.skill ?? '');
    setMode(saved?.mode ?? null);
    setPermission(!saved?.permission||saved.permission==='allow-all'?'read-only':saved.permission);// never restore allow-all silently
    setModel(saved?.model ?? connection?.model ?? '');
    setEffort(saved?.effort ?? 'default');
    setSelectedWorkVmId(saved?.selectedWorkVmId ?? '');
    setSelectedRepoConnectorId(saved?.selectedRepoConnectorId ?? '');
    setVmId(saved?.selectedWorkVmId ?? '');
    setModels(connection?.profile?.models.filter(item => !connection.profile?.disabledModels.includes(item.id)) ?? []);
    modelController.current?.abort();
    setLoadingModels(false);
    setModelMessage('');
    setApproval(false);
    setFailureKind('');
    setFailedRequest(undefined);
    setError('');
    setComposerStatus('');
    setVersionIndex({});
    setSelection(undefined);
    setMenu(null);
    setMoreOpen(false);
    setRenaming(false);
    setOpenChatMenuId('');
    setRenamingSidebarId('');
    setSummaryOpen(false);
    setProbeRevision(value => value + 1);
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }

  function selectProvider(value: ProviderId) {
    if (codexPanel) return;
    invalidateApproval();
    const selected = connections.find(item => item.provider === value);
    modelController.current?.abort();
    setLoadingModels(false);
    setProvider(value);
    setModel(selected?.model ?? '');
    setEffort('default');
    setModels(selected?.profile?.models.filter(item => !selected.profile?.disabledModels.includes(item.id)) ?? []);
    setModelMessage('');
  }

  function addSource() {
    const vm = vms.find(item => item.id === vmId);
    if (!vm || !target || sources.length >= 4) return;
    const service = services.find(item => item.id === target);
    const kind = sourceKind === 'file' ? 'file' : service?.type === 'docker' ? 'docker' : 'systemd';
    const value = sourceKind === 'file' ? target : service?.unitFile?.split('/').pop() || service?.name || '';
    if (kind === 'file' && (!/^\/[a-zA-Z0-9_./@ -]+\.(log|out|err|txt)(\.[0-9]+)?$/.test(value) || value.split('/').includes('..'))) { setError('Choose an absolute path for a .log, .out, .err, or .txt file.'); return; }
    if (!sources.some(source => source.vmId === vmId && source.target === value && source.kind === kind)) setSources(previous => [...previous, { vmId, kind, target: value, label: `${vm.label} · ${value}` }]);
    if(!mode)setMode('logs');setApproval(false);setComposerStatus('Source added.');
    setMenu(null); setTarget(''); setDraft(value => value.replace(/(^|\s)@[^\s]*$/, '$1')); inputRef.current?.focus();
  }

  async function attach(files: FileList | File[] | null) {
    if (!files || attaching) return;
    setAttaching(true); setError('');
    try {
      if (attachments.length + files.length > 4) throw new Error('Maximum 4 files allowed.');
      const added: ChatAttachment[] = [];
      for (const file of Array.from(files)) {
        if(file.name.length>200||/^\.env/i.test(file.name)||/^config\.json$/i.test(file.name))throw new Error('Credential file or invalid filename rejected.');
        if (['image/png','image/jpeg','image/webp'].includes(file.type)) {
          if(!providerCapabilities(provider,model).images)throw new Error('This provider adapter does not support image inputs.');
          if (file.size > 2 * 1024 * 1024) throw new Error('Image must be at most 2 MB.');
          const content = await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Unable to read image.'));reader.readAsDataURL(file);});
          added.push({name:file.name || 'clipboard.png',content,mediaType:file.type}); continue;
        }
        if (file.size > 64000 || /^\.env/i.test(file.name) || /^config\.json$/i.test(file.name) || !/\.(txt|log|out|err|md|json|csv|yaml|yml|sql|ts|tsx|js|go|py)$/i.test(file.name)) throw new Error('Use a text file up to 64 KB; credential files are rejected.');
        const content = await file.text(); if (content.includes('\0')) throw new Error('Binary files are not supported.');
        if(new TextEncoder().encode(content).length>64000)throw new Error('Text file must be at most 64,000 bytes.');
        added.push({ name: file.name, content });
      }
      if(attachmentCount.current+added.length>4)throw new Error('Maximum 4 files allowed.');
      attachmentCount.current+=added.length;setAttachments(previous => [...previous, ...added]);setApproval(false);setComposerStatus('Attachment added.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Unable to read file.'); }
    finally { setAttaching(false); }
  }

  async function loadModels() {
    modelController.current?.abort(); const abort = new AbortController(); modelController.current = abort;
    setLoadingModels(true); setModelMessage(''); setError('');
    try {
      const response = await fetch(`/api/ai/models?provider=${provider}`, {signal:abort.signal}); const data = await response.json();
      if (!response.ok) throw new Error(data.error); setModels(data.models); setModelMessage(data.message || `${data.models.length} models`);
    } catch (error) { if(!abort.signal.aborted) setError(error instanceof Error ? error.message : 'Unable to load models.'); }
    finally {if(!abort.signal.aborted) setLoadingModels(false);}
  }

  async function selectConversation(id: string) {
    const target = surfaceRef.current;
    setLoading(true);
    try {
      const response = await fetch('/api/ai/chat?conversation=' + encodeURIComponent(id));
      const data = await response.json() as { conversation?: Conversation; messages: Message[]; error?: string };
      if (!response.ok) throw new Error(data.error);
      const runtime = target === CODEX_CHAT_RUNTIME ? CODEX_CHAT_RUNTIME : '';
      if ((data.conversation?.runtime ?? '') !== runtime) throw new Error('This conversation belongs to a different Chat panel.');
      if (!embedded) {
        if (draft) workspaceDrafts.current.set(workspaceKey, draft);
        else workspaceDrafts.current.delete(workspaceKey);
      }
      conversationId.current = id;
      setConversationTitle(data.conversation?.title ?? '');
      setMessages(data.messages);
      const resumeModel = data.conversation?.resume_model;
      if (target === CODEX_CHAT_RUNTIME) {
        setModel(typeof resumeModel === 'string' && !codexConnection?.profile?.disabledModels.includes(resumeModel)
          ? resumeModel || codexConnection?.model || ''
          : codexConnection?.model ?? '');
        setEffort('default');
      }
      setDraft(embedded ? '' : workspaceDrafts.current.get(`${target}:${id}`) ?? '');
      setSources([]);setAttachments([]);setSkill('');setMode(null);setApproval(false);setError('');setFailedRequest(undefined);setMenu(null);setSelection(undefined);setMoreOpen(false);setRenaming(false);setVersionIndex({});
    } finally {
      setLoading(false);
    }
  }

  function openConversation(id: string) {
    void selectConversation(id).catch(failure => {
      setError(failure instanceof Error ? failure.message : 'Unable to load conversation.');
    });
  }

  async function createNewChat(projectId = selectedProjectId) {
    if (busy || loading || (codexPanel && codexReadiness !== 'ready')) return;
    const target = surfaceRef.current;
    try {
      const response = await fetch('/api/ai/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectId || undefined, runtime: codexPanel ? CODEX_CHAT_RUNTIME : undefined }),
      });
      const data = await response.json();
      if (!response.ok || !data.conversation) throw new Error(data.error || 'Unable to create chat.');
      if (surfaceRef.current === target) await selectConversation(data.conversation.id);
      await reloadSidebar();
    } catch (err) {
      if (surfaceRef.current === target) setError(err instanceof Error ? err.message : 'Unable to create chat.');
    }
  }

  async function patchConversationById(id: string, patch: { title?: string; archived?: boolean; pinned?: boolean; projectId?: string }) {
    if (!id) return;
    try {
      const response = await fetch('/api/ai/conversations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...patch }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to update conversation.');
      if (patch.title && id === conversationId.current) setConversationTitle(patch.title);
      setOpenChatMenuId('');
      await reloadSidebar();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update conversation.');
    }
  }

  async function patchActiveConversation(patch: { title?: string; archived?: boolean; pinned?: boolean; projectId?: string }) {
    if (!conversationId.current) return;
    await patchConversationById(conversationId.current, patch);
  }

  async function forkConversationById(id: string) {
    if (!id || busy) return;
    try {
      const response = await fetch('/api/ai/conversations/fork', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await response.json();
      if (!response.ok || !data.conversation) throw new Error(data.error || 'Unable to fork chat.');
      setMoreOpen(false);
      setOpenChatMenuId('');
      await selectConversation(data.conversation.id);
      await reloadSidebar();
      notify({ message: 'Forked conversation', tone: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fork chat.');
    }
  }

  async function forkActiveConversation() {
    if (conversationId.current) await forkConversationById(conversationId.current);
  }

  async function deleteConversationById(id: string) {
    if (!id || busy) return;
    const response = await fetch(`/api/ai/conversations?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to delete conversation.');
    setMoreOpen(false);
    setOpenChatMenuId('');
    const nextList = conversations.filter(item => item.id !== id && !item.archived && (item.runtime || 'chat') === surface);
    await reloadSidebar();
    if (id === conversationId.current) {
      if (nextList[0]) await selectConversation(nextList[0].id);
      else {
        conversationId.current = undefined;
        setConversationTitle('');
        setMessages([]);
      }
    }
  }

  async function deleteActiveConversation() {
    if (conversationId.current) await deleteConversationById(conversationId.current);
  }

  async function deleteProjectById(project: AiProject) {
    const response = await fetch(`/api/ai/projects?id=${encodeURIComponent(project.id)}`, { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to delete project.');
    setOpenProjectMenuId('');
    if (selectedProjectId === project.id) setSelectedProjectId('');
    await reloadSidebar();
    notify({ message: `Deleted project ${project.name}`, tone: 'accent' });
  }

  function copyTranscript() {
    const markdown = messages.map(m => `### ${m.role === 'user' ? 'User' : 'Assistant'}\n\n${m.content}`).join('\n\n---\n\n');
    void navigator.clipboard.writeText(markdown)
      .then(() => notify({ message: 'Transcript copied', tone: 'success' }))
      .catch(() => setError('Clipboard unavailable.'));
    setMoreOpen(false);
  }
  const sentDraft=useRef<{text:string;attachments:ChatAttachment[]}|undefined>(undefined);
  async function runChat(body:RunRequest,sent?:{text:string;attachments:ChatAttachment[]}) {
    if (busy) return;
    sentDraft.current=body.regenerateFrom?undefined:sent;// kept so Retry and Allow clear the composer like a plain send
    if (sideRunning === workspaceKey) {
      setError('A side chat response is running. Send when it finishes.');
      return;
    }
    if (body.runtime && codexReadiness !== 'ready') {
      setError('Check Codex readiness before sending.');
      return;
    }
    const selected = connections.find(item => item.provider === body.provider);
    if (!selected?.configured || !enabledProvider(selected)) { setError('Enable a provider in Settings → AI Provider.'); return; }
    if (selected.profile?.disabledModels.includes(body.model)) { setError('Select an enabled model.'); return; }
    if(body.attachments.some(file=>file.mediaType)&&!providerCapabilities(body.provider,body.model).images){setError('This provider adapter does not support image inputs.');return;}
    setBusy(true);setError('');setFailureKind('Connection / stream');setApproval(false);setMenu(null);setStage('sources');reveal.reset();followOutput.current=true;receivedResult.current=false;setFailedRequest(undefined);setSteps([]);setAgentActivities([]);
    const activeController=new AbortController();controller.current=activeController;
    if(sent){setDraft('');setAttachments([]);}// clear composer as soon as the send starts
    if(!body.regenerateFrom)setMessages(previous=>[...previous,{created_at:new Date().toISOString(),role:'user',content:body.message}]);
    try {
      const response=await fetch('/api/ai/chat',{method:'POST',signal:activeController.signal,headers:{'Content-Type':'application/json',Accept:'text/event-stream'},body:JSON.stringify(body)});
      if(response.status===428){const data=await response.clone().json();if(data.approvalRequired)setApproval(true);}
      if(!response.ok)setFailureKind(response.status===401||response.status===403?'Authentication':response.status===409?'Another response is running':response.status===428?'Approval required':response.status===400?'Input or model':'Provider / connection');
      const data=await readChatResponse(response,event=>{
        if(event.type==='delta') reveal.append(event.text);
        if(event.type==='status'){
          setStage(event.stage);
          setSteps(previous=>[...previous,{stage:event.stage,at:new Date().toISOString()}].slice(-100));
        }
        if(event.type==='activity'){
          setAgentActivities(previous=>{
            const index = previous.findIndex(item=>item.id===event.activity.id);
            if(index===-1) return [...previous,event.activity].slice(-64);
            return previous.map((item,position)=>position===index?event.activity:item);
          });
        }
      });
      receivedResult.current=true;
      if(data.variantOf)setVersionIndex(previous=>{const next={...previous};delete next[data.variantOf!];return next;});
      if (data.conversationId) {
        if (!conversationId.current && !body.conversationId) {
          const nextKey = `${surface}:${data.conversationId}`;
          setWorkspaceByConversation(previous => {
            if (!previous[workspaceKey] || previous[nextKey]) return previous;
            const next = { ...previous, [nextKey]: previous[workspaceKey] };
            delete next[workspaceKey];
            return next;
          });
        }
        conversationId.current = data.conversationId;
      }
      await reveal.finish(data.message);
      if(activeController.signal.aborted)throw new DOMException('Stopped.','AbortError');
      setMessages(previous=>[...previous,{created_at:new Date().toISOString(),role:'assistant',content:data.message,sources:data.sources,artifact:data.artifact,provider:body.provider,model:body.model,variantOf:data.variantOf,steps:data.steps,activity:data.activity,runtime:data.runtime}]);
      setComposerStatus('Response completed.');window.dispatchEvent(new Event('chat-updated'));
    }catch(error){
      const stopped=activeController.signal.aborted;
      if(!body.regenerateFrom)setMessages(previous=>previous.slice(0,-1));
      if(sent){setDraft(current=>current===''?sent.text:current);setAttachments(current=>current.length?current:sent.attachments);}// restore only if the user has not typed since
      setError(stopped?'Stopped.':error instanceof Error?error.message:'Chat failed.');
      if(!stopped)setFailedRequest({...body,approved:body.permission==='ask'?false:body.approved});
    }finally{setBusy(false);setStopping(false);reveal.reset();receivedResult.current=false;controller.current=null;inputRef.current?.focus();}
  }
  async function send(approved=false, textOverride?:string, regenerateFrom?:number) {
    const input=textOverride??draft;
    if(busy||attaching||(!input.trim()&&!attachments.length)||loading)return;
    const parsed=parseComposerInput(input, skills);
    if(parsed.error){setError(parsed.error);return;}
    const slash=input.match(/^\/(\S+)/)?.[1];
    if(slash&&!skills.some(item=>item.id===slash)){setError('Select an available skill with /.');return;}
    if (!parsed.skill && skill && !skills.some(item => item.id === skill)) { setSkill(''); setError('Skill is disabled. Re-select a workflow.'); return; }
    const currentMode=parsed.mode??mode;
    const original=regenerateFrom?messages.find(message=>message.id===regenerateFrom):undefined;
    const context=composerContext(currentMode,sources);
    const activeSources=original?(original.contextSources??(original.sources??[]).filter(source=>source.vmId&&source.kind&&source.target).map(source=>({vmId:source.vmId!,kind:source.kind as LogSource['kind'],target:source.target!,label:source.label}))).slice(0,4):context.sources;
    if(!regenerateFrom&&currentMode&&!activeSources.length){setError('Select an SSH host source first.');setMenu('source');return;}
    if(attachments.some(file=>file.mediaType)&&!providerCapabilities(provider,model).images){setError('This provider adapter does not support image inputs.');return;}
    const text=parsed.draft.trim()||(parsed.mode||parsed.skill?input.trim():'')||(attachments.some(file=>file.mediaType)?'Analyze attached image.':'Analyze attached file.');
    const body:RunRequest={runtime:codexPanel ? CODEX_CHAT_RUNTIME : undefined,provider,model,effort:supportsEffort(provider,model)?effort:'default',permission,approved,message:text,sources:activeSources,attachments:[...attachments],skill:parsed.skill||skill,diagnostic:context.diagnostic,includeResources:context.includeResources,conversationId:conversationId.current,regenerateFrom,historyVersions:visibleMessages.filter(message=>message.role==='assistant').map(root=>{const variants=[root,...messages.filter(item=>root.id!==undefined&&item.variantOf===root.id)];return variants[Math.min(versionIndex[root.id!]??variants.length-1,variants.length-1)].id;}).filter((id):id is number=>id!==undefined)};
    const sent=textOverride===undefined&&!regenerateFrom?{text:draft,attachments:[...attachments]}:undefined;
    if(permission==='ask'&&activeSources.length&&!approved){sentDraft.current=sent;setFailedRequest(body);setApproval(true);return;}
    await runChat(body,sent);
  }

  async function clear() {
    if (!conversationId.current) return;
    const response = await fetch(`/api/ai/chat?conversation=${encodeURIComponent(conversationId.current)}`, { method: 'DELETE' });
      if (response.ok) { setMessages([]); setError(''); window.dispatchEvent(new Event('chat-updated')); } else setError('Unable to clear history.');
  }
  async function showArtifacts() {
    setMenu('artifacts');setArtifactLoading(true);
    try { const response = await fetch('/api/artifacts'); const data = await response.json(); if (!response.ok) throw new Error(data.error); setArtifactFiles(data.files.filter((file: {name:string; size:number})=>file.size <= 64000 && /\.(md|txt|json|csv|sql|py|js|ts|yaml|yml|log)$/i.test(file.name)));  }
    catch { setError('Unable to load artifacts.'); }finally{setArtifactLoading(false);}
  }
  async function attachArtifact(name: string) {
    if(attaching)return;
    if (attachmentCount.current >= 4) { setError('Maximum 4 files allowed.'); return; }
    setAttaching(true);
    try { const response = await fetch(`/api/artifacts?name=${encodeURIComponent(name)}`); const data = await response.json(); if (!response.ok) throw new Error(data.error); if(typeof data.content!=='string'||new TextEncoder().encode(data.content).length>64000||data.content.includes('\0'))throw new Error('Invalid artifact.');if(attachmentCount.current>=4)throw new Error('Maximum 4 files allowed.');attachmentCount.current++;setAttachments(previous=>[...previous,{name:name.split('/').pop()!,content:data.content}]);setApproval(false); setMenu(null); }
    catch { setError('Unable to read artifact.'); }finally{setAttaching(false);}
  }

  async function stop() {
    if(stopping)return;
    if(receivedResult.current){reveal.reset();return;}
    setStopping(true);
    const id = conversationId.current;
    const url = '/api/ai/chat/cancel' + (id ? '?conversation=' + encodeURIComponent(id) : '');
    try { const response=await fetch(url, { method: 'POST',signal:AbortSignal.timeout(5000) });if(!response.ok)throw new Error('Cancel failed'); }
    catch { setError('Stop request could not be confirmed.'); }
    finally { controller.current?.abort();reveal.reset(); }
  }

  const visibleMessages=messages.filter(message=>!message.variantOf||!messages.some(root=>root.id===message.variantOf));
  const activeConversation = conversations.find(item => item.id === conversationId.current);
  const activeProject = projects.find(p => p.id === (activeConversation?.project_id || selectedProjectId)) ?? null;
  const checkout = activeProject?.source_type === 'local' && activeProject.id === activeConversation?.project_id
    ? activeProject.folder_path : undefined;
  const searchLower = sidebarSearch.trim().toLowerCase();
  const filteredConversations = useMemo(
    () => conversations.filter(c => {
      if ((c.runtime || 'chat') !== surface) return false;
      if (!showArchived && c.archived) return false;
      if (searchLower && !c.title.toLowerCase().includes(searchLower)) return false;
      return true;
    }),
    [conversations, showArchived, searchLower, surface],
  );
  const recentConversations = filteredConversations.filter(c => !c.project_id);

  const summaryOutputs = useMemo(() => {
    const out: string[] = [];
    for (const msg of messages) {
      if (msg.artifact && !out.includes(msg.artifact)) out.push(msg.artifact);
    }
    return out;
  }, [messages]);
  const summarySteps = useMemo(() => {
    const list: RunStep[] = [];
    for (const msg of messages) {
      if (msg.steps?.length) list.push(...msg.steps);
    }
    return list;
  }, [messages]);
  const activityCount = messages.reduce((count, message) => count + (message.activity?.length ?? 0), 0);
  const summarySources = useMemo(() => {
    const seen = new Set<string>();
    const list: { label: string; meta: string }[] = [];
    const add = (label: string, meta: string) => {
      const key = `${meta}:${label}`;
      if (!seen.has(key)) { seen.add(key); list.push({ label, meta }); }
    };
    for (const msg of messages) {
      for (const s of msg.sources ?? []) {
        add(s.label, `Shared · ${s.kind ?? 'evidence'}`);
      }
      for (const a of msg.attachments ?? []) {
        add(a.name, 'Shared · attachment');
      }
    }
    for (const s of sources) {
      add(s.label, `Draft · ${s.kind}`);
    }
    for (const a of attachments) add(a.name, 'Draft · attachment');
    return list;
  }, [messages, sources, attachments]);

  async function importCodexThread(threadId: string) {
    if (busy || loading || importingThreadId) return;
    setImportingThreadId(threadId);
    setError('');
    try {
      const response = await fetch('/api/ai/runtime/threads/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'codex', threadId }),
      });
      const data = await response.json() as { conversation?: Conversation; error?: string };
      if (!response.ok || !data.conversation) throw new Error(data.error || 'Unable to load Codex session.');
      await reloadSidebar();
      await selectConversation(data.conversation.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to load Codex session.');
    } finally {
      setImportingThreadId('');
    }
  }

  const codexSessions = useMemo(
    () => conversations.filter(item => item.runtime === CODEX_CHAT_RUNTIME && (showArchived || !item.archived)),
    [conversations, showArchived],
  );

  const resumable = codexPanel && !messages.length
    ? conversations.find(item => item.runtime === CODEX_CHAT_RUNTIME && !item.archived && item.id !== conversationId.current
      && (!selectedProjectId || item.project_id === selectedProjectId)
      && typeof item.resume_model === 'string' && (item.resume_model !== '' || !codexConnection?.model)
      && !codexConnection?.profile?.disabledModels.includes(item.resume_model))
    : undefined;

  const chatMain = (
    <div className="h-full min-h-0 flex flex-1 flex-col text-[var(--ui-text)]" data-testid="chat-page">
      {!embedded && inRouter && <ConversationDeepLink ready={!loading} onOpen={openConversation} />}
      {confirmation&&<ConfirmDialog confirmation={confirmation} onClose={()=>setConfirmation(undefined)}/>}
      <ChatProjectModal
        open={projectModalOpen}
        vms={vms}
        initialProject={editingProject}
        onClose={() => { setProjectModalOpen(false); setEditingProject(null); }}
        onCreated={project => {
          setProjects(prev => [project, ...prev]);
          setSelectedProjectId(project.id);
          if (conversationId.current) {
            void patchActiveConversation({ projectId: project.id });
          }
          notify({ message: `Created project ${project.name}`, tone: 'success' });
        }}
        onUpdated={updated => {
          setProjects(prev => prev.map(p => (p.id === updated.id ? updated : p)));
          setEditingProject(null);
          notify({ message: `Updated project ${updated.name}`, tone: 'success' });
        }}
      />
      {!embedded && (
        <PageTitleExtra>
          <Tooltip content={sidebarOpen ? 'Hide chat sidebar' : 'Show chat sidebar'} side="bottom">
            <button
              type="button"
              aria-label="Toggle chat sidebar"
              aria-pressed={sidebarOpen}
              onClick={() => setSidebarOpen(v => !v)}
              className="icon-action !h-7 !w-7 text-[var(--ui-text-muted)]"
            >
              <AppIcon name="sidebar" size={16} />
            </button>
          </Tooltip>
        </PageTitleExtra>
      )}
      <PageActions inline={embedded}>
        <div className="flex flex-wrap items-center gap-1.5">
          {embedded && <ConversationPicker activeId={conversationId.current} projects={projects} disabled={busy||loading} onSelect={selectConversation} />}
          {activeProject && !embedded && (
            <span data-testid="project-badge" className="hidden sm:inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs text-[var(--ui-text-muted)] hover:bg-[var(--ui-hover)]">
              <AppIcon name={activeProject.source_type === 'ssh' ? 'command-line' : 'folder'} size={12} />
              <span className="truncate max-w-[8rem]">{activeProject.name}</span>
            </span>
          )}
          {renaming && conversationId.current ? (
            <form
              className="flex items-center gap-1"
              onSubmit={e => {
                e.preventDefault();
                if (renameDraft.trim()) void patchActiveConversation({ title: renameDraft.trim() });
                setRenaming(false);
              }}
            >
              <input
                aria-label="Rename conversation"
                className="ui-field ui-field-sm max-w-[13rem]"
                value={renameDraft}
                autoFocus
                onChange={e => setRenameDraft(e.target.value)}
                onBlur={() => setRenaming(false)}
              />
            </form>
          ) : null}

          {!embedded && <>
          <Tooltip content="Summary" side="bottom">
            <button
              type="button"
              aria-label="Summary"
              aria-pressed={summaryOpen}
              onClick={() => {
                const next = !summaryOpen;
                setSummaryOpen(next);
                if (next) {
                  if (workspaceVisible) updateWorkspace(previous => ({ ...previous, view: 'hidden' }));
                  if (!embedded) announceRightDrawerOpen('summary');
                }
              }}
              className={`${smallControl} ${summaryOpen ? 'bg-[var(--ui-hover)] text-[var(--ui-text)] rounded-lg' : ''}`}
            >
              <ActionIcon name="summary" />
            </button>
          </Tooltip>

          <Tooltip content="Clear history" side="bottom">
            <button
              type="button"
              onClick={() => setConfirmation({ title: 'Clear messages', target: conversationTitle, description: 'Clear all messages? Saved artifacts remain.', action: clear })}
              disabled={busy || !messages.length}
              aria-label="Clear history"
              className={smallControl}
            >
              <ActionIcon name="trash" />
            </button>
          </Tooltip>

          <div ref={moreRef} className="relative">
            <Tooltip content="More" side="bottom">
              <button
                type="button"
                aria-label="Conversation actions"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen(v => !v)}
                className={smallControl}
              >
                <AppIcon name="dots-horizontal" size={16} />
              </button>
            </Tooltip>
            {moreOpen && (
              <div role="menu" aria-label="Conversation actions menu" className="chat-topbar-menu space-y-0.5">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!conversationId.current || busy}
                  onClick={() => { setRenameDraft(conversationTitle || 'New conversation'); setRenaming(true); setMoreOpen(false); }}
                  className="composer-menu-item"
                >
                  <AppIcon name="edit" size={14} />
                  <span>Rename</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!conversationId.current || busy}
                  onClick={() => { void patchActiveConversation({ pinned: !activeConversation?.pinned }); setMoreOpen(false); }}
                  className="composer-menu-item"
                >
                  <AppIcon name={activeConversation?.pinned ? 'star-filled' : 'star'} size={14} />
                  <span>{activeConversation?.pinned ? 'Unpin chat' : 'Pin chat'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!conversationId.current || busy}
                  onClick={() => void forkActiveConversation()}
                  className="composer-menu-item"
                >
                  <AppIcon name="branch" size={14} />
                  <span>Fork chat</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!messages.length}
                  onClick={copyTranscript}
                  className="composer-menu-item"
                >
                  <AppIcon name="copy" size={14} />
                  <span>Copy transcript</span>
                </button>
                <SpaLink
                  role="menuitem"
                  to="/artifacts"
                  className="composer-menu-item"
                >
                  <AppIcon name="arrow-out-square" size={14} />
                  <span>Open workspace</span>
                </SpaLink>
                {projects.length > 0 && conversationId.current && (
                  <div className="border-t border-[var(--ui-border)] my-1 pt-1">
                    <span className="block px-2 py-1 text-[11px] font-semibold text-[var(--ui-text-muted)]">Move to project</span>
                    {projects.map(proj => (
                      <button
                        key={proj.id}
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => { void patchActiveConversation({ projectId: proj.id }); setMoreOpen(false); }}
                        className="composer-menu-item justify-between"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <AppIcon name="folder" size={13} />
                          <span className="truncate">{proj.name}</span>
                        </span>
                        {activeConversation?.project_id === proj.id && <AppIcon name="check" size={13} />}
                      </button>
                    ))}
                    {activeConversation?.project_id && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        onClick={() => { void patchActiveConversation({ projectId: '' }); setMoreOpen(false); }}
                        className="composer-menu-item text-xs text-[var(--ui-text-muted)]"
                      >
                        <AppIcon name="x-small" size={13} />
                        <span>Remove from project</span>
                      </button>
                    )}
                  </div>
                )}
                <div className="border-t border-[var(--ui-border)] my-1 pt-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!conversationId.current || busy}
                    onClick={() => { void patchActiveConversation({ archived: !activeConversation?.archived }); setMoreOpen(false); }}
                    className="composer-menu-item"
                  >
                    <AppIcon name="archive" size={14} />
                    <span>{activeConversation?.archived ? 'Unarchive' : 'Archive'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!conversationId.current || busy}
                    onClick={() => {
                      setMoreOpen(false);
                      setConfirmation({
                        title: 'Delete conversation',
                        target: conversationTitle || 'Conversation',
                        description: 'Permanently delete this conversation and its messages?',
                        action: deleteActiveConversation,
                      });
                    }}
                    className="composer-menu-item text-[var(--ui-danger-fg)]"
                  >
                    <AppIcon name="trash" size={14} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            )}
          </div>
          </>}
          {!embedded && (
            <Tooltip content={workspaceVisible ? 'Hide tabs' : 'Show tabs'} side="bottom">
              <button
                type="button"
                ref={workspaceToggle}
                disabled={loading}
                aria-label={workspaceVisible ? 'Hide tabs' : 'Show tabs'}
                aria-expanded={workspaceVisible}
                aria-controls={workspaceId}
                onClick={toggleWorkspace}
                className={`${smallControl} ${workspaceVisible ? 'bg-[var(--ui-hover)] text-[var(--ui-text)] rounded-lg' : ''}`}
              >
                <AppIcon name="workspace" size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      </PageActions>

      {!embedded && <PanelTabs
        ariaLabel="Chat panels"
        idPrefix={panelId}
        className="chat-surface-tabs"
        value={surface}
        tabs={[
          { id: 'chat', label: 'Chat', disabled: codexPanel && (busy || loading || attaching) },
          { id: CODEX_CHAT_RUNTIME, label: 'Codex App Server', disabled: !codexPanel && (busy || loading || attaching) },
        ]}
        onChange={changeSurface}
      />}
      {!embedded && <div hidden role="tabpanel" id={`${panelId}-${codexPanel ? 'chat' : CODEX_CHAT_RUNTIME}-panel`} />}
      <div className="chat-tools-layout flex-1 min-h-0" data-view={workspaceVisible ? workspace.view : 'hidden'}
        style={{ '--chat-tools-width': `${workspace.width ?? WORKSPACE_WIDTH.default}%` } as CSSProperties}>
      <div className="chat-tools-conversation flex-1 min-w-0 min-h-0 flex relative"
        data-summary-open={summaryOpen ? 'true' : 'false'}
        role={embedded ? undefined : 'tabpanel'}
        id={embedded ? undefined : `${panelId}-${surface}-panel`}
        aria-labelledby={embedded ? undefined : `${panelId}-${surface}`}>
        <div className="chat-summary-pusher flex-1 min-w-0 min-h-0 flex flex-col">
          <div ref={scrollContainerRef} className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${embedded ? 'px-3' : 'px-4 md:px-8'}`} aria-busy={busy} onScroll={event=>{const node=event.currentTarget;followOutput.current=node.scrollHeight-node.scrollTop-node.clientHeight<160;}}>
            <div className="max-w-3xl mx-auto py-6 space-y-6">
              {codexPanel && <CodexChatPanel readiness={codexReadiness} toolsIssue={codexToolsIssue}
                empty={!loading && !messages.length} resumable={resumable}
                sessions={codexSessions}
                runtimeThreads={codexThreads}
                threadsLoading={codexThreadsLoading}
                importingThreadId={importingThreadId}
                onRetry={() => void reloadSettings().catch(() => {})}
                onContinue={item => openConversation(item.id)}
                onImportThread={threadId => void importCodexThread(threadId)} />}
              {conversationTitle&&<p className="text-xs text-[var(--ui-text-muted)]">{conversationTitle}</p>}
              {loading && <Skeleton variant="card" label="Loading…" className="rounded-2xl" />}
              {!codexPanel && !loading && !messages.length && (
                <div className="py-12 text-center">
                  <h2 className="text-xl font-medium tracking-tight">{activeProject ? `What should we work on in ${activeProject.name}?` : 'What would you like to inspect?'}</h2>
                  <p className="mt-2 text-xs text-[var(--ui-text-muted)]">@ log source · / skill · ! diagnostics</p>
                  <div className="flex flex-wrap justify-center gap-2 mt-5">
                    {[
                      { label: 'Analyze logs', icon: 'search' as const, draft: '/diagnose Analyze logs and find the root cause.', mode: 'logs' },
                      { label: 'Check resources', icon: 'capacity' as const, draft: '!resources ', mode: 'resources' },
                      { label: 'Summarize incident', icon: 'file' as const, draft: '/summarize Summarize findings from selected sources.', mode: 'logs' },
                    ]
                      .filter(item => !item.draft.startsWith('/') || skills.some(skill => item.draft.startsWith('/' + skill.id + ' ')))
                      .map(item => (
                        <button
                          type="button"
                          className="ui-button ui-button-sm chat-starter-chip"
                          key={item.label}
                          onClick={() => {
                            setDraft(item.draft.replace(/^!(logs|status|resources)\s*/, '').replace(/^\/(diagnose|summarize)\s*/, ''));
                            setMode(item.mode as ComposerMode);
                            setSkill(item.label === 'Summarize incident' ? 'summarize' : item.mode === 'logs' ? 'diagnose' : '');
                            setApproval(false);
                            if (!sources.length) setMenu('source');
                            inputRef.current?.focus();
                          }}
                        >
                          <AppIcon name={item.icon} size={14} className="text-[var(--ui-text-muted)]" />
                          <span>{item.label}</span>
                        </button>
                      ))}
                  </div>
                </div>
              )}
              {visibleMessages.map((root,index) => {
                const variants=[root,...messages.filter(item=>item.variantOf===root.id&&root.id!==undefined)];
                const selected=versionIndex[root.id??index]??variants.length-1;
                const message=variants[Math.min(selected,variants.length-1)];
                const selectedText=selection?.key===String(root.id??index)?selection.text:'';
                if (message.role === 'user') {
                  const userTime = formatMessageTimestamp(message.created_at);
                  return (
                    <div key={root.id ?? index} className="chat-user-wrap ml-auto max-w-[85%]">
                      <article
                        onMouseUp={event=>{const range=window.getSelection();const text=range?.toString().slice(0,4000);if(text&&range?.anchorNode&&event.currentTarget.contains(range.anchorNode))setSelection({key:String(root.id??index),text});}}
                        aria-label="Your message"
                        className="chat-user-bubble w-full rounded-2xl px-4 py-3"
                      >
                        <div className="whitespace-pre-wrap break-words text-sm leading-7">{message.content}</div>
                      </article>
                      <div className="chat-user-meta">
                        {userTime && (
                          <span title={new Date(message.created_at!).toLocaleString()} className="inline-flex items-center gap-1">
                            <AppIcon name="clock" size={12} />
                            <span>{userTime}</span>
                          </span>
                        )}
                        <span className="ui-tip-wrap" data-tooltip="Copy">
                          <button
                            type="button"
                            aria-label="Copy message"
                            onClick={() => void navigator.clipboard.writeText(message.content).catch(() => setError('Clipboard unavailable.'))}
                            className="chat-msg-icon-btn"
                          >
                            <AppIcon name="copy" size={13} />
                          </button>
                        </span>
                        <span className="ui-tip-wrap" data-tooltip="Edit message">
                          <button
                            type="button"
                            aria-label="Edit message"
                            disabled={busy}
                            onClick={() => { setDraft(message.content); inputRef.current?.focus(); }}
                            className="chat-msg-icon-btn"
                          >
                            <AppIcon name="edit" size={13} />
                          </button>
                        </span>
                      </div>
                    </div>
                  );
                }
                return (
                  <article key={root.id??index} onMouseUp={event=>{const range=window.getSelection();const text=range?.toString().slice(0,4000);if(text&&range?.anchorNode&&event.currentTarget.contains(range.anchorNode))setSelection({key:String(root.id??index),text});}} aria-label="AI response" className="chat-assistant-wrap max-w-full">
                    <AgentActivity items={message.activity ?? []} />
                    <MarkdownOutput content={message.content} timestamp={message.created_at} />
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {variants.length>1&&(
                        <>
                          <span className="ui-tip-wrap" data-tooltip="Previous version">
                            <button type="button" className="chat-msg-icon-btn" aria-label="Previous version" disabled={selected===0} onClick={()=>setVersionIndex(previous=>({...previous,[root.id??index]:selected-1}))}><AppIcon name="caret-left" size={13} /></button>
                          </span>
                          <span className="text-xs text-[var(--ui-text-muted)]">{selected+1}/{variants.length}</span>
                          <span className="ui-tip-wrap" data-tooltip="Next version">
                            <button type="button" className="chat-msg-icon-btn" aria-label="Next version" disabled={selected>=variants.length-1} onClick={()=>setVersionIndex(previous=>({...previous,[root.id??index]:selected+1}))}><AppIcon name="caret-right" size={13} /></button>
                          </span>
                        </>
                      )}
                      {message.id&&(
                        <span className="ui-tip-wrap" data-tooltip="Regenerate response">
                          <button type="button" className="ui-button ui-button-ghost ui-button-sm" disabled={busy||!!message.attachments?.length} onClick={()=>void send(false,'Regenerate',message.id)}><AppIcon name="reload" size={13} /><span>Regenerate</span></button>
                        </span>
                      )}
                      <span className="ui-tip-wrap" data-tooltip="Summarize response">
                        <button type="button" className="ui-button ui-button-ghost ui-button-sm" disabled={busy} onClick={()=>{changeDraft('/summarize Summarize the following excerpt:\n'+(selectedText||message.content).slice(0,8000));inputRef.current?.focus();}}><AppIcon name="file" size={13} /><span>Summarize</span></button>
                      </span>
                      {selectedText&&(
                        <button type="button" className="ui-button ui-button-ghost ui-button-sm" disabled={busy} onClick={()=>{changeDraft('/explain Explain the following excerpt:\n'+selectedText);setSelection(undefined);inputRef.current?.focus();}}><AppIcon name="info" size={13} /><span>Explain selection</span></button>
                      )}
                      {!embedded && selectedText && message.id && <Button variant="ghost" size="sm" leadingIcon={<AppIcon name="chats" size={13} />}
                        onClick={() => openSideFromSelection({ messageId: message.id!, text: selectedText })}>
                        Ask in side chat
                      </Button>}
                    </div>
                    <RunTimeline steps={message.steps??[]}/>
                    {!!message.sources?.length&&<SourceEvidence sources={message.sources} />}
                    {message.artifact&&<SpaLink className="ui-button ui-button-ghost ui-button-sm mt-2" to={'/artifacts?name='+encodeURIComponent(message.artifact)}>Open output <AppIcon name="arrow-up-right" size={13} /></SpaLink>}
                    {message.role==='assistant'&&message.provider&&<p className="text-xs text-[var(--ui-text-muted)] mt-2">{message.runtime==='codex-app-server'?'Codex App Server':message.provider} · {message.model||'Default model'}</p>}
                  </article>
                );
              })}
              {busy && <article aria-label="AI response streaming" className="streaming-answer"><AIRunPanel text={reveal.text} busy stage={stage} steps={steps} activity={agentActivities}/></article>}
            </div>
          </div>
          <div className={`shrink-0 pb-4 ${embedded ? 'px-2' : 'px-4 md:px-8'}`}><div className="max-w-3xl mx-auto relative">
      {error&&<div role="alert" className="mb-2 whitespace-pre-wrap break-words text-xs text-[var(--ui-danger-fg)]">{failureKind&&failedRequest&&<strong>{failureKind}: </strong>}{error}{failedRequest&&<button type="button" disabled={busy} className="ui-button ml-2" onClick={()=>{if(failedRequest.permission==='ask'&&failedRequest.sources.length)setApproval(true);else void runChat(failedRequest,sentDraft.current);}}>Retry</button>}</div>}
      {approval && <div role="alertdialog" aria-label="Log read permission" className="mb-2 rounded-xl border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)] p-3 text-sm flex flex-wrap items-center gap-3"><span className="flex-1">Read and send {failedRequest?.sources.length??sources.length} sources to {PROVIDERS.find(item => item.id === (failedRequest?.provider??provider))?.name}? Only the selected sources and attachments are read and sent now. Agent tools stay read-only.</span><Button variant="primary" size="sm" onClick={() => {if(failedRequest)void runChat({...failedRequest,approved:true},sentDraft.current);else void send(true);}}>Allow</Button><Button size="sm" onClick={() => setApproval(false)}>Cancel</Button></div>}
      {(!codexPanel || codexReadiness === 'ready' || busy) && <ChatComposer embedded={embedded} draft={draft} mode={mode} menu={menu} sources={sources} attachments={attachments} skill={skill}
        provider={provider} model={model} models={models} connections={connections} effort={effort} permission={permission} activeProject={activeProject}
        codexPanel={codexPanel}
        vms={vms} selectedWorkVmId={selectedWorkVmId} onSelectWorkVmId={id => { setSelectedWorkVmId(id); setVmId(id); setTarget(''); }}
        repoConnectors={repoConnectors} selectedRepoConnectorId={selectedRepoConnectorId} onSelectRepoConnectorId={setSelectedRepoConnectorId}
        busy={busy} loading={loading} attaching={attaching} stopping={stopping} loadingModels={loadingModels} modelMessage={modelMessage} status={composerStatus} inputRef={inputRef}
        onDraft={changeDraft} onMode={chooseMode} onMenu={setMenu} onProvider={selectProvider}
        onModel={value=>{setModel(value);setEffort('default');setApproval(false);}} onEffort={value=>{setEffort(value);setApproval(false);}} onPermission={value=>{setPermission(value);setApproval(false);}}
        onRemoveSource={index=>{setSources(previous=>previous.filter((_,i)=>i!==index));setApproval(false);}}
        onRemoveAttachment={index=>{setAttachments(previous=>previous.filter((_,i)=>i!==index));setApproval(false);}} onRemoveSkill={()=>{setSkill('');setApproval(false);}}
        onAttach={attach} onArtifacts={()=>void showArtifacts()} onLoadModels={()=>void loadModels()} onSend={()=>void send()} onStop={()=>void stop()}
        panel={<>
          {menu==='artifacts'&&<>{artifactLoading?<p role="status">Loading artifacts…</p>:!artifactFiles.length?<p className="text-sm">No text artifacts yet.</p>:artifactFiles.map(file=><button type="button" key={file.name} disabled={attaching} onClick={()=>void attachArtifact(file.name)} className="composer-menu-item truncate">{file.name}</button>)}</>}
          {menu==='source'&&<div className="space-y-2">
            <Select aria-label="Source SSH host" className={field} value={vmId} onChange={event=>{setVmId(event.target.value);setTarget('');}}><option value="">Select SSH host</option>{vms.map(vm=><option key={vm.id} value={vm.id}>{vm.label}</option>)}</Select>
            {!vms.length&&<p className="text-xs text-[var(--ui-text-muted)]">No SSH hosts configured yet. Add one in Terminal SSH.</p>}
            <div className="flex gap-2"><button type="button" aria-pressed={sourceKind==='service'} onClick={()=>{setSourceKind('service');setTarget('');}} className="ui-button">Service</button><button type="button" aria-pressed={sourceKind==='file'} onClick={()=>{setSourceKind('file');setTarget('');}} className="ui-button">Log file</button></div>
            {sourceKind==='service'?<Select aria-label="Source service" className={field} value={target} onChange={event=>setTarget(event.target.value)} disabled={scanning||!vmId}><option value="">{scanning?'Scanning services…':'Select service / container'}</option>{services.map(service=><option key={service.id} value={service.id}>{service.name} · {service.type}</option>)}</Select>:<input aria-label="Log file path" className={`${field} font-mono`} value={target} autoComplete="off" spellCheck={false} onChange={event=>setTarget(event.target.value)} placeholder="/var/log/application.log…"/>}
            <button type="button" disabled={!vmId||!target||sources.length>=4} onClick={addSource} className="ui-button">Add</button>
          </div>}
          {menu==='skills'&&!skills.length&&<p className="p-2 text-sm">{skillCatalogError ? 'Unable to load skill catalog.' : 'No enabled skills.'}</p>}
          {menu==='skills'&&skills.map(item=><button type="button" key={item.id} onClick={()=>{setSkill(item.id);setApproval(false);setDraft(value=>value.replace(/(^|\s)\/[^\s]*$/,'$1'));setMenu(null);inputRef.current?.focus();}} className="composer-menu-item" aria-pressed={skill===item.id}><span className="min-w-0 break-all">/{item.id}</span>{skill===item.id&&<AppIcon name="check" size={14} />}</button>)}
        </>}/>}
          </div></div>
        </div>

        {summaryOpen && (
          <aside aria-label="Conversation summary" className="chat-summary-drawer">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--ui-text-muted)]">Outputs</span>
              <div className="flex items-center gap-1">
                <SpaLink to="/artifacts" aria-label="Open outputs workspace" className="chat-msg-icon-btn">
                  <AppIcon name="add-small" size={14} />
                </SpaLink>
                <button type="button" aria-label="Close summary" onClick={() => setSummaryOpen(false)} className="chat-msg-icon-btn">
                  <AppIcon name="x-small" size={14} />
                </button>
              </div>
            </div>
            {summaryOutputs.length > 0 ? (
              <div className="space-y-1">
                {summaryOutputs.map(name => (
                  <SpaLink key={name} to={`/artifacts?name=${encodeURIComponent(name)}`} className="composer-menu-item text-xs">
                    <AppIcon name="file" size={13} />
                    <span className="truncate">{name}</span>
                  </SpaLink>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[var(--ui-text-muted)]">No outputs generated yet.</p>
            )}

            <div className="border-t border-[var(--ui-border)] pt-2.5 space-y-1.5">
              <span className="block text-xs font-medium text-[var(--ui-text-muted)]">Run Steps &amp; Agent</span>
              <div className="flex items-center gap-2 text-xs text-[var(--ui-text)]">
                <ProviderBrandIcon provider={provider} size={15} />
                <span>{activityCount ? `${activityCount} agent activities` : summarySteps.length ? `${summarySteps.length} run stages` : `${provider} · ${model || 'Default model'}`}</span>
              </div>
            </div>

            <div className="border-t border-[var(--ui-border)] pt-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--ui-text-muted)]">Sources</span>
                <button
                  type="button"
                  aria-label="Add source"
                  onClick={() => setMenu('source')}
                  className="chat-msg-icon-btn"
                >
                  <AppIcon name="add-small" size={14} />
                </button>
              </div>
              {summarySources.length > 0 ? (
                <div className="space-y-1">
                  {summarySources.map((src, idx) => (
                    <div key={`${src.label}-${idx}`} className="flex items-center gap-2 text-xs py-0.5 text-[var(--ui-text-muted)]">
                      <AppIcon name="link" size={12} className="flex-none" />
                      <span className="truncate flex-1 text-[var(--ui-text)]">{src.label}</span>
                      <span className="text-[11px] uppercase">{src.meta}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--ui-text-muted)]">No log sources or attachments linked.</p>
              )}
            </div>
          </aside>
        )}
      </div>
      {workspaceVisible && workspace.view === 'split' && <ChatWorkspaceDivider controls={workspaceId}
        width={workspace.width ?? WORKSPACE_WIDTH.default}
        onResize={width => updateWorkspace(previous => ({ ...previous, width }))} />}
      <div id={workspaceId} className="chat-tools-slot" hidden={!workspaceVisible}>
        {!embedded && workspace.tabs.length > 0 && <ChatWorkspaceTabs key={workspaceKey} state={workspace} visible={workspaceVisible}
          onChange={updateWorkspace} onHide={hideWorkspace} sources={summarySources} artifacts={summaryOutputs}
          conversation={conversationId.current} checkout={checkout}
          parentBusy={busy} provider={provider} model={model}
          providerReady={!!connections.find(item => item.provider === provider && item.configured && enabledProvider(item))
            && (!codexPanel || codexReadiness === 'ready')}
          sideSelection={sideSelections[workspaceKey]} hosts={vms}
          onSideBusy={running => setSideRunning(previous => running ? workspaceKey : previous === workspaceKey ? undefined : previous)}
          canAddSource={!busy && !loading && !attaching && (!codexPanel || codexReadiness === 'ready')}
          onAddSource={() => { hideWorkspace(); setMenu('source'); }} />}
      </div>
      </div>
    </div>
  );

  if (embedded) {
    return chatMain;
  }

  function renderChatRow(conv: Conversation, indented = false) {
    const label = conv.title || 'New conversation';
    const isMenuOpen = openChatMenuId === conv.id;
    const isRenaming = renamingSidebarId === conv.id;
    const isActive = conv.id === conversationId.current;

    if (isRenaming) {
      return (
        <form
          key={conv.id}
          className={`flex items-center gap-1 py-0.5 ${indented ? 'pl-5 pr-1' : 'px-1'}`}
          onSubmit={e => {
            e.preventDefault();
            if (renameSidebarDraft.trim()) {
              void patchConversationById(conv.id, { title: renameSidebarDraft.trim() });
            }
            setRenamingSidebarId('');
          }}
        >
          <input
            aria-label={`Rename ${label}`}
            className="ui-field ui-field-sm w-full min-w-0"
            value={renameSidebarDraft}
            autoFocus
            onChange={e => setRenameSidebarDraft(e.target.value)}
            onBlur={() => setRenamingSidebarId('')}
          />
        </form>
      );
    }

    return (
      <div
        key={conv.id}
        data-sidebar-menu
        className={`group relative flex items-center rounded-xl border border-transparent transition-colors ${
          isActive
            ? 'bg-[var(--ui-hover)]'
            : 'bg-transparent hover:bg-[var(--ui-hover)]'
        }`}
      >
        <button
          type="button"
          data-selected={isActive ? 'true' : undefined}
          disabled={busy || loading}
          onClick={() => openConversation(conv.id)}
          className={`flex flex-1 min-w-0 items-center gap-2 py-1.5 text-left text-[var(--ui-text)] ${
            indented ? 'pl-6 pr-1 text-xs' : 'px-2.5 text-sm'
          } ${isActive ? 'font-semibold' : ''}`}
        >
          {Boolean(conv.pinned) && (
            <AppIcon name="star-filled" size={12} className="flex-none text-[var(--ui-brand)]" />
          )}
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </button>

        <div
          className={`flex items-center gap-0.5 pr-1 transition-opacity ${
            isMenuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
        >
          <button
            type="button"
            aria-label={`${conv.archived ? 'Unarchive' : 'Archive'} ${label}`}
            title={conv.archived ? 'Unarchive' : 'Archive'}
            onClick={e => {
              e.stopPropagation();
              void patchConversationById(conv.id, { archived: !conv.archived });
            }}
            className="chat-msg-icon-btn !w-5 !h-5"
          >
            <AppIcon name="archive" size={12} />
          </button>
          <button
            type="button"
            aria-label={`${conv.pinned ? 'Unpin' : 'Pin'} ${label}`}
            title={conv.pinned ? 'Unpin' : 'Pin'}
            onClick={e => {
              e.stopPropagation();
              void patchConversationById(conv.id, { pinned: !conv.pinned });
            }}
            className={`chat-msg-icon-btn !w-5 !h-5 ${conv.pinned ? 'text-[var(--ui-brand)]' : ''}`}
          >
            <AppIcon name={conv.pinned ? 'star-filled' : 'star'} size={12} />
          </button>
          <button
            type="button"
            aria-label={`Chat actions for ${label}`}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            onClick={e => {
              e.stopPropagation();
              setOpenProjectMenuId('');
              setOpenChatMenuId(prev => (prev === conv.id ? '' : conv.id));
            }}
            className="chat-msg-icon-btn !w-5 !h-5"
          >
            <AppIcon name="dots-horizontal" size={12} />
          </button>
        </div>

        {isMenuOpen && (
          <div role="menu" aria-label={`Menu for ${label}`} className="chat-topbar-menu !w-44 space-y-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRenamingSidebarId(conv.id);
                setRenameSidebarDraft(label);
                setOpenChatMenuId('');
              }}
              className="composer-menu-item !text-xs"
            >
              <AppIcon name="edit" size={13} />
              <span>Rename</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void patchConversationById(conv.id, { pinned: !conv.pinned })}
              className="composer-menu-item !text-xs"
            >
              <AppIcon name={conv.pinned ? 'star-filled' : 'star'} size={13} />
              <span>{conv.pinned ? 'Unpin' : 'Pin'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void forkConversationById(conv.id)}
              className="composer-menu-item !text-xs"
            >
              <AppIcon name="branch" size={13} />
              <span>Fork</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void patchConversationById(conv.id, { archived: !conv.archived })}
              className="composer-menu-item !text-xs"
            >
              <AppIcon name="archive" size={13} />
              <span>{conv.archived ? 'Unarchive' : 'Archive'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpenChatMenuId('');
                setConfirmation({
                  title: 'Delete conversation',
                  target: label,
                  description: 'Permanently delete this conversation and its messages?',
                  action: () => deleteConversationById(conv.id),
                });
              }}
              className="composer-menu-item !text-xs text-[var(--ui-danger-fg)]"
            >
              <AppIcon name="trash" size={13} />
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <SecondaryShell
      width="chat"
      sidebarOpen={sidebarOpen}
      className="text-[var(--ui-text)]"
      sidebar={(
        <SecondarySidebar
          ariaLabel="Chat history"
          header={(
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => void createNewChat()}
                disabled={busy || loading || (codexPanel && codexReadiness !== 'ready')}
                className="secondary-nav-item font-medium"
              >
                <AppIcon name="chat-add" size={15} />
                <span>New chat</span>
              </button>
              <SearchField
                aria-label="Search conversations"
                placeholder="Search conversations…"
                value={sidebarSearch}
                onChange={e => setSidebarSearch(e.target.value)}
                wrapperClassName="!min-h-[34px] !py-1 !px-2.5"
                className="!text-xs"
              />
            </div>
          )}
          footer={(
            <button
              type="button"
              onClick={() => setShowArchived(v => !v)}
              className="secondary-nav-item text-xs text-[var(--ui-text-muted)]"
            >
              <AppIcon name="archive" size={14} />
              <span>{showArchived ? 'Hide archived' : 'Show archived'}</span>
            </button>
          )}
        >
          <div className="space-y-1">
            <div className="secondary-nav-heading">
              <span>Projects</span>
              <Tooltip content="Add project" side="top">
                <button
                  type="button"
                  aria-label="Add project"
                  onClick={() => { setEditingProject(null); setProjectModalOpen(true); }}
                  className="chat-msg-icon-btn"
                >
                  <AppIcon name="folder-plus" size={14} />
                </button>
              </Tooltip>
            </div>
            {projects.length === 0 ? (
              <p className="px-3 py-1 text-xs text-[var(--ui-text-muted)]">No projects yet.</p>
            ) : (
              projects.map(project => {
                const isSelected = selectedProjectId === project.id;
                const isProjMenuOpen = openProjectMenuId === project.id;
                const projectChats = filteredConversations.filter(c => c.project_id === project.id);
                const hasActiveChildChat = projectChats.some(c => c.id === conversationId.current);
                const isProjectHighlighted = isSelected && !hasActiveChildChat;
                return (
                  <div key={project.id} className="space-y-0.5">
                    <div
                      data-sidebar-menu
                      className={`group relative flex items-center rounded-xl border border-transparent transition-colors ${
                        isProjectHighlighted
                          ? 'bg-[var(--ui-hover)]'
                          : 'bg-transparent hover:bg-[var(--ui-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        data-selected={isSelected ? 'true' : undefined}
                        onClick={() => setSelectedProjectId(prev => prev === project.id ? '' : project.id)}
                        className={`flex flex-1 min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-sm text-[var(--ui-text)] ${
                          isProjectHighlighted ? 'font-semibold' : ''
                        }`}
                      >
                        <AppIcon name={project.source_type === 'ssh' ? 'command-line' : 'folder'} size={14} className="flex-none" />
                        <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      </button>

                      <div className="relative flex items-center pr-1.5">
                        {projectChats.length > 0 && !isProjMenuOpen && (
                          <span className="secondary-nav-badge group-hover:hidden group-focus-within:hidden px-1">
                            {projectChats.length}
                          </span>
                        )}
                        <div
                          className={`items-center gap-0.5 ${
                            isProjMenuOpen ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'
                          }`}
                        >
                          <button
                            type="button"
                            aria-label={`Project actions for ${project.name}`}
                            aria-haspopup="menu"
                            aria-expanded={isProjMenuOpen}
                            onClick={e => {
                              e.stopPropagation();
                              setOpenChatMenuId('');
                              setOpenProjectMenuId(prev => (prev === project.id ? '' : project.id));
                            }}
                            className="chat-msg-icon-btn !w-5 !h-5"
                          >
                            <AppIcon name="dots-horizontal" size={12} />
                          </button>
                          <button
                            type="button"
                            aria-label={`New chat in ${project.name}`}
                            title="New chat in project"
                            onClick={e => {
                              e.stopPropagation();
                              setSelectedProjectId(project.id);
                              void createNewChat(project.id);
                            }}
                            className="chat-msg-icon-btn !w-5 !h-5"
                          >
                            <AppIcon name="add-small" size={13} />
                          </button>
                        </div>
                      </div>

                      {isProjMenuOpen && (
                        <div role="menu" aria-label={`Project menu for ${project.name}`} className="chat-topbar-menu !w-48 space-y-0.5">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void navigator.clipboard?.writeText(project.name);
                              setOpenProjectMenuId('');
                              notify({ message: `Copied "${project.name}"`, tone: 'success' });
                            }}
                            className="composer-menu-item !text-xs"
                          >
                            <AppIcon name="copy" size={13} />
                            <span>Copy Project Name</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenProjectMenuId('');
                              setEditingProject(project);
                              setProjectModalOpen(true);
                            }}
                            className="composer-menu-item !text-xs"
                          >
                            <AppIcon name="settings" size={13} />
                            <span>Project Settings</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenProjectMenuId('');
                              setConfirmation({
                                title: 'Delete project',
                                target: project.name,
                                description: 'Remove this project folder? Conversations will remain in Recents.',
                                action: () => deleteProjectById(project),
                              });
                            }}
                            className="composer-menu-item !text-xs text-[var(--ui-danger-fg)]"
                          >
                            <AppIcon name="trash" size={13} />
                            <span>Delete Project</span>
                          </button>
                        </div>
                      )}
                    </div>
                    {isSelected && projectChats.map(conv => renderChatRow(conv, true))}
                  </div>
                );
              })
            )}
          </div>

          <div className="space-y-1 mt-2">
            <div className="secondary-nav-heading">
              <span>Recents</span>
            </div>
            {recentConversations.length === 0 ? (
              <p className="px-3 py-1 text-xs text-[var(--ui-text-muted)]">No recent chats.</p>
            ) : (
              recentConversations.map(conv => renderChatRow(conv, false))
            )}
          </div>
        </SecondarySidebar>
      )}
    >
      {chatMain}
    </SecondaryShell>
  );
}
