import { SKILLS, type LogSource } from './catalog';
import type { McpIconName } from '@/lib/icons/mcp-icons';

export type ComposerMode = null | 'logs' | 'status' | 'resources' | 'logs-resources';
export type ComposerMenu = null | 'add' | 'source' | 'skills' | 'commands' | 'artifacts' | 'settings' | 'permission' | 'models' | 'work-in' | 'repos';

export interface ComposerModeOption<T extends string = string> {
  id: T;
  label: string;
  description?: string;
  latencyHint?: string;
  icon?: McpIconName;
  disabled?: boolean;
  disabledReason?: string;
}

export const COMPOSER_MODES: readonly ComposerModeOption<Exclude<ComposerMode, null>>[] = [
  { id: 'logs', label: 'Log analysis', description: 'Read service logs on send', latencyHint: '+SSH latency', icon: 'file' },
  { id: 'status', label: 'Service status', description: 'Check systemd unit or container', latencyHint: 'fast', icon: 'activity' },
  { id: 'resources', label: 'Host resources', description: 'Snapshot CPU, RAM & disk metrics', latencyHint: 'fast', icon: 'capacity' },
  { id: 'logs-resources', label: 'Logs + resources', description: 'Combine service logs and host metrics', latencyHint: '+latency & tokens', icon: 'connectors' },
] as const;

export type AICapabilityModeId = 'search' | 'thinking' | 'image' | 'connectors';

/** Reusable multi-capability preset aligned with general AI composer tool switching. */
export const AI_CAPABILITY_MODES: readonly ComposerModeOption<AICapabilityModeId>[] = [
  { id: 'search', label: 'Search', description: 'Search external up-to-date references', latencyHint: '+web latency', icon: 'search' },
  { id: 'thinking', label: 'Thinking', description: 'Deeper step-by-step reasoning', latencyHint: '+latency & tokens', icon: 'extended-thinking' },
  { id: 'image', label: 'Image', description: 'Generate or process visual attachments', latencyHint: '+render cost', icon: 'image' },
  { id: 'connectors', label: 'Connectors', description: 'Invoke read-only MCP tools', latencyHint: '+tool latency', icon: 'connectors' },
] as const;

export function composerContext(mode:ComposerMode,sources:LogSource[]) {
  return { sources:mode ? sources : [], diagnostic:mode==='status'?'status' as const:mode==='resources'?'resources' as const:'logs' as const, includeResources:mode==='logs-resources' };
}
export function parseComposerInput(value:string, skills: readonly { id: string }[] = SKILLS) {
  const command=value.match(/^!(\S+)(\s|$)/);
  const slash=value.match(/^\/(\S+)(\s|$)/);
  if(command){
    if(!['logs','status','resources'].includes(command[1]))return {draft:value,error:'Available commands: !logs, !status, !resources.'};
    return {draft:value.slice(command[0].length),mode:command[1] as Exclude<ComposerMode,null|'logs-resources'>};
  }
  if(slash&&skills.some(item=>item.id===slash[1]))return {draft:value.slice(slash[0].length),skill:slash[1]};
  return {draft:value};
}