// @vitest-environment jsdom
import React from 'react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor,act} from '@testing-library/react';
vi.mock('@/components/Select',()=>({default:({children,...props}:React.SelectHTMLAttributes<HTMLSelectElement>)=><select {...props}>{children}</select>}));
import ChatWorkspace from '@/components/ChatWorkspace';
import ConfirmDialog from '@/components/ConfirmDialog';
import ConversationPicker from '@/components/ConversationPicker';
import SnippetPanel from '@/components/SnippetPanel';
import Dialog from '@/components/Dialog';
import ConnectionBanner from '@/components/ConnectionBanner';
import {providerCapabilities} from '@/lib/ai/capabilities';

let chatPost:(()=>Promise<Response>)|undefined;
beforeEach(()=>{
 vi.stubGlobal('React',React);
 Element.prototype.scrollIntoView=vi.fn();
 chatPost=undefined;
 vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
  if(url==='/api/ai/chat'&&options?.method==='POST'&&chatPost)return chatPost();
  const data=url==='/api/ai/settings'?{connections:[{provider:'codex',model:'',configured:true,cliPath:'',apiKeyHint:''}],provider:'codex'}
   :url==='/api/ai/chat'?{messages:[]}:url==='/api/ai/conversations'?{conversations:[]}:url==='/api/ai/projects'?{projects:[]}:url==='/api/artifacts'?{files:[]}:[];
  return {ok:true,json:async()=>data} as Response;
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});

async function ready(){
 const input=screen.getByLabelText('Chat message') as HTMLTextAreaElement;
 await waitFor(()=>expect(input.disabled).toBe(false));return input;
}
function failLater(){
 let fail=()=>{};
 chatPost=()=>new Promise<Response>(resolve=>{fail=()=>resolve(new Response(JSON.stringify({error:'boom'}),{status:502}));});
 return ()=>fail();
}
it('clears the composer when send starts and restores it on failure',async()=>{
 const fail=failLater();
 render(<ChatWorkspace/>);const input=await ready();
 fireEvent.change(input,{target:{value:'Keep me on failure'}});fireEvent.click(screen.getByLabelText('Send message'));
 await waitFor(()=>expect(input.value).toBe(''));
 await act(async()=>{fail();});
 await waitFor(()=>expect(input.value).toBe('Keep me on failure'));
});
it('does not overwrite text typed after sending when the request fails',async()=>{
 const fail=failLater();
 render(<ChatWorkspace/>);const input=await ready();
 fireEvent.change(input,{target:{value:'First'}});fireEvent.click(screen.getByLabelText('Send message'));
 await waitFor(()=>expect(input.value).toBe(''));
 fireEvent.change(input,{target:{value:'Second draft'}});
 await act(async()=>{fail();});
 await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy());
 expect(input.value).toBe('Second draft');
});
it('hides Summary, Clear history and More only in the embedded chat',async()=>{
 const {unmount}=render(<ChatWorkspace embedded/>);await ready();
 expect(screen.queryByLabelText('Summary')).toBeNull();
 expect(screen.queryByLabelText('Clear history')).toBeNull();
 expect(screen.queryByLabelText('Conversation actions')).toBeNull();
 expect(screen.getByText('New chat')).toBeTruthy();expect(screen.getByText('Conversations')).toBeTruthy();
 unmount();
 render(<ChatWorkspace/>);await ready();
 expect(screen.getByLabelText('Summary')).toBeTruthy();
 expect(screen.getByLabelText('Clear history')).toBeTruthy();
 expect(screen.getByLabelText('Conversation actions')).toBeTruthy();
});
it('lists projects in the picker Project tab and shows that project sessions with a back control',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({conversations:[
  {id:'a',title:'In project',project_id:'p1'},{id:'b',title:'Loose chat'},{id:'c',title:'Codex run',project_id:'p1',runtime:'codex'}]})} as Response)));
 render(<ConversationPicker disabled={false} onSelect={async()=>{}} projects={[{id:'p1',name:'Multiplexity',source_type:'local',folder_path:'/x',vm_id:''}]}/>);
 fireEvent.click(screen.getByText('Conversations'));
 fireEvent.click(await screen.findByRole('tab',{name:/Project \(1\)/}));
 fireEvent.click(await screen.findByText('Multiplexity'));
 expect(await screen.findByText('In project')).toBeTruthy();
 expect(screen.queryByText('Loose chat')).toBeNull();expect(screen.queryByText('Codex run')).toBeNull();
 fireEvent.click(screen.getByText('All projects'));
 expect(screen.getByText('Multiplexity')).toBeTruthy();expect(screen.queryByText('In project')).toBeNull();
});
it('ConfirmDialog supports a danger tone and custom label while the default stays Continue',()=>{
 const action=async()=>{};
 const {unmount}=render(<ConfirmDialog confirmation={{title:'Delete x',description:'d',action,confirmLabel:'Delete',tone:'danger'}} onClose={()=>{}}/>);
 expect(screen.getByText('Delete').className).toContain('ui-confirm-danger');unmount();
 render(<ConfirmDialog confirmation={{title:'Plain',description:'d',action}} onClose={()=>{}}/>);
 expect(screen.getByText('Continue').className).not.toContain('ui-confirm-danger');
});
it('deletes a snippet through ConfirmDialog instead of window.confirm',async()=>{
 const native=vi.fn(()=>true);vi.stubGlobal('confirm',native);
 const calls:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{calls.push(`${options?.method??'GET'} ${url}`);
  return {ok:true,json:async()=>url.startsWith('/api/snippets')?{snippets:[{id:'s1',title:'test',kind:'credential'}]}:{}} as Response;}));
 render(<SnippetPanel/>);
 fireEvent.click(await screen.findByLabelText('Delete test'));
 expect(calls.some(call=>call.startsWith('DELETE'))).toBe(false);
 fireEvent.click(await screen.findByRole('button',{name:'Delete'}));
 await waitFor(()=>expect(calls.some(call=>call.startsWith('DELETE'))).toBe(true));
 expect(native).not.toHaveBeenCalled();
});
it('renders dialog titles as h2 so a page keeps a single h1',()=>{
 render(<Dialog title="Fixture" onClose={()=>{}}><p>x</p></Dialog>);
 expect(screen.getByRole('heading',{level:2,name:'Fixture'})).toBeTruthy();
 expect(screen.queryByRole('heading',{level:1})).toBeNull();
});
it('does not advertise Artifact tools for API providers',()=>{
 expect(providerCapabilities('openai','m').tools).toBe('Selected context');
 expect(providerCapabilities('codex','').tools).toBe('CLI tools by permission');
});
it('shows the shared offline indicator only while offline',()=>{
 render(<ConnectionBanner/>);expect(screen.queryByRole('status')).toBeNull();
 act(()=>{vi.spyOn(navigator,'onLine','get').mockReturnValue(false);window.dispatchEvent(new Event('offline'));});
 expect(screen.getByRole('status').textContent).toContain('offline');
});
