// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
vi.mock('@/components/Select',()=>({default:({children,...props}:React.SelectHTMLAttributes<HTMLSelectElement>)=><select {...props}>{children}</select>}));
import ChatWorkspace from '@/components/ChatWorkspace';
import { composerContext, parseComposerInput, type ComposerMode } from '@/lib/ai/composer';
const source={vmId:'vm-fixture',kind:'systemd' as const,target:'fixture.service',label:'Fixture service'};
let bodies:Record<string,unknown>[];
beforeEach(()=>{
  bodies=[];window.history.replaceState({},'','/chat');Element.prototype.scrollIntoView=vi.fn();
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    if(url==='/api/ai/chat'&&options?.method==='POST'){bodies.push(JSON.parse(String(options.body)));return new Response(JSON.stringify({message:'Fixture answer'}),{headers:{'Content-Type':'application/json'}});}
    return new Response(JSON.stringify(url==='/api/ai/settings'?{provider:'codex',model:'fixture',connections:['codex','openai','kiro'].map(provider=>({provider,model:provider==='codex'?'fixture':'',configured:true,cliPath:'',apiKeyHint:''}))}:
      url==='/api/vms'?[{id:source.vmId,label:'Fixture VM'}]:url.includes('/services')?{services:[{id:'fixture',name:source.target,type:'systemd'}]}:
      url==='/api/library/skills'?{skills:[{id:'diagnose',enabled:true},{id:'summarize',enabled:true},{id:'explain',enabled:false}]}:
      url==='/api/artifacts'?{files:[]}: {messages:[]}));
  }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();window.history.replaceState({},'','/chat');});
