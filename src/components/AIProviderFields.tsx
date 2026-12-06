import { useId } from 'react';
import { openExternalUrl } from '@/lib/ops-preview';
import { AppIcon, Switch } from '@/components/ui';
import type { Connection, ProviderDefinition } from '@/lib/ai/catalog';
import { editableEndpoint, type Identity, type ProbeResult, type RuntimeConfig } from '@/lib/ai/provider-settings';

export function ProviderSwitch({ label, enabled, disabled, onChange }: { label: string; enabled: boolean; disabled?: boolean; onChange: () => void }) {
  return <Switch ariaLabel={label} checked={enabled} disabled={disabled} size="sm" onCheckedChange={() => onChange()} />;
}

export function IdentityFields({ value, onChange }: { value: Identity; onChange: (value: Identity) => void }) {
  const colorId = useId();
  return <div className="ai-field-list">
    <label className="ai-field"><span>Label</span><input className="ai-input" value={value.label} maxLength={64} required onChange={event => onChange({ ...value, label: event.target.value })} /></label>
    <label className="ai-field"><span>Description <small>Optional</small></span><textarea className="ai-input ui-textarea" value={value.description} maxLength={280} rows={2} onChange={event => onChange({ ...value, description: event.target.value })} /></label>
    <div className="ai-field"><label htmlFor={colorId}>Accent color</label><div className="ai-color">
      <input id={colorId} type="color" value={value.color || '#206cce'} onChange={event => onChange({ ...value, color: event.target.value })} />
      {value.color && <button type="button" className="ui-button" onClick={() => onChange({ ...value, color: '' })}>Reset</button>}
    </div></div>
  </div>;
}

export function RuntimeFields({ definition, connection, value, onChange, busy, testing, result, onTest, onLogin }: {
  definition: ProviderDefinition;
  connection?: Connection;
  value: RuntimeConfig;
  onChange: (value: RuntimeConfig) => void;
  busy: boolean;
  testing: boolean;
  result?: ProbeResult;
  onTest: () => void;
  onLogin: () => void;
}) {
  const cli = definition.mode === 'cli';
  const keyId = useId();
  return <div className="ai-field-list">
    {cli ? <>
      <label className="ai-field"><span>Binary path <small>Leave blank for auto-detection</small></span>
        <input className="ai-input ai-code" disabled={busy} value={value.cliPath} placeholder={result?.executable || connection?.executable || 'Absolute executable path or bin folder'} onChange={event => onChange({ ...value, cliPath: event.target.value })} />
      </label>
      {(result?.executable || connection?.executable) && !value.cliPath && <p className="ai-muted ai-code">{result?.executable || connection?.executable}</p>}
    </> : <label className="ai-field"><span>API endpoint</span>
      <input className="ai-input ai-code" disabled={busy} readOnly={!editableEndpoint(definition.id)} value={value.endpoint} placeholder="https://provider.example/v1" onChange={event => onChange({ ...value, endpoint: event.target.value })} />
    </label>}
    {definition.id !== 'codex' && <div className="ai-field">
      <label htmlFor={keyId}>API key {cli || ['custom', 'ollama'].includes(definition.id) ? <small>Optional</small> : null}</label>
      <div className="ai-field-list">
        <input className="ai-input" id={keyId} type="password" autoComplete="off" disabled={busy} value={value.apiKey} placeholder={value.clearKey ? 'Key will be deleted when saved' : connection?.apiKeyHint ? 'Key saved' : 'Enter API key'} onChange={event => onChange({ ...value, apiKey: event.target.value, clearKey: false })} />
        {connection?.apiKeyHint && <button type="button" className="ai-text-button" disabled={busy} onClick={() => onChange({ ...value, apiKey: '', clearKey: !value.clearKey })}>{value.clearKey ? 'Keep saved key' : 'Delete saved key'}</button>}
      </div>
    </div>}
    <div className="ai-actions">
      <button type="button" className="ui-button" disabled={busy} onClick={onTest}>
        <AppIcon name="reload" size={15} className={testing ? 'animate-spin' : ''} /> {testing ? 'Testing…' : 'Test connection'}
      </button>
      {cli && <button type="button" className="ui-button" disabled={busy} onClick={onLogin}>Open CLI login</button>}
      <button type="button" className="ai-text-button" onClick={() => void openExternalUrl(definition.keyUrl)}>Documentation <AppIcon name="arrow-up-right" size={12} /></button>
    </div>
    {result && <p className="ai-probe-ok" role="status">Connection verified{result.version && ` · ${result.version}`} · {result.models.length} models</p>}
  </div>;
}
