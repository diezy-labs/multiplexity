import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

type Scope = 'unstaged' | 'staged';
type Snapshot = {
  revision: string;
  project: string;
  branch: string;
  head: string;
  files: { path: string; previousPath?: string; status: string; additions: number | null; deletions: number | null; patchAvailable: boolean }[];
  truncated: boolean;
};
type FileDiff = { patch: string; nextOffset: number | null };

export default function ChatChangesTab({ conversation, eligible }: { conversation?: string; eligible: boolean }) {
  const [scope, setScope] = useState<Scope>('unstaged');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failure, setFailure] = useState('');
  const [generation, setGeneration] = useState(0);
  const [file, setFile] = useState<number>();
  const [pages, setPages] = useState([0]);
  const [diff, setDiff] = useState<FileDiff>();
  const [diffFailure, setDiffFailure] = useState('');
  const url = `/api/ai/conversations/${encodeURIComponent(conversation ?? '')}/changes?scope=${scope}`;

  function refresh(next: Scope = scope) {
    setScope(next);
    setSnapshot(undefined);
    setFailure('');
    setFile(undefined);
    setGeneration(value => value + 1);
  }

  function selectFile(index: number) {
    if (index === file) return;
    setFile(index);
    selectPage([0]);
  }

  function selectPage(offsets: number[]) {
    setPages(offsets);
    setDiff(undefined);
    setDiffFailure('');
  }

  useEffect(() => {
    if (!conversation || !eligible) return;
    const controller = new AbortController();
    void read<Snapshot>(url, controller.signal).then(result => {
      if (!controller.signal.aborted) setSnapshot(result);
    }).catch(error => {
      if (!controller.signal.aborted) setFailure(error.message);
    });
    return () => controller.abort();
  }, [conversation, eligible, url, generation]);

  const revision = snapshot?.revision;
  const offset = pages[pages.length - 1];
  const nextOffset = diff?.nextOffset;
  useEffect(() => {
    if (!conversation || !eligible || !revision || file === undefined) return;
    const controller = new AbortController();
    const options = new URLSearchParams({ file: String(file), revision, offset: String(offset) });
    void read<FileDiff>(`${url}&${options}`, controller.signal).then(result => {
      if (!controller.signal.aborted) setDiff(result);
    }).catch(error => {
      if (!controller.signal.aborted) setDiffFailure(error.message);
    });
    return () => controller.abort();
  }, [conversation, eligible, url, file, revision, offset]);

  if (!conversation || !eligible) return <p role="status">Assign this chat to a project with a local Git checkout.</p>;

  return <>
    <h3 className="font-semibold">{snapshot?.project ?? 'Changes'}</h3>
    <p className="text-xs text-[var(--ui-text-muted)]">
      {snapshot ? `${snapshot.branch || (snapshot.head ? 'Detached HEAD' : 'No commits')} · ` : ''}Read-only Git checkout
    </p>
    <div className="flex flex-wrap gap-2">
      {(['unstaged', 'staged'] as const).map(value =>
        <Button size="sm" variant={scope === value ? 'primary' : 'secondary'}
          aria-pressed={scope === value} onClick={() => refresh(value)} key={value}>{value === 'staged' ? 'Staged' : 'Unstaged'}</Button>)}
      <Button size="sm" variant="ghost" onClick={() => refresh()}>Refresh</Button>
    </div>
    {failure && <p role="alert">{failure}</p>}
    {!snapshot && !failure && <p role="status">Inspecting checkout…</p>}
    {snapshot && <>
      {snapshot.truncated && <p role="status">The checkout has more changes than this panel can display.</p>}
      {!snapshot.files.length && !snapshot.truncated && <p>No {scope} tracked changes.</p>}
      <ul className="space-y-1">
        {snapshot.files.map((entry, index) => <li key={entry.path}>
          <Button size="sm" className="!block w-full break-all text-start" disabled={!entry.patchAvailable}
            aria-pressed={file === index} onClick={() => selectFile(index)}>
            {entry.previousPath && `${entry.previousPath} → `}{entry.path}
            <span className="block text-xs">{entry.status} · {entry.additions === null
              ? 'Line counts unavailable' : `+${entry.additions} −${entry.deletions ?? 0}`}{!entry.patchAvailable && ' · Preview unavailable'}</span>
          </Button>
        </li>)}
      </ul>
    </>}
    {file !== undefined && <>
      {diffFailure && <p role="alert">{diffFailure}</p>}
      {!diff && !diffFailure && <p role="status">Loading diff…</p>}
      {diff && <>
        <pre tabIndex={0} aria-label="File diff" className="chat-file-diff">
          {diff.patch.split(/(?<=\n)/).map((line, index) => <span key={index} className={lineColor(line)}>{line}</span>)}
        </pre>
        <div className="flex flex-wrap gap-2">
          {pages.length > 1 && <Button size="sm" onClick={() => selectPage(pages.slice(0, -1))}>Previous page</Button>}
          {typeof nextOffset === 'number' && <Button size="sm" onClick={() => selectPage([...pages, nextOffset])}>Next page</Button>}
        </div>
      </>}
    </>}
  </>;
}

function lineColor(line: string): string | undefined {
  if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('@@')) return 'text-[var(--ui-text-muted)]';
  if (line.startsWith('+')) return 'text-[var(--ui-success-fg)]';
  if (line.startsWith('-')) return 'text-[var(--ui-danger-fg)]';
}

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Unable to read checkout.');
  return data as T;
}
