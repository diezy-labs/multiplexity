import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import ProviderBrandIcon from './ProviderBrandIcon';
import { AppIcon, Button, ComposerModeChip, ComposerModeMenu, ProviderLogo, SearchField, SpaLink, Tooltip } from './ui';
import { PROVIDERS, supportsEffort, type ProviderId, type Connection, type Effort, type Permission, type LogSource, type ChatAttachment } from '@/lib/ai/catalog';

const EFFORT_STEPS: readonly Effort[] = ['default', 'low', 'medium', 'high'];
const EFFORT_LABELS: Record<Effort, string> = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High' };
import { enabledProvider } from '@/lib/ai/provider-settings';
import { COMPOSER_MODES, type ComposerMenu, type ComposerMode, type ComposerModeOption } from '@/lib/ai/composer';
import { LIBRARY_APPS } from '@/lib/library';

export interface ComposerWorkHost {
  readonly id: string;
  readonly label: string;
  readonly host?: string;
  readonly username?: string;
}

export interface ComposerRepoConnector {
  readonly id: string;
  readonly kind: 'ghes' | 'bitbucket';
  readonly label: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
}

export interface ChatComposerProps<T extends string = Exclude<ComposerMode, null>> {
  embedded?: boolean;
  draft: string;
  mode: T | null;
  modes?: readonly ComposerModeOption<T>[];
  menu: ComposerMenu;
  sources: LogSource[];
  attachments: ChatAttachment[];
  skill: string;
  provider: ProviderId;
  model: string;
  models: { id: string; name: string }[];
  connections: Connection[];
  effort: Effort;
  permission: Permission;
  codexPanel?: boolean;
  activeProject?: { name: string; source_type: 'local' | 'ssh'; folder_path?: string } | null;
  vms?: readonly ComposerWorkHost[];
  selectedWorkVmId?: string;
  onSelectWorkVmId?: (vmId: string) => void;
  repoConnectors?: readonly ComposerRepoConnector[];
  selectedRepoConnectorId?: string;
  onSelectRepoConnectorId?: (connectorId: string) => void;
  busy: boolean;
  loading: boolean;
  attaching: boolean;
  stopping: boolean;
  loadingModels: boolean;
  modelMessage: string;
  status: string;
  error?: string | null;
  inputRef: RefObject<HTMLTextAreaElement>;
  panel?: ReactNode;
  onDraft: (value: string) => void;
  onMode: (mode: T | null) => void;
  onMenu: (menu: ComposerMenu) => void;
  onProvider: (value: ProviderId) => void;
  onModel: (value: string) => void;
  onEffort: (value: Effort) => void;
  onPermission: (value: Permission) => void;
  onRemoveSource: (index: number) => void;
  onRemoveAttachment: (index: number) => void;
  onRemoveSkill: () => void;
  onDismissError?: () => void;
  onAttach: (files: FileList | File[] | null) => Promise<void>;
  onArtifacts: () => void;
  onLoadModels: () => void;
  onSend: () => void;
  onStop: () => void;
}

const labels: Record<Exclude<ComposerMenu, null>, string> = {
  add: 'Add to chat',
  source: 'Log sources',
  skills: 'Skills',
  commands: 'Diagnostics',
  artifacts: 'Artifacts',
  settings: 'AI Settings',
  permission: 'Permissions',
  models: 'AI Provider & Model',
  'work-in': 'SSH sources',
  repos: 'Repositories',
};

const PERMISSION_OPTIONS: readonly {
  readonly id: Permission;
  readonly label: string;
  readonly description: string;
  readonly icon: 'hand' | 'command-line' | 'warning';
}[] = [
  { id: 'read-only', label: 'Read only', description: 'Send selected sources without asking. The agent cannot write files', icon: 'hand' },
  { id: 'ask', label: 'Confirm source sharing', description: 'Ask before reading and sending selected logs or evidence. Read-only agent tools are not asked', icon: 'command-line' },
];