async function mount(deep=false,embedded=false){if(deep)window.history.replaceState({},'','/chat?vm=vm-fixture&kind=systemd&target=fixture.service');render(<ChatWorkspace embedded={embedded}/>);await waitFor(()=>expect((screen.getByLabelText('Chat message') as HTMLTextAreaElement).disabled).toBe(false));}
function mode(label:string){fireEvent.click(screen.getByLabelText('Add to chat'));fireEvent.click(screen.getByRole('button',{name:label,exact:true}));}
async function send(){fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Check fixture'}});fireEvent.click(screen.getByLabelText('Send message'));await waitFor(()=>expect(bodies.length).toBe(1));}
it.each([
  ['logs','logs',false],['status','status',false],['resources','resources',false],['logs-resources','logs',true],[null,'logs',false],
])('maps mode %s to the existing request contract',(mode,diagnostic,includeResources)=>{
  expect(composerContext(mode as ComposerMode,[source])).toEqual({sources:mode?[source]:[],diagnostic,includeResources});
});
it('parses shortcuts without treating arbitrary exclamation text as active sources',()=>{
  expect(parseComposerInput('!resources Check')).toEqual({draft:'Check',mode:'resources'});
  expect(parseComposerInput('/diagnose Check')).toEqual({draft:'Check',skill:'diagnose'});
  expect(parseComposerInput('Hello!')).toEqual({draft:'Hello!'});expect(parseComposerInput('!unknown').error).toBeTruthy();
});
it('replaces the single mode without diagnostic requests and removing it excludes retained sources',async()=>{
  await mount(true);expect(screen.getByTestId('composer-mode').textContent).toContain('Log analysis');
  mode('Host resources');mode('Logs + resources');expect(screen.getAllByTestId('composer-mode')).toHaveLength(1);
  expect(vi.mocked(fetch).mock.calls.some(call=>String(call[0]).includes('/services'))).toBe(false);
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Keep draft'}});
  fireEvent.click(screen.getByLabelText('Remove mode Logs + resources'));expect((screen.getByLabelText('Chat message') as HTMLTextAreaElement).value).toBe('Keep draft');expect(screen.getAllByText(/will not be sent/)[0]).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Send message'));await waitFor(()=>expect(bodies).toHaveLength(1));expect(bodies[0]).toMatchObject({sources:[],includeResources:false,message:'Keep draft'});
});
it.each([['Service status','status',false],['Host resources','resources',false],['Logs + resources','logs',true]])('sends %s with the correct source payload',async(label,diagnostic,includeResources)=>{
  await mount(true);mode(label);await send();expect(bodies[0]).toMatchObject({diagnostic,includeResources,sources:[{vmId:'vm-fixture',kind:'systemd',target:'fixture.service'}]});
});
it('requires a source and allows adding one through @ with visible default mode',async()=>{
  await mount();mode('Service status');fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Check fixture'}});fireEvent.click(screen.getByLabelText('Send message'));
  expect(bodies).toHaveLength(0);expect(await screen.findByText('Select an SSH host source first.')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Close menu'));fireEvent.click(screen.getByLabelText('Remove mode Service status'));
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'@'}});
  fireEvent.change(screen.getByLabelText('Source SSH host'),{target:{value:'vm-fixture'}});
  await waitFor(()=>expect((screen.getByLabelText('Source service') as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Source service'),{target:{value:'fixture'}});fireEvent.click(screen.getByText('Add'));
  expect(screen.getByTestId('composer-mode').textContent).toContain('Log analysis');
});
it('synchronizes diagnostic and skill shortcuts, preserves skill across mode switches, and keeps menus exclusive',async()=>{
  await mount(true);fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'!resources Investigate'}});
  expect(screen.getByTestId('composer-mode').textContent).toContain('Host resources');
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'/summarize Investigate'}});
  mode('Service status');expect(screen.getByLabelText('Remove skill summarize')).toBeTruthy();
  const permBtn = screen.getByLabelText(/permission$/i);
  fireEvent.click(permBtn);expect(screen.getAllByRole('dialog')).toHaveLength(1);
  fireEvent.keyDown(screen.getByLabelText('Confirm source sharing'),{key:'Escape'});await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(()=>expect(document.activeElement).toBe(permBtn));
});
it('supports keyboard menu navigation and source-free send with ordinary punctuation',async()=>{
  await mount();const add=screen.getByLabelText('Add to chat');fireEvent.click(add);
  const first=screen.getByLabelText('Close menu');fireEvent.keyDown(first,{key:'ArrowDown'});expect(document.activeElement).toBe(within(screen.getByLabelText('Chat options')).getByRole('button',{name:'Log analysis',exact:true}));
  fireEvent.keyDown(document.activeElement!,{key:'Escape'});await waitFor(()=>expect(document.activeElement).toBe(add));
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Hello!'}});fireEvent.keyDown(screen.getByLabelText('Chat message'),{key:'Enter',shiftKey:true});expect(bodies).toHaveLength(0);
  fireEvent.keyDown(screen.getByLabelText('Chat message'),{key:'Enter',isComposing:true});expect(bodies).toHaveLength(0);
  fireEvent.keyDown(screen.getByLabelText('Chat message'),{key:'Enter'});await waitFor(()=>expect(bodies).toHaveLength(1));expect(bodies[0].sources).toEqual([]);
});
it('invalidates approval after provider, model, permission, and mode changes; Retry retains its snapshot',async()=>{
  await mount(true);fireEvent.click(screen.getByLabelText(/permission$/i));fireEvent.click(screen.getByLabelText('Confirm source sharing'));
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Original'}});fireEvent.click(screen.getByLabelText('Send message'));expect(screen.getByLabelText('Log read permission')).toBeTruthy();expect(bodies).toHaveLength(0);
  fireEvent.click(screen.getByLabelText(/^AI Provider:/));fireEvent.click(within(screen.getByRole('listbox',{name:'Connected AI Providers'})).getByRole('option',{name:/OpenAI/i}));expect(screen.queryByLabelText('Log read permission')).toBeNull();
  fireEvent.click(screen.getByLabelText('Send message'));expect(screen.getByLabelText('Log read permission')).toBeTruthy();
  mode('Service status');expect(screen.queryByLabelText('Log read permission')).toBeNull();
  fireEvent.click(screen.getByLabelText('Send message'));fireEvent.click(screen.getByText('Allow'));await waitFor(()=>expect(bodies).toHaveLength(1));expect(bodies[0]).toMatchObject({permission:'ask',approved:true,provider:'openai',diagnostic:'status'});
});
it('cancelling the source-sharing prompt sends nothing and keeps the draft',async()=>{
  await mount(true);fireEvent.click(screen.getByLabelText(/permission$/i));fireEvent.click(screen.getByLabelText('Confirm source sharing'));
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Keep me'}});fireEvent.click(screen.getByLabelText('Send message'));
  expect(screen.getByLabelText('Log read permission').textContent).toMatch(/Agent tools stay read-only/);
  fireEvent.click(screen.getByText('Cancel'));expect(screen.queryByLabelText('Log read permission')).toBeNull();
  expect(bodies).toHaveLength(0);expect((screen.getByLabelText('Chat message') as HTMLTextAreaElement).value).toBe('Keep me');
});
it('handles backend approvalRequired and asks again with the failed request snapshot',async()=>{
  const original=fetch;let calls=0;vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    if(url==='/api/ai/chat'&&options?.method==='POST'&&calls++===0)return new Response(JSON.stringify({approvalRequired:true,error:'Confirm fixture'}),{status:428});return original(url,options);
  }));
  await mount(true);fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Original'}});fireEvent.click(screen.getByLabelText('Send message'));
  await screen.findByText('Confirm fixture');expect(screen.getByLabelText('Log read permission')).toBeTruthy();
  fireEvent.click(screen.getByText('Allow'));await waitFor(()=>expect(bodies).toHaveLength(1));expect(bodies[0]).toMatchObject({message:'Original',approved:true});
});
it('keeps the narrow composer context collapsed and rejects unsupported images without clearing text',async()=>{
  await mount(true,true);expect(screen.getByText(/Context · 1 source/).closest('details')?.open).toBe(false);
  fireEvent.change(screen.getByLabelText('Chat message'),{target:{value:'Keep text'}});
  fireEvent.click(screen.getByLabelText(/^AI Provider:/));fireEvent.click(within(screen.getByRole('listbox',{name:'Connected AI Providers'})).getByRole('option',{name:/Kiro/i}));
  fireEvent.change(screen.getByLabelText('Attachment file'),{target:{files:[new File(['fixture'],'image.png',{type:'image/png'})]}});
  expect(await screen.findByText('This provider adapter does not support image inputs.')).toBeTruthy();expect((screen.getByLabelText('Chat message') as HTMLTextAreaElement).value).toBe('Keep text');
});
it('exposes Configure AI Provider link directly when no enabled provider is available',async()=>{
  const original=fetch;
  vi.stubGlobal('fetch',vi.fn(async(url:string,options?:RequestInit)=>{
    if(url==='/api/ai/settings')return new Response(JSON.stringify({provider:'codex',model:'',connections:[{provider:'codex',model:'',configured:true,cliPath:'',apiKeyHint:'',profile:{label:'',description:'',color:'',enabled:false,verified:false,version:'',models:[],disabledModels:[]}}]}),{headers:{'Content-Type':'application/json'}});
    return original(url,options);
  }));
  await mount();
  const link=await screen.findByRole('link',{name:'Configure AI Provider'});
  expect(link.getAttribute('href')).toBe('/settings?section=ai');
});
