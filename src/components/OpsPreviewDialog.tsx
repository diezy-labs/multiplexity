'use client';
import Dialog from './Dialog';
import { AppIcon, Badge, Button } from './ui';
import type { OpsPreviewResponse } from '@/lib/ops-preview';

export interface OpsPreviewDialogProps {
  readonly title: string;
  readonly preview: OpsPreviewResponse['preview'];
  readonly targetLabel?: string;
  readonly method?: string;
  readonly busy?: boolean;
  readonly confirmLabel?: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

/** Shared preview & policy confirmation modal for Infrastructure mutations (OpenShift, Konga, VM services & config files). */
export default function OpsPreviewDialog({
  title,
  preview,
  targetLabel,
  method,
  busy = false,
  confirmLabel = 'Confirm & Execute',
  onConfirm,
  onClose,
}: OpsPreviewDialogProps) {
  const env = preview.environment || 'staging';
  // The API answers 403 before building a blocked preview; this only guards a future blocked 200.
  const prodBlocked = preview.isProd || !preview.policyAllowed;
  const displayTarget =
    targetLabel ||
    [preview.clusterLabel, preview.namespace ? `${preview.namespace} / ${preview.target}` : preview.target]
      .filter(Boolean)
      .join(' · ');

  return (
    <Dialog title={title} onClose={() => { if (!busy) onClose(); }}>
      <div className="space-y-3 text-xs">
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--ui-warning)_40%,transparent)] bg-[var(--ui-warning-soft)] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <AppIcon name="warning" size={14} />
              <span>{displayTarget}</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={prodBlocked ? 'danger' : 'accent'}>{env}</Badge>
              <Badge tone={prodBlocked ? 'danger' : 'success'}>
                {preview.isProd ? 'Policy: Blocked (prod)' : prodBlocked ? 'Policy: Blocked' : 'Policy: Allowed'}
              </Badge>
            </div>
          </div>
          <div>{preview.impact}</div>
        </div>
        {preview.diffPreview && (
          <pre className="max-h-56 overflow-auto rounded-lg bg-[var(--ui-hover)] p-2.5 font-mono whitespace-pre-wrap">
            {preview.diffPreview}
          </pre>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={method === 'DELETE' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy || prodBlocked}
          >
            {busy ? 'Executing…' : confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
