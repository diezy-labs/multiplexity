import { useEffect, useState } from 'react';
import { AppIcon, Button, SpaLink } from '@/components/ui';
import type { Conversation } from '@/lib/ai/conversations';
import { providerWrite } from '@/lib/ai/provider-settings';

const labels = {
  checking: 'Checking',
  unavailable: 'Unavailable',
  install: 'Install required',
  configure: 'Provider setup required',
  signin: 'Sign-in required',
  ready: 'Ready',
  error: 'Check failed',
} as const;

export type CodexReadiness = keyof typeof labels;

export interface CodexRuntimeThread {
  id: string;
  title: string;
  preview: string;
  cwd?: string;
  updatedAt?: string | number | null;
  conversationId?: string | null;
}

export function useCodexReadiness(active: boolean, prerequisite: CodexReadiness, revision: number) {
  const [probe, setProbe] = useState<{ revision: number; status: CodexReadiness; toolsIssue?: string }>();
  useEffect(() => {
    if (!active || prerequisite !== 'checking') return;
    const abort = new AbortController();
    void providerWrite<{ signedIn: boolean; tools?: { available: boolean; message?: string } }>('/api/ai/runtime/probe', { provider: 'codex' }, 'POST', abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setProbe({
          revision,
          status: result.signedIn ? 'ready' : 'signin',
          toolsIssue: result.tools && !result.tools.available ? result.tools.message || 'Tool execution is unavailable.' : undefined,
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) setProbe({ revision, status: 'error' });
      });
    return () => abort.abort();
  }, [active, prerequisite, revision]);

  const current = prerequisite === 'checking' && probe?.revision === revision ? probe : undefined;
  return { status: current?.status ?? prerequisite, toolsIssue: current?.status === 'ready' ? current.toolsIssue : undefined };
}

const setup = {
  unavailable: ['Local runtime is unavailable', 'For local web development, start Multiplexity with MULTIPLEXITY_LOCAL_AGENT_RUNTIME=1.'],
  install: ['Install Codex to continue', 'Install the managed release or configure an existing executable in AI Provider settings.'],
  configure: ['Configure Codex to continue', 'Add or enable the Codex provider in AI Provider settings.'],
  signin: ['Sign in to Codex', 'Complete the Multiplexity Codex sign-in in AI Provider settings.'],
  error: ['Could not check Codex', 'Check that the executable is available, then retry the runtime check.'],
} as const;

export default function CodexChatPanel({
  readiness,
  toolsIssue,
  empty,
  resumable,
  sessions = [],
  runtimeThreads = [],
  threadsLoading = false,
  importingThreadId = '',
  onRetry,
  onContinue,
  onImportThread,
}: {
  readiness: CodexReadiness;
  toolsIssue?: string;
  empty: boolean;
  resumable?: Conversation;
  sessions?: Conversation[];
  runtimeThreads?: CodexRuntimeThread[];
  threadsLoading?: boolean;
  importingThreadId?: string;
  onRetry: () => void;
  onContinue: (conversation: Conversation) => void;
  onImportThread?: (threadId: string) => void;
}) {
  const guidance = readiness === 'checking' || readiness === 'ready' ? undefined : setup[readiness];
  const statusTone = readiness === 'ready'
    ? 'bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)]'
    : readiness === 'checking'
      ? 'bg-[var(--ui-surface)] text-[var(--ui-text-muted)]'
      : 'bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)]';

  const savedSessions = sessions.filter(item => !(readiness === 'ready' && resumable?.id === item.id));
  const unimportedThreads = runtimeThreads.filter(thread => !thread.conversationId);

  return <>
    <section aria-label="Codex runtime">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">Codex App Server</h2>
        <span role="status" className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${statusTone}`}>
          {labels[readiness]}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap gap-2 text-xs text-[var(--ui-text-secondary)]">
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] px-2.5 py-1.5">
          <AppIcon name="computer" size={13} /> Local agent workspace
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] px-2.5 py-1.5">
          <AppIcon name="hand" size={13} /> Read-only
        </span>
        {toolsIssue && <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ui-warning-soft)] px-2.5 py-1.5 text-[var(--ui-warning-fg)]">
          Tools unavailable
        </span>}
      </div>
      {toolsIssue && <p role="note" className="mt-3 break-words text-sm text-[var(--ui-text-secondary)]">{toolsIssue}</p>}
    </section>

    {guidance && <section className="rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-5">
      <h3 className="font-semibold">{guidance[0]}</h3>
      <p className="mt-2 break-words text-sm text-[var(--ui-text-secondary)]">{guidance[1]}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <SpaLink to="/settings?section=ai&provider=codex" className="ui-button">AI Provider settings</SpaLink>
        {readiness !== 'unavailable' && <Button type="button" onClick={onRetry}>Check again</Button>}
      </div>
    </section>}

    {empty && readiness === 'ready' && <section className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold">Start a Codex session</h3>
        <p className="mt-2 text-sm text-[var(--ui-text-secondary)]">Inspect selected evidence and workspace context with Codex.</p>
      </div>
      {resumable && <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ui-radius-md)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-4">
        <div className="min-w-0">
          <p className="text-xs text-[var(--ui-text-muted)]">Resume available</p>
          <p className="mt-1 break-words text-sm font-medium">{resumable.title}</p>
        </div>
        <Button type="button" onClick={() => onContinue(resumable)}>Continue</Button>
      </div>}
    </section>}

    {empty && savedSessions.length > 0 && (
      <section aria-label="Codex sessions" className="space-y-2.5">
        <h3 className="text-xs font-medium uppercase tracking-wide text-[var(--ui-text-muted)]">
          Codex Sessions
        </h3>
        <ul className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)] divide-y divide-[color-mix(in_srgb,var(--ui-border)_70%,transparent)]">
          {savedSessions.map(item => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 rounded-lg hover:bg-[var(--ui-hover)] transition-colors"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{item.title || 'Codex session'}</p>
                <p className="mt-0.5 text-xs text-[var(--ui-text-muted)]">
                  {item.resume_model ? `Model: ${item.resume_model}` : 'Saved transcript'}
                  {item.archived ? ' · Archived' : ''}
                </p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => onContinue(item)}>
                {readiness === 'ready' && item.resume_model ? 'Continue' : 'Open'}
              </Button>
            </li>
          ))}
        </ul>
      </section>
    )}

    {empty && readiness === 'ready' && (threadsLoading || unimportedThreads.length > 0) && (
      <section aria-label="Local Codex App Server threads" className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium uppercase tracking-wide text-[var(--ui-text-muted)]">
            Codex Runtime Threads
          </h3>
          {threadsLoading && <span className="text-xs text-[var(--ui-text-muted)]">Scanning…</span>}
        </div>
        {unimportedThreads.length > 0 && (
          <ul className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)] divide-y divide-[color-mix(in_srgb,var(--ui-border)_70%,transparent)]">
            {unimportedThreads.map(thread => (
              <li
                key={thread.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 rounded-lg hover:bg-[var(--ui-hover)] transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{thread.title}</p>
                  {thread.cwd && (
                    <p className="mt-0.5 truncate text-xs font-mono text-[var(--ui-text-muted)]">
                      {thread.cwd}
                    </p>
                  )}
                </div>
                {onImportThread && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={importingThreadId === thread.id}
                    onClick={() => onImportThread(thread.id)}
                  >
                    {importingThreadId === thread.id ? 'Loading…' : 'Load session'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    )}
  </>;
}
