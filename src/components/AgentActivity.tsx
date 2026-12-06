import type { ActivityItem } from '@/lib/ai/stream-events';
import { AppIcon } from '@/components/ui';

const stateLabel: Record<ActivityItem['status'], string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  declined: 'Declined',
  updated: 'Updated',
};

export default function AgentActivity({ items }: { items: ActivityItem[] }) {
  if (!items.length) return null;
  return <ul aria-label="Agent activity" className="my-2 space-y-1.5">
    {items.map(item => {
      const tone = item.status === 'declined' || item.status === 'failed'
        ? 'text-[var(--ui-warning-fg)]'
        : 'text-[var(--ui-text-muted)]';
      const row = <span className="inline-flex min-w-0 max-w-full items-center gap-2">
        <AppIcon name={item.kind === 'command' ? 'command-line' : item.kind === 'approval' ? 'hand' : 'file'} size={13} className="shrink-0 text-[var(--ui-brand)]" />
        <span className="truncate">{item.title}</span>
        <span className={'shrink-0 text-[11px] ' + tone}>{stateLabel[item.status]}</span>
      </span>;
      return <li key={item.id} className="rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-1.5 text-xs">
        {item.detail ? <details>
          <summary className="cursor-pointer">{row}</summary>
          <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words text-[var(--ui-text-muted)]">{item.detail}</pre>
        </details> : row}
      </li>;
    })}
  </ul>;
}
