import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import Select from './Select';
import ModelInput from './ModelInput';
import ProviderBrandIcon from './ProviderBrandIcon';
import { AppIcon, Button, ComposerModeChip, ComposerModeMenu } from './ui';
import { PROVIDERS, supportsEffort, type ProviderId, type Connection, type Effort, type Permission, type LogSource, type ChatAttachment } from '@/lib/ai/catalog';
import { providerCapabilities } from '@/lib/ai/capabilities';
import { enabledProvider } from '@/lib/ai/provider-settings';
import { COMPOSER_MODES, type ComposerMenu, type ComposerMode, type ComposerModeOption } from '@/lib/ai/composer';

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

const labels = {
  add: 'Add to chat',
  source: 'Log sources',
  skills: 'Skills',
  commands: 'Diagnostics',
  artifacts: 'Artifacts',
  settings: 'AI Settings',
};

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
  const activeModeOption = activeModes.find(item => item.id === mode);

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
            <fieldset className="composer-menu-group">
              <legend>Context</legend>
              <button type="button" className="composer-menu-item" aria-label="Log sources" onClick={() => props.onMenu('source')}>
                SSH Host / service / log file <kbd>@</kbd>
              </button>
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
                Attach files
              </button>
              <button type="button" className="composer-menu-item" aria-label="Attach Artifact" onClick={props.onArtifacts}>
                Attach Artifact
              </button>
              <button type="button" className="composer-menu-item" aria-label="Skills" onClick={() => props.onMenu('skills')}>
                Select skill <kbd>/</kbd>
              </button>
            </fieldset>
          )}
          {menu === 'settings' ? (
            <div className="composer-settings">
              <p>
                {props.connections.find(connection => connection.provider === provider)?.configured
                  ? 'Configuration saved; model availability is verified when sending.'
                  : 'Provider is not configured yet. Open Settings → AI.'}
              </p>
              <label>
                Effort
                <Select
                  aria-label="Effort"
                  value={capability.effort ? props.effort : 'default'}
                  disabled={locked || !supportsEffort(provider, model)}
                  onChange={event => props.onEffort(event.target.value as Effort)}
                  className="ui-field"
                >
                  <option value="default">Default</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </Select>
              </label>
              <label>
                Permission
                <Select
                  aria-label="Permission"
                  value={props.permission}
                  disabled={locked}
                  onChange={event => props.onPermission(event.target.value as Permission)}
                  className="ui-field"
                >
                  <option value="read-only">Read only</option>
                  <option value="ask">Ask</option>
                  <option value="allow-all">Allow All</option>
                </Select>
              </label>
              <p>Allow All follows the active AI provider tools and permissions.</p>
              <p>{capability.images ? 'Image adapter enabled; vision depends on model.' : 'Image adapter unavailable.'}</p>
              <Button
                variant="primary"
                aria-label="Save"
                disabled={locked}
                onClick={close}
              >
                Save
              </Button>
              <p role="status">{props.modelMessage}</p>
            </div>
          ) : (
            props.panel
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

      <div className="composer-toolbar">
        <button
          type="button"
          aria-label="Add to chat"
          title="Modes and context"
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
        <div className="composer-model-controls items-center">
          <ProviderBrandIcon provider={provider} size={16} className="ml-1" />
          {availableProviders.length ? <Select aria-label="AI provider" value={providerReady ? provider : ''} onChange={event => props.onProvider(event.target.value as ProviderId)} disabled={locked} className="composer-provider">
            {availableProviders.map(item => <option value={item.provider} key={item.provider}>{item.profile?.label || PROVIDERS.find(entry => entry.id === item.provider)?.name}</option>)}
          </Select> : <a className="ui-button" href="/settings?section=ai">Configure AI Provider</a>}
          <ModelInput value={model} models={props.models} onChange={props.onModel} disabled={locked || !providerReady} className="composer-model" />
          <button
            type="button"
            aria-label="Refresh model"
            title={props.loadingModels ? 'Loading models…' : 'Refresh model'}
            className="icon-action shrink-0"
            disabled={locked || !providerReady || props.loadingModels}
            onClick={props.onLoadModels}
          >
            <AppIcon name="reload" size={15} className={props.loadingModels ? 'animate-spin' : ''} />
          </button>
        </div>
        <button
          type="button"
          aria-label="AI Settings"
          title={`${props.permission} · effort ${capability.effort ? props.effort : 'default'}`}
          aria-haspopup="dialog"
          aria-expanded={menu === 'settings'}
          aria-controls={menu === 'settings' ? id + '-popup' : undefined}
          className="icon-action"
          disabled={locked}
          onClick={event => toggle('settings', event)}
        >
          <AppIcon name="settings" size={17} />
        </button>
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
