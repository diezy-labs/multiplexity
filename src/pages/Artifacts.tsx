'use client';
import { PageActions } from '@/components/PageHeader';
import { AppIcon, Button, Card, PanelTabs, SecondaryShell, SecondarySidebar } from '@/components/ui';
import {useEffect,useRef,useState} from 'react';
import MarkdownOutput from '@/components/MarkdownOutput';
import ChangePreview from '@/components/ChangePreview';
import ConfirmDialog,{type Confirmation} from '@/components/ConfirmDialog';
interface Revision {id:string;hash:string;created_at:string}
export default function ArtifactPage(){
 const [files,setFiles]=useState<{name:string;size:number}[]>([]);const [name,setName]=useState('');const [content,setContent]=useState('');const [original,setOriginal]=useState('');const [hash,setHash]=useState<string>();const [downloadOnly,setDownloadOnly]=useState(false);const [message,setMessage]=useState('');const [busy,setBusy]=useState(false);const [tab,setTab]=useState<'source'|'preview'|'changes'|'versions'>('source');const [versions,setVersions]=useState<Revision[]>([]);const [comparison,setComparison]=useState<string>();const [confirmation,setConfirmation]=useState<Confirmation>();const generation=useRef({value:0});
 const dirty=content!==original;
 async function load(){const response=await fetch('/api/artifacts');const data=await response.json();if(!response.ok)throw new Error(data.error);setFiles(data.files);}
 async function open(file:string){const serial=++generation.current.value;setBusy(true);try{const response=await fetch('/api/artifacts?name='+encodeURIComponent(file));const data=await response.json();if(!response.ok)throw new Error(data.error);if(serial!==generation.current.value)return;setName(data.name);setContent(data.content);setOriginal(data.content);setHash(data.hash);setDownloadOnly(!!data.downloadOnly);setVersions([]);setComparison(undefined);setMessage('');}catch(error){setMessage(error instanceof Error?error.message:'Failed to open file.');}finally{if(serial===generation.current.value)setBusy(false);}}
 useEffect(()=>{void load().catch(()=>setMessage('Unable to load artifacts.'));const selected=new URLSearchParams(window.location.search).get('name');if(selected)void open(selected);const tracker=generation.current;return()=>{tracker.value++;};},[]);
 useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{if(dirty){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
 function navigate(action:()=>Promise<void>){if(dirty)setConfirmation({title:'Unsaved changes',target:name,description:'Continue and discard unsaved editor changes?',action});else void action();}
 async function save(){setBusy(true);try{const response=await fetch('/api/artifacts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,content,expectedHash:hash})});const data=await response.json();if(!response.ok)throw new Error(data.error);await open(name);await load();setMessage('Saved');}catch(error){setMessage(error instanceof Error?error.message:'Save failed.');}finally{setBusy(false);}}
 async function showVersions(){setTab('versions');try{const response=await fetch('/api/artifacts?name='+encodeURIComponent(name)+'&versions=1');const data=await response.json();if(!response.ok)throw new Error(data.error);setVersions(data.versions);}catch{setMessage('Unable to load versions.');}}
 async function compare(id:string){try{const response=await fetch('/api/artifacts?name='+encodeURIComponent(name)+'&version='+encodeURIComponent(id));const data=await response.json();if(!response.ok)throw new Error(data.error);setComparison(data.content);setTab('changes');}catch{setMessage('Version unavailable.');}}
  return (
    <div className="h-full min-h-0 flex flex-col gap-3">
      <PageActions>
        <Button variant="ghost" leadingIcon={<AppIcon name="reload" size={14} />} disabled={busy} onClick={() => void load().catch(() => setMessage('Refresh failed.'))}>
          Refresh
        </Button>
      </PageActions>
      {confirmation && <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(undefined)} />}
      <SecondaryShell
        className="flex-1 min-h-0"
        sidebar={
          <SecondarySidebar
            ariaLabel="Artifact files"
            items={files.map(file => ({
              id: file.name,
              label: file.name,
              title: file.name,
              active: name === file.name,
              onClick: () => navigate(() => open(file.name)),
            }))}
            header={
              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                disabled={busy}
                leadingIcon={<AppIcon name="add-small" size={14} />}
                onClick={() =>
                  navigate(async () => {
                    setName('artifacts/document-' + Date.now() + '.md');
                    setContent('');
                    setOriginal('');
                    setHash(undefined);
                    setDownloadOnly(false);
                    setComparison(undefined);
                    setVersions([]);
                    setTab('source');
                  })
                }
              >
                New document
              </Button>
            }
          />
        }
      >
        <div className="min-w-0 h-full flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Artifact name"
              className="ui-field min-w-0 flex-1"
              value={name}
              readOnly={downloadOnly || !!hash}
              onChange={event => setName(event.target.value)}
            />
            <Button variant="primary" disabled={!name || busy || downloadOnly} onClick={() => void save()}>
              Save
            </Button>
            {name && (
              <>
                <Button disabled={busy} onClick={() => navigate(() => open(name))}>
                  Reload
                </Button>
                <a className="ui-button" href={'/api/artifacts?name=' + encodeURIComponent(name) + '&download=1'}>
                  Download
                </a>
              </>
            )}
          </div>
          <PanelTabs
            ariaLabel="Artifact views"
            value={tab}
            onChange={value => {
              if (value === 'versions') void showVersions();
              else setTab(value);
            }}
            tabs={(['source', 'preview', 'changes', 'versions'] as const).map(value => ({
              id: value,
              label: { source: 'Source', preview: 'Preview', changes: 'Changes', versions: 'Versions' }[value],
              disabled: !name || downloadOnly,
            }))}
          />
          <Card as="div" className="min-h-0 flex-1 overflow-auto p-3">
            {tab === 'source' && (
              <textarea
                aria-label="Artifact content"
                className="ui-field ui-textarea w-full h-full min-h-64 resize-none font-mono"
                value={content}
                readOnly={downloadOnly}
                onChange={event => setContent(event.target.value)}
              />
            )}
            {tab === 'preview' && <MarkdownOutput content={content} />}
            {tab === 'changes' && (
              <>
                <ChangePreview before={comparison ?? original} after={content} />
                {comparison !== undefined && (
                  <Button
                    className="mt-3"
                    onClick={() => {
                      setContent(comparison);
                      setTab('source');
                      setMessage('Loaded version into editor; save to apply.');
                    }}
                  >
                    Load version into editor
                  </Button>
                )}
              </>
            )}
            {tab === 'versions' && (
              <div className="space-y-2">
                <p className="text-xs text-[var(--ui-text-muted)]">Last 20 stored versions saved through the app.</p>
                {versions.map(version => (
                  <Button className="block" key={version.id} onClick={() => void compare(version.id)}>
                    {version.created_at} · {version.hash.slice(0, 8)}
                  </Button>
                ))}
                {!versions.length && <p className="text-sm">No saved versions yet.</p>}
              </div>
            )}
          </Card>
          <p role="status" className="text-xs text-[var(--ui-text-muted)]">
            {busy ? 'Loading…' : message || (dirty ? 'Unsaved changes' : '')}
          </p>
        </div>
      </SecondaryShell>
    </div>
  );
}
