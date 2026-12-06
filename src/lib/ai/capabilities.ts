import { supportsEffort, type ProviderId } from './catalog';
export function providerCapabilities(provider:ProviderId,model:string) {
  return {
    images:['openai','claude','codex','gemini','ollama','custom'].includes(provider),
    effort:supportsEffort(provider,model),
    tools:['codex','kiro','antigravity'].includes(provider)?'CLI tools by permission':'Selected context',// API providers get no tool use in Chat
    streaming:provider==='kiro'?'Buffered + reveal':'Stream; granularity follows provider',
  };
}
