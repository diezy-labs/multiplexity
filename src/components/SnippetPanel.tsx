'use client';
import { useEffect, useState } from 'react';
import ConfirmDialog, { type Confirmation } from '@/components/ConfirmDialog';
import Select from '@/components/Select';
import { Button, EmptyState, useSnackbar } from '@/components/ui';
interface Snippet { id: string; title: string; kind: string }
const field = 'ui-field w-full';
export default function SnippetPanel() {
  const { notify } = useSnackbar();
  const [items, setItems] = useState<Snippet[]>([]);
  const [editing, setEditing] = useState(false);
  const [id, setId] = useState(''); const [title, setTitle] = useState('');
  const [kind, setKind] = useState('credential'); const [content, setContent] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  async function load() {
    const response = await fetch('/api/snippets'); const data = await response.json();
    if (!response.ok) throw new Error(data.error); setItems(data.snippets);
  }
  useEffect(() => { void load().catch(() => setMessage('Unable to load snippets.')); }, []);
  function close() { setEditing(false); setId(''); setTitle(''); setContent(''); }
  function create() { close(); setKind('credential'); setEditing(true); setMessage(''); }
  async function open(item: Snippet, edit = false) {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/snippets?id=${encodeURIComponent(item.id)}`); const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (edit) { setId(data.id); setTitle(data.title); setKind(data.kind); setContent(data.content); setEditing(true); }
      else { await navigator.clipboard.writeText(data.content); setMessage(`${item.title} copied`); notify({ message: `${item.title} copied`, tone: 'success' }); }
    } catch { setMessage('Unable to open or copy snippet.'); }
    finally { setBusy(false); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/snippets', { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:id || undefined,title,kind,content}) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      await load(); close(); setMessage('Saved'); notify({ message: 'Snippet saved', tone: 'success' });
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Save failed.'); }
    finally { setBusy(false); }
  }
  function askRemove(item: Snippet) {
    setConfirmation({ title: 'Delete snippet', target: item.title, description: 'This snippet will be permanently deleted.', confirmLabel: 'Delete', tone: 'danger', action: async () => { await remove(item); } });
  }
  async function remove(item: Snippet) {
    setBusy(true);
    try { const response = await fetch(`/api/snippets?id=${encodeURIComponent(item.id)}`,{method:'DELETE'}); if (!response.ok) throw new Error(); await load(); if (id === item.id) close(); }
    catch { setMessage('Unable to delete snippet.'); } finally { setBusy(false); }
  }
  return <div className="flex h-full min-h-0 flex-col gap-3 p-3.5 text-[var(--ui-text)]">
    {confirmation && <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(undefined)} />}
    <div className="flex justify-between items-center"><span className="text-xs text-[var(--ui-text-muted)]">{items.length} saved</span><Button size="sm" disabled={busy} onClick={create}>Add snippet</Button></div>
    <div className="overflow-y-auto overflow-x-hidden space-y-1 flex-1 min-h-0">{items.map(item => <div key={item.id} className="group flex items-center rounded-xl transition-colors duration-150 hover:bg-[var(--ui-hover)]">
      <button type="button" disabled={busy} onClick={() => void open(item)} aria-label={`Copy ${item.title}`} className="min-w-0 flex-1 px-3 py-2 text-left rounded-xl transition-colors"><span className="block truncate text-sm font-medium">{item.title}</span><span className="text-xs text-[var(--ui-text-muted)]">{item.kind === 'credential' ? 'Credential' : item.kind === 'script' ? 'Script' : 'Path'}</span></button>
      <div className="flex items-center gap-0.5 pr-1.5 opacity-80 group-hover:opacity-100 transition-opacity"><Button size="sm" variant="ghost" disabled={busy} onClick={() => void open(item,true)} aria-label={`Edit ${item.title}`}>Edit</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => askRemove(item)} aria-label={`Delete ${item.title}`} className="text-[var(--ui-danger-fg)]">Delete</Button></div>
    </div>)}{!items.length && !editing && <EmptyState title="No snippets yet." />}</div>
    {editing && <form onSubmit={save} className="flex flex-col gap-3 border-t border-[var(--ui-border)] pt-3">
      <input autoFocus aria-label="Snippet title" className={field} value={title} maxLength={100} onChange={event=>setTitle(event.target.value)} placeholder="Title" required />
      <Select aria-label="Snippet kind" className={field} value={kind} onChange={event=>setKind(event.target.value)}><option value="credential">Credential</option><option value="path">Path</option><option value="script">Script</option></Select>
      <textarea aria-label="Snippet content" className={`${field} ui-textarea h-32 resize-y font-mono`} value={content} onChange={event=>setContent(event.target.value)} maxLength={64000} placeholder="Content" required />
      <div className="flex gap-2"><Button variant="primary" size="sm" disabled={busy || !title.trim() || !content} type="submit">Save</Button><Button size="sm" onClick={close}>Cancel</Button></div>
    </form>}
    <p role="status" className="text-xs text-[var(--ui-text-muted)] min-h-4">{message}</p>
  </div>;
}