'use client';
import type { ProgressStage } from '@/lib/ai/stream-events';
export interface RunStep {stage:ProgressStage;at:string}
const labels:Record<ProgressStage,string>={sources:'Reading sources',connecting:'Connecting provider',thinking:'Processing request',tool:'Tool activity',buffered:'Waiting for CLI response',saving:'Saving output'};
export default function RunTimeline({steps}:{steps:RunStep[]}) {
  if(!steps.length)return null;
  return <details className="my-2 text-xs text-[var(--ui-text-muted)]"><summary className="cursor-pointer">Activity · {steps.length}</summary><ol className="mt-2 border-l border-[var(--ui-border)] pl-3 space-y-2">{steps.map((step,index)=><li key={index}><time className="tabular-nums mr-2">{new Date(step.at).toLocaleTimeString()}</time>{labels[step.stage]}</li>)}</ol></details>;
}
