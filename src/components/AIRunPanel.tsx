'use client';
import MarkdownOutput from './MarkdownOutput';
import ChatProgress from './ChatProgress';
import RunTimeline,{type RunStep} from './RunTimeline';
import AgentActivity from './AgentActivity';
import type {ActivityItem, ProgressStage} from '@/lib/ai/stream-events';
export default function AIRunPanel({text,busy,stage,steps=[],activity=[]}:{text:string;busy:boolean;stage:ProgressStage;steps?:RunStep[];activity?:ActivityItem[]}) {
  return <div className="min-w-0"><AgentActivity items={activity}/>{text&&<MarkdownOutput content={text} pending={busy}/>}<RunTimeline steps={steps}/>{busy&&<ChatProgress stage={stage} answering={!!text}/>}</div>;
}
