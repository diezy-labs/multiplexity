'use client';
import { useEffect, useState } from 'react';
import { AppIcon } from '@/components/ui';
import type { ProgressStage } from '@/lib/ai/stream-events';
const labels:Record<ProgressStage,string>={sources:'Reading sources',connecting:'Connecting',thinking:'Thinking',tool:'Running tool',buffered:'Waiting for CLI response',saving:'Saving output'};
export default function ChatProgress({ stage, answering }: {stage:ProgressStage;answering:boolean}){
  const [elapsed,setElapsed]=useState(0);
  useEffect(()=>{const start=Date.now();const timer=setInterval(()=>setElapsed(Math.floor((Date.now()-start)/1000)),1000);return()=>clearInterval(timer);},[]);
  return <div className="chat-progress flex items-center gap-2.5 text-xs text-[var(--ui-text-muted)]" role="status" aria-live="polite"><AppIcon name="extended-thinking" size={14} className="text-[var(--custom-accent,var(--ui-brand))]" /><span className="typing-dots" aria-hidden><i /><i /><i /></span><span>{answering?'Writing response':labels[stage] || 'Processing'}</span><span className="tabular-nums" aria-hidden>{elapsed}s</span></div>;
}
