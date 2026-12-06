'use client';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Dialog from './Dialog';
import AIRunPanel from './AIRunPanel';
import { useChatReveal } from '@/hooks/useChatReveal';
import { readChatResponse } from '@/lib/ai/chat-stream-client';
import type { ProgressStage } from '@/lib/ai/stream-events';
import type { RunStep } from './RunTimeline';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  logText: string;
}

export default function AIAnalyzeModal({ isOpen, onClose, logText }: Props) {
  const [prompt, setPrompt] = useState('');
  const [analysis, setAnalysis] = useState('');
  const [artifact, setArtifact] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stage, setStage] = useState<ProgressStage>('connecting');
  const [steps, setSteps] = useState<RunStep[]>([]);
  const [preview, setPreview] = useState<{ provider: string; model: string; payload: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const reveal = useChatReveal();

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!isOpen) {
      controller.current?.abort();
      setPreview(null);
    }
  }, [isOpen]);

  async function requestPreview() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/ai/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logText,
          prompt: prompt.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate preview.');
      setPreview({
        provider: data.destination?.provider || 'default',
        model: data.destination?.model || '',
        payload: data.redactedPayload || '',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setBusy(false);
    }
  }

  async function analyze() {
    if (busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setPreview(null);
    setBusy(true);
    setAnalysis('');
    setArtifact('');
    setError('');
    setSteps([]);
    reveal.reset();
    try {
      const response = await fetch('/api/ai/analyze', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ logText, prompt: prompt.trim() || undefined }),
      });
      const data = await readChatResponse(response, (event) => {
        if (event.type === 'delta') reveal.append(event.text);
        else if (event.type === 'status') {
          setStage(event.stage);
          setSteps((previous) =>
            [...previous, { stage: event.stage, at: new Date().toISOString() }].slice(-100),
          );
        }
      });
      await reveal.finish(data.message);
      setAnalysis(data.message);
      setArtifact(data.artifact || '');
    } catch (err) {
      setError(
        abort.signal.aborted
          ? 'Stopped.'
          : err instanceof Error
            ? err.message
            : 'Analysis failed.',
      );
    } finally {
      setBusy(false);
      reveal.reset();
      controller.current = null;
    }
  }

  if (!isOpen) return null;

  return (
    <Dialog
      title="AI Log Analysis"
      onClose={() => {
        controller.current?.abort();
        onClose();
      }}
      className="max-w-3xl"
    >
      <div className="space-y-4">
        <label className="block text-sm">
          Log ({logText.length} chars)
          <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--ui-surface-subtle)] border border-[var(--ui-border)] p-3 text-xs">
            {logText.slice(0, 2000)}
            {logText.length > 2000 ? '\n…' : ''}
          </pre>
        </label>
        <textarea
          aria-label="Analysis prompt"
          rows={2}
          className="ui-field ui-textarea w-full"
          value={prompt}
          disabled={busy}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="What would you like to inspect?"
        />
        <div className="flex flex-wrap gap-2">
          {['What caused this error?', 'Suggest a fix', 'Explain these logs'].map((item) => (
            <button
              type="button"
              disabled={busy}
              className="ui-button"
              key={item}
              onClick={() => setPrompt(item)}
            >
              {item}
            </button>
          ))}
        </div>

        {preview ? (
          <div className="rounded-xl border border-[var(--ui-border)] p-3 space-y-2 text-xs">
            <div className="font-semibold">
              Redacted Preview · {preview.provider} {preview.model ? `(${preview.model})` : ''}
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--ui-hover)] p-2 font-mono">
              {preview.payload}
            </pre>
            <div className="flex justify-end gap-2">
              <button type="button" className="ui-button" onClick={() => setPreview(null)}>
                Cancel
              </button>
              <button type="button" className="ui-button ui-button-primary" onClick={() => void analyze()}>
                Send to Provider
              </button>
            </div>
          </div>
        ) : busy ? (
          <button
            type="button"
            className="ui-button"
            onClick={() => {
              controller.current?.abort();
              reveal.reset();
            }}
          >
            Stop response
          </button>
        ) : (
          <button type="button" className="ui-button ui-button-primary" onClick={() => void requestPreview()}>
            {error ? 'Retry Preview' : 'Preview & Analyze'}
          </button>
        )}

        {error && (
          <p role="alert" className="text-sm text-[var(--ui-danger-fg)]">
            {error}
          </p>
        )}
        <AIRunPanel text={busy ? reveal.text : analysis} busy={busy} stage={stage} steps={steps} />
        {artifact && (
          <Link className="ui-button" to={'/artifacts?name=' + encodeURIComponent(artifact)}>
            Open output ↗
          </Link>
        )}
      </div>
    </Dialog>
  );
}
