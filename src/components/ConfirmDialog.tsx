'use client';
import { useState, type ReactNode } from 'react';
import Dialog from './Dialog';
import { Button } from './ui';
export interface Confirmation {title:string;target?:string;description:string;action:()=>Promise<void>;confirmLabel?:string;tone?:'default'|'danger'}
export default function ConfirmDialog({confirmation,onClose,children}:{confirmation:Confirmation;onClose:()=>void;children?:ReactNode}) {
  const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  return <Dialog title={confirmation.title} dismissible={!busy} onClose={()=>{if(!busy)onClose();}}><p className="text-sm">{confirmation.description}</p>{confirmation.target&&<p className="my-3 rounded-xl bg-[var(--ui-hover)] p-3 text-xs font-mono break-all">{confirmation.target}</p>}{children}{error&&<p role="alert" className="text-sm text-[var(--ui-danger-fg)]">{error}</p>}<div className="mt-5 flex justify-end gap-2"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" className={confirmation.tone==='danger'?'ui-confirm-danger':''} disabled={busy} onClick={async()=>{setBusy(true);setError('');try{await confirmation.action();onClose();}catch(error){setError(error instanceof Error?error.message:'Action failed.');}finally{setBusy(false);}}}>{busy?'Processing…':confirmation.confirmLabel??'Continue'}</Button></div></Dialog>;
}
