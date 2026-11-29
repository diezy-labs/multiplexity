'use client';
import { useState } from 'react';
import Dialog from './Dialog';
import { Button } from './ui';
export interface Evidence {label:string;timestamp:string;excerpt?:string;truncated?:boolean;kind?:string;target?:string;vmId?:string}
export default function SourceEvidence({sources}:{sources:Evidence[]}) {
  const [selected,setSelected]=useState<Evidence>();
  return <><div className="mt-3 flex flex-wrap gap-2">{sources.map((source,index)=><Button size="sm" key={index} onClick={()=>setSelected(source)}>{source.label}</Button>)}</div>{selected&&<Dialog title="Source evidence" onClose={()=>setSelected(undefined)} className="max-w-3xl"><p className="text-sm break-all">{selected.label}</p><p className="text-xs opacity-70 my-2">Captured: {new Date(selected.timestamp).toLocaleString()}</p><pre className="text-xs whitespace-pre-wrap break-words rounded-xl bg-[var(--ui-hover)] p-3 max-h-80 overflow-auto">{selected.excerpt??'Excerpt was not saved on older messages.'}</pre>{selected.truncated&&<p className="text-xs mt-2">Excerpt limited to 2,000 characters from sent context.</p>}<p className="text-xs opacity-70 mt-2">Snapshot taken during analysis; not live logs. Credential redaction is best effort.</p></Dialog>}</>;
}
