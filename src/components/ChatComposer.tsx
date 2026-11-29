import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import ProviderBrandIcon from './ProviderBrandIcon';
import { AppIcon, Button, ComposerModeChip, ComposerModeMenu, ProviderLogo, SpaLink } from './ui';
import { PROVIDERS, supportsEffort, type ProviderId, type Connection, type Effort, type Permission, type LogSource, type ChatAttachment } from '@/lib/ai/catalog';
import { providerCapabilities } from '@/lib/ai/capabilities';
import { enabledProvider } from '@/lib/ai/provider-settings';
import { COMPOSER_MODES, type ComposerMenu, type ComposerMode, type ComposerModeOption } from '@/lib/ai/composer';
import { LIBRARY_APPS } from '@/lib/library';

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
  activeProject?: { name: string; source_type: 'local' | 'ssh'; folder_path?: string } | null;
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
  effort: 'Effort & speed',
  models: 'AI Provider',
};

const EFFORT_STOPS: readonly Effort[] = ['default', 'low', 'medium', 'high'];
const EFFORT_LABELS: Record<Effort, string> = {
  default: 'Default',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

const PERMISSION_OPTIONS: readonly {
  readonly id: Permission;
  readonly label: string;
  readonly description: string;
  readonly icon: 'hand' | 'command-line' | 'warning';
}[] = [
  { id: 'read-only', label: 'Read only', description: 'Inspect logs and workspace files without writing', icon: 'hand' },
  { id: 'ask', label: 'Ask for approval', description: 'Only ask before sensitive commands or edits', icon: 'command-line' },
  { id: 'allow-all', label: 'Allow All', description: 'Follow active AI provider tools and auto-approve', icon: 'warning' },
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
  const capability = providerCapabilities(provider, model);
  const availableProviders = props.connections.filter(item => item.configured && enabledProvider(item));
  const providerReady = availableProviders.some(item => item.provider === provider);
  const activeProviderConn = availableProviders.find(item => item.provider === provider);
  const activeProviderLabel =
    activeProviderConn?.profile?.label ||
    PROVIDERS.find(entry => entry.id === provider)?.name ||
    'AI Provider';
  const [effortView, setEffortView] = useState<'slider' | 'models'>('slider');
  const activeModeOption = activeModes.find(item => item.id === mode);

  useEffect(() => {
    if (menu !== 'effort') setEffortView('slider');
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
      className="chat-composer"
      data-embedded={!!embedded}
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
                  {availableProviders.map(conn => {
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
          {menu === 'effort' && effortView === 'slider' && (
            <div className="composer-settings space-y-3 p-1">
              <div className="flex items-center justify-between gap-2">
                <span className="ui-tip-wrap" data-tooltip={props.effort === 'high' ? 'High reasoning speed' : 'Toggle computing speed'}>
                  <button
                    type="button"
                    aria-label="Computing speed"
                    disabled={locked || !supportsEffort(provider, model)}
                    onClick={() => props.onEffort(props.effort === 'high' ? 'low' : 'high')}
                    className={`chat-msg-icon-btn ${props.effort === 'high' ? 'text-[var(--ui-brand)] border-[var(--ui-border-strong)] bg-[var(--ui-hover)]' : ''}`}
                  >
                    <AppIcon name="lightning" size={14} />
                  </button>
                </span>
                <div className="text-center">
                  <div className="text-xs font-semibold text-[var(--ui-brand)]">
                    {EFFORT_LABELS[capability.effort ? props.effort : 'default']}
                  </div>
                  <button
                    type="button"
                    className="inline-flex items-center gap-0.5 text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]"
                    onClick={() => setEffortView('models')}
                  >
                    <span>{model || 'Default model'}</span>
                    <AppIcon name="caret-right-small" size={12} />
                  </button>
                </div>
                <span className="ui-tip-wrap" data-tooltip="Reset effort">
                  <button
                    type="button"
                    aria-label="Reset effort"
                    disabled={locked || !supportsEffort(provider, model)}
                    onClick={() => props.onEffort('default')}
                    className="chat-msg-icon-btn"
                  >
                    <AppIcon name="reload" size={13} />
                  </button>
                </span>
              </div>
              <div className="space-y-1.5">
                <input
                  type="range"
                  aria-label="Effort"
                  min={0}
                  max={3}
                  step={1}
                  disabled={locked || !supportsEffort(provider, model)}
                  value={Math.max(0, EFFORT_STOPS.indexOf(capability.effort ? props.effort : 'default'))}
                  style={{
                    '--effort-pct': `${(Math.max(0, EFFORT_STOPS.indexOf(capability.effort ? props.effort : 'default')) / 3) * 100}%`,
                  } as CSSProperties}
                  onChange={event => {
                    const next = EFFORT_STOPS[Number(event.target.value)] ?? 'default';
                    props.onEffort(next);
                  }}
                  className="composer-effort-slider"
                />
                <div className="flex justify-between text-[11px] text-[var(--ui-text-muted)]">
                  {EFFORT_STOPS.map(stop => (
                    <button
                      key={stop}
                      type="button"
                      disabled={locked || !supportsEffort(provider, model)}
                      onClick={() => props.onEffort(stop)}
                      className={props.effort === stop ? 'font-semibold text-[var(--ui-text)]' : 'hover:text-[var(--ui-text)]'}
                    >
                      {EFFORT_LABELS[stop]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {menu === 'effort' && effortView === 'models' && (
            <div className="composer-settings space-y-2 p-1">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setEffortView('slider')}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]"
                >
                  <AppIcon name="caret-left" size={12} />
                  <span>Select model</span>
                </button>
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
                <div className="space-y-0.5">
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
                          setEffortView('slider');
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
            </div>
          )}
          {menu === 'models' && (
            <div className="composer-settings space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--ui-text-muted)]">Connected AI Providers</span>
                <SpaLink to="/settings?section=ai" className="text-[11px] text-[var(--ui-text-muted)] hover:text-[var(--ui-text)]">
                  Manage
                </SpaLink>
              </div>
              {availableProviders.length ? (
                <div className="space-y-1" role="listbox" aria-label="Connected AI Providers">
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
                        onClick={() => {
                          props.onProvider(item.provider);
                          close();
                        }}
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
              )}
              {props.modelMessage && <p role="status" className="text-[11px] text-[var(--ui-text-muted)]">{props.modelMessage}</p>}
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
            menu !== 'permission' && menu !== 'effort' && menu !== 'models' ? props.panel : null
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
        placeholder={mode === 'resources' ? 'What would you like to inspect on this host…' : mode ? 'What would you like to analyze…' : 'Send a message…'}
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

      {props.activeProject && (
        <div className="mb-1 flex flex-wrap items-center gap-3 px-2 text-xs text-[var(--ui-text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <AppIcon name={props.activeProject.source_type === 'ssh' ? 'command-line' : 'computer'} size={13} />
            <span>{props.activeProject.source_type === 'ssh' ? 'Terminal SSH' : 'This computer'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ui-text)]">
            <AppIcon name="folder" size={13} />
            <span>{props.activeProject.name}</span>
          </span>
        </div>
      )}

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
          aria-label="Permission"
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
          <span className="ui-tip-wrap" data-tooltip="Computing speed & effort">
            <button
              type="button"
              aria-label="Computing speed"
              disabled={locked || !supportsEffort(provider, model)}
              onClick={event => toggle('effort', event)}
              className={`composer-pill !px-1.5 ${props.effort === 'high' ? 'text-[var(--ui-brand)]' : ''}`}
            >
              <AppIcon name="lightning" size={13} />
            </button>
          </span>
          {availableProviders.length ? (
            <button
              type="button"
              aria-label="AI Provider"
              aria-haspopup="dialog"
              aria-expanded={menu === 'models'}
              aria-controls={menu === 'models' ? id + '-popup' : undefined}
              disabled={locked}
              className="composer-pill max-w-[11rem]"
              onClick={event => toggle('models', event)}
            >
              <ProviderBrandIcon provider={provider} size={14} />
              <span className="truncate text-[var(--ui-text)]">{activeProviderConn ? activeProviderLabel : 'AI Provider'}</span>
              <AppIcon name="caret-down-small" size={12} />
            </button>
          ) : (
            <SpaLink className="composer-pill text-[var(--ui-text)] no-underline" to="/settings?section=ai">Configure AI Provider</SpaLink>
          )}
          <button
            type="button"
            aria-label="Effort"
            aria-haspopup="dialog"
            aria-expanded={menu === 'effort'}
            aria-controls={menu === 'effort' ? id + '-popup' : undefined}
            disabled={locked || !supportsEffort(provider, model)}
            className="composer-pill"
            onClick={event => toggle('effort', event)}
          >
            <span>{EFFORT_LABELS[capability.effort ? props.effort : 'default']}</span>
          </button>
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
    </form>
  );
}
