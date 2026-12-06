import { useEffect, useRef, useState } from 'react';
import MarkdownOutput from './MarkdownOutput';
import { Button } from '@/components/ui';
import { CODEX_CHAT_RUNTIME } from '@/lib/ai/conversations';
import { readChatResponse } from '@/lib/ai/chat-stream-client';
import type { ProviderId } from '@/lib/ai/catalog';

export type SideExcerpt = { messageId: number; text: string };

type SideDetails = {
  parentTitle: string;
  conversation: { id: string; runtime: string } | null;
  messages: { role: 'user' | 'assistant'; content: string }[];
  excerpt?: string;
};

export default function ChatSideTab({ parent, parentBusy, provider, model, ready, selection, onBusy }: {
  parent?: string;
  parentBusy: boolean;
  provider: ProviderId;
  model: string;
  ready: boolean;
  selection?: SideExcerpt;
  onBusy: (busy: boolean) => void;
}) {
  const [details, setDetails] = useState<SideDetails>();
  const [draft, setDraft] = useState('');
  const [includeExcerpt, setIncludeExcerpt] = useState(true);
  const [delta, setDelta] = useState('');
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(!!parent);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [reload, setReload] = useState(0);
  const [contextUsed, setContextUsed] = useState<SideExcerpt>();
  const active = useRef<{ controller: AbortController; child?: string }>();
  const endpoint = `/api/ai/conversations/${encodeURIComponent(parent ?? '')}/side-chat`;
  const selectedExcerpt = selection === contextUsed ? undefined : selection;

  useEffect(() => {
    if (!parent) return;
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal, cache: 'no-store' })
      .then(decode<SideDetails>)
      .then(data => { if (!controller.signal.aborted) setDetails(data); })
      .catch(error => { if (!controller.signal.aborted) setFailure(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, parent, reload]);

  useEffect(() => () => { active.current?.controller.abort(); }, []);

  async function send() {
    if (!parent || !details || !ready || parentBusy || active.current || !draft.trim()) return;
    const controller = new AbortController();
    const turn: { controller: AbortController; child?: string } = { controller };
    active.current = turn;
    setSending(true);
    onBusy(true);
    setDelta('');
    setFailure('');
    try {
      const current = details.conversation ? details : await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ excerpt: includeExcerpt ? selectedExcerpt : undefined }),
      }).then(decode<SideDetails>);
      if (controller.signal.aborted || !current.conversation) return;
      turn.child = current.conversation.id;
      setDetails(current);
      const runtime = current.conversation.runtime === CODEX_CHAT_RUNTIME ? CODEX_CHAT_RUNTIME : undefined;
      // The selected text is shown before Send and is part of this turn only.
      const excerpt = includeExcerpt ? (details.conversation ? selectedExcerpt?.text : current.excerpt)
        ?? (!current.messages.length ? current.excerpt : '') : '';
      const message = excerpt ? `Parent chat excerpt:\n${excerpt}\n\nFollow-up:\n${draft.trim()}` : draft.trim();
      if (message.length > 16000) throw new Error('The question and excerpt must fit within 16,000 characters.');
      const response = await fetch('/api/ai/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        signal: controller.signal,
        body: JSON.stringify({ conversationId: turn.child, runtime, provider: runtime ? 'codex' : provider,
          model, message, permission: 'read-only', effort: 'default', sources: [], attachments: [] }),
      });
      const result = await readChatResponse(response, event => {
        if (event.type === 'delta') setDelta(previous => previous + event.text);
      });
      if (controller.signal.aborted) return;
      setDetails({ ...current, messages: [...current.messages, { role: 'user', content: message },
        { role: 'assistant', content: result.message }] });
      setContextUsed(selection);
      setDraft('');
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : 'Unable to run side chat.');
    } finally {
      active.current = undefined;
      onBusy(false);
      if (!controller.signal.aborted) { setSending(false); setDelta(''); }
    }
  }

  async function stop() {
    const turn = active.current;
    if (!turn || stopping) return;
    setStopping(true);
    try {
      if (turn.child) await fetch(`/api/ai/chat/cancel?conversation=${encodeURIComponent(turn.child)}`, {
        method: 'POST', signal: AbortSignal.timeout(5_000),
      });
    } catch {
      setFailure('Stop request could not be confirmed.');
    } finally {
      turn.controller.abort();
      setDelta('');
      setSending(false);
      setStopping(false);
    }
  }

  const excerpt = selectedExcerpt?.text ?? (!details?.messages.length ? details?.excerpt : '');
  if (!parent) return <p role="status">Save this conversation or send a message before opening a side chat.</p>;

  return <>
    <h3 className="font-semibold">Side chat</h3>
    {details && <p className="text-xs text-[var(--ui-text-muted)]">Parent chat · {details.parentTitle}</p>}
    {parentBusy && <p role="status">A chat response is running. You can draft and send when it finishes.</p>}
    {!ready && <p role="status">Set up the active AI provider before sending.</p>}
    {loading && <p role="status">Loading side chat…</p>}
    {failure && <div role="alert">
      <p>{failure}</p>
      {!details && <Button size="sm" onClick={() => { setFailure(''); setLoading(true); setReload(value => value + 1); }}>Retry</Button>}
    </div>}
    {details?.messages.map((message, index) => <article key={index} className="rounded-lg border border-[var(--ui-border)] p-2">
      <p className="text-xs text-[var(--ui-text-muted)]">{message.role === 'user' ? 'You' : 'Assistant'}</p>
      {message.role === 'user' ? <p className="whitespace-pre-wrap text-sm">{message.content}</p>
        : <MarkdownOutput content={message.content} downloadable={false} />}
    </article>)}
    {delta && <p className="whitespace-pre-wrap" aria-label="Side chat response streaming">{delta}</p>}
    <form className="space-y-2" onSubmit={event => { event.preventDefault(); void send(); }}>
      {excerpt && <div className="rounded-lg border border-[var(--ui-border)] p-2 text-sm">
        <label><input type="checkbox" checked={includeExcerpt} onChange={event => setIncludeExcerpt(event.target.checked)} /> Include selected excerpt</label>
        {includeExcerpt && <blockquote className="mt-2 whitespace-pre-wrap">{excerpt}</blockquote>}
      </div>}
      <label className="block text-sm">
        Side chat message
        <textarea className="ui-field mt-1 w-full" value={draft} onChange={event => setDraft(event.target.value)} rows={3} maxLength={16000} disabled={sending} />
      </label>
      {sending ? <Button size="sm" onClick={() => void stop()} disabled={stopping}>Stop side chat</Button>
        : <Button size="sm" type="submit" variant="primary" disabled={!details || !ready || parentBusy || !draft.trim()}>Send to side chat</Button>}
    </form>
  </>;
}

async function decode<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Unable to open side chat.');
  return data as T;
}
