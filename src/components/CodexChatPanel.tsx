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

export function useCodexReadiness(active: boolean, prerequisite: CodexReadiness, revision: number) {
  const [probe, setProbe] = useState<{ revision: number; status: CodexReadiness }>();
  useEffect(() => {
    if (!active || prerequisite !== 'checking') return;
    const abort = new AbortController();
    void providerWrite<{ signedIn: boolean }>('/api/ai/runtime/probe', { provider: 'codex' }, 'POST', abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setProbe({ revision, status: result.signedIn ? 'ready' : 'signin' });
      })
      .catch(() => {
        if (!abort.signal.aborted) setProbe({ revision, status: 'error' });
      });
    return () => abort.abort();
  }, [active, prerequisite, revision]);

  return prerequisite === 'checking' && probe?.revision === revision ? probe.status : prerequisite;
}

const setup = {
  unavailable: ['Local runtime is unavailable', 'For local web development, start Multiplexity with MULTIPLEXITY_LOCAL_AGENT_RUNTIME=1.'],
  install: ['Install Codex to continue', 'Install the managed release or configure an existing executable in AI Provider settings.'],
  configure: ['Configure Codex to continue', 'Add or enable the Codex provider in AI Provider settings.'],
  signin: ['Sign in to Codex', 'Complete the Multiplexity Codex sign-in in AI Provider settings.'],
  error: ['Could not check Codex', 'Check that the executable is available, then retry the runtime check.'],
} as const;

export default function CodexChatPanel({ readiness, empty, resumable, onRetry, onContinue }: {
  readiness: CodexReadiness;
  empty: boolean;
  resumable?: Conversation;
  onRetry: () => void;
  onContinue: (conversation: Conversation) => void;
}) {
  const guidance = readiness === 'checking' || readiness === 'ready' ? undefined : setup[readiness];
  const statusTone = readiness === 'ready'
    ? 'bg-[var(--ui-success-soft)] text-[var(--ui-success-fg)]'
    : readiness === 'checking'
      ? 'bg-[var(--ui-surface)] text-[var(--ui-text-muted)]'
      : 'bg-[var(--ui-warning-soft)] text-[var(--ui-warning-fg)]';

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
      </div>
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
  </>;
}
