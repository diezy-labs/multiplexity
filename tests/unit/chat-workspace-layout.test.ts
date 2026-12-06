// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import {
  clearWorkspaceLayouts, restoreWorkspaceLayout, saveWorkspaceLayout, changesWorkspaceTab,
  sourcesWorkspaceTab, terminalWorkspaceTab,
} from '@/lib/ai/workspace-tabs';

afterEach(() => sessionStorage.clear());

it('restores layout identifiers in the same account, runtime and conversation only', () => {
  const state = { view: 'split' as const, tabs: [changesWorkspaceTab, sourcesWorkspaceTab, terminalWorkspaceTab],
    active: 'changes', width: 48 };
  saveWorkspaceLayout('alice', 'chat-a', 'chat', state);
  expect(restoreWorkspaceLayout('alice', 'chat-a', 'chat')).toEqual(state);
  expect(restoreWorkspaceLayout('alice', 'chat-b', 'chat').tabs).toEqual([]);
  expect(restoreWorkspaceLayout('alice', 'chat-a', 'codex-app-server').tabs).toEqual([]);
  expect(restoreWorkspaceLayout('bob', 'chat-a', 'chat').tabs).toEqual([]);
});

it('repairs malformed tool identifiers and removes layout records on account sign-out', () => {
  sessionStorage.setItem('multiplexity.chat-layout.v1:alice:chat:chat-a', JSON.stringify({
    view: 'full', active: 'credentials', width: 150,
    tabs: ['sources', 'sources', 'artifact:../../unsafe', 'terminal', { host: 'private-host' }],
  }));
  expect(restoreWorkspaceLayout('alice', 'chat-a', 'chat')).toEqual({
    view: 'full', active: 'sources', tabs: [sourcesWorkspaceTab, terminalWorkspaceTab], width: 54,
  });
  sessionStorage.setItem('unrelated', 'keep me');
  clearWorkspaceLayouts();
  expect(restoreWorkspaceLayout('alice', 'chat-a', 'chat').tabs).toEqual([]);
  expect(sessionStorage.getItem('unrelated')).toBe('keep me');
});
