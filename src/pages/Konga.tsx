'use client';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ConfirmDialog,{type Confirmation} from '@/components/ConfirmDialog';
import { PageActions } from '@/components/PageHeader';
import { executeOpsAction, openExternalUrl, requestOpsPreview, type OpsPreviewRequest, type OpsPreviewResponse } from '@/lib/ops-preview';

import { useCallback, useEffect, useState } from 'react';
import Select from '@/components/Select';
import Dialog from '@/components/Dialog';
import OpsPreviewDialog from '@/components/OpsPreviewDialog';
import { AppIcon, Button, Card, Checkbox, EmptyState, Pagination, PanelTabs, Skeleton, useSnackbar } from '@/components/ui';
type Entity = 'services' | 'routes';
interface Item { id: string; name?: string; protocol?: string; host?: string; port?: number; path?: string; paths?: string[]; hosts?: string[]; strip_path?: boolean; preserve_host?: boolean; service?: {id:string} }
const field = 'ui-field w-full';
const PAGE_SIZE = 10;
export default function KongaPage() {
  const { notify } = useSnackbar();
  const navigate = useNavigate();
  const [entity,setEntity] = useState<Entity>('services'); const [items,setItems] = useState<Item[]>([]); const [services,setServices] = useState<Item[]>([]);
  const [confirmation,setConfirmation]=useState<Confirmation>();
  const [adminUrl,setAdminUrl] = useState(''); const [environment,setEnvironment] = useState(''); const [token,setToken] = useState(''); const [hasToken,setHasToken] = useState(false); const [clearToken,setClearToken] = useState(false); const [connected,setConnected] = useState(false); const [params] = useSearchParams();
  const connectFromLibrary = params.get('connect') === '1';
  const [connectionOpen,setConnectionOpen] = useState(connectFromLibrary);
  const [busy,setBusy] = useState(false); const [message,setMessage] = useState(''); const [offset,setOffset] = useState<string | null>(null);
  const [editing,setEditing] = useState(false); const [id,setId] = useState(''); const [name,setName] = useState(''); const [upstream,setUpstream] = useState(''); const [serviceId,setServiceId] = useState(''); const [paths,setPaths] = useState(''); const [hosts,setHosts] = useState(''); const [stripPath,setStripPath] = useState(true); const [preserveHost,setPreserveHost] = useState(false);
  const [search,setSearch] = useState('');
  const [page,setPage] = useState(1);
  const [opsPreview, setOpsPreview] = useState<{ request: OpsPreviewRequest; preview: OpsPreviewResponse['preview'] } | null>(null);
  const read = useCallback(async (type: Entity, next?: string) => {
    const response = await fetch(`/api/konga?entity=${type}${next ? `&offset=${encodeURIComponent(next)}` : ''}`); const data = await response.json(); if (!response.ok) throw new Error(data.error);
    return data as {data:Item[];offset:string | null};
  }, []);
  const load = useCallback(async () => {
    setBusy(true); setMessage(''); setPage(1);
    try { const data = await read(entity); setItems(data.data); setOffset(data.offset); if (entity === 'services') setServices(data.data); }
    catch (error) { setItems([]); setMessage(error instanceof Error ? error.message : 'Failed to load.'); } finally { setBusy(false); }
  }, [entity,read]);
  useEffect(() => {
    const abort = new AbortController();
    void fetch('/api/konga?entity=connection',{signal:abort.signal}).then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error); setAdminUrl(data.adminUrl); setEnvironment(data.environment || ''); setHasToken(data.hasToken); setConnected(data.connected); setConnectionOpen(connectFromLibrary || !data.connected); }).catch(error=>{if (!abort.signal.aborted) setMessage(error.message);});
    const query = new URLSearchParams(window.location.search); if (query.get('name')) { setName(query.get('name')!.replace(/[^a-zA-Z0-9._~-]/g,'-')); setUpstream(query.get('upstream') || ''); setEditing(true); }
    return () => abort.abort();
  }, [connectFromLibrary]);
  useEffect(() => { if (connected) void load(); }, [connected,load]);
  async function run(action: () => Promise<void>) { setBusy(true); setMessage(''); try { await action(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Request failed.'); } finally { setBusy(false); } }
  async function connect() {
    const response = await fetch('/api/konga',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({adminUrl,token,clearToken,environment})}); const data = await response.json(); if (!response.ok) throw new Error(data.error);
    setToken(''); setHasToken(!!token || hasToken && !clearToken); setClearToken(false); setConnected(true); setConnectionOpen(false); setMessage(`Kong ${data.version}`); notify({ message: `Connected to Kong ${data.version}`, tone: 'success' }); window.dispatchEvent(new Event('library-apps-changed')); await load();
  }
  async function edit(item?: Item) {
    setId(item?.id || ''); setName(item?.name || ''); setUpstream(item ? `${item.protocol || 'http'}://${item.host}:${item.port}${item.path || ''}` : ''); setServiceId(item?.service?.id || ''); setPaths(item?.paths?.join('\n') || ''); setHosts(item?.hosts?.join('\n') || ''); setStripPath(item?.strip_path ?? true); setPreserveHost(item?.preserve_host ?? false); setEditing(true);
    if (entity === 'routes') await run(async () => { let next: string | undefined; const all: Item[] = []; do { const result = await read('services',next); all.push(...result.data); next = result.offset || undefined; } while (next && all.length < 1000); setServices(all); });
  }
  async function save() {
    const lines = (value: string) => value.split(/[\n,]/).map(item=>item.trim()).filter(Boolean);
    const data = entity === 'services' ? {name,url:upstream} : {name,serviceId,paths:lines(paths),hosts:lines(hosts),strip_path:stripPath,preserve_host:preserveHost};
    const method = id ? 'PATCH' : 'POST';
    const req: OpsPreviewRequest = {
      opType: 'kong_mutate',
      target: name,
      kind: entity === 'services' ? 'KongService' : 'KongRoute',
      method,
      diffPreview: JSON.stringify(data, null, 2),
      payload: { entity, id, data },
    };
    const preview = await requestOpsPreview(req);
    setOpsPreview({ request: req, preview });
  }
  async function executePreviewedMutation() {
    if (!opsPreview) return;
    await run(async () => {
      const res = await executeOpsAction(opsPreview.request, opsPreview.preview.previewToken);
      const receiptStatus = res.receipt?.status || 'recorded';
      if (res.success === false) {
        const failure = res.receipt?.summary || `Gateway action ended with status: ${receiptStatus}`;
        const receiptId = res.receipt?.id;
        notify({
          message: failure,
          tone: receiptStatus === 'timeout' || receiptStatus === 'unknown' ? 'warning' : 'danger',
          receiptId,
          action: receiptId ? { label: 'View', onClick: () => navigate(`/activity?id=${encodeURIComponent(receiptId)}`) } : undefined,
        });
        throw new Error(failure);
      }
      setOpsPreview(null);
      setEditing(false);
      notify({ message: `${opsPreview.request.kind} saved`, tone: 'success' });
      await load();
    });
  }
  function remove(item:Item){
    void run(async () => {
      const req: OpsPreviewRequest = {
        opType: 'kong_mutate',
        target: item.name || item.id,
        kind: entity === 'services' ? 'KongService' : 'KongRoute',
        method: 'DELETE',
        diffPreview: `DELETE ${entity}/${item.id} (${item.name || item.id})`,
        payload: { entity, id: item.id },
      };
      const preview = await requestOpsPreview(req);
      setOpsPreview({ request: req, preview });
    });
  }
  const filteredItems = items.filter(item =>
    JSON.stringify([item.name, item.host, item.paths, item.hosts]).toLowerCase().includes(search.toLowerCase()),
  );
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedItems = filteredItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return <div className="mx-auto max-w-6xl space-y-5">{confirmation&&<ConfirmDialog confirmation={confirmation} onClose={()=>setConfirmation(undefined)}/>}<PageActions><div className="flex flex-wrap items-center gap-1.5">{adminUrl && <Button size="sm" variant="ghost" onClick={() => void openExternalUrl(adminUrl)}>Open Kong Admin <AppIcon name="arrow-up-right" size={13} /></Button>}<Button size="sm" variant="ghost" onClick={()=>setConnectionOpen(value=>!value)}>Connection</Button><Button size="sm" variant="ghost" leadingIcon={<AppIcon name="reload" size={13} className={busy ? 'animate-spin' : ''} />} disabled={busy || !connected} onClick={()=>void load()}>Refresh</Button></div></PageActions>
    {connectionOpen && <Card as="section" className="p-4 max-w-xl"><form onSubmit={event=>{event.preventDefault();void run(connect);}} className="grid gap-3"><label className="text-sm">Kong Admin URL<input aria-label="Kong Admin URL" type="url" required className={`${field} mt-1`} value={adminUrl} onChange={event=>setAdminUrl(event.target.value)} placeholder="http://host:8001" /></label><label className="text-sm">Admin token<input aria-label="Kong Admin token" type="password" autoComplete="off" className={`${field} mt-1`} value={token} onChange={event=>setToken(event.target.value)} placeholder={hasToken ? 'Saved' : 'Optional'} /></label><label className="text-sm">Environment<input aria-label="Kong environment" className={`${field} mt-1`} value={environment} onChange={event=>setEnvironment(event.target.value)} placeholder="e.g. staging (mutations blocked when empty or production)" /></label>{hasToken && <Checkbox size="sm" checked={clearToken} onCheckedChange={setClearToken} label="Clear saved token" />}<Button variant="primary" type="submit" disabled={busy} className="justify-self-start">Connect</Button><p className="text-xs text-[var(--ui-text-muted)]">Use the Admin URL from your Konga connection settings.</p></form></Card>}
    <div className="flex flex-wrap gap-3 items-center"><PanelTabs ariaLabel="Gateway entities" size="sm" value={entity} onChange={type=>{setEntity(type);setSearch('');setPage(1);}} tabs={[{id:'services',label:'Services'},{id:'routes',label:'Routes'}]} /><input aria-label="Search gateway" value={search} onChange={event=>{setSearch(event.target.value);setPage(1);}} placeholder="Search…" className={`${field} ui-field-sm max-w-xs`} /><Button variant="primary" size="sm" disabled={!connected || busy} onClick={()=>void edit()} className="ml-auto">Add {entity === 'services' ? 'service' : 'route'}</Button></div>
    {busy ? <Skeleton variant="grid" rows={3} cols={3} label="Loading…" /> : message ? <p role="status" className="text-sm text-[var(--ui-text-muted)]">{message}</p> : null}
    <section aria-label={entity === 'services' ? 'Kong services list' : 'Kong routes list'}>
      {pagedItems.length > 0 ? (
        <ul className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)] divide-y divide-[color-mix(in_srgb,var(--ui-border)_70%,transparent)]">
          {pagedItems.map(item=><li key={item.id} className="flex gap-3 px-3 py-3.5 items-center hover:bg-[var(--ui-hover)] transition-colors rounded-lg"><div className="flex-1 min-w-0"><h2 className="text-sm font-medium truncate">{item.name || item.id}</h2><p className="text-xs text-[var(--ui-text-muted)] font-mono break-all mt-1">{entity === 'services' ? `${item.protocol}://${item.host}:${item.port}${item.path || ''}` : [...item.paths || [],...item.hosts || []].join(' · ')}</p></div><Button size="sm" variant="ghost" disabled={busy} onClick={()=>void edit(item)}>Edit</Button><Button size="sm" variant="danger" disabled={busy} onClick={()=>void remove(item)}>Delete</Button></li>)}
        </ul>
      ) : (
        <div className="border-y border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)]">
          <EmptyState title={connected ? (filteredItems.length === 0 && items.length > 0 ? 'No matching entries.' : 'No entries yet.') : 'Connect Kong Admin API.'} description="Configure the Admin API URL in the connection panel to view services and routes." />
        </div>
      )}
    </section>
    <Pagination
      page={safePage}
      totalItems={filteredItems.length}
      pageSize={PAGE_SIZE}
      onPageChange={setPage}
      hasMore={Boolean(offset)}
      loadingMore={busy}
      itemLabel={entity}
      onLoadMore={()=>{void run(async()=>{if(!offset)return;const data=await read(entity,offset);setItems(previous=>[...previous,...data.data]);setOffset(data.offset);});}}
    />
    {editing && <Dialog title={`${id ? 'Edit' : 'Add'} ${entity === 'services' ? 'service' : 'route'}`} onClose={()=>{if(!busy)setEditing(false);}}><form onSubmit={event=>{event.preventDefault();void run(save);}} className="space-y-4"><label className="block text-sm">Name<input aria-label="Gateway name" required value={name} onChange={event=>setName(event.target.value)} className={`${field} mt-1`} /></label>{entity === 'services' ? <label className="block text-sm">Upstream URL<input aria-label="Upstream URL" type="url" required value={upstream} onChange={event=>setUpstream(event.target.value)} className={`${field} mt-1`} placeholder="http://host:port" /></label> : <><label className="block text-sm">Service<Select aria-label="Route service" value={serviceId} onChange={event=>setServiceId(event.target.value)} className={`${field} mt-1`} required><option value="">Select service</option>{services.map(service=><option key={service.id} value={service.id}>{service.name || service.id}</option>)}</Select></label><label className="block text-sm">Paths<textarea aria-label="Route paths" value={paths} onChange={event=>setPaths(event.target.value)} className={`${field} ui-textarea mt-1`} placeholder="/api/example" /></label><label className="block text-sm">Hosts<textarea aria-label="Route hosts" value={hosts} onChange={event=>setHosts(event.target.value)} className={`${field} ui-textarea mt-1`} placeholder="api.example.com" /></label><div className="flex gap-4 text-xs"><Checkbox size="sm" checked={stripPath} onCheckedChange={setStripPath} label="Strip path" /><Checkbox size="sm" checked={preserveHost} onCheckedChange={setPreserveHost} label="Preserve host" /></div></>}{message && <p role="alert" className="text-sm text-[var(--ui-danger-fg)]">{message}</p>}<Button variant="primary" type="submit" disabled={busy}>{busy ? 'Preparing Preview…' : 'Preview Change'}</Button></form></Dialog>}
    {opsPreview && (
      <OpsPreviewDialog
        title="Confirm Gateway Mutation"
        preview={opsPreview.preview}
        method={opsPreview.request.method}
        busy={busy}
        onConfirm={() => void executePreviewedMutation()}
        onClose={() => setOpsPreview(null)}
      />
    )}
  </div>;
}
