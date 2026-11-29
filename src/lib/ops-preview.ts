export interface OpsPreviewRequest {
  opType: 'ocp_rollout' | 'ocp_configmap' | 'vm_service' | 'vm_config' | 'kong_mutate';
  clusterId?: string;
  clusterLabel?: string;
  namespace?: string;
  target: string;
  kind?: string;
  environment?: string;
  method?: string;
  vmId?: string;
  summary?: string;
  diffPreview?: string;
  payload?: Record<string, unknown>;
}

export interface OpsPreviewResponse {
  preview: {
    opType: string;
    clusterId: string;
    clusterLabel: string;
    namespace: string;
    target: string;
    kind: string;
    environment: string;
    impact: string;
    diffPreview?: string;
  };
}

export async function requestOpsPreview(req: OpsPreviewRequest): Promise<OpsPreviewResponse['preview']> {
  const res = await fetch('/api/ops/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Policy preview failed.');
  return data.preview;
}

export async function executeOpsAction<T = Record<string, unknown>>(req: OpsPreviewRequest): Promise<{
  receipt?: { id?: string; status?: string; summary?: string };
  result?: T;
  success?: boolean;
}> {
  const res = await fetch('/api/ops/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Operation execution failed.');
  return data;
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) return;
  try {
    const res = await fetch('/api/external/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: trimmed }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Blocked external URL.');
    if (data.desktop) return;
  } catch {
    // Fallback to browser window.open for direct web sessions unless explicitly blocked
  }
  window.open(trimmed, '_blank', 'noopener,noreferrer');
}