export default function ChatComposer<T extends string = Exclude<ComposerMode, null>>(props: ChatComposerProps<T>) {
  const { draft, mode, menu, provider, model, busy, loading, inputRef, sources, attachments, skill, embedded, onMenu } = props;
  const activeModes = (props.modes ?? COMPOSER_MODES) as readonly ComposerModeOption<T>[];
  const id = useId();
  const root = useRef<HTMLFormElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const locked = busy || loading || props.attaching;
  const availableProviders = props.connections.filter(item => item.configured && enabledProvider(item));
  const providerReady = availableProviders.some(item => item.provider === provider);
  const activeProviderConn = availableProviders.find(item => item.provider === provider);
  const activeProviderLabel =
    activeProviderConn?.profile?.label ||
    PROVIDERS.find(entry => entry.id === provider)?.name ||
    'AI Provider';
  const [workSearch, setWorkSearch] = useState('');
  const vms = props.vms ?? [];
  const repoConnectors = props.repoConnectors ?? [];
  const selectedWorkVm = vms.find(vm => vm.id === props.selectedWorkVmId) || null;
  const selectedRepo = repoConnectors.find(c => c.id === props.selectedRepoConnectorId) || null;
  const activeModeOption = activeModes.find(item => item.id === mode);

  useEffect(() => {
    if (menu !== 'work-in') setWorkSearch('');
  }, [menu]);

  const close = () => {
    props.onMenu(null);
    requestAnimationFrame(() => {
      (trigger.current?.isConnected ? trigger.current : inputRef.current)?.focus();
    });
  };

  function toggle(next: ComposerMenu, event: React.MouseEvent<HTMLButtonElement>) {
    trigger.current = event.currentTarget;
    if (menu === next) close();
    else props.onMenu(next);
  }

  useEffect(() => {
    if (!menu) return;
    if (document.activeElement?.tagName === 'TEXTAREA') trigger.current = inputRef.current;
    else popup.current?.querySelector<HTMLElement>('button:not(:disabled),[tabindex="0"],input')?.focus();
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !(event.target instanceof Element && event.target.closest('[data-radix-popper-content-wrapper]'))
      ) {
        onMenu(null);
      }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menu, onMenu, inputRef]);

  useLayoutEffect(() => {
    const node = inputRef.current;
    if (node) {
      node.style.height = 'auto';
      node.style.height = Math.min(node.scrollHeight || 64, 200) + 'px';
    }
  }, [draft, inputRef]);

  const context = (
    <div className="composer-context-list" aria-label="Selected context">
      {sources.map((source, index) => (
        <span className="composer-context" key={`${source.vmId}:${source.kind}:${source.target}`}>
          <span className="truncate" title={source.label}>
            @ {source.label}{!mode ? ' · not sent' : ''}
          </span>
          <button
            type="button"
            className="icon-action"
            aria-label={`Remove source ${source.label}`}
            disabled={locked}
            onClick={() => props.onRemoveSource(index)}
          >
            <AppIcon name="x-small" size={14} />
          </button>
        </span>
      ))}
      {attachments.map((file, index) => (
        <span className="composer-context" key={index}>
          {file.mediaType && <img src={`data:${file.mediaType};base64,${file.content}`} alt={file.name} width={36} height={36} />}
          <span className="truncate" title={file.name}>{file.name}</span>
          <button
            type="button"
            className="icon-action"
            aria-label={`Remove attachment ${file.name}`}
            disabled={locked}
            onClick={() => props.onRemoveAttachment(index)}
          >
            <AppIcon name="x-small" size={14} />
          </button>
        </span>
      ))}
      {skill && (
        <span className="composer-context">
          <span className="truncate">/{skill}</span>
          <button
            type="button"
            className="icon-action"
            aria-label={`Remove skill ${skill}`}
            disabled={locked}
            onClick={props.onRemoveSkill}
          >
            <AppIcon name="x-small" size={14} />
          </button>
        </span>
      )}
    </div>
  );

  return (
    <form
      ref={root}
      aria-label="Chat composer"
      className="w-full relative"
      onSubmit={event => {
        event.preventDefault();
        if (!locked) props.onSend();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && menu) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      {!embedded && !props.codexPanel && (
        <div className="composer-workbar-shell" aria-label="Chat context bar">
          <Tooltip content="Choose a Terminal SSH host for log sources. Agent execution stays on the Multiplexity host." side="top">
            <button
              type="button"
              aria-label={`SSH source: ${selectedWorkVm ? selectedWorkVm.label : 'None'}`}
              aria-haspopup="dialog"
              aria-expanded={menu === 'work-in'}
              disabled={locked}
              onClick={event => toggle('work-in', event)}
              className="composer-pill composer-pill-soft !min-h-[26px]"
            >
              <AppIcon name={selectedWorkVm ? 'command-line' : 'computer'} size={13} className={selectedWorkVm ? 'text-[var(--ui-brand)]' : ''} />
              <span className="truncate max-w-[11rem] text-[var(--ui-text)]">
                {selectedWorkVm ? `SSH source · ${selectedWorkVm.label}` : 'SSH source'}
              </span>
              <AppIcon name="caret-down-small" size={12} />
            </button>
          </Tooltip>
          <Tooltip content="Browse GitHub and Bitbucket connectors. Selecting one does not attach files or change the working directory." side="top">
            <button
              type="button"
              aria-label={`Repository connector: ${selectedRepo ? `Repo connector · ${selectedRepo.label}` : 'GitHub / Bitbucket'}`}
              aria-haspopup="dialog"
              aria-expanded={menu === 'repos'}
              disabled={locked}
              onClick={event => toggle('repos', event)}
              className="composer-pill composer-pill-soft !min-h-[26px]"
            >
              {selectedRepo ? (
                <ProviderLogo appId={selectedRepo.kind === 'bitbucket' ? 'bitbucket' : 'code-review'} fallbackIcon="branch" size={13} className="!h-4 !w-4 !rounded" />
              ) : (
                <AppIcon name="folder" size={13} />
              )}
              <span className="truncate max-w-[12rem] text-[var(--ui-text)]">
                {selectedRepo ? `Repo connector · ${selectedRepo.label}` : 'GitHub / Bitbucket'}
              </span>
              <AppIcon name="caret-down-small" size={12} />
            </button>
          </Tooltip>
        </div>
      )}
      <div className="chat-composer" data-embedded={!!embedded} data-ambient={mode || busy ? 'true' : undefined} data-busy={busy ? 'true' : undefined}>
      {menu && (
        <div
          ref={popup}
          id={id + '-popup'}
          role="dialog"
          aria-label="Chat options"
          className="composer-popup"
          onKeyDown={event => {
            if (!['add', 'commands', 'skills'].includes(menu) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const buttons = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (!buttons.length) return;
            event.preventDefault();
            buttons[
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            ].focus();
          }}
        >
          <div className="composer-popup-heading">
            <span>{labels[menu]}</span>
            <button type="button" aria-label="Close menu" className="icon-action" onClick={close}>
              <AppIcon name="x" size={14} />
            </button>
          </div>
          {(menu === 'add' || menu === 'commands') && (
            <ComposerModeMenu
              modes={activeModes}
              activeMode={mode}
              disabled={locked}
              onSelect={(next) => {
                props.onMode(next);
                close();
              }}
            />
          )}
          {menu === 'add' && (
            <>
              <fieldset className="composer-menu-group">
                <legend>Add</legend>
                <button
                  type="button"
                  className="composer-menu-item"
                  aria-label="Attach files"
                  disabled={locked}
                  onClick={() => {
                    close();
                    fileRef.current?.click();
                  }}
                >
                  <AppIcon name="attachment" size={14} />
                  <span>Files and folders</span>
                </button>
                <button type="button" className="composer-menu-item" aria-label="Attach Artifact" onClick={props.onArtifacts}>
                  <AppIcon name="file" size={14} />
                  <span>Attach Artifact</span>
                </button>
                <button type="button" className="composer-menu-item" aria-label="Log sources" onClick={() => props.onMenu('source')}>
                  <AppIcon name="command-line" size={14} />
                  <span>Log sources / SSH host</span>
                  <kbd>@</kbd>
                </button>
                <button type="button" className="composer-menu-item" aria-label="Skills" onClick={() => props.onMenu('skills')}>
                  <AppIcon name="book" size={14} />
                  <span>Skills</span>
                  <kbd>/</kbd>
                </button>
              </fieldset>

              <fieldset className="composer-menu-group">
                <legend>Connected Apps &amp; Providers</legend>
                <div className="max-h-44 overflow-y-auto space-y-0.5 pr-1">
                  {LIBRARY_APPS.map(app => (
                    <button
                      key={app.id}
                      type="button"
                      className="composer-menu-item"
                      onClick={() => {
                        props.onDraft((draft ? `${draft.trimEnd()} ` : '') + `@${app.id} `);
                        close();
                        inputRef.current?.focus();
                      }}
                    >
                      <ProviderLogo appId={app.id} fallbackIcon={app.icon} size={13} className="!h-5 !w-5 !rounded" />
                      <span className="truncate font-medium">{app.name}</span>
                      <span className="ml-auto truncate text-[11px] opacity-60 max-w-[11rem]">{app.description}</span>
                    </button>
                  ))}
                  {!props.codexPanel && availableProviders.map(conn => {
                    const meta = PROVIDERS.find(entry => entry.id === conn.provider);
                    return (
                      <button
                        key={conn.provider}
                        type="button"
                        className="composer-menu-item"
                        onClick={() => {
                          props.onProvider(conn.provider);
                          close();
                        }}
                      >
                        <ProviderBrandIcon provider={conn.provider} size={16} />
                        <span className="truncate font-medium">{conn.profile?.label || meta?.name || conn.provider}</span>
                        <span className="ml-auto text-[11px] opacity-60">AI Provider</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            </>
          )}
          {menu === 'permission' && (
            <div className="composer-settings space-y-2">
              <div className="flex items-center justify-between gap-2 pb-1">
                <span className="text-xs font-medium text-[var(--ui-text-muted)]">How should Multiplexity actions be approved?</span>
                <SpaLink to="/settings?section=policies" className="text-xs underline underline-offset-2 text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]">Learn more</SpaLink>
              </div>
              <div className="space-y-1" role="radiogroup" aria-label="Permission">
                {PERMISSION_OPTIONS.map(option => {
                  const selected = props.permission === option.id;
                  const fullTone = option.id === 'allow-all';
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      aria-label={option.label}
                      disabled={locked}
                      onClick={() => {
                        props.onPermission(option.id);
                        close();
                      }}
                      className="composer-menu-item items-start py-2"
                      data-selected={selected ? 'true' : undefined}
                    >
                      <AppIcon name={option.icon} size={15} className={`mt-0.5 flex-none ${fullTone && selected ? 'text-[#D97757]' : ''}`} />
                      <span className="min-w-0 flex-1 text-left">
                        <span className={`block text-xs font-semibold ${fullTone && selected ? 'text-[#D97757]' : ''}`}>{option.label}</span>
                        <span className="block text-[11px] text-[var(--ui-text-muted)]">{option.description}</span>
                      </span>
                      {selected && <AppIcon name="check" size={14} className={fullTone ? 'text-[#D97757]' : 'text-[var(--ui-text)]'} />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {menu === 'work-in' && (
            <div className="composer-settings space-y-2">
              <SearchField
                aria-label="Filter SSH sources"
                placeholder="Filter SSH sources"
                value={workSearch}
                onChange={e => setWorkSearch(e.target.value)}
                wrapperClassName="!min-h-[34px] !py-1 !px-2.5"
                className="!text-xs"
              />
              <div className="max-h-56 overflow-y-auto space-y-0.5 pr-0.5" role="listbox" aria-label="SSH sources">
                <button
                  type="button"
                  role="option"
                  aria-selected={!selectedWorkVm}
                  className="composer-menu-item justify-between"
                  data-selected={!selectedWorkVm ? 'true' : undefined}
                  onClick={() => {
                    props.onSelectWorkVmId?.('');
                    close();
                  }}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <AppIcon name="computer" size={15} />
                    <span className="truncate font-medium">No SSH source</span>
                  </span>
                  {!selectedWorkVm && <AppIcon name="check" size={14} className="text-[var(--ui-brand)] flex-none" />}
                </button>
                {vms
                  .filter(vm => {
                    const q = workSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      vm.label.toLowerCase().includes(q) ||
                      (vm.host || '').toLowerCase().includes(q) ||
                      (vm.username || '').toLowerCase().includes(q)
                    );
                  })
                  .map(vm => {
                    const selected = props.selectedWorkVmId === vm.id;
                    return (
                      <button
                        key={vm.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className="composer-menu-item justify-between"
                        data-selected={selected ? 'true' : undefined}
                        onClick={() => {
                          props.onSelectWorkVmId?.(vm.id);
                          close();
                        }}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <AppIcon name="command-line" size={15} className="text-[var(--ui-brand)] flex-none" />
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{vm.label}</span>
                            {(vm.username || vm.host) && (
                              <span className="block truncate text-[11px] text-[var(--ui-text-muted)]">
                                {[vm.username, vm.host].filter(Boolean).join('@')}
                              </span>
                            )}
                          </span>
                        </span>
                        {selected && <AppIcon name="check" size={14} className="text-[var(--ui-brand)] flex-none" />}
                      </button>
                    );
                  })}
                {vms.length === 0 && (
                  <div className="flex items-center justify-between px-2.5 py-2 text-[11px] text-[var(--ui-text-muted)]">
                    <span>No Terminal SSH hosts connected</span>
                    <SpaLink to="/terminal-ssh" className="text-[var(--ui-brand)] hover:underline">Manage SSH</SpaLink>
                  </div>
                )}
              </div>
            </div>
          )}
          {menu === 'repos' && (
            <div className="composer-settings space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--ui-text-muted)]">GitHub &amp; Bitbucket</span>
                <SpaLink to="/integrations" className="text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]">
                  Connect
                </SpaLink>
              </div>
              {repoConnectors.length > 0 ? (
                <div className="max-h-52 overflow-y-auto space-y-0.5 pr-0.5" role="listbox" aria-label="Connected repositories">
                  <button
                    type="button"
                    role="option"
                    aria-selected={!selectedRepo}
                    className="composer-menu-item justify-between"
                    data-selected={!selectedRepo ? 'true' : undefined}
                    onClick={() => {
                      props.onSelectRepoConnectorId?.('');
                      close();
                    }}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <AppIcon name="folder" size={15} />
                      <span className="truncate font-medium">
                        {props.activeProject ? `Project · ${props.activeProject.name}` : 'Local workspace only'}
                      </span>
                    </span>
                    {!selectedRepo && <AppIcon name="check" size={14} className="text-[var(--ui-brand)] flex-none" />}
                  </button>
                  {repoConnectors.map(conn => {
                    const selected = props.selectedRepoConnectorId === conn.id;
                    return (
                      <button
                        key={conn.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className="composer-menu-item justify-between"
                        data-selected={selected ? 'true' : undefined}
                        onClick={() => {
                          props.onSelectRepoConnectorId?.(conn.id);
                          close();
                        }}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <ProviderLogo appId={conn.kind === 'bitbucket' ? 'bitbucket' : 'code-review'} fallbackIcon="branch" size={14} className="!h-5 !w-5 !rounded" />
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{conn.label}</span>
                            <span className="block truncate text-[11px] text-[var(--ui-text-muted)]">{conn.kind === 'bitbucket' ? 'Bitbucket' : 'GitHub'} · {conn.baseUrl}</span>
                          </span>
                        </span>
                        {selected && <AppIcon name="check" size={14} className="text-[var(--ui-brand)] flex-none" />}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-2 rounded-xl bg-[var(--ui-surface-subtle)] p-3 text-xs">
                  <p className="text-[var(--ui-text-muted)]">No GitHub or Bitbucket repository connectors configured yet.</p>
                  <div className="flex items-center gap-2">
                    <SpaLink to="/integrations" className="ui-button ui-button-primary ui-button-sm no-underline">
                      Connect GitHub / Bitbucket
                    </SpaLink>
                    <SpaLink to="/code-review" className="ui-button ui-button-sm no-underline">
                      Open Code Review
                    </SpaLink>
                  </div>
                </div>
              )}
              {selectedRepo && (
                <div className="pt-1 border-t border-[color-mix(in_srgb,var(--ui-border)_65%,transparent)] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--ui-text-muted)] truncate">Active: {selectedRepo.label}</span>
                  <SpaLink
                    to={`/code-review?provider=${selectedRepo.kind === 'bitbucket' ? 'bitbucket' : 'ghes'}`}
                    className="ui-button ui-button-sm no-underline"
                  >
                    Open PR queue
                  </SpaLink>
                </div>
              )}
            </div>
          )}
          {menu === 'models' && (
            <div className="composer-settings space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--ui-text-muted)]">{props.codexPanel ? 'Codex App Server' : 'Connected AI Providers'}</span>
                <SpaLink to="/settings?section=ai" className="text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]">
                  Manage
                </SpaLink>
              </div>
              {!props.codexPanel && (availableProviders.length ? (
                <div className="space-y-0.5" role="listbox" aria-label="Connected AI Providers">
                  {availableProviders.map(item => {
                    const meta = PROVIDERS.find(entry => entry.id === item.provider);
                    const labelText = item.profile?.label || meta?.name || item.provider;
                    const selected = providerReady && provider === item.provider;
                    return (
                      <button
                        key={item.provider}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={locked}
                        className="composer-menu-item justify-between"
                        data-selected={selected ? 'true' : undefined}
                        onClick={() => props.onProvider(item.provider)}
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <ProviderBrandIcon provider={item.provider} size={16} />
                          <span className="truncate font-medium">{labelText}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 shrink-0 text-[11px] text-[var(--ui-text-muted)]">
                          {item.model ? <span className="truncate max-w-[7rem]">{item.model}</span> : null}
                          {selected && <AppIcon name="check" size={14} className="text-[var(--ui-brand)]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <SpaLink className="ui-button" to="/settings?section=ai">Configure AI Provider</SpaLink>
              ))}
              {providerReady && (
                <div className="border-t border-[var(--ui-border)] pt-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--ui-text-muted)]">Select model</span>
                    <button
                      type="button"
                      aria-label="Refresh model"
                      title={props.loadingModels ? 'Loading models…' : 'Refresh model'}
                      className="chat-msg-icon-btn"
                      disabled={locked || !providerReady || props.loadingModels}
                      onClick={props.onLoadModels}
                    >
                      <AppIcon name="reload" size={13} className={props.loadingModels ? 'animate-spin' : ''} />
                    </button>
                  </div>
                  {props.models.length > 0 ? (
                    <div className="max-h-40 overflow-y-auto space-y-0.5 pr-0.5">
                      {props.models.map(item => {
                        const selected = model === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="composer-menu-item justify-between"
                            data-selected={selected ? 'true' : undefined}
                            onClick={() => {
                              props.onModel(item.id);
                              close();
                            }}
                          >
                            <span className="truncate">{item.name || item.id}</span>
                            {selected && <AppIcon name="check" size={14} className="text-[var(--ui-brand)] flex-none" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <input
                      aria-label="Custom model ID"
                      className="ui-field ui-field-sm w-full font-mono"
                      placeholder="Enter model ID…"
                      value={model}
                      disabled={locked || !providerReady}
                      onChange={e => props.onModel(e.target.value)}
                    />
                  )}
                  {props.modelMessage && <p role="status" className="text-[11px] text-[var(--ui-text-muted)]">{props.modelMessage}</p>}
                  {supportsEffort(provider, model) && (
                    <div className="pt-2 border-t border-[color-mix(in_srgb,var(--ui-border)_65%,transparent)] space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--ui-text-muted)]">Reasoning effort</span>
                        <span className="text-[11px] font-medium text-[var(--ui-text)]">{EFFORT_LABELS[props.effort]}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={1}
                        aria-label="Reasoning effort"
                        value={Math.max(0, EFFORT_STEPS.indexOf(props.effort))}
                        disabled={locked}
                        style={{ '--effort-pct': `${Math.max(0, EFFORT_STEPS.indexOf(props.effort)) * 33.33}%` } as React.CSSProperties}
                        className="composer-effort-slider"
                        onChange={e => props.onEffort(EFFORT_STEPS[Number(e.target.value)] ?? 'default')}
                      />
                    </div>
                  )}
                </div>
              )}
              {!providerReady && props.modelMessage && <p role="status" className="text-[11px] text-[var(--ui-text-muted)]">{props.modelMessage}</p>}
            </div>
          )}
          {menu === 'settings' ? (
            <div className="composer-settings">
              <p>
                {props.connections.find(connection => connection.provider === provider)?.configured
                  ? 'Configuration saved; model availability is verified when sending.'
                  : 'Provider is not configured yet. Open Settings → AI.'}
              </p>
              <Button variant="primary" aria-label="Save" disabled={locked} onClick={close}>Save</Button>
              <p role="status">{props.modelMessage}</p>
            </div>
          ) : (
            menu !== 'permission' && menu !== 'models' && menu !== 'work-in' && menu !== 'repos' ? props.panel : null
          )}
        </div>
      )}

      <ComposerModeChip
        modes={activeModes}
        activeMode={mode}
        disabled={locked}
        onClear={() => props.onMode(null)}
      />

      {props.error && (
        <div role="alert" className="composer-error">
          <span>{props.error}</span>
          {props.onDismissError && (
            <button type="button" className="icon-action" aria-label="Dismiss error" onClick={props.onDismissError}>
              <AppIcon name="x" size={14} />
            </button>
          )}
        </div>
      )}

      {(sources.length > 0 || attachments.length > 0 || skill) &&
        (embedded ? (
          <details className="composer-context-summary">
            <summary>
              Context · {sources.length} sources{!mode && sources.length ? ' not sent' : ''} · {attachments.length} files{skill ? ' · 1 skill' : ''}
            </summary>
            {context}
          </details>
        ) : (
          context
        ))}

      <textarea
        ref={inputRef}
        aria-label="Chat message"
        aria-describedby={mode ? id + '-notice' : undefined}
        name="message"
        autoComplete="off"
        rows={2}
        maxLength={16000}
        value={draft}
        disabled={locked}
        placeholder={mode === 'resources' ? 'What would you like to inspect on this host…' : mode ? 'What would you like to analyze…' : props.codexPanel ? 'Message Codex…' : 'Send a message…'}
        onChange={event => props.onDraft(event.target.value)}
        onPaste={event => {
          const files = Array.from(event.clipboardData.items)
            .filter(item => item.kind === 'file')
            .map(item => item.getAsFile())
            .filter((file): file is File => !!file);
          if (files.length) {
            if (!event.clipboardData.getData('text/plain')) event.preventDefault();
            void props.onAttach(files);
          }
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && menu) return;
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!locked) {
              props.onMenu(null);
              props.onSend();
            }
          }
        }}
      />

      <div className="composer-toolbar">
        <button
          type="button"
          aria-label="Add to chat"
          title="Add context, apps, and providers"
          aria-haspopup="dialog"
          aria-expanded={menu === 'add'}
          aria-controls={menu === 'add' ? id + '-popup' : undefined}
          disabled={locked}
          className="icon-action composer-add"
          onClick={event => toggle('add', event)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && menu !== 'add' && !locked) {
              event.preventDefault();
              trigger.current = event.currentTarget;
              props.onMenu('add');
            }
          }}
        >
          <AppIcon name="add" size={18} />
        </button>

        <button
          type="button"
          aria-label={`${PERMISSION_OPTIONS.find(item => item.id === props.permission)?.label ?? 'Read only'} permission`}
          aria-haspopup="dialog"
          aria-expanded={menu === 'permission'}
          aria-controls={menu === 'permission' ? id + '-popup' : undefined}
          data-tone={props.permission === 'allow-all' ? 'full' : undefined}
          disabled={locked}
          className="composer-pill"
          onClick={event => toggle('permission', event)}
        >
          <AppIcon
            name={PERMISSION_OPTIONS.find(item => item.id === props.permission)?.icon ?? 'hand'}
            size={13}
          />
          <span>{PERMISSION_OPTIONS.find(item => item.id === props.permission)?.label ?? 'Read only'}</span>
        </button>

        <div className="composer-model-controls ml-auto items-center gap-1">
          {availableProviders.length ? (
            <button
              type="button"
              aria-label={props.codexPanel ? `Codex model: ${model || 'Default model'}`
                : `AI Provider: ${activeProviderConn ? activeProviderLabel : 'AI Provider'}${model ? ` · ${model}` : ''}`}
              aria-haspopup="dialog"
              aria-expanded={menu === 'models'}
              aria-controls={menu === 'models' ? id + '-popup' : undefined}
              disabled={locked}
              className="composer-pill max-w-[14rem]"
              onClick={event => toggle('models', event)}
            >
              <ProviderBrandIcon provider={provider} size={14} />
              <span className="truncate text-[var(--ui-text)]">{props.codexPanel ? model || 'Default model' : activeProviderConn ? activeProviderLabel : 'AI Provider'}</span>
              {model && !props.codexPanel ? <span className="truncate text-[11px] text-[var(--ui-text-muted)] max-w-[6rem]">· {model}</span> : null}
              <AppIcon name="caret-down-small" size={12} />
            </button>
          ) : (
            <SpaLink className="composer-pill text-[var(--ui-text)] no-underline" to="/settings?section=ai">Configure AI Provider</SpaLink>
          )}
        </div>

        {busy ? (
          <button type="button" className="composer-send" aria-label="Stop response" disabled={props.stopping} onClick={props.onStop}>
            <AppIcon name="stop-small" size={14} />
          </button>
        ) : (
          <button type="submit" className="composer-send" aria-label="Send message" disabled={locked || !providerReady || (!draft.trim() && !attachments.length)}>
            <AppIcon name="arrow-up" size={17} />
          </button>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        aria-label="Attachment file"
        multiple
        hidden
        accept="image/png,image/jpeg,image/webp,.txt,.log,.out,.err,.md,.json,.csv,.yaml,.yml,.sql,.ts,.tsx,.js,.go,.py"
        onChange={event => {
          void props.onAttach(event.target.files).finally(() => {
            if (fileRef.current) fileRef.current.value = '';
          });
        }}
      />
      {mode && (
        <p className="composer-notice" id={id + '-notice'}>
          {props.modes && activeModeOption?.description
            ? `${activeModeOption.label}: ${activeModeOption.description}${activeModeOption.latencyHint ? ` (${activeModeOption.latencyHint})` : ''} — sent to ${PROVIDERS.find(item => item.id === provider)?.name}.`
            : `Source is read on send; adds latency and is sent to ${PROVIDERS.find(item => item.id === provider)?.name}.`}
        </p>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {props.stopping ? 'Stopping…' : busy ? 'Generating response…' : props.attaching ? 'Reading file…' : loading ? 'Loading…' : props.status}
      </span>
      </div>
    </form>
  );
}
