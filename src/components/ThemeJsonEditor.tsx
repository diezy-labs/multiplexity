'use client';
import {useEffect,useState} from 'react';
import {parse,type ParseError} from 'jsonc-parser';
import {THEME_KEYS,type Appearance} from '@/lib/appearance';

export default function ThemeJsonEditor({appearance,onApply}:{appearance:Appearance;onApply:(value:Appearance)=>Promise<void>}) {
 const [text,setText]=useState(''); const [error,setError]=useState(''); const [busy,setBusy]=useState(false);
 useEffect(()=>setText(JSON.stringify({name:'Multiplexity custom',type:appearance.theme,colors:appearance.colors},null,2)),[appearance]);
 async function apply(){setBusy(true);setError('');try{const errors:ParseError[]=[];const value=parse(text,errors,{allowTrailingComma:true});if(errors.length || !value || !['dark','light'].includes(value.type) || !value.colors || typeof value.colors!=='object' || Array.isArray(value.colors)) throw new Error('Use type dark/light and a colors object.');const entries=Object.entries(value.colors);if(entries.some(([key,color])=>!THEME_KEYS.includes(key)||typeof color!=='string'||!/^#([a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color)))throw new Error('Unsupported color key or invalid hex value.');await onApply({...appearance,theme:value.type,colors:value.colors});}catch(error){setError(error instanceof Error?error.message:'Failed to apply configuration.');}finally{setBusy(false);}}
 return <div className="space-y-2"><label className="block text-sm">Theme JSON / JSONC<textarea aria-label="Theme JSON" value={text} maxLength={100000} rows={10} onChange={event=>setText(event.target.value)} className="ui-field ui-textarea mt-2 w-full font-mono text-xs" /></label><button disabled={busy} onClick={()=>void apply()} className="ui-button">Apply JSON</button><p className="text-xs text-[var(--ui-text-muted)]">VS Code color theme format: type and colors. Comments and trailing commas are supported.</p>{error && <p role="alert" className="text-xs text-[var(--ui-danger-fg)]">{error}</p>}</div>;
}
