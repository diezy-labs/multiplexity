import { lazy, Suspense, useState } from 'react';
import { Button, SpaLink } from '@/components/ui';
import Select from './Select';

const Terminal = lazy(() => import('./Terminal'));

export default function ChatTerminalTab({ hosts }: { hosts: { id: string; label: string }[] }) {
  const [selected, setSelected] = useState('');
  const [connected, setConnected] = useState('');
  const host = hosts.find(item => item.id === connected);

  return <>
    <h3 className="font-semibold">Terminal SSH</h3>
    <p className="text-xs text-[var(--ui-text-muted)]">Switching away, hiding, or closing this tab ends the session.</p>
    {!host ? <>
      <Select aria-label="SSH host" value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">Select an SSH host</option>
        {hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </Select>
      {!hosts.length && <p role="status">You have no available SSH hosts.</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!hosts.some(item => item.id === selected)} onClick={() => setConnected(selected)}>Connect</Button>
        <SpaLink className="ui-button ui-button-sm" to="/">Open Terminal SSH</SpaLink>
      </div>
    </> : <>
      <div className="flex items-center justify-between gap-2">
        <span>{host.label}</span>
        <Button size="sm" onClick={() => setConnected('')}>Disconnect</Button>
      </div>
      <div className="relative h-80 overflow-hidden rounded-lg border border-[var(--ui-border)]">
        <Suspense fallback={<p role="status">Loading terminal…</p>}>
          <Terminal vmId={host.id} vmLabel={host.label} isActive manualSession onClose={() => setConnected('')} />
        </Suspense>
      </div>
    </>}
  </>;
}
