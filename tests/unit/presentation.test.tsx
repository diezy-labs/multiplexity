// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MarkdownOutput from '@/components/MarkdownOutput';
import PrettifyModal from '@/components/PrettifyModal';
import SnippetPanel from '@/components/SnippetPanel';
import AIAnalyzeModal from '@/components/AIAnalyzeModal';
import { themePresets } from '@/lib/themes';
import { defaultAppearance, validAppearance } from '@/lib/appearance';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('renders Markdown structure without executing HTML or loading remote images',()=>{
  const {container}=render(<MarkdownOutput content={'# Result\n\n**Evidence** and `code`\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<script>unsafe()</script>\n\n![remote](https://example.com/pixel)\n\n[bad](javascript:alert(1))'} />);
  expect(screen.getByRole('heading',{name:'Result'})).toBeTruthy();
  expect(container.querySelector('strong')?.textContent).toBe('Evidence');
  expect(container.querySelector('table')).toBeTruthy();
  expect(container.querySelector('script,img')).toBeNull();
  expect(container.innerHTML).not.toContain('href="javascript:');
  expect(screen.getByLabelText('Download Markdown')).toBeTruthy();
});
it('opens snippet editor only on demand and copies saved snippets directly',async()=>{
  const copy=vi.fn(async()=>{});vi.stubGlobal('navigator',{clipboard:{writeText:copy}});
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>({ok:true,json:async()=>url.includes('?id=') ? {id:'s1',title:'Synthetic',kind:'credential',content:'synthetic-only'} : {snippets:[{id:'s1',title:'Synthetic',kind:'credential'}]}})));
  render(<SnippetPanel />);
  const item=await screen.findByLabelText('Copy Synthetic');
  expect(screen.queryByLabelText('Snippet title')).toBeNull();
  fireEvent.click(item);await screen.findByText('Synthetic copied');
  expect(copy).toHaveBeenCalledWith('synthetic-only');
  expect(screen.queryByLabelText('Snippet content')).toBeNull();
  fireEvent.click(screen.getByText('Add snippet'));
  expect(screen.getByLabelText('Snippet title')).toBeTruthy();expect(screen.getByLabelText('Snippet content')).toBeTruthy();
});
it('ships valid dark and light palettes from the pinned upstream theme source',()=>{
  expect(themePresets.length).toBeGreaterThanOrEqual(3);
  expect(themePresets.some(item=>item.theme==='light')).toBe(true);
  for(const preset of themePresets) expect(validAppearance({...defaultAppearance,theme:preset.theme,colors:preset.colors})).toBe(true);
});
it('uses the same Markdown renderer for service AI analysis',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,json:async()=>({destination:{provider:'openai',model:'gpt-5'},redactedPayload:'Synthetic log',analysis:'## Diagnosis\n\n**Synthetic evidence**',artifact:'artifacts/result.md'})})));
  render(<MemoryRouter><AIAnalyzeModal isOpen onClose={()=>{}} logText="Synthetic log" /></MemoryRouter>);
  fireEvent.click(screen.getByText('Preview & Analyze'));
  fireEvent.click(await screen.findByText('Send to Provider'));
  expect(await screen.findByRole('heading',{name:'Diagnosis'})).toBeTruthy();
  expect((await screen.findByText('Synthetic evidence')).tagName).toBe('STRONG');
});
it('highlights JSON in PrettifyModal without injecting raw HTML elements and closes via Escape on native dialog',()=>{
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  });
  const onClose = vi.fn();
  const {container}=render(<PrettifyModal isOpen onClose={onClose} rawText={'{"msg":"<img src=x onerror=alert(1)>","ok":true,"count":2}'} />);
  const dialog = screen.getByRole('dialog');
  expect(dialog.tagName).toBe('DIALOG');
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(container.querySelector('img,script')).toBeNull();
  expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  fireEvent(dialog, new Event('close'));
  expect(onClose).toHaveBeenCalledTimes(1);
});
