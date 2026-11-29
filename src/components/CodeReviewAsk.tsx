import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import MarkdownOutput from '@/components/MarkdownOutput';
import { AppIcon } from '@/components/ui';
import { readChatResponse } from '@/lib/ai/chat-stream-client';
import { pullKey, reviewJson, type Preview, type ReviewContext } from '@/lib/code-review/model';

export default function CodeReviewAsk({ context, stale, disabled, onClose, onJump }: {
  context: ReviewContext; stale: boolean; disabled: boolean; onClose: () => void; onJump: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const controller = useRef<AbortController | null>(null);
  const headingId = useId();
  const [question, setQuestion] = useState('Explain the impact of changes on the selected lines.');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<{ message: string; preview: Preview } | null>(null);
  const [busy, setBusy] = useState<'preview' | 'analysis' | null>(null);
  const [saving, setSaving] = useState(false);
  const [artifact, setArtifact] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    heading.current?.focus();
    return () => controller.current?.abort();
  }, []);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  useEffect(() => {
    if (stale) {
      controller.current?.abort();
      setBusy(null);
    }
  }, [stale]);

  async function getPreview(event: FormEvent) {
    event.preventDefault();
    if (!question.trim() || busy || disabled || stale) return;
    const request = new AbortController();
    controller.current = request;
    setBusy('preview');
    setPreview(null);
    setResult(null);
    setArtifact('');
    setMessage('');
    setError('');
    try {
      const data = await reviewJson<Preview>('/api/scm/review/preview', request.signal, { ...context, question });
      if (!request.signal.aborted) setPreview(data);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Preview unavailable.');
    } finally {
      if (controller.current === request) setBusy(null);
    }
  }

  async function analyze() {
    if (!preview || busy || stale || disabled) return;
    const request = new AbortController();
    controller.current = request;
    const approved = preview;
    setBusy('analysis');
    setError('');
    setMessage('');
    setPreview(null);
    try {
      const response = await fetch('/api/scm/review/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ previewId: approved.id }), signal: request.signal,
      });
      const answer = await readChatResponse(response, () => {});
      if (!request.signal.aborted) setResult({ message: answer.message, preview: approved });
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Analysis failed.');
    } finally {
      if (controller.current === request) setBusy(null);
    }
  }

  function cancel() {
    controller.current?.abort();
    setBusy(null);
    setPreview(null);
    setMessage('Canceled.');
  }

  async function saveArtifact() {
    if (!result || saving || stale || disabled || artifact) return;
    setSaving(true);
    setError('');
    const source = result.preview.source;
    const name = 'artifacts/code-review-' + source.reference.number + '-' + result.preview.id + '.md';
    const destination = result.preview.destination;
    const content = [
      '# Code Review · ' + pullKey(source.reference), '',
      '- Profile · ' + source.provider + ' / ' + source.profileId,
      '- Evidence fetched · ' + source.fetchedAt,
      '- Head SHA · ' + source.headSha,
      '- Base SHA · ' + source.baseSha,
      ...(source.comparisonBase ? ['- Diff base SHA · ' + source.comparisonBase] : []),
      '- Source · ' + source.path + ' · ' + source.side + ' ' + source.start + '–' + source.end,
      '- Provider · ' + destination.provider + ' / ' + destination.model, '',
      '## Analysis', '', result.message, '',
    ].join('\n');
    try {
      await reviewJson('/api/artifacts', undefined, { name, content });
      setArtifact(name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Artifact.');
    } finally {
      setSaving(false);
    }
  }

  return <aside aria-labelledby={headingId} className="review-card review-ask space-y-3 p-4">
    <div className="flex items-center justify-between gap-2">
      <h3 ref={heading} tabIndex={-1} id={headingId} className="flex items-center gap-2 font-semibold">
        <AppIcon name="extended-thinking" size={17} /> Ask AI
      </h3>
      <button type="button" className="icon-action" aria-label="Close Ask AI" onClick={onClose}><AppIcon name="x" size={17} /></button>
    </div>
    <div aria-label="Source context" className="flex flex-wrap gap-1.5 text-xs">
      <span className="review-pill">{context.reference.repo} #{context.reference.number}</span>
      <span className="review-pill font-mono break-all" title={context.headSha}>Head {context.headSha.slice(0, 10)}</span>
      <span className="review-pill font-mono break-all">{context.path}</span>
      <span className="review-pill">{context.side === 'left' ? 'Old lines' : 'New lines'} {context.start}{context.end !== context.start && '–' + context.end}</span>
    </div>
    {stale && <p role="status" className="review-note">Stale context because PR revision changed. Select lines again on the latest revision.</p>}
    {disabled && !stale && <p className="review-note">Reload PR until the active revision is verified before sending evidence.</p>}
    {!stale && <button type="button" className="ui-button" onClick={onJump}>
      <AppIcon name="map-pin" size={14} /> Jump to source lines
    </button>}
    <form className="space-y-2" onSubmit={getPreview}>
      <label className="block text-sm">
        Question
        <textarea className="ui-field ui-textarea mt-1 w-full resize-y" rows={3} maxLength={800} required value={question}
          disabled={!!busy || stale}
          onChange={event => { setQuestion(event.target.value); setPreview(null); setMessage(''); }} />
      </label>
      <button className="ui-button" type="submit" disabled={!question.trim() || !!busy || stale || disabled}>Preview evidence</button>
    </form>
    {busy && <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-sm">{busy === 'preview' ? 'Preparing evidence…' : 'Analyzing…'}</p>
      <button type="button" className="ui-button" onClick={cancel}>Cancel</button>
    </div>}
    {preview && <section className="review-well space-y-2 p-3">
      <h4 ref={previewHeading} tabIndex={-1} className="text-sm font-semibold">Send preview</h4>
      <p className="text-sm">{preview.destination.provider} · {preview.destination.model}</p>
      {preview.destination.endpoint && <p className="review-muted break-all font-mono text-xs">{preview.destination.endpoint}</p>}
      <pre className="review-source" aria-label="Redacted payload">{preview.payload}</pre>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" disabled={stale || disabled} onClick={() => void analyze()}>
          {context.fixture ? 'Run simulation' : 'Send evidence'}
        </button>
        <button type="button" className="ui-button" onClick={cancel}>Cancel</button>
      </div>
    </section>}
    {error && <div role="alert" className="review-note space-y-2">
      <p>{error}</p>
      {error.includes('AI Provider') && <Link className="ui-button" to="/settings?section=ai">Open AI Provider</Link>}
    </div>}
    {result && <section className="review-well space-y-3 p-3" aria-label="AI Analysis">
      <h4 className="font-semibold">Analysis</h4>
      <MarkdownOutput content={result.message} downloadable={false} />
      <details>
        <summary className="cursor-pointer text-sm">Reviewed sources</summary>
        <pre className="review-source mt-2">{result.preview.payload}</pre>
      </details>
      {artifact ? <Link to={'/artifacts?name=' + encodeURIComponent(artifact)} className="ui-button">Open Artifact</Link> :
        <button type="button" className="ui-button" disabled={saving || stale || disabled} onClick={() => void saveArtifact()}>
          <AppIcon name="clipboard" size={14} /> Save as Artifact
        </button>}
    </section>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </aside>;
}
